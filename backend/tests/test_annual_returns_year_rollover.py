"""Mis rendimientos anuales — auto-backfill on calendar-year rollover
(2027-01-01). Diego: "no se guardó el rendimiento YTD del 2026, cuando
cambie de año, debe guardarse aquí y cambiar el YTD al año siguiente
automáticamente." `get_live_ytd_return`'s value is computed fresh on
every call and never persisted (by design, for the CURRENT year) — so
once the calendar flips, the prior year's value simply vanished unless a
manual row already existed. `_backfill_prior_year_if_missing` (called
from `list_returns_with_live`) closes that gap by writing a real,
Jan-1-to-Dec-31 reconstruction of the just-elapsed year into
`user_annual_returns` the first time anyone asks after the flip.

All Supabase access and price computation are mocked — no network."""
import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from app.services import annual_returns_service as svc


class _Res:
    def __init__(self, data):
        self.data = data


def _run(coro):
    return asyncio.run(coro)


class TestBackfillPriorYearIfMissing:
    def test_no_op_when_prior_year_already_has_a_manual_row(self):
        rows = [{"year": 2026, "return_pct": 12.3}]
        with patch.object(svc, "_open_positions", new_callable=AsyncMock) as open_pos, \
             patch.object(svc, "_historical_year_return", new_callable=AsyncMock) as hist, \
             patch.object(svc, "current_year", return_value=2027):
            result = _run(svc._backfill_prior_year_if_missing("u1", rows))
        open_pos.assert_not_called()
        hist.assert_not_called()
        assert result == rows

    def test_no_op_when_user_has_no_open_positions(self):
        with patch.object(svc, "_open_positions", new_callable=AsyncMock, return_value=[]) as open_pos, \
             patch.object(svc, "_historical_year_return", new_callable=AsyncMock) as hist, \
             patch.object(svc, "current_year", return_value=2027):
            result = _run(svc._backfill_prior_year_if_missing("u1", []))
        open_pos.assert_awaited_once_with("u1")
        hist.assert_not_called()
        assert result == []

    def test_no_op_when_historical_return_cannot_be_computed(self):
        positions = [{"ticker": "AAPL", "shares": 10}]
        with patch.object(svc, "_open_positions", new_callable=AsyncMock, return_value=positions), \
             patch.object(svc, "_historical_year_return", new_callable=AsyncMock, return_value=None), \
             patch.object(svc, "upsert_return", new_callable=AsyncMock) as upsert, \
             patch.object(svc, "current_year", return_value=2027):
            result = _run(svc._backfill_prior_year_if_missing("u1", []))
        upsert.assert_not_called()
        assert result == []

    def test_persists_the_prior_year_and_appends_it_to_the_list(self):
        positions = [{"ticker": "AAPL", "shares": 10}]
        saved_row = {"year": 2026, "return_pct": 21.84, "note": None}
        with patch.object(svc, "_open_positions", new_callable=AsyncMock, return_value=positions), \
             patch.object(svc, "_historical_year_return", new_callable=AsyncMock, return_value=21.84) as hist, \
             patch.object(svc, "upsert_return", new_callable=AsyncMock, return_value=saved_row) as upsert, \
             patch.object(svc, "current_year", return_value=2027):
            result = _run(svc._backfill_prior_year_if_missing("u1", []))
        hist.assert_awaited_once_with(positions, 2026)
        upsert.assert_awaited_once_with("u1", 2026, 21.84, note=None)
        assert result == [saved_row]


class TestHistoricalYearReturn:
    def test_none_when_no_tickered_positions(self):
        assert _run(svc._historical_year_return([{"shares": 5}], 2026)) is None

    def test_reuses_compute_portfolio_chart_with_a_closed_calendar_window(self):
        from datetime import datetime
        positions = [{"ticker": "AAPL", "shares": 10, "purchaseDate": "2025-01-01", "avgPrice": 100.0}]
        with patch("app.api.routes.market._compute_portfolio_chart", return_value={"period_pct": 21.84}) as chart:
            pct = _run(svc._historical_year_return(positions, 2026))
        assert pct == 21.84
        args, kwargs = chart.call_args
        assert args[1] == "ytd"
        assert args[2] == datetime(2026, 1, 1)
        assert args[3] == datetime(2026, 12, 31, 23, 59, 59)
        # Naive datetimes only — _compute_portfolio_chart compares custom_end
        # against a naive datetime.now() internally.
        assert args[2].tzinfo is None
        assert args[3].tzinfo is None

    def test_none_when_compute_portfolio_chart_raises(self):
        positions = [{"ticker": "AAPL", "shares": 10}]
        with patch("app.api.routes.market._compute_portfolio_chart", side_effect=RuntimeError("boom")):
            assert _run(svc._historical_year_return(positions, 2026)) is None


class TestListReturnsWithLiveRollsOverTheYear:
    def test_backfills_then_still_returns_the_new_current_years_live_value(self):
        manual_rows = [{"year": 2025, "return_pct": 10.0}]
        backfilled_rows = manual_rows + [{"year": 2026, "return_pct": 21.84, "note": None}]
        with patch.object(svc, "list_returns", new_callable=AsyncMock, return_value=manual_rows), \
             patch.object(svc, "_backfill_prior_year_if_missing", new_callable=AsyncMock, return_value=backfilled_rows) as backfill, \
             patch.object(svc, "get_live_ytd_return", new_callable=AsyncMock, return_value=5.5), \
             patch.object(svc, "current_year", return_value=2027):
            rows = _run(svc.list_returns_with_live("u1"))
        backfill.assert_awaited_once_with("u1", manual_rows)
        years = [r["year"] for r in rows]
        assert years == [2025, 2026, 2027]
        live_row = next(r for r in rows if r["year"] == 2027)
        assert live_row["source"] == "live"
        assert live_row["return_pct"] == 5.5
