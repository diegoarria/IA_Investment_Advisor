"""Nuvos Vault — Fase C, Backend API. Read endpoints over the five Vault
areas (Overview, Timeline, Research, Decisions, Connections). Every
route reuses an existing service — no new source of truth is created
here, and no CRUD/delete logic is duplicated (Decisions delegates to
app.api.routes.decisions; Connections delegates to vault_links_service).

Security: every route takes `user_id` exclusively from
`Depends(get_current_user_id)` — a verified-token identity, never from
a query param or request body. See vault_connections_service.py's
module docstring for how entity resolution re-verifies ownership
against each entity's own source table rather than trusting that a
caller-supplied id belongs to them."""
from fastapi import APIRouter, Depends

from app.api.deps import get_current_user_id
from app.api.routes import decisions as decisions_routes
from app.services import (
    vault_connections_service,
    vault_events_service,
    vault_overview_service,
    vault_research_service,
)

router = APIRouter(prefix="/vault", tags=["vault"])


@router.get("/overview")
async def get_vault_overview(user_id: str = Depends(get_current_user_id)):
    return await vault_overview_service.get_overview(user_id)


@router.get("/timeline")
async def get_vault_timeline(
    limit: int = 50,
    before: str | None = None,
    ticker: str | None = None,
    event_type: str | None = None,
    entity_type: str | None = None,
    user_id: str = Depends(get_current_user_id),
):
    limit = max(1, min(limit, 200))
    events, next_cursor = await vault_events_service.list_vault_events_page(
        user_id, ticker=ticker, event_type=event_type, entity_type=entity_type,
        limit=limit, before=before,
    )
    return {"events": events, "next_cursor": next_cursor}


@router.get("/research")
async def get_vault_research(
    ticker: str | None = None,
    limit: int = 10,
    user_id: str = Depends(get_current_user_id),
):
    """No `ticker` -> the summary list of every ticker with a current
    personal thesis. With `ticker` -> the full per-ticker detail (my
    thesis, my version history, Nuvos's global draft, Nuvos's global
    valuation, my saved documents for that ticker)."""
    if ticker:
        detail = await vault_research_service.get_research_detail(user_id, ticker)
        return detail
    limit = max(1, min(limit, 50))
    theses = await vault_research_service.get_research_overview(user_id, limit=limit)
    return {"theses": theses}


@router.get("/decisions")
async def get_vault_decisions(
    limit: int = 50,
    before: str | None = None,
    user_id: str = Depends(get_current_user_id),
):
    """Thin pagination wrapper over the existing investment_decisions
    read path (decisions_routes._get_decisions_page) — never a second
    write/delete path for this table; use /api/decisions for those."""
    limit = max(1, min(limit, 200))
    decisions, next_cursor = await decisions_routes._get_decisions_page(user_id, limit=limit, before=before)
    return {"decisions": decisions, "next_cursor": next_cursor}


@router.get("/connections")
async def get_vault_connections(
    entity_type: str,
    entity_id: str,
    user_id: str = Depends(get_current_user_id),
):
    return await vault_connections_service.get_connections(user_id, entity_type, entity_id)
