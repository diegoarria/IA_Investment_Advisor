"""Nuvos Vault, Fase 2A — search/filter backend over library_items.
Same fake-Supabase convention as the rest of this codebase's library/
vault_links tests. Filtering by ticker (including entity_refs) and by
free-text query happens in app code, not pushed into the PostgREST query
string — see the comment above _SEARCH_FETCH_CAP in library.py for why.
These tests exercise exactly that app-level logic."""
import asyncio
import uuid

import pytest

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

    def execute(self):
        if hasattr(self, "_insert_row"):
            row = {**self._insert_row}
            row.setdefault("id", str(uuid.uuid4()))
            self.db.rows.append(row)
            return _FakeResult([row])
        matched = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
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


def _save(user_id, **kwargs):
    defaults = dict(item_type="note", title="t", entity_refs=[])
    defaults.update(kwargs)
    return _run(library.save_item(library.LibraryItemCreate(**defaults), user_id=user_id))


# ── Búsqueda de texto libre ─────────────────────────────────────────────

def test_q_matches_title_case_insensitively(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="Tesis sobre Microsoft")
    _save(USER_A, title="Nota sobre Apple")
    result = _run(library.list_items(q="microsoft", user_id=USER_A))
    assert len(result["items"]) == 1
    assert result["items"][0]["title"] == "Tesis sobre Microsoft"


def test_q_matches_body_too(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="Nota", body="Margen de seguridad amplio en NVDA")
    _save(USER_A, title="Otra nota", body="nada relevante")
    result = _run(library.list_items(q="margen de seguridad", user_id=USER_A))
    assert len(result["items"]) == 1


def test_q_with_no_matches_returns_empty_not_an_error(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="Nota")
    result = _run(library.list_items(q="inexistente", user_id=USER_A))
    assert result["items"] == []
    assert result["total"] == 0


# ── Filtro por ticker, incluyendo entity_refs ──────────────────────────────

def test_ticker_filter_matches_primary_ticker_column(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, ticker="AAPL", title="Análisis AAPL")
    _save(USER_A, ticker="MSFT", title="Análisis MSFT")
    result = _run(library.list_items(ticker="aapl", user_id=USER_A))
    assert len(result["items"]) == 1
    assert result["items"][0]["ticker"] == "AAPL"


def test_ticker_filter_matches_entity_refs_for_comparison_style_items(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="VOO vs QQQ", entity_refs=[{"type": "ticker", "value": "VOO"}, {"type": "ticker", "value": "QQQ"}])
    _save(USER_A, title="Solo nota de AAPL", ticker="AAPL")
    result = _run(library.list_items(ticker="QQQ", user_id=USER_A))
    assert len(result["items"]) == 1
    assert result["items"][0]["title"] == "VOO vs QQQ"


def test_item_type_filter_still_works_combined_with_ticker(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, item_type="note", ticker="AAPL", title="nota AAPL")
    _save(USER_A, item_type="bookmark", ticker="AAPL", title="bookmark AAPL")
    result = _run(library.list_items(ticker="AAPL", item_type="bookmark", user_id=USER_A))
    assert len(result["items"]) == 1
    assert result["items"][0]["item_type"] == "bookmark"


# ── Paginación ──────────────────────────────────────────────────────────

def test_pagination_limit_and_offset(monkeypatch):
    _db(monkeypatch)
    for i in range(5):
        _save(USER_A, title=f"nota {i}")
    page1 = _run(library.list_items(limit=2, offset=0, user_id=USER_A))
    page2 = _run(library.list_items(limit=2, offset=2, user_id=USER_A))
    assert len(page1["items"]) == 2
    assert len(page2["items"]) == 2
    assert page1["total"] == 5
    assert page1["items"] != page2["items"]


def test_limit_is_clamped_to_200(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="una nota")
    result = _run(library.list_items(limit=10000, user_id=USER_A))
    assert result["limit"] == 200


# ── Aislamiento entre usuarios ──────────────────────────────────────────

def test_search_never_crosses_users(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="Tesis Microsoft de A")
    _save(USER_B, title="Tesis Microsoft de B")
    result = _run(library.list_items(q="microsoft", user_id=USER_A))
    assert len(result["items"]) == 1
    assert "de A" in result["items"][0]["title"]


# ── Facets ──────────────────────────────────────────────────────────────

def test_facets_counts_item_types_and_tickers(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, item_type="note", ticker="AAPL", title="a")
    _save(USER_A, item_type="note", ticker="AAPL", title="b")
    _save(USER_A, item_type="bookmark", ticker="MSFT", title="c")
    facets = _run(library.get_facets(user_id=USER_A))
    types = {f["value"]: f["count"] for f in facets["item_types"]}
    tickers = {f["value"]: f["count"] for f in facets["tickers"]}
    assert types == {"note": 2, "bookmark": 1}
    assert tickers == {"AAPL": 2, "MSFT": 1}


def test_facets_counts_entity_refs_tickers_too(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, title="VOO vs QQQ", entity_refs=[{"type": "ticker", "value": "VOO"}, {"type": "ticker", "value": "QQQ"}])
    facets = _run(library.get_facets(user_id=USER_A))
    tickers = {f["value"]: f["count"] for f in facets["tickers"]}
    assert tickers == {"VOO": 1, "QQQ": 1}


def test_facets_never_cross_users(monkeypatch):
    _db(monkeypatch)
    _save(USER_A, ticker="AAPL", title="de A")
    _save(USER_B, ticker="TSLA", title="de B")
    facets = _run(library.get_facets(user_id=USER_A))
    tickers = {f["value"] for f in facets["tickers"]}
    assert tickers == {"AAPL"}


def test_facets_empty_library_returns_empty_lists_not_an_error(monkeypatch):
    _db(monkeypatch)
    facets = _run(library.get_facets(user_id=USER_A))
    assert facets == {"item_types": [], "tickers": []}
