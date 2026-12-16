"""Fase 10 (Diego, 2026-12-15) — 'Antes de invertir' → '¿Qué habría pasado
si hubieras invertido?' con la POSICIÓN REAL del usuario en un ticker: usa
las compras ya guardadas en Portafolio (monto y fecha reales de cada una),
nunca un periodo sintético (YTD/1y/3y/5y) ni un monto elegido en pantalla.

Mocks FMP entirely via `fetch_adjusted_price_series` / `_resolve_asset_
identity`'s own underlying fetchers -- deterministic mathematical tests,
never network-dependent."""
from datetime import date, timedelta
from unittest.mock import patch

import pytest

from app.services.asset_classification import EQUITY
from app.services.portfolio_exposure import historical as h
from app.services.portfolio_exposure.combiner import InvalidSimulationInputError

END = date.today() - timedelta(days=1)
_EQUITY_PROFILE_USD = {"company_name": "Apple Inc.", "currency": "USD"}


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


def _flat_series(end: date, n: int, price: float) -> list[dict]:
    return [{"date": d.isoformat(), "adj_close": price} for d in _business_days_back(end, n)]


def _doubling_series(end: date, n: int) -> list[dict]:
    """Price doubles linearly from day 0 to the last day, so any lot
    entering later in the window ends up with a smaller gain than one
    entering on day 0 -- useful to prove each lot is valued from its OWN
    entry, not from the series' first day."""
    days = _business_days_back(end, n)
    m = len(days) - 1
    return [{"date": d.isoformat(), "adj_close": 100.0 * (1 + i / m)} for i, d in enumerate(days)]


def _mocked(series):
    return patch.object(h, "fetch_adjusted_price_series", return_value={"series": series, "warnings": []})


def _identity():
    return patch("app.services.portfolio_exposure.equity_profile.get_equity_profile", return_value=_EQUITY_PROFILE_USD)


def _classify_equity():
    return patch("app.services.asset_classification.classify_asset", return_value=EQUITY)


class TestInputValidation:
    def test_empty_lots_rejected(self):
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_real_position_buy_and_hold("AAPL", [])
        assert exc.value.reason == "no_real_position"

    def test_all_malformed_lots_rejected(self):
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_real_position_buy_and_hold("AAPL", [{"ticker": "AAPL"}])
        assert exc.value.reason == "no_real_position"

    def test_non_positive_shares_or_price_skipped_not_fabricated(self):
        lots = [{"shares": 0, "avgPrice": 100.0, "purchaseDate": (END - timedelta(days=400)).isoformat()}]
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert exc.value.reason == "no_real_position"

    def test_future_purchase_date_skipped(self):
        lots = [{"shares": 1, "avgPrice": 100.0, "purchaseDate": (END + timedelta(days=5)).isoformat()}]
        with pytest.raises(InvalidSimulationInputError) as exc:
            h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert exc.value.reason == "no_real_position"


class TestSingleLot:
    def test_final_value_matches_amount_times_price_ratio(self):
        series = _doubling_series(END, 900)
        purchase = (END - timedelta(days=365))
        lots = [{"shares": 10.0, "avgPrice": 100.0, "purchaseDate": purchase.isoformat()}]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert result["available"] is True
        assert result["initial_amount"] == pytest.approx(1000.0)
        entry_row = next(r for r in series if r["date"] >= purchase.isoformat())
        last_row = series[-1]
        expected_final = 1000.0 * (last_row["adj_close"] / entry_row["adj_close"])
        assert result["final_value"] == pytest.approx(expected_final, rel=1e-6)
        assert result["gain_loss"] == pytest.approx(expected_final - 1000.0, rel=1e-6)
        assert result["cumulative_return_pct"] == pytest.approx((expected_final / 1000.0 - 1) * 100, abs=1e-3)

    def test_lot_entry_uses_nearest_session_on_or_after_purchase_date(self):
        # Purchase date lands on a Saturday -- entry must be the next
        # real trading session, never a fabricated weekend price.
        series = _flat_series(END, 900, 100.0)
        saturday = next(d for d in (END - timedelta(days=i) for i in range(400, 420)) if d.weekday() == 5)
        lots = [{"shares": 1.0, "avgPrice": 100.0, "purchaseDate": saturday.isoformat()}]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert result["available"] is True
        assert result["lots"][0]["entry_date"] != saturday.isoformat()
        assert result["lots"][0]["entry_date"] >= saturday.isoformat()


class TestMultipleLots:
    def test_total_initial_amount_is_sum_of_all_lots(self):
        series = _flat_series(END, 900, 100.0)
        lots = [
            {"shares": 5.0, "avgPrice": 100.0, "purchaseDate": (END - timedelta(days=700)).isoformat()},
            {"shares": 3.0, "avgPrice": 100.0, "purchaseDate": (END - timedelta(days=200)).isoformat()},
        ]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert result["initial_amount"] == pytest.approx(5 * 100.0 + 3 * 100.0)
        assert len(result["lots"]) == 2

    def test_each_lot_valued_from_its_own_entry_not_from_earliest_lot(self):
        series = _doubling_series(END, 900)
        old_purchase = END - timedelta(days=800)
        recent_purchase = END - timedelta(days=50)
        lots = [
            {"shares": 1.0, "avgPrice": 100.0, "purchaseDate": old_purchase.isoformat()},
            {"shares": 1.0, "avgPrice": 100.0, "purchaseDate": recent_purchase.isoformat()},
        ]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        old_lot = next(l for l in result["lots"] if l["purchase_date"] == old_purchase.isoformat())
        recent_lot = next(l for l in result["lots"] if l["purchase_date"] == recent_purchase.isoformat())
        # Price doubles over the whole window, so the OLDER lot (bought
        # earlier, at a lower price) must show a strictly larger gain
        # than the recent one -- proves each lot uses its own entry price,
        # never a shared one.
        old_gain = old_lot["current_value"] - old_lot["amount"]
        recent_gain = recent_lot["current_value"] - recent_lot["amount"]
        assert old_gain > recent_gain

    def test_value_curve_total_equals_sum_of_lots_present_on_each_date(self):
        series = _flat_series(END, 900, 100.0)
        early = END - timedelta(days=700)
        late = END - timedelta(days=10)
        lots = [
            {"shares": 2.0, "avgPrice": 100.0, "purchaseDate": early.isoformat()},
            {"shares": 1.0, "avgPrice": 100.0, "purchaseDate": late.isoformat()},
        ]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        before_second_lot = next(row for row in result["value_curve"] if row["date"] < late.isoformat())
        after_second_lot = result["value_curve"][-1]
        # Flat prices: value never changes per lot, only the SET of lots
        # contributing changes once the second lot's entry date arrives.
        assert before_second_lot["value"] == pytest.approx(200.0, rel=1e-6)
        assert after_second_lot["value"] == pytest.approx(300.0, rel=1e-6)


class TestProviderAndDataGaps:
    def test_empty_provider_series_returns_unavailable_not_an_error(self):
        lots = [{"shares": 1.0, "avgPrice": 100.0, "purchaseDate": (END - timedelta(days=400)).isoformat()}]
        with _classify_equity(), _identity(), _mocked([]):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert result["available"] is False
        assert result["reason"] == "no_price_history"

    def test_lot_purchased_after_all_available_data_is_excluded_with_warning(self):
        series = _flat_series(END - timedelta(days=5), 900, 100.0)
        lots = [{"shares": 1.0, "avgPrice": 100.0, "purchaseDate": END.isoformat()}]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert result["available"] is False
        assert result["reason"] == "no_valid_lots_with_price"


class TestCAGRIsMoneyWeightedApproximation:
    def test_cagr_methodology_is_labeled_as_approximation(self):
        series = _flat_series(END, 900, 100.0)
        lots = [{"shares": 1.0, "avgPrice": 100.0, "purchaseDate": (END - timedelta(days=400)).isoformat()}]
        with _classify_equity(), _identity(), _mocked(series):
            result = h.simulate_real_position_buy_and_hold("AAPL", lots)
        assert result["cagr"]["methodology"] == "money_weighted_average_age_approximation"
