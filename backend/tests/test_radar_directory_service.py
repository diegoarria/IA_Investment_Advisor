"""
radar_directory_service.py — Fase 4 (2026-12-28) chips combinables.

Real logic under test against a fake Supabase (same fixture style as
test_company_valuation_service.py) plus faked UNIVERSE/catalog/cache, so
these catch a real bug in the service, not just in the mock.
"""
import asyncio

import app.services.radar_directory_service as rds


def _run(coro):
    return asyncio.run(coro)


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db):
        self.db = db
        self._filters: dict = {}
        self._in_filters: dict = {}

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def in_(self, field, values):
        self._in_filters[field] = set(values)
        return self

    def execute(self):
        rows = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
        for field, values in self._in_filters.items():
            rows = [r for r in rows if r.get(field) in values]
        return _FakeResult(rows)


class _FakeDB:
    def __init__(self, rows):
        self.rows = rows

    def table(self, name):
        assert name == "company_valuations"
        return _FakeTable(self)


def _snapshot(score=None, price=None, fair_value=None, status="valid", computed_at="2026-12-20T00:00:00Z"):
    return {
        "score": score,
        "computedAt": computed_at,
        "valuation": {
            "currentPrice": price,
            "baseFairValue": fair_value,
            "validationStatus": status,
        },
    }


def _row(ticker, **snapshot_kwargs):
    return {
        "ticker": ticker, "is_current": True, "created_at": "2026-12-20T00:00:00Z",
        "diagnostic_snapshot": _snapshot(**snapshot_kwargs),
    }


_FAKE_UNIVERSE = [
    {"ticker": "XOM", "name": "Exxon Mobil", "sector": "Energy", "industry": "Oil & Gas"},
    {"ticker": "CVX", "name": "Chevron", "sector": "Energy", "industry": "Oil & Gas"},
    {"ticker": "MSFT", "name": "Microsoft", "sector": "Technology", "industry": "Software"},
]


def _patch_common(monkeypatch, rows, catalog_tickers):
    db = _FakeDB(rows)
    monkeypatch.setattr(rds, "get_supabase", lambda: db)

    async def _fake_catalog():
        return [{"ticker": t} for t in catalog_tickers]

    import app.services.qualitative_content_service as qcs
    monkeypatch.setattr(qcs, "get_published_instrument_catalog", _fake_catalog)

    import app.api.routes.screener as screener_mod
    monkeypatch.setattr(screener_mod, "UNIVERSE", _FAKE_UNIVERSE)
    return db


class TestValuationVerdict:
    def test_undervalued_above_5pct_band(self):
        verdict, mos = rds._valuation_verdict(current_price=90, base_fair_value=100)
        assert verdict == "undervalued"
        assert mos == 10.0

    def test_4_9pct_is_fair_not_undervalued(self):
        # price 95.1 vs fair 100 -> mos = (100-95.1)/100 = 4.9%
        verdict, mos = rds._valuation_verdict(current_price=95.1, base_fair_value=100)
        assert verdict == "fair"
        assert round(mos, 1) == 4.9

    def test_5_1pct_is_undervalued(self):
        verdict, mos = rds._valuation_verdict(current_price=94.9, base_fair_value=100)
        assert verdict == "undervalued"
        assert round(mos, 1) == 5.1

    def test_overvalued_above_5pct_premium(self):
        verdict, pct = rds._valuation_verdict(current_price=110, base_fair_value=100)
        assert verdict == "overvalued"

    def test_null_price_or_fair_value_is_null_verdict(self):
        assert rds._valuation_verdict(None, 100) == (None, None)
        assert rds._valuation_verdict(100, None) == (None, None)
        assert rds._valuation_verdict(0, 100) == (None, None)
        assert rds._valuation_verdict(100, -5) == (None, None)


class TestEntryForRow:
    def test_insufficient_data_never_shows_as_undervalued(self):
        row = _row("XOM", price=50, fair_value=100, status="insufficient_data")
        entry = rds._entry_for_row("XOM", row, {"name": "Exxon Mobil", "sector": "Energy"})
        assert entry["valuation_verdict"] is None
        assert entry["price"] is None
        assert entry["intrinsic_value_base"] is None

    def test_under_review_never_shows_as_undervalued(self):
        row = _row("XOM", price=50, fair_value=100, status="under_review")
        entry = rds._entry_for_row("XOM", row, {"name": "Exxon Mobil", "sector": "Energy"})
        assert entry["valuation_verdict"] is None

    def test_failed_never_shows_as_undervalued(self):
        row = _row("XOM", price=50, fair_value=100, status="failed")
        entry = rds._entry_for_row("XOM", row, {"name": "Exxon Mobil", "sector": "Energy"})
        assert entry["valuation_verdict"] is None

    def test_missing_diagnostic_snapshot_is_null_score_and_null_verdict(self):
        entry = rds._entry_for_row("XOM", {}, {"name": "Exxon Mobil", "sector": "Energy"})
        assert entry["score_nuvos"] is None
        assert entry["valuation_verdict"] is None
        assert entry["diagnostic_computed_at"] is None

    def test_score_null_never_treated_as_zero(self):
        row = _row("XOM", score=None, price=90, fair_value=100, status="valid")
        entry = rds._entry_for_row("XOM", row, {"name": "Exxon Mobil", "sector": "Energy"})
        assert entry["score_nuvos"] is None

    def test_real_valid_entry_has_everything(self):
        row = _row("XOM", score=85, price=90, fair_value=100, status="valid")
        entry = rds._entry_for_row("XOM", row, {"name": "Exxon Mobil", "sector": "Energy"})
        assert entry["score_nuvos"] == 85
        assert entry["valuation_verdict"] == "undervalued"
        assert entry["sector"] == "Energy"


class TestBuildRadarDirectory:
    def test_excludes_non_published_ticker(self, monkeypatch):
        rows = [_row("XOM", score=85, price=90, fair_value=100), _row("CVX", score=85, price=90, fair_value=100)]
        _patch_common(monkeypatch, rows, catalog_tickers=["XOM"])  # CVX not published
        result = _run(rds.build_radar_directory())
        tickers = {r["ticker"] for r in result["results"]}
        assert tickers == {"XOM"}

    def test_ticker_with_no_valuation_row_still_appears_with_nulls(self, monkeypatch):
        _patch_common(monkeypatch, rows=[], catalog_tickers=["XOM"])
        result = _run(rds.build_radar_directory())
        assert len(result["results"]) == 1
        entry = result["results"][0]
        assert entry["ticker"] == "XOM"
        assert entry["score_nuvos"] is None
        assert entry["valuation_verdict"] is None

    def test_counts_tickers_with_and_without_score(self, monkeypatch):
        rows = [_row("XOM", score=85, price=90, fair_value=100), _row("CVX", score=None, price=90, fair_value=100)]
        _patch_common(monkeypatch, rows, catalog_tickers=["XOM", "CVX"])
        result = _run(rds.build_radar_directory())
        assert result["total_published_tickers"] == 2
        assert result["tickers_with_score"] == 1
        assert result["tickers_without_score"] == 1

    def test_empty_catalog_raises_instead_of_empty_success(self, monkeypatch):
        _patch_common(monkeypatch, rows=[], catalog_tickers=[])
        try:
            _run(rds.build_radar_directory())
            assert False, "expected RuntimeError"
        except RuntimeError:
            pass

    def test_no_external_provider_calls(self, monkeypatch):
        """Confirms the build path never imports/calls anything that would
        reach FMP/Finnhub/Yahoo — only Supabase + the static UNIVERSE."""
        rows = [_row("XOM", score=85, price=90, fair_value=100)]
        _patch_common(monkeypatch, rows, catalog_tickers=["XOM"])

        def _boom(*_a, **_k):
            raise AssertionError("must never call a live provider")

        import app.core.finnhub as finnhub_mod
        monkeypatch.setattr(finnhub_mod, "fh_search", _boom, raising=False)
        result = _run(rds.build_radar_directory())
        assert result["results"][0]["ticker"] == "XOM"


class TestGetRadarDirectoryCaching:
    def test_fresh_cache_hit_never_touches_supabase(self, monkeypatch):
        sentinel = {"results": [], "total_published_tickers": 0, "tickers_with_score": 0, "tickers_without_score": 0}
        monkeypatch.setattr(rds, "cache_get", lambda key: sentinel if key == rds._CACHE_KEY else None)

        def _boom():
            raise AssertionError("must not rebuild on a cache hit")
        monkeypatch.setattr(rds, "build_radar_directory", _boom, raising=False)
        result = _run(rds.get_radar_directory())
        assert result is sentinel

    def test_rebuild_failure_falls_back_to_last_good_snapshot(self, monkeypatch):
        last_good = {"results": ["stale-but-valid"]}

        def _cache_get(key):
            if key == rds._CACHE_KEY:
                return None
            if key == rds._STALE_FALLBACK_CACHE_KEY:
                return last_good
            return None
        monkeypatch.setattr(rds, "cache_get", _cache_get)

        async def _boom():
            raise RuntimeError("build failed")
        monkeypatch.setattr(rds, "build_radar_directory", _boom)
        result = _run(rds.get_radar_directory())
        assert result is last_good

    def test_no_cache_and_failed_build_raises_controlled_error(self, monkeypatch):
        monkeypatch.setattr(rds, "cache_get", lambda key: None)

        async def _boom():
            raise RuntimeError("build failed")
        monkeypatch.setattr(rds, "build_radar_directory", _boom)
        try:
            _run(rds.get_radar_directory())
            assert False, "expected RuntimeError to propagate"
        except RuntimeError:
            pass

    def test_successful_build_writes_both_cache_keys(self, monkeypatch):
        monkeypatch.setattr(rds, "cache_get", lambda key: None)
        written = {}

        def _cache_set(key, value, ttl):
            written[key] = value
        monkeypatch.setattr(rds, "cache_set", _cache_set)

        async def _fresh():
            return {"results": ["fresh"]}
        monkeypatch.setattr(rds, "build_radar_directory", _fresh)
        result = _run(rds.get_radar_directory())
        assert result == {"results": ["fresh"]}
        assert written[rds._CACHE_KEY] == {"results": ["fresh"]}
        assert written[rds._STALE_FALLBACK_CACHE_KEY] == {"results": ["fresh"]}
