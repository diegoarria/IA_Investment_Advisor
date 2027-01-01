"""Read-only admin panel — lets an admin (you) look up any user by email and
see their complete profile, portfolio, watchlist, progress, and behavioral
memory in one view. Deliberately NOT a real "log in as" — that would mean
generating a second active session in the same browser, which is exactly
the kind of cross-account data collision that caused accounts to show each
other's data (fixed separately). This is a one-way, read-only snapshot
instead: safer, simpler, and sufficient for support/debugging."""
import asyncio
import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.deps import get_current_user
from app.core.config import settings
from app.core.database import get_supabase, run_query
from app.core.feature_flags import get_ai_status, set_ai_enabled
from app.services import investor_progress_service

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/admin", tags=["admin"])


def _admin_emails() -> set[str]:
    return {e.strip().lower() for e in settings.admin_emails.split(",") if e.strip()}


async def _require_admin(user: dict) -> None:
    if (user.get("email") or "").lower() not in _admin_emails():
        raise HTTPException(status_code=403, detail="No autorizado")


async def _find_user_by_email(email: str, db) -> dict | None:
    try:
        from app.core.database import find_auth_user
        u = await find_auth_user(db, email=email)
        return {"id": u.id, "email": u.email} if u else None
    except Exception as e:
        logger.warning("_find_user_by_email failed: %s", e)
    return None


def _agg_positions(rows: list[dict]) -> list:
    """Same aggregation used across worker.py — a user can have positions
    spread across multiple portfolio rows (premium multi-portfolio)."""
    positions: list = []
    for row in rows:
        raw = row.get("positions", [])
        if isinstance(raw, dict) and "_v" in raw:
            raw = raw.get("positions", [])
        if isinstance(raw, list):
            positions.extend(raw)
    return positions


@router.post("/test-price-alert-why")
async def test_price_alert_why(ticker: str, pct: float = 5.0, user: dict = Depends(get_current_user)):
    """Diagnoses, stage by stage, why the price-mover push keeps saying
    NO_CATALYST instead of a real reason: is Perplexity even configured? Did
    it return anything? Did Finnhub's news return anything? Did we even
    reach the Claude call? Calls the EXACT SAME shared function
    job_portfolio_alerts uses per mover (worker.get_price_alert_why_with_diagnostics),
    so this also emits the identical "Portfolio alerts WHY diagnostic" log
    line in the worker service's logs — letting an admin manually reproduce
    that log output on demand instead of waiting for a real market mover."""
    await _require_admin(user)
    import os
    import worker
    from app.services.notification_engine import send_push
    from app.services.price_alert_service import NO_CATALYST, WHY_CALL_FAILED

    ticker = ticker.upper().strip()
    perplexity_configured = bool(getattr(settings, "perplexity_api_key", "") or os.getenv("PERPLEXITY_API_KEY", ""))

    result = await worker.get_price_alert_why_with_diagnostics(ticker, pct, 100.0)
    final_result = result["why"]
    web_context = result["perplexity_context"]
    news_items = result["finnhub_news"]
    claude_called = bool(web_context or news_items)
    perplexity_error = None
    finnhub_error = None

    # Send the exact real notification (same emoji/ticker/verb/%% format as
    # job_portfolio_alerts) to the calling admin's own account only — never
    # to other users. Distinct category so this never consumes or interferes
    # with that ticker's real "price_mover_{ticker}" dedup slot for the day.
    company = worker._company_name(ticker)
    emoji = worker._move_emoji(ticker, pct)
    verb = "subió" if pct >= 0 else "bajó"
    prefix = f"{emoji} {ticker} {verb} {pct:+.2f}%"
    if final_result in (NO_CATALYST, WHY_CALL_FAILED):
        push_body = f"{prefix} — sin catalizador claro, posible volatilidad de mercado."
    else:
        push_body = f"{prefix} {final_result}."
    push_title = f"{company} (TEST)"
    await send_push(
        user["id"], f"price_mover_test:{ticker}", push_title, push_body,
        {"ticker": ticker, "change_pct": pct, "screen": "watchlist"}, get_supabase(),
    )

    return {
        "ticker": ticker,
        "perplexity_api_key_configured": perplexity_configured,
        "perplexity_web_context_length": len(web_context),
        "perplexity_web_context_preview": web_context[:400],
        "perplexity_error": perplexity_error,
        "finnhub_news_count": len(news_items),
        "finnhub_news_preview": news_items[:3],
        "finnhub_error": finnhub_error,
        "claude_was_called": claude_called,
        "final_result": final_result,
        "is_no_catalyst": final_result == NO_CATALYST,
        "is_call_failure": final_result == WHY_CALL_FAILED,
        "push_title": push_title,
        "push_body": push_body,
    }


@router.post("/clear-price-why-cache")
async def clear_price_why_cache(tickers: str, user: dict = Depends(get_current_user)):
    """Diego, 2026-10-26: the WHY_CALL_FAILED fix (job_portfolio_alerts no
    longer caches a transient failure as a confirmed NO_CATALYST) only
    stops FUTURE poisoning — it does nothing for a `price_why:{ticker}:
    {today_et}` key that was ALREADY written to Redis by a bad run BEFORE
    that fix deployed. Confirmed live: DUOL was moving in the same original
    bad batch as GEV/CLS/SEZL/IREN/BE, so even after the fix shipped, the
    manual diagnostic test (which never reads the cache) found the real
    lawsuit catalyst while the actual push — which DOES read the cache —
    still served the stale NO_CATALYST, because that key was already
    sitting in Redis from before the deploy and the 12h TTL hadn't expired.

    `tickers` is a comma-separated list — purges each one's WHY cache for
    TODAY only. Doesn't resend anything (should_send_price_alert's daily
    dedup already fired), it just means the NEXT time that ticker needs a
    WHY (e.g. for a different user who hasn't been alerted yet today, or
    job_market_crash_alert reusing today's cached WHY) recomputes for real
    instead of reusing the stale answer."""
    await _require_admin(user)
    from app.core.cache import cache_delete
    from app.services.notification_engine import _today_et

    today_et = _today_et()
    cleared = []
    for t in tickers.split(","):
        t = t.strip().upper()
        if not t:
            continue
        cache_delete(f"price_why:{t}:{today_et}")
        cache_delete(f"price_verdict:{t}:{today_et}")
        cleared.append(t)
    logger.warning("Admin clear_price_why_cache: %s (by %s)", cleared, user.get("email"))
    return {"cleared": cleared, "today_et": today_et}


_refresh_task: "asyncio.Task | None" = None


@router.post("/refresh-undervalued-screener")
async def admin_refresh_undervalued_screener(user: dict = Depends(get_current_user)):
    """Forces the weekly "Oportunidades" screener refresh right now, instead
    of waiting for the Sunday 12:05pm ET cron (job_refresh_undervalued_
    screener in worker.py). Useful right after a backend deploy that
    changes what a cached entry looks like.

    Fire-and-forget (Diego, 2026-09-08, real incident): the full scan
    (~930 tickers, real FMP/Finnhub calls, 10-25+ min) used to run AWAITED
    directly inside this request handler — anything that drops the HTTP
    connection before it finishes (a browser tab closed, Railway's own
    proxy timeout, a flaky network) risks the request coroutine getting
    cancelled mid-scan, silently losing the whole run with no error
    logged anywhere. Spawning it as a background asyncio.Task instead
    means it keeps running in the API server process regardless of what
    happens to this HTTP request — the response returns almost instantly,
    and the task's own try/except still logs a loud error if it genuinely
    fails. `_refresh_task` is a simple in-process guard against firing a
    SECOND full scan on top of one already running (a duplicate isn't
    dangerous, just a wasted duplicate FMP/Finnhub/Claude spend) — reset
    automatically once the task finishes, whether it succeeded or raised.

    Cost optimization (see /Users/diegoarria/.claude/plans/cosmic-
    munching-crown.md): candidate blurbs for tickers with new earnings now
    go through the Anthropic Message Batches API, which is NOT synchronous
    either — the screener cache finalizes automatically within ~10 minutes
    of the batch completing (worker.py's job_poll_undervalued_screener_
    batch runs every 10 min) — use /admin/poll-undervalued-screener-batch
    below to check/force that step immediately instead of waiting for the
    next tick."""
    await _require_admin(user)
    global _refresh_task
    if _refresh_task is not None and not _refresh_task.done():
        return {"status": "already_running", "note": "A refresh is already in progress — check back in a few minutes instead of firing another one."}

    from app.services.undervalued_screener_service import refresh_undervalued_screener

    async def _run():
        try:
            await refresh_undervalued_screener()
            logger.info("admin_refresh_undervalued_screener: background refresh completed")
        except Exception as exc:
            logger.error("admin_refresh_undervalued_screener: background refresh failed: %s", exc, exc_info=True)

    _refresh_task = asyncio.create_task(_run())
    return {"status": "started", "note": "Running in the background (10-25+ min for the full ~930-ticker scan) — check /api/market/screener/sector-roster or the worker logs for \"full sector roster refreshed\" to confirm completion, or use /admin/poll-undervalued-screener-batch once the blurb batch itself is what's pending."}


@router.post("/poll-undervalued-screener-batch")
async def admin_poll_undervalued_screener_batch(user: dict = Depends(get_current_user)):
    """Manually checks/finalizes a pending Oportunidades blurb batch right
    now, instead of waiting for worker.py's job_poll_undervalued_screener_
    batch's next 10-minute tick — same function that job calls."""
    await _require_admin(user)
    from app.services.undervalued_screener_service import poll_and_finalize_undervalued_screener_batch
    was_pending = await poll_and_finalize_undervalued_screener_batch()
    return {"status": "ok", "was_pending": was_pending}


@router.get("/undervalued-screener-status")
async def admin_undervalued_screener_status(user: dict = Depends(get_current_user)):
    """Real, immediate answer to "is the refresh done yet?" instead of
    guessing from elapsed time or digging through live logs (Diego,
    2026-09-08: waited a long time with no visibility into whether a
    triggered refresh was still running, stuck, or had silently failed).
    Reports both cached lists' freshness (candidates = positive-MOS only,
    roster = every company, see undervalued_screener_service's module
    docstring for why they're separate caches) plus whether a background
    refresh (see admin_refresh_undervalued_screener) is running right now
    in THIS process — a refresh started from a different backend instance
    (e.g. right after a redeploy replaced the process that started it)
    won't show as running here even if it's still going elsewhere, but its
    cache timestamps below still reflect real progress once it finishes."""
    await _require_admin(user)
    import time
    from app.core.cache import cache_get_with_ts
    from app.services.undervalued_screener_service import CACHE_KEY, FULL_ROSTER_CACHE_KEY

    def _summarize(key: str) -> dict:
        results, ts = cache_get_with_ts(key)
        results = results or []
        age_seconds = (time.time() - ts) if ts else None
        return {"count": len(results), "generated_at": ts or 0, "age_minutes": round(age_seconds / 60, 1) if age_seconds is not None else None}

    return {
        "refresh_running_in_this_process": _refresh_task is not None and not _refresh_task.done(),
        "candidates": _summarize(CACHE_KEY),
        "full_roster": _summarize(FULL_ROSTER_CACHE_KEY),
    }


@router.post("/refresh-macro-calendar")
async def admin_refresh_macro_calendar(user: dict = Depends(get_current_user)):
    """Forces the Watchlist calendar's macro-economic-events data to rebuild
    right now, instead of waiting for the 6am ET daily cron
    (job_refresh_macro_calendar in worker.py)."""
    await _require_admin(user)
    from app.services.macro_calendar_service import refresh_macro_calendar
    count = await refresh_macro_calendar()
    return {"status": "ok", "events_upserted": count}


@router.post("/backfill-macro-event-identity")
async def admin_backfill_macro_event_identity(user: dict = Depends(get_current_user)):
    """ONE-TIME migration trigger (2026-10-04, migration 111) — consolidates
    any pre-existing macro_economic_events rows that duplicated the same
    real release under the old timestamp-based event_id into one row under
    the new stable, period-based identity. Safe to call more than once
    (idempotent — see backfill_stable_event_identity's own docstring).
    Must only be called AFTER migration 111 has been applied."""
    await _require_admin(user)
    from app.services.macro_calendar_service import backfill_stable_event_identity
    result = await backfill_stable_event_identity()
    return {"status": "ok", **result}


_company_valuation_backfill_task: "asyncio.Task | None" = None
_company_valuation_backfill_last_result: dict | None = None


@router.post("/backfill-company-valuations")
async def admin_backfill_company_valuations(
    limit: int = 5, max_tickers_per_minute: float = 2.0, tickers: str | None = None,
    full_snapshot: bool = False, compute_peer_dependent_data: bool = False,
    user: dict = Depends(get_current_user),
):
    """Nuvos Radar structural fix (Phase 3, 2026-10-21): persists a real
    computed valuation for `limit` tickers from the full 927-ticker
    UNIVERSE into company_valuations, via the existing, paced, resumable
    `backfill_universe()` (company_valuation_service.py) — never a 927-
    ticker sweep by default. `limit` defaults to a small, deliberately
    conservative number so this can never accidentally fire the full
    universe without an explicit, informed `limit=927` (or omitted/0 for
    "all") passed by whoever calls it. Resumable by construction
    (refresh_if_needed skips a ticker whose persisted row is already
    current) — calling this again after a partial run or interruption
    only does real work for tickers not yet covered.

    2026-12-03 (Radar 88->100 expansion): optional `tickers` (comma-
    separated, e.g. "CAT,XOM,CVX") targets exactly those tickers instead
    of the first `limit` of UNIVERSE — every one must already be in
    UNIVERSE (screener.py) or it's rejected, same validation discipline
    as everywhere else that touches this table. `full_snapshot=True`
    persists the full rendered ficha (not just the number) — needed for
    a ticker about to back a real Radar journey, same param
    backfill_universe already supports.

    2026-12-04 (INTC Radar coverage gap): `compute_peer_dependent_data`
    (default False, same DLR-273s isolation every other call here keeps)
    — ONLY accepted together with an explicit `tickers=` list, never for
    the default full-UNIVERSE sweep (structurally impossible below: this
    param is passed through to `backfill_universe` only inside the
    `tickers`-branch call). `backfill_universe` itself additionally
    refuses outright above a small ticker-count cap, so this can't turn
    into a mass-sweep peer-enrichment run even via a future copy/paste
    mistake here.

    Fire-and-forget (same real-incident rationale as /admin/refresh-
    undervalued-screener above — a 927-ticker run can take well over an
    hour even paced; an HTTP request/proxy timeout must never cancel it
    mid-sweep). Respects the shared FMP budget's background share
    (app.core.fmp_budget) — paced slowly enough on its own
    (max_tickers_per_minute) that it should rarely even approach that
    share, but the budget is the real backstop regardless. Never calls
    build_company_diagnostic or ai_service — no AI narrative, no Claude
    tokens, for any ticker, ever (see backfill_universe's own docstring)."""
    await _require_admin(user)
    global _company_valuation_backfill_task, _company_valuation_backfill_last_result
    if _company_valuation_backfill_task is not None and not _company_valuation_backfill_task.done():
        return {"status": "already_running", "note": "A backfill is already in progress — check /admin/company-valuations-backfill-status instead of starting another one."}

    from app.api.routes.screener import UNIVERSE
    from app.services.company_valuation_service import backfill_universe

    if compute_peer_dependent_data and not tickers:
        return {
            "status": "rejected",
            "error": "compute_peer_dependent_data=True requires an explicit tickers= list — "
                     "never allowed for the default full-UNIVERSE sweep.",
        }

    universe_tickers = {u["ticker"] for u in UNIVERSE}
    if tickers:
        requested = [t.strip().upper() for t in tickers.split(",") if t.strip()]
        unknown = [t for t in requested if t not in universe_tickers]
        if unknown:
            return {"status": "rejected", "error": f"not in UNIVERSE: {unknown}"}
        target_tickers = requested
        effective_limit = None
    else:
        target_tickers = [u["ticker"] for u in UNIVERSE]
        effective_limit = None if not limit else limit

    async def _run():
        global _company_valuation_backfill_last_result
        try:
            result = await backfill_universe(
                target_tickers, max_tickers_per_minute=max_tickers_per_minute,
                limit=effective_limit, full_snapshot=full_snapshot,
                compute_peer_dependent_data=compute_peer_dependent_data if tickers else False,
            )
            _company_valuation_backfill_last_result = result
            logger.info("admin_backfill_company_valuations: background backfill completed: %s", result)
        except Exception as exc:
            logger.error("admin_backfill_company_valuations: background backfill failed: %s", exc, exc_info=True)

    _company_valuation_backfill_task = asyncio.create_task(_run())
    return {
        "status": "started",
        "target_tickers": target_tickers if tickers else None,
        "universe_size": len(target_tickers),
        "limit": effective_limit or len(target_tickers),
        "max_tickers_per_minute": max_tickers_per_minute,
        "note": "Running in the background — check /admin/company-valuations-backfill-status for progress/coverage.",
    }


@router.get("/company-valuations-backfill-status")
async def admin_company_valuations_backfill_status(user: dict = Depends(get_current_user)):
    """Real, immediate coverage check — how many of the 927 UNIVERSE
    tickers currently have a valid, current persisted valuation, plus
    whether a backfill is running right now in THIS process (same
    same-process caveat as /admin/undervalued-screener-status above)."""
    await _require_admin(user)
    from app.api.routes.screener import UNIVERSE
    from app.core.database import get_supabase, run_query

    db = get_supabase()
    universe_tickers = {u["ticker"] for u in UNIVERSE}
    result = await run_query(
        db.table("company_valuations").select("ticker,validation_status").eq("is_current", True)
    )
    rows = result.data or []
    valid = [r for r in rows if r.get("validation_status") == "valid" and r.get("ticker") in universe_tickers]
    insufficient = [r for r in rows if r.get("validation_status") == "insufficient_data" and r.get("ticker") in universe_tickers]

    return {
        "universe_size": len(universe_tickers),
        "valid_current_rows": len(valid),
        "insufficient_data_current_rows": len(insufficient),
        "coverage_pct": round(len(valid) / len(universe_tickers) * 100, 1) if universe_tickers else 0,
        "backfill_running_in_this_process": _company_valuation_backfill_task is not None and not _company_valuation_backfill_task.done(),
        "last_run_result": _company_valuation_backfill_last_result,
    }


@router.post("/test-market-open")
async def test_market_open(user: dict = Depends(get_current_user)):
    """Fires the REAL market-open data fetch (live Finnhub ^GSPC/^IXIC quotes,
    real portfolio calc) and sends ONE test push to the calling admin's own
    account only — never touches other users. Built to answer a concrete
    question: does this actually pull real index points at request time, or
    silently fall back? The response includes the raw fetched values even if
    push delivery itself has no channel configured, so this is useful purely
    as a diagnostic even without a registered device."""
    await _require_admin(user)
    import worker
    from app.services.notification_engine import send_push

    admin_id = user["id"]
    db = get_supabase()

    idx = await worker._fetch_market_open_indices()
    sp_line, nq_line = worker._market_open_lines(
        idx["sp500_pct"], idx["sp500_points"], idx["nasdaq_pct"], idx["nasdaq_points"]
    )

    port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", admin_id))
    positions = _agg_positions(port_res.data or [])
    portfolio_pct = None
    if positions:
        tickers = {p["ticker"] for p in positions if p.get("ticker")}
        prices = await worker._finnhub_prices_batch(list(tickers))
        portfolio_pct = worker._calc_portfolio_pct(positions, prices)

    if portfolio_pct is not None:
        body = f"{sp_line}\n{nq_line}\n\nTu portafolio: {portfolio_pct:+.2f}% hoy. Entra a ver el detalle."
    elif positions:
        body = f"{sp_line}\n{nq_line}\n\nNo se pudo calcular tu portafolio (precios no disponibles)."
    else:
        body = f"{sp_line}\n{nq_line}\n\nEntra a ver cómo se está comportando tu portafolio."

    profile_res = await run_query(db.table("user_profiles").select("name").eq("user_id", admin_id).limit(1))
    first = ((profile_res.data or [{}])[0].get("name") or "Inversor").split()[0]
    title = f"{first}, el mercado ha abierto 🔔 (TEST)"

    # Distinct category so this test never consumes today's real "market_open"
    # dedup slot — the actual 9:30am job for this same admin still fires normally.
    await send_push(admin_id, "market_open_test", title, body, {"screen": "portfolio"}, db)

    return {
        "used_fallback": idx["used_fallback"],
        "sp500_points": idx["sp500_points"],
        "sp500_pct": idx["sp500_pct"],
        "nasdaq_points": idx["nasdaq_points"],
        "nasdaq_pct": idx["nasdaq_pct"],
        "portfolio_pct": portfolio_pct,
        "title": title,
        "body": body,
    }


@router.get("/users-list")
async def users_list(user: dict = Depends(get_current_user)):
    """Diego, 2026-10-26: "quiero que salgan todos los usuarios de una, el
    plan que tienen, si están pagando, si tienen portafolio importado, si
    reciben notificaciones, cuántas" — one table instead of searching
    emails one at a time. Only ~20 users total, so this fetches
    everything in a handful of queries and aggregates in Python rather
    than adding pagination machinery nothing here needs yet.

    `is_paying` is a DB-only approximation (stripe_customer_id present,
    source isn't manual_comp, and currently entitled per
    is_premium_active) — it does NOT call Stripe live for every row, so a
    subscription that lapsed on Stripe's side without yet flipping
    subscription_tier here could still show as paying. For a definitive
    per-user answer use /admin/stripe-subscription-debug."""
    await _require_admin(user)
    db = get_supabase()

    from app.core.subscription import is_premium_active
    from app.core.database import find_auth_user

    profiles_res, portfolio_res, watchlist_res = await asyncio.gather(
        run_query(
            db.table("user_profiles").select(
                "user_id, name, subscription_tier, subscription_source, stripe_customer_id, "
                "trial_started_at, premium_until, streak_bonus_premium_until, has_broker, "
                "broker_name, has_investments, push_token, created_at"
            )
        ),
        run_query(db.table("user_portfolio").select("user_id, positions")),
        run_query(db.table("watchlist").select("user_id")),
        return_exceptions=True,
    )
    profiles = [] if isinstance(profiles_res, Exception) else (profiles_res.data or [])

    positions_by_user: dict[str, int] = {}
    if not isinstance(portfolio_res, Exception):
        for row in (portfolio_res.data or []):
            uid = row.get("user_id")
            positions_by_user[uid] = positions_by_user.get(uid, 0) + len(_agg_positions([row]))

    watchlist_by_user: dict[str, int] = {}
    if not isinstance(watchlist_res, Exception):
        for row in (watchlist_res.data or []):
            uid = row.get("user_id")
            watchlist_by_user[uid] = watchlist_by_user.get(uid, 0) + 1

    # Paginated via .range(), not a single .limit() call — PostgREST
    # silently caps a single request at 1000 rows (same issue documented
    # on llm_usage_summary below), and this table alone already has ~8000
    # rows in a 30-day window, so a plain select here would have quietly
    # undercounted every user's notification total.
    thirty_days_ago = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    notif_by_user: dict[str, int] = {}
    page_size = 1000
    offset = 0
    while True:
        res = await run_query(
            db.table("notification_log").select("user_id, status")
            .gte("sent_at", thirty_days_ago)
            .range(offset, offset + page_size - 1)
        )
        page = res.data or []
        for row in page:
            if row.get("status") == "sent":
                uid = row.get("user_id")
                notif_by_user[uid] = notif_by_user.get(uid, 0) + 1
        if len(page) < page_size:
            break
        offset += page_size

    # Bulk auth lookup: N individual find_auth_user() calls would be N
    # extra round-trips for something list_users() already returns in one
    # — safe here specifically because there are only ~20 users total,
    # well under GoTrue admin's default page=1/per_page=50 (see
    # find_auth_user's docstring on why that default is NOT safe in
    # general, e.g. for the password-reset lookup paths).
    try:
        auth_users = await asyncio.to_thread(db.auth.admin.list_users)
        email_by_id = {u.id: u.email for u in auth_users}
    except Exception as e:
        logger.warning("users_list: bulk auth lookup failed, falling back to per-user: %s", e)
        email_by_id = {}
        for p in profiles:
            found = await find_auth_user(db, user_id=p["user_id"])
            if found:
                email_by_id[p["user_id"]] = found.email

    rows = []
    for p in profiles:
        uid = p["user_id"]
        tier = p.get("subscription_tier") or "free"
        trial_started = p.get("trial_started_at")
        premium_until = p.get("premium_until")
        streak_until = p.get("streak_bonus_premium_until")
        active = is_premium_active(tier, trial_started, streak_until, premium_until)
        effective_tier = "premium" if active else "free"
        is_trial = effective_tier == "premium" and tier not in ("premium", "pro")
        source = p.get("subscription_source")
        is_paying = bool(
            effective_tier == "premium" and p.get("stripe_customer_id") and source != "manual_comp" and not is_trial
        )
        rows.append({
            "user_id": uid,
            "email": email_by_id.get(uid),
            "name": p.get("name"),
            "raw_tier": tier,
            "effective_tier": effective_tier,
            "is_trial": is_trial,
            "is_paying": is_paying,
            "subscription_source": source,
            "has_stripe_customer": bool(p.get("stripe_customer_id")),
            "premium_until": premium_until,
            "portfolio_positions": positions_by_user.get(uid, 0),
            "portfolio_imported": bool(p.get("has_broker") or p.get("has_investments")),
            "broker_name": p.get("broker_name"),
            "watchlist_count": watchlist_by_user.get(uid, 0),
            "push_enabled": bool(p.get("push_token")),
            "notifications_sent_30d": notif_by_user.get(uid, 0),
            "created_at": p.get("created_at"),
        })

    rows.sort(key=lambda r: r.get("created_at") or "", reverse=True)
    return {"count": len(rows), "users": rows}


@router.get("/user-snapshot")
async def get_user_snapshot(email: str, user: dict = Depends(get_current_user)):
    await _require_admin(user)

    db = get_supabase()
    target = await _find_user_by_email(email, db)
    if not target:
        raise HTTPException(status_code=404, detail="No existe un usuario con ese correo")
    target_id = target["id"]

    profile_res, portfolio_res, watchlist_res = await asyncio.gather(
        run_query(db.table("user_profiles").select("*").eq("user_id", target_id).limit(1)),
        run_query(db.table("user_portfolio").select("positions").eq("user_id", target_id)),
        run_query(db.table("watchlist").select("ticker,name,added_at").eq("user_id", target_id)),
        return_exceptions=True,
    )

    profile = {} if isinstance(profile_res, Exception) or not profile_res.data else profile_res.data[0]
    positions = [] if isinstance(portfolio_res, Exception) else _agg_positions(portfolio_res.data or [])
    watchlist = [] if isinstance(watchlist_res, Exception) else (watchlist_res.data or [])

    try:
        progress = await investor_progress_service.compute_progress_summary(target_id)
    except Exception as e:
        logger.warning("Admin snapshot: progress summary failed for %s: %s", target_id, e)
        progress = {}

    return {
        "user_id": target_id,
        "email": target["email"],
        "profile": profile,
        "positions": positions,
        "watchlist": watchlist,
        "progress": progress,
    }


@router.get("/stripe-subscription-debug")
async def stripe_subscription_debug(email: str, user: dict = Depends(get_current_user)):
    """Diego, 2026-10-26: diagnosing why a real paying user's app showed
    Free — needed to see the actual Stripe subscription object (status,
    current_period_end, cancel_at_period_end) next to what's stored in
    user_profiles, since the Stripe secret key only exists on Railway and
    can't be queried from a local shell. Read-only, admin-only."""
    await _require_admin(user)
    db = get_supabase()
    target = await _find_user_by_email(email, db)
    if not target:
        raise HTTPException(status_code=404, detail="No existe un usuario con ese correo")

    prof_res = await run_query(
        db.table("user_profiles")
        .select("subscription_tier, subscription_source, stripe_customer_id, premium_until, trial_started_at")
        .eq("user_id", target["id"]).maybe_single()
    )
    profile = (prof_res.data if prof_res else None) or {}

    import stripe
    from app.core.config import settings
    if not settings.stripe_secret_key:
        raise HTTPException(status_code=503, detail="Stripe no está configurado en este entorno")
    stripe.api_key = settings.stripe_secret_key

    from app.services.subscription_sync import _customer_ids_for_user
    customer_ids = await _customer_ids_for_user(target["id"], email, profile.get("stripe_customer_id"))

    subs_out = []
    for cid in customer_ids:
        try:
            subs = stripe.Subscription.list(customer=cid, status="all", limit=10)
        except Exception as e:
            subs_out.append({"customer_id": cid, "error": str(e)})
            continue
        for s in subs.get("data") or []:
            subs_out.append({
                "customer_id": cid,
                "subscription_id": s.get("id"),
                "status": s.get("status"),
                "current_period_end": s.get("current_period_end"),
                "cancel_at_period_end": s.get("cancel_at_period_end"),
                "canceled_at": s.get("canceled_at"),
                "latest_invoice": s.get("latest_invoice"),
            })

    return {"profile": profile, "stripe_customer_ids_checked": customer_ids, "subscriptions": subs_out}


# Diego, 2026-10-26: "por diferentes fases de vencimiento... solo estas" —
# a fixed menu, not a free-text date picker, so there's no way to fat-finger
# a typo'd expiration from the admin panel.
MANUAL_PREMIUM_DURATIONS_DAYS = {"none": None, "30d": 30, "60d": 60, "90d": 90, "120d": 120, "1y": 365}


class SetPremiumBody(BaseModel):
    email: str
    enabled: bool
    duration: str = "none"


@router.post("/set-premium")
async def set_premium(body: SetPremiumBody, user: dict = Depends(get_current_user)):
    """Manual Premium on/off for a single user, with no dependency on
    Stripe or any sync job. Diego, 2026-10-26: after this account kept
    flipping back to Free on its own, he wants a single button he
    controls directly — not another automated path that can misfire the
    same way webhooks/sync jobs have before.

    Uses subscription_source='manual_comp' (migration 079) on enable —
    the SAME flag that every downgrade path in billing.py
    (_downgrade_by_customer_id, _safe_to_downgrade_duo_secondary) already
    checks and refuses to touch. So a manually-granted user here is
    immune to the Stripe webhook / duo-revocation bugs that caused the
    original complaint, by construction, not by adding a new check.
    Disabling clears it back to a plain free row.

    `duration` picks premium_until from MANUAL_PREMIUM_DURATIONS_DAYS
    (default "none" = never expires, the original behavior). Expiry is
    enforced by the SAME is_premium_active() check already used for
    Stripe/trial premium — nothing extra needed for this to actually
    cut off access, and the daily trial_reset job (see trial_reset.py)
    already treats any non-active row as free regardless of source."""
    await _require_admin(user)
    if body.duration not in MANUAL_PREMIUM_DURATIONS_DAYS:
        raise HTTPException(status_code=422, detail=f"Duración inválida: {body.duration}")
    db = get_supabase()
    target = await _find_user_by_email(body.email, db)
    if not target:
        raise HTTPException(status_code=404, detail="No existe un usuario con ese correo")

    premium_until = None
    days = MANUAL_PREMIUM_DURATIONS_DAYS[body.duration]
    if body.enabled and days is not None:
        premium_until = (datetime.now(timezone.utc) + timedelta(days=days)).isoformat()

    update = (
        {"subscription_tier": "premium", "subscription_source": "manual_comp", "premium_until": premium_until}
        if body.enabled
        else {"subscription_tier": "free", "subscription_source": None}
    )
    await run_query(db.table("user_profiles").update(update).eq("user_id", target["id"]))
    from app.core.cache import cache_delete
    cache_delete(f"profile:{target['id']}")
    cache_delete(f"sync:all:{target['id']}")
    logger.warning(
        "Admin set_premium: %s -> enabled=%s duration=%s premium_until=%s by %s",
        body.email, body.enabled, body.duration, premium_until, user.get("email"),
    )
    from app.services.subscription_audit import log_subscription_change
    log_subscription_change(
        target["id"], f"admin:{user.get('email')}",
        tier=update["subscription_tier"], source=update.get("subscription_source"),
        premium_until=premium_until,
        reason=f"Manual {'grant' if body.enabled else 'revoke'} ({body.duration})",
    )
    return {"email": body.email, "enabled": body.enabled, "premium_until": premium_until}


@router.post("/resync-subscription")
async def resync_subscription(body: dict, user: dict = Depends(get_current_user)):
    """Diego, 2026-10-26: found via /admin/users-list that it wasn't just
    his own account — at least 2 other real Stripe-paying users had
    subscription_tier='premium' with a premium_until that had already
    passed (both right around the Oct 21-22 Railway security incident,
    which paused this backend's builds/deploys and very likely dropped
    whatever renewal webhook Stripe sent then). Because the raw column
    still read 'premium', GET /billing/status's own self-heal
    (sync_subscription) never triggered for them — that path only fires
    when subscription_tier is already 'free'.

    Reuses subscription_sync.sync_subscription() as-is: it asks Stripe
    directly for this user's real active/trialing subscription and
    repairs tier + premium_until + stripe_customer_id from there. Safe to
    call on anyone — it only ever upgrades, never touches a manual_comp
    grant, and does nothing if Stripe shows no active subscription (that
    case needs a human to look at Stripe, not an automatic downgrade)."""
    await _require_admin(user)
    email = (body.get("email") or "").strip()
    if not email:
        raise HTTPException(status_code=422, detail="Falta el correo")
    db = get_supabase()
    target = await _find_user_by_email(email, db)
    if not target:
        raise HTTPException(status_code=404, detail="No existe un usuario con ese correo")

    from app.services.subscription_sync import sync_subscription
    result = await sync_subscription(db, target["id"], email, actor=f"admin_resync:{user.get('email')}")
    logger.warning("Admin resync_subscription: %s -> %s (by %s)", email, result, user.get("email"))
    return result


@router.get("/subscription-audit-log")
async def subscription_audit_log(email: str | None = None, limit: int = 200, user: dict = Depends(get_current_user)):
    """Diego, 2026-10-26: "quién (tú, Stripe, un cron) cambió el plan de
    cada usuario y cuándo" — reads migration 117's subscription_audit_log,
    written by every tier/source/premium_until write site (see
    app/services/subscription_audit.py). Without `email`, returns the most
    recent `limit` entries across every user; with it, every entry for
    that one account, oldest state changes first so the feed reads as a
    timeline."""
    await _require_admin(user)
    db = get_supabase()

    q = db.table("subscription_audit_log").select("*").order("created_at", desc=not email)
    if email:
        target = await _find_user_by_email(email, db)
        if not target:
            raise HTTPException(status_code=404, detail="No existe un usuario con ese correo")
        q = q.eq("user_id", target["id"])
    q = q.limit(max(1, min(limit, 1000)))
    res = await run_query(q)
    rows = res.data or []

    # Attach emails for the "all users" view — bulk lookup, same reasoning
    # as users_list (small user base, well under GoTrue's default page size).
    email_by_id: dict[str, str | None] = {}
    if not email:
        try:
            auth_users = await asyncio.to_thread(db.auth.admin.list_users)
            email_by_id = {u.id: u.email for u in auth_users}
        except Exception as e:
            logger.warning("subscription_audit_log: bulk auth lookup failed: %s", e)
        for r in rows:
            r["email"] = email_by_id.get(r.get("user_id"))
    else:
        for r in rows:
            r["email"] = email

    return {"count": len(rows), "entries": rows}


@router.get("/system-health")
async def system_health(user: dict = Depends(get_current_user)):
    """Diego, 2026-10-26: "un panel de salud del sistema... en vez de
    enterarte por quejas de usuarios o porque yo lo encuentro buceando en
    Railway." Combines two sources:

    1. notification_log (migration 011) — already records every push
       attempt with status in ('sent','failed','skipped'); this just reads
       today's counts by category instead of adding a parallel log.
    2. system_event_log (migration 118, app/services/system_health.py) —
       NEW: broker sync failures (Plaid/IOL/IBKR Flex) and Arthur fallback/
       total-failure events. Only has data from whenever this deployed
       forward — there's no historical backfill, it's a new log."""
    await _require_admin(user)
    db = get_supabase()
    from datetime import datetime, timedelta, timezone
    today_start = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0).isoformat()

    # Paginated via .range() — same PostgREST 1000-row cap already
    # documented on llm_usage_summary/users_list; today's push volume can
    # plausibly exceed that.
    notif_rows: list[dict] = []
    offset, page_size = 0, 1000
    while True:
        res = await run_query(
            db.table("notification_log").select("category,status")
            .gte("sent_at", today_start).range(offset, offset + page_size - 1)
        )
        page = res.data or []
        notif_rows.extend(page)
        if len(page) < page_size:
            break
        offset += page_size

    notif_by_category: dict[str, dict[str, int]] = {}
    for r in notif_rows:
        cat = r.get("category") or "unknown"
        status = r.get("status") or "sent"
        bucket = notif_by_category.setdefault(cat, {"sent": 0, "failed": 0, "skipped": 0, "delivered": 0})
        bucket[status] = bucket.get(status, 0) + 1
    notif_problems = {
        cat: counts for cat, counts in notif_by_category.items()
        if counts.get("failed") or counts.get("skipped")
    }

    event_res = await run_query(
        db.table("system_event_log").select("*").gte("created_at", today_start)
        .order("created_at", desc=True).limit(500)
    )
    events = event_res.data or []
    events_by_type: dict[str, int] = {}
    for e in events:
        et = e.get("event_type") or "unknown"
        events_by_type[et] = events_by_type.get(et, 0) + 1

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "notifications_today": {
            "total": len(notif_rows),
            "by_category": notif_by_category,
            "categories_with_problems": notif_problems,
        },
        "system_events_today": {
            "total": len(events),
            "by_type": events_by_type,
            "recent": events[:50],
        },
    }


@router.get("/business-overview")
async def business_overview(force_refresh: bool = False, user: dict = Depends(get_current_user)):
    """Diego, 2026-09-14: users/premium/churn/product-usage in one place
    instead of tab-hopping between Supabase, Stripe, and PostHog. See
    app/services/business_overview_service.py for the real logic — this
    route is intentionally thin (auth only)."""
    await _require_admin(user)
    from app.services.business_overview_service import get_business_overview, _degraded_overview
    try:
        return await get_business_overview(force_refresh=force_refresh)
    except Exception as e:  # get_business_overview already never raises; belt and braces
        logger.error("business_overview route failed: %s", e, exc_info=True)
        return _degraded_overview(str(e))


@router.get("/activity-today")
async def activity_today(user: dict = Depends(get_current_user)):
    """Who came in today (signed up / signed in / talked to Arthur), in
    Monterrey time. Never 500s — see business_overview_service.get_activity_today."""
    await _require_admin(user)
    from app.services.business_overview_service import get_activity_today
    return await get_activity_today()


@router.get("/business-overview/history")
async def business_overview_history(days: int = 56, user: dict = Depends(get_current_user)):
    """Daily snapshots (job_snapshot_business_overview, worker.py) for the
    trend charts on /admin/overview — a bare today-only number never says
    whether things are getting better or worse."""
    await _require_admin(user)
    from app.services.business_overview_service import get_business_overview_history
    try:
        return await get_business_overview_history(days=days)
    except Exception as e:
        logger.error("business_overview_history route failed: %s", e, exc_info=True)
        return []


@router.get("/operating-costs")
async def list_operating_costs(user: dict = Depends(get_current_user)):
    """Flat-rate/usage platform costs (FMP, Finnhub, fiscal.ai, Railway,
    Vercel, Twilio, etc.) Diego enters manually — see migration 097 and
    business_overview_service._get_fixed_costs's docstring for why these
    can't be pulled from a billing API like Stripe fees or LLM cost can."""
    await _require_admin(user)
    db = get_supabase()
    res = await run_query(db.table("operating_costs").select("id,name,monthly_usd,notes,updated_at").order("name"))
    return res.data or []


@router.put("/operating-costs")
async def upsert_operating_cost(body: dict, user: dict = Depends(get_current_user)):
    await _require_admin(user)
    name = (body.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="name requerido")
    try:
        monthly_usd = float(body.get("monthly_usd") or 0)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="monthly_usd inválido")
    from datetime import datetime, timezone
    db = get_supabase()
    row = {
        "name": name,
        "monthly_usd": monthly_usd,
        "notes": body.get("notes") or None,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    res = await run_query(db.table("operating_costs").upsert(row, on_conflict="name"))
    from app.core.cache import cache_delete
    cache_delete("admin:business_overview:v1")
    return res.data[0] if res.data else row


@router.delete("/operating-costs/{cost_id}")
async def delete_operating_cost(cost_id: str, user: dict = Depends(get_current_user)):
    await _require_admin(user)
    db = get_supabase()
    await run_query(db.table("operating_costs").delete().eq("id", cost_id))
    from app.core.cache import cache_delete
    cache_delete("admin:business_overview:v1")
    return {"ok": True}


@router.get("/llm-usage")
async def llm_usage_summary(
    user_id: str | None = None,
    days: int = 30,
    user: dict = Depends(get_current_user),
):
    """Cost-optimization recommendation #19: cost per user, aggregated from
    llm_usage_log (#18). Without user_id, returns the top spenders in the
    window — this is what answers "does a Premium user's usage exceed what
    their subscription covers" before it becomes a margin surprise at scale.

    Also returns `unit_economics` (Aug 15 pricing-decision follow-up,
    real-money incident) — average/median REAL LLM cost per active user,
    split Premium vs free, plus `automatic_cost_usd` (rows with no
    user_id — cron jobs like the weekly screener refresh or NIF prewarm,
    a shared platform cost that doesn't belong to any one user's margin).
    This is LLM cost ONLY — real per-user unit economics also needs data-
    provider (FMP/Finnhub/fiscal.ai) and hosting cost, which this table
    doesn't track.

    Also returns `by_endpoint` — cost ranked by FEATURE/code-path (e.g.
    "nif_business_quality", "candidate_blurb"), not by user. This is what
    answers "what in the codebase actually costs the most," which by_user
    alone can't (it collapses every endpoint a user touched into one
    number). Aug 15 follow-up: fetches ALL matching rows via .range()
    pagination, not a single .limit() call — PostgREST silently caps a
    single request at its own server-side max-rows (seen for real: a
    30-day query with >1000 real rows came back reporting exactly 1000,
    silently truncated) — an "exact amount" request deserves an actually
    exact answer, not one quietly cut off by a default nobody set on
    purpose."""
    await _require_admin(user)
    from datetime import datetime, timedelta, timezone
    from app.core.subscription import is_premium_active

    db = get_supabase()
    since = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()

    rows: list[dict] = []
    page_size = 1000
    offset = 0
    while True:
        q = (
            db.table("llm_usage_log")
            .select("user_id,endpoint,model,input_tokens,output_tokens,cache_creation_input_tokens,cache_read_input_tokens,cost_usd")
            .gte("created_at", since)
        )
        if user_id:
            q = q.eq("user_id", user_id)
        res = await run_query(q.range(offset, offset + page_size - 1))
        page = res.data or []
        rows.extend(page)
        if len(page) < page_size:
            break
        offset += page_size

    by_endpoint: dict[str, dict] = {}
    for r in rows:
        ep = r.get("endpoint") or "unknown_endpoint"
        agg = by_endpoint.setdefault(ep, {"endpoint": ep, "cost_usd": 0.0, "calls": 0, "input_tokens": 0, "output_tokens": 0, "models": set()})
        agg["cost_usd"] += float(r.get("cost_usd") or 0)
        agg["calls"] += 1
        agg["input_tokens"] += r.get("input_tokens") or 0
        agg["output_tokens"] += r.get("output_tokens") or 0
        agg["models"].add(r.get("model") or "unknown_model")
    total_cost_all = sum(a["cost_usd"] for a in by_endpoint.values())
    by_endpoint_ranked = sorted(by_endpoint.values(), key=lambda a: a["cost_usd"], reverse=True)
    for a in by_endpoint_ranked:
        a["cost_usd"] = round(a["cost_usd"], 4)
        a["pct_of_total"] = round(a["cost_usd"] / total_cost_all * 100, 1) if total_cost_all else 0.0
        a["models"] = sorted(a["models"])

    by_user: dict[str, dict] = {}
    for r in rows:
        uid = r.get("user_id") or "unknown"
        agg = by_user.setdefault(uid, {"user_id": uid, "cost_usd": 0.0, "calls": 0, "input_tokens": 0, "output_tokens": 0})
        agg["cost_usd"] += float(r.get("cost_usd") or 0)
        agg["calls"] += 1
        agg["input_tokens"] += r.get("input_tokens") or 0
        agg["output_tokens"] += r.get("output_tokens") or 0

    ranked = sorted(by_user.values(), key=lambda a: a["cost_usd"], reverse=True)
    for a in ranked:
        a["cost_usd"] = round(a["cost_usd"], 4)

    unit_economics = None
    if not user_id:
        automatic = by_user.pop("unknown", None)
        real_user_ids = list(by_user.keys())
        by_tier = {
            "premium": {"user_count": 0, "total_cost_usd": 0.0},
            "free": {"user_count": 0, "total_cost_usd": 0.0},
        }
        if real_user_ids:
            profiles_res = await run_query(
                db.table("user_profiles")
                .select("user_id,subscription_tier,trial_started_at,streak_bonus_premium_until")
                .in_("user_id", real_user_ids)
            )
            tier_by_uid = {
                p["user_id"]: is_premium_active(
                    p.get("subscription_tier"), p.get("trial_started_at"), p.get("streak_bonus_premium_until"),
                )
                for p in (profiles_res.data or [])
            }
            for uid, agg in by_user.items():
                tier = "premium" if tier_by_uid.get(uid) else "free"
                by_tier[tier]["user_count"] += 1
                by_tier[tier]["total_cost_usd"] += agg["cost_usd"]

        costs = sorted(agg["cost_usd"] for agg in by_user.values())
        n = len(costs)
        median = (costs[n // 2] if n % 2 else (costs[n // 2 - 1] + costs[n // 2]) / 2) if n else 0.0
        for tier in by_tier.values():
            tier["total_cost_usd"] = round(tier["total_cost_usd"], 4)
            tier["avg_cost_per_user_usd"] = round(tier["total_cost_usd"] / tier["user_count"], 4) if tier["user_count"] else 0.0

        def _pct(sorted_vals: list[float], q: float) -> float:
            if not sorted_vals:
                return 0.0
            idx = min(len(sorted_vals) - 1, max(0, int(round(q * (len(sorted_vals) - 1)))))
            return round(sorted_vals[idx], 4)

        premium_costs = sorted(
            agg["cost_usd"] for uid, agg in by_user.items()
            if tier_by_uid.get(uid)
        ) if real_user_ids else []
        from app.services import cost_guard as _cg
        cache_write = sum(r.get("cache_creation_input_tokens") or 0 for r in rows)
        cache_read = sum(r.get("cache_read_input_tokens") or 0 for r in rows)
        cache_calls = sum(1 for r in rows if (r.get("cache_creation_input_tokens") or 0) or (r.get("cache_read_input_tokens") or 0))
        unit_economics = {
            "note": "LLM cost only — add data-provider (FMP/Finnhub/fiscal.ai) and hosting cost for full unit economics",
            "active_user_count": n,
            "avg_cost_per_active_user_usd": round(sum(costs) / n, 4) if n else 0.0,
            "median_cost_per_active_user_usd": round(median, 4),
            "automatic_cost_usd": round((automatic or {}).get("cost_usd", 0.0), 4),
            "automatic_cost_note": "cron jobs with no user_id (weekly screener refresh, NIF/quick-analysis prewarm) — a shared platform cost, not attributable to one user's margin",
            "by_tier": by_tier,
            # Distribution, not just the mean — the mean hides the heavy tail
            # that decides whether Premium is safe (Sep 2026 COGS work).
            "premium_distribution_usd": {
                "count": len(premium_costs),
                "mean": round(sum(premium_costs) / len(premium_costs), 4) if premium_costs else 0.0,
                "median": _pct(premium_costs, 0.5),
                "p95": _pct(premium_costs, 0.95),
                "p99": _pct(premium_costs, 0.99),
                "max": round(premium_costs[-1], 4) if premium_costs else 0.0,
            },
            "cache": {
                "calls_using_cache": cache_calls,
                "avg_cache_write_tokens_per_cached_call": round(cache_write / cache_calls) if cache_calls else 0,
                "avg_cache_read_tokens_per_cached_call": round(cache_read / cache_calls) if cache_calls else 0,
            },
            "cost_guard_thresholds_usd": _cg.thresholds_usd(),
            "window_note": "distribution is over the requested window (days=), not necessarily a full calendar month",
        }

    return {
        "window_days": days,
        "total_cost_usd": round(sum(a["cost_usd"] for a in ranked), 4),
        "total_calls": len(rows),
        "unit_economics": unit_economics,
        "by_endpoint": by_endpoint_ranked,
        "by_user": ranked if user_id else ranked[:100],
    }


class AiToggleBody(BaseModel):
    enabled: bool
    reason: str | None = None


@router.get("/ai-status")
async def ai_status(user: dict = Depends(get_current_user)):
    """Current state of the AI kill switch (app/core/feature_flags.py) — is
    Arthur/every AI feature enabled or paused, since when, and why. Moved
    here from the retired standalone Nuvos Sentinel monitor's panel — this
    is now the only way to read/flip it, gated on the same admin-email
    check as the rest of this router instead of a shared-secret header."""
    await _require_admin(user)
    return await get_ai_status()


@router.post("/ai-toggle")
async def ai_toggle(body: AiToggleBody, user: dict = Depends(get_current_user)):
    """Flips the AI kill switch. Takes effect within ~10s across every
    backend process (see feature_flags.py's cache TTL), pausing Arthur/
    support/paper-trading analysis/learn debates/screen
    explanations/profile insights with a friendly maintenance message
    instead of reaching the model. Logged to security_events as
    'ai_toggled' for an audit trail."""
    await _require_admin(user)
    await set_ai_enabled(body.enabled, reason=body.reason, actor=user.get("email"))
    return await get_ai_status()


@router.post("/invalidate-diagnostic-cache")
async def invalidate_diagnostic_cache(ticker: str, user: dict = Depends(get_current_user)):
    """2026-12-03 (AXP financialTrends incident): a narrow diagnostic-
    snapshot column update (persist_financial_trends_only) doesn't change
    the persisted row's `id` or `snapshot_schema_version`, so neither of
    company_diagnostic's own staleness checks (identity reconciliation,
    schema-version mismatch) notice it — the Redis-cached full diagnostic
    response keeps serving the pre-update snapshot for up to the 90-day
    TTL. Only reachable with the real production REDIS_URL, which this
    admin-only route (unlike a local script against .env, which has no
    REDIS_URL and silently falls back to an in-memory cache that was
    never the real one) actually has, since it runs inside the deployed
    process. Deletes exactly the 4 company-diagnostic keys and 4 quick-
    analysis keys (es/en × free/premium) for one ticker — nothing else."""
    await _require_admin(user)
    from app.services.company_valuation_service import _invalidate_public_diagnostic_cache
    from app.api.routes.screener import _invalidate_public_quick_analysis_cache
    _invalidate_public_diagnostic_cache(ticker)
    _invalidate_public_quick_analysis_cache(ticker)
    return {"ticker": ticker.upper(), "invalidated": True}


class ResetOnboardingRequest(BaseModel):
    email: str
    confirm: bool = False
    force: bool = False


@router.post("/reset-onboarding")
async def admin_reset_onboarding(payload: ResetOnboardingRequest, user: dict = Depends(get_current_user)):
    """2027-01: lets you (the owner) replay the full 8-step onboarding on
    your own test account as many times as you want, instead of creating a
    new account every time you want to see it from scratch. Clears exactly
    the fields that gate re-entry into the flow — onboarding_completed_at,
    trial_started_at, birth_date, and the onboarding_steps_done/
    onboarding_goal markers inside quiz_answers (see
    frontend/web/src/lib/onboardingProgress.ts for what each of those
    does) — nothing else on the row (portfolio, watchlist, subscription
    tier) is touched.

    Two safety gates on top of admin-only auth: requires confirm=true, and
    refuses any account with a real stripe_customer_id unless force=true
    is also passed, since that almost always means real billing history
    you don't want to disturb."""
    await _require_admin(user)
    if not payload.confirm:
        raise HTTPException(status_code=400, detail="Pasa confirm=true para confirmar el reseteo")
    db = get_supabase()
    target = await _find_user_by_email(payload.email, db)
    if not target:
        raise HTTPException(status_code=404, detail="Usuario no encontrado")
    existing = await run_query(db.table("user_profiles").select("*").eq("user_id", target["id"]))
    if not existing.data:
        raise HTTPException(status_code=404, detail="Ese usuario no tiene perfil todavía")
    row = existing.data[0]
    if row.get("stripe_customer_id") and not payload.force:
        raise HTTPException(
            status_code=400,
            detail="Esta cuenta tiene un stripe_customer_id real — pasa force=true si estás seguro de que es segura de resetear",
        )
    quiz_answers = dict(row.get("quiz_answers") or {})
    quiz_answers.pop("onboarding_steps_done", None)
    quiz_answers.pop("onboarding_goal", None)
    update_data = {
        "onboarding_completed_at": None,
        "trial_started_at": None,
        "birth_date": None,
        "quiz_answers": quiz_answers,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    await run_query(db.table("user_profiles").update(update_data).eq("user_id", target["id"]))
    from app.core.cache import cache_delete
    cache_delete(f"profile:{target['id']}")
    cache_delete(f"sync:all:{target['id']}")
    logger.info(
        "admin_reset_onboarding: reset by admin=%s for email=%s user_id=%s",
        user.get("email"), payload.email, target["id"],
    )
    return {"ok": True, "user_id": target["id"], "reset_fields": sorted(update_data.keys())}
