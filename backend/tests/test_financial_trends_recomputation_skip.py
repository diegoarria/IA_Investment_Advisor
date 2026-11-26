"""
2026-11-24, recomputation-skip follow-up (Diego: "evitar repetir
innecesariamente el cálculo" once financialTrends is already persisted and
current for a ticker whose snapshot_schema_version is still 2).

Prior gap (found in the read-only review before this fix): `_diagnostic_
only_refresh` (screener.py) always called `_attempt_build()` — the full
get_fundamental_analysis + build_company_diagnostic pipeline (FMP, Finnhub,
Yahoo analyst estimates, DCF, peer enrichment) — on EVERY visit to one of
these tickers, even when a prior `persist_financial_trends_only` run had
already saved a perfectly fresh `financialTrends`. These tests exercise the
real `_company_diagnostic_result` end-to-end control flow (not reimplemented
mocks of it) to prove the skip-check actually avoids that work when
financialTrends is fresh, still refreshes it when stale/missing, and never
touches the vigente economic fields either way.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs

from tests.test_company_diagnostic_reordering import _patch_common, _drain_background_tasks
from tests.test_financial_trends_schema_bump import _OLD_SNAPSHOT, _persisted_vigente


def _run(coro):
    return asyncio.run(coro)


def _fresh_trends(period="2026-Q3"):
    return {
        "years": [2024, 2025], "revenue": [100, 110], "netIncome": [10, 12],
        "operatingMargin": [0.2, 0.21], "netMargin": [0.1, 0.11],
        "operatingCashFlow": [15, 17], "capex": [5, 6], "fcfReported": [10, 11],
        "fcfNormalized": [10, 11], "totalDebt": 50, "netCash": 20,
        "computedAt": "2026-11-20T00:00:00+00:00",
        "_earningsPeriodAsOf": period,
    }


def _raise_if_called(*a, **k):
    raise AssertionError("get_fundamental_analysis must NOT be called when financialTrends is already fresh")


# ─── 1: v2 + fresh financialTrends -> zero recomputation ─────────────────

@pytest.mark.asyncio
async def test_1_fresh_financial_trends_skips_get_fundamental_analysis(monkeypatch):
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q3")}
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")

    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", _raise_if_called)

    async def _fail_persist(*a, **k):
        raise AssertionError("no write should happen — nothing changed")
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _fail_persist)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["financialTrends"]["revenue"] == [100, 110]
    assert result["valuation"]["baseFairValue"] == 70.0  # the vigente value, untouched


# ─── 2: v2, no financialTrends at all -> calculate-and-persist still runs ─

@pytest.mark.asyncio
async def test_2_missing_financial_trends_still_computes_and_persists(monkeypatch):
    persisted = _persisted_vigente()  # _OLD_SNAPSHOT has no financialTrends key
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
        "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [1, 2, 3]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1}, earnings_period="2026-Q3")
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    persist_calls = {"n": 0}
    async def _spy(ticker, snapshot, shape_version, expected_row_id):
        persist_calls["n"] += 1
        assert snapshot["financialTrends"]["revenue"] == [1, 2, 3]
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _spy)

    # 2026-11-25 (Fase 1, activación de las 53 empresas): old_snapshot is
    # present (_OLD_SNAPSHOT), so the rebuild+merge+persist this test
    # checks now runs in the background — the immediately-returned
    # `result` reflects old_snapshot as-is (no financialTrends key),
    # not the freshly computed [1, 2, 3].
    tasks_before = asyncio.all_tasks()
    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)
    assert result["stale"] is True

    await _drain_background_tasks(tasks_before)
    assert persist_calls["n"] == 1


# ─── 3: v2 + STALE financialTrends (period changed) -> refresh attempted ──

@pytest.mark.asyncio
async def test_3_stale_financial_trends_triggers_refresh(monkeypatch):
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q2")}  # old period
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
        "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [200, 210]},
    }
    # current period ("2026-Q3") differs from the stored one ("2026-Q2")
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1}, earnings_period="2026-Q3")
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    fetch_calls = {"n": 0}
    import app.services.fundamental_analysis_service as fas
    real_get = fas.get_fundamental_analysis
    def _counting_get(ticker):
        fetch_calls["n"] += 1
        return {"x": 1}
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting_get)
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    # 2026-11-25 (Fase 1, activación de las 53 empresas): old_snapshot is
    # present, so this refresh attempt now runs in the background — the
    # immediate `result` still carries the OLD (period "2026-Q2") trends.
    # Note: whether the background task has already progressed by the time
    # control returns here is a race (both it and this request's own live-
    # quote fetch yield through the same thread-pool executor) — not
    # asserted on either side. What IS deterministic: `result` is built
    # from `old_snapshot` captured before the background task was even
    # created, so its content never reflects the fresh rebuild regardless
    # of timing.
    tasks_before = asyncio.all_tasks()
    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)
    assert result["financialTrends"]["revenue"] == [100, 110]
    assert result["stale"] is True

    await _drain_background_tasks(tasks_before)
    assert fetch_calls["n"] == 1, "stale period must trigger exactly one refresh attempt"


# ─── 4: provider failure during a refresh attempt -> last-known-good served ─

@pytest.mark.asyncio
async def test_4_provider_failure_preserves_last_known_good(monkeypatch):
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q2")}  # stale, triggers an attempt
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    # fundamental_data="FAIL" -> get_fundamental_analysis returns None -> build_company_diagnostic never
    # produces a usable result -> _attempt_build's own diagnostic is falsy
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data="FAIL", earnings_period="2026-Q3")

    async def _fail_persist(*a, **k):
        raise AssertionError("nothing succeeded — nothing should be (re-)written")
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _fail_persist)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["financialTrends"]["revenue"] == [100, 110], "the OLD, still-good trend data, never blanked"
    assert result["valuation"]["baseFairValue"] == 70.0, "vigente valuation untouched by the failed attempt"


# ─── 5: v3 snapshot -> _diagnostic_only_refresh never even reached ───────

@pytest.mark.asyncio
async def test_5_v3_snapshot_no_regression(monkeypatch):
    v3_snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q3")}
    persisted = _persisted_vigente(diagnostic_snapshot=v3_snapshot, snapshot_schema_version=screener._DIAGNOSTIC_SHAPE_VERSION)
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")

    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", _raise_if_called)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["financialTrends"]["revenue"] == [100, 110]


# ─── 6: the fresh-skip response keeps every field the 7 Radar phases need ─

@pytest.mark.asyncio
async def test_6_fresh_skip_response_keeps_all_phase_fields(monkeypatch):
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q3")}
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")
    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", _raise_if_called)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    for field in ("companyName", "ticker", "score", "scoreLabel", "pillarScores", "badges",
                  "competitorComparison", "valuation", "financialTrends"):
        assert result.get(field) is not None, f"{field} must survive the fresh-skip path"


# ─── 7: economic fields/status never touched across every scenario above ─

@pytest.mark.asyncio
async def test_7_economic_fields_never_touched_on_fresh_skip(monkeypatch):
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q3")}
    persisted = _persisted_vigente(
        diagnostic_snapshot=snapshot, validation_status="under_review", error_detail="thin margin anchor",
    )
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")
    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", _raise_if_called)

    async def _fail_pv(*a, **k):
        raise AssertionError("persist_valuation must never be called on the fresh-skip path")
    monkeypatch.setattr(cvs, "persist_valuation", _fail_pv)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["validationStatus"] == "under_review"
    assert result["reviewReason"] == "thin margin anchor"
    assert result["valuation"]["baseFairValue"] == 70.0


def _async_true():
    async def _inner(*a, **k):
        return True
    return _inner()
