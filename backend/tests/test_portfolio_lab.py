"""Nuvos ETF Intelligence — Fase 2B: Portfolio Lab.

Mocks classify_asset and etf.service.get_etf_overview exactly like
test_portfolio_exposure_combiner.py already does for the real-portfolio
simulator — Portfolio Lab reuses the same combiner functions, so these
tests exercise the NEW code only: input validation, weighted expense
ratio, overlap, and historical-table assembly."""
from unittest.mock import patch

import pytest

from app.services.asset_classification import ETF, UNKNOWN
from app.services.portfolio_exposure.combiner import InvalidSimulationInputError
from app.services.portfolio_lab import lab


def _overview(price, sectors, sector_coverage, countries, country_coverage, expense_ratio=None, name=None, quote_currency="USD", returns=None, risk=None):
    return {
        "identification": {"name": name, "etf_company": "Test Issuer", "quote_currency": quote_currency},
        "price": {
            "current": price,
            "returns": returns if returns is not None else {"ytd_pct": 10.0, "one_year_pct": 20.0},
            "risk": risk if risk is not None else {"annualized_volatility_pct": 15.0, "maximum_drawdown_pct": -8.0, "sufficient_history": True},
        },
        "costs": {"expense_ratio_pct": expense_ratio, "cost_tier": "low"},
        "exposure": {
            "sector_weightings": sectors,
            "sector_weight_sum_in_expected_range": sector_coverage,
            "country_weightings": countries,
            "country_weight_sum_in_expected_range": country_coverage,
            "holdings_count": 100,
        },
    }


@pytest.fixture(autouse=True)
def _clear_cache():
    from app.core import cache as cache_module
    cache_module._mem.clear()
    yield
    cache_module._mem.clear()


def _classify_map(mapping):
    def fake(ticker):
        return mapping.get(ticker.upper(), UNKNOWN)
    return fake


class TestValidateLabPositions:
    def test_rejects_empty(self):
        with pytest.raises(InvalidSimulationInputError) as exc:
            lab.validate_lab_positions([])
        assert exc.value.reason == "positions_required"

    def test_rejects_too_many(self):
        positions = [{"ticker": f"T{i}", "weight_pct": 100 / 11} for i in range(11)]
        with pytest.raises(InvalidSimulationInputError) as exc:
            lab.validate_lab_positions(positions)
        assert exc.value.reason == "too_many_positions"

    def test_rejects_duplicate_ticker(self):
        positions = [{"ticker": "VOO", "weight_pct": 50}, {"ticker": "voo", "weight_pct": 50}]
        with pytest.raises(InvalidSimulationInputError) as exc:
            lab.validate_lab_positions(positions)
        assert exc.value.reason == "duplicate_ticker"

    def test_rejects_weights_not_summing_to_100(self):
        positions = [{"ticker": "VOO", "weight_pct": 50}, {"ticker": "QQQ", "weight_pct": 30}]
        with pytest.raises(InvalidSimulationInputError) as exc:
            lab.validate_lab_positions(positions)
        assert exc.value.reason == "weights_must_sum_to_100"

    def test_accepts_weights_within_tolerance(self):
        positions = [{"ticker": "VOO", "weight_pct": 60.3}, {"ticker": "QQQ", "weight_pct": 39.4}]
        with patch("app.services.portfolio_lab.lab.classify_asset", _classify_map({"VOO": ETF, "QQQ": ETF})):
            cleaned = lab.validate_lab_positions(positions)
        assert len(cleaned) == 2

    def test_rejects_non_etf_ticker(self):
        positions = [{"ticker": "AAPL", "weight_pct": 100}]
        with patch("app.services.portfolio_lab.lab.classify_asset", _classify_map({"AAPL": "equity"})):
            with pytest.raises(InvalidSimulationInputError) as exc:
                lab.validate_lab_positions(positions)
        assert exc.value.reason == "not_an_etf"

    def test_rejects_negative_weight(self):
        positions = [{"ticker": "VOO", "weight_pct": -10}, {"ticker": "QQQ", "weight_pct": 110}]
        with pytest.raises(InvalidSimulationInputError) as exc:
            lab.validate_lab_positions(positions)
        assert exc.value.reason == "amount_must_be_positive"


class TestAnalyzeHypotheticalPortfolio:
    def test_two_etfs_full_coverage(self):
        positions = [{"ticker": "VOO", "weight_pct": 60.0}, {"ticker": "QQQ", "weight_pct": 40.0}]
        overviews = {
            "VOO": _overview(400.0, [{"name": "Tecnología", "weight_pct": 30.0}, {"name": "Salud", "weight_pct": 20.0}], True,
                              [{"name": "Estados Unidos", "weight_pct": 100.0}], True, expense_ratio=0.03, name="Vanguard S&P 500"),
            "QQQ": _overview(350.0, [{"name": "Tecnología", "weight_pct": 50.0}, {"name": "Consumo discrecional", "weight_pct": 15.0}], True,
                              [{"name": "Estados Unidos", "weight_pct": 95.0}], True, expense_ratio=0.20, name="Invesco QQQ"),
        }
        with patch("app.services.portfolio_exposure.combiner.classify_asset", _classify_map({"VOO": ETF, "QQQ": ETF})), \
             patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = lab.analyze_hypothetical_portfolio(positions)

        assert result["exposure"]["valuation"]["total_value_verified"] == pytest.approx(10_000.0, abs=0.5)
        weights = {p["ticker"]: p["weight_pct"] for p in result["exposure"]["positions"]}
        assert weights["VOO"] == pytest.approx(60.0, abs=0.5)
        assert weights["QQQ"] == pytest.approx(40.0, abs=0.5)

        # Weighted expense ratio: 0.03*0.6 + 0.20*0.20... wait QQQ weight is 0.40
        expected = round(0.03 * 0.60 + 0.20 * 0.40, 4)
        assert result["weighted_cost"]["weighted_expense_ratio_pct"] == pytest.approx(expected, abs=0.001)
        assert result["weighted_cost"]["fully_covered"] is True

        overlap_pair = result["overlap"]["pairs"][0]
        assert overlap_pair["sector_overlap"]["computable"] is True
        tech_overlap = next(b for b in overlap_pair["sector_overlap"]["shared_buckets"] if b["name"] == "Tecnología")
        assert tech_overlap["overlap_pct"] == pytest.approx(30.0)  # min(30, 50)

        assert result["historical"]["comparable_across_basket"] is True
        assert len(result["historical"]["rows"]) == 2

    def test_missing_expense_ratio_excluded_not_zeroed(self):
        positions = [{"ticker": "VOO", "weight_pct": 50.0}, {"ticker": "GLD", "weight_pct": 50.0}]
        overviews = {
            "VOO": _overview(400.0, [{"name": "Tecnología", "weight_pct": 30.0}], True, [{"name": "Estados Unidos", "weight_pct": 100.0}], True, expense_ratio=0.03),
            "GLD": _overview(180.0, [], False, [], False, expense_ratio=None),
        }
        with patch("app.services.portfolio_exposure.combiner.classify_asset", _classify_map({"VOO": ETF, "GLD": ETF})), \
             patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = lab.analyze_hypothetical_portfolio(positions)

        wc = result["weighted_cost"]
        assert wc["tickers_missing_expense_ratio"] == ["GLD"]
        assert wc["fully_covered"] is False
        # Weighted average computed ONLY over VOO's 50% share, never pretending GLD costs 0%.
        assert wc["weighted_expense_ratio_pct"] == pytest.approx(0.03, abs=0.001)

        overlap_pair = result["overlap"]["pairs"][0]
        assert overlap_pair["sector_overlap"]["computable"] is False
        assert overlap_pair["country_overlap"]["computable"] is False

    def test_different_quote_currencies_not_comparable(self):
        positions = [{"ticker": "VOO", "weight_pct": 50.0}, {"ticker": "EXXY", "weight_pct": 50.0}]
        overviews = {
            "VOO": _overview(400.0, [{"name": "Tecnología", "weight_pct": 30.0}], True, [{"name": "Estados Unidos", "weight_pct": 100.0}], True, expense_ratio=0.03, quote_currency="USD"),
            "EXXY": _overview(50.0, [{"name": "Tecnología", "weight_pct": 25.0}], True, [{"name": "Alemania", "weight_pct": 100.0}], True, expense_ratio=0.10, quote_currency="EUR"),
        }
        with patch("app.services.portfolio_exposure.combiner.classify_asset", _classify_map({"VOO": ETF, "EXXY": ETF})), \
             patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = lab.analyze_hypothetical_portfolio(positions)

        assert result["historical"]["comparable_across_basket"] is False
