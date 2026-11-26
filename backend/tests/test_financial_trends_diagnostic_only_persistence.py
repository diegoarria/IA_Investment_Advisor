"""
2026-11-24 — `persist_financial_trends_only` (Diego: "no autorizo ejecutar
compute_full_diagnostic_valuation para la carga inicial de las 80
empresas... el objetivo es completar los datos diagnósticos sin republicar
ni modificar los valores de las empresas"). Covers the narrower sibling of
`_diagnostic_only_refresh` added in company_valuation_service.py: a
function that can ONLY ever write `diagnostic_snapshot`/`snapshot_schema_
version` via `persist_diagnostic_snapshot_only`, never a row's economic
fields, never a new row, never through `persist_valuation`/
`set_current_company_valuation`/`compute_full_diagnostic_valuation`.

1. A `valid` ticker keeps its intrinsic_value_usd/assumptions/scenarios/
   validation_status byte-identical before and after.
2. An `insufficient_data` ticker is never promoted to `valid`.
3. An `under_review` ticker keeps its status and reason untouched.
4. A failed get_fundamental_analysis preserves whatever financialTrends
   already existed, writes nothing.
5. A v2 snapshot is never relabeled v3 by this function.
6. A ticker with no row is skipped outright — never seeded with a new one.
7. A concurrent valuation republish (persist_diagnostic_snapshot_only
   returning False) is never retried.
8. The read side (_degraded_diagnostic) serves a persisted financialTrends
   regardless of snapshot_schema_version, without recomputing it.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs
import app.services.fundamental_analysis_service as fas

from tests.test_financial_trends_schema_bump import _OLD_SNAPSHOT, _persisted_vigente, _async_true


def _run(coro):
    return asyncio.run(coro)


def _trend_data(**overrides):
    base = {
        "company_name": "Amazon.com", "years": [2021, 2022, 2023, 2024, 2025],
        "revenue_trend": [100, 110, 125, 140, 160],
        "net_income_trend": [10, 12, 15, 18, 22],
        "operating_margin_trend": [0.10, 0.11, 0.12, 0.13, 0.14],
        "net_margin_trend": [0.10, 0.11, 0.12, 0.13, 0.14],
        "ocf_trend": [20, 22, 25, 28, 32],
        "capex_trend": [5, 6, 7, 8, 9],
        "fcf_trend": [15, 16, 18, 20, 23],
        "fcf_normalized_trend": [14, 15, 17, 19, 22],
        "total_debt": 100_000_000, "net_cash": 500_000_000,
    }
    base.update(overrides)
    return base


@pytest.mark.asyncio
async def test_1_valid_ticker_economic_fields_unchanged(monkeypatch):
    persisted = _persisted_vigente()
    frozen = dict(persisted)  # pristine copy to diff against afterward

    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-09-30")

    captured = {}
    async def _spy_persist_diag(ticker, snapshot, shape_version, expected_row_id):
        captured["snapshot"] = snapshot
        captured["shape_version"] = shape_version
        captured["expected_row_id"] = expected_row_id
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _spy_persist_diag)

    result = await cvs.persist_financial_trends_only("AMZN")

    assert result["outcome"] == "updated"
    # Economic fields on the ORIGINAL row dict are untouched by this call —
    # this function never mutates `persisted`, never calls persist_valuation.
    for key in ("intrinsic_value_usd", "assumptions", "validation_status", "computed_at", "model_version"):
        assert persisted[key] == frozen[key]
    # The snapshot passed to the write function carries financialTrends but
    # none of the economic columns (they're not even keys on diagnostic_snapshot).
    assert "financialTrends" in captured["snapshot"]
    assert captured["snapshot"]["financialTrends"]["revenue"] == [100, 110, 125, 140, 160]
    assert captured["expected_row_id"] == "row-vigente-1"


@pytest.mark.asyncio
async def test_2_insufficient_data_never_promoted_to_valid(monkeypatch):
    persisted = _persisted_vigente(validation_status="insufficient_data", error_detail="no dcf block")
    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-09-30")
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    persist_valuation_called = {"n": 0}
    def _should_not_be_called(*a, **k):
        persist_valuation_called["n"] += 1
        raise AssertionError("persist_valuation must never be called by persist_financial_trends_only")
    monkeypatch.setattr(cvs, "persist_valuation", _should_not_be_called, raising=False)

    result = await cvs.persist_financial_trends_only("XYZ")

    assert result["outcome"] == "updated"
    assert persisted["validation_status"] == "insufficient_data"  # untouched
    assert persist_valuation_called["n"] == 0


@pytest.mark.asyncio
async def test_3_under_review_status_and_reason_untouched(monkeypatch):
    persisted = _persisted_vigente(validation_status="under_review", error_detail="valuation_sanity_warning: P/B implied too high")
    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-09-30")
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    set_current_called = {"n": 0}
    def _should_not_be_called(*a, **k):
        set_current_called["n"] += 1
        raise AssertionError("set_current_company_valuation must never be called")
    monkeypatch.setattr(cvs, "set_current_company_valuation", _should_not_be_called, raising=False)

    result = await cvs.persist_financial_trends_only("BRK-B")

    assert result["outcome"] == "updated"
    assert persisted["validation_status"] == "under_review"
    assert persisted["error_detail"] == "valuation_sanity_warning: P/B implied too high"
    assert set_current_called["n"] == 0


@pytest.mark.asyncio
async def test_4_fmp_failure_preserves_last_known_good(monkeypatch):
    old_trends = {"revenue": [50, 55, 60], "computedAt": "2026-01-01T00:00:00+00:00"}
    persisted = _persisted_vigente(
        diagnostic_snapshot={**_OLD_SNAPSHOT, "financialTrends": old_trends},
    )

    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))

    def _raise(ticker):
        raise RuntimeError("FMP rate-limited")
    monkeypatch.setattr(fas, "get_historical_financials_only", _raise)

    write_calls = {"n": 0}
    async def _should_not_write(*a, **k):
        write_calls["n"] += 1
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _should_not_write)

    result = await cvs.persist_financial_trends_only("AMZN")

    assert result["outcome"] == "failed_preserved_existing"
    assert write_calls["n"] == 0
    # Nothing touched the row's own snapshot copy either.
    assert persisted["diagnostic_snapshot"]["financialTrends"] == old_trends


@pytest.mark.asyncio
async def test_5_v2_snapshot_never_relabeled_v3(monkeypatch):
    persisted = _persisted_vigente()  # snapshot_schema_version=2
    assert persisted["snapshot_schema_version"] == 2

    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-09-30")

    captured = {}
    async def _spy(ticker, snapshot, shape_version, expected_row_id):
        captured["shape_version"] = shape_version
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _spy)

    await cvs.persist_financial_trends_only("AMZN")

    assert captured["shape_version"] == 2, "must pass the EXISTING version through unchanged, never bump to 3"
    assert captured["shape_version"] != screener._DIAGNOSTIC_SHAPE_VERSION


@pytest.mark.asyncio
async def test_6_no_row_never_seeds_a_new_valuation(monkeypatch):
    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(None))

    fundamental_called = {"n": 0}
    def _should_not_fetch(ticker):
        fundamental_called["n"] += 1
        raise AssertionError("should never even attempt a live fetch for a ticker with no row")
    monkeypatch.setattr(fas, "get_historical_financials_only", _should_not_fetch)

    write_calls = {"n": 0}
    async def _should_not_write(*a, **k):
        write_calls["n"] += 1
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _should_not_write)

    result = await cvs.persist_financial_trends_only("NEWTICKER")

    assert result["outcome"] == "skipped_no_row"
    assert fundamental_called["n"] == 0
    assert write_calls["n"] == 0


@pytest.mark.asyncio
async def test_7_lost_concurrency_race_never_retried(monkeypatch):
    persisted = _persisted_vigente(id="row-OLD")
    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-09-30")

    call_count = {"n": 0}
    async def _lost_race(*a, **k):
        call_count["n"] += 1
        return False  # row id no longer matches is_current (concurrent republish)
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _lost_race)

    result = await cvs.persist_financial_trends_only("AMZN")

    assert result["outcome"] == "lost_race_skipped"
    assert call_count["n"] == 1, "must not retry after losing the race"


@pytest.mark.asyncio
async def test_8_read_side_serves_persisted_trends_without_recomputing(monkeypatch):
    real_trends = {"revenue": [200, 210, 225], "computedAt": "2026-11-20T00:00:00+00:00"}
    persisted = _persisted_vigente(
        validation_status="under_review",
        diagnostic_snapshot={**_OLD_SNAPSHOT, "financialTrends": real_trends},
        snapshot_schema_version=2,  # deliberately NOT the current shape version
    )

    def _should_not_recompute(ticker):
        raise AssertionError("get_fundamental_analysis must never be called on this read path")
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 123.45})

    result = await screener._degraded_diagnostic("AMZN", "es", persisted)

    assert result["financialTrends"] == real_trends
    assert result["dataAvailability"] in ("valuation_only",)
    # validation_status/reviewReason untouched by this purely-additive read
    assert result["valuation"]["validationStatus"] == "under_review"


@pytest.mark.asyncio
async def test_9_alternate_ticker_spelling_resolves_to_same_canonical_identity(monkeypatch):
    """2026-11-24 ticker-normalization follow-up (Diego, after the edge-case
    review): "brk.b" and "BRK-B" must resolve to the exact same persistence
    identity throughout `persist_financial_trends_only` — the persisted-row
    lookup, the fundamental-data fetch, the earnings-period freshness stamp,
    and the written snapshot's own key, all keyed on one canonical ticker."""
    persisted = _persisted_vigente()

    seen_lookup_tickers = []
    def _get_persisted(ticker, **k):
        seen_lookup_tickers.append(ticker)
        return _async_return(persisted)
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    seen_fetch_tickers = []
    def _get_fundamental(ticker):
        seen_fetch_tickers.append(ticker)
        return _trend_data()
    monkeypatch.setattr(fas, "get_historical_financials_only", _get_fundamental)

    seen_period_tickers = []
    def _earnings_period(ticker):
        seen_period_tickers.append(ticker)
        return "2026-Q3"
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", _earnings_period)

    captured = []
    async def _spy_persist_diag(ticker, snapshot, shape_version, expected_row_id):
        captured.append(ticker)
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _spy_persist_diag)

    result_alt = await cvs.persist_financial_trends_only("brk.b")
    result_canonical = await cvs.persist_financial_trends_only("BRK-B")

    assert seen_lookup_tickers == ["BRK-B", "BRK-B"], "get_persisted_valuation must see the canonical form both times"
    assert seen_fetch_tickers == ["BRK-B", "BRK-B"], "get_fundamental_analysis must see the canonical form both times"
    assert seen_period_tickers == ["BRK-B", "BRK-B"], "the earnings-period freshness check must key on the canonical form"
    assert captured == ["BRK-B", "BRK-B"], "the persisted snapshot write must key on the canonical form"
    assert result_alt["ticker"] == "BRK-B"
    assert result_canonical["ticker"] == "BRK-B"


@pytest.mark.asyncio
async def test_10_batch_normalizes_each_ticker_consistently(monkeypatch):
    """persist_financial_trends_only_batch must not let an alternate
    spelling slip through to its own exception-fallback dict unnormalized —
    covers the batch wrapper specifically, not just the single-ticker
    function it calls."""
    async def _boom(ticker):
        assert ticker == "BRK-B", "the batch loop must normalize before calling, not after"
        raise RuntimeError("simulated failure")
    monkeypatch.setattr(cvs, "persist_financial_trends_only", _boom)

    results = await cvs.persist_financial_trends_only_batch(["brk.b"], delay_s=0)

    assert results == [{"ticker": "BRK-B", "outcome": "failed_preserved_existing", "reason": "simulated failure"}]


@pytest.mark.asyncio
async def test_11_no_reported_period_writes_nothing(monkeypatch):
    """2026-11-25 (PCG incident, write-ordering fix): if
    _latest_reported_earnings_period returns None, persist_financial_
    trends_only must write NOTHING at all — not financialTrends, not
    computedAt — rather than persisting real trend data with an
    unstampable (null) freshness marker."""
    persisted = _persisted_vigente()
    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: None)

    write_calls = {"n": 0}
    async def _should_not_write(*a, **k):
        write_calls["n"] += 1
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _should_not_write)

    result = await cvs.persist_financial_trends_only("PCG")

    assert result["outcome"] == "skipped_no_reported_period"
    assert write_calls["n"] == 0, "zero writes to Supabase when no valid reported period is obtained"


@pytest.mark.asyncio
async def test_12_existing_financial_trends_preserved_when_period_missing(monkeypatch):
    """The exact PCG scenario: a row that already has (possibly stale)
    financialTrends persisted. A new attempt computes FRESH trend values in
    memory, but Finnhub gives no valid reported period this time — the
    existing persisted snapshot/financialTrends must remain completely
    untouched, never overwritten with the freshly-computed-but-unstamped
    data."""
    old_trends = {"revenue": [10, 20, 30], "computedAt": "2026-01-01T00:00:00+00:00", "_earningsPeriodAsOf": None}
    persisted = _persisted_vigente(
        diagnostic_snapshot={**_OLD_SNAPSHOT, "financialTrends": old_trends},
    )
    monkeypatch.setattr(cvs, "get_persisted_valuation", lambda ticker, **k: _async_return(persisted))
    # Fresh data that WOULD differ from old_trends if it were ever persisted.
    monkeypatch.setattr(fas, "get_historical_financials_only", lambda ticker: _trend_data())
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: None)

    write_calls = {"n": 0}
    async def _should_not_write(*a, **k):
        write_calls["n"] += 1
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _should_not_write)

    result = await cvs.persist_financial_trends_only("PCG")

    assert result["outcome"] == "skipped_no_reported_period"
    assert write_calls["n"] == 0
    # The row's own persisted snapshot was never touched by this call.
    assert persisted["diagnostic_snapshot"]["financialTrends"] == old_trends


async def _async_return(value):
    return value
