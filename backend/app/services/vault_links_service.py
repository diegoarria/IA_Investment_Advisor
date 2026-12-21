"""vault_links — narrow-scope relations for Nuvos Vault (Fase 1 of the
Financial Intelligence Graph). See migration 133 for why this is not a
generic graph-edge table: only two relation targets have real content to
point at today (a specific version of a personal thesis, or a financial
goal) — a multi-ticker comparison target is deferred until comparison
content actually exists (ETF Intelligence has no persistence at all yet).

RLS on vault_links only guarantees `user_id = auth.uid()` on the link row
itself — it does not and cannot guarantee that `to_ref` actually belongs
to that same user, because to_ref is a bare TEXT value (it has to be,
since it points at two different tables depending on to_type), not a
foreign key. Ownership of the target is verified here, in application
code, before any insert.
"""
import uuid
from typing import Optional

from fastapi import HTTPException

from app.core.database import get_supabase, run_query

TO_TYPES = ("thesis_version", "goal")

_TARGET_TABLE = {
    "thesis_version": "user_investment_theses",
    "goal": "user_financial_goals",
}

# Fase 2D (Financial Intelligence Graph, Vault relations UI) — the minimal
# fields each target table exposes to resolve a link into something a UI
# can render ("Tesis vX" / a goal's label) without a second round-trip per
# screen. Not `select("*")`: callers displaying a link never need the
# target's full row, and this keeps the resolve queries small and stable
# against future columns on either table.
_TARGET_SUMMARY_FIELDS = {
    "thesis_version": "id, ticker, version, thesis_summary, is_current",
    "goal": "id, goal_type, label, target_usd",
}


def _is_uuid(value: str) -> bool:
    try:
        uuid.UUID(str(value))
        return True
    except (ValueError, AttributeError, TypeError):
        return False


async def _owns_library_item(user_id: str, item_id: str) -> bool:
    db = get_supabase()
    res = await run_query(
        db.table("library_items").select("id").eq("id", item_id).eq("user_id", user_id).limit(1)
    )
    return bool(res.data)


async def _owns_target(user_id: str, to_type: str, to_ref: str) -> bool:
    table = _TARGET_TABLE[to_type]
    db = get_supabase()
    res = await run_query(
        db.table(table).select("id").eq("id", to_ref).eq("user_id", user_id).limit(1)
    )
    return bool(res.data)


async def create_link(user_id: str, from_item_id: str, to_type: str, to_ref: str) -> dict:
    if to_type not in TO_TYPES:
        raise HTTPException(status_code=400, detail=f"to_type debe ser uno de {TO_TYPES}")
    if not _is_uuid(from_item_id):
        raise HTTPException(status_code=400, detail="from_item_id inválido")
    if not _is_uuid(to_ref):
        raise HTTPException(status_code=400, detail="to_ref inválido")

    if not await _owns_library_item(user_id, from_item_id):
        raise HTTPException(status_code=404, detail="Elemento de biblioteca no encontrado")
    if not await _owns_target(user_id, to_type, to_ref):
        raise HTTPException(status_code=404, detail="Destino del vínculo no encontrado")

    db = get_supabase()
    # Pre-check instead of relying solely on the UNIQUE constraint: a
    # Supabase client surfaces a unique-violation as a generic exception,
    # not a typed one, so catching it reliably across client versions is
    # fragile. An existing-row check is one extra read but a clean 200.
    existing = await run_query(
        db.table("vault_links")
        .select("id")
        .eq("user_id", user_id)
        .eq("from_item_id", from_item_id)
        .eq("to_type", to_type)
        .eq("to_ref", to_ref)
        .limit(1)
    )
    if existing.data:
        return existing.data[0]

    res = await run_query(
        db.table("vault_links").insert({
            "user_id": user_id,
            "from_item_id": from_item_id,
            "to_type": to_type,
            "to_ref": to_ref,
        })
    )
    if not res.data:
        raise HTTPException(status_code=500, detail="No se pudo crear el vínculo")
    return res.data[0]


async def _resolve_target(to_type: str, to_ref: str) -> Optional[dict]:
    """Best-effort: a dangling to_ref (target since deleted) resolves to
    None rather than raising — the link row itself is still real and the
    caller should still be able to delete it even if its target is gone."""
    db = get_supabase()
    res = await run_query(
        db.table(_TARGET_TABLE[to_type]).select(_TARGET_SUMMARY_FIELDS[to_type]).eq("id", to_ref).limit(1)
    )
    return res.data[0] if res.data else None


async def list_links_for_item(user_id: str, from_item_id: str) -> list[dict]:
    db = get_supabase()
    res = await run_query(
        db.table("vault_links")
        .select("id, to_type, to_ref, created_at")
        .eq("user_id", user_id)
        .eq("from_item_id", from_item_id)
        .order("created_at", desc=True)
    )
    links = res.data or []
    for link in links:
        link["target"] = await _resolve_target(link["to_type"], link["to_ref"])
    return links


async def list_links_for_target(user_id: str, to_type: str, to_ref: str) -> list[dict]:
    """Reverse lookup — every one of THIS user's own library items linked
    to a given thesis version or goal. Powers Portfolio/Radar/Journal
    surfacing "N notas vinculadas a esta tesis" without a new table: the
    `user_id` filter on vault_links already scopes this to the caller's
    own links, so (unlike create_link) no separate ownership check of
    to_ref is needed here — there is nothing cross-user to leak."""
    if to_type not in TO_TYPES:
        raise HTTPException(status_code=400, detail=f"to_type debe ser uno de {TO_TYPES}")
    if not _is_uuid(to_ref):
        raise HTTPException(status_code=400, detail="to_ref inválido")

    db = get_supabase()
    res = await run_query(
        db.table("vault_links")
        .select("id, from_item_id, created_at")
        .eq("user_id", user_id)
        .eq("to_type", to_type)
        .eq("to_ref", to_ref)
        .order("created_at", desc=True)
    )
    links = res.data or []
    for link in links:
        item_res = await run_query(
            db.table("library_items").select("id, title, item_type, ticker").eq("id", link["from_item_id"]).limit(1)
        )
        link["item"] = item_res.data[0] if item_res.data else None
    return links


async def delete_link(user_id: str, link_id: str) -> bool:
    db = get_supabase()
    res = await run_query(
        db.table("vault_links").delete().eq("id", link_id).eq("user_id", user_id)
    )
    return bool(res.data)
