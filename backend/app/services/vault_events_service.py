"""
Nuvos Vault — vault_events (migration 135) and the library_items
favorites/archiving/search additions (migration 136). Vault redesign,
Fase A (Data Foundation).

vault_events is an ACTIVITY INDEX, not a source of truth: every row
points back at a real record elsewhere (library_items, vault_links,
user_investment_theses, investment_decisions, investment_graph_events,
...) via entity_type/entity_id. This module only logs/reads the index
itself — it does not resolve entity_id into the original record's full
content. Any future reader that does resolve entity_id MUST re-verify
ownership against that original table before returning its content,
exactly like vault_links_service._resolve_target does — never trust
that entity_id is still owned by this row's user_id just because it was
true at write time (that is precisely the class of bug the Fase 5.1B
vault_links audit found and this project's Fase A fixed).

Reliability (explicit Fase A requirement — no pure fire-and-forget):
log_vault_event() is a normal `await`ed coroutine, not something callers
wrap in `asyncio.create_task()`. A caller that logs an event awaits this
function as the last step of its own request, so the write is attempted
synchronously within that request's lifetime rather than being handed to
a detached task that can be silently dropped if the event loop tears
down or the request finishes first. Internally, log_vault_event never
raises — a logging failure must never break the primary action it is
attached to — but the failure is now visible (logged at warning level)
within the very request that triggered it, not lost in an orphaned task.

Idempotency: dedup_key is optional per-caller, but when a caller supplies
one, the write is an upsert keyed on (user_id, dedup_key) — a retried
call (e.g. a caller's own retry-on-timeout logic) never creates a
duplicate Timeline row.

Reconciliation: because vault_events is an index over data that already
exists durably in its own source table, a write that fails outright
(logged and swallowed) is not permanent data loss — the source event
still exists in its own table. Recovering a missed index row is a
backfill over that source table, exactly like any other reindex; this
module deliberately does not add a queue/retry-worker, since the source
tables themselves are the recovery mechanism. Any actual backfill run
requires its own separate authorization (per the Fase A authorization) —
this module only logs new events and reads existing ones.
"""
import logging
from datetime import datetime, timezone
from typing import Optional

from app.core.database import get_supabase, run_query

logger = logging.getLogger(__name__)


async def log_vault_event(
    user_id: str,
    event_type: str,
    title: str,
    source_module: str,
    description: Optional[str] = None,
    entity_type: Optional[str] = None,
    entity_id: Optional[str] = None,
    ticker: Optional[str] = None,
    metadata: Optional[dict] = None,
    occurred_at: Optional[datetime | str] = None,
    dedup_key: Optional[str] = None,
) -> None:
    """Await this directly at the end of the caller's own action — do not
    wrap it in asyncio.create_task(). Never raises.

    occurred_at accepts either a datetime (direct-capture call sites,
    logging "now") or an ISO string (reconciliation call sites in
    vault_reconciliation_service.py, which pass a source row's own
    already-serialized timestamp straight through — the real occurred_at
    of a reconciled event is when the ORIGINAL action happened, not when
    the reconciliation sweep happened to run)."""
    if not user_id or not event_type or not title or not source_module:
        logger.warning("log_vault_event: missing required field, skipped (type=%s, module=%s)", event_type, source_module)
        return
    if occurred_at is None:
        occurred_at_iso = datetime.now(timezone.utc).isoformat()
    elif isinstance(occurred_at, str):
        occurred_at_iso = occurred_at
    else:
        occurred_at_iso = occurred_at.isoformat()
    row = {
        "user_id": user_id,
        "event_type": event_type,
        "title": title,
        "description": description,
        "source_module": source_module,
        "entity_type": entity_type,
        "entity_id": entity_id,
        "ticker": ticker.upper() if ticker else None,
        "metadata": metadata or {},
        "occurred_at": occurred_at_iso,
        "dedup_key": dedup_key,
    }
    try:
        db = get_supabase()
        if dedup_key:
            await run_query(
                db.table("vault_events").upsert(row, on_conflict="user_id,dedup_key")
            )
        else:
            await run_query(db.table("vault_events").insert(row))
    except Exception as e:
        logger.warning("log_vault_event failed (%s/%s/%s): %s", user_id, event_type, source_module, e)


async def list_vault_events(
    user_id: str,
    ticker: Optional[str] = None,
    event_type: Optional[str] = None,
    entity_type: Optional[str] = None,
    limit: int = 50,
    before: Optional[str] = None,
) -> list[dict]:
    """Every query is scoped to user_id — the Timeline never reads another
    user's rows. This function returns the index rows as stored (title/
    description/metadata already denormalized at write time); it does not
    resolve entity_id into the original record, so there is no further
    ownership re-check needed here."""
    if not user_id:
        return []
    db = get_supabase()
    q = db.table("vault_events").select("*").eq("user_id", user_id)
    if ticker:
        q = q.eq("ticker", ticker.upper())
    if event_type:
        q = q.eq("event_type", event_type)
    if entity_type:
        q = q.eq("entity_type", entity_type)
    if before:
        q = q.lt("occurred_at", before)
    res = await run_query(q.order("occurred_at", desc=True).limit(limit))
    return res.data or []


async def list_vault_events_page(
    user_id: str,
    ticker: Optional[str] = None,
    event_type: Optional[str] = None,
    entity_type: Optional[str] = None,
    limit: int = 50,
    before: Optional[str] = None,
) -> tuple[list[dict], Optional[str]]:
    """Fase C — stable keyset pagination for the Vault Timeline, following
    the same `before`/`next_cursor` idiom as investment_graph_service's
    get_global_timeline, but over a COMPOUND key (occurred_at, id) rather
    than occurred_at alone. occurred_at alone is not enough here: Fase B/
    B.1's reconciliation can legitimately upsert several rows with the
    exact same occurred_at (e.g. a batch of events reconciled in one
    sweep, or simply several real actions in the same second), and a plain
    `occurred_at < before` cursor would skip or re-show rows whenever a
    page boundary falls inside such a tie. `before` is this function's
    own previously-returned next_cursor ("<occurred_at>|<id>"), opaque to
    callers — never construct one by hand. A bare ISO string (no "|") is
    also accepted for forward compatibility, treated as the tie-break-free
    case. Returns (page, next_cursor); next_cursor is None once there is
    nothing left to page to. list_vault_events (above) is unchanged and
    kept for simple non-paginated reads (e.g. Overview's small "recent
    activity" slice) — this is a separate function, not a breaking change
    to that one, since list_vault_events already has test coverage
    assuming its current plain-list return shape."""
    if not user_id:
        return [], None
    db = get_supabase()
    q = db.table("vault_events").select("*").eq("user_id", user_id)
    if ticker:
        q = q.eq("ticker", ticker.upper())
    if event_type:
        q = q.eq("event_type", event_type)
    if entity_type:
        q = q.eq("entity_type", entity_type)
    if before:
        ts, sep, bid = before.partition("|")
        if sep and bid:
            q = q.or_(f"occurred_at.lt.{ts},and(occurred_at.eq.{ts},id.lt.{bid})")
        else:
            q = q.lt("occurred_at", ts)
    res = await run_query(q.order("occurred_at", desc=True).order("id", desc=True).limit(limit))
    rows = res.data or []
    next_cursor = f"{rows[-1]['occurred_at']}|{rows[-1]['id']}" if len(rows) == limit else None
    return rows, next_cursor


async def _owns_library_item(db, user_id: str, item_id: str) -> bool:
    res = await run_query(
        db.table("library_items").select("id").eq("id", item_id).eq("user_id", user_id).limit(1)
    )
    return bool(res.data)


async def toggle_favorite(user_id: str, item_id: str, is_favorite: bool) -> bool:
    """Returns False (no-op) if the item doesn't exist or isn't owned by
    user_id — never updates a row by id alone."""
    db = get_supabase()
    if not await _owns_library_item(db, user_id, item_id):
        return False
    await run_query(
        db.table("library_items")
        .update({"is_favorite": is_favorite, "updated_at": datetime.now(timezone.utc).isoformat()})
        .eq("id", item_id).eq("user_id", user_id)
    )
    return True


async def set_archived(user_id: str, item_id: str, archived: bool) -> bool:
    """archived=True sets archived_at to now; False clears it (unarchive).
    Soft and reversible — the item's own row, links, and any vault_events
    that reference it are untouched either way."""
    db = get_supabase()
    if not await _owns_library_item(db, user_id, item_id):
        return False
    archived_at = datetime.now(timezone.utc).isoformat() if archived else None
    await run_query(
        db.table("library_items")
        .update({"archived_at": archived_at, "updated_at": datetime.now(timezone.utc).isoformat()})
        .eq("id", item_id).eq("user_id", user_id)
    )
    return True


async def search_library_items(
    user_id: str,
    query: str,
    include_archived: bool = False,
    limit: int = 50,
) -> list[dict]:
    """Real indexed full-text search over title+body via search_vector
    (migration 136), replacing library.py's previous in-memory substring
    scan. web_search mode accepts plain natural-language queries (quotes,
    "-word" exclusion, etc.) the way a user would actually type them."""
    if not user_id or not query or not query.strip():
        return []
    db = get_supabase()
    q = (
        db.table("library_items")
        .select("*")
        .eq("user_id", user_id)
        .text_search("search_vector", query.strip(), options={"type": "web_search", "config": "spanish"})
    )
    if not include_archived:
        q = q.is_("archived_at", "null")
    res = await run_query(q.order("created_at", desc=True).limit(limit))
    return res.data or []
