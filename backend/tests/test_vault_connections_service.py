"""Nuvos Vault — Fase C, Connections. Security-focused: every entity_type
must re-verify ownership against its own source table, never trust the
caller-supplied entity_id, and reject an unknown entity_type outright
rather than silently resolving to None or guessing a table.

Same hand-rolled fake-Supabase double convention as the rest of this
project's Vault tests. Shared across this file's tests via `_db` since
vault_connections_service, vault_links_service, and
vault_events_service module-top-bind their own get_supabase — all three
are patched to the same fake instance where a test needs cross-module
writes to land in the same tables."""
import asyncio
import uuid

import pytest
from fastapi import HTTPException

import app.services.vault_connections_service as svc
import app.services.vault_links_service as links_svc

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
        self._limit = None
        self._order_desc = False
        self._order_field = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def order(self, field, desc=False, **_k):
        self._order_field = field
        self._order_desc = desc
        return self

    def limit(self, n):
        self._limit = n
        return self

    def insert(self, row):
        self._insert_row = dict(row)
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
        matched = [r for r in rows_list if all(r.get(k) == v for k, v in self._filters.items())]
        if getattr(self, "_delete", False):
            for r in matched:
                rows_list.remove(r)
            return _FakeResult(matched)
        if self._order_field:
            matched = sorted(matched, key=lambda r: r.get(self._order_field) or "", reverse=self._order_desc)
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
    monkeypatch.setattr(svc, "get_supabase", lambda: db)
    monkeypatch.setattr(links_svc, "get_supabase", lambda: db)
    return db


# ── allowlist / input validation ────────────────────────────────────────

def test_unknown_entity_type_is_rejected_with_400(monkeypatch):
    _db(monkeypatch)
    with pytest.raises(HTTPException) as exc:
        _run(svc.get_connections(USER_A, "arthur_conversation", str(uuid.uuid4())))
    assert exc.value.status_code == 400


def test_non_uuid_entity_id_is_rejected_with_400(monkeypatch):
    _db(monkeypatch)
    with pytest.raises(HTTPException) as exc:
        _run(svc.get_connections(USER_A, "library_item", "' OR 1=1 --"))
    assert exc.value.status_code == 400


# ── ownership re-verification per entity_type (negative isolation) ──────

def test_library_item_belonging_to_another_user_resolves_to_none(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_B, "item_type": "note", "title": "privada de B"})
    result = _run(svc.get_connections(USER_A, "library_item", item_id))
    assert result["entity"] is None
    assert result["links"] == []


def test_thesis_version_belonging_to_another_user_resolves_to_none(monkeypatch):
    db = _db(monkeypatch)
    thesis_id = db.seed("user_investment_theses", {
        "user_id": USER_B, "ticker": "AAPL", "version": 1, "thesis_summary": "secreta de B", "is_current": True,
    })
    result = _run(svc.get_connections(USER_A, "thesis_version", thesis_id))
    assert result["entity"] is None


def test_goal_belonging_to_another_user_resolves_to_none(monkeypatch):
    db = _db(monkeypatch)
    goal_id = db.seed("user_financial_goals", {"user_id": USER_B, "goal_type": "retirement", "label": "meta de B", "target_usd": 100000})
    result = _run(svc.get_connections(USER_A, "goal", goal_id))
    assert result["entity"] is None


def test_investment_decision_belonging_to_another_user_resolves_to_none(monkeypatch):
    db = _db(monkeypatch)
    dec_id = db.seed("investment_decisions", {"user_id": USER_B, "ticker": "TSLA", "action": "buy", "trigger": "manual"})
    result = _run(svc.get_connections(USER_A, "investment_decision", dec_id))
    assert result["entity"] is None


def test_nonexistent_entity_id_resolves_to_none_indistinguishable_from_not_owned(monkeypatch):
    """Security property: a random UUID that doesn't exist at all must
    come back shaped identically to one that exists but belongs to
    someone else — never a different status/shape that would let a
    client distinguish "not found" from "not yours"."""
    _db(monkeypatch)
    result = _run(svc.get_connections(USER_A, "library_item", str(uuid.uuid4())))
    assert result["entity"] is None
    assert result["links"] == []


# ── happy path: owned entity resolves with its real links ───────────────

def test_owned_library_item_resolves_with_its_links(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "item_type": "note", "title": "mi nota"})
    thesis_id = db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "NVDA", "version": 1, "thesis_summary": "mi tesis", "is_current": True,
    })
    db.seed("vault_links", {"user_id": USER_A, "from_item_id": item_id, "to_type": "thesis_version", "to_ref": thesis_id})

    result = _run(svc.get_connections(USER_A, "library_item", item_id))
    assert result["entity"]["id"] == item_id
    assert len(result["links"]) == 1
    assert result["links"][0]["target"]["id"] == thesis_id


def test_owned_thesis_version_resolves_with_reverse_links(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "item_type": "note", "title": "mi nota"})
    thesis_id = db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "NVDA", "version": 1, "thesis_summary": "mi tesis", "is_current": True,
    })
    db.seed("vault_links", {"user_id": USER_A, "from_item_id": item_id, "to_type": "thesis_version", "to_ref": thesis_id})

    result = _run(svc.get_connections(USER_A, "thesis_version", thesis_id))
    assert result["entity"]["id"] == thesis_id
    assert len(result["links"]) == 1
    assert result["links"][0]["item"]["id"] == item_id


def test_investment_decision_has_no_modeled_links_but_still_resolves(monkeypatch):
    """No fabricated relation — vault_links has never modeled decisions,
    so an owned decision always comes back with links=[], never an
    inferred connection to a thesis/ticker."""
    db = _db(monkeypatch)
    dec_id = db.seed("investment_decisions", {"user_id": USER_A, "ticker": "TSLA", "action": "buy", "trigger": "manual"})
    result = _run(svc.get_connections(USER_A, "investment_decision", dec_id))
    assert result["entity"]["id"] == dec_id
    assert result["links"] == []
