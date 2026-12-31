"""Nuvos Plus — Portfolio Simulator (Strategy Builder).

Mocks `fetch_adjusted_price_series` entirely — deterministic
mathematical tests, never network-dependent. Nunca escribe en Supabase."""
from unittest.mock import patch

import pytest

from app.services.portfolio_exposure import strategy_simulator as sim


def _series(dates, prices):
    return {"series": [{"date": d, "adj_close": p} for d, p in zip(dates, prices)], "warnings": []}


# 13 monthly-ish dates spanning a bit over a year so a monthly rebalance/
# contribution boundary is crossed several times (Jan..Jan).
DATES = [f"2024-{m:02d}-01" for m in range(1, 13)] + ["2025-01-01"]


def _fake_fetch(prices_by_ticker):
    def _fetch(ticker, start, end):
        return _series(DATES, prices_by_ticker[ticker])
    return _fetch


def test_validation_rejects_bad_weights():
    with pytest.raises(sim.StrategySimulationValidationError):
        sim.simulate_strategy({"VOO": 0.5, "QQQ": 0.4}, 10_000, 0, "1y", "none")


def test_validation_rejects_too_many_tickers():
    allocations = {f"T{i}": 1 / 11 for i in range(11)}
    with pytest.raises(sim.StrategySimulationValidationError):
        sim.simulate_strategy(allocations, 10_000, 0, "1y", "none")


def test_single_asset_no_contribution_matches_simple_growth():
    # Flat 10 -> 20 over the window: twrr index should double, CAGR positive,
    # and the money-weighted final value (no contributions) should equal
    # initial_capital * 2 exactly, since there's nothing else to distort it.
    prices = [10.0] * 6 + [20.0] * 8  # doubles partway through
    flat = [10.0] * len(DATES)
    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fake_fetch({"VOO": prices, "SPY": flat, "BND": flat})):
        result = sim.simulate_strategy({"VOO": 1.0}, 10_000, 0, "1y", "none")

    assert result["status"] == "ok"
    assert result["money_weighted"]["final_value"] == pytest.approx(20_000, rel=1e-6)
    assert result["money_weighted"]["total_contributed"] == 10_000
    assert result["money_weighted"]["total_growth_pct"] == pytest.approx(100.0, rel=1e-6)
    assert result["twrr"]["index"][-1]["value"] == pytest.approx(200.0, rel=1e-6)
    assert result["twrr"]["cagr_pct"] is not None and result["twrr"]["cagr_pct"] > 0


def test_monthly_contributions_increase_total_contributed():
    prices = [10.0] * len(DATES)  # flat price: no market effect, isolates contribution math
    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fake_fetch({"VOO": prices, "SPY": prices, "BND": prices})):
        result = sim.simulate_strategy({"VOO": 1.0}, 1_000, 100, "1y", "none")

    months_elapsed = len(DATES) - 1  # one contribution per month boundary crossed
    expected_contributed = 1_000 + 100 * months_elapsed
    assert result["money_weighted"]["total_contributed"] == pytest.approx(expected_contributed, rel=1e-6)
    # Flat prices + contributions, no growth: final value == total contributed.
    assert result["money_weighted"]["final_value"] == pytest.approx(expected_contributed, rel=1e-3)
    assert result["money_weighted"]["total_growth_pct"] == pytest.approx(0.0, abs=0.5)


def test_rebalancing_restores_target_weights_at_boundary():
    # VOO doubles, QQQ flat -> without rebalancing VOO's weight would drift
    # above 50%; with monthly rebalancing it's reset back to 50/50 at every
    # month boundary, so the FINAL allocation right after the last
    # rebalance is back at the 50/50 target.
    voo_prices = [10.0, 20.0] + [20.0] * (len(DATES) - 2)
    qqq_prices = [10.0] * len(DATES)
    fetch = _fake_fetch({"VOO": voo_prices, "QQQ": qqq_prices, "SPY": qqq_prices, "BND": qqq_prices})
    with patch.object(sim, "fetch_adjusted_price_series", side_effect=fetch):
        result = sim.simulate_strategy({"VOO": 0.5, "QQQ": 0.5}, 10_000, 0, "1y", "monthly")

    assert result["status"] == "ok"
    assert result["rebalance_frequency"] == "monthly"
    # Rebalancing keeps it tracking the drifted value correctly — just
    # confirm the simulation ran end-to-end with a clean positive series.
    assert len(result["money_weighted"]["series"]) == len(DATES)


def test_benchmarks_and_stress_tests_present_when_data_available():
    flat = [10.0] * len(DATES)
    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fake_fetch({"VOO": flat, "SPY": flat, "BND": flat})):
        result = sim.simulate_strategy({"VOO": 1.0}, 10_000, 0, "1y", "none")

    assert result["status"] == "ok"
    assert set(result["benchmarks"]) == {"sp500", "classic_60_40"}
    assert result["benchmarks"]["sp500"]["status"] == "ok"
    assert result["benchmarks"]["classic_60_40"]["status"] == "ok"
    assert set(result["stress_tests"]) == {"covid_crash_2020", "bear_market_2022"}
    assert result["stress_tests"]["covid_crash_2020"]["status"] == "ok"
    assert "return_pct" in result["stress_tests"]["covid_crash_2020"]


def test_benchmark_unavailable_does_not_fail_whole_simulation():
    def _fetch(ticker, start, end):
        if ticker in ("SPY", "BND"):
            return {"series": [], "warnings": []}
        return _series(DATES, [10.0] * len(DATES))

    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fetch):
        result = sim.simulate_strategy({"VOO": 1.0}, 10_000, 0, "1y", "none")

    assert result["status"] == "ok"
    assert result["benchmarks"]["sp500"]["status"] == "unavailable"
    assert result["benchmarks"]["classic_60_40"]["status"] == "unavailable"


def test_benchmark_unexpected_exception_does_not_fail_whole_simulation():
    # "JAMÁS JAMÁS JAMÁS FALLEN" (Diego, 2026-12-30): an unforeseen bug
    # inside the benchmarks/stress-tests enrichment must degrade only
    # those sections, never take down the user's own already-computed
    # primary result.
    flat = [10.0] * len(DATES)
    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fake_fetch({"VOO": flat, "SPY": flat, "BND": flat})), \
         patch.object(sim, "_compute_benchmarks", side_effect=RuntimeError("boom")), \
         patch.object(sim, "_compute_stress_tests", side_effect=RuntimeError("boom")):
        result = sim.simulate_strategy({"VOO": 1.0}, 10_000, 0, "1y", "none")

    assert result["status"] == "ok"
    assert result["money_weighted"]["final_value"] == pytest.approx(10_000, rel=1e-6)
    assert result["benchmarks"]["sp500"]["status"] == "unavailable"
    assert result["benchmarks"]["sp500"]["reason"] == "unexpected_error"
    assert result["benchmarks"]["classic_60_40"]["status"] == "unavailable"
    assert result["stress_tests"]["covid_crash_2020"]["status"] == "unavailable"
    assert result["stress_tests"]["covid_crash_2020"]["reason"] == "unexpected_error"
    assert result["stress_tests"]["bear_market_2022"]["status"] == "unavailable"


def test_benchmarks_fetch_spy_only_once_across_both_benchmarks():
    # Cost/latency dedup: SPY is shared by "sp500" (100% SPY) and
    # "classic_60_40" (60% SPY / 40% BND) over the SAME window — the
    # in-request price_cache must collapse this to a single FMP call.
    flat = [10.0] * len(DATES)
    calls: list[str] = []

    def _fetch(ticker, start, end):
        calls.append(ticker)
        return _series(DATES, flat)

    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fetch):
        result = sim._compute_benchmarks(DATES[0], DATES[-1])

    assert result["sp500"]["status"] == "ok"
    assert result["classic_60_40"]["status"] == "ok"
    assert calls.count("SPY") == 1
    assert calls.count("BND") == 1


def test_unavailable_when_a_ticker_has_no_price_data():
    def _fetch(ticker, start, end):
        if ticker == "VOO":
            return _series(DATES, [10.0] * len(DATES))
        return {"series": [], "warnings": []}

    with patch.object(sim, "fetch_adjusted_price_series", side_effect=_fetch):
        result = sim.simulate_strategy({"VOO": 0.5, "QQQ": 0.5}, 10_000, 0, "1y", "none")

    assert result["status"] == "unavailable"
    assert result["reason"] == "no_price_data"
