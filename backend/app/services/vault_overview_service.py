"""Nuvos Vault — Fase C, Overview. A fan-out read over existing sources —
no new table, no new source of truth. Each section is independently
try/excepted so a single failing source (e.g. a transient Supabase
error) never blanks out the whole screen, and a section's `available`
flag tells the client whether an empty list means "truly nothing yet"
or "this source couldn't be queried right now" — the two must never be
presented identically (an Overview with any failed section reports
`complete: false` rather than quietly passing as a full one).

Fase C.1: `recent_decisions` calls
`decisions_routes._fetch_decisions_or_raise` — the RAISING core query,
not `_get_decisions` (which swallows its own failures and returns [] by
design, for its 4 pre-existing callers — see decisions.py's docstring).
Using the swallowing version here would make `_safe`'s own try/except
unreachable for this one source: a real DB failure would come back as
`items: [], available: True`, indistinguishable from "no decisions
yet" — exactly the bug this phase fixes. `_get_decisions` itself is
untouched."""
import asyncio
import logging
from typing import Awaitable, Optional

from app.api.routes import decisions as decisions_routes
from app.core.database import get_supabase, run_query
from app.services import vault_events_service
from app.services.research import thesis_engine

logger = logging.getLogger(__name__)

# Deliberately small and independent per source — an Overview card shows
# a handful of recent items each, never a full paginated list (Timeline/
# Research/Decisions already exist for that).
_DEFAULT_LIMIT = 5


async def _safe(key: str, awaitable: Awaitable) -> tuple[str, dict]:
    try:
        data = await awaitable
        return key, {"items": data, "available": True}
    except Exception as exc:
        logger.error("vault_overview_service: section %s failed: %s", key, exc)
        return key, {"items": None, "available": False}


async def _recent_saved_items(user_id: str, limit: int) -> list[dict]:
    db = get_supabase()
    res = await run_query(
        db.table("library_items")
        .select("id, item_type, ticker, title, is_favorite, created_at")
        .eq("user_id", user_id)
        .is_("archived_at", "null")
        .order("created_at", desc=True)
        .limit(limit)
    )
    return res.data or []


async def _recent_financial_goals(user_id: str, limit: int) -> list[dict]:
    db = get_supabase()
    res = await run_query(
        db.table("user_financial_goals")
        .select("id, goal_type, label, target_usd, target_date, is_primary, created_at")
        .eq("user_id", user_id)
        .order("is_primary", desc=True)
        .order("created_at", desc=True)
        .limit(limit)
    )
    return res.data or []


async def get_overview(user_id: str, limit: int = _DEFAULT_LIMIT) -> dict:
    if not user_id:
        return {"complete": False, "degraded_sources": ["*"]}

    sections = dict(await asyncio.gather(
        _safe("recent_activity", vault_events_service.list_vault_events(user_id, limit=limit)),
        _safe("active_theses", thesis_engine.get_all_user_current_theses(user_id, limit=limit)),
        _safe("recent_decisions", decisions_routes._fetch_decisions_or_raise(user_id, limit=limit)),
        _safe("financial_goals", _recent_financial_goals(user_id, limit=limit)),
        _safe("saved_items", _recent_saved_items(user_id, limit=limit)),
    ))

    degraded = [k for k, v in sections.items() if not v["available"]]
    return {
        **sections,
        "complete": not degraded,
        "degraded_sources": degraded,
    }
