"""Nuvos Plus — Portfolio X-Ray: motor real de correlación/correlación en
caídas (2026-12-31). Pure-function tests only (except the
TestComputePortfolioCorrelation class at the bottom, which exercises the
async entry point with mocked price fetching — no network, no
Supabase)."""
import asyncio
from datetime import date, timedelta
from unittest.mock import patch

import pytest

from app.services.portfolio_exposure import correlation as corr


def _daily_series(start: str, end: str, base: float, slope: float = 0.0) -> dict:
    """Synthetic daily adjusted-close series, one row per calendar day in
    [start, end] inclusive (weekends included — align_series only cares
    about the union of dates actually present, this is fine for tests)."""
    s = date.fromisoformat(start)
    e = date.fromisoformat(end)
    rows = []
    d = s
    i = 0
    while d <= e:
        rows.append({"date": d.isoformat(), "adj_close": base + slope * i})
        d += timedelta(days=1)
        i += 1
    return {"series": rows, "warnings": []}


# ─── _monthly_returns: toma el cierre de fin de mes real, nunca un sintético ──

def test_monthly_returns_uses_last_real_value_per_month():
    dates = ["2024-01-05", "2024-01-31", "2024-02-15", "2024-02-28"]
    values = [100.0, 110.0, 120.0, 132.0]
    out = corr._monthly_returns(dates, values)
    assert out == [("2024-02", pytest.approx(132.0 / 110.0 - 1))]


def test_monthly_returns_needs_at_least_two_months():
    dates = ["2024-01-05", "2024-01-31"]
    values = [100.0, 110.0]
    assert corr._monthly_returns(dates, values) == []


# ─── _pearson: correlación estándar, nunca 0.0 fingido para varianza cero ───

def test_pearson_perfect_positive():
    assert corr._pearson([1, 2, 3, 4], [10, 20, 30, 40]) == pytest.approx(1.0)


def test_pearson_perfect_negative():
    assert corr._pearson([1, 2, 3, 4], [40, 30, 20, 10]) == pytest.approx(-1.0)


def test_pearson_constant_series_is_none_not_zero():
    assert corr._pearson([1, 1, 1, 1], [1, 2, 3, 4]) is None


def test_pearson_too_few_observations_is_none():
    assert corr._pearson([1], [2]) is None


# ─── compute_full_correlation: intersección de meses, diagonal = None ──────

def test_full_correlation_diagonal_is_none():
    monthly = {
        "A": {"2024-01": 0.1, "2024-02": -0.05, "2024-03": 0.02},
        "B": {"2024-01": 0.1, "2024-02": -0.05, "2024-03": 0.02},
    }
    matrix = corr.compute_full_correlation(monthly)
    assert matrix["A"]["A"] is None
    assert matrix["A"]["B"] == pytest.approx(1.0)


def test_full_correlation_uses_only_common_months():
    monthly = {
        "A": {"2024-01": 0.1, "2024-02": -0.05, "2024-03": 0.02, "2024-04": 0.03},
        "B": {"2024-02": -0.05, "2024-03": 0.02},  # fewer months — intersection should still work
    }
    matrix = corr.compute_full_correlation(monthly)
    assert matrix["A"]["B"] == pytest.approx(1.0)


# ─── compute_downside_correlation: condicionado al benchmark, nunca "ambos negativos" ──

def test_downside_correlation_filters_by_reference_negative_months_only():
    # El benchmark solo es negativo en enero y marzo — abril (positivo en
    # el benchmark) debe quedar EXCLUIDO del cálculo, aunque A y B
    # individualmente sean negativos ese mes.
    # B = 2×A en todos los meses -> correlación perfecta sobre CUALQUIER
    # subconjunto de meses, así el test aísla el filtrado por benchmark sin
    # depender de qué meses exactos queden seleccionados.
    monthly = {
        "A": {"2024-01": -0.05, "2024-02": 0.02, "2024-03": -0.08, "2024-04": -0.01, "2024-05": -0.02, "2024-06": -0.03, "2024-07": -0.04},
        "B": {"2024-01": -0.10, "2024-02": 0.04, "2024-03": -0.16, "2024-04": -0.02, "2024-05": -0.04, "2024-06": -0.06, "2024-07": -0.08},
    }
    reference = {"2024-01": -0.03, "2024-02": 0.04, "2024-03": -0.02, "2024-04": 0.01, "2024-05": -0.01, "2024-06": -0.02, "2024-07": -0.03}
    result = corr.compute_downside_correlation(monthly, reference, min_months=5)
    pair = result["pairs"][0]
    # meses negativos en el benchmark: 01, 03, 05, 06, 07 => 5 meses, cumple el mínimo
    assert pair["n_months"] == 5
    assert pair["insufficient_data"] is False
    assert pair["value"] == pytest.approx(1.0, abs=1e-6)


def test_downside_correlation_insufficient_sample_is_flagged_not_computed():
    monthly = {
        "A": {"2024-01": -0.05, "2024-02": -0.01},
        "B": {"2024-01": -0.04, "2024-02": -0.02},
    }
    reference = {"2024-01": -0.03, "2024-02": -0.01}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    assert result["pairs"][0]["insufficient_data"] is True
    assert result["pairs"][0]["value"] is None
    assert result["average"] is None
    assert result["insufficient_data"] is True


def test_downside_correlation_average_only_over_valid_pairs():
    monthly = {
        "A": {f"2024-{m:02d}": -0.01 * m for m in range(1, 8)},
        "B": {f"2024-{m:02d}": -0.02 * m for m in range(1, 8)},
        "C": {"2024-01": -0.01, "2024-02": -0.02},  # too short — its pairs stay insufficient
    }
    reference = {f"2024-{m:02d}": -0.01 for m in range(1, 8)}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    valid = [p for p in result["pairs"] if not p["insufficient_data"]]
    assert len(valid) == 1  # only A-B has >= 6 negative-benchmark months in common
    assert result["average"] == pytest.approx(valid[0]["value"])
    assert result["insufficient_data"] is False


# ─── compute_weighted_beta: solo cubre activos con beta real, nunca asume 1.0 ──

def test_weighted_beta_basic():
    weights = {"A": 0.6, "B": 0.4}
    betas = {"A": 1.2, "B": 0.8}
    out = corr.compute_weighted_beta(weights, betas)
    assert out["value"] == pytest.approx(0.6 * 1.2 + 0.4 * 0.8)
    assert out["coverage_pct"] == pytest.approx(100.0)


def test_weighted_beta_partial_coverage_never_assumes_missing_beta_is_one():
    weights = {"A": 0.6, "B": 0.4}
    betas = {"A": 1.2, "B": None}
    out = corr.compute_weighted_beta(weights, betas)
    assert out["value"] == pytest.approx(1.2)  # only A's weight counts, renormalized over covered weight
    assert out["coverage_pct"] == pytest.approx(60.0)


def test_weighted_beta_no_coverage_is_none_not_fabricated():
    out = corr.compute_weighted_beta({"A": 1.0}, {"A": None})
    assert out["value"] is None
    assert out["reason"] == "no_beta_coverage"


# ─── build_diversification_diagnosis: función real de los números, no plantilla fija ──

def test_diagnosis_none_without_enough_data():
    assert corr.build_diversification_diagnosis(None, 0.3, 40.0) is None
    assert corr.build_diversification_diagnosis(0.3, None, 40.0) is None


def test_diagnosis_large_gap_branch():
    d = corr.build_diversification_diagnosis(full_avg=0.1, downside_avg=0.4, concentration_top_pct=50.0)
    assert d is not None
    assert "0.10" in d["evidence"] and "0.40" in d["evidence"]
    assert "50" in d["evidence"]
    assert "diversificación" in d["interpretation"]


def test_diagnosis_small_gap_branch_is_a_different_sentence():
    big_gap = corr.build_diversification_diagnosis(0.1, 0.4, None)
    small_gap = corr.build_diversification_diagnosis(0.1, 0.14, None)
    stable = corr.build_diversification_diagnosis(0.1, 0.1, None)
    assert big_gap["finding"] != small_gap["finding"] != stable["finding"]


# ─── compute_portfolio_correlation: REGRESSION — a shorter-history ticker
# must use the real overlapping window, never fail the whole portfolio ──
#
# Production bug (2026-12-31, Diego): the engine fetched every ticker over
# a fixed 5-year window and required each one to have a REAL price at that
# exact anchor date (align_series never fills the anchors). A portfolio
# holding even one recently-bought/recently-listed position always failed
# with "insufficient_data" — even though the rest of the portfolio had
# years of real overlapping history. Fixed by deriving the correlation
# window from each ticker's own actual coverage instead of a fixed start.

class TestComputePortfolioCorrelation:
    @staticmethod
    def _run(weights, fetch_map, betas=None):
        betas = betas or {t: 1.0 for t in weights}
        with patch.object(corr, "fetch_adjusted_price_series", side_effect=lambda t, start, end: fetch_map[t]), \
             patch("app.services.financial_data_service.get_beta", side_effect=lambda t: betas.get(t)):
            return asyncio.run(corr.compute_portfolio_correlation(weights))

    def test_one_recently_bought_position_does_not_block_the_whole_portfolio(self):
        # AAPL/MSFT have ~3 years of shared history; a position bought only
        # 4 months ago (NEWCO) has much less — the old code marked the
        # ENTIRE portfolio insufficient_data for this. It must now succeed,
        # using the real overlap (NEWCO's own start date).
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "NEWCO": _daily_series("2026-09-01", "2026-12-20", base=50.0, slope=0.03),
            "^GSPC": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.4, "MSFT": 0.4, "NEWCO": 0.2}, fetch_map)
        assert result["status"] == "ok"
        assert result["start_date"] == "2026-09-01"  # NEWCO's own first real date, not a fixed 5y anchor
        assert result["risk"]["status"] == "ok"
        assert "AAPL" in result["full_correlation"] and "NEWCO" in result["full_correlation"]

    def test_two_asset_portfolio_bought_days_ago_is_insufficient_not_fabricated(self):
        # Only 2 assets total — there's no third, older holding to fall
        # back on, so this really is "the whole portfolio is too new," not
        # a single blocking position. Correctly distinct from the
        # exclude-just-one-ticker case below.
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "NEWCO": _daily_series("2026-12-10", "2026-12-20", base=50.0, slope=0.03),
            "^GSPC": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.5, "NEWCO": 0.5}, fetch_map)
        assert result["status"] == "insufficient_data"
        assert result["detail"]["reason"] == "no_overlapping_history"
        assert result["detail"]["newest_ticker"] == "NEWCO"

    def test_one_position_bought_days_ago_is_excluded_not_blocking_the_rest(self):
        # REGRESSION — second production bug (Diego, 2026-12-31): even
        # after fix #1 (real overlap instead of a fixed window), a single
        # position bought DAYS ago still made the real overlap too short
        # for the WHOLE portfolio, even though AAPL/MSFT alone share years
        # of history. The engine must exclude only NEWCO and still show a
        # real analysis for AAPL/MSFT — never an all-or-nothing failure.
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "NEWCO": _daily_series("2026-12-10", "2026-12-20", base=50.0, slope=0.03),
            "^GSPC": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.4, "MSFT": 0.4, "NEWCO": 0.2}, fetch_map)
        assert result["status"] == "ok"
        assert result["excluded_tickers"] == ["NEWCO"]
        assert "AAPL" in result["full_correlation"] and "MSFT" in result["full_correlation"]
        assert "NEWCO" not in result["full_correlation"]
        assert result["risk"]["status"] == "ok"

    def test_non_overlapping_histories_is_insufficient_not_a_crash(self):
        fetch_map = {
            "DELISTED_ERA": _daily_series("2018-01-01", "2019-01-01", base=10.0),
            "NEWCO": _daily_series("2026-01-01", "2026-12-20", base=50.0),
            "^GSPC": _daily_series("2017-01-01", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"DELISTED_ERA": 0.5, "NEWCO": 0.5}, fetch_map)
        assert result["status"] == "insufficient_data"
        assert result["detail"]["reason"] == "no_overlapping_history"

    def test_single_asset_is_insufficient_assets_not_a_fabricated_matrix(self):
        result = self._run({"AAPL": 1.0}, {})
        assert result["status"] == "insufficient_assets"
        assert result["full_correlation"] == {}
