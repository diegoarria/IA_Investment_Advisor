"""Nuvos Vault, Fase 1 — vault_links ownership, integrity and duplicate
handling. Same fake-Supabase pattern as test_radar_thesis_service.py, but
generalized across the four tables this service actually touches
(library_items, user_investment_theses, user_financial_goals,
vault_links), since ownership here is verified cross-table in application
code, not by a DB constraint (see migration 133's comment)."""
import asyncio
import uuid

import pytest
from fastapi import HTTPException

import app.services.vault_links_service as svc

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


def test_create_link_to_own_thesis_version(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    thesis_id = db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL"})

    link = _run(svc.create_link(USER_A, item_id, "thesis_version", thesis_id))
    assert link["from_item_id"] == item_id
    assert link["to_type"] == "thesis_version"
    assert link["to_ref"] == thesis_id


def test_create_link_to_own_goal(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    goal_id = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "retirement"})

    link = _run(svc.create_link(USER_A, item_id, "goal", goal_id))
    assert link["to_type"] == "goal"
    assert link["to_ref"] == goal_id


def test_rejects_unknown_to_type(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    with pytest.raises(HTTPException) as exc:
        _run(svc.create_link(USER_A, item_id, "comparison", str(uuid.uuid4())))
    assert exc.value.status_code == 400


def test_rejects_malformed_uuids(monkeypatch):
    _db(monkeypatch)
    with pytest.raises(HTTPException) as exc:
        _run(svc.create_link(USER_A, "not-a-uuid", "goal", str(uuid.uuid4())))
    assert exc.value.status_code == 400


def test_cannot_link_another_users_library_item(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_B, "title": "nota de B"})
    goal_id = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "retirement"})

    with pytest.raises(HTTPException) as exc:
        _run(svc.create_link(USER_A, item_id, "goal", goal_id))
    assert exc.value.status_code == 404


def test_cannot_link_to_another_users_thesis(monkeypatch):
    """The core ownership-integrity case migration 133's comment calls
    out: RLS alone would let USER_A's own item point at USER_B's thesis
    UUID, since to_ref carries no FK. This must be rejected in the
    service layer."""
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota de A"})
    thesis_id = db.seed("user_investment_theses", {"user_id": USER_B, "ticker": "AAPL"})

    with pytest.raises(HTTPException) as exc:
        _run(svc.create_link(USER_A, item_id, "thesis_version", thesis_id))
    assert exc.value.status_code == 404


def test_duplicate_link_is_idempotent_not_an_error(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    goal_id = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house"})

    first = _run(svc.create_link(USER_A, item_id, "goal", goal_id))
    second = _run(svc.create_link(USER_A, item_id, "goal", goal_id))
    assert first["id"] == second["id"]
    assert len(db.tables["vault_links"]) == 1


def test_list_links_for_item_only_returns_that_users_rows(monkeypatch):
    db = _db(monkeypatch)
    item_a = db.seed("library_items", {"user_id": USER_A, "title": "nota A"})
    item_b = db.seed("library_items", {"user_id": USER_B, "title": "nota B"})
    goal_a = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house"})
    goal_b = db.seed("user_financial_goals", {"user_id": USER_B, "goal_type": "house"})

    _run(svc.create_link(USER_A, item_a, "goal", goal_a))
    _run(svc.create_link(USER_B, item_b, "goal", goal_b))

    links_a = _run(svc.list_links_for_item(USER_A, item_a))
    assert len(links_a) == 1
    assert links_a[0]["to_ref"] == goal_a


def test_list_links_for_item_resolves_thesis_version_target(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    thesis_id = db.seed("user_investment_theses", {
        "user_id": USER_A, "ticker": "AAPL", "version": 2, "thesis_summary": "Sigue siendo barata.",
    })
    _run(svc.create_link(USER_A, item_id, "thesis_version", thesis_id))

    links = _run(svc.list_links_for_item(USER_A, item_id))
    assert len(links) == 1
    assert links[0]["target"]["ticker"] == "AAPL"
    assert links[0]["target"]["version"] == 2


def test_list_links_for_item_resolves_goal_target(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    goal_id = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house", "label": "Casa 2030"})
    _run(svc.create_link(USER_A, item_id, "goal", goal_id))

    links = _run(svc.list_links_for_item(USER_A, item_id))
    assert links[0]["target"]["label"] == "Casa 2030"


def test_list_links_for_item_tolerates_dangling_target(monkeypatch):
    """The target row was deleted after the link was created — the link
    itself must still list (so it can still be cleaned up), with target=None
    instead of raising."""
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    goal_id = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house"})
    _run(svc.create_link(USER_A, item_id, "goal", goal_id))
    db.tables["user_financial_goals"].clear()

    links = _run(svc.list_links_for_item(USER_A, item_id))
    assert len(links) == 1
    assert links[0]["target"] is None


def test_list_links_for_target_reverse_lookup(monkeypatch):
    db = _db(monkeypatch)
    item_a1 = db.seed("library_items", {"user_id": USER_A, "title": "nota 1"})
    item_a2 = db.seed("library_items", {"user_id": USER_A, "title": "nota 2"})
    thesis_id = db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL"})
    _run(svc.create_link(USER_A, item_a1, "thesis_version", thesis_id))
    _run(svc.create_link(USER_A, item_a2, "thesis_version", thesis_id))

    links = _run(svc.list_links_for_target(USER_A, "thesis_version", thesis_id))
    assert len(links) == 2
    titles = {l["item"]["title"] for l in links}
    assert titles == {"nota 1", "nota 2"}


def test_list_links_for_target_never_crosses_users(monkeypatch):
    db = _db(monkeypatch)
    item_a = db.seed("library_items", {"user_id": USER_A, "title": "nota A"})
    item_b = db.seed("library_items", {"user_id": USER_B, "title": "nota B"})
    thesis_a = db.seed("user_investment_theses", {"user_id": USER_A, "ticker": "AAPL"})
    thesis_b = db.seed("user_investment_theses", {"user_id": USER_B, "ticker": "AAPL"})
    _run(svc.create_link(USER_A, item_a, "thesis_version", thesis_a))
    _run(svc.create_link(USER_B, item_b, "thesis_version", thesis_b))

    links_a = _run(svc.list_links_for_target(USER_A, "thesis_version", thesis_a))
    assert len(links_a) == 1
    assert links_a[0]["item"]["title"] == "nota A"

    # Even if USER_A somehow guessed USER_B's thesis id, the user_id filter
    # on vault_links means USER_A has zero links pointing at it — nothing
    # of USER_B's leaks back.
    links_a_guessing_b = _run(svc.list_links_for_target(USER_A, "thesis_version", thesis_b))
    assert links_a_guessing_b == []


def test_list_links_for_target_rejects_invalid_input(monkeypatch):
    _db(monkeypatch)
    with pytest.raises(HTTPException) as exc:
        _run(svc.list_links_for_target(USER_A, "comparison", str(uuid.uuid4())))
    assert exc.value.status_code == 400

    with pytest.raises(HTTPException) as exc2:
        _run(svc.list_links_for_target(USER_A, "goal", "not-a-uuid"))
    assert exc2.value.status_code == 400


def test_delete_link_only_own_row(monkeypatch):
    db = _db(monkeypatch)
    item_id = db.seed("library_items", {"user_id": USER_A, "title": "nota"})
    goal_id = db.seed("user_financial_goals", {"user_id": USER_A, "goal_type": "house"})
    link = _run(svc.create_link(USER_A, item_id, "goal", goal_id))

    deleted_by_other = _run(svc.delete_link(USER_B, link["id"]))
    assert deleted_by_other is False
    assert len(db.tables["vault_links"]) == 1

    deleted = _run(svc.delete_link(USER_A, link["id"]))
    assert deleted is True
    assert len(db.tables["vault_links"]) == 0
