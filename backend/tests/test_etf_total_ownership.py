"""Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership."""
from unittest.mock import patch

import pytest

from app.services.asset_classification import ETF, UNKNOWN
from app.services.etf import total_ownership as ownership


def _overview(expense_ratio, name="Test Fund"):
    return {
        "identification": {"name": name},
        "costs": {"expense_ratio_pct": expense_ratio},
    }


def _classify_map(mapping):
    def fake(ticker):
        return mapping.get(ticker.upper(), UNKNOWN)
    return fake


class TestValidateOwnershipRequest:
    def test_rejects_empty_tickers(self):
        with pytest.raises(ownership.InvalidOwnershipInputError) as exc:
            ownership.validate_ownership_request([], 1000, 0, 7)
        assert exc.value.reason == "tickers_required"

    def test_rejects_too_many_tickers(self):
        with pytest.raises(ownership.InvalidOwnershipInputError) as exc:
            ownership.validate_ownership_request(["A", "B", "C", "D", "E"], 1000, 0, 7)
        assert exc.value.reason == "too_many_tickers"

    def test_rejects_duplicate_ticker(self):
        with pytest.raises(ownership.InvalidOwnershipInputError) as exc:
            ownership.validate_ownership_request(["voo", "VOO"], 1000, 0, 7)
        assert exc.value.reason == "duplicate_ticker"

    def test_rejects_non_etf(self):
        with patch("app.services.etf.total_ownership.classify_asset", _classify_map({"AAPL": "equity"})):
            with pytest.raises(ownership.InvalidOwnershipInputError) as exc:
                ownership.validate_ownership_request(["AAPL"], 1000, 0, 7)
        assert exc.value.reason == "not_an_etf"

    def test_rejects_zero_capital_and_contribution(self):
        with patch("app.services.etf.total_ownership.classify_asset", _classify_map({"VOO": ETF})):
            with pytest.raises(ownership.InvalidOwnershipInputError) as exc:
                ownership.validate_ownership_request(["VOO"], 0, 0, 7)
        assert exc.value.reason == "amount_must_be_positive"

    def test_rejects_return_out_of_range(self):
        with patch("app.services.etf.total_ownership.classify_asset", _classify_map({"VOO": ETF})):
            with pytest.raises(ownership.InvalidOwnershipInputError) as exc:
                ownership.validate_ownership_request(["VOO"], 1000, 0, 55)
        assert exc.value.reason == "annual_return_out_of_range"

    def test_accepts_valid_request(self):
        with patch("app.services.etf.total_ownership.classify_asset", _classify_map({"VOO": ETF})):
            tickers, initial, monthly, ret = ownership.validate_ownership_request(["voo"], 10000, 500, 7)
        assert tickers == ["VOO"]
        assert initial == 10000.0
        assert monthly == 500.0
        assert ret == 7.0


class TestSimulateBalance:
    def test_zero_fee_grows_purely_by_return(self):
        # $1000, no contribution, 10% annual return, 0% fee, 12 months --
        # should land close to $1100 (within monthly-compounding rounding).
        balance, contributed = ownership._simulate_balance(1000, 0, 10.0, 0.0, 12)
        assert balance == pytest.approx(1100, rel=0.01)
        assert contributed == 1000.0

    def test_fee_strictly_reduces_final_balance_vs_zero_fee(self):
        with_fee, _ = ownership._simulate_balance(10000, 100, 7.0, 0.5, 120)
        zero_fee, _ = ownership._simulate_balance(10000, 100, 7.0, 0.0, 120)
        assert with_fee < zero_fee

    def test_total_contributed_tracks_initial_plus_monthly(self):
        _, contributed = ownership._simulate_balance(5000, 200, 7.0, 0.1, 24)
        assert contributed == pytest.approx(5000 + 200 * 24)


class TestSimulateTotalOwnership:
    def test_two_etfs_different_costs_produce_different_impact(self):
        overviews = {"VOO": _overview(0.03, "Vanguard S&P 500"), "QQQ": _overview(0.20, "Invesco QQQ")}
        with patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = ownership.simulate_total_ownership(["VOO", "QQQ"], 10000, 0, 7.0)

        voo_row = next(r for r in result["tickers"] if r["ticker"] == "VOO")
        qqq_row = next(r for r in result["tickers"] if r["ticker"] == "QQQ")
        assert voo_row["available"] is True
        assert qqq_row["available"] is True

        voo_30y = next(h for h in voo_row["horizons"] if h["years"] == 30)
        qqq_30y = next(h for h in qqq_row["horizons"] if h["years"] == 30)
        # Higher expense ratio must produce a strictly larger cost impact
        # over the same horizon with identical assumptions.
        assert qqq_30y["cost_impact"] > voo_30y["cost_impact"]
        assert voo_30y["final_value_with_fee"] > qqq_30y["final_value_with_fee"]

    def test_missing_expense_ratio_marked_unavailable_not_zeroed(self):
        overviews = {"GLD": _overview(None, "SPDR Gold Shares")}
        with patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = ownership.simulate_total_ownership(["GLD"], 10000, 0, 7.0)
        row = result["tickers"][0]
        assert row["available"] is False
        assert row["horizons"] == []

    def test_assumptions_echoed_back_verbatim(self):
        overviews = {"VOO": _overview(0.03)}
        with patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = ownership.simulate_total_ownership(["VOO"], 5000, 100, 6.5)
        assert result["assumptions"]["initial_capital"] == 5000
        assert result["assumptions"]["monthly_contribution"] == 100
        assert result["assumptions"]["annual_return_pct_hypothetical"] == 6.5

    def test_all_five_horizons_present(self):
        overviews = {"VOO": _overview(0.03)}
        with patch("app.services.etf.service.get_etf_overview", lambda ticker, use_cache=True, lang="es": overviews[ticker]):
            result = ownership.simulate_total_ownership(["VOO"], 1000, 0, 7.0)
        years = [h["years"] for h in result["tickers"][0]["horizons"]]
        assert years == [1, 5, 10, 20, 30]
