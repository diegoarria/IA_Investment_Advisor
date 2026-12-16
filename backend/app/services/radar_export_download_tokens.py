"""Nuvos Radar Reports — one-shot export download tokens (2026-12-15,
P1 remediation; hardened 2026-12-16 after the follow-up security audit).

Replaces the old design where a GET request carried the user's
investment thesis as a JSON query parameter (query params end up in
access logs, proxy logs, and browser history). The flow is:

  1. POST /api/radar/export/{ticker}/prepare — thesis travels in the
     body only. The file is generated immediately and its bytes are
     stored here under a random, opaque, single-use token.
  2. GET /api/radar/export/download, with the token in the
     `X-Radar-Download-Token` header — no sensitive data in the URL at
     all, not even the token itself (see radar_export.py's own
     docstring for why a header beats a path/query segment here).

Storage is Redis-backed via `app.core.cache`'s private `_get_redis()`
(already a dependency, already shared across all backend workers), and
— as of 2026-12-16 — ONLY Redis-backed. The earlier version of this
module fell back to a per-process in-memory dict whenever Redis was
unavailable for any reason; a follow-up audit proved (with a real,
separate local Redis instance and real OS subprocesses, not just a
mocked single instance) that this let `store_prepared_export` silently
"succeed" during a genuine Redis outage, returning a token the issuing
worker could serve from its own memory but every other worker could
never see — exactly the silent, worker-local degradation this feature
must never produce. There is no in-memory fallback left: both
`store_prepared_export` and `redeem_prepared_export` raise
`RadarExportStorageUnavailable` the instant Redis isn't configured or
a real Redis call fails, and the caller (radar_export.py) turns that
into a 503 — never a token, never a silently-served file, backed by
anything other than the real shared store every worker can reach.

Tests that need a Redis-like backend inject an explicit fake via
`unittest.mock.patch("app.core.cache._get_redis", ...)` (see
tests/test_radar_export_download_tokens.py) — there is no code path
here that activates a weaker store on its own, in tests or otherwise.

Single-use is enforced with a real atomic Redis primitive end to end:
creation via `SET key value NX EX ttl` (single round trip, fails only
on the astronomically unlikely case of a 256-bit token collision, in
which case a fresh token is minted and retried once), consumption via
a `GET`+`DEL` Lua script (atomic compare-and-pop) — the same pattern
`app.core.cache`'s own `acquire_lock`/`release_lock` already use for a
different kind of single-flight guarantee."""
from __future__ import annotations

import base64
import json
import logging
import secrets
from typing import Any

logger = logging.getLogger("uvicorn.error")

_TOKEN_TTL_SECONDS = 120  # generous for an immediate follow-up download, short enough to limit exposure
_KEY_PREFIX = "radar_export_dl:"

_GETDEL_LUA = """
local v = redis.call("get", KEYS[1])
if v then
  redis.call("del", KEYS[1])
end
return v
"""


class RadarExportStorageUnavailable(Exception):
    """Raised instead of ever returning a token/file backed by anything
    weaker than the real shared Redis store. Callers (radar_export.py)
    turn this into an honest 503 — never a silent success, never a
    fallback to per-process memory."""


def _require_redis():
    from app.core.cache import _get_redis
    r = _get_redis()
    if r is None:
        logger.error("radar_export: rejected — Redis is not configured/reachable, refusing to use a weaker fallback")
        raise RadarExportStorageUnavailable("redis_unavailable")
    return r


def store_prepared_export(user_id: str, filename: str, media_type: str, content: bytes) -> str:
    """Generates a fresh opaque token and stores this one export's bytes
    under it for `_TOKEN_TTL_SECONDS`, in Redis only. Raises
    `RadarExportStorageUnavailable` — never returns a token that isn't
    backed by a confirmed Redis write — if Redis isn't configured or the
    write itself fails for any reason."""
    r = _require_redis()
    payload = {
        "user_id": user_id,
        "filename": filename,
        "media_type": media_type,
        "content_b64": base64.b64encode(content).decode("ascii"),
    }
    body = json.dumps(payload)
    for _attempt in range(2):  # second attempt only ever runs on a (vanishingly unlikely) token collision
        token = secrets.token_urlsafe(32)
        try:
            created = r.set(_KEY_PREFIX + token, body, nx=True, ex=_TOKEN_TTL_SECONDS)
        except Exception as exc:
            logger.error("radar_export: rejected — Redis error while storing a prepared export: %s", exc)
            raise RadarExportStorageUnavailable("redis_error") from exc
        if created:
            return token
    logger.error("radar_export: rejected — two consecutive 256-bit token collisions, treating as storage failure")
    raise RadarExportStorageUnavailable("token_collision")


def redeem_prepared_export(token: str) -> dict[str, Any] | None:
    """Atomically retrieves-and-deletes the export stored under `token`,
    in Redis only. Returns None if the token never existed, already
    expired, or was already redeemed once before — in every one of those
    cases there is nothing left to return, by design. Raises
    `RadarExportStorageUnavailable` if Redis isn't configured or the read
    itself fails — this is a different outcome from "token not found" on
    purpose, so the caller can return 503 (infra problem) instead of 404
    (bad/expired token) for the two different situations."""
    r = _require_redis()
    key = _KEY_PREFIX + token
    try:
        raw = r.eval(_GETDEL_LUA, 1, key)
    except Exception as exc:
        logger.error("radar_export: rejected — Redis error while redeeming a prepared export: %s", exc)
        raise RadarExportStorageUnavailable("redis_error") from exc
    if not raw:
        return None
    return json.loads(raw)
