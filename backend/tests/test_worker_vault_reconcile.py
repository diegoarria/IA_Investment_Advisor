"""Nuvos Vault, D.7.2-III — job_vault_reconcile, the worker.py job that
runs vault_reconciliation_service.reconcile_all() every 15 minutes.

Same real-execution-over-source convention as
test_worker_misfire_grace_time.py (regex over worker.py's actual source,
not a hand-copied string) for the registration check, and the same
fake-Supabase harness as test_vault_reconciliation_service.py for the
behavioral checks (no duplicate rows across repeated ticks).
"""
import asyncio
import logging
import re
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest

import worker
import app.services.vault_reconciliation_service as recon
import app.services.vault_events_service as events_svc

WORKER_SRC = Path(__file__).parent.parent / "worker.py"
USER_A = str(uuid.uuid4())


def _run(coro):
    return asyncio.run(coro)


# ── Registration: interval, 15 minutes, real source (not hand-copied) ──

def test_job_vault_reconcile_is_registered_every_15_minutes():
    src = WORKER_SRC.read_text()
    calls = re.findall(r"scheduler\.add_job\(job_vault_reconcile,.*?\)\n", src, re.DOTALL)
    assert calls, "scheduler.add_job(job_vault_reconcile, ...) not found in worker.py"
    assert '"interval"' in calls[0]
    assert "minutes=15" in calls[0]


def test_job_vault_reconcile_has_no_max_instances_override():
    """No explicit max_instances kwarg anywhere on this job's
    registration — it must rely on APScheduler's own default of 1 per
    job id, the same way job_reconcile_pending_account_deletions already
    does, rather than introducing a new locking mechanism."""
    src = WORKER_SRC.read_text()
    calls = re.findall(r"scheduler\.add_job\(job_vault_reconcile,.*?\)\n", src, re.DOTALL)
    assert "max_instances" not in calls[0]


# ── Behavior: calls reconcile_all(), never raises, logs appropriately ──

def test_job_vault_reconcile_calls_reconcile_all():
    with patch(
        "app.services.vault_reconciliation_service.reconcile_all",
        new_callable=AsyncMock,
        return_value={"investment_decisions": {"processed": 0}},
    ) as mock_reconcile:
        _run(worker.job_vault_reconcile())
    mock_reconcile.assert_awaited_once()


def test_a_reconcile_all_exception_never_propagates_out_of_the_job():
    """The worker's event loop must never crash because Vault
    reconciliation failed — same invariant every other job_* in
    worker.py already honors."""
    with patch(
        "app.services.vault_reconciliation_service.reconcile_all",
        new_callable=AsyncMock,
        side_effect=RuntimeError("simulated total failure"),
    ):
        _run(worker.job_vault_reconcile())  # must not raise


def test_logs_nothing_at_info_or_error_when_there_is_no_real_activity(caplog):
    """A near-instant no-op tick (every source returns processed=0/
    removed=0, no errors) must not log at info or error level — only the
    activity branch should ever produce output, keeping steady-state
    noise at zero like job_reconcile_pending_account_deletions."""
    quiet_result = {
        "investment_decisions": {"processed": 0},
        "investment_decisions_prune": {"checked": 0, "removed": 0, "wrapped": True},
        "user_financial_goals": {"processed": 0},
    }
    with patch(
        "app.services.vault_reconciliation_service.reconcile_all",
        new_callable=AsyncMock, return_value=quiet_result,
    ):
        with caplog.at_level(logging.INFO, logger="worker"):
            _run(worker.job_vault_reconcile())
    assert caplog.text == ""


def test_logs_at_info_when_a_source_actually_processed_rows(caplog):
    active_result = {
        "investment_decisions": {"processed": 3},
        "user_financial_goals": {"processed": 0},
    }
    with patch(
        "app.services.vault_reconciliation_service.reconcile_all",
        new_callable=AsyncMock, return_value=active_result,
    ):
        with caplog.at_level(logging.INFO, logger="worker"):
            _run(worker.job_vault_reconcile())
    assert "investment_decisions" in caplog.text
    assert "ERROR" not in caplog.text


def test_logs_at_error_identifiably_when_a_source_fails_without_raising(caplog):
    """reconcile_all() already isolates per-source failures (D.7.2-I fix)
    — a source reporting {"error": ...} in its result (not an exception)
    must still surface at ERROR level, identifiable by source name."""
    mixed_result = {
        "investment_decisions": {"error": "boom"},
        "library_items": {"processed": 1},
    }
    with patch(
        "app.services.vault_reconciliation_service.reconcile_all",
        new_callable=AsyncMock, return_value=mixed_result,
    ):
        with caplog.at_level(logging.INFO, logger="worker"):
            _run(worker.job_vault_reconcile())
    error_records = [r for r in caplog.records if r.levelname == "ERROR"]
    assert error_records, "a per-source error result must be logged at ERROR level"
    assert "investment_decisions" in error_records[0].message


# ── No duplicate records across repeated ticks (real reconciliation) ──

class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self._filters: dict = {}
        self._order_fields: list = []
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def in_(self, field, values):
        self._filters.setdefault("__in__", {})[field] = set(values)
        return self

    def gte(self, *_a, **_k):
        return self

    def gt(self, *_a, **_k):
        return self

    def lte(self, *_a, **_k):
        return self

    def order(self, field, desc=False, **_k):
        self._order_fields.append((field, desc))
        return self

    def limit(self, n):
        self._limit = n
        return self

    def insert(self, row):
        self._insert_row = dict(row)
        return self

    def upsert(self, row, on_conflict=None):
        self._upsert_row = dict(row)
        self._on_conflict = (on_conflict or "").split(",")
        return self

    def delete(self):
        self._delete = True
        return self

    def execute(self):
        rows_list = self.db.tables.setdefault(self.name, [])
        if hasattr(self, "_insert_row"):
            row = {**self._insert_row}
            row.setdefault("id", str(uuid.uuid4()))
            rows_list.append(row)
            return _FakeResult([row])
        if hasattr(self, "_upsert_row"):
            keys = [k for k in self._on_conflict if k]
            existing = next(
                (r for r in rows_list if keys and all(r.get(k) == self._upsert_row.get(k) for k in keys)),
                None,
            )
            if existing is not None:
                existing.update(self._upsert_row)
                return _FakeResult([existing])
            row = {**self._upsert_row}
            row.setdefault("id", str(uuid.uuid4()))
            rows_list.append(row)
            return _FakeResult([row])
        matched = [r for r in rows_list if all(r.get(k) == v for k, v in self._filters.items() if k != "__in__")]
        for field, values in self._filters.get("__in__", {}).items():
            matched = [r for r in matched if r.get(field) in values]
        if getattr(self, "_delete", False):
            for r in matched:
                rows_list.remove(r)
            return _FakeResult(matched)
        for field, desc in reversed(self._order_fields):
            matched = sorted(matched, key=lambda r: str(r.get(field) or ""), reverse=desc)
        if self._limit:
            matched = matched[: self._limit]
        return _FakeResult(matched)


class _FakeDB:
    def __init__(self):
        self.tables: dict[str, list[dict]] = {}

    def table(self, name):
        return _FakeTable(self, name)

    def seed(self, name, row):
        row = {**row}
        row.setdefault("id", str(uuid.uuid4()))
        self.tables.setdefault(name, []).append(row)
        return row["id"]


def test_repeated_ticks_never_create_duplicate_vault_events(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(recon, "get_supabase", lambda: db)
    monkeypatch.setattr(events_svc, "get_supabase", lambda: db)

    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:00Z",
    })
    db.seed("user_financial_goals", {
        "user_id": USER_A, "goal_type": "house", "created_at": "2026-01-01T00:00:00Z",
    })

    for _ in range(3):  # 3 ticks of the 15-min job in a row
        _run(worker.job_vault_reconcile())

    decision_events = [e for e in db.tables.get("vault_events", []) if e["event_type"] == "investment_decision_logged"]
    goal_events = [e for e in db.tables.get("vault_events", []) if e["event_type"] == "financial_goal_created"]
    assert len(decision_events) == 1
    assert len(goal_events) == 1


# ── Other jobs keep their own registration/behavior unchanged ──────────

def test_job_reconcile_pending_account_deletions_registration_unchanged():
    src = WORKER_SRC.read_text()
    calls = re.findall(r"scheduler\.add_job\(job_reconcile_pending_account_deletions,.*?\)\n", src, re.DOTALL)
    assert calls, "job_reconcile_pending_account_deletions registration missing"
    assert '"interval"' in calls[0] and "minutes=15" in calls[0]
