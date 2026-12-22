"""Nuvos Vault — Fase C route-level tests. Same convention as
test_library_ownership_and_contract.py: route functions called
directly (no FastAPI TestClient), mocking the underlying service calls.
Confirms each route's response contract, that limit is clamped, and
that every route takes user_id only from its own function parameter
(the FastAPI dependency injection itself is exercised in route wiring,
not re-tested here — every route already declares
Depends(get_current_user_id), visible in app/api/routes/vault.py)."""
import asyncio
import uuid
from unittest.mock import AsyncMock, patch

import app.api.routes.vault as vault_routes

USER_A = str(uuid.uuid4())
USER_B = str(uuid.uuid4())


def _run(coro):
    return asyncio.run(coro)


def test_overview_route_delegates_to_service_with_the_callers_user_id():
    with patch.object(vault_routes.vault_overview_service, "get_overview", new=AsyncMock(return_value={"complete": True})) as m:
        result = _run(vault_routes.get_vault_overview(user_id=USER_A))
    m.assert_awaited_once_with(USER_A)
    assert result == {"complete": True}


def test_timeline_route_passes_filters_through_and_clamps_limit():
    with patch.object(vault_routes.vault_events_service, "list_vault_events_page", new=AsyncMock(return_value=([{"id": "e1"}], "cursor-1"))) as m:
        result = _run(vault_routes.get_vault_timeline(
            limit=10_000, before="2026-01-01T00:00:00Z|abc", ticker="aapl",
            event_type="thesis_created", entity_type="thesis_version", user_id=USER_A,
        ))
    m.assert_awaited_once_with(
        USER_A, ticker="aapl", event_type="thesis_created", entity_type="thesis_version",
        limit=200, before="2026-01-01T00:00:00Z|abc",
    )
    assert result == {"events": [{"id": "e1"}], "next_cursor": "cursor-1"}


def test_timeline_route_rejects_absurdly_small_limit_by_clamping_to_one():
    with patch.object(vault_routes.vault_events_service, "list_vault_events_page", new=AsyncMock(return_value=([], None))) as m:
        _run(vault_routes.get_vault_timeline(limit=0, before=None, ticker=None, event_type=None, entity_type=None, user_id=USER_A))
    assert m.await_args.kwargs["limit"] == 1


def test_research_route_without_ticker_returns_overview_list():
    with patch.object(vault_routes.vault_research_service, "get_research_overview", new=AsyncMock(return_value=[{"ticker": "AAPL"}])) as m:
        result = _run(vault_routes.get_vault_research(ticker=None, limit=5, user_id=USER_A))
    m.assert_awaited_once_with(USER_A, limit=5)
    assert result == {"theses": [{"ticker": "AAPL"}]}


def test_research_route_with_ticker_returns_detail():
    with patch.object(vault_routes.vault_research_service, "get_research_detail", new=AsyncMock(return_value={"ticker": "AAPL"})) as m:
        result = _run(vault_routes.get_vault_research(ticker="aapl", limit=5, user_id=USER_A))
    m.assert_awaited_once_with(USER_A, "aapl")
    assert result == {"ticker": "AAPL"}


def test_decisions_route_delegates_to_the_existing_decisions_page_helper():
    with patch.object(vault_routes.decisions_routes, "_get_decisions_page", new=AsyncMock(return_value=([{"id": "d1"}], None))) as m:
        result = _run(vault_routes.get_vault_decisions(limit=50, before=None, user_id=USER_A))
    m.assert_awaited_once_with(USER_A, limit=50, before=None)
    assert result == {"decisions": [{"id": "d1"}], "next_cursor": None}


def test_connections_route_delegates_with_the_callers_user_id():
    with patch.object(vault_routes.vault_connections_service, "get_connections", new=AsyncMock(return_value={"entity": None, "links": []})) as m:
        result = _run(vault_routes.get_vault_connections(entity_type="library_item", entity_id="abc", user_id=USER_A))
    m.assert_awaited_once_with(USER_A, "library_item", "abc")
    assert result == {"entity": None, "links": []}


# ── end-to-end cross-user isolation through the real service (no mocking
#    at the service layer here — exercises vault.py -> vault_connections_
#    service.get_connections -> the real ownership check) ─────────────

def test_connections_route_end_to_end_blocks_cross_user_access(monkeypatch):
    import app.services.vault_connections_service as conn_svc

    class _FakeResult:
        def __init__(self, data):
            self.data = data

    class _FakeTable:
        def __init__(self, db):
            self.db = db
            self._filters = {}

        def select(self, *_a, **_k):
            return self

        def eq(self, field, value):
            self._filters[field] = value
            return self

        def limit(self, _n):
            return self

        def execute(self):
            matched = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
            return _FakeResult(matched)

    class _FakeDB:
        def __init__(self, rows):
            self.rows = rows

        def table(self, _name):
            return _FakeTable(self)

    item_id = str(uuid.uuid4())
    other_users_item = {"id": item_id, "user_id": USER_B, "item_type": "note", "title": "privada de B"}
    monkeypatch.setattr(conn_svc, "get_supabase", lambda: _FakeDB([other_users_item]))

    result = _run(vault_routes.get_vault_connections(entity_type="library_item", entity_id=item_id, user_id=USER_A))
    assert result["entity"] is None
