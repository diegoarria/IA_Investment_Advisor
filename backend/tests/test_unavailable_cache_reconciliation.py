"""
Nuvos Radar — Quality Week P0 (2026-12-07): AAPL/MSFT/MCD and 25 other
confirmed-published tickers had a real, current, `valid` valuation
persisted in Supabase (computed weeks earlier) but the public
`/company-diagnostic/public` endpoint kept answering `dataAvailability:
"unavailable"` with every other field null — confirmed live via repeated
production calls (some tickers self-healed after a few hits, others
stayed stuck across 6 consecutive attempts).

Root cause: the cache-hit reconciliation path only ever ran
`_apply_authoritative_valuation_diagnostic`, which PATCHES an existing
presentable shape (it requires `pillarScores` to already be a non-empty
dict before touching score/scoreLabel/badges, and never touches
`dataAvailability` itself at all). A Redis entry cached back when the
ticker genuinely had no valuation (`dataAvailability: "unavailable"`,
every other field `None`) has nothing in it for that function to patch —
so the ticker kept showing "unavailable" forever, for up to the cache's
2-year TTL, even once a real valuation was computed and persisted.

This file proves the fix: when the cached entry is `unavailable` but the
authoritative persisted row is now presentable (`valid`/`under_review`),
the reconciliation path discards the stale shape and rebuilds the full
response from the persisted row instead of trying to patch it.
"""
import asyncio

import pytest

import app.api.routes.screener as screener

from tests.test_company_diagnostic_reordering import _patch_common


def _run(coro):
    return asyncio.run(coro)


def _unavailable_cached_blob(ticker="AAPL"):
    """Exactly the real shape screener.py's own `_degraded_diagnostic`
    returns for a ticker with no presentable valuation — every field
    None, `dataAvailability` set — which is what got cached under
    `company_diagnostic:v10:*` while true, and never invalidated."""
    return {
        "ticker": ticker, "companyName": "Apple Inc.", "sector": "Technology", "exchange": "",
        "score": None, "scoreLabel": None, "pillarScores": None, "badges": None,
        "oneLinerPitch": None, "investmentThesis": None, "revenueBreakdown": None,
        "moatPoints": None, "competitorComparison": None, "sectorComparison": None,
        "financialHealth": None, "roicAdjustedForBuybacks": None, "sectorModelNote": None,
        "noiseVsReality": None, "actionPlan": None, "_earnings_period": None,
        "financialTrends": None, "dataAvailability": "unavailable", "valuation": None,
        "_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
    }


def _presentable_vigente_row(row_id="aapl-vigente-1", base=271.50, bear=103.49, bull=334.45,
                              computed_at="2026-11-10T20:40:25+00:00", status="valid"):
    return {
        "id": row_id, "intrinsic_value_usd": base, "computed_at": computed_at,
        "validation_status": status, "assumptions": {"bear": bear, "bull": bull},
        "diagnostic_snapshot": None, "snapshot_schema_version": None, "error_detail": None,
    }


@pytest.mark.asyncio
async def test_unavailable_cache_entry_is_rebuilt_once_a_real_valuation_exists(monkeypatch):
    # No diagnostic_snapshot on this persisted row — the honest result is
    # the numeric-only "valuation_only" shape (same as a fresh ticker with
    # just a persisted number and no full rendered snapshot), NOT a
    # fabricated full score/badges diagnostic. The one thing that must
    # never happen is staying "unavailable".
    cached = _unavailable_cached_blob()
    persisted = _presentable_vigente_row()
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["dataAvailability"] != "unavailable", "a ticker with a real persisted valuation must never show 'unavailable'"
    assert result["valuation"] is not None
    assert result["valuation"]["baseFairValue"] == 271.50
    assert result["valuation"]["conservative"] == 103.49
    assert result["valuation"]["optimistic"] == 334.45


@pytest.mark.asyncio
async def test_unavailable_cache_entry_with_under_review_status_also_rebuilds(monkeypatch):
    """`under_review` is just as presentable as `valid` (screener.py's own
    `is_presentable` check treats them identically) — BRK-B's real shape."""
    cached = _unavailable_cached_blob(ticker="BRK-B")
    persisted = _presentable_vigente_row(row_id="brkb-vigente-1", status="under_review")
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("BRK-B", "es", "user1", use_ai=True)

    assert result["dataAvailability"] != "unavailable"
    assert result["valuation"]["baseFairValue"] == 271.50


@pytest.mark.asyncio
async def test_unavailable_cache_entry_with_full_snapshot_restores_the_rich_diagnostic(monkeypatch):
    """The common real-world case for most of the 28 affected tickers
    (AAPL/MSFT/etc. all have a current-schema `diagnostic_snapshot` on
    file): when the persisted row carries a full rendered snapshot, the
    rebuild must restore the COMPLETE diagnostic (score/pillarScores/
    badges/moatPoints), not just the bare numeric valuation."""
    cached = _unavailable_cached_blob()
    persisted = _presentable_vigente_row()
    persisted["snapshot_schema_version"] = screener._DIAGNOSTIC_SHAPE_VERSION
    persisted["diagnostic_snapshot"] = {
        "ticker": "AAPL", "companyName": "Apple Inc.", "sector": "Technology", "exchange": "",
        "score": 78, "scoreLabel": "Calidad Alta", "pillarScores": {"quality": 90, "value": 60},
        "badges": ["Moat Impenetrable"], "oneLinerPitch": "...", "investmentThesis": "...",
        "revenueBreakdown": [], "moatPoints": ["Ecosistema cerrado"], "competitorComparison": [],
        "sectorComparison": [], "financialHealth": {}, "roicAdjustedForBuybacks": True,
        "sectorModelNote": None, "noiseVsReality": None, "actionPlan": None,
        "_earnings_period": "2026-Q3", "financialTrends": None,
        "valuation": {"baseFairValue": 271.50, "conservative": 103.49, "optimistic": 334.45, "currentPrice": 215.0},
    }
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert not result.get("dataAvailability")
    assert isinstance(result["score"], int)  # recomputed live from the restored valuation, not fabricated
    assert result["pillarScores"]["quality"] == 90
    assert result["moatPoints"] == ["Ecosistema cerrado"]
    assert result["valuation"]["baseFairValue"] == 271.50


@pytest.mark.asyncio
async def test_unavailable_cache_entry_with_partial_snapshot_shows_whats_real_never_fabricates_the_rest(monkeypatch):
    """Quality Week audit, Parte A.3: 8 of the 27 presentable tickers
    (APO, HOOD, ISRG, MCD, MSFT, NVO, V, WMT) have a real but INCOMPLETE
    snapshot — missing `badges` and/or `revenueBreakdown` and/or
    `oneLinerPitch` (a pre-badges/pre-revenueBreakdown schema v2 row, or
    one the backfill never computed those optional fields for). The
    rebuild must show every field that IS real and leave the missing
    ones honestly empty — never fabricate a badge or a revenue split
    that was never computed."""
    cached = _unavailable_cached_blob(ticker="MSFT")
    persisted = _presentable_vigente_row(row_id="msft-vigente-1")
    persisted["snapshot_schema_version"] = screener._DIAGNOSTIC_SHAPE_VERSION
    persisted["diagnostic_snapshot"] = {
        "ticker": "MSFT", "companyName": "Microsoft Corp.", "sector": "Technology", "exchange": "",
        "score": 85, "scoreLabel": "Calidad Máxima", "pillarScores": {"quality": 95, "value": 70},
        "badges": ["Cero Deuda"], "oneLinerPitch": None, "investmentThesis": None,
        "revenueBreakdown": [], "moatPoints": ["Efecto de red"], "competitorComparison": [],
        "sectorComparison": [], "financialHealth": {"netCash": "$80B"}, "roicAdjustedForBuybacks": True,
        "sectorModelNote": None, "noiseVsReality": None, "actionPlan": None,
        "_earnings_period": "2026-Q3", "financialTrends": None,
        "valuation": {"baseFairValue": 450.0, "conservative": 380.0, "optimistic": 520.0, "currentPrice": 410.0},
    }
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("MSFT", "es", "user1", use_ai=True)

    assert not result.get("dataAvailability")
    assert "Cero Deuda" in result["badges"]  # a live discount badge may be added on top, computed from the now-real MOS — never removed
    assert result["moatPoints"] == ["Efecto de red"]
    assert result["oneLinerPitch"] is None, "a field never computed must stay honestly empty, never fabricated"
    assert result["revenueBreakdown"] == []
    assert result["valuation"]["baseFairValue"] == 450.0


@pytest.mark.asyncio
async def test_unavailable_cache_entry_stays_unavailable_when_persisted_is_also_insufficient_data(monkeypatch):
    """The inverse guarantee the audit also required: a genuinely
    `insufficient_data` persisted row must NEVER be presented as if it
    were a real valuation — this fix only fires when the persisted row
    is presentable, never widens what counts as presentable."""
    cached = _unavailable_cached_blob(ticker="ROK")
    persisted = {
        "id": "rok-1", "intrinsic_value_usd": None, "computed_at": "2026-12-04T02:12:50+00:00",
        "validation_status": "insufficient_data", "assumptions": {},
        "diagnostic_snapshot": None, "snapshot_schema_version": None,
        "error_detail": "no fundamental data available",
    }
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("ROK", "es", "user1", use_ai=True)

    assert result["dataAvailability"] == "unavailable"
    assert result["valuation"] is None
    assert result["score"] is None


@pytest.mark.asyncio
async def test_unavailable_cache_entry_with_no_persisted_row_at_all_stays_unavailable(monkeypatch):
    """A ticker that's genuinely never been computed (no row in Supabase
    at all) must keep showing 'unavailable' — this fix must never
    fabricate a valuation when there is nothing to rebuild from."""
    cached = _unavailable_cached_blob(ticker="ZZZZ")
    _patch_common(monkeypatch, cached=cached, persisted=None, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("ZZZZ", "es", "user1", use_ai=True)

    assert result["dataAvailability"] == "unavailable"
    assert result["valuation"]["baseFairValue"] is None
