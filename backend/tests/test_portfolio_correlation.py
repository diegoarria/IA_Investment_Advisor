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


def test_full_correlation_ticker_with_no_months_yet_is_none_not_blocking():
    # Una posición recién comprada (0 meses todavía) no debe impedir que
    # el par entre los otros dos activos se calcule con normalidad.
    monthly = {
        "A": {"2024-01": 0.1, "2024-02": -0.05, "2024-03": 0.02},
        "B": {"2024-01": 0.1, "2024-02": -0.05, "2024-03": 0.02},
        "NEWCO": {},
    }
    matrix = corr.compute_full_correlation(monthly)
    assert matrix["A"]["B"] == pytest.approx(1.0)
    assert matrix["A"]["NEWCO"] is None
    assert matrix["NEWCO"]["A"] is None


def test_full_correlation_coverage_reports_shared_month_count():
    monthly = {
        "A": {"2024-01": 0.1, "2024-02": -0.05, "2024-03": 0.02},
        "B": {"2024-02": -0.05, "2024-03": 0.02},
        "NEWCO": {},
    }
    coverage = corr.compute_full_correlation_coverage(monthly)
    assert coverage["A"]["B"] == 2
    assert coverage["A"]["NEWCO"] == 0
    assert coverage["A"]["A"] == 0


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


def test_downside_correlation_fewer_than_two_negative_months_is_truly_insufficient():
    # A Pearson correlation needs at least 2 paired observations to be
    # mathematically defined at all — this is a real limit, not an
    # arbitrary one, and is the ONLY case where a pair (and, if it's the
    # only pair, the overall average) stays `insufficient_data`.
    monthly = {
        "A": {"2024-01": -0.05},
        "B": {"2024-01": -0.04},
    }
    reference = {"2024-01": -0.03}  # only 1 negative month total
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    assert result["pairs"][0]["insufficient_data"] is True
    assert result["pairs"][0]["value"] is None
    assert result["average"] is None
    assert result["insufficient_data"] is True
    assert result["preliminary"] is False


def test_downside_correlation_always_shows_an_average_when_any_pair_is_computable():
    # REGRESSION (Diego, 2026-12-31): "Promedio" must never stay blank
    # just because the sample is shorter than the 6-month confidence bar
    # — it must always analyze the user's REAL portfolio whenever at
    # least one pair has a mathematically valid (>= 2 observations)
    # correlation. `min_months` only controls whether that average is
    # flagged `preliminary`, never whether it exists at all.
    monthly = {
        "A": {"2024-01": -0.05, "2024-02": -0.01},
        "B": {"2024-01": -0.04, "2024-02": -0.02},
    }
    reference = {"2024-01": -0.03, "2024-02": -0.01}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    pair = result["pairs"][0]
    assert pair["n_months"] == 2
    assert pair["insufficient_data"] is False
    assert pair["low_confidence"] is True
    assert pair["value"] is not None
    assert result["average"] is not None
    assert result["insufficient_data"] is False
    assert result["preliminary"] is True


def test_downside_correlation_average_prioritizes_reliable_pairs_when_available():
    monthly = {
        "A": {f"2024-{m:02d}": -0.01 * m for m in range(1, 8)},
        "B": {f"2024-{m:02d}": -0.02 * m for m in range(1, 8)},
        "C": {"2024-01": -0.01, "2024-02": -0.02},  # short history — low_confidence, not insufficient
    }
    reference = {f"2024-{m:02d}": -0.01 for m in range(1, 8)}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    valid = [p for p in result["pairs"] if p["value"] is not None and not p["low_confidence"]]
    assert len(valid) == 1  # only A-B has >= 6 negative-benchmark months in common
    assert result["average"] == pytest.approx(valid[0]["value"])
    assert result["insufficient_data"] is False
    assert result["preliminary"] is False  # a reliable pair exists — no need to caveat the average


def test_downside_correlation_reports_how_many_pairs_were_computed():
    monthly = {
        "A": {f"2024-{m:02d}": -0.01 * m for m in range(1, 8)},
        "B": {f"2024-{m:02d}": -0.02 * m for m in range(1, 8)},
        "C": {"2024-01": -0.01},  # 1 negative month shared with A/B — truly insufficient for C's pairs
    }
    reference = {f"2024-{m:02d}": -0.01 for m in range(1, 8)}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    # 3 total pairs: A-B (computable), A-C (insufficient), B-C (insufficient)
    assert result["total_pairs"] == 3
    assert result["computed_pairs"] == 1
    assert result["insufficient_pairs"] == 2


def test_downside_correlation_no_negative_benchmark_months_is_insufficient():
    # El benchmark nunca cayó en el periodo disponible — no hay ningún
    # mes calificado para ningún par, así que el promedio honestamente
    # no puede calcularse (no es falta de historial, es falta de caídas).
    monthly = {
        "A": {f"2024-{m:02d}": 0.01 * m for m in range(1, 8)},
        "B": {f"2024-{m:02d}": 0.02 * m for m in range(1, 8)},
    }
    reference = {f"2024-{m:02d}": 0.01 for m in range(1, 8)}  # siempre positivo
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    assert result["pairs"][0]["n_months"] == 0
    assert result["pairs"][0]["insufficient_data"] is True
    assert result["average"] is None
    assert result["insufficient_data"] is True
    assert result["computed_pairs"] == 0
    assert result["total_pairs"] == 1


def test_downside_correlation_average_can_be_negative():
    monthly = {
        "A": {f"2024-{m:02d}": -0.01 * m for m in range(1, 8)},
        "B": {f"2024-{m:02d}": 0.02 * m for m in range(1, 8)},  # moves opposite to A
    }
    reference = {f"2024-{m:02d}": -0.01 for m in range(1, 8)}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    assert result["average"] < 0
    assert result["average"] == pytest.approx(-1.0, abs=1e-6)


def test_downside_correlation_constant_series_pair_is_none_not_a_fabricated_zero():
    monthly = {
        "A": {f"2024-{m:02d}": 0.0 for m in range(1, 8)},  # zero variance — undefined correlation
        "B": {f"2024-{m:02d}": -0.01 * m for m in range(1, 8)},
    }
    reference = {f"2024-{m:02d}": -0.01 for m in range(1, 8)}
    result = corr.compute_downside_correlation(monthly, reference, min_months=6)
    assert result["pairs"][0]["value"] is None
    assert result["pairs"][0]["insufficient_data"] is True
    assert result["average"] is None  # the only pair is undefined — nothing to average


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


# ─── interpret_correlation_value / describe_* / summarize_correlation_matrix:
# interpretación educativa de la matriz de correlación (2026-12-31, Diego:
# "el usuario ve +0.34, +0.80... pero no entiende qué significan") ──

def test_interpret_correlation_value_none_is_undefined_not_fabricated():
    result = corr.interpret_correlation_value(None)
    assert result["bucket"] == "undefined"


def test_interpret_correlation_value_buckets_by_magnitude_and_sign():
    assert corr.interpret_correlation_value(0.95)["bucket"] == "positiva_muy_alta"
    assert corr.interpret_correlation_value(0.80)["bucket"] == "positiva_alta"
    assert corr.interpret_correlation_value(0.50)["bucket"] == "positiva_moderada"
    assert corr.interpret_correlation_value(0.34)["bucket"] == "positiva_moderada"
    assert corr.interpret_correlation_value(0.10)["bucket"] == "low"
    assert corr.interpret_correlation_value(0.0)["bucket"] == "low"
    assert corr.interpret_correlation_value(-0.50)["bucket"] == "negativa_moderada"
    assert corr.interpret_correlation_value(-0.95)["bucket"] == "negativa_muy_alta"


def test_interpret_correlation_value_never_claims_causation():
    for v in (0.95, 0.5, -0.5, -0.95, 0.1, None):
        result = corr.interpret_correlation_value(v)
        assert "causa" not in result["explanation"].lower()


def test_describe_pair_observation_insufficient_data_explains_why():
    text = corr.describe_pair_observation("AAPL", "NEWCO", None, 1)
    assert "AAPL" in text and "NEWCO" in text
    assert "1" in text  # refleja el n_months real, no un texto genérico


def test_describe_pair_observation_uses_the_real_value_and_n_months():
    text = corr.describe_pair_observation("AAPL", "MSFT", 0.42, 48)
    assert "48" in text
    assert "0.42" in text


def test_describe_pair_portfolio_impact_none_when_value_missing():
    assert corr.describe_pair_portfolio_impact("AAPL", "MSFT", None, 0.2, 0.3) is None


def test_describe_pair_portfolio_impact_none_when_weight_missing():
    assert corr.describe_pair_portfolio_impact("AAPL", "MSFT", 0.5, None, 0.3) is None
    assert corr.describe_pair_portfolio_impact("AAPL", "MSFT", 0.5, 0.2, None) is None


def test_describe_pair_portfolio_impact_uses_real_weights_never_fabricates_joint_loss():
    text = corr.describe_pair_portfolio_impact("NVDA", "VOO", 0.80, 0.20, 0.35)
    assert "20.0%" in text and "35.0%" in text
    assert "0.80" in text
    assert "pérdida" not in text.lower()  # nunca afirma que correlación implica pérdida conjunta


def test_summarize_correlation_matrix_none_when_no_pair_is_computable():
    full = {"A": {"B": None}, "B": {"A": None}}
    assert corr.summarize_correlation_matrix(["A", "B"], full) is None


def test_summarize_correlation_matrix_reports_highest_lowest_and_negative_pairs():
    full = {
        "A": {"B": 0.8, "C": -0.3},
        "B": {"A": 0.8, "C": 0.1},
        "C": {"A": -0.3, "B": 0.1},
    }
    summary = corr.summarize_correlation_matrix(["A", "B", "C"], full)
    assert summary["analyzed_pairs"] == 3
    assert summary["total_pairs"] == 3
    assert summary["coverage_pct"] == 100.0
    assert summary["highest_pair"] == {"a": "A", "b": "B", "value": 0.8}
    assert summary["lowest_pair"] == {"a": "A", "b": "C", "value": -0.3}
    assert summary["negative_pairs"] == [{"a": "A", "b": "C", "value": -0.3}]
    assert summary["average"] == pytest.approx((0.8 - 0.3 + 0.1) / 3, abs=1e-6)


def test_summarize_correlation_matrix_excludes_uncomputable_pairs_from_coverage():
    full = {
        "A": {"B": 0.5, "C": None},
        "B": {"A": 0.5, "C": None},
        "C": {"A": None, "B": None},
    }
    summary = corr.summarize_correlation_matrix(["A", "B", "C"], full)
    assert summary["analyzed_pairs"] == 1
    assert summary["total_pairs"] == 3
    assert summary["coverage_pct"] == pytest.approx(100 / 3, abs=0.1)


def test_build_correlation_insights_none_with_fewer_than_two_tickers():
    assert corr.build_correlation_insights(["A"], {}, {}, {"A": 1.0}) is None


def test_build_correlation_insights_one_row_per_unique_pair_never_diagonal():
    full = {"A": {"B": 0.5, "A": None}, "B": {"A": 0.5, "B": None}}
    coverage = {"A": {"B": 12}, "B": {"A": 12}}
    insights = corr.build_correlation_insights(["A", "B"], full, coverage, {"A": 0.4, "B": 0.6})
    assert len(insights["pairs"]) == 1
    pair = insights["pairs"][0]
    assert pair["a"] == "A" and pair["b"] == "B"
    assert pair["value"] == 0.5
    assert pair["n_months"] == 12
    assert pair["portfolio_impact"] is not None  # ambos pesos están disponibles
    assert insights["summary"]["average"] == 0.5
    assert insights["considerations"]  # texto de consideraciones siempre presente


def test_build_correlation_insights_portfolio_impact_is_none_without_weight_data():
    full = {"A": {"B": 0.5}, "B": {"A": 0.5}}
    coverage = {"A": {"B": 12}, "B": {"A": 12}}
    insights = corr.build_correlation_insights(["A", "B"], full, coverage, {})
    assert insights["pairs"][0]["portfolio_impact"] is None


# ─── build_reference_scale / describe_diversification_implication:
# Módulo 02 de "Correlation Intelligence" (2026-12-31) — una sola fuente de
# verdad para los 7 coeficientes de ejemplo, nunca una tabla reimplementada
# en Web/Mobile ──

def test_build_reference_scale_covers_the_seven_example_values():
    scale = corr.build_reference_scale()
    assert [row["value"] for row in scale] == [1.0, 0.80, 0.34, 0.0, -0.34, -0.80, -1.0]
    for row in scale:
        assert row["label"]
        assert row["explanation"]
        assert row["diversification_implication"]


def test_build_reference_scale_reuses_interpret_correlation_value_never_a_second_table():
    scale = corr.build_reference_scale()
    for row in scale:
        interp = corr.interpret_correlation_value(row["value"])
        assert row["bucket"] == interp["bucket"]
        assert row["label"] == interp["label"]


def test_describe_diversification_implication_never_guarantees_protection_or_loss():
    for v in (0.95, 0.5, -0.5, -0.95, 0.1, None):
        text = corr.describe_diversification_implication(v).lower()
        assert "garantiza" not in text or "no garantiza" in text


# ─── find_concentrated_correlated_exposure / compute_risk_contributions /
# describe_volatility / describe_drawdown / describe_beta — refinamiento
# 2027-01-01: "no utilizar únicamente el promedio simple de correlaciones
# para determinar si un portafolio está diversificado" ──

def test_find_concentrated_correlated_exposure_flags_high_corr_and_weight():
    full = {"A": {"B": 0.85, "C": 0.1}, "B": {"A": 0.85, "C": 0.1}, "C": {"A": 0.1, "B": 0.1}}
    weights = {"A": 0.30, "B": 0.25, "C": 0.45}
    flagged = corr.find_concentrated_correlated_exposure(full, weights)
    assert len(flagged) == 1
    assert flagged[0]["a"] == "A" and flagged[0]["b"] == "B"
    assert flagged[0]["combined_weight_pct"] == 55.0


def test_find_concentrated_correlated_exposure_ignores_high_corr_with_low_weight():
    full = {"A": {"B": 0.9}, "B": {"A": 0.9}}
    weights = {"A": 0.05, "B": 0.05}
    assert corr.find_concentrated_correlated_exposure(full, weights) == []


def test_find_concentrated_correlated_exposure_ignores_high_weight_with_low_corr():
    full = {"A": {"B": 0.1}, "B": {"A": 0.1}}
    weights = {"A": 0.5, "B": 0.4}
    assert corr.find_concentrated_correlated_exposure(full, weights) == []


def test_compute_monthly_return_volatility_none_with_fewer_than_two_months():
    result = corr.compute_monthly_return_volatility({"A": {"2024-01": 0.1}, "B": {}})
    assert result["A"] is None
    assert result["B"] is None


def test_compute_risk_contributions_none_when_perfect_anticorrelation_cancels_out_variance():
    monthly = {
        "A": {"2024-01": 0.02, "2024-02": -0.01, "2024-03": 0.03, "2024-04": -0.02},
        "B": {"2024-01": -0.02, "2024-02": 0.01, "2024-03": -0.03, "2024-04": 0.02},
    }
    full = {"A": {"B": -1.0}, "B": {"A": -1.0}}  # mismo |retorno|, signo opuesto -> correlación perfecta negativa
    weights = {"A": 0.5, "B": 0.5}
    result = corr.compute_risk_contributions(monthly, weights, full)
    # Perfecta anticorrelación con igual volatilidad y peso: el riesgo combinado cae a ~0 (None, nunca fabricado).
    assert result is None


def test_compute_risk_contributions_none_without_coverage():
    assert corr.compute_risk_contributions({"A": {}, "B": {}}, {"A": 0.5, "B": 0.5}, {}) is None


def test_compute_risk_contributions_reports_coverage_and_sums_to_100():
    monthly = {
        "A": {"2024-01": 0.02, "2024-02": -0.01, "2024-03": 0.03},
        "B": {"2024-01": 0.01, "2024-02": 0.02, "2024-03": -0.01},
    }
    full = {"A": {"B": 0.3}, "B": {"A": 0.3}}
    weights = {"A": 0.6, "B": 0.4}
    result = corr.compute_risk_contributions(monthly, weights, full)
    assert result is not None
    assert result["covered_pairs"] == 1
    assert result["total_pairs"] == 1
    assert sum(result["contributions_pct"].values()) == pytest.approx(100.0, abs=0.01)
    assert result["portfolio_monthly_volatility_pct"] > 0


def test_describe_volatility_adapts_text_to_magnitude():
    assert corr.describe_volatility(None) != corr.describe_volatility(5.0)
    assert "baja" in corr.describe_volatility(5.0)
    assert "muy alta" in corr.describe_volatility(50.0)


def test_describe_drawdown_uses_absolute_magnitude_for_tiers():
    text = corr.describe_drawdown(-29.5)
    assert "29.5" in text
    assert "severa" in text


def test_describe_beta_matches_diegos_exact_example_for_136():
    text = corr.describe_beta(1.36)
    assert "36%" in text
    assert "no significa que siempre vaya a subir o bajar" in text


def test_describe_beta_close_to_one_is_a_third_sentence():
    near_one = corr.describe_beta(1.0)
    above = corr.describe_beta(1.36)
    below = corr.describe_beta(0.6)
    assert near_one != above != below


def test_build_diversification_diagnosis_includes_limitations():
    d = corr.build_diversification_diagnosis(0.1, 0.4, 50.0)
    assert d["limitations"]


def test_build_diversification_diagnosis_prioritizes_concentrated_exposure_over_gap():
    concentrated = [{"a": "NVDA", "b": "VOO", "value": 0.8, "combined_weight_pct": 55.0}]
    d = corr.build_diversification_diagnosis(0.1, 0.4, 55.0, concentrated_exposure=concentrated)
    assert "NVDA" in d["finding"] and "VOO" in d["finding"]


def test_build_diversification_diagnosis_without_concentrated_exposure_keeps_old_gap_behavior():
    # No concentrated_exposure arg at all — exact same call shape as before this
    # round, must produce the exact same gap-based finding (backward compatible).
    d = corr.build_diversification_diagnosis(0.1, 0.4, 50.0)
    assert "correlacionados durante las caídas" in d["finding"]


# ─── compute_portfolio_correlation: REGRESSION — the real portfolio must
# ALWAYS be analyzable, no matter how recent any single position is ──
#
# Two earlier production incidents (2026-12-31, Diego) both came from the
# same root cause: every ticker was forced onto ONE shared daily calendar
# before anything could be computed, so a single recent/short-history
# position could make the ENTIRE portfolio "insufficient_data" — first via
# a fixed 5-year anchor, then (after that fix) via a real-overlap window
# that was still too short whenever the portfolio had few assets. Neither
# fix addressed the actual architectural flaw: correlation is a PAIRWISE,
# per-month calculation that never needed a shared daily calendar at all.
#
# This redesign computes each ticker's own monthly returns independently.
# A pair with too little shared history simply shows `None`/
# `insufficient_data` for THAT pair — it can never blank out the rest of
# the matrix, the other pairs, or the portfolio itself. Only the combined
# risk index (volatility/drawdown of ONE blended curve) still needs an
# aligned calendar, and even that now degrades by excluding one ticker at
# a time instead of failing outright, down to a single asset if needed.

class TestComputePortfolioCorrelation:
    @staticmethod
    def _run(weights, fetch_map, betas=None):
        betas = betas or {t: 1.0 for t in weights}
        with patch.object(corr, "fetch_adjusted_price_series", side_effect=lambda t, start, end: fetch_map.get(t, {"series": [], "warnings": []})), \
             patch("app.services.financial_data_service.get_beta", side_effect=lambda t: betas.get(t)):
            return asyncio.run(corr.compute_portfolio_correlation(weights))

    def test_one_recently_bought_position_does_not_block_the_whole_portfolio(self):
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "NEWCO": _daily_series("2026-09-01", "2026-12-20", base=50.0, slope=0.03),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.4, "MSFT": 0.4, "NEWCO": 0.2}, fetch_map)
        assert result["status"] == "ok"
        assert result["risk"]["status"] == "ok"
        assert "AAPL" in result["full_correlation"] and "NEWCO" in result["full_correlation"]
        assert result["full_correlation"]["AAPL"]["MSFT"] is not None

    def test_two_asset_portfolio_bought_days_ago_still_shows_the_portfolio(self):
        # REGRESSION — third incident: only 2 assets total, one bought
        # days ago. Earlier redesigns still failed the WHOLE portfolio
        # here because they required one shared calendar across ALL
        # tickers before computing anything. The real portfolio must
        # always be readable: risk still gets a (short but real) combined
        # curve using the actual overlap — no arbitrary day floor blocks
        # it — even though the AAPL-NEWCO correlation pair itself can't
        # be computed yet (NEWCO has under a month of history).
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "NEWCO": _daily_series("2026-12-10", "2026-12-20", base=50.0, slope=0.03),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.5, "NEWCO": 0.5}, fetch_map)
        assert result["status"] == "ok"
        assert "AAPL" in result["full_correlation"] and "NEWCO" in result["full_correlation"]
        assert result["full_correlation"]["AAPL"]["NEWCO"] is None  # NEWCO: under a month, no pair yet
        assert result["correlation_status"] == "insufficient_data"  # no pair could be computed at all
        assert result["risk"]["status"] == "ok"  # still real — uses NEWCO's own 10-day overlap with AAPL
        assert "excluded_tickers" not in result["risk"]  # no genuine data gap — nothing excluded
        assert result["data_coverage"]["NEWCO"]["trading_days"] > 0  # NEWCO's own coverage is still reported

    def test_data_gap_in_one_ticker_excludes_only_that_ticker_from_risk(self):
        # REGRESSION — recency alone must never exclude a ticker from
        # risk (the overlap window is used as-is, however short). Only a
        # genuine, irrellenable gap inside the shared window (more than
        # align_series' own forward-fill tolerance) should ever cause an
        # exclusion — and it must be EXACTLY the ticker align_series
        # identifies, never a guess based on "whichever is newest."
        aapl = _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01)
        gappy_full = _daily_series("2023-01-01", "2026-12-20", base=60.0, slope=0.01)
        gappy = {"series": [r for r in gappy_full["series"] if not ("2025-06-01" <= r["date"] <= "2025-06-20")], "warnings": []}
        fetch_map = {
            "AAPL": aapl,
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "GAPPY": gappy,
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.4, "MSFT": 0.4, "GAPPY": 0.2}, fetch_map)
        assert result["status"] == "ok"
        assert result["risk"]["excluded_tickers"] == ["GAPPY"]
        assert result["risk"]["status"] == "ok"
        assert "GAPPY" in result["full_correlation"]  # the gap doesn't affect the pairwise correlation at all
        assert result["full_correlation"]["AAPL"]["MSFT"] is not None

    def test_non_overlapping_histories_still_shows_the_portfolio(self):
        # No calendar overlap at all between the two tickers — the
        # correlation pair can't be computed (no shared months), but each
        # ticker's own data still shows, and risk falls back to whichever
        # one ticker aligns (the older one, once the newer is excluded).
        fetch_map = {
            "DELISTED_ERA": _daily_series("2018-01-01", "2019-01-01", base=10.0, slope=0.05),
            "NEWCO": _daily_series("2026-01-01", "2026-12-20", base=50.0, slope=0.05),
            "SPY": _daily_series("2017-01-01", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"DELISTED_ERA": 0.5, "NEWCO": 0.5}, fetch_map)
        assert result["status"] == "ok"
        assert result["full_correlation"]["DELISTED_ERA"]["NEWCO"] is None
        assert result["risk"]["status"] == "ok"
        assert result["risk"]["excluded_tickers"] == ["NEWCO"]

    def test_empty_benchmark_fetch_leaves_the_full_matrix_untouched(self):
        # REGRESSION — incidente #4 (2026-12-31): "^GSPC" no tiene datos en
        # el endpoint dividend-adjusted de FMP y devolvía SIEMPRE una serie
        # vacía para el benchmark, sin error. Esto nunca rompía la matriz de
        # correlación completa (no depende del benchmark) pero dejaba la
        # correlación en caídas sin poder ejecutarse jamás. Este test
        # reproduce exactamente ese escenario end-to-end: el benchmark
        # ("SPY") no devuelve ningún dato mientras los tickers reales del
        # portafolio sí tienen historial completo.
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "SPY": {"series": [], "warnings": ["no_data"]},
        }
        result = self._run({"AAPL": 0.5, "MSFT": 0.5}, fetch_map)
        assert result["status"] == "ok"
        assert result["full_correlation"]["AAPL"]["MSFT"] is not None  # la matriz general sigue intacta
        downside = result["downside_correlation"]
        assert downside["insufficient_data"] is True
        assert downside["average"] is None
        assert downside["computed_pairs"] == 0
        assert downside["pairs"] == []  # benchmark vacío: ni siquiera se intenta calcular por par

    def test_single_asset_shows_its_own_risk_not_a_fabricated_correlation(self):
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 1.0}, fetch_map)
        assert result["status"] == "insufficient_assets"  # correlation needs >= 2 assets by definition
        assert result["full_correlation"] == {}
        assert result["risk"]["status"] == "ok"  # but AAPL's own volatility/drawdown still show
        assert result["risk"]["weighted_beta"] == pytest.approx(1.0)

    def test_zero_verifiable_assets_is_insufficient_assets_not_a_crash(self):
        result = self._run({}, {})
        assert result["status"] == "insufficient_assets"
        assert result["full_correlation"] == {}
        assert result["risk"]["status"] == "insufficient_data"

    def test_position_with_a_single_hours_old_price_point_does_not_block_the_rest(self):
        # A position bought hours ago may only have ONE real daily close
        # on record yet. It must never crash the pipeline and must never
        # block the other, well-established assets from being analyzed —
        # and it is still included in the risk curve using that one real
        # point, not excluded just for being brand new.
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "BRAND_NEW": {"series": [{"date": "2026-12-20", "adj_close": 10.0}], "warnings": []},
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.4, "MSFT": 0.4, "BRAND_NEW": 0.2}, fetch_map)
        assert result["status"] == "ok"
        assert "BRAND_NEW" in result["full_correlation"]
        assert result["full_correlation"]["BRAND_NEW"]["AAPL"] is None  # 0 monthly returns yet — not a crash
        assert result["full_correlation"]["AAPL"]["MSFT"] is not None
        assert result["risk"]["status"] == "ok"
        assert "excluded_tickers" not in result["risk"]  # BRAND_NEW's one real point still counted
        assert result["data_coverage"]["BRAND_NEW"]["trading_days"] == 1

    def test_ticker_with_zero_price_history_is_excluded_from_risk_not_blocking_the_rest(self):
        # A ticker FMP has never returned a single quote for (e.g. a
        # brand-new or unrecognized listing) has nothing to contribute to
        # the combined risk curve — it must be excluded there while
        # AAPL/MSFT's own analysis proceeds normally.
        fetch_map = {
            "AAPL": _daily_series("2023-01-01", "2026-12-20", base=100.0, slope=0.01),
            "MSFT": _daily_series("2023-01-01", "2026-12-20", base=200.0, slope=0.02),
            "NODATA": {"series": [], "warnings": ["no_data"]},
            "SPY": _daily_series("2021-12-20", "2026-12-20", base=4000.0, slope=0.5),
        }
        result = self._run({"AAPL": 0.4, "MSFT": 0.4, "NODATA": 0.2}, fetch_map)
        assert result["status"] == "ok"
        assert "NODATA" in result["full_correlation"]  # still a key, just unable to correlate yet
        assert result["full_correlation"]["NODATA"]["AAPL"] is None
        assert result["risk"]["status"] == "ok"
        assert result["risk"]["excluded_tickers"] == ["NODATA"]
        assert result["data_coverage"]["NODATA"]["trading_days"] == 0
