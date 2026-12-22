"""Nuvos Vault — Fase C, Decisions pagination (`_get_decisions_page` /
`_get_decisions`'s `before` cursor). Same compound-cursor requirement as
Timeline: identical `created_at` values across several decisions must
not be skipped or duplicated across pages. Route functions are mocked
at the get_supabase seam, same convention as
tests/test_library_ownership_and_contract.py — no full decisions.py
behavior (biases, logging) is touched or re-tested here."""
import asyncio
import uuid

import app.api.routes.decisions as decisions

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
    monkeypatch.setattr(decisions, "get_supabase", lambda: db)
    return db


def test_paginates_through_identical_created_at_without_missing_or_duplicating(monkeypatch):
    db = _db(monkeypatch)
    ids = [db.seed("investment_decisions", {
        "user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual",
        "created_at": "2026-01-01T00:00:00+00:00",
    }) for _ in range(5)]

    seen: list[str] = []
    before = None
    for _ in range(10):
        page, next_cursor = _run(decisions._get_decisions_page(USER_A, limit=2, before=before))
        if not page:
            break
        seen.extend(r["id"] for r in page)
        before = next_cursor
        if next_cursor is None:
            break

    assert sorted(seen) == sorted(ids)
    assert len(seen) == len(set(seen))


def test_existing_get_decisions_callers_are_unaffected_by_the_new_param(monkeypatch):
    """_get_decisions (not _get_decisions_page) is called by the pre-
    existing /decisions route, bias analysis, and the mentor context —
    none of them pass `before`. Confirms the plain-list contract they
    rely on is untouched."""
    db = _db(monkeypatch)
    db.seed("investment_decisions", {"user_id": USER_A, "ticker": "MSFT", "action": "sell", "trigger": "manual", "created_at": "2026-01-01T00:00:00+00:00"})
    rows = _run(decisions._get_decisions(USER_A, limit=10))
    assert isinstance(rows, list)
    assert len(rows) == 1


def test_page_never_returns_another_users_rows(monkeypatch):
    db = _db(monkeypatch)
    db.seed("investment_decisions", {"user_id": USER_A, "ticker": "AAPL", "action": "buy", "trigger": "manual", "created_at": "2026-01-01T00:00:00+00:00"})
    db.seed("investment_decisions", {"user_id": USER_B, "ticker": "AAPL", "action": "sell", "trigger": "manual", "created_at": "2026-01-02T00:00:00+00:00"})
    page, _ = _run(decisions._get_decisions_page(USER_A))
    assert len(page) == 1
    assert page[0]["user_id"] == USER_A


# ── Fase C.1: _get_decisions still swallows; _fetch_decisions_or_raise doesn't ──

def test_get_decisions_still_swallows_a_real_failure(monkeypatch):
    """Pins the exact pre-existing contract its 4 real callers depend on
    (2026-08-26 audit) — unchanged by Fase C.1."""
    class _BoomTable:
        def select(self, *_a, **_k):
            return self

        def eq(self, *_a, **_k):
            return self

        def order(self, *_a, **_k):
            return self

        def limit(self, *_a, **_k):
            return self

    class _BoomDB:
        def table(self, _name):
            return _BoomTable()

    async def _boom_run_query(_q):
        raise RuntimeError("connection reset")

    monkeypatch.setattr(decisions, "get_supabase", lambda: _BoomDB())
    monkeypatch.setattr(decisions, "run_query", _boom_run_query)
    rows = _run(decisions._get_decisions(USER_A, limit=10))
    assert rows == []


def test_fetch_decisions_or_raise_propagates_the_same_failure(monkeypatch):
    """The one new caller (Vault Overview) needs the opposite contract —
    confirms _fetch_decisions_or_raise does NOT swallow it."""
    class _BoomTable:
        def select(self, *_a, **_k):
            return self

        def eq(self, *_a, **_k):
            return self

        def order(self, *_a, **_k):
            return self

        def limit(self, *_a, **_k):
            return self

    class _BoomDB:
        def table(self, _name):
            return _BoomTable()

    async def _boom_run_query(_q):
        raise RuntimeError("connection reset")

    monkeypatch.setattr(decisions, "get_supabase", lambda: _BoomDB())
    monkeypatch.setattr(decisions, "run_query", _boom_run_query)
    try:
        _run(decisions._fetch_decisions_or_raise(USER_A, limit=10))
        assert False, "expected the failure to propagate"
    except RuntimeError as exc:
        assert "connection reset" in str(exc)
