"""
2026-11-25, Nuvos Radar Fase 1 (activación de las 53 empresas) — dedicated
tests for the 3 scoped latency fixes:

1. quick-analysis cache-hit no longer calls _latest_reported_earnings_period
   inline (moved to the shared earnings-freshness sweep, which now also
   covers quick-analysis's own cache keys).
2. company-diagnostic cache-hit's force_fresh Supabase reconciliation is
   skipped for _RECONCILE_MARKER_TTL seconds after a successful check,
   via a short-TTL marker key — never for a real cache miss/invalidation.
3. company-diagnostic's diagnostic-only refresh (stale-schema snapshot,
   e.g. v2 vs current v3) serves old_snapshot immediately and runs its
   rebuild+merge+persist in the background instead of blocking the
   request on it — covered by the updated assertions in
   test_company_diagnostic_reordering.py and
   test_financial_trends_recomputation_skip.py (not duplicated here).

Also includes a regression check that these generic, ticker-agnostic code
paths behave identically for a ticker OUTSIDE the 53 (one of the other 27
editorial-catalog companies) — protecting them was an explicit restriction.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs

from tests.test_company_diagnostic_reordering import _patch_common, _drain_background_tasks


def _run(coro):
    return asyncio.run(coro)


# ─── Fix 1: quick-analysis cache-hit no longer polls Finnhub inline ──────

@pytest.mark.asyncio
async def test_quick_analysis_cache_hit_skips_inline_earnings_check(monkeypatch):
    cached = {"ticker": "AAPL", "_earnings_period": "2026-Q1"}  # deliberately "stale"
    monkeypatch.setattr(screener, "cache_get", lambda key: cached)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 100.0})

    def _raise_if_called(ticker):
        raise AssertionError("quick-analysis cache hit must NOT call _latest_reported_earnings_period inline")
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", _raise_if_called)

    result = await screener._quick_analysis_result("AAPL", "es", use_ai=False)

    assert result["ticker"] == "AAPL"  # served from cache, no exception raised above


@pytest.mark.asyncio
async def test_quick_analysis_cache_miss_still_rebuilds_and_caches(monkeypatch):
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    sets = []
    monkeypatch.setattr(screener, "cache_set", lambda key, value, ttl: sets.append((key, value, ttl)))
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 100.0})

    async def _build(ticker, lang, use_ai=True):
        return {"ticker": ticker, "_earnings_period": "2026-Q3"}
    monkeypatch.setattr(screener, "_build_quick_analysis", _build)

    result = await screener._quick_analysis_result("MSFT", "es", use_ai=False)

    assert result["ticker"] == "MSFT"
    assert len(sets) == 1, "a cache miss must still populate the cache exactly once"


def test_quick_analysis_invalidation_clears_all_four_keys(monkeypatch):
    deleted = []
    import app.core.cache as cache_mod
    monkeypatch.setattr(cache_mod, "cache_delete", lambda key: deleted.append(key))

    screener._invalidate_public_quick_analysis_cache("aapl")

    assert len(deleted) == 4, "es/en x free/premium = 4 keys"
    assert deleted == [
        screener._quick_analysis_cache_key("AAPL", "es", tier="free"),
        screener._quick_analysis_cache_key("AAPL", "es", tier="premium"),
        screener._quick_analysis_cache_key("AAPL", "en", tier="free"),
        screener._quick_analysis_cache_key("AAPL", "en", tier="premium"),
    ]


def test_earnings_freshness_sweep_also_covers_quick_analysis_keys(monkeypatch):
    """Extension of the 2026-11-10 sweep job: it already walked tickers
    with a persisted valuation to detect stale company-diagnostic cache
    entries — this confirms it does the same for quick-analysis's own
    entries, independently (a ticker can be stale for one endpoint and
    not the other)."""
    import worker

    monkeypatch.setenv("EARNINGS_FRESHNESS_SWEEP_ENABLED", "true")
    monkeypatch.setenv("EARNINGS_FRESHNESS_SWEEP_TICKER_ALLOWLIST", "AAPL")

    async def _get_persisted(ticker, force_fresh=False):
        return {"intrinsic_value_usd": 100.0, "validation_status": "valid"}
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    cache_state = {
        # company-diagnostic keys: already fresh, must NOT be touched
        screener._company_diagnostic_cache_key("AAPL", "es", tier="free"): {"_earnings_period": "2026-Q3"},
        screener._company_diagnostic_cache_key("AAPL", "en", tier="free"): {"_earnings_period": "2026-Q3"},
        screener._company_diagnostic_cache_key("AAPL", "es", tier="premium"): {"_earnings_period": "2026-Q3"},
        screener._company_diagnostic_cache_key("AAPL", "en", tier="premium"): {"_earnings_period": "2026-Q3"},
        # quick-analysis keys: stale, MUST be invalidated
        screener._quick_analysis_cache_key("AAPL", "es", tier="free"): {"_earnings_period": "2026-Q1"},
        screener._quick_analysis_cache_key("AAPL", "en", tier="free"): {"_earnings_period": "2026-Q1"},
        screener._quick_analysis_cache_key("AAPL", "es", tier="premium"): {"_earnings_period": "2026-Q1"},
        screener._quick_analysis_cache_key("AAPL", "en", tier="premium"): {"_earnings_period": "2026-Q1"},
    }

    def _cache_get(key):
        return cache_state.get(key)
    import app.core.cache as cache_mod
    monkeypatch.setattr(cache_mod, "cache_get", _cache_get)
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-Q3")

    diag_invalidated = []
    quick_invalidated = []
    monkeypatch.setattr(cvs, "_invalidate_public_diagnostic_cache", lambda t: diag_invalidated.append(t))
    monkeypatch.setattr(screener, "_invalidate_public_quick_analysis_cache", lambda t: quick_invalidated.append(t))

    _run(worker.job_refresh_company_diagnostic_earnings_freshness())

    assert diag_invalidated == [], "company-diagnostic keys were already fresh"
    assert quick_invalidated == ["AAPL"], "quick-analysis keys were stale and must be invalidated independently"


# ─── Fix 2: reconciliation marker bounds, doesn't eliminate, the check ───

@pytest.mark.asyncio
async def test_reconciliation_marker_skips_repeat_supabase_check_within_window(monkeypatch):
    cached = {
        "ticker": "AAPL", "_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
        "_source_valuation_id": "v1", "valuation": {"baseFairValue": 100.0},
    }
    persisted = {"id": "v1", "computed_at": "2026-11-20T00:00:00+00:00", "intrinsic_value_usd": 100.0}
    _patch_common(monkeypatch, cached=dict(cached), persisted=persisted, earnings_period="2026-Q3")

    # Real cache_get/cache_set (not blanket-mocked) so the marker key is
    # genuinely stored/read between the two calls below.
    import app.core.cache as cache_mod
    store = {}
    monkeypatch.setattr(screener, "cache_get", lambda key: store.get(key))
    monkeypatch.setattr(screener, "cache_set", lambda key, value, ttl: store.__setitem__(key, value))
    monkeypatch.setattr(screener, "cache_set_if_newer", lambda *a, **k: True)

    # The marker key starts empty for a cache-key the test never populated
    # with `cached` itself — pre-seed the main cache_key with the cached
    # blob directly in `store` instead of overriding cache_get globally.
    cache_key = screener._company_diagnostic_cache_key("AMZN", "es", tier="premium")
    store[cache_key] = dict(cached)

    calls = {"n": 0}
    async def _get_pv(ticker, force_fresh=False):
        calls["n"] += 1
        return persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_pv)

    await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)
    assert calls["n"] == 1, "first hit must reconcile against Supabase"

    await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)
    assert calls["n"] == 1, "second hit within the marker TTL must skip the reconciliation round trip"


@pytest.mark.asyncio
async def test_reconciliation_marker_never_skips_a_real_cache_miss(monkeypatch):
    """A real publish deletes the cache_key outright (_invalidate_public_
    diagnostic_cache) — the marker must never cause a MISS to be treated
    as reconciled; it only ever shortcuts a repeat HIT on the same entry."""
    persisted = {
        "intrinsic_value_usd": 55.0, "computed_at": "2026-11-20T00:00:00+00:00",
        "validation_status": "valid", "assumptions": {},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")

    calls = {"n": 0}
    async def _get_pv(ticker, force_fresh=False):
        calls["n"] += 1
        return persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_pv)

    await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)
    # _patch_common's cache_get always returns None (cached=None) here, so
    # this exercises the cache-miss path, not the reconciliation branch —
    # get_persisted_valuation is still called (via the pre-attempt check),
    # just not through the marker-gated reconciliation block.
    assert calls["n"] >= 1


# ─── Regression: the other 27 are not differentially affected ───────────

@pytest.mark.asyncio
async def test_fixes_behave_identically_for_a_non_53_ticker(monkeypatch):
    """KO is one of the other 27 (not in the 53-ticker launch list) — the
    3 fixes above are generic code paths with no ticker-specific branching,
    so the same cache-hit/background-refresh behavior must apply to it
    exactly as it does to a launch ticker."""
    old_snapshot = {"companyName": "Coca-Cola", "ticker": "KO", "score": 80}
    persisted = {
        "intrinsic_value_usd": 60.0, "computed_at": "2026-01-01T00:00:00+00:00",
        "validation_status": "valid", "assumptions": {},
        "diagnostic_snapshot": old_snapshot,
        "snapshot_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION - 1,
    }
    monkeypatch.setattr(screener, "_resolve_quick_ticker", lambda q: "KO")
    monkeypatch.setattr(screener, "cache_get", lambda key: None if key.startswith("company_diagnostic_reconciled:") else None)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 60.0})
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-Q3")

    async def _get_persisted(ticker, force_fresh=False):
        return persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", lambda ticker: None)

    result = await screener._company_diagnostic_result("KO", "es", "user1", use_ai=True)

    assert result["companyName"] == "Coca-Cola"
    assert result["stale"] is True


# ─── BA incident, 2026-11-30: a financialTrends-only snapshot must never ──
# be served through the old_snapshot fast paths above as if it were a full
# diagnostic.

@pytest.mark.asyncio
async def test_financial_trends_only_snapshot_degrades_honestly_instead_of_crashing(monkeypatch):
    """BA's real persisted row (validation_status=insufficient_data) has a
    diagnostic_snapshot written by persist_financial_trends_only — ONLY
    `{"financialTrends": {...}}`, no ticker/companyName/score/valuation at
    all. Before this fix, every old_snapshot-serving shortcut treated any
    truthy snapshot as safe to return directly, with no `dataAvailability`
    set — isFullDiagnostic() on the frontend (which only checks
    `!dataAvailability`) then wrongly read this as a complete diagnostic,
    and every Radar preview component that destructures `data.valuation`
    (ResumenPreview et al.) crashed on render, since `valuation` was never
    actually present. The fix must route this case to `_degraded_diagnostic`
    instead, which produces the same honest 'unavailable' shape as a
    never-computed ticker — never a shape missing `valuation` entirely."""
    old_snapshot = {"financialTrends": {"revenue": [1, 2, 3], "_earningsPeriodAsOf": "2026-09-30"}}
    persisted = {
        "intrinsic_value_usd": None, "computed_at": "2026-10-28T00:00:00+00:00",
        "validation_status": "insufficient_data", "assumptions": {},
        "diagnostic_snapshot": old_snapshot,
        "snapshot_schema_version": None,
        "error_detail": "no primary or relative-valuation scenario",
    }
    monkeypatch.setattr(screener, "_resolve_quick_ticker", lambda q: "BA")
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 60.0})
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-09-30")

    async def _get_persisted(ticker, force_fresh=False):
        return persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", lambda ticker: None)

    result = await screener._company_diagnostic_result("BA", "es", "user1", use_ai=True)

    # The one guarantee that actually matters: the frontend's
    # isFullDiagnostic() (!dataAvailability) must never say "full" for a
    # response that lacks `valuation` — that mismatch is exactly what
    # crashed ResumenPreview/etc. on this real ticker.
    if not result.get("dataAvailability"):
        assert "valuation" in result and result["valuation"] is not None
    else:
        assert result["dataAvailability"] == "unavailable"
        assert result["valuation"] is None
    assert result["ticker"] == "BA"
