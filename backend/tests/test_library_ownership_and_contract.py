"""Nuvos Vault, Fase 1 — ownership/permissions on library_items routes, and
backward-compatibility of the API contract after adding entity_refs.
Same convention as test_radar_export_premium_gate.py: no full FastAPI
TestClient/HTTP round-trip (mocking Supabase's fluent query builder
end-to-end is avoided throughout this codebase) — route functions are
called directly, mocking at the get_supabase seam.

This fills two gaps not covered by test_library_entity_refs.py (pure
Pydantic validation) or test_vault_links_service.py (vault_links only):
library_items itself had zero ownership/contract tests before this file,
on either side of the Fase 1 change."""
import asyncio
import uuid

import pytest
from fastapi import HTTPException

import app.api.routes.library as library

USER_A = str(uuid.uuid4())
USER_B = str(uuid.uuid4())


def _run(coro):
    return asyncio.run(coro)


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db):
        self.db = db
        self._filters: dict = {}
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, n):
        self._limit = n
        return self

    def insert(self, row):
        self._insert_row = dict(row)
        return self

    def update(self, data):
        self._update_data = dict(data)
        return self

    def delete(self):
        self._delete = True
        return self

    def execute(self):
        if hasattr(self, "_insert_row"):
            row = {**self._insert_row}
            row.setdefault("id", str(uuid.uuid4()))
            self.db.rows.append(row)
            return _FakeResult([row])
        matched = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
        if hasattr(self, "_update_data"):
            for r in matched:
                r.update(self._update_data)
            return _FakeResult(matched)
        if getattr(self, "_delete", False):
            for r in matched:
                self.db.rows.remove(r)
            return _FakeResult(matched)
        if self._limit:
            matched = matched[: self._limit]
        return _FakeResult(matched)


class _FakeDB:
    def __init__(self):
        self.rows: list[dict] = []

    def table(self, name):
        assert name == "library_items"
        return _FakeTable(self)


def _db(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(library, "get_supabase", lambda: db)
    return db


# ── Ownership / permisos ──────────────────────────────────────────────────

def test_user_b_cannot_get_user_as_item(monkeypatch):
    _db(monkeypatch)
    created = _run(library.save_item(
        library.LibraryItemCreate(item_type="note", title="privada de A"), user_id=USER_A
    ))
    with pytest.raises(HTTPException) as exc:
        _run(library.get_item(created["id"], user_id=USER_B))
    assert exc.value.status_code == 404


def test_user_b_cannot_update_user_as_item(monkeypatch):
    _db(monkeypatch)
    created = _run(library.save_item(
        library.LibraryItemCreate(item_type="note", title="privada de A"), user_id=USER_A
    ))
    with pytest.raises(HTTPException) as exc:
        _run(library.update_item(created["id"], library.LibraryItemUpdate(title="hackeada"), user_id=USER_B))
    assert exc.value.status_code == 404


def test_user_b_cannot_delete_user_as_item(monkeypatch):
    db = _db(monkeypatch)
    created = _run(library.save_item(
        library.LibraryItemCreate(item_type="note", title="privada de A"), user_id=USER_A
    ))
    with pytest.raises(HTTPException) as exc:
        _run(library.delete_item(created["id"], user_id=USER_B))
    assert exc.value.status_code == 404
    assert len(db.rows) == 1, "item must survive an unauthorized delete attempt"


def test_user_b_list_never_returns_user_as_items(monkeypatch):
    _db(monkeypatch)
    _run(library.save_item(library.LibraryItemCreate(item_type="note", title="de A"), user_id=USER_A))
    _run(library.save_item(library.LibraryItemCreate(item_type="note", title="de B"), user_id=USER_B))

    result = _run(library.list_items(user_id=USER_B))
    assert len(result["items"]) == 1
    assert result["items"][0]["title"] == "de B"


# ── Compatibilidad de contrato (retro-compatibilidad tras Fase 1) ──────────

def test_old_shape_payload_without_entity_refs_still_works(monkeypatch):
    """Exactly the payload mobile's library.tsx sends today — no entity_refs
    key at all. Must still succeed and default to an empty list, since no
    client was updated to send this field."""
    _db(monkeypatch)
    body = library.LibraryItemCreate(item_type="note", title="nota de mobile", source="user")
    result = _run(library.save_item(body, user_id=USER_A))
    assert result["id"] is not None


def test_list_response_includes_entity_refs_field(monkeypatch):
    """New field appears in the response; existing clients that ignore
    unknown JSON keys are unaffected, but this locks the contract so a
    future change can't silently drop it again."""
    _db(monkeypatch)
    _run(library.save_item(
        library.LibraryItemCreate(item_type="note", title="con ticker", entity_refs=[{"type": "ticker", "value": "MSFT"}]),
        user_id=USER_A,
    ))
    result = _run(library.list_items(user_id=USER_A))
    assert result["items"][0]["entity_refs"] == [{"type": "ticker", "value": "MSFT"}]


def test_update_without_entity_refs_leaves_it_untouched(monkeypatch):
    """PATCH with only `title` must not wipe out entity_refs set at creation
    — exclude_unset must still work the same way it did before this field
    was added."""
    _db(monkeypatch)
    created = _run(library.save_item(
        library.LibraryItemCreate(item_type="note", title="original", entity_refs=[{"type": "ticker", "value": "AAPL"}]),
        user_id=USER_A,
    ))
    _run(library.update_item(created["id"], library.LibraryItemUpdate(title="editado"), user_id=USER_A))
    result = _run(library.get_item(created["id"], user_id=USER_A))
    assert result["title"] == "editado"
    assert result["entity_refs"] == [{"type": "ticker", "value": "AAPL"}]
