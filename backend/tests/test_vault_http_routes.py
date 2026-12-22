"""Nuvos Vault — Fase C.1, real HTTP tests for the 5 Vault endpoints.

Unlike tests/test_vault_routes.py (which calls the route *functions*
directly, this project's usual convention — see
test_library_ownership_and_contract.py), this file goes through the
actual ASGI stack via fastapi.testclient.TestClient against the real
app (`main.app`), the same pattern already used in
test_billing_checkout_resilience.py's webhook tests. This exercises:
route registration itself, the real `get_current_user_id` dependency
(including the no-Authorization-header 401 path, with NO override),
FastAPI's own query-parameter validation (422s), and real JSON
status-code contracts — none of which a direct function call can prove.

`main.app` is wrapped in ProxyHeadersMiddleware (see main.py's last
line) — `main.app.app` is the underlying FastAPI instance, which is
what TestClient and dependency_overrides need.

Service-layer functions (vault_overview_service.get_overview, etc.) are
still mocked here, exactly as in test_vault_routes.py — this file is
not a round-trip through a real Supabase, it proves the HTTP/auth/
validation layer sitting in front of those already-unit-tested
functions. The one exception is the Connections isolation test, which
mocks only at the get_supabase seam (same as test_vault_routes.py's own
end-to-end variant) to prove the real ownership check fires even when
reached through a real HTTP request."""
import uuid
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

import main
from app.api.deps import get_current_user_id
import app.api.routes.vault as vault_routes
import app.services.vault_connections_service as vault_connections_service

FASTAPI_APP = main.app.app

USER_A = str(uuid.uuid4())
USER_B = str(uuid.uuid4())


@pytest.fixture
def client():
    return TestClient(FASTAPI_APP, raise_server_exceptions=True)


@pytest.fixture
def as_user_a():
    FASTAPI_APP.dependency_overrides[get_current_user_id] = lambda: USER_A
    yield USER_A
    FASTAPI_APP.dependency_overrides.pop(get_current_user_id, None)


# ── Registro y disponibilidad de rutas ───────────────────────────────────

def test_all_five_vault_routes_are_registered():
    paths = {r.path for r in FASTAPI_APP.routes}
    for p in (
        "/api/vault/overview", "/api/vault/timeline", "/api/vault/research",
        "/api/vault/decisions", "/api/vault/connections",
    ):
        assert p in paths, f"{p} is not registered"


# ── Autenticación real (sin override) ────────────────────────────────────

@pytest.mark.parametrize("path,params", [
    ("/api/vault/overview", {}),
    ("/api/vault/timeline", {}),
    ("/api/vault/research", {}),
    ("/api/vault/decisions", {}),
    ("/api/vault/connections", {"entity_type": "library_item", "entity_id": str(uuid.uuid4())}),
])
def test_missing_authorization_header_is_rejected_with_401(client, path, params):
    """No dependency override here — exercises the REAL get_current_user_id
    dependency end to end. Every route must reject an unauthenticated
    request before any service/database call happens."""
    r = client.get(path, params=params)
    assert r.status_code == 401


def test_malformed_authorization_header_is_rejected_with_401(client):
    r = client.get("/api/vault/overview", headers={"Authorization": "not-a-bearer-token"})
    assert r.status_code == 401


# ── Overview ──────────────────────────────────────────────────────────

def test_overview_http_200_with_well_formed_payload(client, as_user_a):
    payload = {
        "recent_activity": {"items": [], "available": True},
        "active_theses": {"items": [], "available": True},
        "recent_decisions": {"items": [], "available": True},
        "financial_goals": {"items": [], "available": True},
        "saved_items": {"items": [], "available": True},
        "complete": True,
        "degraded_sources": [],
    }
    with patch.object(vault_routes.vault_overview_service, "get_overview", new=AsyncMock(return_value=payload)):
        r = client.get("/api/vault/overview")
    assert r.status_code == 200
    assert r.json() == payload


def test_overview_http_reports_partial_failure_without_500(client, as_user_a):
    """A degraded source must still be a 200 with an honest body — never
    a 500, and never silently presented as complete."""
    payload = {
        "recent_activity": {"items": None, "available": False},
        "active_theses": {"items": [], "available": True},
        "recent_decisions": {"items": [], "available": True},
        "financial_goals": {"items": [], "available": True},
        "saved_items": {"items": [], "available": True},
        "complete": False,
        "degraded_sources": ["recent_activity"],
    }
    with patch.object(vault_routes.vault_overview_service, "get_overview", new=AsyncMock(return_value=payload)):
        r = client.get("/api/vault/overview")
    assert r.status_code == 200
    body = r.json()
    assert body["complete"] is False
    assert body["degraded_sources"] == ["recent_activity"]
    assert body["recent_activity"]["items"] is None


# ── Timeline — paginación y filtros ──────────────────────────────────────

def test_timeline_http_passes_query_params_through(client, as_user_a):
    with patch.object(vault_routes.vault_events_service, "list_vault_events_page", new=AsyncMock(return_value=([{"id": "e1"}], "cur1"))) as m:
        r = client.get("/api/vault/timeline", params={
            "limit": 10, "before": "2026-01-01T00:00:00Z|abc", "ticker": "aapl",
            "event_type": "thesis_created", "entity_type": "thesis_version",
        })
    assert r.status_code == 200
    assert r.json() == {"events": [{"id": "e1"}], "next_cursor": "cur1"}
    _, kwargs = m.call_args
    assert kwargs["ticker"] == "aapl"
    assert kwargs["limit"] == 10


def test_timeline_http_clamps_an_out_of_range_limit(client, as_user_a):
    with patch.object(vault_routes.vault_events_service, "list_vault_events_page", new=AsyncMock(return_value=([], None))) as m:
        r = client.get("/api/vault/timeline", params={"limit": 999999})
    assert r.status_code == 200
    assert m.call_args.kwargs["limit"] == 200


def test_timeline_http_rejects_non_integer_limit_with_422(client, as_user_a):
    r = client.get("/api/vault/timeline", params={"limit": "not-a-number"})
    assert r.status_code == 422


# ── Research ──────────────────────────────────────────────────────────

def test_research_http_without_ticker_returns_list(client, as_user_a):
    with patch.object(vault_routes.vault_research_service, "get_research_overview", new=AsyncMock(return_value=[{"ticker": "AAPL"}])):
        r = client.get("/api/vault/research")
    assert r.status_code == 200
    assert r.json() == {"theses": [{"ticker": "AAPL"}]}


def test_research_http_with_ticker_returns_detail(client, as_user_a):
    detail = {"ticker": "AAPL", "my_thesis": None, "nuvos_draft": None, "valuation": None,
              "thesis_history": [], "thesis_history_total": 0, "saved_documents": []}
    with patch.object(vault_routes.vault_research_service, "get_research_detail", new=AsyncMock(return_value=detail)) as m:
        r = client.get("/api/vault/research", params={"ticker": "aapl"})
    assert r.status_code == 200
    assert r.json() == detail
    m.assert_awaited_once_with(as_user_a, "aapl")


# ── Decisions — paginación ────────────────────────────────────────────

def test_decisions_http_200_with_cursor(client, as_user_a):
    with patch.object(vault_routes.decisions_routes, "_get_decisions_page", new=AsyncMock(return_value=([{"id": "d1"}], "cur2"))):
        r = client.get("/api/vault/decisions", params={"limit": 10})
    assert r.status_code == 200
    assert r.json() == {"decisions": [{"id": "d1"}], "next_cursor": "cur2"}


def test_decisions_http_rejects_non_integer_limit_with_422(client, as_user_a):
    r = client.get("/api/vault/decisions", params={"limit": "abc"})
    assert r.status_code == 422


# ── Connections — validación, entidades inexistentes, aislamiento ──────

def test_connections_http_requires_entity_type_and_entity_id(client, as_user_a):
    r = client.get("/api/vault/connections")
    assert r.status_code == 422


def test_connections_http_rejects_unknown_entity_type_with_400(client, as_user_a):
    r = client.get("/api/vault/connections", params={"entity_type": "arthur_conversation", "entity_id": str(uuid.uuid4())})
    assert r.status_code == 400


def test_connections_http_nonexistent_entity_returns_200_with_null_entity(client, as_user_a):
    """A nonexistent id is NOT a 404 — see vault_connections_service's
    module docstring: "not found" and "not yours" must be
    indistinguishable to the caller."""

    class _FakeResult:
        def __init__(self, data):
            self.data = data

    class _FakeTable:
        def select(self, *_a, **_k):
            return self

        def eq(self, *_a, **_k):
            return self

        def limit(self, *_a, **_k):
            return self

        def execute(self):
            return _FakeResult([])

    class _FakeDB:
        def table(self, _name):
            return _FakeTable()

    with patch.object(vault_connections_service, "get_supabase", return_value=_FakeDB()):
        r = client.get("/api/vault/connections", params={"entity_type": "library_item", "entity_id": str(uuid.uuid4())})
    assert r.status_code == 200
    assert r.json()["entity"] is None


def test_connections_http_end_to_end_blocks_cross_user_access(client, as_user_a):
    """Real HTTP request, real auth (as_user_a), real
    vault_connections_service.get_connections — only the Supabase seam
    is mocked, with another user's real row seeded in it. Proves the
    ownership re-check fires when reached through the actual endpoint,
    not just via a direct function call (test_vault_routes.py already
    covers the latter)."""

    class _FakeResult:
        def __init__(self, data):
            self.data = data

    class _FakeTable:
        def __init__(self, rows):
            self.rows = rows
            self._filters = {}

        def select(self, *_a, **_k):
            return self

        def eq(self, field, value):
            self._filters[field] = value
            return self

        def limit(self, *_a, **_k):
            return self

        def execute(self):
            matched = [r for r in self.rows if all(r.get(k) == v for k, v in self._filters.items())]
            return _FakeResult(matched)

    class _FakeDB:
        def __init__(self, rows):
            self.rows = rows

        def table(self, _name):
            return _FakeTable(self.rows)

    item_id = str(uuid.uuid4())
    other_users_item = {"id": item_id, "user_id": USER_B, "item_type": "note", "title": "privada de B"}

    with patch.object(vault_connections_service, "get_supabase", return_value=_FakeDB([other_users_item])):
        r = client.get("/api/vault/connections", params={"entity_type": "library_item", "entity_id": item_id})

    assert r.status_code == 200
    assert r.json()["entity"] is None
    assert r.json()["links"] == []


# ── Aislamiento entre usuarios a nivel de ruta (mocking del servicio) ────

def test_timeline_http_passes_the_authenticated_users_id_not_a_spoofed_one(client, as_user_a):
    """No request body/query param can carry a user_id — confirms the
    service is called with the id the auth dependency resolved, even if
    a client tried to smuggle a different one into the query string
    (FastAPI simply ignores unknown query params here, since the route
    declares no such parameter)."""
    with patch.object(vault_routes.vault_events_service, "list_vault_events_page", new=AsyncMock(return_value=([], None))) as m:
        r = client.get("/api/vault/timeline", params={"user_id": USER_B})
    assert r.status_code == 200
    assert m.call_args.args[0] == as_user_a
