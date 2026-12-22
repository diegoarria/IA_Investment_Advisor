"""Nuvos Vault — Fase C, Overview. Confirms the fan-out contract: each
section is independently queried and independently error-handled, a
failing source never blanks the whole response, and "empty" vs. "source
couldn't be queried" are never presented identically — the explicit
authorization requirement ("no presentes información incompleta como un
Overview completo")."""
import asyncio
from unittest.mock import AsyncMock, patch

import app.services.vault_overview_service as svc

USER_A = "user-a"


def _run(coro):
    return asyncio.run(coro)


def _patched(**overrides):
    defaults = dict(
        recent_activity=AsyncMock(return_value=[]),
        active_theses=AsyncMock(return_value=[]),
        recent_decisions=AsyncMock(return_value=[]),
        financial_goals=AsyncMock(return_value=[]),
        saved_items=AsyncMock(return_value=[]),
    )
    defaults.update(overrides)
    return (
        patch.object(svc.vault_events_service, "list_vault_events", new=defaults["recent_activity"]),
        patch.object(svc.thesis_engine, "get_all_user_current_theses", new=defaults["active_theses"]),
        patch.object(svc.decisions_routes, "_fetch_decisions_or_raise", new=defaults["recent_decisions"]),
        patch.object(svc, "_recent_financial_goals", new=defaults["financial_goals"]),
        patch.object(svc, "_recent_saved_items", new=defaults["saved_items"]),
    )


def test_all_sources_succeed_but_empty_is_marked_complete_and_available():
    patches = _patched()
    with patches[0], patches[1], patches[2], patches[3], patches[4]:
        result = _run(svc.get_overview(USER_A))

    assert result["complete"] is True
    assert result["degraded_sources"] == []
    for key in ("recent_activity", "active_theses", "recent_decisions", "financial_goals", "saved_items"):
        assert result[key]["available"] is True
        assert result[key]["items"] == []  # genuinely empty, not a failure


def test_one_failing_source_is_isolated_and_marks_overview_incomplete():
    async def _boom(*_a, **_k):
        raise RuntimeError("transient db error")

    patches = _patched(active_theses=_boom)
    with patches[0], patches[1], patches[2], patches[3], patches[4]:
        result = _run(svc.get_overview(USER_A))

    assert result["complete"] is False
    assert result["degraded_sources"] == ["active_theses"]
    assert result["active_theses"]["available"] is False
    assert result["active_theses"]["items"] is None  # never a fabricated empty list
    # every other section still came back normally
    assert result["recent_activity"]["available"] is True
    assert result["saved_items"]["available"] is True


def test_every_source_failing_still_returns_a_well_formed_response():
    async def _boom(*_a, **_k):
        raise RuntimeError("db is down")

    patches = _patched(
        recent_activity=_boom, active_theses=_boom, recent_decisions=_boom,
        financial_goals=_boom, saved_items=_boom,
    )
    with patches[0], patches[1], patches[2], patches[3], patches[4]:
        result = _run(svc.get_overview(USER_A))

    assert result["complete"] is False
    assert set(result["degraded_sources"]) == {
        "recent_activity", "active_theses", "recent_decisions", "financial_goals", "saved_items",
    }
    for key in result["degraded_sources"]:
        assert result[key]["items"] is None


def test_empty_user_id_short_circuits_without_querying_anything():
    result = _run(svc.get_overview(""))
    assert result["complete"] is False


# ── Fase C.1: recent_decisions distinguishes empty from a real failure ──

def test_recent_decisions_empty_result_is_available_true_not_a_failure():
    patches = _patched(recent_decisions=AsyncMock(return_value=[]))
    with patches[0], patches[1], patches[2], patches[3], patches[4]:
        result = _run(svc.get_overview(USER_A))
    assert result["recent_decisions"] == {"items": [], "available": True}
    assert "recent_decisions" not in result["degraded_sources"]


def test_recent_decisions_real_failure_propagates_as_degraded_not_empty():
    """The bug Fase C.1 fixes: decisions_routes._get_decisions swallows
    its own exceptions and returns [] — using it here would make a real
    DB failure indistinguishable from "no decisions yet". Overview must
    call _fetch_decisions_or_raise (the raising core) instead, so this
    failure is caught by _safe and surfaces as available=False, not as a
    quietly empty list."""
    async def _boom(*_a, **_k):
        raise RuntimeError("investment_decisions query failed")

    patches = _patched(recent_decisions=_boom)
    with patches[0], patches[1], patches[2], patches[3], patches[4]:
        result = _run(svc.get_overview(USER_A))

    assert result["recent_decisions"] == {"items": None, "available": False}
    assert "recent_decisions" in result["degraded_sources"]
    assert result["complete"] is False
    # every other section is unaffected
    assert result["active_theses"]["available"] is True
