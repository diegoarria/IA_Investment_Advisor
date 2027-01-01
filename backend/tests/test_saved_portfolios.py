"""
Tests — app.api.routes.saved_portfolios's pure validation helpers (Fase 1,
Portfolio Builder / Hypothetical Portfolios, Diego 2027-01-01 approval).

Only the pure validation/serialization helpers are tested here
(`_validate_allocations`, `_validate_optional_fields`, `_serialize`) — no
FastAPI TestClient/route-level tests, following the same established
convention as test_watchlist_batch_scores.py (mocking Supabase's fluent
query builder end-to-end is avoided throughout this suite).
"""
import pytest
from fastapi import HTTPException

from app.api.routes.saved_portfolios import (
    _serialize,
    _validate_allocations,
    _validate_optional_fields,
)


class TestValidateAllocations:
    def test_accepts_allocations_summing_to_exactly_100(self):
        result = _validate_allocations([
            {"ticker": "nvda", "weight_pct": 60},
            {"ticker": "voo", "weight_pct": 40},
        ])
        assert result == [
            {"ticker": "NVDA", "weight_pct": 60.0},
            {"ticker": "VOO", "weight_pct": 40.0},
        ]

    def test_uppercases_and_strips_tickers(self):
        result = _validate_allocations([{"ticker": "  aapl ", "weight_pct": 100}])
        assert result[0]["ticker"] == "AAPL"

    def test_tolerates_small_float_rounding_within_half_percent(self):
        # 33.34 + 33.33 + 33.33 = 99.999999... in float — must not fail
        result = _validate_allocations([
            {"ticker": "A", "weight_pct": 33.34},
            {"ticker": "B", "weight_pct": 33.33},
            {"ticker": "C", "weight_pct": 33.33},
        ])
        assert len(result) == 3

    def test_rejects_weights_not_summing_to_100(self):
        with pytest.raises(HTTPException) as exc:
            _validate_allocations([{"ticker": "NVDA", "weight_pct": 50}])
        assert exc.value.status_code == 422
        assert "100%" in exc.value.detail

    def test_never_silently_rescales(self):
        """The server must reject an unbalanced basket, not quietly
        renormalize it — Diego's explicit "validación transparente"
        requirement. A silent rescale here would mean the saved
        allocations don't match what the user actually typed."""
        with pytest.raises(HTTPException):
            _validate_allocations([
                {"ticker": "NVDA", "weight_pct": 60},
                {"ticker": "VOO", "weight_pct": 60},
            ])

    def test_rejects_empty_list(self):
        with pytest.raises(HTTPException) as exc:
            _validate_allocations([])
        assert exc.value.status_code == 422

    def test_rejects_non_list(self):
        with pytest.raises(HTTPException):
            _validate_allocations({"NVDA": 100})

    def test_rejects_missing_ticker(self):
        with pytest.raises(HTTPException) as exc:
            _validate_allocations([{"ticker": "", "weight_pct": 100}])
        assert "ticker" in exc.value.detail.lower()

    def test_rejects_duplicate_ticker(self):
        with pytest.raises(HTTPException) as exc:
            _validate_allocations([
                {"ticker": "NVDA", "weight_pct": 50},
                {"ticker": "nvda", "weight_pct": 50},
            ])
        assert "duplicado" in exc.value.detail.lower()

    def test_rejects_non_numeric_weight(self):
        with pytest.raises(HTTPException):
            _validate_allocations([{"ticker": "NVDA", "weight_pct": "mucho"}])

    def test_rejects_zero_or_negative_weight(self):
        with pytest.raises(HTTPException):
            _validate_allocations([
                {"ticker": "NVDA", "weight_pct": 0},
                {"ticker": "VOO", "weight_pct": 100},
            ])


class TestValidateOptionalFields:
    def test_all_none_is_valid(self):
        result = _validate_optional_fields({})
        assert result == {
            "period": None,
            "rebalance_frequency": None,
            "initial_capital": None,
            "monthly_contribution": None,
        }

    def test_reuses_strategy_simulator_valid_periods(self):
        # "2y" is not one of strategy_simulator's real periods (1y/3y/5y/10y)
        with pytest.raises(HTTPException) as exc:
            _validate_optional_fields({"period": "2y"})
        assert exc.value.status_code == 422

    def test_accepts_valid_period_and_rebalance_frequency(self):
        result = _validate_optional_fields({"period": "5y", "rebalance_frequency": "quarterly"})
        assert result["period"] == "5y"
        assert result["rebalance_frequency"] == "quarterly"

    def test_rejects_invalid_rebalance_frequency(self):
        with pytest.raises(HTTPException):
            _validate_optional_fields({"rebalance_frequency": "weekly"})

    def test_rejects_negative_initial_capital(self):
        with pytest.raises(HTTPException):
            _validate_optional_fields({"initial_capital": -100})

    def test_rejects_negative_monthly_contribution(self):
        with pytest.raises(HTTPException):
            _validate_optional_fields({"monthly_contribution": -10})

    def test_coerces_numeric_strings(self):
        result = _validate_optional_fields({"initial_capital": "1000", "monthly_contribution": "50"})
        assert result["initial_capital"] == 1000.0
        assert result["monthly_contribution"] == 50.0


class TestSerialize:
    def test_serializes_only_expected_fields_never_leaks_user_id(self):
        row = {
            "user_id": "secret-user-id",
            "portfolio_key": "abc-123",
            "name": "Mi portafolio tecnológico",
            "allocations": [{"ticker": "NVDA", "weight_pct": 100}],
            "initial_capital": 1000,
            "monthly_contribution": None,
            "period": "5y",
            "rebalance_frequency": "none",
            "created_at": "2027-01-01T00:00:00Z",
            "updated_at": "2027-01-01T00:00:00Z",
        }
        result = _serialize(row)
        assert "user_id" not in result
        assert result["portfolio_key"] == "abc-123"
        assert result["name"] == "Mi portafolio tecnológico"

    def test_handles_missing_optional_fields(self):
        row = {"portfolio_key": "abc", "name": "X", "allocations": []}
        result = _serialize(row)
        assert result["initial_capital"] is None
        assert result["period"] is None
