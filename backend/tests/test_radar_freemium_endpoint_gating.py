"""Nuvos Radar Freemium gate — Fase 2 (Diego, 2026-12-29): endpoint-level
wiring tests for the two protected routes, GET /screener/company-diagnostic
[/public] and GET /qualitative-content/{ticker}.

These confirm what `test_radar_access_service.py` cannot: that a locked
verdict actually stops the route from building a real diagnostic or
fetching real editorial content, that the locked response never carries
protected numeric/text fields, that neither route can be fed a
client-supplied identity, and that web and mobile hit the exact same
backend paths (so this one gate protects both)."""
import asyncio
import re
from pathlib import Path

import pytest

import app.api.routes.screener as screener
import app.api.routes.qualitative_content as qc_route
import app.services.radar_access_service as ras

REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def _run(coro):
    return asyncio.run(coro)


def _fake_request():
    from starlette.requests import Request
    return Request({
        "type": "http", "method": "GET", "path": "/api/market/screener/company-diagnostic",
        "headers": [], "client": ("127.0.0.1", 1234), "query_string": b"", "server": ("127.0.0.1", 8000),
    })


class _Boom(Exception):
    pass


def _raise(*_a, **_k):
    raise _Boom("this must never be called for a locked ticker")


async def _araise(*_a, **_k):
    raise _Boom("this must never be called for a locked ticker")


# ── company_diagnostic / company_diagnostic_public ──

def test_company_diagnostic_locked_never_builds_the_real_diagnostic(monkeypatch):
    async def _fake_gate(query, user_id):
        return "KO", {"ticker": "KO", "name": "Coca-Cola", "sector": "Consumer Staples", "locked": True, "remaining": 0}
    monkeypatch.setattr(screener, "_radar_access_gate", _fake_gate)
    monkeypatch.setattr(screener, "_get_user_profile_safe", _araise)
    monkeypatch.setattr(screener, "_company_diagnostic_result", _araise)

    result = _run(screener.company_diagnostic(request=_fake_request(), query="KO", lang="es", user_id="user-1"))
    assert result == {"ticker": "KO", "name": "Coca-Cola", "sector": "Consumer Staples", "locked": True, "remaining": 0}


def test_company_diagnostic_unlocked_proceeds_exactly_as_before(monkeypatch):
    async def _fake_gate(query, user_id):
        return "AAPL", None
    monkeypatch.setattr(screener, "_radar_access_gate", _fake_gate)

    class _FakeProfile:
        subscription_tier = "free"
        trial_started_at = None
        streak_bonus_premium_until = None
        preferred_language = "es"

    async def _fake_profile(user_id):
        return _FakeProfile()
    monkeypatch.setattr(screener, "_get_user_profile_safe", _fake_profile)
    monkeypatch.setattr(screener, "_vi_search_limit_already_exceeded", lambda profile: False)

    called = {}
    async def _fake_result(query, lang, user_id, use_ai=True):
        called["args"] = (query, lang, user_id, use_ai)
        return {"ticker": "AAPL", "score": 91}
    monkeypatch.setattr(screener, "_company_diagnostic_result", _fake_result)

    result = _run(screener.company_diagnostic(request=_fake_request(), query="AAPL", lang="es", user_id="user-1"))
    assert result == {"ticker": "AAPL", "score": 91}
    assert called["args"][0] == "AAPL"


def test_company_diagnostic_public_locked_never_builds_the_real_diagnostic(monkeypatch):
    async def _fake_gate(query, user_id):
        assert user_id is None, "the guest route must always check access as a guest (user_id=None)"
        return "KO", {"ticker": "KO", "name": "Coca-Cola", "sector": "Consumer Staples", "locked": True, "remaining": 0}
    monkeypatch.setattr(screener, "_radar_access_gate", _fake_gate)
    monkeypatch.setattr(screener, "_company_diagnostic_result", _araise)
    monkeypatch.setattr(screener, "_guest_vi_search_limit_already_exceeded", _raise)

    result = _run(screener.company_diagnostic_public(request=_fake_request(), query="KO", guest_id="g-1", lang="es"))
    assert result["locked"] is True
    assert "score" not in result and "valuation" not in result


def test_company_diagnostic_public_exempt_ticker_still_passes_through(monkeypatch):
    async def _fake_gate(query, user_id):
        return "AAPL", None
    monkeypatch.setattr(screener, "_radar_access_gate", _fake_gate)
    monkeypatch.setattr(screener, "_guest_vi_search_limit_already_exceeded", lambda guest_id: False)

    async def _fake_result(query, lang, user_id, use_ai=True):
        assert user_id is None
        assert use_ai is False
        return {"ticker": "AAPL", "score": 91}
    monkeypatch.setattr(screener, "_company_diagnostic_result", _fake_result)

    result = _run(screener.company_diagnostic_public(request=_fake_request(), query="AAPL", guest_id="g-1", lang="es"))
    assert result == {"ticker": "AAPL", "score": 91}


# ── qualitative-content/{ticker} ──

def test_qualitative_content_locked_never_fetches_real_editorial_content(monkeypatch):
    async def _fake_access(ticker, user_id):
        assert ticker == "KO"
        return ras.RadarAccess(False, 0, "weekly_limit_reached")
    monkeypatch.setattr(qc_route, "check_radar_access", _fake_access)
    monkeypatch.setattr(qc_route.qcs, "get_published_qualitative_content", _araise)

    result = _run(qc_route.get_qualitative_content(ticker="KO", user_id="user-1"))
    assert result["locked"] is True
    assert set(result.keys()) == {"ticker", "name", "sector", "locked", "remaining"}
    forbidden = {"moat", "risks", "leadership", "industry", "business_model_summary"}
    assert forbidden.isdisjoint(result.keys())


def test_qualitative_content_unlocked_returns_the_real_content_unchanged(monkeypatch):
    async def _fake_access(ticker, user_id):
        return ras.RadarAccess(True, 2, "new_unlock")
    monkeypatch.setattr(qc_route, "check_radar_access", _fake_access)

    real_payload = {"ticker": "AAPL", "business_model_summary": "...", "moat": [], "risks": [],
                     "leadership": None, "industry": None, "last_updated_at": "2026-12-01T00:00:00Z"}
    async def _fake_get(ticker):
        return real_payload
    monkeypatch.setattr(qc_route.qcs, "get_published_qualitative_content", _fake_get)

    result = _run(qc_route.get_qualitative_content(ticker="AAPL", user_id="user-1"))
    assert result is real_payload


def test_qualitative_content_guest_user_id_is_none_when_no_credentials(monkeypatch):
    seen = {}
    async def _fake_access(ticker, user_id):
        seen["user_id"] = user_id
        return ras.RadarAccess(True, None, "exempt_ticker")
    monkeypatch.setattr(qc_route, "check_radar_access", _fake_access)
    monkeypatch.setattr(qc_route.qcs, "get_published_qualitative_content", lambda t: asyncio.sleep(0, result=None))

    _run(qc_route.get_qualitative_content(ticker="AAPL", user_id=None))
    assert seen["user_id"] is None


# ── 10/11 structural: user_id can never come from client-controlled input ──

def test_qualitative_content_route_derives_user_id_only_via_dependency():
    import inspect
    sig = inspect.signature(qc_route.get_qualitative_content)
    user_id_param = sig.parameters["user_id"]
    assert user_id_param.default is not inspect._empty
    assert getattr(user_id_param.default, "dependency", None) is not None, (
        "user_id must be a FastAPI Depends(...), never a plain Query/Body field "
        "a client could set directly"
    )


def test_company_diagnostic_route_derives_user_id_only_via_dependency():
    import inspect
    sig = inspect.signature(screener.company_diagnostic)
    user_id_param = sig.parameters["user_id"]
    assert getattr(user_id_param.default, "dependency", None) is not None


def test_company_diagnostic_public_route_has_no_user_id_parameter_at_all():
    """The guest route must never accept any user identity field — it is
    always, unconditionally, a guest from the Radar gate's point of view."""
    import inspect
    sig = inspect.signature(screener.company_diagnostic_public)
    assert "user_id" not in sig.parameters


# ── 14. web/mobile consistency: both hit the exact same protected paths ──

def test_web_and_mobile_call_the_same_backend_diagnostic_and_editorial_routes():
    web_api = (REPO_ROOT / "frontend/web/src/lib/api.ts").read_text()
    mobile_api = (REPO_ROOT / "frontend/mobile/src/lib/api.ts").read_text()

    assert "/api/market/screener/company-diagnostic" in web_api
    assert "/api/market/screener/company-diagnostic" in mobile_api
    # mobile has no guest/public diagnostic path — it always calls the
    # authenticated route (mobile requires login), so it is gated via
    # get_current_user_id exactly like web's authenticated path.
    assert "/api/market/screener/company-diagnostic/public" in web_api

    assert "/api/qualitative-content/${" in web_api or "/api/qualitative-content/" in web_api
    assert "/api/qualitative-content/${" in mobile_api or "/api/qualitative-content/" in mobile_api


def test_radar_access_gate_is_not_duplicated_inside_company_diagnostic_result():
    """_company_diagnostic_result is also called by radar_export_service.py
    for report generation, which is not a live Freemium-gated user
    request — the gate must live in the two ROUTE handlers only, never
    inside the shared builder, or report exports would start being
    silently gated (or a report generator bypass would silently skip the
    gate for live requests, depending on which way a future refactor
    went)."""
    src = Path(screener.__file__).read_text()
    marker = "async def _company_diagnostic_result("
    start = src.index(marker)
    # Stop at the next top-level definition/decorator (column 0), not just
    # the next @router.get — _radar_access_gate (defined later in this same
    # file, right before the company_diagnostic route) would otherwise get
    # swept into this slice too, since it sits between this function's real
    # end and the next @router.get.
    next_def = re.search(r"\n(async def |def |@router\.)", src[start + len(marker):])
    assert next_def, "could not locate the end of _company_diagnostic_result"
    end = start + len(marker) + next_def.start()
    func_src = src[start:end]
    assert "await check_radar_access(" not in func_src
    assert "await _radar_access_gate(" not in func_src
