"""
GET /sync/all — Fase 13 (optimización de rendimiento, 2026-12-14).

Real finding from the perf audit: the 4 independent Supabase reads behind
this endpoint (portfolio, paper trading, profile, watchlist) were awaited
one after another instead of run concurrently, roughly quadrupling this
leg's latency on a cache miss. This test proves the fix: the 4 reads now
run concurrently (asyncio.gather), and the merged response is unchanged.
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
    """Each fake read records its own start time, then sleeps — if the 4
    reads really run concurrently, total wall time stays close to
    SLEEP_S; if they're still sequential, it's ~4x that."""
    async def _verified_nonempty(builder_factory):
        calls.append(("portfolio_or_watchlist", time.monotonic()))
        await asyncio.sleep(SLEEP_S)
        # Both portfolio and watchlist go through this same helper — tell
        # them apart by a distinguishing select column instead.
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


def test_the_4_reads_run_concurrently_not_sequentially(monkeypatch):
    calls: list[tuple[str, float]] = []
    start = time.monotonic()
    asyncio.run(_run_get_all(monkeypatch, calls))
    elapsed = time.monotonic() - start

    # 4 reads sequentially would take ~4 * SLEEP_S (~0.20s); concurrently,
    # ~1 * SLEEP_S (~0.05s) plus overhead. The midpoint is a safe,
    # non-flaky threshold either way this could regress.
    assert elapsed < 2 * SLEEP_S, (
        f"expected the 4 reads to run concurrently (~{SLEEP_S}s), took {elapsed:.3f}s — "
        "looks sequential again"
    )
    # All 4 really ran (3 portfolio/paper/watchlist-shaped + 1 profile-shaped).
    assert len(calls) == 4


def test_response_shape_unchanged_by_the_parallelization(monkeypatch):
    calls: list[tuple[str, float]] = []
    resp = asyncio.run(_run_get_all(monkeypatch, calls))

    # Same real response contract as before — just built from concurrently
    # fetched reads instead of sequential ones.
    assert resp["portfolio"] == {"positions": [], "currency": "USD"}
    assert resp["portfolios"] == []
    assert resp["paper"]["cash"] == 10000
    assert resp["watchlist"] == []
    assert resp["trial"]["tier"] == "free"
