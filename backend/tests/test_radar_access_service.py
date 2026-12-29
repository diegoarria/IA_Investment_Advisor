"""Nuvos Radar Freemium access gate — Fase 2 (Diego, 2026-12-29).

Unit tests for `app.services.radar_access_service.check_radar_access`,
the single chokepoint both protected endpoints (company-diagnostic[/public],
qualitative-content/{ticker}) call before building/returning any real
ficha data.

These tests fake `get_supabase().rpc("radar_unlock_ticker", ...)` with an
in-process store that mirrors migration 139's actual SQL semantics
(idempotent re-unlock, hard 3-ticker cap, per-user serialization via a
real `threading.Lock` — `run_query` offloads to a thread via
`asyncio.to_thread`, so a real lock is the correct stand-in for
Postgres's `pg_advisory_xact_lock` at this layer). The migration's own
atomicity guarantee is verified separately and statically in
`test_radar_weekly_unlocks_migration.py`; these tests verify the SERVICE
calls that RPC correctly and relays its answer without introducing any
of its own racy logic (e.g. deciding `allowed` from a locally-read count
instead of trusting the RPC's own answer).
"""
import asyncio
import threading

import pytest

import app.services.radar_access_service as ras


def _run(coro):
    return asyncio.run(coro)


class _FakeRpcResult:
    def __init__(self, data):
        self.data = data


class _FakeRpcBuilder:
    def __init__(self, fn, name, params):
        self._fn, self._name, self._params = fn, name, params

    def execute(self):
        return _FakeRpcResult(self._fn(self._name, self._params))


class _ExplodingRpcBuilder:
    def execute(self):
        raise RuntimeError("simulated DB outage")


class _FakeRadarUnlockStore:
    """Mirrors migration 139's radar_unlock_ticker semantics in Python,
    serialized by a real lock — see module docstring."""

    def __init__(self, limit: int = 3):
        self.limit = limit
        self._unlocks: dict[tuple[str, str], set[str]] = {}
        self._lock = threading.Lock()
        self.calls: list[dict] = []

    def rpc(self, name: str, params: dict):
        return _FakeRpcBuilder(self._call, name, params)

    def _call(self, name: str, params: dict):
        assert name == "radar_unlock_ticker"
        self.calls.append(dict(params))
        user_id, ticker, week_start = params["p_user_id"], params["p_ticker"], params["p_week_start"]
        limit = params.get("p_limit", self.limit)
        with self._lock:
            key = (user_id, week_start)
            unlocked = self._unlocks.setdefault(key, set())
            if ticker in unlocked:
                return [{"allowed": True, "unlocked_count": len(unlocked), "already_unlocked": True}]
            if len(unlocked) >= limit:
                return [{"allowed": False, "unlocked_count": len(unlocked), "already_unlocked": False}]
            unlocked.add(ticker)
            return [{"allowed": True, "unlocked_count": len(unlocked), "already_unlocked": False}]


class _FailingDB:
    def rpc(self, name, params):
        return _ExplodingRpcBuilder()


def _patch_db(monkeypatch, db):
    monkeypatch.setattr(ras, "get_supabase", lambda: db)


def _patch_profile(monkeypatch, *, tier=None, trial_started_at=None, streak_bonus_premium_until=None):
    async def _fake_fetch(user_id):
        return {
            "subscription_tier": tier,
            "trial_started_at": trial_started_at,
            "streak_bonus_premium_until": streak_bonus_premium_until,
        }
    monkeypatch.setattr(ras, "fetch_fresh_subscription_fields", _fake_fetch)


# ── 1. Exempt tickers never consume, for anyone (free, premium, guest) ──

def test_exempt_tickers_never_consume_for_free_user(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")
    for ticker in ["AAPL", "AMZN", "MSFT"]:
        access = _run(ras.check_radar_access(ticker, "user-1"))
        assert access.unlocked
        assert access.reason == "exempt_ticker"
    assert store.calls == [], "exempt tickers must never reach the RPC at all"


def test_guest_has_full_access_to_the_three_exempt_tickers():
    for ticker in ["AAPL", "AMZN", "MSFT"]:
        access = _run(ras.check_radar_access(ticker, None))
        assert access.unlocked
        assert access.reason == "exempt_ticker"


# ── 2-4. Free weekly allowance: 0, 2, and 3 slots already used ──

def test_free_user_with_zero_used_can_unlock_three_new_tickers(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")
    for ticker in ["NVDA", "TSLA", "JPM"]:
        access = _run(ras.check_radar_access(ticker, "user-1"))
        assert access.unlocked
        assert access.reason == "new_unlock"


def test_free_user_with_two_used_can_unlock_one_more(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")
    _run(ras.check_radar_access("NVDA", "user-1"))
    _run(ras.check_radar_access("TSLA", "user-1"))
    access = _run(ras.check_radar_access("JPM", "user-1"))
    assert access.unlocked
    assert access.remaining == 0


def test_free_user_with_three_used_is_locked_on_a_fourth_new_ticker(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")
    for ticker in ["NVDA", "TSLA", "JPM"]:
        assert _run(ras.check_radar_access(ticker, "user-1")).unlocked
    access = _run(ras.check_radar_access("KO", "user-1"))
    assert access.locked
    assert access.remaining == 0
    assert access.reason == "weekly_limit_reached"


# ── 5. Idempotent reopening ──

def test_reopening_an_unlocked_ticker_does_not_consume_a_second_slot(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")
    for ticker in ["NVDA", "TSLA", "JPM"]:
        assert _run(ras.check_radar_access(ticker, "user-1")).unlocked
    # limit already spent — but re-opening an already-unlocked ticker
    # must still succeed, not be treated as a 4th new unlock
    access = _run(ras.check_radar_access("NVDA", "user-1"))
    assert access.unlocked
    assert access.reason == "already_unlocked"
    assert access.remaining == 0


# ── 6. Concurrency ──

def test_concurrent_requests_for_four_distinct_tickers_only_unlock_three(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")

    async def _go():
        return await asyncio.gather(*[
            ras.check_radar_access(t, "user-1") for t in ["A1", "A2", "A3", "A4"]
        ])

    results = _run(_go())
    unlocked = [r for r in results if r.unlocked]
    locked = [r for r in results if r.locked]
    assert len(unlocked) == 3
    assert len(locked) == 1


def test_concurrent_requests_for_the_same_new_ticker_consume_only_one_slot(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")

    async def _go():
        return await asyncio.gather(*[ras.check_radar_access("NVDA", "user-1") for _ in range(5)])

    results = _run(_go())
    assert all(r.unlocked for r in results)
    # one real insert, four idempotent "already unlocked" reads
    assert sum(1 for r in results if r.reason == "new_unlock") == 1
    assert sum(1 for r in results if r.reason == "already_unlocked") == 4


# ── 7. Premium: unlimited, counter never touched ──

def test_premium_user_never_consults_the_counter(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="premium")
    for ticker in ["NVDA", "TSLA", "JPM", "KO", "XOM"]:
        access = _run(ras.check_radar_access(ticker, "user-1"))
        assert access.unlocked
        assert access.reason == "premium"
    assert store.calls == [], "a premium user must never call the RPC at all"


def test_trial_user_is_treated_as_premium(monkeypatch):
    from datetime import datetime, timezone
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free", trial_started_at=datetime.now(timezone.utc).isoformat())
    access = _run(ras.check_radar_access("NVDA", "user-1"))
    assert access.unlocked
    assert access.reason == "premium"


# ── 8-9. Guests ──

def test_guest_is_locked_on_any_non_exempt_ticker():
    access = _run(ras.check_radar_access("NVDA", None))
    assert access.locked
    assert access.remaining == 0
    assert access.reason == "guest_requires_account"


# ── 12. Locked teaser shape ──

def test_locked_teaser_carries_only_minimal_metadata(monkeypatch):
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)
    _patch_profile(monkeypatch, tier="free")
    for ticker in ["NVDA", "TSLA", "JPM"]:
        _run(ras.check_radar_access(ticker, "user-1"))
    access = _run(ras.check_radar_access("KO", "user-1"))
    teaser = ras.locked_teaser("KO", access)
    assert set(teaser.keys()) == {"ticker", "name", "sector", "locked", "remaining"}
    assert teaser["locked"] is True
    assert teaser["ticker"] == "KO"
    # no numeric/editorial field name ever appears in a locked teaser
    forbidden = {"score", "valuation", "price", "moat", "risks", "leadership",
                 "industry", "business_model_summary", "financialHealth"}
    assert forbidden.isdisjoint(teaser.keys())


# ── 13. RPC failure never grants access by default ──

def test_rpc_failure_locks_rather_than_granting_access(monkeypatch):
    _patch_db(monkeypatch, _FailingDB())
    _patch_profile(monkeypatch, tier="free")
    access = _run(ras.check_radar_access("NVDA", "user-1"))
    assert access.locked
    assert access.remaining == 0
    assert access.reason == "rpc_call_failed"


def test_rpc_empty_response_locks_rather_than_granting_access(monkeypatch):
    class _EmptyBuilder:
        def execute(self):
            return _FakeRpcResult([])

    class _EmptyDB:
        def rpc(self, name, params):
            return _EmptyBuilder()

    _patch_db(monkeypatch, _EmptyDB())
    _patch_profile(monkeypatch, tier="free")
    access = _run(ras.check_radar_access("NVDA", "user-1"))
    assert access.locked
    assert access.reason == "rpc_empty_response"


def test_profile_fetch_failure_is_treated_as_not_premium_never_as_locked_out_entirely(monkeypatch):
    """fetch_fresh_subscription_fields already swallows its own exceptions
    and returns {} (see app/core/subscription.py) rather than raising —
    confirm the gate still behaves correctly (fails toward the stricter
    free-tier counter path, never toward unconditional access) when it
    gets that empty dict back."""
    store = _FakeRadarUnlockStore()
    _patch_db(monkeypatch, store)

    async def _empty_fetch(user_id):
        return {}
    monkeypatch.setattr(ras, "fetch_fresh_subscription_fields", _empty_fetch)

    access = _run(ras.check_radar_access("NVDA", "user-1"))
    assert access.unlocked  # first of 3 free slots, not premium, not denied
    assert access.reason == "new_unlock"


# ── 11 (service-level half): user_id is never read from anywhere but the argument ──

def test_check_radar_access_has_no_way_to_receive_an_identity_override():
    import inspect
    sig = inspect.signature(ras.check_radar_access)
    assert list(sig.parameters) == ["ticker", "user_id"], (
        "check_radar_access must only ever accept the caller-resolved ticker and "
        "user_id — any extra parameter would be a potential channel for a "
        "client-supplied identity override"
    )


# ── week boundary ──

def test_current_radar_week_start_is_the_monday_of_the_et_week():
    from datetime import datetime
    from zoneinfo import ZoneInfo
    # Saturday 2026-12-26 ET -> Monday 2026-12-21
    saturday = datetime(2026, 12, 26, 10, 0, tzinfo=ZoneInfo("America/New_York"))
    assert ras.current_radar_week_start(saturday).isoformat() == "2026-12-21"
    # Monday itself -> same day
    monday = datetime(2026, 12, 21, 0, 1, tzinfo=ZoneInfo("America/New_York"))
    assert ras.current_radar_week_start(monday).isoformat() == "2026-12-21"
    # Sunday -> the PRECEDING Monday, not the upcoming one
    sunday = datetime(2026, 12, 27, 23, 0, tzinfo=ZoneInfo("America/New_York"))
    assert ras.current_radar_week_start(sunday).isoformat() == "2026-12-21"
