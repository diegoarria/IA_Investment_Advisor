"""
Nuvos Vault, Fase B (Event Intelligence) — reconciliation / indexing.

Two independent mechanisms, because they solve two different problems
that a single timestamp-based job cannot both catch:

1. `reconcile_*()` — forward, keyset-paginated scans over a source table,
   ordered by (timestamp, id), that index rows into `vault_events` via
   `log_vault_event`'s idempotent `dedup_key` upsert. This catches: (a)
   rows from "indexar"-only sources that have no direct-capture call site
   at all today (investment_decisions, the watchlist_add/watchlist_remove
   and "thesis" rows already in investment_graph_events, library_items),
   and (b) rows from direct-capture sources (user_investment_theses,
   user_financial_goals) that WERE supposed to get a vault_events row at
   write time but didn't, because `log_vault_event` failed (see
   vault_events_service.py's module docstring on why that can happen and
   why it's an accepted, non-destructive failure mode — the source row
   itself is always still intact).

2. `prune_deleted_*()` — an existence-check sweep, NOT a timestamp scan.
   A DELETE on a source table does not touch any `updated_at` column and
   creates no new row with a later timestamp to "catch" — it just makes
   the row disappear. No watermark-based forward scan can ever detect
   that on its own; the only reliable way to notice is to periodically
   check whether a row this module already indexed still exists in its
   source table, and remove the `vault_events` row if not. Only wired up
   for sources confirmed (by reading their actual delete endpoints, not
   assumed) to support real deletion: investment_decisions (per-id delete
   AND a full "forget me" wipe — decisions.py), library_items (per-id
   delete — library.py). investment_graph_events and
   user_investment_theses were confirmed to have NO delete code path
   anywhere in the backend (grepped, not assumed) — pruning is correctly
   omitted for those two, not just left out by oversight.

Both mechanisms are read-only toward every source table — this module
never writes to investment_decisions, investment_graph_events,
library_items, user_investment_theses, or user_financial_goals. Each of
those tables' own route/service module remains its one real writer.

Nothing in this file is scheduled or run automatically. Every function
here is meant to be called periodically by a future operational job
(Fase C or later) — actually running one against real user data is a
backfill in substance, and the Vault redesign's standing rule is that any
backfill execution needs its own separate authorization. This phase only
builds and tests the mechanism.

Privacy: every mapper below denormalizes only what a Timeline row needs
to render (a title built from non-sensitive, already-public-to-the-user
fields — a ticker, an enum like action/goal_type, a company name) and
deliberately leaves out free-text fields a user typed that could carry
sensitive reasoning (investment_decisions.notes/thesis, any chat
content). Arthur conversations are not a source here at all — "question"
events and raw chat_history are excluded by construction (the
investment_graph_events reconciliation below only ever selects
event_type IN ('watchlist_add', 'watchlist_remove', 'thesis'), never
'question' or 'market_event').

Late-commit recovery (Fase B.1) and its honest limit: the safety window
plus overlap (see the constants below) recovers any transaction that
commits late by up to roughly _SAFETY_WINDOW_SECONDS + _OVERLAP_SECONDS
after an "earlier" sibling transaction already advanced the watermark
past it. That is NOT an unconditional guarantee for an arbitrarily long
delay (a transaction stuck for minutes under heavy lock contention, for
instance, could still be missed). An unconditional guarantee would need
a periodic FULL re-scan with no watermark at all — structurally the same
cyclical, never-finishing pattern `_prune_source` already uses for
deletions, just re-upserting instead of checking existence. That is a
distinct, larger piece of work than the two findings this phase fixes,
so it is named here as the real backstop for a future phase to build,
not built now.
"""
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional

from app.core.database import get_supabase, run_query
from app.services.vault_events_service import log_vault_event

logger = logging.getLogger(__name__)

# Fase B.1 (Reconciliation Reliability) — see the two findings this fixes
# in docs/NUVOS_VAULT_FASE_B_VALIDACION_FINAL.md §2.
#
# _SAFETY_WINDOW_SECONDS: the watermark never advances past
# `now() - this`. created_at/occurred_at are assigned by Postgres's NOW()
# at transaction START, not by an atomic sequence — under concurrent
# writes, a transaction that started earlier (and so has an OLDER
# timestamp) can commit LATER than one that started after it. If a
# reconcile run only ever saw the newer one and advanced its watermark
# past it, the older, late-committing row would be permanently excluded
# the moment its timestamp falls behind the watermark. This window buys
# time for that to resolve before the watermark ever gets there.
#
# _OVERLAP_SECONDS: the actual recovery mechanism. Every query re-reads
# starting from `watermark - this`, not from the watermark itself, so a
# row whose timestamp already fell at/before an advanced watermark still
# gets re-fetched and re-processed on the next run — safe only because
# log_vault_event's dedup_key upsert makes reprocessing an already-
# indexed row a no-op, never a duplicate.
#
# Important limit, intentionally not hidden: 60s is NOT a guarantee for
# a delay of any length — a transaction stuck for longer than the
# safety window plus overlap could still be missed by this mechanism
# alone. See the module docstring's closing note on the backstop this
# does NOT build.
_SAFETY_WINDOW_SECONDS = 60
_OVERLAP_SECONDS = 10


def _parse_ts(value) -> datetime:
    """Parses a timestamp into a tz-aware UTC datetime for real temporal
    comparison — never falls back to comparing raw strings. A value that
    doesn't parse is a problem the caller must see, not one to paper over
    with a guess at lexical ordering (that was finding #1 of the Fase B
    validation: string comparison of ISO timestamps usually agrees with
    chronological order, but isn't guaranteed to)."""
    if isinstance(value, datetime):
        dt = value
    else:
        try:
            dt = datetime.fromisoformat(str(value))
        except (ValueError, TypeError) as e:
            raise ValueError(f"vault_reconciliation_service: unparseable timestamp {value!r}: {e}") from e
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


# ── Shared watermark/cursor helpers (vault_reconciliation_state) ───────

async def _get_watermark(source_key: str) -> tuple[Optional[str], Optional[str]]:
    db = get_supabase()
    res = await run_query(
        db.table("vault_reconciliation_state").select("last_occurred_at, last_id").eq("source_key", source_key).limit(1)
    )
    if not res.data:
        return None, None
    row = res.data[0]
    return row.get("last_occurred_at"), row.get("last_id")


async def _set_watermark(source_key: str, last_occurred_at: Optional[str], last_id: Optional[str], rows_processed_delta: int) -> None:
    db = get_supabase()
    existing = await run_query(
        db.table("vault_reconciliation_state").select("rows_processed").eq("source_key", source_key).limit(1)
    )
    prior_count = existing.data[0]["rows_processed"] if existing.data else 0
    await run_query(
        db.table("vault_reconciliation_state").upsert({
            "source_key": source_key,
            "last_occurred_at": last_occurred_at,
            "last_id": last_id,
            "rows_processed": prior_count + rows_processed_delta,
        }, on_conflict="source_key")
    )


async def _fetch_forward_batch(db, table: str, ts_field: str, id_field: str, last_ts, last_id, batch_size: int, build_query=None):
    """Two sub-queries, merged, not one combined query with a single
    LIMIT — on purpose. An earlier version queried `ts >= watermark -
    overlap` as a single ORDER BY + LIMIT, which starves forward
    progress whenever more rows land inside the overlap window than fit
    in one batch_size: every call would keep re-returning the same
    earliest rows in that window forever, since LIMIT always takes the
    oldest ones first and nothing ever reaches the newer rows beyond it.
    Keeping the two queries separate means dense writes inside the
    overlap window can never block forward progress on genuinely new rows.

    - `forward`: strict keyset pagination for rows after the watermark
      (unchanged behavior from before Fase B.1, own batch_size budget).
    - `overlap`: a small, separately-bounded re-check of
      [watermark - _OVERLAP_SECONDS, watermark] — recovers a row that
      committed late with a timestamp at/before the watermark (Fase B.1).
      Reprocessing anything found here is a safe no-op via dedup_key.
    """
    def _base_query():
        q = db.table(table).select("*")
        if build_query:
            q = build_query(q)
        return q

    if not last_ts:
        q = _base_query().order(ts_field).order(id_field).limit(batch_size)
        res = await run_query(q)
        rows = res.data or []
        rows.sort(key=lambda r: (_parse_ts(r.get(ts_field)), str(r.get(id_field))))
        return rows

    last_dt = _parse_ts(last_ts)

    forward_q = _base_query().gte(ts_field, last_dt.isoformat()).order(ts_field).order(id_field).limit(batch_size)
    forward_res = await run_query(forward_q)
    forward_rows = [
        r for r in (forward_res.data or [])
        if (_parse_ts(r.get(ts_field)), str(r.get(id_field))) > (last_dt, str(last_id))
    ]

    overlap_floor = last_dt - timedelta(seconds=_OVERLAP_SECONDS)
    overlap_q = (
        _base_query().gte(ts_field, overlap_floor.isoformat()).lte(ts_field, last_dt.isoformat())
        .order(ts_field).order(id_field).limit(batch_size)
    )
    overlap_res = await run_query(overlap_q)
    overlap_rows = overlap_res.data or []

    rows = overlap_rows + forward_rows
    rows.sort(key=lambda r: (_parse_ts(r.get(ts_field)), str(r.get(id_field))))
    return rows


def _advance_watermark(rows: list, ts_field: str, id_field: str, current_last_ts, current_last_id) -> tuple:
    """Picks the new watermark to persist from an already-sorted batch.
    Never moves backward, and never moves past `now() - _SAFETY_WINDOW_SECONDS`
    (Fase B.1 finding #2) — a row newer than that cutoff gets processed
    now (log_vault_event already ran on it in the caller's loop) but
    doesn't get to drag the watermark up to it yet, so it stays inside
    the overlap window of future runs in case an even-older sibling
    transaction is still mid-flight. Returns (ts_to_persist, id_to_persist),
    which may just be (current_last_ts, current_last_id) unchanged if
    nothing in this batch is old enough to be safe yet."""
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=_SAFETY_WINDOW_SECONDS)
    current_dt = _parse_ts(current_last_ts) if current_last_ts else None
    best_dt, best_raw_ts, best_id = current_dt, current_last_ts, current_last_id
    for row in rows:
        row_dt = _parse_ts(row.get(ts_field))
        if row_dt > cutoff:
            continue
        key = (row_dt, str(row.get(id_field)))
        best_key = (best_dt, str(best_id)) if best_dt else None
        if best_key is None or key > best_key:
            best_dt, best_raw_ts, best_id = row_dt, row.get(ts_field), row.get(id_field)
    return best_raw_ts, best_id


# ── 1. investment_decisions → vault_events ("indexar", no capture call site) ─

async def reconcile_investment_decisions(batch_size: int = 200) -> dict:
    db = get_supabase()
    last_ts, last_id = await _get_watermark("investment_decisions")
    rows = await _fetch_forward_batch(db, "investment_decisions", "created_at", "id", last_ts, last_id, batch_size)
    for row in rows:
        if not row.get("user_id") or not row.get("ticker"):
            continue
        action = row.get("action") or "?"
        await log_vault_event(
            row["user_id"],
            event_type="investment_decision_logged",
            title=f"Decisión registrada: {action} {row['ticker']}",
            source_module="decisions",
            entity_type="investment_decision",
            entity_id=row["id"],
            ticker=row["ticker"],
            # Deliberately NOT including row["notes"]/row["thesis"] — free
            # text the user typed, potentially sensitive reasoning. action
            # and trigger are both closed enums, not user-authored text.
            metadata={"action": action, "trigger": row.get("trigger")},
            occurred_at=row.get("created_at"),
            dedup_key=f"investment_decisions:{row['id']}",
        )
    if rows:
        new_ts, new_id = _advance_watermark(rows, "created_at", "id", last_ts, last_id)
        await _set_watermark("investment_decisions", new_ts, new_id, len(rows))
    return {"processed": len(rows)}


async def prune_deleted_investment_decisions(batch_size: int = 200) -> dict:
    return await _prune_source(source_module="decisions", entity_type="investment_decision", source_table="investment_decisions", batch_size=batch_size)


# ── 2. investment_graph_events (watchlist + the historical "thesis" ────
#      screener event) → vault_events. "vault_item_saved" is deliberately
#      excluded here — library_items is indexed directly below instead,
#      so the same real action is never represented twice.

_GRAPH_EVENT_MAP = {
    "watchlist_add":    ("watchlist_added",   "Agregado a Watchlist: {ticker}"),
    "watchlist_remove": ("watchlist_removed", "Removido de Watchlist: {ticker}"),
    # Fase A diagnostic finding: this event fires when a user VIEWS a
    # valuation (screener.py's _log_thesis_event), not when they author a
    # Research Engine thesis — relabeled only here, at the Vault index
    # layer. investment_graph_events.event_type stays "thesis" untouched,
    # so Bitácora/Wrapped/Monthly Report/compute_metrics (its 4 real
    # production consumers) see no change at all.
    "thesis":           ("valuation_viewed",  "Valuación consultada: {ticker}"),
}


async def reconcile_investment_graph_events(batch_size: int = 200) -> dict:
    db = get_supabase()
    last_ts, last_id = await _get_watermark("investment_graph_events")
    rows = await _fetch_forward_batch(
        db, "investment_graph_events", "occurred_at", "id", last_ts, last_id, batch_size,
        build_query=lambda q: q.in_("event_type", list(_GRAPH_EVENT_MAP.keys())),
    )
    for row in rows:
        mapped = _GRAPH_EVENT_MAP.get(row.get("event_type"))
        if not mapped or not row.get("user_id") or not row.get("ticker"):
            continue
        vault_event_type, title_tpl = mapped
        payload = row.get("payload") or {}
        await log_vault_event(
            row["user_id"],
            event_type=vault_event_type,
            title=title_tpl.format(ticker=row["ticker"]),
            source_module="investment_graph",
            entity_type="investment_graph_event",
            entity_id=row["id"],
            ticker=row["ticker"],
            metadata={"name": payload.get("name")} if payload.get("name") else {},
            occurred_at=row.get("occurred_at"),
            dedup_key=f"investment_graph_events:{row['id']}",
        )
    if rows:
        new_ts, new_id = _advance_watermark(rows, "occurred_at", "id", last_ts, last_id)
        await _set_watermark("investment_graph_events", new_ts, new_id, len(rows))
    return {"processed": len(rows)}

# No prune for this source: investment_graph_events has no delete code
# path anywhere in the backend (confirmed by grep, not assumed) — it is
# truly append-only, so a deleted-row-detection sweep would never find
# anything to do.


# ── 3. library_items → vault_events ("indexar", direct source) ─────────

async def reconcile_library_items(batch_size: int = 200) -> dict:
    db = get_supabase()
    last_ts, last_id = await _get_watermark("library_items")
    rows = await _fetch_forward_batch(db, "library_items", "created_at", "id", last_ts, last_id, batch_size)
    for row in rows:
        if not row.get("user_id"):
            continue
        await log_vault_event(
            row["user_id"],
            event_type="vault_item_saved",
            # The item's own title is the whole point of a "saved" Timeline
            # row (same precedent as the existing investment_graph_events
            # vault_item_saved payload in library.py). The item's body is
            # NOT copied here — only its title.
            title=row.get("title") or "(sin título)",
            source_module="library",
            entity_type="library_item",
            entity_id=row["id"],
            ticker=row.get("ticker"),
            metadata={"item_type": row.get("item_type")},
            occurred_at=row.get("created_at"),
            dedup_key=f"library_items:{row['id']}",
        )
    if rows:
        new_ts, new_id = _advance_watermark(rows, "created_at", "id", last_ts, last_id)
        await _set_watermark("library_items", new_ts, new_id, len(rows))
    return {"processed": len(rows)}


async def prune_deleted_library_items(batch_size: int = 200) -> dict:
    return await _prune_source(source_module="library", entity_type="library_item", source_table="library_items", batch_size=batch_size)


# ── 4. user_investment_theses → vault_events (direct-capture source;  ──
#      this reconciler is its backup, not its only path — see
#      create_thesis_version in thesis_engine.py, which already awaits
#      log_vault_event with the exact same dedup_key this function uses,
#      so a row indexed by one path and reprocessed by the other is a
#      safe no-op upsert, never a duplicate Timeline entry).

async def reconcile_user_investment_theses(batch_size: int = 200) -> dict:
    db = get_supabase()
    last_ts, last_id = await _get_watermark("user_investment_theses")
    rows = await _fetch_forward_batch(db, "user_investment_theses", "created_at", "id", last_ts, last_id, batch_size)
    for row in rows:
        if not row.get("user_id") or not row.get("ticker") or not row.get("id"):
            continue
        # Same criterion as create_thesis_version's own is_revision = bool(prior):
        # version is 1 for a brand-new thesis and prior["version"] + 1 for
        # every revision, so version > 1 is exactly equivalent without
        # needing the prior row itself.
        is_revision = (row.get("version") or 1) > 1
        await log_vault_event(
            row["user_id"],
            event_type="thesis_reviewed" if is_revision else "thesis_created",
            title=f"Tesis sobre {row['ticker']}: versión {row.get('version')}",
            source_module="research_engine",
            entity_type="thesis_version",
            entity_id=row["id"],
            ticker=row["ticker"],
            metadata={"version": row.get("version"), "is_revision": is_revision},
            occurred_at=row.get("created_at"),
            dedup_key=f"user_investment_theses:{row['id']}",
        )
    if rows:
        new_ts, new_id = _advance_watermark(rows, "created_at", "id", last_ts, last_id)
        await _set_watermark("user_investment_theses", new_ts, new_id, len(rows))
    return {"processed": len(rows)}

# No prune for this source: user_investment_theses has no delete code
# path anywhere in the backend (confirmed by grep, not assumed) — same
# reasoning already applied to investment_graph_events above.


# ── 5. user_financial_goals → vault_events (direct-capture source;    ──
#      this reconciler is its backup — see add_goal in
#      profile_financial.py, which already awaits log_vault_event with
#      the exact same dedup_key this function uses).

async def reconcile_user_financial_goals(batch_size: int = 200) -> dict:
    db = get_supabase()
    last_ts, last_id = await _get_watermark("user_financial_goals")
    rows = await _fetch_forward_batch(db, "user_financial_goals", "created_at", "id", last_ts, last_id, batch_size)
    for row in rows:
        if not row.get("user_id") or not row.get("id"):
            continue
        goal_type = row.get("goal_type") or "?"
        await log_vault_event(
            row["user_id"],
            event_type="financial_goal_created",
            title=f"Nueva meta financiera: {goal_type}",
            source_module="profile_financial",
            entity_type="goal",
            entity_id=row["id"],
            metadata={"goal_type": goal_type, "is_primary": row.get("is_primary")},
            occurred_at=row.get("created_at"),
            dedup_key=f"user_financial_goals:{row['id']}",
        )
    if rows:
        new_ts, new_id = _advance_watermark(rows, "created_at", "id", last_ts, last_id)
        await _set_watermark("user_financial_goals", new_ts, new_id, len(rows))
    return {"processed": len(rows)}


async def prune_deleted_user_financial_goals(batch_size: int = 200) -> dict:
    return await _prune_source(source_module="profile_financial", entity_type="goal", source_table="user_financial_goals", batch_size=batch_size)


# ── Shared deletion-prune sweep ──────────────────────────────────────────

async def _prune_source(source_module: str, entity_type: str, source_table: str, batch_size: int) -> dict:
    """Cycles through vault_events rows for (source_module, entity_type)
    in bounded batches, checking whether each entity_id still exists in
    source_table. On reaching the end of the cycle, the cursor resets to
    the beginning, so deletions that happen after a row was already swept
    this cycle are still caught on the next full pass — this never
    "finishes" and stops looking, it just keeps circling."""
    db = get_supabase()
    cursor_key = f"{source_table}:prune"
    _, last_id = await _get_watermark(cursor_key)
    q = db.table("vault_events").select("id, entity_id").eq("source_module", source_module).eq("entity_type", entity_type)
    if last_id:
        q = q.gt("id", last_id)
    q = q.order("id").limit(batch_size)
    res = await run_query(q)
    rows = res.data or []
    removed = 0
    for row in rows:
        if not row.get("entity_id"):
            continue
        exists = await run_query(db.table(source_table).select("id").eq("id", row["entity_id"]).limit(1))
        if not exists.data:
            await run_query(db.table("vault_events").delete().eq("id", row["id"]))
            removed += 1
    wrapped = len(rows) < batch_size
    next_cursor = None if wrapped else rows[-1]["id"]
    await _set_watermark(cursor_key, None, next_cursor, 0)
    return {"checked": len(rows), "removed": removed, "wrapped": wrapped}


# ── Single entrypoint, not scheduled anywhere ───────────────────────────

_ALL_SOURCES = (
    ("investment_decisions", reconcile_investment_decisions),
    ("investment_decisions_prune", prune_deleted_investment_decisions),
    ("investment_graph_events", reconcile_investment_graph_events),
    ("library_items", reconcile_library_items),
    ("library_items_prune", prune_deleted_library_items),
    ("user_investment_theses", reconcile_user_investment_theses),
    ("user_financial_goals", reconcile_user_financial_goals),
    ("user_financial_goals_prune", prune_deleted_user_financial_goals),
)


async def reconcile_all() -> dict:
    """Runs every forward reconciliation and every prune sweep once.
    Not called by anything in this phase — a future scheduled job
    (worker.py, same pattern already used for every other periodic job
    in this project) would call this on an interval. Running it here
    manually against real data would be a backfill and needs its own
    authorization.

    D.7.2-I fix: each source is now isolated in its own try/except —
    previously a single try/except wrapped the entire sequential chain,
    so a failure in an early source (e.g. investment_decisions) silently
    aborted every source after it in the same run, never touching
    library_items/graph_events/theses/goals at all that tick. Each
    source now always gets its own chance to run every tick, regardless
    of whether an earlier one raised."""
    results: dict = {}
    for key, fn in _ALL_SOURCES:
        try:
            results[key] = await fn()
        except Exception as e:
            logger.warning("vault_reconciliation_service.reconcile_all: %s failed: %s", key, e)
            results[key] = {"error": str(e)}
    return results
