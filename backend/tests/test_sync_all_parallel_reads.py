"""
GET /sync/all — Fase 13 (optimización de rendimiento, 2026-12-14),
REVERTED same day after a real production incident.

The 4 independent Supabase reads behind this endpoint (portfolio,
paper trading, profile, watchlist) were switched to run concurrently
via asyncio.gather — but running them concurrently via
asyncio.to_thread against the SAME shared Supabase client surfaced a
real thread-safety issue in postgrest-py/httpx under production load:
/sync/all itself started returning 500s, and the same corrupted
shared-client state cascaded into unrelated endpoints (billing/status)
failing with postgrest "Missing response" (code 204) errors around the
same time — confirmed live via Railway logs. Reverted to plain
sequential awaits. This test now proves the SEQUENTIAL behavior (and
that the response shape is unchanged), so a future reintroduction of
unsafe concurrency here fails loudly instead of silently.
"""
import asyncio
import time

import app.api.routes.sync as sync_mod


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeQueryBuilder:
    """Enough of the Supabase query-builder chain for `_fetch_profile`'s
    `db.table(...).select(...).eq(...)` call to build without erroring —
    `run_query`/`run_query_verified_nonempty` are monkeypatched below and
    never actually execute this builder."""
    def select(self, *_a, **_k):
        return self

    def eq(self, *_a, **_k):
        return self

    def order(self, *_a, **_k):
        return self


class _FakeDB:
    def table(self, _name):
        return _FakeQueryBuilder()


SLEEP_S = 0.05


def _make_sleepy_reads(calls: list[tuple[str, float]]):
    """Each fake read records its own start time, then sleeps."""
    async def _verified_nonempty(builder_factory):
        calls.append(("portfolio_or_watchlist", time.monotonic()))
        await asyncio.sleep(SLEEP_S)
        return _FakeResult([])

    async def _plain(query_builder):
        calls.append(("profile", time.monotonic()))
        await asyncio.sleep(SLEEP_S)
        return _FakeResult([{"subscription_tier": "free"}])

    return _verified_nonempty, _plain


async def _run_get_all(monkeypatch, calls: list[tuple[str, float]]):
    monkeypatch.setattr(sync_mod, "get_supabase", lambda: _FakeDB())
    monkeypatch.setattr(sync_mod, "cache_get", lambda _k: None)  # force the full (non-cached) path
    monkeypatch.setattr(sync_mod, "cache_set", lambda *_a, **_k: None)

    verified_nonempty, plain = _make_sleepy_reads(calls)
    monkeypatch.setattr(sync_mod, "run_query_verified_nonempty", verified_nonempty)
    monkeypatch.setattr(sync_mod, "run_query", plain)

    return await sync_mod.get_all(user_id="u-test-1")


def test_the_4_reads_run_sequentially_not_concurrently(monkeypatch):
    """Reverted behavior, confirmed: ~4x SLEEP_S, not ~1x. A future
    attempt to parallelize this again (same postgrest-py/httpx
    concurrency hazard) will make this test fail fast rather than only
    surfacing as a live production incident."""
    calls: list[tuple[str, float]] = []
    start = time.monotonic()
    asyncio.run(_run_get_all(monkeypatch, calls))
    elapsed = time.monotonic() - start

    assert elapsed >= 3.5 * SLEEP_S, (
        f"expected the 4 reads to run sequentially (~{4 * SLEEP_S}s), took {elapsed:.3f}s — "
        "looks concurrent again; see this file's own docstring for why that regressed production"
    )
    assert len(calls) == 4


def test_response_shape_unchanged_by_the_revert(monkeypatch):
    calls: list[tuple[str, float]] = []
    resp = asyncio.run(_run_get_all(monkeypatch, calls))

    # Same real response contract as always.
    assert resp["portfolio"] == {"positions": [], "currency": "USD"}
    assert resp["portfolios"] == []
    assert resp["paper"]["cash"] == 10000
    assert resp["watchlist"] == []
    assert resp["trial"]["tier"] == "free"
