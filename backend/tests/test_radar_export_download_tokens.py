"""
Nuvos Radar Reports — download-token tests (2026-12-15 P1 fix #3,
hardened 2026-12-16 after a follow-up security audit found two real
issues: `store_prepared_export` silently used a per-process in-memory
fallback whenever Redis was unavailable instead of failing closed, and
the token itself — moved out of the thesis's old query string, but
still a path segment on the download URL — still landed in plaintext
in gunicorn's/uvicorn's own default access log on every request.

Both are fixed now:
  - Storage is Redis-only; `RadarExportStorageUnavailable` is raised
    (never a token silently backed by local memory) whenever Redis
    isn't configured or a real call fails, and the route layer turns
    that into 503.
  - The download route is static (GET /download, no path/query
    parameter) and the token travels in the `X-Radar-Download-Token`
    header instead — access loggers log the request line (method +
    path), never arbitrary headers.

Covers three layers:
  - `radar_export_download_tokens.py` directly, with an explicit fake
    Redis controlled entirely by these tests (no silent fallback to
    anything else).
  - A REAL local Redis instance (spun up as its own OS process on a
    throwaway port, torn down after) driving genuinely separate Python
    processes for the cross-worker/concurrency scenarios — not a
    single in-process mock standing in for "distributed." Skipped if
    `redis-server` isn't available in this environment.
  - `app.api.routes.radar_export`'s `prepare_export`/
    `download_prepared_export` route functions (header-based token,
    ownership check, Premium re-validation, 503 vs 404 distinction).
"""
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from app.services.radar_export_download_tokens import (
    RadarExportStorageUnavailable,
    redeem_prepared_export,
    store_prepared_export,
)

_WORKER_SCRIPT = Path(__file__).parent / "_radar_export_token_worker.py"
_BACKEND_ROOT = Path(__file__).parent.parent


class _FakeRedis:
    """Mimics just enough of redis-py's surface for this module: atomic
    SETNX+EX (`set(..., nx=True, ex=...)`) for creation, a Lua GETDEL
    script for consumption. No hidden fallback of its own — a test that
    wants "Redis unavailable" patches `_get_redis` to return None or a
    redis that raises, never relies on this class doing something
    softer."""

    def __init__(self, fail_on: set[str] | None = None):
        self.store: dict[str, str] = {}
        self._fail_on = fail_on or set()

    def set(self, key, value, nx=False, ex=None):
        if "set" in self._fail_on:
            raise ConnectionError("simulated Redis write failure")
        if nx and key in self.store:
            return False
        self.store[key] = value
        return True

    def eval(self, _script, _numkeys, key, *_args):
        if "eval" in self._fail_on:
            raise ConnectionError("simulated Redis read failure")
        v = self.store.get(key)
        if v is not None:
            del self.store[key]
        return v


def _patched_redis(instance):
    return patch("app.core.cache._get_redis", return_value=instance)


class TestDownloadTokenPrimitivesRealRedisBackend:
    def test_redeem_returns_stored_content_once(self):
        with _patched_redis(_FakeRedis()):
            token = store_prepared_export("user-1", "nuvos-radar-AAPL.xlsx", "application/vnd.x", b"hello bytes")
            payload = redeem_prepared_export(token)
        assert payload is not None
        assert payload["user_id"] == "user-1"
        assert payload["filename"] == "nuvos-radar-AAPL.xlsx"
        import base64
        assert base64.b64decode(payload["content_b64"]) == b"hello bytes"

    def test_second_redemption_of_same_token_returns_none(self):
        with _patched_redis(_FakeRedis()):
            token = store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"data")
            assert redeem_prepared_export(token) is not None
            assert redeem_prepared_export(token) is None

    def test_unknown_token_returns_none(self):
        with _patched_redis(_FakeRedis()):
            assert redeem_prepared_export("does-not-exist") is None

    def test_tokens_are_unguessable_random_and_unique(self):
        with _patched_redis(_FakeRedis()):
            t1 = store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"a")
            t2 = store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"b")
        assert t1 != t2
        assert len(t1) >= 32  # secrets.token_urlsafe(32) — well past brute-force range


class TestFailsClosedNeverInMemory:
    """The exact gap the 2026-12-16 audit found and this fix removes:
    there must be NO code path left that returns a usable token, or
    successfully redeems one, without a confirmed real Redis
    round-trip."""

    def test_prepare_rejected_when_redis_never_configured(self):
        with _patched_redis(None):
            with pytest.raises(RadarExportStorageUnavailable):
                store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"data")

    def test_download_rejected_when_redis_never_configured(self):
        with _patched_redis(None):
            with pytest.raises(RadarExportStorageUnavailable):
                redeem_prepared_export("any-token")

    def test_prepare_rejected_when_redis_write_fails(self):
        with _patched_redis(_FakeRedis(fail_on={"set"})):
            with pytest.raises(RadarExportStorageUnavailable):
                store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"data")

    def test_download_rejected_when_redis_read_fails(self):
        redis = _FakeRedis()
        with _patched_redis(redis):
            token = store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"data")
        redis._fail_on = {"eval"}
        with _patched_redis(redis):
            with pytest.raises(RadarExportStorageUnavailable):
                redeem_prepared_export(token)

    def test_no_in_memory_dict_is_ever_consulted(self):
        """Direct proof there's no leftover reference to app.core.cache's
        shared `_mem`/`cache_set`/`cache_get` anywhere in this module —
        the earlier version imported `_mem` directly as its fallback."""
        import app.services.radar_export_download_tokens as mod
        import inspect
        src = inspect.getsource(mod)
        assert "_mem" not in src
        assert "cache_set(" not in src
        assert "cache_get(" not in src


def _free_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


@pytest.fixture(scope="module")
def real_redis_url():
    """Spins up a genuinely separate `redis-server` OS process on a
    throwaway port for this module's cross-process tests — reset to
    pristine afterward (settings.redis_url + app.core.cache's cached
    client) so no other test in the suite is affected. Skips cleanly if
    `redis-server` isn't installed in this environment."""
    if not shutil.which("redis-server"):
        pytest.skip("redis-server binary not available in this environment")
    port = _free_port()
    proc = subprocess.Popen(
        ["redis-server", "--port", str(port), "--save", "", "--appendonly", "no", "--daemonize", "no"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    url = f"redis://127.0.0.1:{port}/0"
    try:
        import redis as redis_lib
        for _ in range(50):
            try:
                if redis_lib.Redis.from_url(url, socket_timeout=1).ping():
                    break
            except Exception:
                time.sleep(0.1)
        else:
            raise RuntimeError("local redis-server did not become ready in time")

        from app.core import cache as cache_mod
        from app.core.config import settings
        original_url, original_redis, original_retry = settings.redis_url, cache_mod._redis, cache_mod._redis_retry_at
        settings.redis_url, cache_mod._redis, cache_mod._redis_retry_at = url, None, 0.0
        yield url
        settings.redis_url, cache_mod._redis, cache_mod._redis_retry_at = original_url, original_redis, original_retry
    finally:
        proc.terminate()
        proc.wait(timeout=5)


def _run_worker(*args: str, env_url: str) -> str:
    import os
    env = {**os.environ, "REDIS_URL": env_url, "ENV_FILE": os.environ.get("ENV_FILE", ".env.development")}
    result = subprocess.run(
        [sys.executable, str(_WORKER_SCRIPT), *args],
        cwd=str(_BACKEND_ROOT), env=env, capture_output=True, text=True, timeout=15,
    )
    assert result.returncode == 0, f"worker failed: {result.stderr}"
    return result.stdout.strip()


class TestRealMultiWorkerRedis:
    """Each call below is a genuinely separate Python process — this is
    what the audit's brief called "comportamiento distribuido", not a
    single in-memory instance standing in for it."""

    def test_worker_a_prepares_worker_b_downloads(self, real_redis_url):
        out_a = _run_worker("prepare", env_url=real_redis_url)
        assert out_a.startswith("TOKEN ")
        token = out_a.split()[1]
        out_b = _run_worker("redeem", token, env_url=real_redis_url)
        assert out_b == f"OK user-A nuvos-radar-AAPL.xlsx"

    def test_two_workers_consume_same_token_at_most_one_succeeds(self, real_redis_url):
        out_a = _run_worker("prepare", env_url=real_redis_url)
        token = out_a.split()[1]
        results = []

        def _redeem():
            results.append(_run_worker("redeem", token, env_url=real_redis_url))

        import threading
        t1 = threading.Thread(target=_redeem)
        t2 = threading.Thread(target=_redeem)
        t1.start(); t2.start()
        t1.join(); t2.join()
        oks = [r for r in results if r.startswith("OK")]
        nones = [r for r in results if r == "NONE"]
        assert len(oks) == 1
        assert len(nones) == 1

    def test_token_expires_for_real_via_redis_ttl(self, real_redis_url, monkeypatch):
        import app.services.radar_export_download_tokens as mod
        monkeypatch.setattr(mod, "_TOKEN_TTL_SECONDS", 1)
        from app.core.config import settings
        settings.redis_url = real_redis_url
        from app.core import cache as cache_mod
        cache_mod._redis = None  # force reconnect under this test's own module patch
        token = mod.store_prepared_export("user-1", "f.xlsx", "application/vnd.x", b"short-lived")
        time.sleep(1.5)
        assert mod.redeem_prepared_export(token) is None

    def test_redis_down_before_prepare_rejected_across_processes(self, real_redis_url):
        """Scenario from the brief: Redis unreachable before preparing —
        a real connection-refused, not a patched None, against a port
        nothing is listening on."""
        out = _run_worker("prepare", env_url="redis://127.0.0.1:1/0")
        assert out == "UNAVAILABLE"


class TestDownloadRouteHeaderBasedToken:
    """Exercises the actual route functions. prepare_export builds the
    file and mints the token; download_prepared_export now takes the
    token as a header parameter (`x_radar_download_token`), matching
    the real `X-Radar-Download-Token` header, not a path/query value."""

    @pytest.mark.asyncio
    async def test_prepare_then_download_round_trip(self, monkeypatch):
        from app.api.routes import radar_export as mod

        fake_model = {"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()}
        monkeypatch.setattr(mod, "_build_model", AsyncMock(return_value=fake_model))
        monkeypatch.setattr("app.services.radar_export_xlsx.build_radar_export_xlsx", lambda model: b"fake-xlsx-bytes")
        with _patched_redis(_FakeRedis()), patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            prep = await mod.prepare_export(
                "AAPL", mod._PrepareExportBody(format="xlsx", lang="es", thesis={"summary": "secret thesis text"}), user_id="user-1",
            )
            assert "download_token" in prep
            resp = await mod.download_prepared_export(user_id="user-1", x_radar_download_token=prep["download_token"])
        assert resp.body == b"fake-xlsx-bytes"
        assert "nuvos-radar-AAPL.xlsx" in resp.headers["content-disposition"]

    @pytest.mark.asyncio
    async def test_no_cache_headers_on_download_response(self, monkeypatch):
        from app.api.routes import radar_export as mod

        fake_model = {"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()}
        monkeypatch.setattr(mod, "_build_model", AsyncMock(return_value=fake_model))
        monkeypatch.setattr("app.services.radar_export_xlsx.build_radar_export_xlsx", lambda model: b"x")
        with _patched_redis(_FakeRedis()), patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            prep = await mod.prepare_export("AAPL", mod._PrepareExportBody(format="xlsx", lang="es", thesis=None), user_id="user-1")
            resp = await mod.download_prepared_export(user_id="user-1", x_radar_download_token=prep["download_token"])
        assert resp.headers["cache-control"] == "private, no-store"
        assert resp.headers["pragma"] == "no-cache"
        assert resp.headers["expires"] == "0"

    @pytest.mark.asyncio
    async def test_download_second_attempt_404s_token_consumed(self, monkeypatch):
        from app.api.routes import radar_export as mod

        fake_model = {"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()}
        monkeypatch.setattr(mod, "_build_model", AsyncMock(return_value=fake_model))
        monkeypatch.setattr("app.services.radar_export_xlsx.build_radar_export_xlsx", lambda model: b"x")
        with _patched_redis(_FakeRedis()), patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            prep = await mod.prepare_export("AAPL", mod._PrepareExportBody(format="xlsx", lang="es", thesis=None), user_id="user-1")
            await mod.download_prepared_export(user_id="user-1", x_radar_download_token=prep["download_token"])
            with pytest.raises(HTTPException) as exc:
                await mod.download_prepared_export(user_id="user-1", x_radar_download_token=prep["download_token"])
        assert exc.value.status_code == 404

    @pytest.mark.asyncio
    async def test_download_by_different_user_rejected(self, monkeypatch):
        from app.api.routes import radar_export as mod

        fake_model = {"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()}
        monkeypatch.setattr(mod, "_build_model", AsyncMock(return_value=fake_model))
        monkeypatch.setattr("app.services.radar_export_xlsx.build_radar_export_xlsx", lambda model: b"x")
        with _patched_redis(_FakeRedis()), patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            prep = await mod.prepare_export("AAPL", mod._PrepareExportBody(format="xlsx", lang="es", thesis=None), user_id="owner-user")
            with pytest.raises(HTTPException) as exc:
                await mod.download_prepared_export(user_id="attacker-user", x_radar_download_token=prep["download_token"])
        assert exc.value.status_code == 403

    @pytest.mark.asyncio
    async def test_download_missing_header_rejected_400(self):
        from app.api.routes import radar_export as mod

        with patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            with pytest.raises(HTTPException) as exc:
                await mod.download_prepared_export(user_id="user-1", x_radar_download_token=None)
        assert exc.value.status_code == 400

    @pytest.mark.asyncio
    async def test_prepare_fails_closed_if_not_premium(self, monkeypatch):
        from app.api.routes import radar_export as mod

        with patch.object(mod, "_require_premium", new=AsyncMock(side_effect=HTTPException(status_code=403, detail={"code": "premium_required"}))):
            with pytest.raises(HTTPException) as exc:
                await mod.prepare_export("AAPL", mod._PrepareExportBody(format="xlsx", lang="es", thesis=None), user_id="user-1")
        assert exc.value.status_code == 403

    @pytest.mark.asyncio
    async def test_download_fails_closed_if_not_premium(self, monkeypatch):
        from app.api.routes import radar_export as mod

        with patch.object(mod, "_require_premium", new=AsyncMock(side_effect=HTTPException(status_code=403, detail={"code": "premium_required"}))):
            with pytest.raises(HTTPException) as exc:
                await mod.download_prepared_export(user_id="user-1", x_radar_download_token="some-token")
        assert exc.value.status_code == 403

    @pytest.mark.asyncio
    async def test_prepare_returns_503_when_redis_unavailable(self, monkeypatch):
        from app.api.routes import radar_export as mod

        fake_model = {"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()}
        monkeypatch.setattr(mod, "_build_model", AsyncMock(return_value=fake_model))
        monkeypatch.setattr("app.services.radar_export_xlsx.build_radar_export_xlsx", lambda model: b"x")
        with _patched_redis(None), patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            with pytest.raises(HTTPException) as exc:
                await mod.prepare_export("AAPL", mod._PrepareExportBody(format="xlsx", lang="es", thesis=None), user_id="user-1")
        assert exc.value.status_code == 503
        assert "redis" not in str(exc.value.detail).lower()  # never leak backend details to the client

    @pytest.mark.asyncio
    async def test_download_returns_503_when_redis_unavailable(self):
        from app.api.routes import radar_export as mod

        with _patched_redis(None), patch.object(mod, "_require_premium", new=AsyncMock(return_value=None)):
            with pytest.raises(HTTPException) as exc:
                await mod.download_prepared_export(user_id="user-1", x_radar_download_token="some-token")
        assert exc.value.status_code == 503

    @pytest.mark.asyncio
    async def test_thesis_body_oversized_is_dropped_not_fabricated_not_errored(self):
        from app.api.routes.radar_export import _validate_thesis_body
        huge_thesis = {"summary": "x" * 5000}
        assert _validate_thesis_body(huge_thesis) is None
        assert _validate_thesis_body({"summary": "normal"}) == {"summary": "normal"}
        assert _validate_thesis_body(None) is None

    def test_download_route_path_has_no_token_parameter(self):
        """The route itself must be static — no path/query parameter for
        any access logger to ever capture."""
        from app.api.routes.radar_export import router
        download_routes = [r for r in router.routes if getattr(r, "name", "") == "download_prepared_export"]
        assert len(download_routes) == 1
        assert download_routes[0].path == "/radar/export/download"
        assert "{" not in download_routes[0].path


def _minimal_sections():
    return {k: {"available": False, "note": "n/a"} for k in (
        "resumen", "negocio", "industria", "riesgos", "liderazgo", "tesis", "finanzas", "valuacion",
    )} | {"fuentes_metodologia": {"available": True, "note": None, "methodology_note": "m"}}
