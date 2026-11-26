"""
2026-11-25 (NVDA incident) — `_latest_reported_earnings_period` (screener.py)
used to take `max(period)` over EVERY item Finnhub's /stock/earnings
returns, with no filter at all. Confirmed live for NVDA: Finnhub returned 4
entries, all with `epsActual: null` (including one ~5 weeks in the future),
so the function picked a date nobody has actually reported yet, breaking
the freshness-stamp contract (`_earningsPeriodAsOf`) that relies on it.

Fixed to only consider entries where `epsActual is not None` (never a
truthiness check — a real EPS of exactly 0 must count as reported) AND
whose period is not in the future relative to today.
"""
import app.api.routes.screener as screener


class _FakeResponse:
    def __init__(self, status_code, payload):
        self.status_code = status_code
        self._payload = payload

    def json(self):
        return self._payload


def _patch_finnhub(monkeypatch, status_code, payload):
    import requests

    def _fake_get(url, params=None, timeout=None):
        return _FakeResponse(status_code, payload)

    monkeypatch.setattr(requests, "get", _fake_get)
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    monkeypatch.setattr(screener, "cache_set", lambda key, value, ttl=None: None)
    monkeypatch.setenv("FINNHUB_API_KEY", "fake-key-for-tests")


def test_1_mixed_reported_and_future_estimated_picks_last_reported(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-03-31", "epsActual": 1.23},
        {"period": "2026-06-30", "epsActual": 1.40},
        {"period": "2026-09-30", "epsActual": None},  # future, estimated only
        {"period": "2026-12-31", "epsActual": None},  # future, estimated only
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-06-30"


def test_2_all_epsActual_none_returns_none_nvda_regression(monkeypatch):
    """Exact NVDA incident: 4 periods, all epsActual=None, including a
    future one — must return None, never pick a date."""
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-03-31", "year": 2026, "quarter": 4, "epsActual": None, "epsEstimate": None},
        {"period": "2026-06-30", "year": 2027, "quarter": 1, "epsActual": None, "epsEstimate": None},
        {"period": "2026-09-30", "year": 2027, "quarter": 2, "epsActual": None, "epsEstimate": None},
        {"period": "2026-12-31", "year": 2027, "quarter": 3, "epsActual": None, "epsEstimate": None},
    ])
    assert screener._latest_reported_earnings_period("NVDA") is None


def test_3_real_eps_of_exactly_zero_is_accepted(monkeypatch):
    """A real EPS of 0 must count as reported — `is not None`, never a
    truthiness check (which would wrongly treat 0 as falsy/missing)."""
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-06-30", "epsActual": 0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-06-30"


def test_4_future_period_with_a_populated_epsActual_is_still_excluded(monkeypatch):
    """Defense in depth: even if some future period oddly carries a non-null
    epsActual (shouldn't normally happen, but never trust it blindly), a
    period dated after today must never be selected."""
    future_period = "2099-12-31"
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-06-30", "epsActual": 1.1},
        {"period": future_period, "epsActual": 9.99},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-06-30"


def test_5_invalid_or_missing_period_values_ignored_safely(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": None, "epsActual": 1.0},
        {"epsActual": 1.0},  # no "period" key at all
        {"period": "", "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_6a_empty_response_returns_none(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [])
    assert screener._latest_reported_earnings_period("ANY") is None


def test_6b_non_200_status_returns_none(monkeypatch):
    _patch_finnhub(monkeypatch, 500, None)
    assert screener._latest_reported_earnings_period("ANY") is None


def test_6c_non_list_payload_returns_none(monkeypatch):
    _patch_finnhub(monkeypatch, 200, {"unexpected": "shape"})
    assert screener._latest_reported_earnings_period("ANY") is None


def test_8a_malformed_calendar_date_ignored(monkeypatch):
    """'2026-99-99' isn't a real calendar date — date.fromisoformat rejects
    it, and that one bad entry must not take down the rest of the list."""
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-99-99", "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_8b_non_date_string_ignored(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": "not-a-date", "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_8c_integer_period_ignored(monkeypatch):
    """An int (e.g. 20260930) must never be treated as a date string —
    isinstance check first, never a string comparison/parse on a non-str."""
    _patch_finnhub(monkeypatch, 200, [
        {"period": 20260930, "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_8d_none_period_ignored(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": None, "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_8e_valid_historical_date_with_real_zero_eps_accepted(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-03-31", "epsActual": 0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-03-31"


def test_8f_future_date_with_real_eps_ignored(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2099-01-01", "epsActual": 1.5},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_8g_mixed_valid_and_invalid_picks_latest_valid(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        {"period": "not-a-date", "epsActual": 1.0},
        {"period": 20260930, "epsActual": 1.0},
        {"period": None, "epsActual": 1.0},
        {"period": "2099-01-01", "epsActual": 1.0},  # future, real eps, still excluded
        {"period": "2026-03-31", "epsActual": 1.0},
        {"period": "2026-06-30", "epsActual": None},  # not yet reported
        {"period": "2026-05-31", "epsActual": 0},  # real zero EPS, accepted
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_9a_basic_iso_format_without_dashes_rejected(monkeypatch):
    """'20260930' round-trips through date.fromisoformat (3.11+ accepts the
    basic ISO 8601 format) but isn't canonical 'YYYY-MM-DD' — must be
    rejected by the isoformat() round-trip check, not silently accepted."""
    _patch_finnhub(monkeypatch, 200, [
        {"period": "20260930", "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_9b_iso_week_date_format_rejected(monkeypatch):
    """'2026-W40-3' (ISO week date) also round-trips through
    date.fromisoformat in 3.11+ — not canonical, must be rejected."""
    _patch_finnhub(monkeypatch, 200, [
        {"period": "2026-W40-3", "epsActual": 1.0},
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_9c_none_item_in_list_ignored(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        None,
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_9d_string_item_in_list_ignored(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        "not-a-dict",
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_9e_numeric_item_in_list_ignored(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        12345,
        {"period": "2026-05-31", "epsActual": 1.0},
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_9f_mixed_malformed_items_and_periods_picks_latest_valid(monkeypatch):
    _patch_finnhub(monkeypatch, 200, [
        None,
        "not-a-dict",
        12345,
        {"period": "20260930", "epsActual": 1.0},        # non-canonical format
        {"period": "2026-W40-3", "epsActual": 1.0},       # ISO week date
        {"period": "not-a-date", "epsActual": 1.0},
        {"period": 20260930, "epsActual": 1.0},
        {"period": None, "epsActual": 1.0},
        {"period": "2099-01-01", "epsActual": 1.0},       # future, excluded
        {"period": "2026-03-31", "epsActual": 1.0},
        {"period": "2026-06-30", "epsActual": None},      # not yet reported
        {"period": "2026-05-31", "epsActual": 0},         # valid, real zero EPS
    ])
    assert screener._latest_reported_earnings_period("ANY") == "2026-05-31"


def test_7_no_api_key_returns_none(monkeypatch):
    import requests
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    monkeypatch.setattr(screener, "cache_set", lambda key, value, ttl=None: None)
    monkeypatch.delenv("FINNHUB_API_KEY", raising=False)

    def _fail_if_called(*a, **k):
        raise AssertionError("must not call Finnhub at all when no API key is configured")
    monkeypatch.setattr(requests, "get", _fail_if_called)

    assert screener._latest_reported_earnings_period("ANY") is None
