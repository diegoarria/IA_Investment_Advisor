"""P0 audit (2026-12-09): proves the actual Distribución/Antes de invertir
read path (service._read_portfolio -> database.run_query_verified_nonempty)
tells apart a genuinely empty portfolio from a stale-singleton false empty —
the root cause behind users seeing 'portfolio not found' or missing
positions even though their data was fine in Supabase.

Unlike test_portfolio_exposure_service.py's own fixture (which monkeypatches
run_query_verified_nonempty itself, bypassing its internal retry-against-a-
fresh-client logic), this file leaves the REAL run_query_verified_nonempty
in place and only fakes its two Supabase client dependencies — so the
fallback-to-fresh-client behavior is actually exercised."""
from unittest.mock import patch

import pytest

import app.core.database as database_module
from app.services.asset_classification import ETF
from app.services.portfolio_exposure.service import PortfolioNotFoundError, get_portfolio_exposure


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeQuery:
    """Mirrors the real Supabase query builder's SYNCHRONOUS .execute() —
    the real database.run_query calls it via asyncio.to_thread(lambda:
    query_builder.execute()), never awaits it directly, so this fake must
    stay sync (unlike other test files' fakes that bypass run_query
    entirely by monkeypatching it)."""

    def __init__(self, store: dict, table_name: str):
        self._store, self._table_name, self._filters = store, table_name, {}

    def select(self, *_a, **_k):
        return self

    def eq(self, key, value):
        self._filters[key] = value
        return self

    def execute(self):
        table = self._store.get(self._table_name, {})
        rows = [row for row in table.values() if all(row.get(k) == v for k, v in self._filters.items())]
        return _FakeResult(rows)


class _FakeDB:
    def __init__(self, store):
        self._store = store

    def table(self, name):
        return _FakeQuery(self._store, name)


@pytest.fixture(autouse=True)
def _no_response_cache(monkeypatch):
    import app.services.portfolio_exposure.service as service_module
    monkeypatch.setattr(service_module, "cache_get", lambda *_a, **_k: None)
    monkeypatch.setattr(service_module, "cache_set", lambda *_a, **_k: None)


def _real_row():
    return {
        "user_id": "u1", "portfolio_id": "default", "portfolio_name": "Mi portafolio",
        "positions": {
            "_v": 3, "currency": "USD",
            "positions": [{"ticker": "VOO", "shares": 10, "avgPrice": 400.0, "purchaseDate": "2026-01-01"}],
            "closed_positions": [], "inception_date": "2026-01-01",
        },
        "updated_at": "2026-09-18T00:00:00+00:00",
    }


@pytest.mark.asyncio
async def test_stale_singleton_empty_read_recovers_via_fresh_client(monkeypatch):
    """The singleton (get_supabase) comes back empty — e.g. a stale-pinned
    connection — but the user's portfolio genuinely exists: a second,
    independent read via get_fresh_supabase must find it, and
    get_portfolio_exposure must return the real positions, never a false
    404 or an incorrectly-empty exposure."""
    empty_db = _FakeDB({"user_portfolio": {}})
    real_db = _FakeDB({"user_portfolio": {"u1": _real_row()}})

    monkeypatch.setattr(database_module, "get_supabase", lambda: empty_db)
    monkeypatch.setattr(database_module, "get_fresh_supabase", lambda: real_db)

    overview = {
        "price": {"current": 400.0}, "costs": {"nav_currency": "USD"},
        "exposure": {
            "sector_weightings": [{"name": "Tecnología", "weight_pct": 30.0}],
            "sector_weight_sum_in_expected_range": True,
            "country_weightings": [{"name": "Estados Unidos", "weight_pct": 99.0}],
            "country_weight_sum_in_expected_range": True,
        },
        "identification": {"name": None, "etf_company": None},
    }
    with patch("app.services.portfolio_exposure.combiner.classify_asset", return_value=ETF), \
         patch("app.services.etf.service.get_etf_overview", return_value=overview):
        result = await get_portfolio_exposure("u1", "default")

    assert result["positions"][0]["ticker"] == "VOO"
    assert result["valuation"]["position_count"] == 1


@pytest.mark.asyncio
async def test_genuinely_nonexistent_portfolio_still_404s_after_fresh_retry(monkeypatch):
    """Both the singleton AND the independent fresh client agree the
    portfolio doesn't exist — that's the real, honest 404 case, and must
    stay a PortfolioNotFoundError rather than being papered over."""
    empty_db = _FakeDB({"user_portfolio": {}})
    monkeypatch.setattr(database_module, "get_supabase", lambda: empty_db)
    monkeypatch.setattr(database_module, "get_fresh_supabase", lambda: empty_db)

    with pytest.raises(PortfolioNotFoundError):
        await get_portfolio_exposure("u1", "default")
