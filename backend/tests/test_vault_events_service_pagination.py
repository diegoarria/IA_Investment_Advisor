"""Nuvos Vault — Fase C, Timeline pagination (`list_vault_events_page`).

Covers the explicit Fase C pagination requirement: verify behavior under
identical timestamps, and confirm the compound (occurred_at, id) keyset
cursor never omits or duplicates a row across pages — unlike a plain
`occurred_at < before` cursor, which would skip/repeat rows whenever a
page boundary falls inside a timestamp tie.

Self-contained fake-Supabase double (same convention as every other
Vault test file), extended with `.or_()` support to evaluate the exact
PostgREST filter expression list_vault_events_page constructs."""
import asyncio
import uuid

import pytest

import app.services.vault_events_service as svc

USER_A = str(uuid.uuid4())
USER_B = str(uuid.uuid4())


def _run(coro):
    return asyncio.run(coro)


def _split_top_level(expr: str) -> list[str]:
    clauses, depth, cur = [], 0, ""
    for ch in expr:
        if ch == "," and depth == 0:
            clauses.append(cur)
            cur = ""
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        cur += ch
    if cur:
        clauses.append(cur)
    return clauses


def _eval_simple(clause: str, row: dict) -> bool:
    field, op, value = clause.split(".", 2)
    rv = row.get(field)
    if rv is None:
        return False
    if op == "lt":
        return str(rv) < value
    if op == "eq":
        return str(rv) == value
    raise ValueError(f"unsupported op {op}")


def _eval_or_clause(clause: str, row: dict) -> bool:
    clause = clause.strip()
    if clause.startswith("and(") and clause.endswith(")"):
        return all(_eval_simple(c, row) for c in _split_top_level(clause[4:-1]))
    return _eval_simple(clause, row)


def _row_matches_or(expr: str, row: dict) -> bool:
    return any(_eval_or_clause(c, row) for c in _split_top_level(expr))


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db, name):
        self.db = db
        self.name = name
        self._filters: dict = {}
        self._lt_filters: dict = {}
        self._or_expr = None
        self._orders: list[tuple] = []
        self._limit = None

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def lt(self, field, value):
        self._lt_filters[field] = value
        return self

    def or_(self, expr):
        self._or_expr = expr
        return self

    def order(self, field, desc=False, **_k):
        self._orders.append((field, desc))
        return self

    def limit(self, n):
        self._limit = n
        return self

    def execute(self):
        rows = self.db.tables.get(self.name, [])
        matched = [r for r in rows if all(r.get(k) == v for k, v in self._filters.items())]
        for field, value in self._lt_filters.items():
            matched = [r for r in matched if r.get(field) is not None and str(r.get(field)) < value]
        if self._or_expr:
            matched = [r for r in matched if _row_matches_or(self._or_expr, r)]
        for field, desc in reversed(self._orders):
            matched = sorted(matched, key=lambda r: r.get(field) or "", reverse=desc)
        if self._limit is not None:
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


# ── identical timestamps: no omission, no duplication across pages ─────────

def test_paginates_through_identical_timestamps_without_missing_or_duplicating(monkeypatch):
    db = _db(monkeypatch)
    # 5 events sharing the EXACT same occurred_at — the exact scenario a
    # plain occurred_at-only cursor cannot page through correctly.
    ids = [db.seed("vault_events", {
        "user_id": USER_A, "event_type": "note_saved",
        "occurred_at": "2026-01-01T00:00:00+00:00",
    }) for _ in range(5)]

    seen_ids: list[str] = []
    before = None
    for _ in range(10):  # generous bound; must terminate well before this
        page, next_cursor = _run(svc.list_vault_events_page(USER_A, limit=2, before=before))
        if not page:
            break
        seen_ids.extend(r["id"] for r in page)
        before = next_cursor
        if next_cursor is None:
            break

    assert sorted(seen_ids) == sorted(ids), "every row must be seen exactly once"
    assert len(seen_ids) == len(set(seen_ids)), "no row may be duplicated across pages"


def test_mixed_timestamps_with_a_tie_at_the_page_boundary(monkeypatch):
    """Two rows share a timestamp that falls exactly on a page boundary —
    the classic case where a naive `occurred_at < before` cursor drops
    one of the tied rows."""
    db = _db(monkeypatch)
    newest = db.seed("vault_events", {"user_id": USER_A, "event_type": "x", "occurred_at": "2026-01-03T00:00:00+00:00"})
    tie_1 = db.seed("vault_events", {"user_id": USER_A, "event_type": "x", "occurred_at": "2026-01-02T00:00:00+00:00"})
    tie_2 = db.seed("vault_events", {"user_id": USER_A, "event_type": "x", "occurred_at": "2026-01-02T00:00:00+00:00"})
    oldest = db.seed("vault_events", {"user_id": USER_A, "event_type": "x", "occurred_at": "2026-01-01T00:00:00+00:00"})

    page1, cursor1 = _run(svc.list_vault_events_page(USER_A, limit=2))
    assert len(page1) == 2
    assert page1[0]["id"] == newest

    all_ids: set[str] = {r["id"] for r in page1}
    cursor = cursor1
    while cursor is not None:
        page, cursor = _run(svc.list_vault_events_page(USER_A, limit=2, before=cursor))
        all_ids |= {r["id"] for r in page}

    assert all_ids == {newest, tie_1, tie_2, oldest}


def test_next_cursor_is_none_once_the_last_page_is_reached(monkeypatch):
    db = _db(monkeypatch)
    db.seed("vault_events", {"user_id": USER_A, "event_type": "x", "occurred_at": "2026-01-01T00:00:00+00:00"})
    page, cursor = _run(svc.list_vault_events_page(USER_A, limit=50))
    assert len(page) == 1
    assert cursor is None


# ── cross-user isolation ────────────────────────────────────────────────

def test_page_never_returns_another_users_rows(monkeypatch):
    db = _db(monkeypatch)
    db.seed("vault_events", {"user_id": USER_A, "event_type": "x", "occurred_at": "2026-01-01T00:00:00+00:00"})
    db.seed("vault_events", {"user_id": USER_B, "event_type": "x", "occurred_at": "2026-01-02T00:00:00+00:00"})
    page, _ = _run(svc.list_vault_events_page(USER_A))
    assert len(page) == 1
    assert page[0]["user_id"] == USER_A


def test_empty_user_id_returns_empty_page(monkeypatch):
    _db(monkeypatch)
    page, cursor = _run(svc.list_vault_events_page(""))
    assert page == []
    assert cursor is None
