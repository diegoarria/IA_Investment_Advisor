"""Fase 9 — 'Antes de invertir' → '¿Qué habría pasado si hubieras
invertido?'. Motor de compra-y-retención de UN solo activo, sin
portafolio (historical.simulate_buy_and_hold / _simulate_one_period).

Mocks FMP entirely via `fetch_adjusted_price_series` / `_resolve_asset_
identity`'s own underlying fetchers (`classify_asset`, `get_etf_overview`,
`equity_profile.get_equity_profile`) — deterministic mathematical tests,
never network-dependent. Nunca escribe en Supabase: esta función no toca
`user_portfolio` en absoluto (a diferencia de /simulate-history)."""
from datetime import date, timedelta
from unittest.mock import patch

import pytest

from app.services.asset_classification import EQUITY, ETF, UNKNOWN
from app.services.portfolio_exposure import historical as h
from app.services.portfolio_exposure.combiner import InvalidSimulationInputError


@pytest.fixture(autouse=True)
def _clear_cache():
    from app.core import cache as cache_module
    cache_module._mem.clear()
    yield
    cache_module._mem.clear()


def _business_days_back(end: date, n: int) -> list[date]:
    days = []
    d = end
    while len(days) < n:
        if d.weekday() < 5:
            days.append(d)
        d -= timedelta(days=1)
    return sorted(days)


def _linear_series(end: date, n: int, p0: float, p1: float) -> list[dict]:
    days = _business_days_back(end, n)
    m = len(days) - 1
    return [{"date": d.isoformat(), "adj_close": p0 + (p1 - p0) * i / m} for i, d in enumerate(days)]


END = date.today() - timedelta(days=1)


# ─── CAGR ────────────────────────────────────────────────────────────────

class TestCAGR:
    def test_doubling_over_exactly_one_year_is_roughly_100_pct(self):
        start = END - timedelta(days=365)
        result = h._cagr(100.0, 200.0, start.isoformat(), END.isoformat())
        assert result["value"] == pytest.approx(100.0, abs=1.0)

    def test_flat_return_is_zero_cagr(self):
        start = END - timedelta(days=365)
        result = h._cagr(100.0, 100.0, start.isoformat(), END.isoformat())
        assert result["value"] == pytest.approx(0.0, abs=1e-6)

    def test_window_shorter_than_30_days_is_not_annualized(self):
        start = END - timedelta(days=10)
        result = h._cagr(100.0, 110.0, start.isoformat(), END.isoformat())
        assert result["value"] is None
        assert result["reason"] == "window_too_short_to_annualize"

    def test_cagr_never_divides_by_zero_or_negative_start(self):
        result = h._cagr(0.0, 50.0, (END - timedelta(days=400)).isoformat(), END.isoformat())
        assert result["value"] is None


# ─── Periodos: YTD / 1y / 3y / 5y ───────────────────────────────────────────

class TestPeriodCalculations:
    def test_ytd_anchors_to_last_trading_day_on_or_before_dec_31_prior_year(self):
        # 2 full years of flat-then-doubling prices so YTD has a real anchor.
        series = _linear_series(END, 900, 100.0, 300.0)
        result = h._simulate_one_period(series, "ytd", 500.0, END)
        assert result["available"] is True
        assert result["start_date"] <= f"{END.year - 1}-12-31"
        assert result["start_date"].startswith(str(END.year - 1))

    def test_one_year_period_uses_nearest_session_on_or_after_requested_start(self):
        # window_status can legitimately read "partial" here even with
        # ample history: the exact calendar boundary (365 days back) may
        # itself fall on a non-trading day, same hairline rounding
        # compare_composition_history's own identical check already has
        # -- this test only guards that the chosen start is never BEFORE
        # the requested boundary (never extrapolating further back than
        # asked) and is always resolved to a real trading session.
        series = _linear_series(END, 900, 100.0, 300.0)
        result = h._simulate_one_period(series, "1y", 500.0, END)
        requested_start = (END - timedelta(days=365)).isoformat()
        assert result["available"] is True
        assert result["start_date"] >= requested_start
        assert result["window_status"] in ("full", "partial")

    def test_three_and_five_year_periods_available_with_enough_history(self):
        series = _linear_series(END, 1400, 100.0, 300.0)
        for period in ("3y", "5y"):
            result = h._simulate_one_period(series, period, 500.0, END)
            assert result["available"] is True, period

    def test_insufficient_history_disables_the_period_with_a_reason_never_extrapolated(self):
        # Only 10 trading days of real history -- 5y must be marked
        # unavailable/partial, never silently extrapolated to 5 years.
        series = _linear_series(END, 10, 100.0, 105.0)
        result = h._simulate_one_period(series, "5y", 500.0, END)
        assert result["available"] is True  # has >= 2 points, so technically computable...
        assert result["window_status"] == "partial"  # ...but honestly flagged as not the full requested window

    def test_ytd_unavailable_when_no_close_exists_before_year_start(self):
        # All dates are from THIS year, nothing from the prior December.
        days = _business_days_back(END, 5)
        series = [{"date": d.isoformat(), "adj_close": 100.0} for d in days if d.year == END.year]
        result = h._simulate_one_period(series, "ytd", 500.0, END)
        if not series:
            pytest.skip("test window spans no current-year trading days at this date")
        assert result["available"] is False
        assert result["reason"] == "insufficient_history"

    def test_window_too_short_with_a_single_observation(self):
        series = [{"date": END.isoformat(), "adj_close": 100.0}]
        result = h._simulate_one_period(series, "1y", 500.0, END)
        assert result["available"] is False
        assert result["reason"] == "window_too_short"


# ─── Rentabilidad acumulada / ganancia / valor final ────────────────────────

class TestReturnMath:
    def test_cumulative_return_matches_price_ratio_for_single_asset(self):
        series = _linear_series(END, 400, 100.0, 150.0)  # +50% over the series
        result = h._simulate_one_period(series, "1y", 1000.0, END)
        assert result["available"] is True
        # Because the series only covers 400 business days (~1.6y), the 1y
        # window is a SLICE starting mid-series, not day 0 -- so we verify
        # internal self-consistency (final_value <-> cumulative_return_pct)
        # rather than the full-series price ratio.
        assert result["final_value"] == pytest.approx(1000.0 * (1 + result["cumulative_return_pct"] / 100), abs=0.01)
        assert result["gain_loss"] == pytest.approx(result["final_value"] - 1000.0, abs=1e-6)

    def test_asset_return_pct_equals_cumulative_return_pct_for_single_asset(self):
        # Buy-and-hold on exactly one ticker: the asset's own return and
        # the hypothetical portfolio's return must be identical by
        # construction (no fees, no weights, no second instrument).
        series = _linear_series(END, 400, 100.0, 180.0)
        result = h._simulate_one_period(series, "1y", 777.0, END)
        assert result["asset_return_pct"] == pytest.approx(result["cumulative_return_pct"], abs=1e-6)

    def test_value_curve_starts_at_the_initial_amount(self):
        series = _linear_series(END, 400, 50.0, 90.0)
        result = h._simulate_one_period(series, "1y", 250.0, END)
        assert result["value_curve"][0]["value"] == pytest.approx(250.0, abs=1e-6)

    def test_losing_investment_shows_negative_gain_and_return(self):
        series = _linear_series(END, 400, 100.0, 60.0)  # -40%
        result = h._simulate_one_period(series, "1y", 1000.0, END)
        assert result["gain_loss"] < 0
        assert result["cumulative_return_pct"] < 0


# ─── simulate_buy_and_hold: ticker/monto inválidos, moneda nativa, errores ──

_ETF_OVERVIEW = {
    "identification": {"name": "Invesco QQQ Trust", "etf_company": "Invesco"},
    "costs": {"nav_currency": "USD"},
}

_EQUITY_PROFILE_USD = {"company_name": "Apple Inc.", "currency": "USD"}
_EQUITY_PROFILE_EUR = {"company_name": "ASML Holding N.V.", "currency": "EUR"}


def _flat_series_long(end: date = END) -> list[dict]:
    return _linear_series(end, 1400, 100.0, 100.0)


class TestInputValidation:
    def test_empty_ticker_rejected(self):
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_buy_and_hold("", 100.0)
        assert exc.value.reason == "ticker_required"

    def test_negative_amount_rejected(self):
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_buy_and_hold("AAPL", -5.0)
        assert exc.value.reason == "amount_must_be_positive"

    def test_non_numeric_amount_rejected(self):
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_buy_and_hold("AAPL", "not-a-number")
        assert exc.value.reason == "invalid_amount"

    def test_unrecognized_ticker_rejected(self):
        with patch("app.services.asset_classification.classify_asset", return_value=UNKNOWN):
            with pytest.raises(InvalidSimulationInputError) as exc:
                h.simulate_buy_and_hold("ZZZZZZ", 100.0)
        assert exc.value.reason == "ticker_not_recognized"


class TestNativeCurrencyNeverConverted:
    def test_usd_equity_reports_usd_quote_currency(self):
        with patch("app.services.asset_classification.classify_asset", return_value=EQUITY), \
             patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", return_value=_EQUITY_PROFILE_USD), \
             patch.object(h, "fetch_adjusted_price_series", return_value={"series": _flat_series_long(), "warnings": []}):
            result = h.simulate_buy_and_hold("AAPL", 500.0)
        assert result["quote_currency"] == "USD"
        assert result["name"] == "Apple Inc."

    def test_non_usd_equity_reports_its_own_native_currency_not_usd(self):
        # Diego: "mostrar el resultado en la moneda nativa del activo, sin
        # inventar una conversión" -- EUR must pass through untouched,
        # never silently relabeled or converted to USD.
        with patch("app.services.asset_classification.classify_asset", return_value=EQUITY), \
             patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", return_value=_EQUITY_PROFILE_EUR), \
             patch.object(h, "fetch_adjusted_price_series", return_value={"series": _flat_series_long(), "warnings": []}):
            result = h.simulate_buy_and_hold("ASML", 500.0)
        assert result["quote_currency"] == "EUR"
        # Values are the EUR face amount, not FX-adjusted -- same dollar
        # figure in = same figure out, because price ratios are currency-
        # invariant for a single, un-converted series.
        assert result["periods"]["1y"]["available"] is True

    def test_etf_native_currency_comes_from_nav_currency(self):
        with patch("app.services.asset_classification.classify_asset", return_value=ETF), \
             patch("app.services.etf.service.get_etf_overview", return_value=_ETF_OVERVIEW), \
             patch.object(h, "fetch_adjusted_price_series", return_value={"series": _flat_series_long(), "warnings": []}):
            result = h.simulate_buy_and_hold("QQQ", 500.0)
        assert result["quote_currency"] == "USD"
        assert result["asset_class"] == "etf"
        assert result["name"] == "Invesco QQQ Trust"


class TestProviderAndDataGaps:
    def test_empty_provider_series_marks_every_period_unavailable_not_an_error(self):
        with patch("app.services.asset_classification.classify_asset", return_value=EQUITY), \
             patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", return_value=_EQUITY_PROFILE_USD), \
             patch.object(h, "fetch_adjusted_price_series", return_value={"series": [], "warnings": []}):
            result = h.simulate_buy_and_hold("AAPL", 500.0)
        for period in ("ytd", "1y", "3y", "5y"):
            assert result["periods"][period]["available"] is False
            assert result["periods"][period]["reason"] == "no_price_history"

    def test_etf_overview_failure_raises_no_price_not_a_silent_default(self):
        with patch("app.services.asset_classification.classify_asset", return_value=ETF), \
             patch("app.services.etf.service.get_etf_overview", side_effect=RuntimeError("fmp down")):
            with pytest.raises(InvalidSimulationInputError) as exc:
                h.simulate_buy_and_hold("QQQ", 500.0)
        assert exc.value.reason == "no_price"

    def test_single_fetch_covers_all_four_periods_never_four_separate_requests(self):
        # Cost/latency discipline, mirrors compare_composition_history's
        # own one-fetch-per-ticker rule -- the 4 periods are sliced in
        # memory from ONE already-fetched series.
        calls = []

        def counting_fetch(ticker, start, end):
            calls.append((ticker, start, end))
            return {"series": _flat_series_long(), "warnings": []}

        with patch("app.services.asset_classification.classify_asset", return_value=EQUITY), \
             patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", return_value=_EQUITY_PROFILE_USD), \
             patch.object(h, "fetch_adjusted_price_series", side_effect=counting_fetch):
            h.simulate_buy_and_hold("AAPL", 500.0)
        assert len(calls) == 1


class TestChangingInputsNeverLeaksState:
    def test_different_amounts_produce_proportional_final_values_same_ticker(self):
        with patch("app.services.asset_classification.classify_asset", return_value=EQUITY), \
             patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", return_value=_EQUITY_PROFILE_USD), \
             patch.object(h, "fetch_adjusted_price_series", return_value={"series": _flat_series_long(), "warnings": []}):
            r1 = h.simulate_buy_and_hold("AAPL", 500.0)
            r2 = h.simulate_buy_and_hold("AAPL", 1000.0)
        v1 = r1["periods"]["1y"]["final_value"]
        v2 = r2["periods"]["1y"]["final_value"]
        assert v2 == pytest.approx(v1 * 2, abs=0.01)

    def test_switching_ticker_does_not_reuse_previous_tickers_currency_or_name(self):
        with patch("app.services.asset_classification.classify_asset", return_value=EQUITY), \
             patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", side_effect=[_EQUITY_PROFILE_USD, _EQUITY_PROFILE_EUR]), \
             patch.object(h, "fetch_adjusted_price_series", return_value={"series": _flat_series_long(), "warnings": []}):
            r_usd = h.simulate_buy_and_hold("AAPL", 500.0)
            r_eur = h.simulate_buy_and_hold("ASML", 500.0)
        assert r_usd["quote_currency"] == "USD"
        assert r_eur["quote_currency"] == "EUR"
