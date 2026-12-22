"""Nuvos Vault, Fase B — vault_reconciliation_service.py.

Same hand-rolled fake-Supabase convention as the other Vault test files,
extended with in_(), gte(), gt() and multi-column order() since the
reconciliation engine's keyset pagination needs all of them.

Two modules under test share one fake db instance per test: both
vault_reconciliation_service and vault_events_service import
get_supabase()/run_query() at their own module top, so both must be
patched to the SAME fake db for log_vault_event's writes (via
reconcile_*) to land in the same vault_events table the test inspects.
"""
import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest

import app.services.vault_reconciliation_service as recon
import app.services.vault_events_service as events_svc
from app.services.vault_reconciliation_service import _parse_ts, _advance_watermark

USER_A = str(uuid.uuid4())
USER_B = str(uuid.uuid4())


def _run(coro):
    return asyncio.run(coro)


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self._filters: dict = {}
        self._in_filters: dict = {}
        self._gte_filters: dict = {}
        self._gt_filters: dict = {}
        self._lte_filters: dict = {}
        self._order_fields: list = []
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def in_(self, field, values):
        self._in_filters[field] = set(values)
        return self

    def gte(self, field, value):
        self._gte_filters[field] = value
        return self

    def gt(self, field, value):
        self._gt_filters[field] = value
        return self

    def lte(self, field, value):
        self._lte_filters[field] = value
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

        matched = [r for r in rows_list if all(r.get(k) == v for k, v in self._filters.items())]
        for field, values in self._in_filters.items():
            matched = [r for r in matched if r.get(field) in values]
        def _cmp_key(v):
            # Mirrors _parse_ts's "real datetime, not string" comparison
            # for timestamp-shaped fields; UUID/id fields that aren't
            # timestamps fall back to plain string comparison.
            try:
                from app.services.vault_reconciliation_service import _parse_ts
                return (0, _parse_ts(v))
            except (ValueError, TypeError):
                return (1, str(v))

        for field, value in self._gte_filters.items():
            matched = [r for r in matched if r.get(field) is not None and _cmp_key(r.get(field)) >= _cmp_key(value)]
        for field, value in self._gt_filters.items():
            matched = [r for r in matched if r.get(field) is not None and _cmp_key(r.get(field)) > _cmp_key(value)]
        for field, value in self._lte_filters.items():
            matched = [r for r in matched if r.get(field) is not None and _cmp_key(r.get(field)) <= _cmp_key(value)]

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


def _db(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(recon, "get_supabase", lambda: db)
    monkeypatch.setattr(events_svc, "get_supabase", lambda: db)
    return db


# ── investment_decisions → vault_events ─────────────────────────────────

def test_reconcile_investment_decisions_indexes_without_copying_free_text(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "research",
        "notes": "Compré porque mi terapeuta me dijo que confíe en mí mismo.",
        "thesis": {"motivo": "informacion muy privada"},
        "created_at": "2026-01-01T00:00:00Z",
    })
    result = _run(recon.reconcile_investment_decisions())
    assert result["processed"] == 1
    events = db.tables["vault_events"]
    assert len(events) == 1
    assert events[0]["user_id"] == USER_A
    assert events[0]["event_type"] == "investment_decision_logged"
    assert "informacion muy privada" not in str(events[0])
    assert "terapeuta" not in str(events[0])
    assert events[0]["metadata"] == {"action": "buy", "trigger": "research"}


def test_reconcile_investment_decisions_rerun_is_idempotent(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_investment_decisions())
    _run(recon.reconcile_investment_decisions())
    assert len(db.tables["vault_events"]) == 1


def test_reconcile_investment_decisions_paginates_without_missing_or_duplicating_rows(monkeypatch):
    db = _db(monkeypatch)
    for i in range(5):
        db.seed("investment_decisions", {
            "user_id": USER_A, "ticker": "T%d" % i, "action": "buy", "trigger": "manual",
            "created_at": "2026-01-01T00:00:0%d.000000Z" % i,
        })
    # Fase B.1: the overlap window makes already-indexed rows reappear in
    # "processed" on purpose (idempotent reprocessing), so a bare
    # "processed == 0" no longer signals the end — what matters is that
    # the FINAL indexed count is exactly 5, never more, no matter how
    # many small batches or repeated calls it takes.
    for _ in range(10):
        _run(recon.reconcile_investment_decisions(batch_size=2))
    assert len(db.tables["vault_events"]) == 5
    assert {e["dedup_key"] for e in db.tables["vault_events"]} == {
        f"investment_decisions:{r['id']}" for r in db.tables["investment_decisions"]
    }


def test_reconcile_investment_decisions_second_call_only_sees_new_rows(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_investment_decisions())
    assert len(db.tables["vault_events"]) == 1

    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "MSFT", "action": "sell", "trigger": "alert",
        "created_at": "2026-01-02T00:00:00Z",
    })
    r = _run(recon.reconcile_investment_decisions())
    # Fase B.1: the overlap window deliberately re-fetches the first row
    # too (it's within _OVERLAP_SECONDS of the watermark) — reprocessing
    # it is a safe no-op via dedup_key, so "processed" includes it, but
    # the INDEXED result must still be exactly 2 rows, never duplicated.
    assert r["processed"] == 2
    assert len(db.tables["vault_events"]) == 2


# ── investment_graph_events → vault_events (watchlist + relabeled thesis) ──

def test_reconcile_graph_events_maps_watchlist_and_relabels_thesis(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_graph_events", {
        "user_id": USER_A, "ticker": "AAPL", "event_type": "watchlist_add",
        "payload": {"name": "Apple Inc"}, "occurred_at": "2026-01-01T00:00:00Z",
    })
    db.seed("investment_graph_events", {
        "user_id": USER_A, "ticker": "AAPL", "event_type": "thesis",
        "payload": {}, "occurred_at": "2026-01-02T00:00:00Z",
    })
    # Deliberately excluded sources: must never be indexed by this function.
    db.seed("investment_graph_events", {
        "user_id": USER_A, "ticker": "AAPL", "event_type": "question",
        "payload": {"ticker_mentioned": "AAPL"}, "occurred_at": "2026-01-03T00:00:00Z",
    })
    db.seed("investment_graph_events", {
        "user_id": USER_A, "ticker": "AAPL", "event_type": "vault_item_saved",
        "payload": {"title": "x"}, "occurred_at": "2026-01-04T00:00:00Z",
    })

    result = _run(recon.reconcile_investment_graph_events())
    assert result["processed"] == 2  # only watchlist_add + thesis
    events = {e["event_type"] for e in db.tables["vault_events"]}
    assert events == {"watchlist_added", "valuation_viewed"}

    # The original investment_graph_events rows are completely untouched —
    # this service is read-only toward its sources.
    source_types = {r["event_type"] for r in db.tables["investment_graph_events"]}
    assert source_types == {"watchlist_add", "thesis", "question", "vault_item_saved"}


def test_reconcile_graph_events_watchlist_remove(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_graph_events", {
        "user_id": USER_A, "ticker": "TSLA", "event_type": "watchlist_remove",
        "payload": {}, "occurred_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_investment_graph_events())
    assert db.tables["vault_events"][0]["event_type"] == "watchlist_removed"


# ── library_items → vault_events ────────────────────────────────────────

def test_reconcile_library_items_uses_title_not_body(monkeypatch):
    db = _db(monkeypatch)
    db.seed("library_items", {
        "user_id": USER_A, "title": "Mi tesis sobre NVDA", "body": "contenido muy largo y privado",
        "item_type": "note", "ticker": "NVDA", "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_library_items())
    ev = db.tables["vault_events"][0]
    assert ev["title"] == "Mi tesis sobre NVDA"
    assert "contenido muy largo y privado" not in str(ev)
    assert ev["metadata"] == {"item_type": "note"}


# ── user_investment_theses → vault_events (D.7.2-I) ─────────────────────

def test_reconcile_new_thesis_generates_exactly_one_thesis_created_event(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "AAPL", "version": 1, "thesis_summary": "x",
        "created_at": "2026-01-01T00:00:00Z",
    })
    result = _run(recon.reconcile_user_investment_theses())
    assert result["processed"] == 1
    events = db.tables["vault_events"]
    assert len(events) == 1
    assert events[0]["event_type"] == "thesis_created"
    assert events[0]["entity_type"] == "thesis_version"
    assert events[0]["metadata"] == {"version": 1, "is_revision": False}


def test_reconcile_revised_thesis_generates_exactly_one_thesis_reviewed_event(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "AAPL", "version": 2, "thesis_summary": "x",
        "created_at": "2026-01-01T00:00:00Z",
    })
    result = _run(recon.reconcile_user_investment_theses())
    assert result["processed"] == 1
    events = db.tables["vault_events"]
    assert len(events) == 1
    assert events[0]["event_type"] == "thesis_reviewed"
    assert events[0]["metadata"] == {"version": 2, "is_revision": True}


def test_reconcile_theses_rerun_is_idempotent(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "AAPL", "version": 1, "thesis_summary": "x",
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_user_investment_theses())
    _run(recon.reconcile_user_investment_theses())
    assert len(db.tables["vault_events"]) == 1


def test_reconcile_theses_does_not_duplicate_an_already_directly_captured_event(monkeypatch):
    """The exact convergence scenario: create_thesis_version's own direct
    capture already indexed this thesis (same dedup_key). Reconciliation
    re-processing it later must be a safe no-op upsert, never a second
    vault_events row."""
    db = _db(monkeypatch)
    thesis_id = db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "AAPL", "version": 1, "thesis_summary": "x",
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(events_svc.log_vault_event(
        USER_A, event_type="thesis_created", title="Tesis sobre AAPL: versión 1",
        source_module="research_engine", entity_type="thesis_version",
        entity_id=thesis_id, ticker="AAPL", metadata={"version": 1, "is_revision": False},
        dedup_key=f"user_investment_theses:{thesis_id}",
    ))
    assert len(db.tables["vault_events"]) == 1
    _run(recon.reconcile_user_investment_theses())
    assert len(db.tables["vault_events"]) == 1


def test_a_failed_direct_capture_is_recovered_by_reconciliation(monkeypatch):
    """Simulates thesis_engine.create_thesis_version's log_vault_event
    call failing silently (it never raises, per vault_events_service's
    own design) — the thesis row still exists durably in
    user_investment_theses, and reconciliation is the only remaining
    path to index it."""
    db = _db(monkeypatch)
    db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "NVDA", "version": 1, "thesis_summary": "x",
        "created_at": "2026-01-01T00:00:00Z",
    })
    # No direct-capture call happened here at all — exactly the observable
    # state after a silent log_vault_event failure.
    assert db.tables.get("vault_events", []) == []
    result = _run(recon.reconcile_user_investment_theses())
    assert result["processed"] == 1
    assert len(db.tables["vault_events"]) == 1
    assert db.tables["vault_events"][0]["event_type"] == "thesis_created"


# ── user_financial_goals → vault_events (D.7.2-I) ───────────────────────

def test_reconcile_new_goal_generates_exactly_one_event(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_financial_goals", {
        "user_id": USER_A, "goal_type": "retirement", "label": "Mi jubilación",
        "target_usd": 500000, "is_primary": True, "created_at": "2026-01-01T00:00:00Z",
    })
    result = _run(recon.reconcile_user_financial_goals())
    assert result["processed"] == 1
    events = db.tables["vault_events"]
    assert len(events) == 1
    assert events[0]["event_type"] == "financial_goal_created"
    assert events[0]["entity_type"] == "goal"
    assert events[0]["metadata"] == {"goal_type": "retirement", "is_primary": True}
    # Free-text label/target_usd must never leak into the Timeline row.
    assert "Mi jubilación" not in str(events[0])
    assert "500000" not in str(events[0])


def test_reconcile_goals_rerun_is_idempotent(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_financial_goals", {
        "user_id": USER_A, "goal_type": "house", "is_primary": False,
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_user_financial_goals())
    _run(recon.reconcile_user_financial_goals())
    assert len(db.tables["vault_events"]) == 1


def test_reconcile_goals_does_not_duplicate_an_already_directly_captured_event(monkeypatch):
    db = _db(monkeypatch)
    goal_id = db.seed("user_financial_goals", {
        "user_id": USER_A, "goal_type": "house", "is_primary": False,
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(events_svc.log_vault_event(
        USER_A, event_type="financial_goal_created", title="Nueva meta financiera: house",
        source_module="profile_financial", entity_type="goal",
        entity_id=goal_id, metadata={"goal_type": "house", "is_primary": False},
        dedup_key=f"user_financial_goals:{goal_id}",
    ))
    assert len(db.tables["vault_events"]) == 1
    _run(recon.reconcile_user_financial_goals())
    assert len(db.tables["vault_events"]) == 1


def test_prune_deleted_user_financial_goals_removes_dangling_index_row(monkeypatch):
    db = _db(monkeypatch)
    goal_id = db.seed("user_financial_goals", {
        "user_id": USER_A, "goal_type": "house", "is_primary": False,
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_user_financial_goals())
    assert len(db.tables["vault_events"]) == 1

    # User deletes the goal — delete_goal's real code path.
    db.tables["user_financial_goals"] = [r for r in db.tables["user_financial_goals"] if r["id"] != goal_id]

    result = _run(recon.prune_deleted_user_financial_goals())
    assert result["removed"] == 1
    assert db.tables["vault_events"] == []


def test_prune_deleted_user_financial_goals_leaves_existing_rows_alone(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_financial_goals", {
        "user_id": USER_A, "goal_type": "house", "is_primary": False,
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(recon.reconcile_user_financial_goals())
    result = _run(recon.prune_deleted_user_financial_goals())
    assert result["removed"] == 0
    assert len(db.tables["vault_events"]) == 1


def test_prune_goals_never_touches_vault_events_from_a_different_source(monkeypatch):
    db = _db(monkeypatch)
    db.seed("vault_events", {
        "user_id": USER_A, "source_module": "library", "entity_type": "library_item",
        "entity_id": str(uuid.uuid4()), "event_type": "vault_item_saved", "title": "x",
    })
    result = _run(recon.prune_deleted_user_financial_goals())
    assert result["checked"] == 0
    assert len(db.tables["vault_events"]) == 1


def test_theses_and_goals_isolation_across_users(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL", "version": 1, "created_at": "2026-01-01T00:00:00Z"})
    db.seed("user_investment_theses", {"user_id": USER_B, "ticker": "AAPL", "version": 1, "created_at": "2026-01-01T00:00:01Z"})
    _run(recon.reconcile_user_investment_theses())
    users = {e["user_id"] for e in db.tables["vault_events"]}
    assert users == {USER_A, USER_B}


# ── reconcile_all: per-source isolation (D.7.2-I fix) ───────────────────

def test_reconcile_all_integrates_theses_and_goals(monkeypatch):
    db = _db(monkeypatch)
    db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL", "version": 1, "created_at": "2026-01-01T00:00:00Z"})
    db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house", "created_at": "2026-01-01T00:00:00Z"})
    result = _run(recon.reconcile_all())
    assert result["user_investment_theses"]["processed"] == 1
    assert result["user_financial_goals"]["processed"] == 1
    assert "user_financial_goals_prune" in result


def test_reconcile_all_one_source_failing_does_not_stop_the_others(monkeypatch):
    """The exact bug this phase fixes in reconcile_all: previously one
    try/except wrapped the entire sequential chain, so a failure in an
    early source silently skipped every source after it in that tick."""
    db = _db(monkeypatch)
    db.seed("investment_decisions", {"user_id": USER_A, "ticker": "AAPL", "action": "buy", "created_at": "2026-01-01T00:00:00Z"})
    db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL", "version": 1, "created_at": "2026-01-01T00:00:00Z"})
    db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house", "created_at": "2026-01-01T00:00:00Z"})

    original_reconcile_decisions = recon.reconcile_investment_decisions

    async def _boom(*a, **k):
        raise RuntimeError("simulated failure in an unrelated source")

    monkeypatch.setattr(recon, "reconcile_investment_decisions", _boom)
    monkeypatch.setattr(recon, "_ALL_SOURCES", (
        ("investment_decisions", recon.reconcile_investment_decisions),
        ("user_investment_theses", recon.reconcile_user_investment_theses),
        ("user_financial_goals", recon.reconcile_user_financial_goals),
    ))
    result = _run(recon.reconcile_all())
    assert "error" in result["investment_decisions"]
    assert result["user_investment_theses"]["processed"] == 1
    assert result["user_financial_goals"]["processed"] == 1
    monkeypatch.setattr(recon, "reconcile_investment_decisions", original_reconcile_decisions)


# ── D.7.2-II: direct capture (decisions.py/library.py) now coexists   ──
#    with these reconcilers — convergence must hold here too, same as
#    it already does for theses/goals above.

def test_investment_decision_direct_capture_does_not_duplicate_with_reconciliation(monkeypatch):
    db = _db(monkeypatch)
    decision_id = db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:00Z",
    })
    _run(events_svc.log_vault_event(
        USER_A, event_type="investment_decision_logged", title="Decisión registrada: buy AAPL",
        source_module="decisions", entity_type="investment_decision",
        entity_id=decision_id, ticker="AAPL", metadata={"action": "buy", "trigger": "manual"},
        dedup_key=f"investment_decisions:{decision_id}",
    ))
    assert len(db.tables["vault_events"]) == 1
    _run(recon.reconcile_investment_decisions())
    assert len(db.tables["vault_events"]) == 1


def test_library_item_direct_capture_does_not_duplicate_with_reconciliation(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {
        "user_id": USER_A, "title": "Mi tesis sobre NVDA", "item_type": "note",
        "ticker": "NVDA", "created_at": "2026-01-01T00:00:00Z",
    })
    _run(events_svc.log_vault_event(
        USER_A, event_type="vault_item_saved", title="Mi tesis sobre NVDA",
        source_module="library", entity_type="library_item",
        entity_id=item_id, ticker="NVDA", metadata={"item_type": "note"},
        dedup_key=f"library_items:{item_id}",
    ))
    assert len(db.tables["vault_events"]) == 1
    _run(recon.reconcile_library_items())
    assert len(db.tables["vault_events"]) == 1


# ── Cross-user isolation across all reconcile functions ────────────────

def test_reconcile_functions_attribute_each_event_to_its_own_user(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {"user_id": USER_A, "ticker": "AAPL", "action": "buy", "created_at": "2026-01-01T00:00:00Z"})
    db.seed("investment_decisions", {"user_id": USER_B, "ticker": "AAPL", "action": "sell", "created_at": "2026-01-01T00:00:01Z"})
    _run(recon.reconcile_investment_decisions())
    users = {e["user_id"] for e in db.tables["vault_events"]}
    assert users == {USER_A, USER_B}


# ── Deletion pruning ─────────────────────────────────────────────────────

def test_prune_deleted_investment_decisions_removes_dangling_index_row(monkeypatch):
    db = _db(monkeypatch)
    decision_id = db.seed("investment_decisions", {"user_id": USER_A, "ticker": "AAPL", "action": "buy", "created_at": "2026-01-01T00:00:00Z"})
    _run(recon.reconcile_investment_decisions())
    assert len(db.tables["vault_events"]) == 1

    # User exercises the "forget me" control — the real decision is gone.
    db.tables["investment_decisions"] = [r for r in db.tables["investment_decisions"] if r["id"] != decision_id]

    result = _run(recon.prune_deleted_investment_decisions())
    assert result["removed"] == 1
    assert db.tables["vault_events"] == []


def test_prune_deleted_investment_decisions_leaves_existing_rows_alone(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {"user_id": USER_A, "ticker": "AAPL", "action": "buy", "created_at": "2026-01-01T00:00:00Z"})
    _run(recon.reconcile_investment_decisions())
    result = _run(recon.prune_deleted_investment_decisions())
    assert result["removed"] == 0
    assert len(db.tables["vault_events"]) == 1


def test_prune_deleted_library_items_removes_dangling_index_row(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "x", "item_type": "note", "created_at": "2026-01-01T00:00:00Z"})
    _run(recon.reconcile_library_items())
    db.tables["library_items"] = [r for r in db.tables["library_items"] if r["id"] != item_id]
    result = _run(recon.prune_deleted_library_items())
    assert result["removed"] == 1
    assert db.tables["vault_events"] == []


def test_prune_never_touches_vault_events_from_a_different_source_module(monkeypatch):
    db = _db(monkeypatch)
    # A vault_event from a different source_module/entity_type must never
    # be considered by a prune sweep scoped to "decisions"/"investment_decision".
    db.seed("vault_events", {
        "user_id": USER_A, "source_module": "library", "entity_type": "library_item",
        "entity_id": str(uuid.uuid4()), "event_type": "vault_item_saved", "title": "x",
    })
    result = _run(recon.prune_deleted_investment_decisions())
    assert result["checked"] == 0
    assert len(db.tables["vault_events"]) == 1


# ── reconcile_all ────────────────────────────────────────────────────────

def test_reconcile_all_runs_every_source_without_raising(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {"user_id": USER_A, "ticker": "AAPL", "action": "buy", "created_at": "2026-01-01T00:00:00Z"})
    db.seed("investment_graph_events", {"user_id": USER_A, "ticker": "AAPL", "event_type": "watchlist_add", "payload": {}, "occurred_at": "2026-01-01T00:00:00Z"})
    db.seed("library_items", {"user_id": USER_A, "title": "x", "item_type": "note", "created_at": "2026-01-01T00:00:00Z"})
    result = _run(recon.reconcile_all())
    assert "error" not in result
    assert result["investment_decisions"]["processed"] == 1
    assert result["investment_graph_events"]["processed"] == 1
    assert result["library_items"]["processed"] == 1


# ══════════════════════════════════════════════════════════════════════
# Fase B.1 — Reconciliation Reliability (timestamp comparison + the
# late-commit safety window/overlap). See docs/NUVOS_VAULT_FASE_B_
# VALIDACION_FINAL.md §2 for the two findings this fixes.
# ══════════════════════════════════════════════════════════════════════

class TestParseTs:
    """_parse_ts: real datetime comparison, never a silent string fallback."""

    def test_different_iso_formats_compare_correctly(self):
        a = _parse_ts("2026-01-01T00:00:00Z")
        b = _parse_ts("2026-01-01T00:00:00+00:00")
        assert a == b  # same instant, two valid ISO-8601 spellings

    def test_different_timezones_normalize_to_the_same_instant(self):
        utc = _parse_ts("2026-01-01T05:00:00+00:00")
        minus5 = _parse_ts("2026-01-01T00:00:00-05:00")  # same instant, different offset
        plus2 = _parse_ts("2026-01-01T07:00:00+02:00")   # same instant again
        assert utc == minus5 == plus2

    def test_timezone_ordering_is_correct_not_just_equal(self):
        earlier = _parse_ts("2026-01-01T00:00:00-05:00")  # = 05:00 UTC
        later = _parse_ts("2026-01-01T04:00:00+00:00")     # = 04:00 UTC, earlier than above
        assert later < earlier

    def test_different_fractional_precision_compares_correctly(self):
        # .5 (500ms) vs .45 (450ms) — textually "45" < "5", but
        # numerically/temporally 0.45s < 0.5s. A string-comparison bug
        # would get this backwards.
        half_second = _parse_ts("2026-01-01T00:00:01.5")
        shorter = _parse_ts("2026-01-01T00:00:01.45")
        assert shorter < half_second

    def test_naive_timestamp_is_treated_as_utc(self):
        naive = _parse_ts("2026-01-01T00:00:00")
        aware = _parse_ts("2026-01-01T00:00:00Z")
        assert naive == aware

    def test_unparseable_value_raises_explicitly(self):
        with pytest.raises(ValueError):
            _parse_ts("not-a-timestamp")

    def test_none_raises_explicitly_rather_than_silently_comparing_as_string(self):
        with pytest.raises((ValueError, TypeError)):
            _parse_ts(None)


class TestAdvanceWatermark:
    """_advance_watermark: never past the safety cutoff, never backward."""

    def test_does_not_advance_past_rows_newer_than_the_safety_window(self, monkeypatch):
        monkeypatch.setattr(recon, "_SAFETY_WINDOW_SECONDS", 60)
        now = datetime.now(timezone.utc)
        too_recent = (now - timedelta(seconds=5)).isoformat()  # inside the 60s window
        rows = [{"ts": too_recent, "id": "a"}]
        new_ts, new_id = _advance_watermark(rows, "ts", "id", None, None)
        assert new_ts is None  # nothing safe to advance to yet

    def test_advances_to_the_latest_row_older_than_the_safety_window(self, monkeypatch):
        monkeypatch.setattr(recon, "_SAFETY_WINDOW_SECONDS", 60)
        now = datetime.now(timezone.utc)
        safe = (now - timedelta(seconds=120)).isoformat()
        rows = [{"ts": safe, "id": "a"}]
        new_ts, new_id = _advance_watermark(rows, "ts", "id", None, None)
        assert new_ts == safe and new_id == "a"

    def test_never_moves_the_watermark_backward(self, monkeypatch):
        monkeypatch.setattr(recon, "_SAFETY_WINDOW_SECONDS", 0)
        current_ts = "2026-06-01T00:00:00Z"
        older_row = [{"ts": "2026-01-01T00:00:00Z", "id": "old"}]  # within overlap, re-fetched
        new_ts, new_id = _advance_watermark(older_row, "ts", "id", current_ts, "current-id")
        assert new_ts == current_ts and new_id == "current-id"


# ── The deterministic out-of-order / late-commit scenario ──────────────

def test_reconcile_recovers_a_late_committing_row_with_an_earlier_timestamp(monkeypatch):
    """Reproduces the actual bug, not a pre-sorted list: row B is the
    ONLY row visible during the first reconcile call and its watermark
    advances past B's timestamp. Only AFTER that does row A become
    visible — row A's own timestamp is EARLIER than B's (the exact
    "transaction started first, committed later" scenario) — and the
    second reconcile call must still recover it, via the overlap
    window, without duplicating B."""
    db = _db(monkeypatch)
    row_b_id = db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "MSFT", "action": "sell", "trigger": "manual",
        "created_at": "2026-01-01T00:00:10.000000Z",
    })
    r1 = _run(recon.reconcile_investment_decisions())
    assert r1["processed"] == 1
    assert {e["dedup_key"] for e in db.tables["vault_events"]} == {f"investment_decisions:{row_b_id}"}

    # Only now does the earlier-timestamped transaction's row appear —
    # simulating it having been mid-flight (not yet committed/visible)
    # during the first reconcile call above.
    row_a_id = db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:05.000000Z",  # earlier than B, arrives later
    })
    r2 = _run(recon.reconcile_investment_decisions())
    dedup_keys = {e["dedup_key"] for e in db.tables["vault_events"]}
    assert f"investment_decisions:{row_a_id}" in dedup_keys, (
        "a late-committing row with an earlier timestamp than the already-"
        "advanced watermark must be recovered by the overlap window"
    )
    assert f"investment_decisions:{row_b_id}" in dedup_keys
    assert len(db.tables["vault_events"]) == 2  # no duplicate of B from the overlap re-fetch
    assert r2["processed"] == 2  # B is legitimately reprocessed (idempotent no-op) alongside new A


def test_pagination_continuity_recovers_a_row_omitted_from_an_earlier_batch(monkeypatch):
    """Same scenario as above, but with batch_size=1 across three calls,
    confirming the recovery survives real pagination, not just a single
    unbounded fetch."""
    db = _db(monkeypatch)
    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "TSLA", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:20.000000Z",
    })
    _run(recon.reconcile_investment_decisions(batch_size=1))

    late_id = db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "NVDA", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:15.000000Z",  # earlier than TSLA, arrives after
    })
    _run(recon.reconcile_investment_decisions(batch_size=1))
    _run(recon.reconcile_investment_decisions(batch_size=1))  # extra call, must stay idempotent

    dedup_keys = {e["dedup_key"] for e in db.tables["vault_events"]}
    assert f"investment_decisions:{late_id}" in dedup_keys
    assert len(db.tables["vault_events"]) == 2


def test_rerun_after_recovery_stays_idempotent(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "MSFT", "action": "sell", "trigger": "manual",
        "created_at": "2026-01-01T00:00:10.000000Z",
    })
    _run(recon.reconcile_investment_decisions())
    db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:05.000000Z",
    })
    _run(recon.reconcile_investment_decisions())
    for _ in range(5):  # repeated re-runs must never inflate the index
        _run(recon.reconcile_investment_decisions())
    assert len(db.tables["vault_events"]) == 2
