"""
Shared cache layer — uses Redis when REDIS_URL is set, falls back to
process-local dicts otherwise. The API is identical either way, so
callers don't need to know which backend is active.

Usage:
    from app.core.cache import cache_get, cache_set, cache_delete

    data = cache_get("my_key")
    if data is None:
        data = expensive_call()
        cache_set("my_key", data, ttl=300)
"""

import json
import time
import logging
from typing import Any

logger = logging.getLogger(__name__)

# ── In-memory fallback ─────────────────────────────────────────────────────
_mem: dict[str, tuple[Any, float]] = {}  # key → (value, expires_at)


# ── Redis client (lazy init) ───────────────────────────────────────────────
_redis = None

# When Redis is unreachable (e.g. the private hostname doesn't resolve), every
# cache call used to re-attempt the connection and log a warning — hundreds of
# lines a second and a wasted DNS lookup per call. Retry at most once a minute;
# in between, behave exactly as "Redis not configured" (in-memory fallback).
_REDIS_RETRY_SECONDS = 60
_redis_retry_at = 0.0


def _get_redis():
    global _redis, _redis_retry_at
    if _redis is not None:
        return _redis
    if time.time() < _redis_retry_at:
        return None
    try:
        from app.core.config import settings
        if not settings.redis_url:
            return None
        import redis as redis_lib
        # 2026-12-17: a fresh process's very first connection attempt can
        # land in the brief window right after container start where the
        # private DNS name (redis.railway.internal) isn't resolvable yet —
        # confirmed live, repeatedly, right after a worker restart. That
        # one-off miss used to immediately set the 60s lockout below, which
        # then made every cache read for the next minute look like a cold
        # cache even though Redis itself was about to be perfectly fine —
        # see undervalued_screener_service.refresh_if_empty_on_startup's
        # 2026-12-17 comment for the expensive full-universe-refresh this
        # caused. 2026-12-17, confirmed live AGAIN: 3 attempts 0.4s apart
        # (under 2s total) still wasn't enough — the DNS name was still
        # "not known" 3.4s after boot. 8 attempts 1s apart (up to ~8s
        # total, only on this very first call, only while genuinely
        # unresolvable) survives a slower cold-start DNS propagation
        # without weakening the 60s breaker for a real sustained outage
        # (still only one attempt once the lockout is set).
        last_exc: Exception | None = None
        for attempt in range(8):
            try:
                pool = redis_lib.BlockingConnectionPool.from_url(
                    settings.redis_url,
                    max_connections=100,
                    timeout=5,
                    decode_responses=True,
                    socket_timeout=2,
                )
                _redis = redis_lib.Redis(connection_pool=pool)
                _redis.ping()
                logger.info("Redis cache connected: %s", settings.redis_url)
                return _redis
            except Exception as e:
                last_exc = e
                _redis = None
                if attempt < 7:
                    time.sleep(1.0)
        raise last_exc
    except Exception as e:
        logger.warning("Redis unavailable (%s), using in-memory cache (retrying in %ds)", e, _REDIS_RETRY_SECONDS)
        _redis = None
        _redis_retry_at = time.time() + _REDIS_RETRY_SECONDS
        return None


# ── Public API ─────────────────────────────────────────────────────────────

def cache_get(key: str) -> Any | None:
    r = _get_redis()
    if r:
        try:
            raw = r.get(key)
            return json.loads(raw) if raw is not None else None
        except Exception:
            pass
    # In-memory fallback
    entry = _mem.get(key)
    if entry is None:
        return None
    value, expires_at = entry
    if time.time() > expires_at:
        _mem.pop(key, None)
        return None
    return value


def cache_set(key: str, value: Any, ttl: int) -> None:
    r = _get_redis()
    if r:
        try:
            r.setex(key, ttl, json.dumps(value, default=str))
            return
        except Exception:
            pass
    # In-memory fallback
    _mem[key] = (value, time.time() + ttl)
    # Simple eviction — remove expired entries when dict grows large
    if len(_mem) > 2000:
        now = time.time()
        expired = [k for k, (_, exp) in _mem.items() if now > exp]
        for k in expired:
            _mem.pop(k, None)


_SET_IF_NEWER_LUA = """
local current_version = redis.call("get", KEYS[2])
if current_version and current_version > ARGV[2] then
  return 0
end
redis.call("setex", KEYS[1], ARGV[3], ARGV[1])
redis.call("setex", KEYS[2], ARGV[3], ARGV[2])
return 1
"""

_mem_versions: dict[str, str] = {}  # key -> version string — in-memory fallback for cache_set_if_newer


def cache_set_if_newer(key: str, value: Any, ttl: int, version: str) -> bool:
    """Atomic compare-and-swap write (2026-11-24, Nuvos Radar Redis/Supabase
    divergence hardening): writes `key` ONLY if `version` is not older than
    whatever version is already stored for it — a plain lexicographic
    string comparison, so an ISO-8601 `computed_at` timestamp works
    directly (sorts chronologically as a string). Returns True if the
    write happened, False if a newer version already won — the caller's
    own value is safe to discard in that case, someone else's publish for
    the same key already took precedence.

    Purpose: `release_lock`'s own GET-then-DEL above is single-key
    compare-and-delete; this is the equivalent compare-and-SET for two
    independent worker processes racing to publish the same cache key —
    whichever call reaches Redis LAST with the OLDER version loses, never
    the other way around, regardless of which process's own code happened
    to resume first/last on its side. Version is stored in a companion key
    (`key + ":__version__"`), not parsed out of `value`'s own JSON, so this
    never needs to know or assume anything about `value`'s shape.

    The in-memory fallback only dedupes within a single process (same
    caveat as `acquire_lock`'s own docstring) — not a real guarantee across
    multiple workers without Redis, but strictly better than the plain
    last-write-wins `cache_set` it replaces for this exact race."""
    r = _get_redis()
    version_key = key + ":__version__"
    if r:
        try:
            result = r.eval(_SET_IF_NEWER_LUA, 2, key, version_key, json.dumps(value, default=str), version, ttl)
            return bool(result)
        except Exception as exc:
            logger.warning("cache_set_if_newer(%s): Redis error, falling back to in-memory (weaker guarantee): %s", key, exc)
    existing_version = _mem_versions.get(key)
    if existing_version and existing_version > version:
        return False
    _mem[key] = (value, time.time() + ttl)
    _mem_versions[key] = version
    return True


def cache_delete(key: str) -> None:
    r = _get_redis()
    if r:
        try:
            r.delete(key)
        except Exception:
            pass
    _mem.pop(key, None)


def cache_incr(key: str, ttl: int) -> int:
    """Atomically increment a counter, setting its expiry only on first creation.

    Used for rate limiting, brute-force attempt counting, and any other
    "how many times has X happened in this window" check. Truly atomic (and
    therefore safe across multiple backend processes/replicas) only when
    Redis is configured — the in-memory fallback is a best-effort
    single-process approximation, correct enough for local dev but not a
    substitute for Redis in a horizontally-scaled deployment.
    """
    r = _get_redis()
    if r:
        try:
            pipe = r.pipeline()
            pipe.incr(key, 1)
            pipe.expire(key, ttl, nx=True)  # only set TTL if key has none yet
            count, _ = pipe.execute()
            return int(count)
        except Exception:
            pass
    # In-memory fallback — good enough for single-process local dev.
    entry = _mem.get(key)
    now = time.time()
    if entry is None or now > entry[1]:
        _mem[key] = (1, now + ttl)
        return 1
    count = int(entry[0]) + 1
    _mem[key] = (count, entry[1])
    return count


def cache_incr_float(key: str, amount: float, ttl: int) -> float:
    """Same contract as `cache_incr`, but for a dollar-amount running total
    (Aug 15 real-money incident — the daily LLM spend circuit breaker in
    `ai_service._claude()` needs to accumulate fractional-cent real costs,
    not just count events)."""
    r = _get_redis()
    if r:
        try:
            pipe = r.pipeline()
            pipe.incrbyfloat(key, amount)
            pipe.expire(key, ttl, nx=True)
            total, _ = pipe.execute()
            return float(total)
        except Exception:
            pass
    entry = _mem.get(key)
    now = time.time()
    if entry is None or now > entry[1]:
        _mem[key] = (amount, now + ttl)
        return amount
    total = float(entry[0]) + amount
    _mem[key] = (total, entry[1])
    return total


_RELEASE_LUA = """
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
"""

_locks_mem: dict[str, tuple[str, float]] = {}  # key -> (token, expires_at) — in-memory fallback


def acquire_lock(key: str, ttl: int = 30, fail_closed_on_redis_error: bool = False) -> str | None:
    """Distributed single-flight lock. Returns a token to pass to release_lock()
    if acquired, or None if someone else already holds it.

    Purpose: when N concurrent requests all want the same expensive resource
    (e.g. "fetch AAPL's 5y history"), only the request that wins the lock
    does the real work; everyone else should back off and read the cache
    that the winner is about to populate. Only truly cross-process safe when
    Redis is configured — the in-memory fallback only dedupes within a
    single worker process, which is still a meaningful reduction (most
    request storms hit whichever process/thread pool is under load) but not
    a full guarantee under multiple gunicorn workers without Redis.

    2026-09-24, Diego: AutoZone's earnings push went out 4 times in one day
    (notification_log showed long correct "dedup_lock" streaks, then a
    "sent" slipping through — confirmed live). Root cause: a lone, transient
    Redis error on ONE acquire_lock() call used to fall straight through to
    the in-memory dict with zero retry — and that dict is per-process and
    had never seen this key before (every prior successful acquire that day
    went through Redis, not here), so it always looked "free" during a
    hiccup and silently granted a second, duplicate lock. One retry with a
    short pause absorbs the vast majority of transient blips before ever
    touching the fallback; the exception itself is now logged instead of
    silently swallowed, so a real outage is visible in Railway logs instead
    of only showing up as a user-facing duplicate. `fail_closed_on_redis_
    error=True` additionally makes a genuine (non-transient, post-retry)
    Redis failure return None instead of falling back at all — for a caller
    like push-notification dedup, a missed send is far less harmful than a
    duplicate one, so "unsure" should mean "don't grant," not "grant
    locally and hope." Left False (the original behavior) for other
    call sites where the in-memory fallback's weaker guarantee is an
    acceptable, deliberate tradeoff (e.g. best-effort fetch deduplication).
    """
    import uuid
    token = uuid.uuid4().hex
    r = _get_redis()
    if r:
        for attempt in range(2):
            try:
                if r.set(key, token, nx=True, ex=ttl):
                    return token
                return None
            except Exception as exc:
                if attempt == 0:
                    time.sleep(0.15)
                    continue
                logger.warning("acquire_lock(%s): Redis error after retry, %s: %s",
                                key, "failing closed" if fail_closed_on_redis_error else "falling back to in-memory", exc)
        if fail_closed_on_redis_error:
            return None
    now = time.time()
    held = _locks_mem.get(key)
    if held is None or now > held[1]:
        _locks_mem[key] = (token, now + ttl)
        return token
    return None


def release_lock(key: str, token: str) -> None:
    """Release a lock acquired via acquire_lock(), only if we still hold it
    (compare-and-delete — never release a lock some other holder acquired
    after ours expired)."""
    r = _get_redis()
    if r:
        try:
            r.eval(_RELEASE_LUA, 1, key, token)
            return
        except Exception:
            pass
    held = _locks_mem.get(key)
    if held and held[0] == token:
        _locks_mem.pop(key, None)


def cache_get_with_ts(key: str) -> tuple[Any | None, float]:
    """Returns (value, timestamp) where timestamp is when it was cached (0 if miss)."""
    r = _get_redis()
    if r:
        try:
            raw = r.get(key)
            if raw is not None:
                data = json.loads(raw)
                ttl = r.ttl(key)
                return data, time.time() - ttl  # approximate cached_at
        except Exception:
            pass
    entry = _mem.get(key)
    if entry and time.time() <= entry[1]:
        return entry[0], entry[1]
    return None, 0
