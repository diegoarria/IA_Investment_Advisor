"""P0 audit (2026-12-09): apply_portfolio_positions (sync.py) already
invalidated sync:*'s own caches on every write, but never
`portfolio_exposure:{user_id}:{portfolio_id}` — the cache
get_portfolio_exposure (service.py) serves to Distribución/Antes de
invertir for up to 60s (_TTL_RESPONSE_S). A user who just bought/sold
could see a Distribución screen missing their newest position for up to
a minute. This test proves the write path now clears that cache key too,
using the real cache module (in-memory fallback) instead of mocking it."""
from unittest.mock import AsyncMock

import pytest

import app.api.routes.sync as sync_module
from app.core import cache as cache_module
from tests.test_arthur_portfolio_transactions import fake_db  # noqa: F401 -- fixture reuse


@pytest.fixture(autouse=True)
def _clear_cache():
    cache_module._mem.clear()
    yield
    cache_module._mem.clear()


@pytest.mark.asyncio
async def test_apply_portfolio_positions_evicts_portfolio_exposure_cache(fake_db, monkeypatch):
    user_id, portfolio_id = "u1", "default"
    cache_key = f"portfolio_exposure:{user_id}:{portfolio_id}"
    cache_module.cache_set(cache_key, {"stale": True}, ttl=60)
    assert cache_module.cache_get(cache_key) == {"stale": True}

    # fake_db (reused from test_arthur_portfolio_transactions) stubs
    # sync_module.cache_delete to a no-op for its own unrelated assertions —
    # undo that here, since this file's whole point is to exercise the
    # real cache_delete call against the real cache module.
    monkeypatch.setattr(sync_module, "cache_delete", cache_module.cache_delete)
    monkeypatch.setattr(sync_module.fmg_service, "log_event", AsyncMock())
    import asyncio
    monkeypatch.setattr(asyncio, "create_task", lambda coro: coro.close())

    await sync_module.apply_portfolio_positions(
        user_id, portfolio_id,
        positions=[{"ticker": "AAPL", "shares": 1, "avgPrice": 100.0, "purchaseDate": "2026-01-01"}],
        currency="USD", portfolio_name="Mi portafolio",
    )

    assert cache_module.cache_get(cache_key) is None, (
        "stale portfolio_exposure cache must be evicted on every portfolio write, "
        "or Distribución/Antes de invertir can show missing positions for up to 60s"
    )
