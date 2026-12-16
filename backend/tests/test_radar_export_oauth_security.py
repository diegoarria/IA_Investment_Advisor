"""
Nuvos Radar Reports — Google OAuth security remediation tests
(2026-12-15, P1 fixes #1 "state de un solo uso", #2 "revalidación
Premium en el callback", #4 "scopes mínimos").

Uses a tiny in-process fake Redis client (real SETNX/GETDEL semantics,
no network) patched in at `app.core.cache._get_redis` — the same seam
`radar_export_google._consume_state_nonce_once` reads from on every
call, so this exercises the real atomic logic, not a mock of the
decision itself.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from app.services.radar_export_google import (
    _SCOPES,
    _consume_state_nonce_once,
    _sign_state,
    build_oauth_authorization_url,
    handle_oauth_callback,
)


class _FakeRedis:
    """Mimics just enough of redis-py's surface for this module: atomic
    SETNX+EX (`set(..., nx=True, ex=...)`) and a Lua GETDEL script."""

    def __init__(self):
        self.store: dict[str, str] = {}

    def set(self, key, value, nx=False, ex=None):
        if nx and key in self.store:
            return False
        self.store[key] = value
        return True

    def setex(self, key, ttl, value):
        self.store[key] = value

    def get(self, key):
        return self.store.get(key)

    def eval(self, _script, _numkeys, key, *_args):
        v = self.store.get(key)
        if v is not None:
            del self.store[key]
        return v


def _patched_redis(instance):
    return patch("app.core.cache._get_redis", return_value=instance)


class TestStateNonceSingleUse:
    def test_first_use_succeeds(self):
        with _patched_redis(_FakeRedis()):
            assert _consume_state_nonce_once("nonce-1") is True

    def test_second_use_of_same_nonce_rejected(self):
        with _patched_redis(_FakeRedis()):
            assert _consume_state_nonce_once("nonce-2") is True
            assert _consume_state_nonce_once("nonce-2") is False

    def test_different_nonces_each_succeed_once(self):
        with _patched_redis(_FakeRedis()):
            assert _consume_state_nonce_once("nonce-a") is True
            assert _consume_state_nonce_once("nonce-b") is True
            assert _consume_state_nonce_once("nonce-a") is False

    def test_redis_unavailable_fails_closed_never_falls_back(self):
        """No in-memory fallback for this check — if Redis isn't
        configured/reachable, the callback must be rejected outright,
        never silently "protected" by a per-process dict."""
        with _patched_redis(None):
            assert _consume_state_nonce_once("nonce-c") is False

    @pytest.mark.asyncio
    async def test_concurrent_callbacks_same_nonce_at_most_one_succeeds(self):
        import asyncio
        redis = _FakeRedis()
        with _patched_redis(redis):
            results = await asyncio.gather(
                asyncio.to_thread(_consume_state_nonce_once, "nonce-race"),
                asyncio.to_thread(_consume_state_nonce_once, "nonce-race"),
            )
        assert sorted(results) == [False, True]

    def test_nonce_never_logged_raw(self, caplog):
        import logging
        caplog.set_level(logging.WARNING, logger="uvicorn.error")
        secret_nonce = "super-secret-nonce-value-should-not-leak"
        with _patched_redis(_FakeRedis()):
            _consume_state_nonce_once(secret_nonce)
            _consume_state_nonce_once(secret_nonce)  # triggers the "already used" warning log
        assert secret_nonce not in caplog.text


class TestStatePayloadHasNonce:
    def test_build_authorization_url_embeds_a_nonce(self):
        url = build_oauth_authorization_url(user_id="user-1", ticker="AAPL", lang="es")
        from urllib.parse import parse_qs, urlparse
        state = parse_qs(urlparse(url).query)["state"][0]
        from app.services.radar_export_google import _verify_state
        payload = _verify_state(state)
        assert payload["nonce"]
        assert isinstance(payload["nonce"], str)

    def test_state_without_nonce_rejected(self):
        """A state minted before this field existed (or any state missing
        it) must never be treated as having replay protection."""
        import time
        from app.services.radar_export_google import _verify_state
        legacy_state = _sign_state({"user_id": "user-1", "ticker": "AAPL", "lang": "es", "ts": time.time()})
        with pytest.raises(HTTPException) as exc:
            _verify_state(legacy_state)
        assert exc.value.detail["code"] == "invalid_state"


def _valid_state(user_id="user-1", ticker="AAPL", lang="es"):
    return build_oauth_authorization_url(user_id=user_id, ticker=ticker, lang=lang).split("state=")[1].split("&")[0]


def _unquoted(state_qs: str) -> str:
    from urllib.parse import unquote
    return unquote(state_qs)


class TestHandleOauthCallbackSecurity:
    """Integration-level: exercises the real control flow inside
    `handle_oauth_callback` (nonce consumption -> Premium re-check ->
    code exchange -> Sheets API calls), mocking only true I/O boundaries
    (Redis, Supabase via `_require_premium`, and the outbound Google
    HTTP calls) — not the decision logic itself."""

    def _mock_google_http(self, monkeypatch):
        create_resp = MagicMock(status_code=200, json=lambda: {
            "spreadsheetId": "sheet123",
            "spreadsheetUrl": "https://docs.google.com/spreadsheets/d/sheet123/edit",
        })
        update_resp = MagicMock(status_code=200)
        token_resp = MagicMock(status_code=200, json=lambda: {"access_token": "fake-access-token"})
        post_mock = MagicMock(side_effect=[token_resp, create_resp, update_resp])
        monkeypatch.setattr("app.services.radar_export_google.requests.post", post_mock)
        return post_mock

    @pytest.mark.asyncio
    async def test_premium_at_start_and_end_allowed(self, monkeypatch):
        state = _unquoted(_valid_state())
        post_mock = self._mock_google_http(monkeypatch)
        with _patched_redis(_FakeRedis()), \
             patch("app.api.routes.radar_export._require_premium", new=AsyncMock(return_value=None)), \
             patch("app.services.radar_export_service.build_radar_export_model",
                   new=AsyncMock(return_value={"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()})):
            result = await handle_oauth_callback(code="auth-code", state=state)
        assert result["ticker"] == "AAPL"
        assert post_mock.call_count == 3  # token exchange + create + batchUpdate

    @pytest.mark.asyncio
    async def test_premium_lost_during_flow_rejected_no_document_created(self, monkeypatch):
        state = _unquoted(_valid_state())
        post_mock = self._mock_google_http(monkeypatch)
        with _patched_redis(_FakeRedis()), \
             patch("app.api.routes.radar_export._require_premium",
                   new=AsyncMock(side_effect=HTTPException(status_code=403, detail={"code": "premium_required"}))):
            with pytest.raises(HTTPException) as exc:
                await handle_oauth_callback(code="auth-code", state=state)
        assert exc.value.status_code == 403
        post_mock.assert_not_called()  # no token exchange, no sheet created

    @pytest.mark.asyncio
    async def test_entitlement_check_error_rejected_no_document_created(self, monkeypatch):
        """_require_premium itself already fails closed (403) on a Supabase
        read error — this just confirms the callback propagates that
        instead of swallowing it and proceeding."""
        state = _unquoted(_valid_state())
        post_mock = self._mock_google_http(monkeypatch)
        with _patched_redis(_FakeRedis()), \
             patch("app.api.routes.radar_export._require_premium",
                   new=AsyncMock(side_effect=HTTPException(status_code=403, detail={"code": "premium_required"}))):
            with pytest.raises(HTTPException):
                await handle_oauth_callback(code="auth-code", state=state)
        post_mock.assert_not_called()

    @pytest.mark.asyncio
    async def test_state_replay_second_callback_rejected(self, monkeypatch):
        state = _unquoted(_valid_state())
        post_mock = self._mock_google_http(monkeypatch)
        redis = _FakeRedis()
        with _patched_redis(redis), \
             patch("app.api.routes.radar_export._require_premium", new=AsyncMock(return_value=None)), \
             patch("app.services.radar_export_service.build_radar_export_model",
                   new=AsyncMock(return_value={"ticker": "AAPL", "company_name": "Apple Inc.", "sections": _minimal_sections()})):
            await handle_oauth_callback(code="auth-code", state=state)
            with pytest.raises(HTTPException) as exc:
                await handle_oauth_callback(code="auth-code-2", state=state)
        assert exc.value.status_code == 400
        assert exc.value.detail["code"] == "state_already_used"
        # Only the first call's 3 requests happened — the replay never
        # reached the token exchange.
        assert post_mock.call_count == 3

    @pytest.mark.asyncio
    async def test_redis_unavailable_rejects_callback_entirely(self, monkeypatch):
        state = _unquoted(_valid_state())
        post_mock = self._mock_google_http(monkeypatch)
        with _patched_redis(None), \
             patch("app.api.routes.radar_export._require_premium", new=AsyncMock(return_value=None)):
            with pytest.raises(HTTPException) as exc:
                await handle_oauth_callback(code="auth-code", state=state)
        assert exc.value.status_code == 400
        assert exc.value.detail["code"] == "state_already_used"
        post_mock.assert_not_called()


def _minimal_sections():
    return {k: {"available": False, "note": "n/a"} for k in (
        "resumen", "negocio", "industria", "riesgos", "liderazgo", "tesis", "finanzas", "valuacion",
    )} | {"fuentes_metodologia": {"available": True, "note": None, "methodology_note": "m"}}


class TestScopeReduction:
    def test_only_drive_file_scope_requested(self):
        """Confirmed against Google's own Sheets API v4 reference docs:
        both spreadsheets.create and spreadsheets.values.batchUpdate (the
        only two calls this module makes) accept `drive.file` alone —
        the broader, Sensitive-classified `spreadsheets` scope this used
        to also request is not needed and has been removed."""
        assert _SCOPES == "https://www.googleapis.com/auth/drive.file"
