"""Nuvos Vault — Fase C, Connections. Resolves a single entity reference
(as a user would click into it from the Timeline or a library item) into
its real content plus the vault_links pointing at/from it, WITHOUT ever
trusting that a caller-supplied entity_id belongs to the caller.

Security contract (the one this whole module exists to enforce): every
resolver re-verifies ownership against the entity's OWN source table —
`.eq("id", entity_id).eq("user_id", user_id)` — exactly like
vault_links_service._resolve_target already does for thesis_version/goal.
An entity that doesn't exist, or exists but belongs to another user,
resolves to None — never a 404/403, so an unauthenticated probe can't
distinguish "not found" from "not yours" (the same best-effort-None
philosophy vault_links_service documents for dangling to_ref values).

ALLOWED_ENTITY_TYPES is an explicit allowlist, not an open dispatch over
whatever string a client sends — an entity_type outside this list is
rejected (400) rather than silently resolving to None or guessing a
table name from it."""
from typing import Optional

from fastapi import HTTPException

from app.core.database import get_supabase, run_query
from app.services import vault_links_service

ALLOWED_ENTITY_TYPES = (
    "library_item",
    "thesis_version",
    "goal",
    "investment_decision",
)

_SOURCE_TABLE = {
    "library_item": "library_items",
    "thesis_version": "user_investment_theses",
    "goal": "user_financial_goals",
    "investment_decision": "investment_decisions",
}

# The minimal fields each entity type exposes for a Connections card —
# same rationale as vault_links_service._TARGET_SUMMARY_FIELDS: never
# `select("*")` for a resolve path, so adding an unrelated column to one
# of these tables later can't silently start leaking it into Connections.
_SUMMARY_FIELDS = {
    "library_item": "id, item_type, ticker, title, created_at",
    "thesis_version": "id, ticker, version, thesis_summary, is_current, created_at",
    "goal": "id, goal_type, label, target_usd, created_at",
    "investment_decision": "id, ticker, action, trigger, created_at",
}


async def _resolve_entity(user_id: str, entity_type: str, entity_id: str) -> Optional[dict]:
    db = get_supabase()
    res = await run_query(
        db.table(_SOURCE_TABLE[entity_type])
        .select(_SUMMARY_FIELDS[entity_type])
        .eq("id", entity_id)
        .eq("user_id", user_id)
        .limit(1)
    )
    return res.data[0] if res.data else None


async def get_connections(user_id: str, entity_type: str, entity_id: str) -> dict:
    """Returns {"entity_type", "entity_id", "entity": {...}|None, "links": [...]}.

    `links` is populated only for entity_types vault_links actually
    models (thesis_version, goal as a link target; library_item as a
    link source) — investment_decision has no modeled relation in
    vault_links today, so it always comes back with links=[] rather than
    an inferred/fabricated relation (vault_links's own TO_TYPES has never
    included decisions; inventing one here would violate the "no
    infieras relaciones no respaldadas por datos" requirement).

    `entity` is None both when the id doesn't exist and when it belongs
    to another user — indistinguishable by design, so a client can never
    use this endpoint to confirm another user's UUID is "real"."""
    if entity_type not in ALLOWED_ENTITY_TYPES:
        raise HTTPException(status_code=400, detail=f"entity_type debe ser uno de {ALLOWED_ENTITY_TYPES}")
    if not vault_links_service._is_uuid(entity_id):
        raise HTTPException(status_code=400, detail="entity_id inválido")

    entity = await _resolve_entity(user_id, entity_type, entity_id)

    links: list[dict] = []
    if entity is not None:
        if entity_type == "library_item":
            links = await vault_links_service.list_links_for_item(user_id, entity_id)
        elif entity_type in vault_links_service.TO_TYPES:
            links = await vault_links_service.list_links_for_target(user_id, entity_type, entity_id)

    return {
        "entity_type": entity_type,
        "entity_id": entity_id,
        "entity": entity,
        "links": links,
    }
