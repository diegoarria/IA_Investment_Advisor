"""Nuvos Vault redesign, Fase A — vault_events logging/reading and the
library_items favorites/archiving/search additions.

Same hand-rolled fake-Supabase double convention as
test_vault_links_service.py / test_vault_links_contextual_retrieval_leak.py
(self-contained per file, not imported), extended with update(), upsert(),
is_(), lt() and text_search() since this service uses all of them.

Security focus (per the Fase A authorization): every read/write must be
scoped to the caller's own user_id — in particular toggle_favorite and
set_archived must be no-ops (not silent successes) against another
user's row, and list_vault_events must never return another user's rows
even when queried with the same filters.
"""
import asyncio
import uuid

import pytest

import app.services.vault_events_service as svc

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
        self._null_filters: dict = {}
        self._lt_filters: dict = {}
        self._limit = None
        self._order_desc = False

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def is_(self, field, value):
        self._null_filters[field] = value
        return self

    def lt(self, field, value):
        self._lt_filters[field] = value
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

    def update(self, patch):
        self._update_patch = dict(patch)
        return self

    def delete(self):
        self._delete = True
        return self

    def upsert(self, row, on_conflict=None):
        self._upsert_row = dict(row)
        self._on_conflict = (on_conflict or "").split(",")
        return self

    def text_search(self, column, query, options=None):
        self._text_search = (column, query, options or {})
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
        for field, value in self._null_filters.items():
            if value == "null":
                matched = [r for r in matched if r.get(field) is None]
            else:
                matched = [r for r in matched if r.get(field) is not None]
        for field, value in self._lt_filters.items():
            matched = [r for r in matched if r.get(field) is not None and r.get(field) < value]

        if getattr(self, "_delete", False):
            for r in matched:
                rows_list.remove(r)
            return _FakeResult(matched)

        if hasattr(self, "_update_patch"):
            for r in matched:
                r.update(self._update_patch)
            return _FakeResult(matched)

        if getattr(self, "_order_desc", False) and getattr(self, "_order_field", None):
            matched = sorted(matched, key=lambda r: r.get(self._order_field) or "", reverse=True)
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
    return db


# ── log_vault_event ──────────────────────────────────────────────────────

def test_log_vault_event_inserts_a_row(monkeypatch):
    db = _db(monkeypatch)
    _run(svc.log_vault_event(
        USER_A, "note_saved", "Mi nota sobre AAPL", "library",
        ticker="aapl", entity_type="library_item", entity_id="abc",
    ))
    rows = db.tables["vault_events"]
    assert len(rows) == 1
    assert rows[0]["user_id"] == USER_A
    assert rows[0]["ticker"] == "AAPL"  # normalized to upper
    assert rows[0]["event_type"] == "note_saved"


def test_log_vault_event_missing_required_field_is_a_noop(monkeypatch):
    db = _db(monkeypatch)
    _run(svc.log_vault_event(USER_A, "", "title", "library"))
    _run(svc.log_vault_event(USER_A, "event_type", "", "library"))
    assert db.tables.get("vault_events", []) == []


def test_log_vault_event_never_raises_even_if_the_db_call_fails(monkeypatch):
    class _BoomTable:
        def insert(self, *_a, **_k):
            raise RuntimeError("connection reset")

    class _BoomDB:
        def table(self, _name):
            return _BoomTable()

    monkeypatch.setattr(svc, "get_supabase", lambda: _BoomDB())
    # Must not raise — a logging failure can never break the caller's
    # primary action.
    _run(svc.log_vault_event(USER_A, "note_saved", "title", "library"))


def test_log_vault_event_with_dedup_key_is_idempotent_on_retry(monkeypatch):
    db = _db(monkeypatch)
    for _ in range(3):
        _run(svc.log_vault_event(
            USER_A, "note_saved", "Mi nota", "library", dedup_key="note:xyz",
        ))
    rows = db.tables["vault_events"]
    assert len(rows) == 1


def test_log_vault_event_dedup_key_is_scoped_per_user(monkeypatch):
    db = _db(monkeypatch)
    _run(svc.log_vault_event(USER_A, "note_saved", "A's note", "library", dedup_key="shared-key"))
    _run(svc.log_vault_event(USER_B, "note_saved", "B's note", "library", dedup_key="shared-key"))
    rows = db.tables["vault_events"]
    assert len(rows) == 2
    assert {r["user_id"] for r in rows} == {USER_A, USER_B}


# ── list_vault_events — cross-user isolation ────────────────────────────

def test_list_vault_events_never_returns_another_users_rows(monkeypatch):
    db = _db(monkeypatch)
    db.seed("vault_events", {"user_id": USER_A, "event_type": "note_saved", "ticker": "AAPL", "occurred_at": "2026-01-01T00:00:00Z"})
    db.seed("vault_events", {"user_id": USER_B, "event_type": "note_saved", "ticker": "AAPL", "occurred_at": "2026-01-02T00:00:00Z"})
    rows = _run(svc.list_vault_events(USER_A, ticker="AAPL"))
    assert len(rows) == 1
    assert rows[0]["user_id"] == USER_A


def test_list_vault_events_filters_by_event_type_and_entity_type(monkeypatch):
    db = _db(monkeypatch)
    db.seed("vault_events", {"user_id": USER_A, "event_type": "note_saved", "entity_type": "library_item", "occurred_at": "2026-01-01T00:00:00Z"})
    db.seed("vault_events", {"user_id": USER_A, "event_type": "thesis_created", "entity_type": "thesis_version", "occurred_at": "2026-01-02T00:00:00Z"})
    rows = _run(svc.list_vault_events(USER_A, event_type="thesis_created"))
    assert len(rows) == 1
    assert rows[0]["entity_type"] == "thesis_version"


# ── toggle_favorite / set_archived — ownership on write ─────────────────

def test_toggle_favorite_updates_the_owners_item(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "x", "is_favorite": False})
    ok = _run(svc.toggle_favorite(USER_A, item_id, True))
    assert ok is True
    assert db.tables["library_items"][0]["is_favorite"] is True


def test_toggle_favorite_is_a_noop_against_another_users_item(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_B, "title": "B's private note", "is_favorite": False})
    ok = _run(svc.toggle_favorite(USER_A, item_id, True))
    assert ok is False
    assert db.tables["library_items"][0]["is_favorite"] is False


def test_set_archived_is_a_noop_against_another_users_item(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_B, "title": "B's private note", "archived_at": None})
    ok = _run(svc.set_archived(USER_A, item_id, True))
    assert ok is False
    assert db.tables["library_items"][0]["archived_at"] is None


def test_set_archived_then_unarchived_round_trips(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "x", "archived_at": None})
    assert _run(svc.set_archived(USER_A, item_id, True)) is True
    assert db.tables["library_items"][0]["archived_at"] is not None
    assert _run(svc.set_archived(USER_A, item_id, False)) is True
    assert db.tables["library_items"][0]["archived_at"] is None


# ── search_library_items — scoping ───────────────────────────────────────

def test_search_library_items_is_scoped_to_user_and_excludes_archived_by_default(monkeypatch):
    db = _db(monkeypatch)
    db.seed("library_items", {"user_id": USER_A, "title": "Tesis NVDA", "created_at": "2026-01-01T00:00:00Z", "archived_at": None})
    db.seed("library_items", {"user_id": USER_A, "title": "Tesis vieja", "created_at": "2026-01-01T00:00:00Z", "archived_at": "2026-02-01T00:00:00Z"})
    db.seed("library_items", {"user_id": USER_B, "title": "Tesis de B", "created_at": "2026-01-01T00:00:00Z", "archived_at": None})
    rows = _run(svc.search_library_items(USER_A, "tesis"))
    assert len(rows) == 1
    assert rows[0]["title"] == "Tesis NVDA"


def test_search_library_items_empty_query_returns_nothing(monkeypatch):
    _db(monkeypatch)
    rows = _run(svc.search_library_items(USER_A, "   "))
    assert rows == []
