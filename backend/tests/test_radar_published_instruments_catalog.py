"""
GET /api/radar/published-instruments (Radar Mobile parity, Fase 1,
approved contract 2026-12-09) — qcs.get_published_instrument_catalog()
and the thin route wrapper in app/api/routes/radar_catalog.py.

Real logic under test against the same fake Supabase harness
test_qualitative_content_service.py already uses, so these catch real
service bugs (filtering, dedup, ordering, the GOOG/GOOGL exception), not
just mock bugs.
"""
import asyncio
import uuid

import app.services.qualitative_content_service as qcs
import app.core.cache as cache_mod


def _run(coro):
    return asyncio.run(coro)


def _clear_cache():
    cache_mod._mem.clear()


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

    def limit(self, n):
        self._limit = n
        return self

    def execute(self):
        rows = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
        if self._limit:
            rows = rows[: self._limit]
        return _FakeResult(rows)


class _FakeDB:
    def __init__(self):
        self.rows: list[dict] = []

    def table(self, name):
        assert name == "company_qualitative_content"
        return _FakeTable(self)


def _row(ticker, summary="Resumen real con suficiente longitud para no ser trivial.", **overrides):
    base = {
        "ticker": ticker,
        "version": 1,
        "review_status": "published",
        "is_current": True,
        "business_model_summary": summary,
    }
    base.update(overrides)
    return base


# ── filtering ────────────────────────────────────────────────────────────

def test_excludes_draft_and_reviewed_rows(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("AAPL", review_status="draft"))
    db.rows.append(_row("MSFT", review_status="reviewed"))
    db.rows.append(_row("NVDA", review_status="published"))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    tickers = [e["ticker"] for e in result]
    assert tickers == ["NVDA"]


def test_excludes_non_current_rows(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("AAPL", is_current=False))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert result == []


def test_excludes_empty_or_whitespace_only_summary(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("AAPL", summary=""))
    db.rows.append(_row("MSFT", summary="   \n\t  "))
    db.rows.append(_row("NVDA", summary="Un resumen real y no vacío."))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert [e["ticker"] for e in result] == ["NVDA"]


def test_excludes_null_summary(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("AAPL", summary=None))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert result == []


# ── dedup + ordering ────────────────────────────────────────────────────

def test_no_duplicates_even_if_query_returns_dupe_rows(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("AAPL"))
    db.rows.append(_row("AAPL"))  # defensive: shouldn't happen given the real partial-unique index, but must never double-count
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert [e["ticker"] for e in result] == ["AAPL"]


def test_deterministic_ticker_order(monkeypatch):
    db = _FakeDB()
    # Deliberately excludes GOOGL here — its Alphabet/GOOG auto-add
    # exception is covered by its own dedicated test below; mixing it
    # into this one would make this test couple two unrelated behaviors.
    for t in ["NVDA", "AAPL", "MSFT", "JPM"]:
        db.rows.append(_row(t))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert [e["ticker"] for e in result] == sorted(["NVDA", "AAPL", "MSFT", "JPM"])


# ── GOOG / GOOGL ─────────────────────────────────────────────────────────

def test_goog_appears_independently_alongside_googl(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("GOOGL"))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    by_ticker = {e["ticker"]: e for e in result}
    assert set(by_ticker) == {"GOOG", "GOOGL"}
    # Same issuer_key — documents the shared qualitative content — but
    # two distinct catalog entries, never merged into one.
    assert by_ticker["GOOG"]["issuer_key"] == by_ticker["GOOGL"]["issuer_key"] == "ALPHABET"
    assert by_ticker["GOOG"] is not by_ticker["GOOGL"]


def test_goog_absent_when_googl_itself_is_not_published(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("GOOGL", review_status="draft"))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert result == []  # no fabricated GOOG entry when there's no real published content behind it


def test_non_alphabet_ticker_has_null_issuer_key(monkeypatch):
    db = _FakeDB()
    db.rows.append(_row("AAPL"))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert result == [{"ticker": "AAPL", "issuer_key": None}]


# ── empty + error handling ──────────────────────────────────────────────

def test_empty_catalog_when_nothing_published(monkeypatch):
    db = _FakeDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert result == []


def test_supabase_failure_degrades_to_empty_list_never_raises(monkeypatch):
    def _boom():
        raise RuntimeError("connection reset")
    monkeypatch.setattr(qcs, "get_supabase", _boom)
    _clear_cache()

    result = _run(qcs.get_published_instrument_catalog())
    assert result == []


# ── caching (Fase 13, optimización de rendimiento, 2026-12-14) ─────────
# This endpoint is hit on every Home/Radar catalog load (Mobile + Web);
# before this phase it had no caching at all, unlike every sibling read
# in this file. These tests cover the 3 real behaviors that matter: a
# fresh hit skips Supabase entirely, an empty result is never cached
# (so a real publish is never masked by a stale empty catalog), and
# publish_version explicitly invalidates it.

class _CountingDB(_FakeDB):
    """Same fake Supabase harness, but counts real `execute()` calls so
    a cache hit can be asserted by call count, not just by result."""
    def __init__(self):
        super().__init__()
        self.query_count = 0

    def table(self, name):
        assert name == "company_qualitative_content"
        table = _FakeTable(self)
        real_execute = table.execute

        def _counting_execute():
            self.query_count += 1
            return real_execute()

        table.execute = _counting_execute
        return table


def test_fresh_cache_hit_never_queries_supabase_again(monkeypatch):
    db = _CountingDB()
    db.rows.append(_row("NVDA"))
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    first = _run(qcs.get_published_instrument_catalog())
    second = _run(qcs.get_published_instrument_catalog())

    assert first == second
    assert db.query_count == 1  # the 2nd call was served entirely from cache


def test_empty_result_is_never_cached(monkeypatch):
    db = _CountingDB()
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    _clear_cache()

    first = _run(qcs.get_published_instrument_catalog())
    second = _run(qcs.get_published_instrument_catalog())

    assert first == [] and second == []
    # a genuinely-empty catalog must never linger in cache for the full
    # TTL — each call here really reached Supabase, never served stale.
    assert db.query_count == 2

# The "publish_version invalidates the catalog cache" case needs the
# fuller create_draft→mark_reviewed→publish_version harness, which
# already exists in test_qualitative_content_service.py — see
# test_publish_version_invalidates_the_catalog_cache there, rather than
# re-building that harness here.


# ── route wrapper (officialName / aliases / response shape) ────────────

def test_route_shapes_response_with_official_name_and_empty_aliases(monkeypatch):
    import app.api.routes.radar_catalog as route_mod

    async def _fake_catalog():
        return [{"ticker": "AAPL", "issuer_key": None}, {"ticker": "GOOG", "issuer_key": "ALPHABET"}]
    monkeypatch.setattr(route_mod.qcs, "get_published_instrument_catalog", _fake_catalog)

    result = _run(route_mod.get_published_instruments())
    instruments = {e["ticker"]: e for e in result["instruments"]}
    assert instruments["AAPL"]["aliases"] == []
    assert instruments["AAPL"]["issuerKey"] is None
    assert instruments["GOOG"]["issuerKey"] == "ALPHABET"
    # officialName never crashes/blocks even if UNIVERSE lookup fails or
    # a ticker isn't in it — falls back to the bare ticker, never a
    # fabricated name.
    assert isinstance(instruments["AAPL"]["officialName"], str) and instruments["AAPL"]["officialName"]


def test_route_never_raises_when_universe_import_fails(monkeypatch):
    import app.api.routes.radar_catalog as route_mod

    async def _fake_catalog():
        return [{"ticker": "ZZZZ_NOT_REAL", "issuer_key": None}]
    monkeypatch.setattr(route_mod.qcs, "get_published_instrument_catalog", _fake_catalog)

    result = _run(route_mod.get_published_instruments())
    assert result["instruments"][0]["officialName"] == "ZZZZ_NOT_REAL"  # bare-ticker fallback, not a crash
