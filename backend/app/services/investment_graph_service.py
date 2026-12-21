"""
Investment Graph — the append-only event log behind "Tu Bitácora" (Mi Perfil)
and "Tu historia con esta empresa" (stock detail). Every question asked about
a ticker, every valuation thesis viewed, every watchlist change, and every
market event that intersects a user's holdings/watchlist gets logged here,
tagged by ticker and time — so a user can come back in ten years and see
exactly how their thinking about a company evolved.

investment_decisions (migration 007, the decision diary powering Personal
Investment Memory) stays a separate table — get_company_timeline() and
get_global_timeline() merge both at read time instead of duplicating rows.

Logging is always best-effort: a failure here must never break the chat
response, the valuation screen, or a watchlist edit it's attached to.
"""
import asyncio
import logging
from datetime import datetime, timezone

from app.core.database import get_supabase, run_query

logger = logging.getLogger(__name__)

EVENT_TYPES = (
    "question", "thesis", "watchlist_add", "watchlist_remove", "market_event",
    # Nuvos Vault, Fase 1 (Financial Intelligence Graph) — a saved library
    # item that carries a ticker (via the primary `ticker` column or
    # entity_refs) shows up on that company's timeline the same way a
    # thesis view or a watchlist change already does.
    "vault_item_saved",
)


async def log_event(
    user_id: str,
    ticker: str,
    event_type: str,
    payload: dict | None = None,
    parent_event_id: str | None = None,
) -> None:
    """Fire-and-forget — every call site wraps this in asyncio.create_task
    (or an equivalent best-effort pattern) so a logging failure can never
    surface to the user."""
    if not ticker or event_type not in EVENT_TYPES:
        return
    try:
        db = get_supabase()
        await run_query(
            db.table("investment_graph_events").insert({
                "user_id": user_id,
                "ticker": ticker.upper(),
                "event_type": event_type,
                "payload": payload or {},
                "parent_event_id": parent_event_id,
                "occurred_at": datetime.now(timezone.utc).isoformat(),
            })
        )
    except Exception as e:
        logger.warning("investment_graph_service.log_event failed (%s/%s): %s", user_id, ticker, e)


async def find_latest_thesis_event_id(user_id: str, ticker: str) -> str | None:
    """Used to chain a new thesis to the previous one for the same ticker
    (parent_event_id), so opinion-reversal detection has a real edge to
    walk instead of just a flat list sorted by time."""
    try:
        db = get_supabase()
        res = await run_query(
            db.table("investment_graph_events")
            .select("id")
            .eq("user_id", user_id).eq("ticker", ticker.upper()).eq("event_type", "thesis")
            .order("occurred_at", desc=True)
            .limit(1)
        )
        return res.data[0]["id"] if res.data else None
    except Exception:
        return None


def _decision_to_event(d: dict) -> dict:
    """Normalizes an investment_decisions row into the same shape as a graph
    event, so the two sources can be merged and sorted together."""
    return {
        "id": d.get("id"),
        "ticker": d.get("ticker"),
        "event_type": "decision",
        "payload": {
            "action": d.get("action"),
            "trigger": d.get("trigger"),
            "notes": d.get("notes"),
            "price_at_action": d.get("price_at_action"),
            "portfolio_value_at_action": d.get("portfolio_value_at_action"),
        },
        "occurred_at": d.get("created_at"),
    }


async def _fetch_decisions(user_id: str, ticker: str | None, limit: int, before: str | None = None) -> list[dict]:
    db = get_supabase()
    q = db.table("investment_decisions").select("*").eq("user_id", user_id)
    if ticker:
        q = q.eq("ticker", ticker.upper())
    if before:
        q = q.lt("created_at", before)
    res = await run_query(q.order("created_at", desc=True).limit(limit))
    return [_decision_to_event(d) for d in (res.data or [])]


async def _fetch_graph_events(user_id: str, ticker: str | None, limit: int, before: str | None = None) -> list[dict]:
    db = get_supabase()
    q = db.table("investment_graph_events").select("*").eq("user_id", user_id)
    if ticker:
        q = q.eq("ticker", ticker.upper())
    if before:
        q = q.lt("occurred_at", before)
    res = await run_query(q.order("occurred_at", desc=True).limit(limit))
    return res.data or []


async def get_company_timeline(user_id: str, ticker: str, limit: int = 100, before: str | None = None) -> tuple[list[dict], str | None]:
    """Merged, time-sorted feed for a single ticker — this is what powers
    the 'Tu historia con esta empresa' tab on the stock detail page.

    Diego, 2026-09-08 (pre-launch audit, P2): this used to be a flat
    `limit=100` with no way to page past it — a long-tenured user with
    more than 100 logged events permanently lost access to their older
    history, directly undercutting the feature's own promise ("vuelve en
    diez años y ve cómo evolucionó tu pensamiento"). `before` is a
    keyset cursor (an ISO timestamp — pass the previous page's
    next_cursor to fetch the page before it), not an offset, so results
    stay correct even as new events keep getting logged between page
    fetches. Returns (page, next_cursor) — next_cursor is None once
    there's nothing more to page to."""
    events, decisions = (
        await _fetch_graph_events(user_id, ticker, limit, before),
        await _fetch_decisions(user_id, ticker, limit, before),
    )
    combined = events + decisions
    combined.sort(key=lambda e: e.get("occurred_at") or "", reverse=True)
    page = combined[:limit]
    # Heuristic has-more: if EITHER source returned a full page, there may
    # be more beyond what fit in this merged/sorted/truncated page — errs
    # toward "yes, try one more page" rather than silently dropping real
    # history (a harmless empty extra fetch is a fine trade for that).
    has_more = len(events) == limit or len(decisions) == limit
    next_cursor = page[-1].get("occurred_at") if page and has_more else None
    return page, next_cursor


async def get_global_timeline(user_id: str, limit: int = 100, before: str | None = None) -> tuple[list[dict], str | None]:
    """Cross-company feed — the same data with no ticker filter, this is
    what powers 'Tu Bitácora' in Mi Perfil. See get_company_timeline's
    docstring for the pagination/cursor rationale."""
    events, decisions = (
        await _fetch_graph_events(user_id, None, limit, before),
        await _fetch_decisions(user_id, None, limit, before),
    )
    combined = events + decisions
    combined.sort(key=lambda e: e.get("occurred_at") or "", reverse=True)
    page = combined[:limit]
    has_more = len(events) == limit or len(decisions) == limit
    next_cursor = page[-1].get("occurred_at") if page and has_more else None
    return page, next_cursor


async def get_then_now(user_id: str, ticker: str) -> dict | None:
    """'Entonces vs. ahora' comparison for one ticker — the Bitácora's
    highest-leverage view: how did your real, logged thinking about this
    company change? Two cases, both derived only from real logged data,
    never a fabricated quote or invented detail:

    1. Two or more thesis views exist for this ticker -> compare the
       earliest and the latest. Flags a reversal if margin_of_safety_pct
       flipped sign (same rule as compute_metrics' opinion_reversals).
    2. Only one thesis view exists, but a buy/sell decision happened after
       it with no updated thesis in between -> flags that the user acted
       without registering a new view of their own reasoning. This is
       never framed as "you doubled your position" or similar, since
       investment_decisions doesn't carry a share-count delta — only what's
       actually there (that a decision happened, and when).

    Returns None when there's nothing real to compare (no thesis at all,
    or a single thesis never acted on since)."""
    ticker = ticker.upper()
    events = await _fetch_graph_events(user_id, ticker, limit=200)
    decisions = await _fetch_decisions(user_id, ticker, limit=200)
    theses = sorted(
        (e for e in events if e["event_type"] == "thesis"),
        key=lambda e: e.get("occurred_at") or "",
    )
    if not theses:
        return None

    then = theses[0]
    now_node: dict | None = None
    reversal_detected = False
    reversal_reason: str | None = None

    if len(theses) >= 2:
        now_node = theses[-1]
        then_mos = (then.get("payload") or {}).get("margin_of_safety_pct")
        now_mos = (now_node.get("payload") or {}).get("margin_of_safety_pct")
        if then_mos is not None and now_mos is not None and (then_mos > 0) != (now_mos > 0):
            reversal_detected = True
            reversal_reason = "sign_flip"
    else:
        later_decisions = sorted(
            (d for d in decisions if (d.get("occurred_at") or "") > (then.get("occurred_at") or "")),
            key=lambda d: d.get("occurred_at") or "",
        )
        if later_decisions:
            now_node = later_decisions[-1]
            reversal_detected = True
            reversal_reason = "decision_without_new_thesis"

    if now_node is None:
        return None

    days_holding = None
    buys = sorted(
        d["occurred_at"] for d in decisions
        if (d.get("payload") or {}).get("action") == "buy" and d.get("occurred_at")
    )
    if buys:
        try:
            first_buy = datetime.fromisoformat(buys[0].replace("Z", "+00:00"))
            days_holding = (datetime.now(timezone.utc) - first_buy).days
        except Exception:
            pass

    return {
        "ticker": ticker,
        "then": then,
        "now": now_node,
        "reversal_detected": reversal_detected,
        "reversal_reason": reversal_reason,
        "days_holding": days_holding,
    }


async def compute_metrics(user_id: str, price_lookup: dict[str, float] | None = None) -> dict:
    """The 6 metrics from the design doc. Deliberately simple, honest
    heuristics for v1 — not a full backtesting engine. Every number here is
    derived directly from real logged events, never estimated or guessed.

    `price_lookup` (ticker -> current price) is optional and only affects
    thesis_accuracy_pct — the route layer fetches live quotes for tickers
    with theses old enough to evaluate (>=30 days) and passes them in here,
    since this service function has no business making network calls
    itself. Without it, thesis_accuracy_pct is simply null (never guessed)."""
    price_lookup = price_lookup or {}
    events = await _fetch_graph_events(user_id, None, limit=1000)
    decisions = await _fetch_decisions(user_id, None, limit=1000)

    theses = [e for e in events if e["event_type"] == "thesis"]
    watchlist_adds = [e for e in events if e["event_type"] == "watchlist_add"]

    total_theses = len(theses)

    # Opinion reversals: two thesis events on the same ticker where the
    # margin-of-safety sign flipped (bullish -> bearish or vice versa).
    by_ticker: dict[str, list[dict]] = {}
    for t in theses:
        by_ticker.setdefault(t["ticker"], []).append(t)
    reversals = 0
    for ticker_theses in by_ticker.values():
        ticker_theses.sort(key=lambda e: e.get("occurred_at") or "")
        for prev, curr in zip(ticker_theses, ticker_theses[1:]):
            prev_mos = (prev.get("payload") or {}).get("margin_of_safety_pct")
            curr_mos = (curr.get("payload") or {}).get("margin_of_safety_pct")
            if prev_mos is not None and curr_mos is not None and (prev_mos > 0) != (curr_mos > 0):
                reversals += 1

    # Analyzed but never bought: tickers with a thesis but no buy decision ever.
    bought_tickers = {d["ticker"] for d in decisions if (d.get("payload") or {}).get("action") == "buy"}
    analyzed_never_bought = len({t for t in by_ticker if t not in bought_tickers})

    # Deliberation speed: avg days between a ticker's first thesis and its
    # first buy decision, for tickers where both exist.
    deliberation_days: list[float] = []
    for ticker, ticker_theses in by_ticker.items():
        first_thesis_at = min(t["occurred_at"] for t in ticker_theses if t.get("occurred_at"))
        buys = sorted(
            (d["occurred_at"] for d in decisions if d["ticker"] == ticker and (d.get("payload") or {}).get("action") == "buy" and d.get("occurred_at")),
        )
        if buys and first_thesis_at and buys[0] > first_thesis_at:
            try:
                delta = datetime.fromisoformat(buys[0].replace("Z", "+00:00")) - datetime.fromisoformat(first_thesis_at.replace("Z", "+00:00"))
                deliberation_days.append(delta.total_seconds() / 86400)
            except Exception:
                pass
    avg_deliberation_days = round(sum(deliberation_days) / len(deliberation_days), 1) if deliberation_days else None

    # Longest conviction: ticker with the longest span between its first and
    # last thesis without a reversal in between.
    longest_conviction_ticker = None
    longest_conviction_days = 0.0
    for ticker, ticker_theses in by_ticker.items():
        if len(ticker_theses) < 2:
            continue
        has_reversal = False
        for prev, curr in zip(ticker_theses, ticker_theses[1:]):
            prev_mos = (prev.get("payload") or {}).get("margin_of_safety_pct")
            curr_mos = (curr.get("payload") or {}).get("margin_of_safety_pct")
            if prev_mos is not None and curr_mos is not None and (prev_mos > 0) != (curr_mos > 0):
                has_reversal = True
        if has_reversal:
            continue
        try:
            start = datetime.fromisoformat(ticker_theses[0]["occurred_at"].replace("Z", "+00:00"))
            end = datetime.fromisoformat(ticker_theses[-1]["occurred_at"].replace("Z", "+00:00"))
            span_days = (end - start).total_seconds() / 86400
            if span_days > longest_conviction_days:
                longest_conviction_days = span_days
                longest_conviction_ticker = ticker
        except Exception:
            pass

    # Thesis accuracy: for theses older than 30 days claiming a positive
    # margin of safety (bullish), compare the price recorded at thesis time
    # vs the current price — did it actually go up? Deliberately excludes
    # anything younger than 30 days (not enough time to mean anything) and
    # never fabricates a result when price data is missing.
    accurate = evaluable = 0
    now = datetime.now(timezone.utc)
    for t in theses:
        payload = t.get("payload") or {}
        price_then = payload.get("price")
        mos = payload.get("margin_of_safety_pct")
        occurred_at = t.get("occurred_at")
        if price_then is None or mos is None or not occurred_at:
            continue
        try:
            thesis_dt = datetime.fromisoformat(occurred_at.replace("Z", "+00:00"))
        except Exception:
            continue
        if (now - thesis_dt).days < 30:
            continue
        current_price = price_lookup.get(t["ticker"])
        if current_price is None:
            continue
        evaluable += 1
        went_up = current_price > price_then
        if (mos > 0) == went_up:
            accurate += 1
    thesis_accuracy_pct = round(accurate / evaluable * 100, 1) if evaluable else None

    return {
        "total_theses": total_theses,
        "opinion_reversals": reversals,
        "analyzed_never_bought": analyzed_never_bought,
        "avg_deliberation_days": avg_deliberation_days,
        "longest_conviction_ticker": longest_conviction_ticker,
        "longest_conviction_days": round(longest_conviction_days) if longest_conviction_ticker else None,
        "thesis_accuracy_pct": thesis_accuracy_pct,
        "thesis_accuracy_sample_size": evaluable,
        "watchlist_adds": len(watchlist_adds),
    }


async def _most_analyzed_companies_in_range(user_id: str, start_iso: str, end_iso: str, limit: int) -> dict:
    """Shared by get_most_analyzed_companies (calendar-year, Wrapped) and
    get_most_analyzed_companies_in_month (calendar-month, Monthly Report)
    — same real logged thesis/question event count, just over an
    arbitrary [start_iso, end_iso] string window instead of a hardcoded
    year. Also returns the FIRST-analyzed timestamp per ticker (chronological
    order of real engagement) — Monthly Report's "research pattern" derives
    from this real ordering, never an invented narrative sequence."""
    events = await _fetch_graph_events(user_id, None, limit=1000)
    relevant = [
        e for e in events
        if e.get("event_type") in ("thesis", "question")
        and start_iso <= str(e.get("occurred_at") or "") <= end_iso
    ]
    counts: dict[str, int] = {}
    first_seen: dict[str, str] = {}
    for e in relevant:
        t = e.get("ticker")
        occurred = str(e.get("occurred_at") or "")
        if not t:
            continue
        counts[t] = counts.get(t, 0) + 1
        if t not in first_seen or occurred < first_seen[t]:
            first_seen[t] = occurred
    top = sorted(counts.items(), key=lambda kv: kv[1], reverse=True)[:limit]

    from app.core.finnhub import fh_profile
    profiles = await asyncio.gather(*[asyncio.to_thread(fh_profile, t) for t, _ in top])
    top_companies = [
        {"ticker": t, "times_analyzed": c, "company_name": (p or {}).get("name")}
        for (t, c), p in zip(top, profiles)
    ]
    # Chronological order of ALL distinct tickers analyzed in the window
    # (not just the top N) — the real basis for a "research pattern".
    chronological_tickers = [t for t, _ in sorted(first_seen.items(), key=lambda kv: kv[1])]
    return {"top": top_companies, "total_companies": len(counts), "chronological_tickers": chronological_tickers}


async def get_most_analyzed_companies(user_id: str, year: int, limit: int = 3) -> dict:
    """Top tickers by real logged thesis/question event count within a
    calendar year — the honest substitute for "hours spent analyzing" (not
    tracked anywhere in this app): a count of real, timestamped engagement
    events per ticker, never a fabricated duration. Used by Wrapped's
    "empresa favorita" (top N) and "empresas analizadas" (total distinct
    count) screens — one events fetch serves both."""
    return await _most_analyzed_companies_in_range(user_id, f"{year}-01-01", f"{year}-12-31T23:59:59", limit)


async def get_most_analyzed_companies_in_month(user_id: str, year: int, month: int, limit: int = 5) -> dict:
    """Monthly Report's month-scoped counterpart to get_most_analyzed_
    companies — same real event-count logic, calendar-month window
    instead of calendar-year."""
    import calendar
    last_day = calendar.monthrange(year, month)[1]
    start_iso = f"{year}-{month:02d}-01"
    end_iso = f"{year}-{month:02d}-{last_day:02d}T23:59:59"
    return await _most_analyzed_companies_in_range(user_id, start_iso, end_iso, limit)
