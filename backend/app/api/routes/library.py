"""Personal Financial Library — the permanent, compounding record of saved
analyses, notes, investment theses, earnings summaries, and uploads.
The switching-cost feature: portable watchlists are cheap, eighteen months
of a user's own saved thinking is not."""

import asyncio
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from typing import Literal, Optional

from datetime import datetime, timezone

from app.api.deps import get_current_user_id
from app.core.database import get_supabase, run_query
from app.services import investment_graph_service as graph_service

router = APIRouter(prefix="/library", tags=["library"])

# Fase 0/1 of the Financial Intelligence Graph (see
# docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE0.md): no new item_type is
# added here. In practice only 'note' has a real writer today (mobile's
# library screen) — the other five are schema headroom with no end-to-end
# UI yet. Diego's explicit Fase 1 condition: don't add a type without a
# full functional implementation. entity_refs (below) is type-agnostic
# infrastructure usable by 'note' right now; new item_types arrive in a
# later phase alongside whatever screen actually produces them.
ITEM_TYPES = ("analysis", "note", "thesis", "earnings_summary", "upload", "bookmark")

_ENTITY_REF_TYPES = ("ticker",)
_TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{0,14}(\.[A-Z0-9-]{1,8})?$")
_MAX_ENTITY_REFS = 10


def _validate_entity_refs(refs: list) -> list[dict]:
    if not isinstance(refs, list):
        raise ValueError("entity_refs debe ser una lista")
    if len(refs) > _MAX_ENTITY_REFS:
        raise ValueError(f"entity_refs admite como máximo {_MAX_ENTITY_REFS} elementos")
    cleaned = []
    seen = set()
    for ref in refs:
        if not isinstance(ref, dict):
            raise ValueError("cada entity_ref debe ser un objeto {type, value}")
        ref_type = ref.get("type")
        value = ref.get("value")
        if ref_type not in _ENTITY_REF_TYPES:
            raise ValueError(f"entity_ref.type debe ser uno de {_ENTITY_REF_TYPES}")
        if not isinstance(value, str) or not _TICKER_RE.match(value.upper()):
            raise ValueError(f"entity_ref.value inválido: {value!r}")
        value = value.upper()
        key = (ref_type, value)
        if key in seen:
            continue
        seen.add(key)
        cleaned.append({"type": ref_type, "value": value})
    return cleaned


# Fase 2A (Financial Intelligence Graph, Vault search/filters): the cap on
# how many of a user's items we ever pull from Postgres before filtering
# in Python. A personal library isn't expected to reach this in practice;
# it exists so a very active user's query still runs in bounded memory
# instead of growing unboundedly. ticker/q filtering happens in Python,
# not pushed into the PostgREST query string — item_type.eq and user_id.eq
# are the only filters sent to the DB, same operators list_items already
# used before this change. Reason: matching a ticker against BOTH the
# primary `ticker` column and the `entity_refs` JSONB array, combined with
# a free-text OR across title/body, needs two independent OR-groups in the
# same request; PostgREST's documented behavior ANDs repeated `or=` query
# params together, but there is no local Postgres reachable in this
# environment to verify that against the real endpoint (see Fase 1's
# validation report) — so this stays as app-level filtering, which is
# correct by construction and testable with the same fake-DB convention
# every other Vault test in this codebase uses, rather than shipping an
# unverified assumption about query-string semantics.
_SEARCH_FETCH_CAP = 500


def _item_matches_ticker(item: dict, ticker: str) -> bool:
    if item.get("ticker") == ticker:
        return True
    return any(r.get("value") == ticker for r in (item.get("entity_refs") or []))


def _item_matches_query(item: dict, q: str) -> bool:
    q = q.lower()
    return q in (item.get("title") or "").lower() or q in (item.get("body") or "").lower()


# ── GET /api/library ───────────────────────────────────────────────────────────
async def _fetch_items(user_id: str, item_type: Optional[str] = None) -> list[dict]:
    db = get_supabase()
    query = (
        db.table("library_items")
        .select("id, item_type, ticker, title, body, source, file_url, metadata, entity_refs, created_at, updated_at")
        .eq("user_id", user_id)
    )
    if item_type:
        query = query.eq("item_type", item_type)
    query = query.order("created_at", desc=True).limit(_SEARCH_FETCH_CAP)
    res = await run_query(query)
    return res.data or []


async def get_items_for_ticker(user_id: str, ticker: str, limit: int = 5, item_type: Optional[str] = None) -> list[dict]:
    """Fase 4B (Arthur Contextual Intelligence) — factored out of
    list_items() so app.services.contextual_retrieval_service can reuse
    the exact same ticker-matching logic (primary `ticker` column OR
    `entity_refs`) instead of re-querying library_items with its own
    filter. Most-recent-first (the underlying query already orders that
    way); never fabricates — [] when the user has nothing for this
    ticker."""
    items = await _fetch_items(user_id, item_type)
    ticker_norm = ticker.upper()
    matched = [it for it in items if _item_matches_ticker(it, ticker_norm)]
    return matched[:limit]


@router.get("")
async def list_items(
    ticker: Optional[str] = None,
    item_type: Optional[str] = None,
    q: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    user_id: str = Depends(get_current_user_id),
):
    items = await _fetch_items(user_id, item_type)

    ticker_norm = ticker.upper() if ticker else None
    if ticker_norm:
        items = [it for it in items if _item_matches_ticker(it, ticker_norm)]
    if q:
        q = q[:160]
        items = [it for it in items if _item_matches_query(it, q)]

    total = len(items)
    limit = max(1, min(limit, 200))
    offset = max(0, offset)
    page = items[offset: offset + limit]
    return {"items": page, "total": total, "limit": limit, "offset": offset}


# ── GET /api/library/facets — filter chips for the Vault UI (Fase 2A) ────────
@router.get("/facets")
async def get_facets(user_id: str = Depends(get_current_user_id)):
    """Distinct tickers and item_types the user actually has, with counts —
    so the Web/Mobile Vault screen can render real filter chips instead of
    a static, decorative list. Computed in Python over the same bounded
    fetch as list_items, for the same reason (see _SEARCH_FETCH_CAP)."""
    db = get_supabase()
    query = (
        db.table("library_items")
        .select("item_type, ticker, entity_refs")
        .eq("user_id", user_id)
        .limit(_SEARCH_FETCH_CAP)
    )
    res = await run_query(query)
    items = res.data or []

    type_counts: dict[str, int] = {}
    ticker_counts: dict[str, int] = {}
    for it in items:
        type_counts[it["item_type"]] = type_counts.get(it["item_type"], 0) + 1
        tickers = set()
        if it.get("ticker"):
            tickers.add(it["ticker"])
        for r in (it.get("entity_refs") or []):
            if r.get("value"):
                tickers.add(r["value"])
        for t in tickers:
            ticker_counts[t] = ticker_counts.get(t, 0) + 1

    return {
        "item_types": [{"value": k, "count": v} for k, v in sorted(type_counts.items(), key=lambda kv: -kv[1])],
        "tickers": [{"value": k, "count": v} for k, v in sorted(ticker_counts.items(), key=lambda kv: -kv[1])],
    }


# ── GET /api/library/{item_id} ────────────────────────────────────────────────
@router.get("/{item_id}")
async def get_item(item_id: str, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    res = await run_query(
        db.table("library_items").select("*").eq("id", item_id).eq("user_id", user_id).limit(1)
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Elemento no encontrado")
    return res.data[0]


# ── POST /api/library ──────────────────────────────────────────────────────────
class LibraryItemCreate(BaseModel):
    item_type: Literal[*ITEM_TYPES]
    title: str = Field(..., min_length=1, max_length=160)
    body: Optional[str] = Field(None, max_length=20000)
    ticker: Optional[str] = Field(None, max_length=12)
    source: Literal["user", "ai"] = "user"
    file_url: Optional[str] = None
    metadata: dict = Field(default_factory=dict)
    entity_refs: list = Field(default_factory=list)

    @field_validator("entity_refs")
    @classmethod
    def _check_entity_refs(cls, v):
        try:
            return _validate_entity_refs(v)
        except ValueError as e:
            raise ValueError(str(e))


@router.post("", status_code=201)
async def save_item(body: LibraryItemCreate, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    res = await run_query(
        db.table("library_items").insert({
            "user_id":     user_id,
            "item_type":   body.item_type,
            "title":       body.title.strip(),
            "body":        body.body,
            "ticker":      body.ticker.upper() if body.ticker else None,
            "source":      body.source,
            "file_url":    body.file_url,
            "metadata":    body.metadata,
            "entity_refs": body.entity_refs,
        })
    )
    item_id = res.data[0]["id"] if res.data else None

    # Fire-and-forget, same pattern as every other graph_service.log_event
    # call site — a logging failure must never break the save itself.
    primary_ticker = body.ticker.upper() if body.ticker else None
    all_tickers = {r["value"] for r in body.entity_refs} | ({primary_ticker} if primary_ticker else set())
    for t in all_tickers:
        asyncio.create_task(
            graph_service.log_event(
                user_id, t, "vault_item_saved",
                payload={"item_id": item_id, "item_type": body.item_type, "title": body.title},
            )
        )

    # Nuvos Vault, D.7.2-II — direct capture of the Vault Timeline's own
    # vault_item_saved event, awaited (not fire-and-forget): distinct from
    # the per-ticker investment_graph_events "vault_item_saved" fired
    # above (that one powers "Tu historia con esta empresa" and is keyed
    # by ticker, not by this item), and from reconcile_library_items,
    # which indexes the same library_items row the same way — both use
    # the identical dedup_key so whichever path runs first, the other is a
    # safe no-op upsert, never a duplicate Timeline entry. Only title is
    # copied, never body (potentially long/private free text).
    if item_id:
        from app.services.vault_events_service import log_vault_event
        await log_vault_event(
            user_id,
            event_type="vault_item_saved",
            title=body.title.strip() or "(sin título)",
            source_module="library",
            entity_type="library_item",
            entity_id=item_id,
            ticker=primary_ticker,
            metadata={"item_type": body.item_type},
            dedup_key=f"library_items:{item_id}",
        )

    return {"id": item_id}


# ── PATCH /api/library/{item_id} — edit a note/thesis ─────────────────────────
class LibraryItemUpdate(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=160)
    body: Optional[str] = Field(None, max_length=20000)
    entity_refs: Optional[list] = None

    @field_validator("entity_refs")
    @classmethod
    def _check_entity_refs(cls, v):
        if v is None:
            return v
        try:
            return _validate_entity_refs(v)
        except ValueError as e:
            raise ValueError(str(e))


@router.patch("/{item_id}")
async def update_item(
    item_id: str,
    patch: LibraryItemUpdate,
    user_id: str = Depends(get_current_user_id),
):
    update = {k: v for k, v in patch.model_dump(exclude_unset=True).items() if v is not None}
    if not update:
        raise HTTPException(status_code=400, detail="No hay campos para actualizar")
    update["updated_at"] = datetime.now(timezone.utc).isoformat()
    db = get_supabase()
    res = await run_query(
        db.table("library_items").update(update).eq("id", item_id).eq("user_id", user_id)
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Elemento no encontrado")
    return {"updated": True}


# ── DELETE /api/library/{item_id} ─────────────────────────────────────────────
@router.delete("/{item_id}")
async def delete_item(item_id: str, user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    res = await run_query(
        db.table("library_items").delete().eq("id", item_id).eq("user_id", user_id)
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Elemento no encontrado")
    return {"deleted": True}
