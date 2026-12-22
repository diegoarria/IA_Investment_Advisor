"""
Background worker — runs scheduled jobs in a SEPARATE process from the web server.

Why separate:
- If the web process scales to N instances, each would run the jobs N times.
- This process is always a single instance, so jobs run exactly once.

Railway setup:
  Add a second service pointing to the same repo with start command:
    python worker.py
"""

import asyncio
import logging
import os
import random
import concurrent.futures
from datetime import datetime, timezone, timedelta, date
from apscheduler.schedulers.asyncio import AsyncIOScheduler

# NYSE holiday calendar — moved to app/services/market_holidays.py (single
# source of truth shared with the calendar UI's macro-events endpoint, so
# the holidays shown to users can never drift from the ones that actually
# gate these jobs). Re-imported below under the same private names this
# file already used everywhere, so none of the existing call sites change.
from app.services.market_holidays import (
    is_market_open_today as _is_market_open_today,
    is_market_holiday_today as _is_market_holiday_today,
    is_trading_day as _is_trading_day,
    is_first_trading_day_of_week as _is_first_trading_day_of_week,
    is_first_trading_day_of_month as _is_first_trading_day_of_month,
    is_last_trading_day_of_week as _is_last_trading_day_of_week,
    holiday_name_today as _holiday_name_today,
    is_early_close_today as _is_early_close_today,
    early_close_info_today as _early_close_info_today,
)


def _agg_positions(rows: list[dict]) -> list:
    """Aggregate positions from multiple portfolio rows (multi-broker support)."""
    result = []
    for row in rows:
        raw = row.get("positions") or {}
        pos = raw.get("positions", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        result.extend(pos)
    return result


def _split_portfolios_for_weekly_email(rows: list[dict]) -> list[tuple[str | None, list]]:
    """Groups a user's `user_portfolio` rows into (portfolio_name, positions)
    pairs for the Friday weekly-summary email. When the user has 0 or 1
    portfolio with actual positions, returns a single (None, positions) group
    — same flat behavior the email always had, no name shown. Only when 2+
    portfolios each have positions does this split them into separate named
    groups, so job_daily_email can send one email per portfolio instead of
    blending performance across them (Diego, 2026-09-11: multi-portfolio
    users shouldn't get one email mixing unrelated portfolios' returns)."""
    groups: list[tuple[str | None, list]] = []
    for row in rows:
        raw = row.get("positions") or {}
        pos = raw.get("positions", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        if pos:
            groups.append((row.get("portfolio_name"), pos))
    if len(groups) <= 1:
        flat = groups[0][1] if groups else []
        return [(None, flat)]
    return groups


def _agg_positions_by_ticker(pos: list[dict]) -> dict[str, dict]:
    """{ticker: {shares, avg_cost}} from an already-flattened position list
    (e.g. from _agg_positions) — sums shares and weight-averages cost when
    the same ticker appears in more than one of a user's portfolios,
    instead of a naive {p["ticker"]: p for p in pos} dict-comp, which lets
    whichever row iterates last silently overwrite the others' shares."""
    buckets: dict[str, dict] = {}
    for p in pos:
        ticker = p.get("ticker")
        if not ticker:
            continue
        shares = float(p.get("shares") or 0)
        cost   = float(p.get("avg_cost") or p.get("avg_price") or p.get("avgPrice") or 0)
        b = buckets.setdefault(ticker, {"shares": 0.0, "_cost_weighted_sum": 0.0})
        b["shares"] += shares
        b["_cost_weighted_sum"] += cost * shares
    result: dict[str, dict] = {}
    for ticker, b in buckets.items():
        avg_cost = (b["_cost_weighted_sum"] / b["shares"]) if b["shares"] > 0 else 0.0
        result[ticker] = {"shares": b["shares"], "avg_cost": avg_cost}
    return result


def _build_portfolio_map(rows: list[dict]) -> dict:
    """Build {user_id: [positions]} from multi-portfolio rows, aggregating per user."""
    mapping: dict[str, list] = {}
    for row in rows:
        uid = row.get("user_id")
        if not uid:
            continue
        raw = row.get("positions") or {}
        pos = raw.get("positions", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        if pos:
            mapping.setdefault(uid, []).extend(pos)
    return mapping


from app.core.config import settings
from app.services.notification_service import scan_and_notify_all_users
from app.services.email_service import (
    generate_and_send_weekly_summary,
    build_enhanced_weekly_html, build_earnings_results_html,
    build_birthday_html, build_reengagement_html, send_email,
    build_trial_lifecycle_email_subject, build_trial_lifecycle_email_html,
)
from app.services.paper_service import notify_rank_changes

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
# httpx logs every request URL at INFO — including ?token=<API key> — so keep it quiet.
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("httpcore").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)


# ── Shared price cache (populated once per job run, reused per-user) ──────────
_price_cache: dict = {}
_price_cache_ts: datetime | None = None
_PRICE_CACHE_TTL = 300  # seconds


async def _batch_fetch_prices(tickers: list[str]) -> dict:
    """Fetch current price + prev_close for a list of tickers via Finnhub."""
    if not tickers:
        return {}

    def _fetch():
        from app.core.finnhub import fh_quote
        result = {}
        for t in set(tickers):
            try:
                q = fh_quote(t)
                if q and q.get("price") and q.get("prev_close"):
                    result[t] = {"prev": q["prev_close"], "curr": q["price"]}
            except Exception:
                pass
        return result

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
        return await asyncio.get_event_loop().run_in_executor(ex, _fetch)


def _calc_portfolio_pct(positions: list, prices: dict) -> float | None:
    """Compute portfolio day-change % given positions and prices dict."""
    total_val = 0.0
    total_prev = 0.0
    for p in positions:
        ticker = p.get("ticker")
        shares = float(p.get("shares", 0))
        if not ticker or not shares or ticker not in prices:
            continue
        px = prices[ticker]
        total_val  += px["curr"] * shares
        total_prev += px["prev"] * shares
    if total_prev > 0:
        return ((total_val - total_prev) / total_prev) * 100
    return None


def _calc_portfolio_close_data(
    positions: list, prices: dict
) -> tuple[float | None, float | None, float | None, list, list]:
    """Return (pct, total_curr, total_prev, top_gainers, top_losers) for
    email + push building. total_prev lets a caller compute the exact dollar
    day-gain (total_curr - total_prev) without a second pass over positions."""
    total_curr = total_prev = 0.0
    movers = []
    for p in positions:
        ticker = p.get("ticker")
        shares = float(p.get("shares") or 0)
        if not ticker or not shares or ticker not in prices:
            continue
        px  = prices[ticker]
        val = px["curr"] * shares
        prv = px["prev"] * shares
        total_curr += val
        total_prev += prv
        if px["prev"] > 0:
            pct = round((px["curr"] - px["prev"]) / px["prev"] * 100, 2)
            movers.append({
                "ticker": ticker,
                "pct": pct,
                "price": px["curr"],
                "dollar_change": round(val - prv, 2),
            })
    if total_prev <= 0:
        return None, None, None, [], []
    port_pct    = round((total_curr - total_prev) / total_prev * 100, 2)
    gainers     = sorted([m for m in movers if m["pct"] >= 0], key=lambda x: x["pct"], reverse=True)
    losers      = sorted([m for m in movers if m["pct"] < 0],  key=lambda x: x["pct"])
    return port_pct, round(total_curr, 2), round(total_prev, 2), gainers, losers


def _is_premium_user(tier: str, trial_started: str | None, streak_bonus_until: str | None = None) -> bool:
    """Consistent premium check used by all notification jobs. Delegates to
    app.core.subscription.is_premium_active — the single canonical
    trial-window check shared across the whole app."""
    from app.core.subscription import is_premium_active
    return is_premium_active(tier, trial_started, streak_bonus_until)


def _top_performer(positions: list, prices: dict) -> tuple[str | None, float | None]:
    """Return (ticker, pct) for best-performing position today (by %)."""
    best_ticker, best_pct = None, None
    for p in positions:
        ticker = p.get("ticker")
        shares = float(p.get("shares", 0))
        if not ticker or not shares or ticker not in prices:
            continue
        px = prices[ticker]
        pct = (px["curr"] - px["prev"]) / px["prev"] * 100 if px["prev"] else None
        if pct is not None and (best_pct is None or pct > best_pct):
            best_ticker, best_pct = ticker, pct
    return best_ticker, best_pct


def _top_performer_by_impact(positions: list, prices: dict) -> tuple[str | None, float | None]:
    """Return (ticker, pct) for position with highest absolute dollar P&L today.
    This is the 'hecho clave' — the move that actually moved the needle most."""
    best_ticker, best_pct, best_impact = None, None, 0.0
    for p in positions:
        ticker = p.get("ticker")
        shares = float(p.get("shares", 0))
        if not ticker or not shares or ticker not in prices:
            continue
        px = prices[ticker]
        if not px.get("prev"):
            continue
        pct = (px["curr"] - px["prev"]) / px["prev"] * 100
        dollar_impact = abs(pct / 100 * px["curr"] * shares)
        if dollar_impact > best_impact:
            best_ticker, best_pct, best_impact = ticker, pct, dollar_impact
    return best_ticker, best_pct


def _pct_emoji(pct: float | None) -> str:
    if pct is None:
        return "—"
    if pct >= 2.0:
        return "🚀"
    if pct >= 0.0:
        return "🟢"
    if pct >= -2.0:
        return "🔴"
    return "📉"


def _market_comparison_push(
    sp500_pct: float | None,
    nasdaq_pct: float | None,
    user_pct: float | None = None,
) -> str:
    """Compact Market Wrap line for push body:
    'S&P +1.8% 🟢 | NQ +2.8% 🟢 | Tú +3.5% 🚀'"""
    sp = f"S&P {sp500_pct:+.1f}% {_pct_emoji(sp500_pct)}" if sp500_pct is not None else "S&P —"
    nq = f"NQ {nasdaq_pct:+.1f}% {_pct_emoji(nasdaq_pct)}" if nasdaq_pct is not None else "NQ —"
    if user_pct is not None:
        tu_emoji = "🚀" if user_pct > (sp500_pct or 0) else "📊"
        return f"{sp} | {nq} | Tú {user_pct:+.1f}% {tu_emoji}"
    return f"{sp} | {nq}"


# ── Company name map (ticker → short display name) ────────────────────────────
# Moved to app/services/company_names.py (2026-09-09) so weekly_rituals_
# service.py can reuse it too without importing worker.py.
from app.services.company_names import company_name as _company_name


# strftime's %B depends on the server's locale, which isn't guaranteed to be
# Spanish (or English) on Railway — that's what produced "10 de July" instead
# of "10 de julio". Spelled out explicitly instead, shared across every job
# that needs a localized month name.
_SPANISH_MONTHS = [
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
]
_ENGLISH_MONTHS = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
]


# A few recognizable brand emojis for the compact price-mover push (matches
# the requested "🍎 Apple", "📦 Amazon" style) — everything else falls back to
# a plain up/down chart emoji rather than guessing a brand icon that isn't
# actually associated with the company.
_TICKER_EMOJIS: dict[str, str] = {
    "AAPL": "🍎", "AMZN": "📦", "NFLX": "🎬", "MCD": "🍔", "SBUX": "☕",
    "DIS": "🏰", "KO": "🥤", "NKE": "👟",
}


def _move_emoji(ticker: str, pct: float) -> str:
    if ticker in _TICKER_EMOJIS:
        return _TICKER_EMOJIS[ticker]
    return "📈" if pct >= 0 else "📉"


# ── Risk-tiered ticker universes ───────────────────────────────────────────────

_RISK_SUGGESTIONS: dict[str, list[str]] = {
    "aggressive":   ["NVDA", "TSLA", "META", "AMD", "PLTR", "COIN", "SOFI", "BE", "RKLB", "SMCI", "MSTR"],
    "moderate":     ["AAPL", "MSFT", "JPM", "V",    "AMZN", "GOOGL", "HD",  "UNH", "CRM", "ADBE"],
    "conservative": ["KO",   "JNJ",  "PEP", "WMT",  "PG",   "VZ",   "MCD", "NEE", "O",   "BRK-B", "DVY"],
}


def get_risk_filtered_suggestions(risk_tolerance: str) -> list[str]:
    """Return curated ticker list that matches user's risk profile.
    Aggressive → high-beta/growth only. Conservative → dividend/value only."""
    r = (risk_tolerance or "").lower()
    if "conserv" in r:
        return _RISK_SUGGESTIONS["conservative"]
    if "agres" in r or "aggres" in r:
        return _RISK_SUGGESTIONS["aggressive"]
    return _RISK_SUGGESTIONS["moderate"]


async def _batch_fetch_weekly_prices(tickers: list[str]) -> dict:
    """Fetch Mon→Fri performance for weekly % comparison via Finnhub candles."""
    if not tickers:
        return {}

    def _fetch():
        import time as _time
        from app.core.finnhub import fh_candles
        result = {}
        now_ts  = int(_time.time())
        from_ts = now_ts - 7 * 86400  # 7 days back to cover a full trading week
        for t in set(tickers):
            try:
                candles = fh_candles(t, "D", from_ts, now_ts)
                if candles and len(candles) >= 2:
                    result[t] = {
                        "prev": float(candles[0]["c"]),
                        "curr": float(candles[-1]["c"]),
                    }
            except Exception:
                pass
        return result

    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
        return await asyncio.get_event_loop().run_in_executor(ex, _fetch)


async def send_weekly_emails():
    """Personalized weekly summary — every Friday after market close."""
    if not settings.resend_api_key:
        logger.info("RESEND_API_KEY not set — skipping weekly emails")
        return
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    db = get_supabase()
    try:
        users_res = await run_query(
            db.table("user_profiles").select("user_id,name,risk_tolerance,subscription_tier,trial_started_at,streak_bonus_premium_until")
        )
        users = users_res.data
        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}

        # Fetch all portfolios at once (multiple rows per user for multi-broker)
        port_res = await run_query(db.table("user_portfolio").select("user_id,positions"))
        portfolio_map: dict[str, list] = _build_portfolio_map(port_res.data or [])

        # Collect all tickers across all portfolios + market indices
        all_tickers = list({p["ticker"] for positions in portfolio_map.values() for p in positions if p.get("ticker")})
        all_tickers += ["SPY", "QQQ"]
        weekly_prices = await _batch_fetch_weekly_prices(all_tickers)

        sp500_pct  = None
        nasdaq_pct = None
        if "SPY" in weekly_prices:
            px = weekly_prices["SPY"]
            sp500_pct = (px["curr"] - px["prev"]) / px["prev"] * 100 if px["prev"] else None
        if "QQQ" in weekly_prices:
            px = weekly_prices["QQQ"]
            nasdaq_pct = (px["curr"] - px["prev"]) / px["prev"] * 100 if px["prev"] else None

        sent = 0
        for u in users:
            email = auth_users.get(u["user_id"])
            if not email:
                continue
            is_premium = _is_premium_user(u.get("subscription_tier"), u.get("trial_started_at"), u.get("streak_bonus_premium_until"))
            snippets = []
            if is_premium:
                chats_res = await run_query(
                    db.table("chat_history")
                    .select("content")
                    .eq("user_id", u["user_id"])
                    .eq("role", "user")
                    .order("created_at", desc=True)
                    .limit(10)
                )
                snippets = [c["content"][:150] for c in (chats_res.data or [])]

            # Build per-user portfolio_data
            portfolio_data = None
            positions = portfolio_map.get(u["user_id"], [])
            if positions:
                enriched = []
                total_val   = 0.0
                total_prev  = 0.0
                best_ticker, best_pct = None, None
                for p in positions:
                    ticker = p.get("ticker")
                    shares = float(p.get("shares") or 0)
                    if not ticker or not shares or ticker not in weekly_prices:
                        continue
                    px       = weekly_prices[ticker]
                    curr_val = px["curr"] * shares
                    prev_val = px["prev"] * shares
                    w_pct    = (px["curr"] - px["prev"]) / px["prev"] * 100 if px["prev"] else 0.0
                    w_usd    = curr_val - prev_val
                    total_val  += curr_val
                    total_prev += prev_val
                    enriched.append({
                        "ticker":       ticker,
                        "shares":       shares,
                        "curr_price":   px["curr"],
                        "week_pct":     round(w_pct, 2),
                        "week_dollars": round(w_usd, 2),
                        "total_value":  round(curr_val, 2),
                    })
                    if best_pct is None or w_pct > best_pct:
                        best_ticker, best_pct = ticker, w_pct
                if enriched and total_prev > 0:
                    week_pct = (total_val - total_prev) / total_prev * 100
                    enriched.sort(key=lambda x: x["week_pct"], reverse=True)
                    portfolio_data = {
                        "positions":    enriched,
                        "total_value":  round(total_val, 2),
                        "week_dollars": round(total_val - total_prev, 2),
                        "week_pct":     round(week_pct, 2),
                        "top_ticker":   best_ticker,
                        "top_pct":      round(best_pct, 2) if best_pct is not None else None,
                        "sp500_pct":    sp500_pct,
                        "nasdaq_pct":   nasdaq_pct,
                    }

            ok = await generate_and_send_weekly_summary(
                user_id=u["user_id"],
                email=email,
                name=u["name"].split()[0],
                risk=u["risk_tolerance"],
                chat_snippets=snippets,
                portfolio_data=portfolio_data,
            )
            if ok:
                sent += 1
            else:
                logger.error("Weekly email failed for %s (%s)", email, u["user_id"])
        logger.info("Weekly emails sent: %d / %d users", sent, len(users))
    except Exception as e:
        logger.error("Weekly email job failed: %s", e)


async def run_notifications():
    """Scan for significant market moves and push notifications — 9am & 4pm ET."""
    try:
        await scan_and_notify_all_users()
        logger.info("Notification scan completed")
    except Exception as e:
        logger.error("Notification scan failed: %s", e)



async def run_league_notifications():
    """Compare league rankings and notify users who lost positions — every 2h."""
    try:
        await notify_rank_changes()
    except Exception as e:
        logger.error("League notification job failed: %s", e)


# ── Notification engine jobs ──────────────────────────────────────────────────

def _fetch_realtime_pct(symbols: list[str]) -> dict[str, float | None]:
    """Get real-time % change vs previous close via Finnhub.
    Works at any time of day including market open."""
    from app.core.finnhub import fh_quote
    result: dict[str, float | None] = {}
    for sym in symbols:
        try:
            q = fh_quote(sym)
            if q and q.get("price") and q.get("prev_close"):
                result[sym] = q["change_pct"]
            else:
                result[sym] = None
        except Exception:
            result[sym] = None
    return result


def _finnhub_quote(symbol: str) -> dict | None:
    """Fetch real-time quote from Finnhub. Returns {curr, prev, pct} or None.
    Works on Railway (no IP block). Supports indices like ^VIX.
    At market open, Finnhub may return c=0 before the first tick — falls back to o (open price)."""
    import requests as _req
    key = os.getenv("FINNHUB_API_KEY", "")
    if not key:
        logger.warning("_finnhub_quote(%s): FINNHUB_API_KEY not set", symbol)
        return None
    try:
        r = _req.get(
            "https://finnhub.io/api/v1/quote",
            params={"symbol": symbol, "token": key},
            timeout=8,
        )
        d = r.json()
        # c = current price, o = open price (fallback at market open when c=0)
        curr = float(d.get("c") or 0) or float(d.get("o") or 0)
        prev = float(d.get("pc") or 0)
        if curr > 0 and prev > 0:
            return {"curr": curr, "prev": prev,
                    "pct": round((curr - prev) / prev * 100, 2)}
        logger.warning("_finnhub_quote(%s): no usable price in response: %s", symbol, d)
    except Exception as e:
        logger.warning("_finnhub_quote(%s) failed: %s", symbol, e)
    return None


def _finnhub_dividend_amount(ticker: str) -> float | None:
    """Return the most recent per-share dividend for a ticker via Finnhub.
    Three-level fallback so free-plan keys still return usable data:
      1. /stock/dividend2  — exact per-payment (premium)
      2. /stock/dividend   — historical payments (free, broader coverage)
      3. /stock/metric     — indicatedAnnualDividend / 4 (free, always present)"""
    import requests as _req
    from datetime import date, timedelta
    key = os.getenv("FINNHUB_API_KEY", "")
    if not key:
        return None

    today     = date.today()
    from_date = (today - timedelta(days=365)).strftime("%Y-%m-%d")
    to_date   = (today + timedelta(days=180)).strftime("%Y-%m-%d")

    # 1. /stock/dividend2 (premium, exact per-payment)
    try:
        r = _req.get("https://finnhub.io/api/v1/stock/dividend2",
                     params={"symbol": ticker, "from": from_date, "to": to_date, "token": key}, timeout=8)
        divs = (r.json().get("data") or [])
        if divs:
            divs.sort(key=lambda d: d.get("exDate", ""), reverse=True)
            amt = divs[0].get("amount")
            if amt is not None:
                return float(amt)
    except Exception:
        pass

    # 2. /stock/dividend (free, historical payments)
    try:
        r = _req.get("https://finnhub.io/api/v1/stock/dividend",
                     params={"symbol": ticker, "from": from_date, "to": to_date, "token": key}, timeout=8)
        resp = r.json()
        divs = resp if isinstance(resp, list) else []
        if divs:
            divs.sort(key=lambda d: d.get("date", ""), reverse=True)
            amt = divs[0].get("amount")
            if amt is not None:
                return float(amt)
    except Exception:
        pass

    # 3. /stock/metric → indicatedAnnualDividend / 4
    try:
        r = _req.get("https://finnhub.io/api/v1/stock/metric",
                     params={"symbol": ticker, "metric": "all", "token": key}, timeout=8)
        metrics = (r.json().get("metric") or {})
        annual = metrics.get("dividendPerShareAnnual") or metrics.get("dividendPerShareTTM")
        if annual and float(annual) > 0:
            return round(float(annual) / 4, 4)
    except Exception:
        pass

    return None


async def _finnhub_prices_batch(tickers: list[str]) -> dict:
    """Fetch {curr, prev} for multiple tickers concurrently via Finnhub. Railway-safe.
    Replaces _batch_fetch_prices (yfinance) for all daily jobs."""
    if not tickers:
        return {}
    async def _fq(t: str):
        q = await asyncio.to_thread(_finnhub_quote, t)
        return t, q
    results = await asyncio.gather(*[_fq(t) for t in tickers], return_exceptions=True)
    return {
        t: {"curr": q["curr"], "prev": q["prev"]}
        for t, q in results
        if isinstance(q, dict) and q
    }


def _finnhub_closes(ticker: str, days: int = 35) -> list[float]:
    """Fetch daily close prices for the last N days via Finnhub /stock/candle.
    Returns list of floats (oldest→newest). Used for RSI calculation."""
    import requests as _req, time as _time
    key = os.getenv("FINNHUB_API_KEY", "")
    if not key:
        logger.warning("_finnhub_closes(%s): FINNHUB_API_KEY not set", ticker)
        return []
    try:
        to_ts   = int(_time.time())
        from_ts = to_ts - days * 86400
        r = _req.get(
            "https://finnhub.io/api/v1/stock/candle",
            params={"symbol": ticker, "resolution": "D",
                    "from": from_ts, "to": to_ts, "token": key},
            timeout=8,
        )
        d = r.json()
        if d.get("s") == "ok" and d.get("c"):
            return [float(c) for c in d["c"]]
        logger.warning("_finnhub_closes(%s): candle status not ok: %s", ticker, d.get("s"))
    except Exception as e:
        logger.warning("_finnhub_closes(%s) failed: %s", ticker, e)
    return []


def _finnhub_weekly_pct(ticker: str, as_of=None) -> dict | None:
    """Real Mon-Fri week-over-week change: the last trading day BEFORE this
    week's Monday (i.e. last Friday, or Thursday if that Friday was itself a
    holiday, etc.) vs the most recent trading day at or before `as_of`
    (defaults to today). NOT the single-day change _finnhub_quote gives.

    This adjusts for holidays automatically, for any week of the year,
    because it matches against the ACTUAL calendar dates the price series
    returns (which simply omit closed days) instead of assuming a fixed
    number of trading days always separates one Friday from the next.

    Despite the name, this no longer calls Finnhub at all — confirmed live
    (2026-08-21): Finnhub's /stock/candle (historical OHLC) returns 403
    "You don't have access to this resource" on this app's key/plan, while
    /quote (real-time price, a separate Finnhub tier) works fine. That 403
    meant job_daily_email's Friday weekly-summary email was silently never
    sending at all — its own guard skips the send entirely rather than mail
    a dataless email once both SPY and QQQ come back None, which they always
    did. Reuses market.py's _build_close_df instead: the same real,
    already-production-proven Yahoo Finance historical-close fetcher
    /portfolio's own YTD chart already depends on, so this doesn't add a new
    unproven data path — it borrows the one already verified working.

    Returns {curr, start, pct} or None if there isn't enough history yet.
    """
    import time as _time
    from datetime import date as _date, timedelta as _td
    from app.api.routes.market import _build_close_df

    today = as_of or _date.today()
    monday_this_week = today - _td(days=today.weekday())  # Mon=0 ... Sun=6

    # 21 calendar days back comfortably covers two full weeks even around a
    # holiday cluster (e.g. Thanksgiving week + the week before it).
    period2 = int(_time.time())
    period1 = period2 - 21 * 86400
    df, rt_prices = _build_close_df([ticker], period1, period2, interval="1d")
    if df.empty or ticker not in df.columns:
        logger.warning("_finnhub_weekly_pct(%s): no historical closes returned", ticker)
        return None
    closes = [(ts.date(), float(v)) for ts, v in df[ticker].dropna().items()]
    if not closes:
        return None

    # "curr" = most recent trading day at or before `today`.
    on_or_before_today = [(d, c) for d, c in closes if d <= today]
    if not on_or_before_today:
        logger.warning("_finnhub_weekly_pct(%s): no trading day at or before %s", ticker, today)
        return None
    curr_date, curr = on_or_before_today[-1]
    # rt_prices is always current (unlike the historical series, which can
    # lag by a partial day) — prefer it for "curr" exactly like
    # _build_close_df's own docstring recommends.
    if ticker in rt_prices and rt_prices[ticker]:
        curr = float(rt_prices[ticker])

    # "start" = last trading day strictly before this week's Monday (i.e.
    # the previous week's final close — last Friday in a normal week).
    before_this_week = [(d, c) for d, c in closes if d < monday_this_week]
    if not before_this_week:
        logger.warning(
            "_finnhub_weekly_pct(%s): no trading day before %s (week start) in the fetched window",
            ticker, monday_this_week,
        )
        return None
    start_date, start = before_this_week[-1]

    if curr <= 0 or start <= 0:
        return None
    return {
        "curr": curr, "start": start,
        "pct": round((curr - start) / start * 100, 2),
        "curr_date": curr_date, "start_date": start_date,
    }


async def _fetch_market_open_indices() -> dict:
    """Real S&P 500 / Nasdaq data for the market-open push — points + %.
    Tries ^GSPC/^IXIC directly via Finnhub first (that IP block only ever
    applied to yfinance, not Finnhub — ^VIX already works the same way
    elsewhere in this file). Falls back to SPY/QQQ (%-only, no points) if
    the index quote fails — never fabricates a point value from the ETF
    proxy price, since SPY/QQQ trade at a totally different scale than the
    real indices.
    Returns {sp500_pct, sp500_points, nasdaq_pct, nasdaq_points, used_fallback}.
    """
    spx_q = await asyncio.to_thread(_finnhub_quote, "^GSPC")
    ixic_q = await asyncio.to_thread(_finnhub_quote, "^IXIC")
    sp500_pct   = spx_q["pct"] if spx_q else None
    nasdaq_pct  = ixic_q["pct"] if ixic_q else None
    sp500_points  = spx_q["curr"] if spx_q else None
    nasdaq_points = ixic_q["curr"] if ixic_q else None
    used_fallback = False

    if not spx_q or not ixic_q:
        used_fallback = True
        logger.warning("_fetch_market_open_indices: ^GSPC/^IXIC quote failed, falling back to SPY/QQQ %% only")
        spy_q = await asyncio.to_thread(_finnhub_quote, "SPY")
        qqq_q = await asyncio.to_thread(_finnhub_quote, "QQQ")
        if sp500_pct is None:
            sp500_pct = spy_q["pct"] if spy_q else None
        if nasdaq_pct is None:
            nasdaq_pct = qqq_q["pct"] if qqq_q else None

    return {
        "sp500_pct": sp500_pct, "sp500_points": sp500_points,
        "nasdaq_pct": nasdaq_pct, "nasdaq_points": nasdaq_points,
        "used_fallback": used_fallback,
    }


def _market_open_lines(sp500_pct, sp500_points, nasdaq_pct, nasdaq_points, language: str = "es") -> tuple[str, str]:
    """Renders the two index lines shared by job_market_open and the
    admin test-trigger endpoint, so they can never drift apart."""
    def _pct_str(pct):
        return f"{pct:+.2f}%" if pct is not None else ("n/a" if language == "en" else "s/d")

    def _points_str(points):
        return f"{points:,.0f}" if points is not None else None

    sp_pct_str = _pct_str(sp500_pct)
    nq_pct_str = _pct_str(nasdaq_pct)
    sp_points_str = _points_str(sp500_points)
    nq_points_str = _points_str(nasdaq_points)

    today_word = "today" if language == "en" else "hoy"
    sp_line = f"S&P 500: {sp_points_str} ({sp_pct_str} {today_word})" if sp_points_str else f"S&P 500 {sp_pct_str}"
    nq_line = f"Nasdaq: {nq_points_str} ({nq_pct_str} {today_word})" if nq_points_str else f"Nasdaq {nq_pct_str}"
    return sp_line, nq_line


async def job_futures_weekly_push():
    """Sunday 7:05 PM ET — index futures just came online for the week (see
    market.py's _market_session, futures window starts Sun 7pm ET). Free
    users get the flat "check it out" copy; Premium users get the real S&P
    500 / Nasdaq futures % right in the notification (Diego, 2026-08-30:
    same push, but Premium sees "S&P 500 Futuros: +0.38%, Nasdaq Futuros:
    +0.68%" with real numbers). Reuses push_market_open as the opt-out
    toggle — same "market open/closed status" category as job_market_open,
    just the weekly futures variant."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_market_open")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_market_open") is False}

        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token,preferred_language")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_rows = {r["user_id"]: r for r in (token_res.data or [])}
        web_res   = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids  = {r["user_id"] for r in (web_res.data or [])}
        lang_res  = await run_query(
            db.table("user_profiles").select("user_id,preferred_language")
            .in_("user_id", list(web_uids))
        ) if web_uids else None
        lang_map  = {r["user_id"]: r.get("preferred_language") for r in (expo_rows.values())}
        if lang_res and lang_res.data:
            lang_map.update({r["user_id"]: r.get("preferred_language") for r in lang_res.data})

        uids = list((set(expo_rows.keys()) | web_uids) - disabled)
        if not uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles")
            .select("user_id,subscription_tier,trial_started_at,streak_bonus_premium_until")
            .in_("user_id", uids)
        )
        premium_map = {
            r["user_id"]: _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until"))
            for r in (profiles_res.data or [])
        }

        # Real S&P 500 / Nasdaq futures % — same source the app itself shows
        # (market.py's _fetch_indices, session is already "futures" at this
        # hour). None if Yahoo/Finnhub both fail today — Premium copy falls
        # back to the free flat line rather than showing a broken "None%".
        sp_fut_pct = nq_fut_pct = None
        try:
            from app.api.routes.market import _fetch_indices
            indices = await asyncio.to_thread(_fetch_indices)
            by_symbol = {i["symbol"]: i for i in indices}
            sp_fut_pct = (by_symbol.get("^GSPC") or {}).get("futures_change_pct")
            nq_fut_pct = (by_symbol.get("^IXIC") or {}).get("futures_change_pct")
        except Exception as e:
            logger.warning("job_futures_weekly_push: futures fetch failed: %s", e)

        sent = 0
        for i, uid in enumerate(uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.1))

            is_en      = (lang_map.get(uid) or "es") == "en"
            is_premium = premium_map.get(uid, False)
            title = "📊 Futures available" if is_en else "📊 Futuros disponibles"
            if is_premium and sp_fut_pct is not None and nq_fut_pct is not None:
                sp_str = f"{'+' if sp_fut_pct >= 0 else ''}{sp_fut_pct:.2f}%"
                nq_str = f"{'+' if nq_fut_pct >= 0 else ''}{nq_fut_pct:.2f}%"
                body = (f"S&P 500 Futures: {sp_str} · Nasdaq Futures: {nq_str}"
                        if is_en else
                        f"S&P 500 Futuros: {sp_str} · Nasdaq Futuros: {nq_str}")
            else:
                body = ("How does the market look this week? See Futures →"
                          if is_en else
                          "¿Cómo viene el mercado esta semana? Ver Futuros →")
            await send_push(uid, "futures_weekly", title, body, {"screen": "home"}, db)
            sent += 1
        logger.info("Futures weekly push: %d sent", sent)
    except Exception as e:
        logger.error("job_futures_weekly_push failed: %s", e)


async def job_market_open():
    """9:30 AM ET weekdays — personalized open alert for ALL users."""
    if not _is_market_open_today():
        logger.info("job_market_open: market closed today — skipping")
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        idx = await _fetch_market_open_indices()
        sp500_pct, sp500_points = idx["sp500_pct"], idx["sp500_points"]
        nasdaq_pct, nasdaq_points = idx["nasdaq_pct"], idx["nasdaq_points"]

        # Opt-out model: send to all push-capable users unless push_market_open = False
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_market_open")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_market_open") is False}

        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res   = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids  = {r["user_id"] for r in (web_res.data or [])}
        uids = list((expo_uids | web_uids) - disabled)
        if not uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,preferred_language,streak_bonus_premium_until").in_("user_id", uids)
        )
        name_map      = {r["user_id"]: (r.get("name") or "Inversor").split()[0] for r in (profiles_res.data or [])}
        premium_map   = {r["user_id"]: _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until")) for r in (profiles_res.data or [])}
        lang_map      = {r["user_id"]: (r.get("preferred_language") or "es") for r in (profiles_res.data or [])}

        # Bulk-load portfolios for all users (needed for portfolio % in premium body)
        portfolio_map: dict[str, list] = {}
        all_tickers: set[str] = set()
        for uid in [u for u in uids if premium_map.get(u)]:
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            pos = _agg_positions(port_res.data or [])
            if pos:
                portfolio_map[uid] = pos
                all_tickers.update(p["ticker"] for p in pos if p.get("ticker"))

        prices = await _finnhub_prices_batch(list(all_tickers)) if all_tickers else {}

        # Anyone with no position in any portfolio (free OR premium) gets the
        # no-portfolio copy below — the free copy used to say "see how your
        # portfolio is doing" to people who don't have one (2026-09-23).
        from app.services.nudge_pushes import users_with_positions
        users_with_port = await users_with_positions(db)

        # "S&P 500: 7,538 (+0.58% hoy)" when we have real index points, or the
        # old "S&P 500 +0.58%" style if the ^GSPC/^IXIC fetch failed today.
        sp_line_es, nq_line_es = _market_open_lines(sp500_pct, sp500_points, nasdaq_pct, nasdaq_points, "es")
        sp_line_en, nq_line_en = _market_open_lines(sp500_pct, sp500_points, nasdaq_pct, nasdaq_points, "en")

        sent = 0
        for i, uid in enumerate(uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.1))

            first      = name_map.get(uid, "Inversor")
            is_premium = premium_map.get(uid, False)
            is_en      = lang_map.get(uid, "es") == "en"
            sp_line, nq_line = (sp_line_en, nq_line_en) if is_en else (sp_line_es, nq_line_es)
            title = f"{first}, the market is open 🔔" if is_en else f"{first}, el mercado ha abierto 🔔"

            if uid not in users_with_port:
                body = (
                    f"{sp_line}\n{nq_line}\n\nYou don't have investments in Nuvos yet. When you decide to take the first step, you'll follow them here."
                    if is_en else
                    f"{sp_line}\n{nq_line}\n\nAún no tienes inversiones en Nuvos. Cuando decidas dar el primer paso, aquí las sigues."
                )
            elif is_premium:
                user_pct = _calc_portfolio_pct(portfolio_map.get(uid, []), prices)
                if user_pct is not None:
                    body = (
                        f"{sp_line}\n{nq_line}\n\nYour portfolio: {user_pct:+.2f}% today. Tap for details."
                        if is_en else
                        f"{sp_line}\n{nq_line}\n\nTu portafolio: {user_pct:+.2f}% hoy. Entra a ver el detalle."
                    )
                else:
                    body = (
                        f"{sp_line}\n{nq_line}\n\nAdd your portfolio to see your performance."
                        if is_en else
                        f"{sp_line}\n{nq_line}\n\nAgrega tu portafolio para ver tu rendimiento."
                    )
            else:
                body = (
                    f"{sp_line}\n{nq_line}\n\nTap to see how your portfolio is doing."
                    if is_en else
                    f"{sp_line}\n{nq_line}\n\nEntra a ver cómo se está comportando tu portafolio."
                )

            await send_push(uid, "market_open", title, body, {"screen": "portfolio"}, db)
            sent += 1
        logger.info("Market open push: %d sent | S&P %s (%s pts) | Nasdaq %s (%s pts)",
                    sent, sp500_pct, sp500_points, nasdaq_pct, nasdaq_points)
    except Exception as e:
        logger.error("job_market_open failed: %s", e)


async def job_holiday_midday():
    """12:00 PM ET weekdays — midday nudge on NYSE holidays (market closed today)."""
    if not _is_market_holiday_today():
        logger.info("job_holiday_midday: today is not a market holiday — skipping")
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_market_open")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_market_open") is False}

        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids = {r["user_id"] for r in (web_res.data or [])}
        uids = list((expo_uids | web_uids) - disabled)
        if not uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles").select("user_id,name,preferred_language").in_("user_id", uids)
        )
        name_map = {r["user_id"]: (r.get("name") or "Inversor").split()[0] for r in (profiles_res.data or [])}
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (profiles_res.data or [])}

        for uid in uids:
            first = name_map.get(uid, "Inversor")
            if lang_map.get(uid, "es") == "en":
                title = "Markets are closed today 🏖️"
                body = f"{first}, a good time to review your stocks without market pressure. How's your portfolio doing?"
            else:
                title = "Hoy la bolsa descansa 🏖️"
                body = f"{first}, buen momento para analizar tus acciones sin la presión del mercado. ¿Cómo va tu portafolio?"
            await send_push(uid, "holiday_midday", title, body, {"screen": "portfolio"}, db)
            await asyncio.sleep(0.05)

        logger.info("job_holiday_midday: sent to %d users", len(uids))
    except Exception as e:
        logger.error("job_holiday_midday failed: %s", e)


async def job_market_holiday_alert():
    """9:30 AM ET weekdays — fires at the exact moment the market would
    normally open, telling users explicitly WHICH US holiday it is and
    that the market is closed today. Distinct from job_holiday_midday
    above (same push_market_open opt-out, different category so it dedups
    independently): that one is a noon, portfolio-review-framed nudge;
    this one is the earlier, purely informational "market's closed today"
    announcement Diego asked for verbatim (2026-09), so it reaches people
    before they'd otherwise expect the market to have opened."""
    if not _is_market_holiday_today():
        logger.info("job_market_holiday_alert: today is not a market holiday — skipping")
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_market_open")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_market_open") is False}

        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids = {r["user_id"] for r in (web_res.data or [])}
        uids = list((expo_uids | web_uids) - disabled)
        if not uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (profiles_res.data or [])}

        # Real, verified holiday name (app/services/market_holidays.py) —
        # never a generic "hoy es feriado" if the lookup somehow misses,
        # the fallback string says so honestly rather than inventing a name.
        holiday_es = _holiday_name_today("es") or "feriado en Estados Unidos"
        holiday_en = _holiday_name_today("en") or "a US holiday"

        title_es = f"🇺🇸 Hoy es {holiday_es}"
        body_es = f"Hoy es \"{holiday_es}\" en Estados Unidos. Por lo tanto la bolsa hoy no opera. ¡Te esperamos mañana!"
        title_en = f"🇺🇸 Today is {holiday_en}"
        body_en = f"Today is \"{holiday_en}\" in the United States, so the market isn't operating today. See you tomorrow!"

        for uid in uids:
            is_en = lang_map.get(uid, "es") == "en"
            title = title_en if is_en else title_es
            body = body_en if is_en else body_es
            await send_push(uid, "market_holiday_alert", title, body, {"screen": "portfolio"}, db)
            await asyncio.sleep(0.05)

        logger.info("job_market_holiday_alert: sent to %d users (%s)", len(uids), holiday_es)
    except Exception as e:
        logger.error("job_market_holiday_alert failed: %s", e)


async def job_early_close_alert():
    """9:30 AM ET weekdays — Diego, 2026-09-07: same "tell people before
    they'd otherwise expect otherwise" philosophy as job_market_holiday_alert,
    but for NYSE early-close ("half day") dates (day after Thanksgiving,
    Christmas Eve — see app/services/market_holidays.py's
    US_MARKET_EARLY_CLOSES). The market IS open today, unlike a real
    holiday — this only warns that it closes at 1:00pm ET instead of 4pm,
    so it never suppresses/skips any of the normal market-hours jobs."""
    if not _is_early_close_today():
        logger.info("job_early_close_alert: today is not an early-close day — skipping")
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_market_open")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_market_open") is False}

        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids = {r["user_id"] for r in (web_res.data or [])}
        uids = list((expo_uids | web_uids) - disabled)
        if not uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (profiles_res.data or [])}

        info_es = _early_close_info_today("es") or {"name": "hoy", "close_et": "13:00"}
        info_en = _early_close_info_today("en") or {"name": "today", "close_et": "13:00"}

        title_es = "🕐 Hoy la bolsa cierra temprano"
        body_es  = f"Hoy es \"{info_es['name']}\" — la bolsa opera medio día y cierra a la 1:00 p.m. ET (en vez de las 4:00 p.m.)."
        title_en = "🕐 Markets close early today"
        body_en  = f"Today is \"{info_en['name']}\" — markets are open only half the day and close at 1:00pm ET (instead of 4:00pm)."

        for uid in uids:
            is_en = lang_map.get(uid, "es") == "en"
            title = title_en if is_en else title_es
            body = body_en if is_en else body_es
            await send_push(uid, "early_close_alert", title, body, {"screen": "portfolio"}, db)
            await asyncio.sleep(0.05)

        logger.info("job_early_close_alert: sent to %d users (%s)", len(uids), info_es["name"])
    except Exception as e:
        logger.error("job_early_close_alert failed: %s", e)


async def job_market_close():
    """4:05 PM ET weekdays (1:05 PM ET on NYSE early-close/"half day" dates
    — see the early-close guard below) — personalized market close PUSH
    ONLY per user (docstring/comment used to say "push + email" — that was
    true once, but the email half was deliberately dropped in favor of
    job_daily_email's richer Friday summary; nothing here has sent an email
    in a long time, it just never got un-documented, see the fan-out
    section below).
    Skips weekends and NYSE holidays via _is_market_open_today().
    Uses SPY/QQQ as S&P 500/Nasdaq proxies (^GSPC/^IXIC are IP-blocked on Railway).
    Premium push leads with the dollar amount gained/lost and a brief, calm
    explanation of what drove it (top 1-2 movers by %) — never alarmist
    framing on a down day, always a short "why".
    """
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push

    # ── 0. Holiday / weekend guard ────────────────────────────────────────────
    if not _is_market_open_today():
        logger.info("job_market_close: market closed today (holiday or weekend) — skipping")
        return

    # ── 0b. Early-close guard — this job is scheduled at BOTH 13:05 and
    # 16:05 ET every weekday (see run_worker's scheduler.add_job calls); on
    # a normal day the market hasn't closed yet at 13:05, so that fire is a
    # no-op, while on a NYSE early-close day ("half day" — day after
    # Thanksgiving, Christmas Eve) the REAL close is at 1pm, so it's the
    # 16:05 fire that's a no-op instead (the 13:05 run already captured the
    # real closing price; running again 3 hours later would report
    # after-hours drift as if it were the close). Diego, 2026-09-07.
    import pytz
    now_et_hour = datetime.now(pytz.timezone("America/New_York")).hour
    if _is_early_close_today():
        if now_et_hour >= 14:
            logger.info("job_market_close: today is an early-close day and already closed at 1pm — skipping the 4:05pm run")
            return
    elif now_et_hour < 14:
        logger.info("job_market_close: not an early-close day — skipping the spurious 1:05pm run")
        return

    db = get_supabase()
    try:
        # ── 1. Fetch indices via Finnhub (Railway-safe, no yfinance) ────────────
        # Diego, 2026-10-21: confirmed live — a transient Finnhub hiccup at
        # exactly 4:05pm ET made BOTH index quotes AND the batch portfolio-
        # price fetch below come back empty, which used to fall straight
        # through to a push literally reading "S&P 500 s/d · Nasdaq s/d"
        # instead of the real personalized "hoy ganaste $X" — a useless,
        # confusing notification is worse than none. One retry after a
        # short pause before accepting the failure; _finnhub_quote itself
        # has zero retries (single HTTP attempt), so this is the one place
        # that absorbs an ordinary transient blip.
        spy_q = await asyncio.to_thread(_finnhub_quote, "SPY")
        qqq_q = await asyncio.to_thread(_finnhub_quote, "QQQ")
        if spy_q is None and qqq_q is None:
            logger.warning("job_market_close: both SPY and QQQ quotes failed — retrying once in 10s")
            await asyncio.sleep(10)
            spy_q = await asyncio.to_thread(_finnhub_quote, "SPY")
            qqq_q = await asyncio.to_thread(_finnhub_quote, "QQQ")
        sp500_pct  = spy_q["pct"]  if spy_q else None
        nasdaq_pct = qqq_q["pct"]  if qqq_q else None
        sp_px      = spy_q["curr"] if spy_q else None
        nq_px      = qqq_q["curr"] if qqq_q else None

        # ── 2. Discover users: start from portfolio (not push token) ─────────
        # Gate: user must have at least one position imported.
        # Push is best-effort (sent if they have a channel); email always goes.
        port_uid_res = await run_query(db.table("user_portfolio").select("user_id,positions"))
        port_rows    = [r for r in (port_uid_res.data or []) if r.get("positions")]

        # Filter to users who actually have positions (not empty list/dict)
        def _has_positions(raw) -> bool:
            if not raw:
                return False
            pos = raw.get("positions", []) if isinstance(raw, dict) else raw
            return isinstance(pos, list) and len(pos) > 0

        portfolio_map: dict[str, list] = _build_portfolio_map(port_uid_res.data or [])
        all_tickers: set[str] = {p["ticker"] for pos in portfolio_map.values() for p in pos if p.get("ticker")}

        if not portfolio_map:
            logger.warning("job_market_close: no users with imported portfolios")
            return

        uids = list(portfolio_map.keys())

        # Each user's configured display currency (stored alongside positions on
        # user_portfolio) — the $ gain/loss below is computed from prices in USD
        # (Finnhub), so it must be converted before being shown to a user whose
        # portfolio currency isn't USD. A user can have up to 3 portfolios
        # (migration 018) in DIFFERENT currencies (confirmed live 2026-08-21:
        # a real user has one MXN portfolio + one USD portfolio) — the combined
        # total_curr/total_prev below is a blended USD figure across every
        # portfolio, so converting the WHOLE thing with just one portfolio's
        # currency would misrepresent the part that's actually already USD.
        # When a user's portfolios don't all agree on one non-USD currency,
        # this leaves them out of currency_map so the amount displays in USD
        # (the currency the total is actually computed in) instead of a
        # single-currency conversion that's silently wrong for part of it.
        user_currencies: dict[str, set[str]] = {}
        for row in port_uid_res.data or []:
            raw_c = row.get("positions") or {}
            cur_c = (raw_c.get("currency") if isinstance(raw_c, dict) else None) or "USD"
            uid_c = row.get("user_id")
            if uid_c:
                user_currencies.setdefault(uid_c, set()).add(cur_c.upper())
        # Only convert when every portfolio agrees on the exact same single
        # non-USD currency — USD included in the set (even just one USD
        # portfolio alongside a non-USD one) means "mixed", not "convert".
        currency_map: dict[str, str] = {
            uid_c: next(iter(currs))
            for uid_c, currs in user_currencies.items()
            if len(currs) == 1 and next(iter(currs)) != "USD"
        }

        fx_rates: dict[str, float] = {}
        if currency_map:
            from app.api.routes.market import get_fx_rate
            for cur_c in set(currency_map.values()):
                try:
                    fx_rates[cur_c] = (await get_fx_rate(cur_c)).get("rate", 1.0)
                except Exception:
                    fx_rates[cur_c] = 1.0

        # Users who opted out of market_close notifications
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_market_close")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_market_close") is False}

        # Push-capable users (Expo token OR web push subscription)
        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res   = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids  = {r["user_id"] for r in (web_res.data or [])}
        push_capable = (expo_uids | web_uids) - disabled

        # ── 3. Profiles: name + tier + language in one query ─────────────────────
        # Covers portfolio users AND push-capable users without a portfolio (the
        # "generic push" branch below) — both need language for their push text.
        # NOTE: email is NOT a user_profiles column (it lives on Supabase auth.users)
        # — selecting it here used to 500 this entire job before it sent a single
        # push, to anyone, every single day. It was also never actually read
        # anywhere below, so it's just removed rather than fetched a different way.
        profiles_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,preferred_language,streak_bonus_premium_until")
            .in_("user_id", list(set(uids) | push_capable))
        )
        profile_map = {
            r["user_id"]: {
                "first":      (r.get("name") or "Inversor").split()[0],
                "is_premium": _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until")),
                "language":   r.get("preferred_language") or "es",
            }
            for r in (profiles_res.data or [])
        }

        # ── 4. Fetch all portfolio prices concurrently via Finnhub ───────────────
        prices = await _finnhub_prices_batch(list(all_tickers)) if all_tickers else {}
        # Same transient-blip retry as the indices above — a batch fetch
        # that comes back near-empty relative to how many tickers were
        # requested is the exact condition that made _calc_portfolio_
        # close_data return all-None for every user (total_prev stays 0
        # when none of their tickers are in `prices`), turning every
        # premium user's personalized "hoy ganaste $X" into the generic
        # no-data fallback at once.
        if all_tickers and len(prices) < len(all_tickers) * 0.5:
            logger.warning(
                "job_market_close: portfolio price batch came back mostly empty (%d/%d tickers) — retrying once in 10s",
                len(prices), len(all_tickers),
            )
            await asyncio.sleep(10)
            retry_prices = await _finnhub_prices_batch(list(all_tickers))
            if len(retry_prices) > len(prices):
                prices = retry_prices

        # ── 5. Build shared index lines ───────────────────────────────────────
        sp_line = f"S&P 500: {sp500_pct:+.2f}%"  if sp500_pct  is not None else "S&P 500: N/D"
        nq_line = f"Nasdaq: {nasdaq_pct:+.2f}%"   if nasdaq_pct is not None else "Nasdaq: N/D"
        indices  = f"{sp_line} · {nq_line}"

        # ── 6. Fan out ────────────────────────────────────────────────────────
        # Push only, for everyone — no email is sent from this job at all
        # (email goes out Fridays via job_daily_email instead).
        # • Has portfolio  → personalized push (if capable)
        # • No portfolio   → generic push only (if capable)
        generic_push_uids = (push_capable - set(portfolio_map.keys())) - disabled
        all_uids          = (set(portfolio_map.keys()) | generic_push_uids) - disabled

        sent_push = 0
        for i, uid in enumerate(sorted(all_uids)):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.1))

            try:
                has_portfolio = uid in portfolio_map
                p             = profile_map.get(uid, {})
                first         = p.get("first", "Inversor")
                is_premium    = p.get("is_premium", False)
                is_en         = p.get("language", "es") == "en"

                if is_premium and has_portfolio:
                    # Premium: personalized push only (email goes out Fridays via job_daily_email)
                    user_pct, total_curr, total_prev, top_gainers, top_losers = _calc_portfolio_close_data(
                        portfolio_map[uid], prices
                    )
                    if uid in push_capable:
                        no_data = "n/a" if is_en else "s/d"
                        sp_cl  = f"{sp500_pct:+.1f}%"  if sp500_pct  is not None else no_data
                        nq_cl  = f"{nasdaq_pct:+.1f}%"  if nasdaq_pct is not None else no_data
                        user_currency = currency_map.get(uid, "USD")
                        user_fx_rate  = fx_rates.get(user_currency, 1.0) if user_currency != "USD" else 1.0
                        if user_pct is not None and total_curr is not None and total_prev is not None:
                            dollar_gain = round((total_curr - total_prev) * user_fx_rate, 2)
                            is_up = dollar_gain >= 0
                            # Leads with the dollar amount (what the user actually
                            # feels), never alarmist framing on a down day — always
                            # a brief, calm explanation of what drove it, using the
                            # top 1-2 movers by % that already came out of
                            # _calc_portfolio_close_data (no extra Claude call).
                            movers_for_why = top_gainers if is_up else top_losers
                            if is_en:
                                push_title = f"📈 {first}, you gained ${abs(dollar_gain):,.2f} {user_currency} today" if is_up else f"📉 {first}, you lost ${abs(dollar_gain):,.2f} {user_currency} today"
                            else:
                                push_title = f"📈 {first}, hoy ganaste ${abs(dollar_gain):,.2f} {user_currency}" if is_up else f"📉 {first}, hoy perdiste ${abs(dollar_gain):,.2f} {user_currency}"
                            if movers_for_why:
                                names = [f"{m['ticker']} ({m['pct']:+.1f}%)" for m in movers_for_why[:2]]
                                names_joined = f"{names[0]} y {names[1]}" if len(names) > 1 else names[0]
                                if is_en:
                                    verb = "growth" if is_up else "drop"
                                    push_body = f"Most of the {verb} came from {names_joined}."
                                else:
                                    verb = "crecimiento" if is_up else "caída"
                                    push_body = f"La mayor parte del {verb} vino por {names_joined}." if is_up else f"La caída estuvo impulsada principalmente por {names_joined}."
                            else:
                                your_word = "Your portfolio" if is_en else "Tu portafolio"
                                push_body = f"{your_word} {user_pct:+.1f}% · S&P 500 {sp_cl} · Nasdaq {nq_cl}"
                        elif sp500_pct is not None or nasdaq_pct is not None:
                            # This user's own position prices weren't
                            # available (even after the retry above), but
                            # the indices are real — a genuine, if
                            # unpersonalized, "how the market did" is still
                            # honest to send.
                            push_title = f"📊 {first}, market close" if is_en else f"📊 {first}, cierre de mercado"
                            push_body  = f"S&P 500 {sp_cl} · Nasdaq {nq_cl}"
                        else:
                            # Nothing real to say at all — this user's own
                            # prices AND both indices failed, even after
                            # retrying once. Diego, 2026-10-21: a push
                            # reading "S&P 500 s/d · Nasdaq s/d" instead of
                            # the real "hoy ganaste $X" is worse than no
                            # push — skip sending rather than show it.
                            logger.warning("job_market_close(%s): no real data after retry (own prices and both indices) — skipping push, not sending a no-data placeholder", uid)
                            push_title = push_body = None
                        if push_title:
                            await send_push(uid, "market_close", push_title, push_body, {"screen": "portfolio"}, db)
                            sent_push += 1

                elif uid in push_capable and not has_portfolio:
                    # No portfolio (free or premium): a two-line, jargon-free
                    # explainer of how the market did — educational, no advice.
                    # Diego, 2026-10-21: same "never send a no-data
                    # placeholder" discipline as the portfolio branch above —
                    # if both indices failed even after the retry, there's
                    # nothing real to tell this user; skip rather than send
                    # "S&P 500: N/D · Nasdaq: N/D".
                    if sp500_pct is None and nasdaq_pct is None:
                        logger.warning("job_market_close(%s): skipping generic push, no real index data after retry", uid)
                    elif is_en:
                        body = f"The market closed. {indices}. In short: the S&P 500 tracks the 500 largest US companies — when it rises, they were generally doing well that day."
                        await send_push(uid, "market_close", "📊 How the market closed today", body, {"screen": "home"}, db)
                        sent_push += 1
                    else:
                        body = f"El mercado cerró. {indices}. En corto: el S&P 500 mide a las 500 empresas más grandes de EE. UU.; cuando sube, en general les fue bien ese día."
                        await send_push(uid, "market_close", "📊 Así cerró el mercado hoy", body, {"screen": "home"}, db)
                        sent_push += 1

                elif uid in push_capable:
                    # Free: generic push only, no portfolio data, subtle upgrade nudge
                    if sp500_pct is None and nasdaq_pct is None:
                        logger.warning("job_market_close(%s): skipping free-tier push, no real index data after retry", uid)
                    elif is_en:
                        body = f"The market closed. {indices}. With Premium you can see your portfolio's exact performance. 📊"
                        await send_push(uid, "market_close", "📊 The market has closed", body, {"screen": "portfolio"}, db)
                        sent_push += 1
                    else:
                        body = f"El mercado cerró. {indices}. Con Premium puedes ver el rendimiento exacto de tu portafolio. 📊"
                        await send_push(uid, "market_close", "📊 El mercado ha cerrado", body, {"screen": "portfolio"}, db)
                        sent_push += 1
            except Exception as e:
                # One user's bad/missing data must never take down everyone
                # else's notification for the day — this loop previously had
                # no per-user guard, so a single exception here aborted the
                # whole run partway through, silently skipping every
                # remaining user in `all_uids` for that entire day.
                logger.error("job_market_close: failed for user %s: %s", uid, e)

        logger.info(
            "Market close: %d total | %d push | S&P %s | NQ %s",
            len(all_uids), sent_push, sp500_pct, nasdaq_pct,
        )
    except Exception as e:
        logger.error("job_market_close failed: %s", e)


async def _generate_market_wrap(
    sp_pct: float | None, nq_pct: float | None, top_movers: list[dict],
    period: str = "día", language: str = "es",
) -> str:
    """Generate a 2-3 paragraph market wrap narrative. `period` is "día" for
    the real daily context or "semana" for the Friday weekly email (and
    sp_pct/nq_pct are expected to already match: single-day vs Mon-Fri,
    respectively). `language` picks Spanish or English — this is generated
    once per language among the batch of users being emailed (not per user),
    since the narrative content is identical for everyone in that language."""
    if sp_pct is None and nq_pct is None and not top_movers:
        # Nothing real to summarize — never let the model freely improvise a
        # narrative about "no data available" and have that get sent to
        # users looking like a real analysis (see the 2026-07-17 incident,
        # where exactly this happened). Callers should ideally not reach
        # this point at all (job_daily_email now skips sending rather than
        # calling this with empty data), but this is the last line of
        # defense for any other caller.
        return ""

    try:
        import anthropic
        from app.services.price_alert_service import fetch_ticker_news

        is_weekly = period == "semana"
        is_en     = language == "en"
        market_str = ""
        if sp_pct is not None:
            market_str += f"S&P 500: {sp_pct:+.2f}%"
        if nq_pct is not None:
            market_str += f", Nasdaq: {nq_pct:+.2f}%"

        # Fetch news for top 5 movers for context
        news_lines: list[str] = []
        for m in top_movers[:5]:
            try:
                news_items = await asyncio.to_thread(fetch_ticker_news, m["ticker"])
                for item in (news_items or [])[:2]:
                    h = item["headline"] if isinstance(item, dict) else item
                    news_lines.append(f"- [{m['ticker']} {m.get('pct', m.get('day_pct', 0)):+.1f}%] {h}")
            except Exception:
                pass
        news_str = "\n".join(news_lines) if news_lines else ("No news available." if is_en else "Sin noticias disponibles.")

        moves_str = "\n".join(
            f"- {x['ticker']}: {x.get('pct', x.get('day_pct', 0)):+.2f}%"
            for x in top_movers[:8]
        )

        if is_en:
            time_frame = "this week (Monday through Friday)" if is_weekly else "today"
            look_ahead = "next week" if is_weekly else "tomorrow"
            prompt = f"""You are a financial analyst writing the {time_frame} market wrap for Latin American investors.

Market data {time_frame}:
{market_str}

Relevant news and movements:
{news_str}

Key movers:
{moves_str}

Write a {time_frame} narrative summary in 2 short paragraphs (3-4 sentences each):
- Paragraph 1: What happened in the market {time_frame} and why (macro, Fed, earnings, sector, etc.)
- Paragraph 2: What to watch {look_ahead} or what this means for investors

English, analytical but accessible tone. No bullet points, no markdown, no asterisks, no title or heading — just the 2 paragraphs directly."""
        else:
            time_frame  = "esta semana (lunes a viernes)" if is_weekly else "hoy"
            look_ahead  = "la próxima semana" if is_weekly else "mañana"
            prompt = f"""Eres un analista financiero escribiendo el resumen de mercado de {time_frame} para inversores latinoamericanos.

Datos del mercado {time_frame}:
{market_str}

Noticias y movimientos relevantes:
{news_str}

Principales movimientos:
{moves_str}

Escribe un resumen narrativo de {time_frame} en 2 párrafos cortos (3-4 oraciones cada uno):
- Párrafo 1: Qué pasó en el mercado {time_frame} y por qué (macro, Fed, resultados, sector, etc.)
- Párrafo 2: Qué vigilar en {look_ahead} o qué significa esto para los inversores

Español, tono analítico pero accesible. Sin viñetas, sin markdown, sin asteriscos, sin título ni encabezado — solo los 2 párrafos directamente."""

        from app.services.ai_service import check_daily_spend_cap
        check_daily_spend_cap()
        client = anthropic.AsyncAnthropic()
        resp = await asyncio.wait_for(
            client.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=400,
                messages=[{"role": "user", "content": prompt}],
            ),
            timeout=15,
        )
        in_tok = getattr(resp.usage, "input_tokens", 0)
        out_tok = getattr(resp.usage, "output_tokens", 0)
        logger.info("LLM market_wrap: in=%d out=%d cost=$%.5f", in_tok, out_tok,
                    in_tok / 1e6 * 0.80 + out_tok / 1e6 * 4.0)
        from app.services.llm_usage import log_llm_usage
        asyncio.create_task(log_llm_usage(None, "job_daily_email_market_wrap", "claude-haiku-4-5-20251001", resp.usage))
        raw = (resp.content[0].text or "").strip()
        # Strip any accidental markdown (model sometimes ignores the no-markdown instruction)
        import re as _re
        raw = _re.sub(r"#+ ?", "", raw)
        raw = _re.sub(r"\*\*(.+?)\*\*", r"\1", raw)
        raw = _re.sub(r"\*(.+?)\*", r"\1", raw)
        return raw
    except Exception as e:
        # This result is reused for every recipient in that language batch
        # — a Claude failure here used to silently send every subscriber
        # that day an email with a blank narrative section, with zero
        # trace (2026-08-26 full-sweep audit).
        logger.warning("_generate_market_wrap failed: %s", e)
        return ""


async def _generate_earnings_ai_for_email(
    ticker: str,
    eps_actual: float | None,
    eps_estimate: float | None,
    beat: bool,
    rev_actual_b: float | None,
    rev_estimate_b: float | None,
    language: str = "es",
) -> str:
    """1-2 sentence earnings analysis for the daily email earnings section."""
    try:
        import anthropic
        is_en = language == "en"
        if is_en:
            eps_str = f"EPS ${eps_actual:.2f} vs ${eps_estimate:.2f} estimated" if eps_actual is not None and eps_estimate is not None else ""
            rev_str = f"Revenue ${rev_actual_b:.2f}B vs ${rev_estimate_b:.2f}B" if rev_actual_b and rev_estimate_b else ""
            result  = "beat" if beat else "missed"
            prompt = (
                f"{ticker} {result} expectations: {eps_str}. {rev_str}. "
                f"In 1-2 sentences in English, explain what drove these results and what they imply for the stock. "
                f"No markdown, no asterisks, accessible analyst language."
            )
        else:
            eps_str = f"EPS ${eps_actual:.2f} vs ${eps_estimate:.2f} estimado" if eps_actual is not None and eps_estimate is not None else ""
            rev_str = f"Ingresos ${rev_actual_b:.2f}B vs ${rev_estimate_b:.2f}B" if rev_actual_b and rev_estimate_b else ""
            result  = "superó" if beat else "no alcanzó"
            prompt = (
                f"{ticker} {result} las expectativas: {eps_str}. {rev_str}. "
                f"En 1-2 oraciones en español, explica qué impulsó estos resultados y qué implican para la acción. "
                f"Sin markdown, sin asteriscos, lenguaje de analista accesible."
            )
        from app.services.ai_service import check_daily_spend_cap
        check_daily_spend_cap()
        client = anthropic.AsyncAnthropic()
        resp = await asyncio.wait_for(
            client.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=150,
                messages=[{"role": "user", "content": prompt}],
            ),
            timeout=10,
        )
        in_tok = getattr(resp.usage, "input_tokens", 0)
        out_tok = getattr(resp.usage, "output_tokens", 0)
        logger.info("LLM earnings_email(%s): in=%d out=%d cost=$%.5f", ticker, in_tok, out_tok,
                    in_tok / 1e6 * 0.80 + out_tok / 1e6 * 4.0)
        from app.services.llm_usage import log_llm_usage
        asyncio.create_task(log_llm_usage(None, "job_daily_email_earnings", "claude-haiku-4-5-20251001", resp.usage))
        return (resp.content[0].text or "").strip()
    except Exception as e:
        # Feeds every user's earnings section in that day's email — a
        # Claude failure here used to silently ship a blank analysis with
        # zero trace (2026-08-26 full-sweep audit).
        logger.warning("_generate_earnings_ai_for_email(%s) failed: %s", ticker, e)
        return ""


async def _generate_daily_ai_summary(tickers_with_moves: list[dict], sp_pct: float | None, nq_pct: float | None) -> str:
    """Kept for backward compatibility — wraps _generate_market_wrap."""
    return await _generate_market_wrap(sp_pct, nq_pct, tickers_with_moves)


# Copy for the free-tier weekly summary email built inline in job_daily_email
# (the premium path instead uses daily_email_v2 / _DAILY_EMAIL_COPY in
# email_templates.py). {first}/{week_label}/{sp_str}/{nq_str} are filled in
# with .format() at send time.
_FREE_WEEKLY_COPY = {
    "es": {
        "header_tagline": "Nuvos AI · Resumen Semanal",
        "greeting": "Hola {first}, ¿cómo estuvo la semana? 👋",
        "subheading": "El mercado cerró. Aquí está lo que pasó en la {week_label}.",
        "this_week": "esta semana",
        "analysis_header": "ANÁLISIS DE LA SEMANA",
        "upsell_title": "🔒 ¿Cuánto rindió tu portafolio esta semana?",
        "upsell_body": "Con Premium ves el rendimiento exacto de tus inversiones vs S&P 500, recibes alertas de movimientos y hablas con tu mentor IA sin límites.",
        "upsell_cta": "Activar Premium →",
        "slogan": "Con Nuvos, invierte sin miedo.",
        "disclaimer": "Nuvos AI · Solo educativo. No constituye asesoramiento financiero profesional.",
        "subject": "📊 El mercado esta semana: S&P 500 {sp_str}, Nasdaq {nq_str} — Nuvos AI",
    },
    "en": {
        "header_tagline": "Nuvos AI · Weekly Summary",
        "greeting": "Hi {first}, how was your week? 👋",
        "subheading": "The market closed. Here's what happened during the {week_label}.",
        "this_week": "this week",
        "analysis_header": "THIS WEEK'S ANALYSIS",
        "upsell_title": "🔒 How did your portfolio perform this week?",
        "upsell_body": "With Premium you see your investments' exact performance vs the S&P 500, get alerted on big moves, and chat with your AI mentor with no limits.",
        "upsell_cta": "Activate Premium →",
        "slogan": "With Nuvos, invest without fear.",
        "disclaimer": "Nuvos AI · Educational only. Not professional financial advice.",
        "subject": "📊 The market this week: S&P 500 {sp_str}, Nasdaq {nq_str} — Nuvos AI",
    },
}


async def job_daily_email():
    """6:00 PM ET weekdays — personalized daily email for ALL users.

    Structure:
      1. Tu portafolio vs S&P 500 vs Nasdaq (comparison table)
      2. AI summary of the day's key events for user's positions
      3. Top 3 up + Top 3 down from the user's portfolio
    """
    if not settings.resend_api_key:
        return
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_email_notification
    from app.services.email_templates import daily_email_v2
    db = get_supabase()
    try:
        # ── 1. Index prices via Finnhub (SPY/QQQ proxies — Railway-safe) ──────
        # ^GSPC/^IXIC are IP-blocked on Railway via yfinance; use SPY/QQQ instead.
        # This is the actual Mon-Fri weekly move (last Friday's close → today's
        # close) — NOT _finnhub_quote's single-day change, which is what this
        # email used to show mislabeled as "esta semana."
        spy_w = await asyncio.to_thread(_finnhub_weekly_pct, "SPY")
        qqq_w = await asyncio.to_thread(_finnhub_weekly_pct, "QQQ")
        if not spy_w and not qqq_w:
            # Both index fetches failing together points at a transient
            # Finnhub hiccup (rate limit, brief outage) rather than a real
            # "no data" condition — one retry after a short backoff usually
            # recovers. If it still fails, skip sending entirely: a broken
            # email with "—" indices and an AI paragraph admitting it has no
            # data to work with is worse than no email, and previously went
            # out anyway (see the 2026-07-17 incident).
            logger.warning("job_daily_email: SPY/QQQ weekly fetch both failed, retrying once in 30s")
            await asyncio.sleep(30)
            spy_w = await asyncio.to_thread(_finnhub_weekly_pct, "SPY")
            qqq_w = await asyncio.to_thread(_finnhub_weekly_pct, "QQQ")
            if not spy_w and not qqq_w:
                logger.error("job_daily_email: SPY/QQQ weekly fetch failed twice — skipping this send, not sending a dataless email")
                return
        sp_pct = spy_w["pct"] if spy_w else None
        nq_pct = qqq_w["pct"] if qqq_w else None
        sp_px  = spy_w["curr"] if spy_w else None
        nq_px  = qqq_w["curr"] if qqq_w else None

        # ── 2. All users, excluding explicit opt-outs ─────────────────────────
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,email_daily_summary")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("email_daily_summary") is False}

        profiles_res = await run_query(
            db.table("user_profiles").select("user_id,name,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language")
        )
        all_profile_data = [r for r in (profiles_res.data or []) if r["user_id"] not in disabled]
        opted_ids = [r["user_id"] for r in all_profile_data]
        if not opted_ids:
            return

        name_map = {r["user_id"]: r.get("name") or "Inversor" for r in all_profile_data}
        # Nuvos CARE, 2026-09-15: was a raw tier=="premium" map — trial and
        # streak-bonus-premium users got the free-tier email body and were
        # miscounted in the send-log stats below.
        tier_map = {r["user_id"]: _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until")) for r in all_profile_data}
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in all_profile_data}

        # ── 4. Portfolios — premium users only ────────────────────────────────
        premium_uids = {uid for uid in opted_ids if tier_map.get(uid)}
        # Each value is a list of (portfolio_name, positions) groups — one
        # group per portfolio when the user has 2+ portfolios with positions,
        # so a separate email can be sent per portfolio instead of blending
        # their performance together.
        portfolio_map: dict[str, list[tuple]] = {}
        all_tickers: set[str] = set()
        for uid in premium_uids:
            port_res = await run_query(
                db.table("user_portfolio").select("portfolio_name,positions").eq("user_id", uid)
            )
            if port_res.data:
                groups = _split_portfolios_for_weekly_email(port_res.data)
                flat_pos = [p for _, pos in groups for p in pos]
                if flat_pos:
                    portfolio_map[uid] = groups
                    all_tickers.update(p["ticker"] for p in flat_pos if p.get("ticker"))

        # ── 5. Fetch stock prices via Finnhub (Railway-safe, no IP block) ─────
        # Weekly closes (last Friday → today), not _finnhub_quote's single-day
        # change — this whole email is framed as "esta semana," so the
        # portfolio comparison below needs to actually span the week too.
        async def _fq(t: str):
            q = await asyncio.to_thread(_finnhub_weekly_pct, t)
            return t, q

        price_results = await asyncio.gather(*[_fq(t) for t in all_tickers]) if all_tickers else []
        week_prices = {t: {"curr": q["curr"], "prev": q["start"]} for t, q in price_results if q}

        # Company name + logo for the movers section (Diego's 2026-08-21
        # redesign) — fh_profile is Finnhub profile2, cached 24h, so this is
        # one call per unique ticker across the whole run, not per user.
        async def _fmeta(t: str):
            from app.core.finnhub import fh_profile
            profile = await asyncio.to_thread(fh_profile, t)
            return t, profile

        meta_results = await asyncio.gather(*[_fmeta(t) for t in all_tickers]) if all_tickers else []
        ticker_meta: dict[str, dict] = {}
        for t, profile in meta_results:
            if not profile:
                continue
            logo = profile.get("logo")
            if not logo:
                weburl = profile.get("weburl", "")
                if weburl:
                    from urllib.parse import urlparse
                    netloc = urlparse(weburl).netloc.replace("www.", "")
                    logo = f"https://logo.clearbit.com/{netloc}" if netloc else None
            ticker_meta[t] = {"company_name": profile.get("name") or t, "logo_url": logo}

        # ── 6. Collect all unique tickers + watchlist for market wrap context ─
        watch_res   = await run_query(db.table("watchlist").select("user_id,ticker"))
        watch_by_uid: dict[str, set] = {}
        all_watch_tickers: set[str] = set()
        for r in (watch_res.data or []):
            watch_by_uid.setdefault(r["user_id"], set()).add(r["ticker"])
            all_watch_tickers.add(r["ticker"])

        # ── 7. Compute global top movers (all portfolio tickers combined) ─────
        global_movers: list[dict] = []
        for ticker, px in week_prices.items():
            if px.get("prev") and px["prev"] > 0:
                pct = round((px["curr"] - px["prev"]) / px["prev"] * 100, 2)
                global_movers.append({"ticker": ticker, "pct": pct})
        global_movers.sort(key=lambda x: abs(x["pct"]), reverse=True)

        # ── 8. Market Wrap — generated ONCE PER LANGUAGE actually needed among
        # today's recipients (not per user — the narrative is identical for
        # everyone sharing a language, so this stays cheap regardless of how
        # many users are on each).
        needed_langs = {lang_map.get(uid, "es") for uid in opted_ids} or {"es"}
        market_wrap_by_lang: dict[str, str] = {}
        for lang in needed_langs:
            market_wrap_by_lang[lang] = await _generate_market_wrap(
                sp_pct, nq_pct, global_movers, period="semana", language=lang
            )

        # ── 9. Today's earnings from Finnhub — fetched ONCE ──────────────────
        # At 6 PM both BMO (pre-market) and AMC (after-hours early) have likely reported
        all_today_earnings = await asyncio.to_thread(_finnhub_earnings_today, None)

        # Generate AI analysis per unique ticker that reported today, once per
        # needed language (concurrent within each language batch)
        earning_tickers = list(all_today_earnings.keys())
        earnings_ai_map_by_lang: dict[str, dict[str, str]] = {}
        if earning_tickers:
            for lang in needed_langs:
                analyses = await asyncio.gather(
                    *[
                        _generate_earnings_ai_for_email(
                            ticker=t,
                            eps_actual=all_today_earnings[t].get("eps_actual"),
                            eps_estimate=all_today_earnings[t].get("eps_estimate"),
                            beat=all_today_earnings[t].get("beat_eps", False),
                            rev_actual_b=all_today_earnings[t].get("rev_actual_b"),
                            rev_estimate_b=all_today_earnings[t].get("rev_estimate_b"),
                            language=lang,
                        )
                        for t in earning_tickers
                    ],
                    return_exceptions=True,
                )
                earnings_ai_map_by_lang[lang] = {
                    t: (a if isinstance(a, str) else "")
                    for t, a in zip(earning_tickers, analyses)
                }
        else:
            earnings_ai_map_by_lang = {lang: {} for lang in needed_langs}

        # ── 10. Build and send per-user email ─────────────────────────────────
        from datetime import datetime as _dt
        _now = _dt.now()
        week_label_by_lang = {
            "es": f"semana del {_now.day} de {_SPANISH_MONTHS[_now.month - 1]}",
            "en": f"week of {_ENGLISH_MONTHS[_now.month - 1]} {_now.day}",
        }
        sp_str = f"{sp_pct:+.1f}%" if sp_pct is not None else "—"
        nq_str = f"{nq_pct:+.1f}%" if nq_pct is not None else "—"

        sent = 0
        for i, uid in enumerate(opted_ids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.1))

            first      = name_map.get(uid, "Inversor").split()[0]
            is_premium = tier_map.get(uid, False)
            groups     = portfolio_map.get(uid) or [(None, [])]
            watchlist  = watch_by_uid.get(uid, set())
            lang       = lang_map.get(uid, "es")
            multi      = len(groups) > 1

            for portfolio_name, positions in groups:
                subject, html = build_weekly_email_for_user(
                    first=first, is_premium=is_premium, positions=positions, watchlist=watchlist, lang=lang,
                    week_prices=week_prices, ticker_meta=ticker_meta, sp_pct=sp_pct, sp_px=sp_px, nq_pct=nq_pct, nq_px=nq_px,
                    market_wrap_by_lang=market_wrap_by_lang, all_today_earnings=all_today_earnings,
                    earnings_ai_map_by_lang=earnings_ai_map_by_lang, week_label_by_lang=week_label_by_lang,
                    sp_str=sp_str, nq_str=nq_str,
                    portfolio_name=portfolio_name if multi else None,
                )
                await send_email_notification(uid, "weekly_summary", subject, html, db)
                sent += 1
                if multi:
                    await asyncio.sleep(0.3)

        logger.info(
            "Friday email: %d sent (%d premium, %d free) | S&P %s | NQ %s",
            sent, len([u for u in opted_ids if tier_map.get(u)]),
            len([u for u in opted_ids if not tier_map.get(u)]),
            sp_pct, nq_pct,
        )
    except Exception as e:
        logger.error("job_daily_email failed: %s", e)


def build_weekly_email_for_user(
    *, first, is_premium, positions, watchlist, lang,
    week_prices, ticker_meta, sp_pct, sp_px, nq_pct, nq_px,
    market_wrap_by_lang, all_today_earnings, earnings_ai_map_by_lang,
    week_label_by_lang, sp_str, nq_str,
    portfolio_name: str | None = None,
) -> tuple[str, str]:
    """Builds one user's (subject, html) for the Friday weekly-summary email
    — extracted out of job_daily_email's per-user loop so a manual test send
    (notifications.py's /trigger/weekly-summary) can produce the EXACT same
    output a real user gets, instead of a separately-written approximation
    that could quietly drift from what actually ships (2026-08-21, Diego:
    "siento que los correos... no llegan con los datos correctos" — the
    fastest way to find out for real is to reuse the real code, not
    reimplement a look-alike)."""
    from app.services.email_templates import daily_email_v2
    is_en = lang == "en"

    if is_premium and positions:
        # ── Premium: personalized portfolio summary ────────────────────
        enriched: list[dict] = []
        total_val  = 0.0
        total_prev = 0.0
        for p in positions:
            ticker = p.get("ticker")
            shares = float(p.get("shares") or 0)
            if not ticker or not shares or ticker not in week_prices:
                continue
            px    = week_prices[ticker]
            cv    = px["curr"] * shares
            pv    = px["prev"] * shares
            pct   = (px["curr"] - px["prev"]) / px["prev"] * 100 if px["prev"] else 0.0
            d_usd = cv - pv
            total_val  += cv
            total_prev += pv
            meta = ticker_meta.get(ticker, {})
            enriched.append({
                "ticker":        ticker,
                "pct":           round(pct, 2),
                "dollar_change": round(d_usd, 2),
                "total_value":   round(cv, 2),
                "company_name":  meta.get("company_name"),
                "logo_url":      meta.get("logo_url"),
            })

        port_pct = round((total_val - total_prev) / total_prev * 100, 2) if total_prev > 0 else None
        port_usd = round(total_val - total_prev, 2) if total_prev > 0 else None

        sorted_pos  = sorted(enriched, key=lambda x: x["pct"], reverse=True)
        top_gainers = sorted_pos[:3]
        top_losers  = list(reversed(sorted_pos))[:3]

        port_tickers = {p["ticker"] for p in positions if p.get("ticker")}
        relevant_earnings = (port_tickers | watchlist) & set(all_today_earnings.keys())
        earnings_items: list[dict] = []
        for t in sorted(relevant_earnings):
            e = all_today_earnings[t]
            earnings_items.append({
                "ticker":         t,
                "company_name":   t,
                "eps_actual":     e.get("eps_actual"),
                "eps_estimate":   e.get("eps_estimate"),
                "beat_eps":       e.get("beat_eps", False),
                "rev_actual_b":   e.get("rev_actual_b"),
                "rev_estimate_b": e.get("rev_estimate_b"),
                "beat_rev":       e.get("beat_rev", False),
                "hour":           e.get("hour", ""),
                "ai_analysis":    earnings_ai_map_by_lang.get(lang, {}).get(t, ""),
            })

        html = daily_email_v2(
            first_name=first,
            port_pct=port_pct,
            port_usd=port_usd,
            sp_pct=sp_pct,
            sp_px=sp_px,
            nq_pct=nq_pct,
            nq_px=nq_px,
            top_gainers=top_gainers,
            top_losers=top_losers,
            ai_summary="",
            market_wrap=market_wrap_by_lang.get(lang, ""),
            earnings_items=earnings_items,
            period="semana",
            language=lang,
            portfolio_name=portfolio_name,
        )
        sign = "+" if port_pct and port_pct >= 0 else ""
        name_suffix = f" ({portfolio_name})" if portfolio_name else ""
        if is_en:
            subject = (
                f"Your portfolio this week{name_suffix}: {sign}{port_pct:.2f}% — Nuvos AI"
                if port_pct is not None
                else f"Your weekly market summary{name_suffix} — Nuvos AI"
            )
        else:
            subject = (
                f"Tu portafolio esta semana{name_suffix}: {sign}{port_pct:.2f}% — Nuvos AI"
                if port_pct is not None
                else f"Tu resumen semanal del mercado{name_suffix} — Nuvos AI"
            )
    else:
        # ── Free: general market summary for the week ──────────────────
        # Convert plain-text paragraphs to HTML (AI sometimes ignores no-markdown instruction)
        def _plain_to_html(text: str) -> str:
            import re
            text = re.sub(r"#+ ?", "", text)           # strip any markdown headers
            text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
            paras = [p.strip() for p in text.split("\n\n") if p.strip()]
            if not paras:
                paras = [p.strip() for p in text.split("\n") if p.strip()]
            return "".join(f'<p style="color:#d1d5db;font-size:14px;line-height:1.75;margin:0 0 14px">{p}</p>' for p in paras)

        market_body = _plain_to_html(market_wrap_by_lang.get(lang, "")) if market_wrap_by_lang.get(lang) else ""
        sp_color  = "#22c55e" if sp_pct is not None and sp_pct >= 0 else "#ef4444"
        nq_color  = "#22c55e" if nq_pct is not None and nq_pct >= 0 else "#ef4444"
        sp_border = "rgba(34,197,94,0.25)"  if sp_pct is not None and sp_pct >= 0 else "rgba(239,68,68,0.25)"
        nq_border = "rgba(34,197,94,0.25)"  if nq_pct is not None and nq_pct >= 0 else "rgba(239,68,68,0.25)"
        week_label = week_label_by_lang.get(lang, week_label_by_lang["es"])
        fc = _FREE_WEEKLY_COPY.get(lang, _FREE_WEEKLY_COPY["es"])
        html = f"""<!DOCTYPE html>
<html lang="{lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nuvos AI</title></head>
<body style="margin:0;padding:0;background:#0d1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif">
<div style="max-width:580px;margin:0 auto;padding:28px 16px">
  <div style="border-radius:20px;overflow:hidden;border:1px solid #2a2d3a">

    <!-- Header -->
    <div style="background:linear-gradient(135deg,#0d1f14,#0f2a1a);padding:28px 32px;text-align:center;border-bottom:1px solid #1e3a28">
      <img src="https://www.nuvosai.com/logo.png" alt="Nuvos AI" width="48" height="48" style="display:block;margin:0 auto 10px;border-radius:12px"/>
      <p style="margin:0;color:#00d47e;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase">{fc["header_tagline"]}</p>
    </div>

    <!-- Body -->
    <div style="background:#161b27;padding:28px 32px">
      <h1 style="color:#fff;font-size:20px;font-weight:900;margin:0 0 4px;letter-spacing:-0.3px">{fc["greeting"].format(first=first)}</h1>
      <p style="color:#6b7280;font-size:13px;margin:0 0 24px">{fc["subheading"].format(week_label=week_label)}</p>

      <!-- Index cards -->
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin-bottom:24px">
        <tr>
          <td style="width:49%;vertical-align:top;padding-right:6px">
            <div style="background:#111318;border:1px solid {sp_border};border-radius:14px;padding:18px;text-align:center">
              <p style="color:#9ca3af;font-size:10px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;margin:0 0 8px">S&amp;P 500</p>
              <p style="color:{sp_color};font-size:26px;font-weight:900;margin:0;letter-spacing:-0.5px">{sp_str}</p>
              <p style="color:#4b5563;font-size:11px;margin:4px 0 0">{fc["this_week"]}</p>
            </div>
          </td>
          <td style="width:49%;vertical-align:top;padding-left:6px">
            <div style="background:#111318;border:1px solid {nq_border};border-radius:14px;padding:18px;text-align:center">
              <p style="color:#9ca3af;font-size:10px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;margin:0 0 8px">NASDAQ</p>
              <p style="color:{nq_color};font-size:26px;font-weight:900;margin:0;letter-spacing:-0.5px">{nq_str}</p>
              <p style="color:#4b5563;font-size:11px;margin:4px 0 0">{fc["this_week"]}</p>
            </div>
          </td>
        </tr>
      </table>

      <!-- Market wrap narrative -->
      {f'<div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:22px;margin-bottom:20px"><p style="color:#00d47e;font-size:10px;font-weight:800;letter-spacing:1.5px;text-transform:uppercase;margin:0 0 14px">{fc["analysis_header"]}</p>' + market_body + '</div>' if market_body else ''}

      <!-- Premium upsell -->
      <div style="background:linear-gradient(135deg,rgba(0,168,94,0.08),rgba(0,212,126,0.04));border:1px solid rgba(0,212,126,0.2);border-radius:14px;padding:20px;margin-bottom:20px">
        <p style="color:#00d47e;font-size:13px;font-weight:800;margin:0 0 6px">{fc["upsell_title"]}</p>
        <p style="color:#9ca3af;font-size:13px;line-height:1.6;margin:0 0 16px">{fc["upsell_body"]}</p>
        <div style="text-align:center">
          <a href="https://nuvosai.com/portfolio" style="display:inline-block;background:#00d47e;color:#000;font-weight:900;font-size:14px;padding:13px 28px;border-radius:12px;text-decoration:none">{fc["upsell_cta"]}</a>
        </div>
      </div>

      <!-- Footer -->
      <div style="border-top:1px solid #2a2d3a;padding-top:16px;text-align:center">
        <p style="color:#00a85e;font-size:12px;font-weight:700;margin:0 0 4px">{fc["slogan"]}</p>
        <p style="color:#374151;font-size:11px;margin:0">{fc["disclaimer"]}</p>
      </div>
    </div>
  </div>
</div>
</body></html>"""
        subject = fc["subject"].format(sp_str=sp_str, nq_str=nq_str)

    return subject, html


# ── Monthly Report email (1st trading day of the month) ───────────────────

_MONTHLY_EMAIL_COPY = {
    "es": {
        "header_tagline": "Tu resumen mensual",
        "greeting": "Hola {first},",
        "best_label": "Tu mejor jugada",
        "worst_label": "Tu peor jugada",
        "value_label": "Valor de tu portafolio",
        "cta": "Ver tu Monthly Report completo",
        "empty_subheading": "Este mes no tuvimos suficientes datos para calcular tu retorno — pero tu Monthly Report ya tiene el detalle de decisiones e investigación del mes.",
        "slogan": "Decide mejor, cada mes.",
    },
    "en": {
        "header_tagline": "Your monthly recap",
        "greeting": "Hi {first},",
        "best_label": "Your best move",
        "worst_label": "Your worst move",
        "value_label": "Your portfolio value",
        "cta": "See your full Monthly Report",
        "empty_subheading": "We didn't have enough data to compute your return this month — but your Monthly Report already has the month's decisions and research detail.",
        "slogan": "Decide better, every month.",
    },
}


def build_monthly_report_email_for_user(
    *, first: str, month_label: str, year: int, month: int, report: dict, lang: str,
) -> tuple[str, str]:
    """Builds one user's (subject, html) monthly-summary email from a REAL
    get_monthly_report() result (app/services/monthly_report_service.py) —
    same reuse-the-real-computation discipline as build_weekly_email_for_user,
    so this can never quietly show numbers that disagree with the in-app
    Monthly Report the CTA links to."""
    c = _MONTHLY_EMAIL_COPY.get(lang, _MONTHLY_EMAIL_COPY["es"])
    is_en = lang == "en"
    portfolio = report.get("portfolio") or {}
    wealth = report.get("wealth") or {}
    return_pct = portfolio.get("return_pct")
    best = portfolio.get("best_position")
    worst = portfolio.get("worst_position")
    portfolio_value = wealth.get("portfolio_value")

    def _pct_str(p):
        if p is None:
            return "—"
        return f"{p:+.2f}%"

    def _usd_str(v):
        if v is None:
            return "—"
        return f"${v:,.0f}"

    color = "#22c55e" if (return_pct or 0) >= 0 else "#ef4444"
    report_url = "https://www.nuvosai.com/monthly-report"

    mover_rows = ""
    for label, mover in ((c["best_label"], best), (c["worst_label"], worst)):
        if not mover:
            continue
        mv_color = "#22c55e" if (mover.get("move_pct") or 0) >= 0 else "#ef4444"
        name = mover.get("company_name") or mover["ticker"]
        mover_rows += f"""
        <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 0;border-bottom:1px solid #2a2d3a">
          <div>
            <p style="color:#9ca3af;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin:0 0 2px">{label}</p>
            <p style="color:#f3f5f7;font-size:14px;font-weight:700;margin:0">{name} ({mover["ticker"]})</p>
          </div>
          <p style="color:{mv_color};font-size:16px;font-weight:900;margin:0">{_pct_str(mover.get("move_pct"))}</p>
        </div>"""

    subheading = (
        f'<p style="color:{color};font-size:34px;font-weight:900;margin:0 0 4px;letter-spacing:-0.5px">{_pct_str(return_pct)}</p>'
        if return_pct is not None
        else f'<p style="color:#9ca3af;font-size:14px;line-height:1.6;margin:0 0 4px">{c["empty_subheading"]}</p>'
    )

    html = f"""<!DOCTYPE html>
<html lang="{lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nuvos AI</title></head>
<body style="margin:0;padding:0;background:#0d1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif">
<div style="max-width:580px;margin:0 auto;padding:28px 16px">
  <div style="border-radius:20px;overflow:hidden;border:1px solid #2a2d3a">
    <div style="background:linear-gradient(135deg,#0d1f14,#0f2a1a);padding:28px 32px;text-align:center;border-bottom:1px solid #1e3a28">
      <img src="https://www.nuvosai.com/logo.png" alt="Nuvos AI" width="48" height="48" style="display:block;margin:0 auto 10px;border-radius:12px"/>
      <p style="margin:0;color:#00d47e;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase">{c["header_tagline"]}</p>
    </div>
    <div style="background:#161b27;padding:28px 32px">
      <h1 style="color:#fff;font-size:20px;font-weight:900;margin:0 0 4px;letter-spacing:-0.3px">{c["greeting"].format(first=first)}</h1>
      <p style="color:#6b7280;font-size:13px;margin:0 0 20px">{month_label}</p>

      <div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:22px;margin-bottom:20px;text-align:center">
        {subheading}
        {f'<p style="color:#6b7280;font-size:12px;margin:0">{c["value_label"]}: {_usd_str(portfolio_value)}</p>' if portfolio_value is not None else ''}
      </div>

      {f'<div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:8px 22px;margin-bottom:20px">{mover_rows}</div>' if mover_rows else ''}

      <div style="text-align:center;margin-bottom:20px">
        <a href="{report_url}?year={year}&month={month}" style="display:inline-block;background:#00d47e;color:#000;font-weight:900;font-size:14px;padding:13px 28px;border-radius:12px;text-decoration:none">{c["cta"]}</a>
      </div>

      <div style="border-top:1px solid #2a2d3a;padding-top:16px;text-align:center">
        <p style="color:#00a85e;font-size:12px;font-weight:700;margin:0">{c["slogan"]}</p>
      </div>
    </div>
  </div>
</div>
</body></html>"""

    sign = "+" if return_pct is not None and return_pct >= 0 else ""
    if return_pct is not None:
        subject = (
            f"Your month: {sign}{return_pct:.2f}% — Nuvos AI" if is_en
            else f"Tu mes: {sign}{return_pct:.2f}% — Nuvos AI"
        )
    else:
        subject = "Your Monthly Report is ready — Nuvos AI" if is_en else "Tu Monthly Report ya está listo — Nuvos AI"

    return subject, html


async def job_monthly_report_email():
    """9:00 AM ET, first NYSE trading day of the month — premium users get an
    email recap of the month that JUST closed (not the barely-started new
    one), reusing get_monthly_report() (same computation the in-app Monthly
    Report screen shows) so the numbers can never drift from what the CTA
    link takes them to."""
    import pytz
    if not settings.resend_api_key:
        return
    today = datetime.now(pytz.timezone("America/New_York")).date()
    # The report is only accessible on days 1-3 (app/core/monthly_report_window.py),
    # so the email can't wait for a first trading day that lands on the 4th
    # (e.g. the 1st is a Saturday and Monday the 3rd is a holiday): in that
    # case it goes out on the 3rd, the last day the link still works.
    from app.services.market_holidays import is_trading_day
    no_trading_day_yet = today.day == 3 and not any(
        is_trading_day(today.replace(day=d)) for d in (1, 2, 3)
    )
    if not (_is_first_trading_day_of_month(today) or no_trading_day_yet):
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_email_notification
    from app.services.monthly_report_service import get_monthly_report

    db = get_supabase()
    try:
        prev_month_end = today.replace(day=1) - timedelta(days=1)
        year, month = prev_month_end.year, prev_month_end.month

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,email_daily_summary")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("email_daily_summary") is False}
        # Already emailed this month by job_monthly_report_notify_available
        # (they asked to be told when it opens) — don't send the recap twice.
        optin_res = await run_query(
            db.table("feature_notify_optins").select("user_id,notified_at").eq("feature_key", "monthly_report")
        )
        this_month = today.strftime("%Y-%m")
        disabled |= {r["user_id"] for r in (optin_res.data or []) if str(r.get("notified_at") or "")[:7] == this_month}

        profiles_res = await run_query(
            db.table("user_profiles").select("user_id,name,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language")
        )
        # Nuvos CARE, 2026-09-15: was a raw tier=="premium" filter — silently
        # dropped trial/streak-bonus-premium users from the monthly report.
        premium_profiles = [
            r for r in (profiles_res.data or [])
            if r["user_id"] not in disabled and _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until"))
        ]
        if not premium_profiles:
            return

        month_label_map = {
            "es": f"{_SPANISH_MONTHS[month - 1].capitalize()} {year}",
            "en": f"{_ENGLISH_MONTHS[month - 1]} {year}",
        }

        sent = 0
        for i, prof in enumerate(premium_profiles):
            uid = prof["user_id"]
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.1))
            lang = prof.get("preferred_language") or "es"
            first = (prof.get("name") or "Inversor").split()[0]
            try:
                report = await get_monthly_report(uid, year, month, lang=lang)
            except Exception as e:
                logger.warning("job_monthly_report_email: get_monthly_report failed for %s: %s", uid, e)
                continue
            if not report.get("available"):
                continue

            subject, html = build_monthly_report_email_for_user(
                first=first, month_label=month_label_map.get(lang, month_label_map["es"]),
                year=year, month=month, report=report, lang=lang,
            )
            await send_email_notification(uid, "monthly_report", subject, html, db)
            sent += 1

        logger.info("Monthly report email: %d/%d premium users sent (%s-%02d)", sent, len(premium_profiles), year, month)
    except Exception as e:
        logger.error("job_monthly_report_email failed: %s", e)


async def job_sync_connected_brokers():
    """8:10 AM ET daily — for every user with a broker connected by API
    (Plaid: Schwab/Robinhood; IOL; IBKR via Flex, no Plaid), pull holdings and, if they differ
    from the Nuvos portfolio, Arthur offers a one-tap update
    (inbound_import.reconcile_broker_holdings)."""
    from app.core.database import get_supabase, run_query
    from app.core.request_context import current_user_id
    from app.api.routes import brokerage
    from app.services import inbound_import
    try:
        res = await run_query(get_supabase().table("brokerage_connections").select("user_id, provider, institution_name"))
        by_user: dict[str, set] = {}
        for r in res.data or []:
            by_user.setdefault(r["user_id"], set()).add(r["provider"])
        for uid, providers in by_user.items():
            current_user_id.set(uid)
            for provider in providers:
                try:
                    if provider == "plaid":
                        data = await brokerage.get_plaid_holdings(user_id=uid)
                        name = "tu broker"
                    elif provider == "iol":
                        data = await brokerage.get_iol_holdings(user_id=uid)
                        name = "Invertir Online"
                    elif provider == "ibkr_flex":
                        data = await brokerage.get_ibkr_flex_holdings(user_id=uid)
                        name = "Interactive Brokers"
                    else:
                        continue
                    positions = data.get("positions") or []
                    if positions and positions[0].get("institutionName"):
                        name = positions[0]["institutionName"]
                    await inbound_import.reconcile_broker_holdings(uid, name, positions)
                except Exception as e:
                    logger.warning("job_sync_connected_brokers: %s/%s failed: %s", uid, provider, e)
                    from app.services.system_health import log_system_event
                    log_system_event("broker_sync_failed", f"{provider}: {e}", user_id=uid)
    except Exception as e:
        logger.error("job_sync_connected_brokers failed: %s", e)


async def job_apply_stock_splits():
    """7:05 AM ET daily — adjust users' lots for recent stock splits of
    holdings and let Arthur tell them (app/services/corporate_actions.py)."""
    from app.services import corporate_actions
    try:
        await corporate_actions.run_split_adjustments()
    except Exception as e:
        logger.error("job_apply_stock_splits failed: %s", e)


async def job_expire_stale_premium():
    """6:45 AM ET daily — makes `premium_until` actually mean something
    app-wide: downgrades manual Premium grants exactly when their chosen
    duration (30d/60d/90d/120d/1y) runs out, and re-verifies with Stripe
    (never blindly downgrades) any real subscriber whose premium_until
    lapsed without a renewal webhook ever refreshing it. See
    app/services/subscription_expiry.py for why this exists."""
    from app.services import subscription_expiry
    try:
        await subscription_expiry.expire_stale_premium()
    except Exception as e:
        logger.error("job_expire_stale_premium failed: %s", e)


async def job_bill_usage_overage():
    """00:30 UTC on the 1st — charge last month's uso extra (Diego,
    2026-09-29). One Stripe invoice per opted-in user who went past the
    usage included in Premium; idempotent (see usage_overage.bill_period)."""
    from app.services import usage_overage
    try:
        now = datetime.now(timezone.utc)
        prev = now.replace(day=1) - timedelta(days=1)
        await usage_overage.bill_period(prev.strftime("%Y-%m"))
    except Exception as e:
        logger.error("job_bill_usage_overage failed: %s", e)


async def job_monthly_report_notify_available():
    """8:50 AM ET on the 1st — the Monthly Report window opens. Diego,
    2026-09-27: the closed-window screen has an "Avísame cuando abra"
    button (POST /api/monthly-report/notify-me → feature_notify_optins,
    feature_key "monthly_report"); this tells every opted-in user by push
    AND email, once per month (`notified_at`), same recurring pattern as
    job_wrapped_notify_available. Premium users get the same full recap
    email job_monthly_report_email would send (built from the real
    get_monthly_report()), and that job skips them afterward so nobody gets
    it twice; Free users get a short "ya abrió" email.

    Runs 10 minutes before job_monthly_report_email on purpose."""
    import pytz
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push, send_email_notification
    from app.services.monthly_report_service import get_monthly_report
    from app.services.email_templates import _email_wrapper, _nuvos_header

    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        today = datetime.now(pytz.timezone("America/New_York")).date()
        prev_month_end = today.replace(day=1) - timedelta(days=1)
        year, month = prev_month_end.year, prev_month_end.month

        optins_res = await run_query(
            db.table("feature_notify_optins").select("user_id,notified_at").eq("feature_key", "monthly_report")
        )

        def _notified_this_month(v) -> bool:
            if not v:
                return False
            ts = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
            return (ts.year, ts.month) == (now.year, now.month)

        pending = [r["user_id"] for r in (optins_res.data or []) if not _notified_this_month(r.get("notified_at"))]
        if not pending:
            return

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language")
            .in_("user_id", pending)
        )
        profiles = {r["user_id"]: r for r in (prof_res.data or [])}

        sent = 0
        for i, uid in enumerate(pending):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            prof = profiles.get(uid, {})
            lang = prof.get("preferred_language") or "es"
            is_en = lang == "en"
            month_label = (
                f"{_ENGLISH_MONTHS[month - 1]} {year}" if is_en
                else f"{_SPANISH_MONTHS[month - 1].capitalize()} {year}"
            )
            first = (prof.get("name") or ("Investor" if is_en else "Inversor")).split()[0]
            try:
                title = f"📊 Your {month_label} Monthly Report is ready" if is_en else f"📊 Tu Monthly Report de {month_label} ya está listo"
                body = (
                    "See how your month went. It's open until the 3rd."
                    if is_en else
                    "Descubre cómo te fue este mes. Está disponible hasta el día 3."
                )
                await send_push(uid, "monthly_report_available", title, body, {"screen": "monthly-report"}, db)

                html = None
                subject = title
                if _is_premium_user(prof.get("subscription_tier") or "free", prof.get("trial_started_at"), prof.get("streak_bonus_premium_until")):
                    try:
                        report = await get_monthly_report(uid, year, month, lang=lang)
                        if report.get("available"):
                            subject, html = build_monthly_report_email_for_user(
                                first=first, month_label=month_label, year=year, month=month, report=report, lang=lang,
                            )
                    except Exception as e:
                        logger.warning("job_monthly_report_notify_available: report failed for %s: %s", uid, e)
                if html is None:
                    cta = "Open my Monthly Report" if is_en else "Ver mi Monthly Report"
                    text = (
                        f"Hi {first}, your {month_label} Monthly Report just opened. It's available until the 3rd."
                        if is_en else
                        f"Hola {first}, tu Monthly Report de {month_label} ya abrió. Está disponible hasta el día 3."
                    )
                    html = _email_wrapper(
                        _nuvos_header("Monthly Report")
                        + f'<p style="color:#e5e7eb;font-size:15px;line-height:1.6;text-align:center;margin:0 0 24px">{text}</p>'
                        + '<div style="text-align:center"><a href="https://www.nuvosai.com/monthly-report" '
                        + 'style="display:inline-block;background:#00d47e;color:#000;font-weight:800;font-size:14px;'
                        + f'text-decoration:none;border-radius:12px;padding:12px 26px">{cta}</a></div>'
                    )
                await send_email_notification(uid, "monthly_report", subject, html, db)

                await run_query(
                    db.table("feature_notify_optins").update({"notified_at": now.isoformat()})
                    .eq("user_id", uid).eq("feature_key", "monthly_report")
                )
                sent += 1
                await asyncio.sleep(random.uniform(0.05, 0.15))
            except Exception as e:
                logger.warning("job_monthly_report_notify_available: failed for %s: %s", uid, e)

        logger.info("job_monthly_report_notify_available: %d/%d users notified (%s-%02d)", sent, len(pending), year, month)
    except Exception as e:
        logger.error("job_monthly_report_notify_available failed: %s", e)


# ── Annual Wrapped email (Dec 15, when the window opens) ───────────────────

_ANNUAL_EMAIL_COPY = {
    "es": {
        "header_tagline": "Tu Annual ScoreBoard",
        "greeting": "Hola {first},",
        "subheading": "Tu {year} como inversionista, resumido.",
        "growth_label": "Retorno del año",
        "value_label": "Valor de tu portafolio",
        "best_label": "Tu mejor posición",
        "cta": "Ver tu Annual ScoreBoard completo",
        "slogan": "Nuevo año, mejores decisiones.",
    },
    "en": {
        "header_tagline": "Your Annual ScoreBoard",
        "greeting": "Hi {first},",
        "subheading": "Your {year} as an investor, recapped.",
        "growth_label": "Year return",
        "value_label": "Your portfolio value",
        "best_label": "Your best position",
        "cta": "See your full Annual ScoreBoard",
        "slogan": "New year, better decisions.",
    },
}


def build_annual_wrapped_email_for_user(
    *, first: str, wrapped: dict, lang: str,
) -> tuple[str, str]:
    """Builds one user's (subject, html) annual-summary email from a REAL
    compute_wrapped() result (app/api/routes/wrapped.py) — same reuse
    discipline as the weekly/monthly emails, so the numbers here can never
    drift from what the CTA takes them to see in-app."""
    c = _ANNUAL_EMAIL_COPY.get(lang, _ANNUAL_EMAIL_COPY["es"])
    is_en = lang == "en"
    year = wrapped.get("year")
    growth_pct = wrapped.get("growth_pct")
    portfolio_value = wrapped.get("portfolio_value")
    top_positions = wrapped.get("top_positions") or []
    best = top_positions[0] if top_positions else None

    def _pct_str(p):
        return "—" if p is None else f"{p:+.2f}%"

    def _usd_str(v):
        return "—" if v is None else f"${v:,.0f}"

    color = "#22c55e" if (growth_pct or 0) >= 0 else "#ef4444"
    wrapped_url = "https://www.nuvosai.com/wrapped"

    best_block = ""
    if best:
        name = best.get("company_name") or best["ticker"]
        best_block = f"""
      <div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:16px 22px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center">
        <div>
          <p style="color:#9ca3af;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin:0 0 2px">{c["best_label"]}</p>
          <p style="color:#f3f5f7;font-size:14px;font-weight:700;margin:0">{name} ({best["ticker"]})</p>
        </div>
        <p style="color:#22c55e;font-size:16px;font-weight:900;margin:0">{_pct_str(best.get("return_pct"))}</p>
      </div>"""

    html = f"""<!DOCTYPE html>
<html lang="{lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nuvos AI</title></head>
<body style="margin:0;padding:0;background:#0d1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif">
<div style="max-width:580px;margin:0 auto;padding:28px 16px">
  <div style="border-radius:20px;overflow:hidden;border:1px solid #2a2d3a">
    <div style="background:linear-gradient(135deg,#0d1f14,#0f2a1a);padding:28px 32px;text-align:center;border-bottom:1px solid #1e3a28">
      <img src="https://www.nuvosai.com/logo.png" alt="Nuvos AI" width="48" height="48" style="display:block;margin:0 auto 10px;border-radius:12px"/>
      <p style="margin:0;color:#00d47e;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase">✨ {c["header_tagline"]}</p>
    </div>
    <div style="background:#161b27;padding:28px 32px">
      <h1 style="color:#fff;font-size:20px;font-weight:900;margin:0 0 4px;letter-spacing:-0.3px">{c["greeting"].format(first=first)}</h1>
      <p style="color:#6b7280;font-size:13px;margin:0 0 20px">{c["subheading"].format(year=year)}</p>

      <div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:22px;margin-bottom:20px;text-align:center">
        <p style="color:#9ca3af;font-size:10px;font-weight:700;letter-spacing:1px;text-transform:uppercase;margin:0 0 8px">{c["growth_label"]}</p>
        <p style="color:{color};font-size:34px;font-weight:900;margin:0 0 4px;letter-spacing:-0.5px">{_pct_str(growth_pct)}</p>
        <p style="color:#6b7280;font-size:12px;margin:0">{c["value_label"]}: {_usd_str(portfolio_value)}</p>
      </div>

      {best_block}

      <div style="text-align:center;margin-bottom:20px">
        <a href="{wrapped_url}" style="display:inline-block;background:#00d47e;color:#000;font-weight:900;font-size:14px;padding:13px 28px;border-radius:12px;text-decoration:none">{c["cta"]}</a>
      </div>

      <div style="border-top:1px solid #2a2d3a;padding-top:16px;text-align:center">
        <p style="color:#00a85e;font-size:12px;font-weight:700;margin:0">{c["slogan"]}</p>
      </div>
    </div>
  </div>
</div>
</body></html>"""

    sign = "+" if growth_pct is not None and growth_pct >= 0 else ""
    if growth_pct is not None:
        subject = (
            f"Your {year} return: {sign}{growth_pct:.2f}% — Nuvos AI" if is_en
            else f"Tu retorno de {year}: {sign}{growth_pct:.2f}% — Nuvos AI"
        )
    else:
        subject = f"Your Annual ScoreBoard is ready — Nuvos AI" if is_en else f"Tu Annual ScoreBoard ya está listo — Nuvos AI"

    return subject, html


async def job_wrapped_email():
    """9:00 AM ET, December 15 — the Wrapped window opens (same trigger as
    job_wrapped_notify_available's push, but this reaches EVERY user, not
    just push opt-ins) with an email recap linking into the full in-app
    Annual ScoreBoard. Reuses compute_wrapped() (app/api/routes/wrapped.py)
    — the exact same computation /api/wrapped/annual serves — so the
    numbers here can never disagree with what the CTA takes them to."""
    if not settings.resend_api_key:
        return
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_email_notification
    from app.api.routes.wrapped import compute_wrapped
    from app.core.wrapped_window import wrapped_year_for

    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        year = wrapped_year_for(now)

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,email_daily_summary")
        )
        disabled = {p["user_id"] for p in (prefs_res.data or []) if p.get("email_daily_summary") is False}

        profiles_res = await run_query(
            db.table("user_profiles").select("user_id,name,preferred_language")
        )
        recipients = [r for r in (profiles_res.data or []) if r["user_id"] not in disabled]
        if not recipients:
            return

        sent = 0
        for i, prof in enumerate(recipients):
            uid = prof["user_id"]
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.1))
            lang = prof.get("preferred_language") or "es"
            first = (prof.get("name") or "Inversor").split()[0]
            try:
                wrapped = await compute_wrapped(uid, now, year)
            except Exception as e:
                logger.warning("job_wrapped_email: compute_wrapped failed for %s: %s", uid, e)
                continue

            subject, html = build_annual_wrapped_email_for_user(first=first, wrapped=wrapped, lang=lang)
            await send_email_notification(uid, "annual_scoreboard", subject, html, db)
            sent += 1

        logger.info("Annual ScoreBoard email: %d/%d users sent (year=%s)", sent, len(recipients), year)
    except Exception as e:
        logger.error("job_wrapped_email failed: %s", e)


async def get_price_alert_why_with_diagnostics(ticker: str, pct: float, price: float) -> dict:
    """The exact WHY-resolution logic job_portfolio_alerts uses per mover —
    factored out so an admin test endpoint can produce the identical
    "Portfolio alerts WHY diagnostic" log line on demand, for a ticker/pct
    chosen right now, instead of needing to wait for a real market mover to
    exercise this same code path. Returns the raw per-stage data too (not
    just the final string) so a caller building a diagnostic JSON response
    doesn't have to re-run the same Perplexity/Finnhub/Claude calls again."""
    from app.services.price_alert_service import NO_CATALYST, search_price_catalyst, generate_price_alert_why

    news = await asyncio.to_thread(_fetch_ticker_news, ticker)
    web_context = await search_price_catalyst(ticker, pct)
    if not web_context and not news:
        why = NO_CATALYST
        logger.info(
            "Portfolio alerts WHY diagnostic — %s (%+.2f%%): finnhub_news=0, "
            "perplexity_context_len=0 -> NO_CATALYST (no data from either source at all)",
            ticker, pct,
        )
    else:
        why = await generate_price_alert_why(ticker, pct, price, news, extra_context=web_context)
        # Full preview even when data WAS found — if this still shows a real
        # catalyst in the raw text but `why` comes back NO_CATALYST anyway,
        # that proves it's Claude's judgment call being too strict, not a
        # missing-data problem, and the fix is in generate_price_alert_why's
        # prompt rather than anything upstream.
        logger.info(
            "Portfolio alerts WHY diagnostic — %s (%+.2f%%): finnhub_news=%d, "
            "perplexity_context_len=%d, perplexity_preview=%r, finnhub_headlines=%r -> result=%r",
            ticker, pct, len(news), len(web_context), web_context[:500],
            [n.get("headline", n) if isinstance(n, dict) else n for n in news][:5], why,
        )
    return {"why": why, "finnhub_news": news, "perplexity_context": web_context}


def _fetch_intraday_prices(tickers_list: list[str]) -> dict[str, dict]:
    """Fetch intraday prices via Nasdaq API (real-time, no API key, works from
    cloud IPs). Primary: api.nasdaq.com/api/quote/{sym}/info — returns
    lastSalePrice + netChange. prev = curr - netChange (official previous
    close equivalent). Fallback: Finnhub for any tickers Nasdaq doesn't cover.

    Shared by job_portfolio_alerts and job_target_price_alerts — both need
    the same production-safe price source (plain yfinance silently returns
    nothing from Railway's cloud IP, see the now-deleted check_custom_price_
    alerts, which used it and never actually fired a single alert).

    Fetches concurrently (thread pool), not one ticker at a time — 2026-12-17:
    a serial loop over a real production universe (~100 tickers, up to 2x5s
    each) blew past the 90s cap just added around this call, so the job gave
    up and sent ZERO price-mover pushes instead of just running a bit slow.
    Concurrency turns that into one wall-clock pass instead of N sequential
    ones."""
    import requests
    from concurrent.futures import ThreadPoolExecutor, as_completed

    result: dict[str, dict] = {}
    tickers_clean = list(set(tickers_list))
    if not tickers_clean:
        return result

    HEADERS = {
        "User-Agent": (
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept": "application/json",
        "Accept-Language": "en-US,en;q=0.9",
    }

    def _fetch_one(sym: str) -> tuple[str, dict | None]:
        for assetclass in ("stocks", "etf"):
            try:
                r = requests.get(
                    f"https://api.nasdaq.com/api/quote/{sym}/info",
                    params={"assetclass": assetclass},
                    headers=HEADERS,
                    timeout=5,
                )
                if r.status_code != 200:
                    continue
                d    = r.json()["data"]["primaryData"]
                curr = float(d["lastSalePrice"].replace("$", "").replace(",", ""))
                net  = float(d["netChange"].replace("+", "").replace(",", ""))
                prev = curr - net
                if curr > 0 and prev > 0:
                    return sym, {"curr": curr, "prev": prev}
            except Exception:
                pass
        return sym, None

    with ThreadPoolExecutor(max_workers=40) as pool:
        for sym, data in pool.map(_fetch_one, tickers_clean):
            if data:
                result[sym] = data

    # Finnhub fallback for tickers Nasdaq API missed (e.g. BRK-B, ETFs) — also
    # concurrent, for the same reason as the Nasdaq pass above.
    missing = [t for t in tickers_clean if t not in result]
    if missing:
        try:
            from app.core.finnhub import fh_quote as _fh_q
            with ThreadPoolExecutor(max_workers=10) as pool:
                futures = {pool.submit(_fh_q, t): t for t in missing}
                for fut in as_completed(futures):
                    t = futures[fut]
                    try:
                        q = fut.result()
                        if q and q.get("price") and q.get("prev_close"):
                            result[t] = {"prev": q["prev_close"], "curr": q["price"]}
                    except Exception:
                        pass
        except Exception as e:
            logger.warning("Finnhub fallback: %s", e)

    return result


async def job_portfolio_alerts():
    """Every 5 min weekday market hours — push price movers (≥2%) for portfolio + watchlist.
    Thin wrapper: the real logic is _job_portfolio_alerts_impl, bounded by an
    overall timeout here as a last-resort guard — see its 2026-12-17 comment.
    Without this, a hang anywhere inside (even one already individually
    timed-out, like the price fetch) blocks every subsequent scheduled run
    forever, since the scheduler only allows 1 running instance at a time."""
    try:
        await asyncio.wait_for(_job_portfolio_alerts_impl(), timeout=240.0)
    except asyncio.TimeoutError:
        logger.error("job_portfolio_alerts: TIMED OUT after 240s overall — aborting so the next scheduled run isn't blocked")


async def _job_portfolio_alerts_impl():
    """All users (no premium gate). Batch-fetches all tickers once, fans out per user.
    Each ticker deduplicates per-user per-day via dedup key price_mover_{ticker}.
    Never groups multiple tickers into one notification — each mover is its
    own push, enqueued (not sent immediately) so that a user with several
    simultaneous movers gets them ~5 minutes apart instead of all at once."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import enqueue_push
    import random

    if _is_market_holiday_today():
        logger.info("job_portfolio_alerts skipped: market holiday")
        return

    db = get_supabase()
    try:
        # 1. Discover all eligible users: anyone with a push token OR watchlist/portfolio data.
        # Don't gate on notification_preferences — users who never opened settings still deserve alerts.
        # Pull explicit prefs where they exist; default everything to ON for users without a prefs row.
        prefs_res = await run_query(
            db.table("notification_preferences")
            .select("user_id,push_portfolio_alerts,push_watchlist_alerts")
        )
        explicit_prefs: dict[str, dict] = {p["user_id"]: p for p in (prefs_res.data or [])}

        # All users who have any push channel (Expo mobile OR web push browser)
        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token").neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids_pa: set[str] = {r["user_id"] for r in (token_res.data or [])} if token_res.data else set()
        web_res_pa = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids_pa: set[str] = {r["user_id"] for r in (web_res_pa.data or [])}
        token_uids: set[str] = expo_uids_pa | web_uids_pa

        # All users who have watchlist entries
        watch_uid_res = await run_query(db.table("watchlist").select("user_id"))
        watch_uids: set[str] = {r["user_id"] for r in (watch_uid_res.data or [])}

        # All users who have portfolio data
        port_uid_res = await run_query(db.table("user_portfolio").select("user_id"))
        port_uids: set[str] = {r["user_id"] for r in (port_uid_res.data or [])}

        # All users who have paper trading (Simulador) positions — free users can
        # still hold a paper portfolio from a past premium/trial period (soft lock
        # only blocks NEW trades, not viewing), so they're eligible for alerts too,
        # same as real-portfolio holders.
        paper_uid_res = await run_query(
            db.table("user_paper_trading").select("user_id,positions")
        )
        paper_positions_by_uid: dict[str, list] = {
            r["user_id"]: (r.get("positions") or [])
            for r in (paper_uid_res.data or []) if r.get("positions")
        }
        paper_uids: set[str] = set(paper_positions_by_uid.keys())

        # Union: every user who has something to alert on and a way to receive it
        all_candidate_uids = token_uids & (watch_uids | port_uids | paper_uids)
        # Also include users from explicit prefs even without a token (they may have web push sub)
        all_candidate_uids |= set(explicit_prefs.keys()) & (watch_uids | port_uids | paper_uids)

        if not all_candidate_uids:
            return

        def _wants_portfolio(uid: str) -> bool:
            return explicit_prefs.get(uid, {}).get("push_portfolio_alerts", True)

        def _wants_watchlist(uid: str) -> bool:
            return explicit_prefs.get(uid, {}).get("push_watchlist_alerts", True)

        # 2. Collect tickers + position details per user (portfolio + paper + watchlist)
        user_tickers: dict[str, dict] = {}  # uid → {"port": {ticker: {shares, avg_cost}}, "paper": {...}, "watch": set}
        all_tickers: set[str] = set()

        for uid in all_candidate_uids:
            port_positions:  dict[str, dict] = {}
            paper_positions: dict[str, dict] = {}
            watch_set:  set[str] = set()

            if _wants_portfolio(uid) and uid in port_uids:
                port_res = await run_query(
                    db.table("user_portfolio").select("positions").eq("user_id", uid)
                )
                if port_res.data:
                    pos = _agg_positions(port_res.data or [])
                    port_positions = _agg_positions_by_ticker(pos)

            # Paper trading (Simulador) — same "portfolio alerts" preference toggle
            # governs it (it's the user's portfolio, just simulated).
            if _wants_portfolio(uid) and uid in paper_uids:
                paper_positions = {
                    (p.get("ticker") or "").upper(): {
                        "shares": float(p.get("shares") or 0),
                        "avg_cost": float(p.get("avgPrice") or p.get("avg_price") or 0),
                    }
                    for p in paper_positions_by_uid.get(uid, []) if p.get("ticker")
                }

            if _wants_watchlist(uid) and uid in watch_uids:
                watch_res = await run_query(
                    db.table("watchlist").select("ticker").eq("user_id", uid)
                )
                watch_set = (
                    {r["ticker"] for r in (watch_res.data or [])}
                    - set(port_positions.keys()) - set(paper_positions.keys())
                )

            if port_positions or paper_positions or watch_set:
                user_tickers[uid] = {"port": port_positions, "paper": paper_positions, "watch": watch_set}
                all_tickers |= set(port_positions.keys()) | set(paper_positions.keys()) | watch_set

        if not all_tickers:
            return

        # 3. Fetch intraday prices via the shared Nasdaq/Finnhub helper (see
        #    _fetch_intraday_prices above job_portfolio_alerts). This loop is
        #    sequential and per-ticker (8s timeout x 2 asset classes each) with
        #    no bound of its own, so a day with many slow/uncovered tickers can
        #    take tens of minutes — capped here so this job always finishes (or
        #    bails) well inside its own 5-min scheduling cadence, instead of
        #    hanging and blocking every subsequent run (2026-12-17 incident:
        #    stuck since 9:30am ET, skipped every run after).
        try:
            prices = await asyncio.wait_for(
                asyncio.to_thread(_fetch_intraday_prices, list(all_tickers)),
                timeout=120.0,
            )
        except asyncio.TimeoutError:
            logger.error("Portfolio alerts: price fetch TIMED OUT after 120s (%d tickers) — skipping this run", len(all_tickers))
            return
        logger.info("Portfolio alerts: fetched %d/%d tickers", len(prices), len(all_tickers))
        if not prices:
            logger.warning("Portfolio alerts: price fetch returned empty")
            return

        # 4. Filter tickers that moved ≥3.70% vs yesterday's close
        movers: dict[str, float] = {}
        for ticker, px in prices.items():
            pct = round((px["curr"] - px["prev"]) / px["prev"] * 100, 2)
            if abs(pct) >= 3.70:
                movers[ticker] = pct

        logger.info("Portfolio alerts: %d movers ≥3.70%%: %s",
                    len(movers), {t: f"{p:+.1f}%" for t, p in movers.items()})
        if not movers:
            return

        # 5. Pre-generate WHY explanations — 1 Claude call per mover, reused across users.
        # Tickers with no specific catalyst are stored as NO_CATALYST and skipped for premium users;
        # free users still get a plain price-move notification without the WHY.
        #
        # This job runs every 5 min for ~6.5 market hours (~78 runs/day). A ticker that
        # stays a mover for hours used to pay for a fresh Perplexity search + 2 Haiku
        # calls (WHY + EN translation) on EVERY one of those runs, even though the
        # answer barely changes and the push itself only ever fires once per user per
        # day (should_send_price_alert below). Caching per ticker per ET trading day
        # cuts that to exactly 1 generation per ticker per day, no matter how long it
        # stays elevated or how many users hold it.
        from app.core.cache import cache_get, cache_set
        from app.services.notification_engine import _today_et
        from app.services.price_alert_service import (
            NO_CATALYST, WHY_CALL_FAILED, should_send_price_alert, translate_why_to_english,
        )
        ticker_why:     dict[str, str] = {}
        ticker_why_en:  dict[str, str] = {}
        ticker_title:   dict[str, str] = {}
        today_et = _today_et()

        ticker_title_list = await asyncio.gather(
            *(asyncio.to_thread(_company_name, t) for t in movers)
        )
        ticker_title = dict(zip(movers.keys(), ticker_title_list))

        # 2026-12-17, Diego ("NO PUEDEN FALLAR"): this used to run one ticker
        # at a time — each uncached ticker costs a real Perplexity search +
        # Claude call (~6-7s), so a busy day with 30 movers took 3-4+ minutes
        # sequentially and blew through job_portfolio_alerts' overall 240s
        # timeout before ever reaching the per-user push loop below, losing
        # every push for that run. Bounded concurrency (6 at a time) keeps
        # per-ticker Perplexity/Claude load sane while cutting wall-clock
        # time roughly 6x.
        why_semaphore = asyncio.Semaphore(6)

        async def _resolve_why(ticker: str, pct: float) -> None:
            cache_key = f"price_why:{ticker}:{today_et}"
            cached = cache_get(cache_key)
            if cached:
                ticker_why[ticker] = cached["why"]
                if cached.get("why_en"):
                    ticker_why_en[ticker] = cached["why_en"]
                return
            async with why_semaphore:
                price = prices[ticker]["curr"]
                why = (await get_price_alert_why_with_diagnostics(ticker, pct, price))["why"]
            if why == WHY_CALL_FAILED:
                # Diego, 2026-10-26: confirmed live — a transient Claude
                # failure (bad/rotating API key, timeout) used to be
                # written to the 12h cache below as if it were a
                # confirmed "no catalyst" finding, so one bad run
                # poisoned every ticker it touched for the rest of the
                # trading day. This run's users still get the graceful
                # "no clear catalyst" copy (better than a raw error
                # sentinel in a push), but NOTHING is cached, so the
                # very next run (5 min later) tries again fresh instead
                # of being stuck on the failure for 12h.
                logger.warning("Portfolio alerts: WHY call failed for %s — sending generic copy this run, NOT caching so the next run retries", ticker)
                from app.services.system_health import log_system_event
                log_system_event("price_alert_why_failed", f"{ticker} ({pct:+.2f}%)")
                ticker_why[ticker] = NO_CATALYST
                return
            ticker_why[ticker] = why
            why_en = None
            if why == NO_CATALYST:
                logger.info("Portfolio alerts: no catalyst for %s — premium users will not receive this", ticker)
            else:
                why_en = await translate_why_to_english(why)
                ticker_why_en[ticker] = why_en
            # TTL well past market close but short of the next trading day, so a
            # stale answer never survives to bias tomorrow's re-generation.
            cache_set(cache_key, {"why": why, "why_en": why_en, "pct": pct}, ttl=12 * 3600)
            # 2026-10-21, Diego: removed the separate "does this threaten
            # your thesis" fundamentals verdict (margins/ROIC/FCF judgment)
            # that used to be appended here — he wants only the real reason
            # for the move, nothing else. See price_alert_service.py's
            # generate_price_alert_why docstring/prompt, now allowed a
            # fuller ~140-char reason instead of squeezing room for both.

        await asyncio.gather(*(_resolve_why(t, pct) for t, pct in movers.items()))

        # 6. Batch-fetch user profiles (name + tier + trial + language) once
        all_uids  = list(user_tickers.keys())
        prof_res  = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,preferred_language,streak_bonus_premium_until")
            .in_("user_id", all_uids)
        )
        user_meta: dict[str, dict] = {
            r["user_id"]: {
                "is_premium": _is_premium_user(r.get("subscription_tier", "free"), r.get("trial_started_at"), r.get("streak_bonus_premium_until")),
                "language": r.get("preferred_language") or "es",
            }
            for r in (prof_res.data or [])
        }

        # 7. Fan out — portfolio vs watchlist distinction + premium vs free
        sent = 0
        for uid, sets in user_tickers.items():
            meta      = user_meta.get(uid, {"is_premium": False, "language": "es"})
            is_prem   = meta["is_premium"]
            is_en     = meta.get("language", "es") == "en"
            port_map  = sets["port"]
            paper_map = sets["paper"]
            # Portfolio tickers ranked first (user owns them — higher priority),
            # then paper trading (simulated but still "their" positions), then watchlist.
            port_movers  = sorted(set(port_map.keys()) & movers.keys(),
                                  key=lambda t: abs(movers[t]), reverse=True)
            paper_movers = sorted(set(paper_map.keys()) & movers.keys(),
                                  key=lambda t: abs(movers[t]), reverse=True)
            watch_movers = sorted(sets["watch"] & movers.keys(),
                                  key=lambda t: abs(movers[t]), reverse=True)
            ranked = (
                [(t, "port") for t in port_movers]
                + [(t, "paper") for t in paper_movers]
                + [(t, "watch") for t in watch_movers]
            )
            # Spaces this user's own movers-this-run ~5 min apart (0, 300,
            # 600s...) instead of firing them all within the same second —
            # only counts tickers that actually get enqueued below, so a
            # ticker skipped by should_send_price_alert doesn't waste a slot.
            queue_index = 0

            for ticker, source in ranked:
                try:
                    pct          = movers[ticker]
                    price        = prices[ticker]["curr"]
                    title        = ticker_title[ticker]
                    is_paper     = source == "paper"
                    screen       = "paper" if is_paper else ("portfolio" if source == "port" else "watchlist")

                    why = ticker_why_en[ticker] if (is_en and ticker in ticker_why_en) else ticker_why[ticker]
                    emoji = _move_emoji(ticker, pct)
                    verb = ("rose" if is_en else "subió") if pct >= 0 else ("fell" if is_en else "bajó")
                    # Title carries the company name ("Micron Technology"); the body
                    # leads with the ticker instead — "MU subió +4.78%" — since the
                    # user reads tickers faster than full names once already looking
                    # at a specific stock's alert. Always 2 decimals for precision.
                    prefix = f"{emoji} {ticker} {verb} {pct:+.2f}%"

                    # Dollar impact on the user's actual position — matches the
                    # already-agreed push format (WHY + dollar impact for
                    # portfolio/paper positions). Watchlist tickers have no
                    # shares data, so they never get this appended.
                    if source in ("port", "paper"):
                        pos_map = port_map if source == "port" else paper_map
                        shares = (pos_map.get(ticker) or {}).get("shares") or 0
                        if shares > 0:
                            delta = shares * (price - prices[ticker]["prev"])
                            sign = "+" if delta >= 0 else "-"
                            prefix += f" ({sign}${abs(delta):,.0f})"
                    # Paper trading gets its own dedup key and category so it never
                    # shares — or steals — the same-day budget from a real holding
                    # of the same ticker; it also never displaces a real-portfolio
                    # alert for the same ticker, both are sent.
                    push_category = f"price_mover_paper_{ticker}" if is_paper else f"price_mover_{ticker}"

                    # Hard cap of one push per ticker per user per day — applies to
                    # free AND premium alike (this used to only gate premium users,
                    # so free users got re-pinged on every 5-min cycle a ticker
                    # stayed a mover, and premium users could still get a second
                    # "here's why" correction later the same day).
                    if not await should_send_price_alert(uid, ticker, db, category=push_category):
                        continue

                    if is_prem:
                        if why == NO_CATALYST:
                            body = (
                                f"{prefix} — no clear catalyst, possible market volatility."
                                if is_en else
                                f"{prefix} — sin catalizador claro, posible volatilidad de mercado."
                            )
                        else:
                            body = f"{prefix} {why}."
                    else:
                        # Free tier — plain price alert, no WHY
                        body = (
                            f"{prefix}. Activate Premium to see why."
                            if is_en else
                            f"{prefix}. Activa Premium para ver por qué."
                        )

                    # Simulated position — tag the copy so it's never confused with real money.
                    if is_paper:
                        body += " (Simulador)" if not is_en else " (Simulator)"

                    await enqueue_push(
                        uid,
                        push_category,
                        title, body,
                        {"ticker": ticker, "change_pct": pct, "price": price, "screen": screen},
                        delay_seconds=queue_index * 300,
                        db=db,
                    )
                    queue_index += 1
                    sent += 1
                    await asyncio.sleep(random.uniform(0.05, 0.2))
                except Exception as e:
                    # One ticker's bad data must never take down the rest of
                    # this user's alerts, or every other user still to come
                    # in this run — same class of bug as job_market_close's
                    # missing per-user guard.
                    logger.error("job_portfolio_alerts: failed for user %s ticker %s: %s", uid, ticker, e)

        logger.info("Portfolio alerts: %d movers, %d pushes sent", len(movers), sent)
    except Exception as e:
        logger.error("job_portfolio_alerts failed: %s", e)


async def job_target_price_alerts():
    """Every 5 min weekday market hours. Thin wrapper, same reasoning as
    job_portfolio_alerts: an overall timeout here as a last-resort guard so a
    hang anywhere inside can't block every subsequent scheduled run forever
    (scheduler allows only 1 running instance of this job at a time)."""
    try:
        await asyncio.wait_for(_job_target_price_alerts_impl(), timeout=240.0)
    except asyncio.TimeoutError:
        logger.error("job_target_price_alerts: TIMED OUT after 240s overall — aborting so the next scheduled run isn't blocked")


async def _job_target_price_alerts_impl():
    """Checks every un-triggered price_alerts row ("Mi Precio Objetivo", stock
    detail screen) against the live price and pushes when the price enters
    the user's saved target (single price or range).

    Replaces the old check_custom_price_alerts/scan_and_notify_all_users
    path (removed from notification_service.py) — that path was never
    actually scheduled anywhere and fetched prices via plain yfinance, which
    silently returns nothing from Railway's cloud IP in production, so it
    never fired a single real alert. This job reuses the same Nasdaq/Finnhub
    price source and enqueue_push delivery path job_portfolio_alerts already
    proved out in production.

    Each alert fires at most once: triggered_at is set the moment it fires,
    and the row is excluded from future runs until the user re-saves (edits)
    their target, which resets triggered_at to NULL (see price_alerts.py's
    create_alert — upsert-by-ticker always writes triggered_at=None)."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import enqueue_push
    from app.services.price_alert_service import should_send_price_alert
    import random

    if _is_market_holiday_today():
        logger.info("job_target_price_alerts skipped: market holiday")
        return

    db = get_supabase()
    try:
        alerts_res = await run_query(
            db.table("price_alerts").select("*").is_("triggered_at", "null")
        )
        alerts = alerts_res.data or []
        if not alerts:
            return

        all_tickers = {a["ticker"] for a in alerts}
        # Same hang risk/cap as job_portfolio_alerts above — see its comment.
        try:
            prices = await asyncio.wait_for(
                asyncio.to_thread(_fetch_intraday_prices, list(all_tickers)),
                timeout=120.0,
            )
        except asyncio.TimeoutError:
            logger.error("job_target_price_alerts: price fetch TIMED OUT after 120s (%d tickers) — skipping this run", len(all_tickers))
            return
        if not prices:
            logger.warning("job_target_price_alerts: price fetch returned empty")
            return

        uids = list({a["user_id"] for a in alerts})
        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,preferred_language")
            .in_("user_id", uids)
        )
        lang_by_uid: dict[str, str] = {
            r["user_id"]: (r.get("preferred_language") or "es") for r in (prof_res.data or [])
        }

        queue_index_by_uid: dict[str, int] = {}
        sent = 0
        for alert in alerts:
            try:
                ticker = alert["ticker"]
                price = (prices.get(ticker) or {}).get("curr")
                if price is None:
                    continue

                condition = alert["condition"]
                if condition == "above":
                    hit = price >= alert["target_price"]
                elif condition == "below":
                    hit = price <= alert["target_price"]
                else:  # "range"
                    hit = alert["target_price"] <= price <= alert["target_price_high"]
                if not hit:
                    continue

                uid = alert["user_id"]
                if not await should_send_price_alert(uid, ticker, db, category=f"price_target_{ticker}"):
                    continue

                is_en = lang_by_uid.get(uid, "es") == "en"
                company = await asyncio.to_thread(_company_name, ticker)
                if condition == "range":
                    low, high = alert["target_price"], alert["target_price_high"]
                    range_label = f"${low:,.2f}-${high:,.2f}"
                    title = f"🎯 {ticker} en tu precio objetivo" if not is_en else f"🎯 {ticker} hit your target price"
                    body = (
                        f"{company} está en ${price:,.2f}, dentro de tu rango objetivo {range_label}."
                        if not is_en else
                        f"{company} is at ${price:,.2f}, within your target range {range_label}."
                    )
                else:
                    title = f"🎯 {ticker} en tu precio objetivo" if not is_en else f"🎯 {ticker} hit your target price"
                    body = (
                        f"{company} está en ${price:,.2f}, tu objetivo era ${alert['target_price']:,.2f}."
                        if not is_en else
                        f"{company} is at ${price:,.2f}, your target was ${alert['target_price']:,.2f}."
                    )

                queue_index = queue_index_by_uid.get(uid, 0)
                await enqueue_push(
                    uid,
                    f"price_target_{ticker}",
                    title, body,
                    {"ticker": ticker, "price": price, "condition": condition,
                     "target_price": alert["target_price"], "target_price_high": alert.get("target_price_high"),
                     "screen": "stock_detail"},
                    delay_seconds=queue_index * 300,
                    db=db,
                )
                queue_index_by_uid[uid] = queue_index + 1

                await run_query(
                    db.table("price_alerts")
                    .update({"triggered_at": datetime.now(timezone.utc).isoformat()})
                    .eq("id", alert["id"])
                )
                sent += 1
                await asyncio.sleep(random.uniform(0.05, 0.2))
            except Exception as e:
                logger.error("job_target_price_alerts: failed for alert %s: %s", alert.get("id"), e)

        logger.info("job_target_price_alerts: %d/%d alerts triggered", sent, len(alerts))
    except Exception as e:
        logger.error("job_target_price_alerts failed: %s", e)


_WEEKLY_SCREENER_PENDING_KEY = "weekly_screener:pending_batch:v1"
_WEEKLY_SCREENER_PENDING_TTL = 48 * 3600  # same window submit_candidate_blurb_batch's pending marker uses


async def job_weekly_screener_generate():
    """8:00 AM ET Sunday — submits ONE Anthropic Message Batch covering
    every Premium user's Screener Semanal request (see app/api/routes/
    screener.py's weekly_picks / _generate_weekly_picks_for_user — the real
    personalized engine behind WeeklyScreenerCard.tsx / MobileWeeklyScreener
    .tsx). A batch is NOT synchronous (minutes to hours) — this submits and
    returns; job_poll_weekly_screener_batch finalizes each user's cache +
    push + email once it completes.

    2026-08-21 cost-optimization pass: this used to call
    ai_service.generate_weekly_picks() once per user, synchronously, in a
    loop — "the single highest-leverage recurring Claude cost in the app"
    per this job's own prior docstring, since it fires on a clock for every
    Premium user whether or not they ever open the card. The Batches API is
    50% cheaper and this content is never needed synchronously (pre-
    generated hours before market open), so there's no real tradeoff —
    same exact prompts/guardrails, same weekly cadence, just submitted as
    one batch instead of N sequential calls. Mirrors undervalued_screener_
    service.refresh_undervalued_screener's already-proven batch pattern.

    REPLACES the old Wed/Sat "Oportunidades para ti" push, which used a
    separate, cheaper but far less personalized Haiku call over a hardcoded
    per-risk-tier ticker universe with no repeat-avoidance and no hard
    risk-tier guardrail — single weekly cadence now, backed by the real
    Screener Semanal engine (deep profile/mentor/quiz context, a hard
    per-risk-tier exclude-list, and a rolling "don't repeat last 3 weeks'
    picks" history, see generate_weekly_picks in ai_service.py)."""
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    from app.core.cache import cache_get, cache_set
    from app.services import ai_service
    from app.api.routes.screener import (
        UNIVERSE, _fetch_batch, _get_user_profile_safe, _weekly_history_key,
    )

    db = get_supabase()
    try:
        already_pending = cache_get(_WEEKLY_SCREENER_PENDING_KEY)
        if already_pending:
            # Same real duplicate-spend guard submit_candidate_blurb_batch
            # uses — a manual retrigger or two redeploys close together
            # must never submit a second full batch while one's still
            # pending and silently orphan the first one's cost.
            logger.warning(
                "job_weekly_screener_generate: batch %s already pending — skipping resubmission",
                already_pending.get("batch_id"),
            )
            return

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_ai_recommendations", True)
        )
        pref_uids = {u["user_id"] for u in (prefs_res.data or [])}
        if not pref_uids:
            return

        # Premium-only — the Screener Semanal card itself is Premium-locked in-app.
        profiles_res = await run_query(
            db.table("user_profiles")
            .select("user_id,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language")
            .in_("user_id", list(pref_uids))
        )
        uids = [
            r["user_id"] for r in (profiles_res.data or [])
            if _is_premium_user(r.get("subscription_tier"), r.get("trial_started_at"), r.get("streak_bonus_premium_until"))
        ]
        if not uids:
            return

        lang_map   = {r["user_id"]: (r.get("preferred_language") or "es") for r in (profiles_res.data or [])}
        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}

        # Fetch the whole universe once (cached ~4h per-ticker inside _fetch_one) — reused across every user below.
        stocks = await asyncio.to_thread(_fetch_batch, UNIVERSE)
        stocks.sort(key=lambda x: x.get("score", 0), reverse=True)

        # Build one batch request per user — same per-user personalization
        # (profile, owned tickers, don't-repeat history) the old synchronous
        # loop used, just assembled up front instead of interleaved with
        # individual Claude calls.
        items: list[dict] = []
        meta_by_user: dict[str, dict] = {}
        for i, uid in enumerate(uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(1)

            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            owned = [p["ticker"] for p in _agg_positions(port_res.data or []) if p.get("ticker")]

            recent = cache_get(_weekly_history_key(uid)) or []
            candidates_all = [s for s in stocks if s["ticker"] not in owned]
            candidates = [s for s in candidates_all if s["ticker"] not in recent] or candidates_all
            profile = await _get_user_profile_safe(uid)
            risk = profile.risk_tolerance if profile else "moderado"

            items.append({"user_id": uid, "candidates": candidates, "profile": profile, "existing": owned, "recent": recent})
            meta_by_user[uid] = {"risk": risk, "existing": owned, "recent": recent, "candidates": candidates}

        if not items:
            return

        batch_id = await ai_service.submit_weekly_picks_batch(items)
        cache_set(_WEEKLY_SCREENER_PENDING_KEY, {
            "batch_id": batch_id, "meta_by_user": meta_by_user, "lang_map": lang_map, "auth_users": auth_users,
        }, _WEEKLY_SCREENER_PENDING_TTL)
        logger.info("job_weekly_screener_generate: submitted batch %s for %d users — job_poll_weekly_screener_batch will finalize", batch_id, len(items))
    except Exception as e:
        logger.error("job_weekly_screener_generate failed: %s", e)


async def job_poll_weekly_screener_batch():
    """Runs frequently (see scheduler registration) — checks whether
    job_weekly_screener_generate's Sunday batch has completed; if so,
    finalizes every user's cache + sends their push + email, exactly what
    the old synchronous per-user loop used to do inline, just moved to
    fire once the batch is done instead of once per Claude call. Mirrors
    undervalued_screener_service.poll_and_finalize_undervalued_screener_
    batch's pattern."""
    from app.core.database import get_supabase, run_query
    from app.core.cache import cache_get, cache_set, cache_delete
    from app.services import ai_service
    from app.services.notification_engine import send_push
    from app.services.email_service import send_email
    from app.api.routes.screener import _weekly_cache_key, _weekly_history_key, _WEEKLY_TTL, _WEEKLY_HISTORY_MAX, _WEEKLY_HISTORY_TTL

    pending = cache_get(_WEEKLY_SCREENER_PENDING_KEY)
    if not pending:
        return
    batch_id = pending.get("batch_id")
    if not batch_id:
        cache_delete(_WEEKLY_SCREENER_PENDING_KEY)
        return

    try:
        batch = await ai_service.client.messages.batches.retrieve(batch_id)
    except Exception as exc:
        logger.error("job_poll_weekly_screener_batch: failed to check batch %s status: %s", batch_id, exc)
        return
    if batch.processing_status != "ended":
        logger.info("job_poll_weekly_screener_batch: batch %s still processing (%s)", batch_id, batch.processing_status)
        return

    meta_by_user = pending.get("meta_by_user") or {}
    lang_map     = pending.get("lang_map") or {}
    auth_users   = pending.get("auth_users") or {}

    try:
        results_by_user = await ai_service.parse_weekly_picks_batch_results(batch_id, meta_by_user)
    except Exception as exc:
        logger.error("job_poll_weekly_screener_batch: failed to parse batch %s results: %s", batch_id, exc)
        cache_delete(_WEEKLY_SCREENER_PENDING_KEY)
        return

    db = get_supabase()
    sent = 0
    for uid, result in results_by_user.items():
        cache_set(_weekly_cache_key(uid), result, ttl=_WEEKLY_TTL)

        new_tickers = [p["ticker"] for p in result.get("picks", []) if p.get("ticker")]
        if new_tickers:
            recent = meta_by_user.get(uid, {}).get("recent") or []
            updated_history = (new_tickers + [t for t in recent if t not in new_tickers])[:_WEEKLY_HISTORY_MAX]
            cache_set(_weekly_history_key(uid), updated_history, ttl=_WEEKLY_HISTORY_TTL)

        is_en = lang_map.get(uid, "es") == "en"
        title = "📊 Your Screener Semanal is ready" if is_en else "📊 Tu Screener Semanal está listo"
        body = (
            "5 new ideas picked for your profile — research deeply before investing in any of them."
            if is_en else
            "5 ideas nuevas elegidas para tu perfil — investiga a fondo antes de invertir en cualquiera de ellas."
        )
        await send_push(uid, "weekly_screener", title, body, {"screen": "portfolio"}, db)
        sent += 1

        # Email — same real picks the in-app card shows, not a separate generation.
        email_addr = auth_users.get(uid)
        picks = (result.get("picks") or [])[:5]
        if email_addr and picks:
            pick_rows = "".join(
                f'<div style="padding:14px 0;border-bottom:1px solid #1e2235">'
                f'<div style="display:flex;align-items:center;gap:12px">'
                f'<span style="background:#00d47e22;color:#00d47e;font-size:13px;font-weight:900;width:28px;height:28px;border-radius:8px;display:flex;align-items:center;justify-content:center;flex-shrink:0">{idx+1}</span>'
                f'<div><span style="color:#fff;font-size:16px;font-weight:800">{pk.get("ticker","")}</span>'
                f'<span style="color:#6b7280;font-size:13px;margin-left:8px">{pk.get("name","")}</span></div>'
                f'</div>'
                f'<p style="color:#9ca3af;font-size:12.5px;line-height:1.6;margin:8px 0 0 40px">{pk.get("why","")}</p>'
                f'</div>'
                for idx, pk in enumerate(picks)
            )
            disclaimer = result.get("disclaimer") or (
                "This is educational content, not financial advice. Research deeply before investing."
                if is_en else
                "Esto es contenido educativo, no asesoría financiera. Investiga a fondo antes de invertir."
            )
            theme = result.get("week_theme") or ""
            if is_en:
                html = f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nuvos AI</title></head>
<body style="margin:0;padding:0;background:#0d1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif">
<div style="max-width:580px;margin:0 auto;padding:28px 16px">
  <div style="border-radius:20px;overflow:hidden;border:1px solid #2a2d3a">
    <div style="background:linear-gradient(135deg,#0d1f14,#0f2a1a);padding:28px 32px;text-align:center;border-bottom:1px solid #1e3a28">
      <img src="https://www.nuvosai.com/logo.png" alt="Nuvos AI" width="48" height="48" style="display:block;margin:0 auto 10px;border-radius:12px"/>
      <p style="margin:0;color:#00d47e;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase">Nuvos AI · Screener Semanal</p>
    </div>
    <div style="background:#161b27;padding:28px 32px">
      <h1 style="color:#fff;font-size:20px;font-weight:900;margin:0 0 4px;letter-spacing:-0.3px">Your 5 ideas for this week 📊</h1>
      <p style="color:#6b7280;font-size:13px;margin:0 0 20px">{theme}</p>
      <div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:8px 16px;margin-bottom:20px">
        {pick_rows}
      </div>
      <div style="text-align:center;margin-bottom:20px">
        <a href="https://nuvosai.com/portfolio" style="display:inline-block;background:#00d47e;color:#000;font-weight:900;font-size:14px;padding:13px 28px;border-radius:12px;text-decoration:none">Open Screener Semanal →</a>
      </div>
      <div style="border-top:1px solid #2a2d3a;padding-top:16px;text-align:center">
        <p style="color:#374151;font-size:11px;margin:0">{disclaimer}</p>
      </div>
    </div>
  </div>
</div>
</body></html>"""
            else:
                html = f"""<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nuvos AI</title></head>
<body style="margin:0;padding:0;background:#0d1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif">
<div style="max-width:580px;margin:0 auto;padding:28px 16px">
  <div style="border-radius:20px;overflow:hidden;border:1px solid #2a2d3a">
    <div style="background:linear-gradient(135deg,#0d1f14,#0f2a1a);padding:28px 32px;text-align:center;border-bottom:1px solid #1e3a28">
      <img src="https://www.nuvosai.com/logo.png" alt="Nuvos AI" width="48" height="48" style="display:block;margin:0 auto 10px;border-radius:12px"/>
      <p style="margin:0;color:#00d47e;font-size:11px;font-weight:800;letter-spacing:2px;text-transform:uppercase">Nuvos AI · Screener Semanal</p>
    </div>
    <div style="background:#161b27;padding:28px 32px">
      <h1 style="color:#fff;font-size:20px;font-weight:900;margin:0 0 4px;letter-spacing:-0.3px">Tus 5 ideas para esta semana 📊</h1>
      <p style="color:#6b7280;font-size:13px;margin:0 0 20px">{theme}</p>
      <div style="background:#111318;border:1px solid #2a2d3a;border-radius:14px;padding:8px 16px;margin-bottom:20px">
        {pick_rows}
      </div>
      <div style="text-align:center;margin-bottom:20px">
        <a href="https://nuvosai.com/portfolio" style="display:inline-block;background:#00d47e;color:#000;font-weight:900;font-size:14px;padding:13px 28px;border-radius:12px;text-decoration:none">Abrir Screener Semanal →</a>
      </div>
      <div style="border-top:1px solid #2a2d3a;padding-top:16px;text-align:center">
        <p style="color:#374151;font-size:11px;margin:0">{disclaimer}</p>
      </div>
    </div>
  </div>
</div>
</body></html>"""
            subject = "📊 Your 5 investment ideas for this week — Nuvos AI" if is_en else "📊 Tus 5 ideas de inversión para esta semana — Nuvos AI"
            try:
                await send_email(email_addr, subject, html)
            except Exception as e:
                logger.warning("Weekly screener email failed for %s: %s", uid, e)

    cache_delete(_WEEKLY_SCREENER_PENDING_KEY)
    logger.info("job_poll_weekly_screener_batch: finalized batch %s — %d sent across %d users", batch_id, sent, len(results_by_user))


async def job_refresh_undervalued_screener():
    """12:05 PM ET Sunday — precomputes the real DCF-backed "Oportunidades"
    (Top Opportunities) screener across the curated ticker universe,
    rotating which 5 candidates are featured first this week (see
    undervalued_screener_service._rotate_featured_order — the same real
    candidates, just a different 5 up front so it doesn't look identical
    week after week). This job ONLY refreshes the data the in-app
    Oportunidades screen reads — no notification of its own. Distinct from
    job_weekly_screener_generate (8am ET Sunday), which is the separate,
    per-user-personalized "Screener Semanal" pipeline and owns the only
    Sunday opportunities-style push.

    Diego, 2026-09-11 (cost audit, absolute rule): "en horario post-mercado
    no se pueden gastar tokens" — no exception, including this job's own
    real, intentional weekly AI blurb generation. This fires Sunday, when
    the market is ALWAYS closed, so submit_blurbs is gated to _is_market_
    open() same as every other AI-spending path on this screen — meaning,
    as scheduled today, this run never actually submits a blurb batch
    anymore (still does the real, free DCF/roster refresh every week).
    Candidates keep last week's real blurb (or none) until either an
    explicit admin trigger (/admin/refresh-undervalued-screener, run
    during market hours) generates fresh ones, or this job's schedule is
    deliberately moved to a weekday market-hours slot — Diego's call, not
    assumed here."""
    from app.api.routes.market import _is_market_open
    from app.services.undervalued_screener_service import refresh_undervalued_screener
    try:
        await refresh_undervalued_screener(submit_blurbs=_is_market_open())
    except Exception as e:
        logger.error("job_refresh_undervalued_screener failed: %s", e)


async def job_poll_undervalued_screener_batch():
    """Every 10 minutes — cost optimization (see /Users/diegoarria/.claude/
    plans/cosmic-munching-crown.md): the weekly Oportunidades refresh now
    SUBMITS its candidate-blurb generation as one Anthropic Message Batch
    (50% cheaper, plus prompt-caching reads) instead of looping ~60-110
    sequential Claude calls inline — a batch can take minutes to hours to
    complete, so it can't be awaited inside the Sunday cron tick itself.
    This job just checks whether a batch is pending and, once Anthropic
    reports it `ended`, finalizes the Oportunidades cache. A no-op (near-
    instant) on every tick where nothing is pending — which is almost
    always, since a refresh only submits a batch when at least one
    featured candidate has new earnings to reflect."""
    from app.services.undervalued_screener_service import poll_and_finalize_undervalued_screener_batch
    try:
        await poll_and_finalize_undervalued_screener_batch()
    except Exception as e:
        logger.error("job_poll_undervalued_screener_batch failed: %s", e)


async def job_reconcile_pending_account_deletions():
    """Every 15 minutes — App Review audit 2026-11-14, point 6: finishes
    any 'Eliminar cuenta' request that died between its atomic data-wipe
    RPC and the final Supabase Auth delete (process crash, deploy
    restart, network drop) — see migration 126 and
    reconcile_pending_account_deletions's own docstring in auth.py. A
    near-instant no-op on every tick where nothing is stuck, which is
    almost always."""
    from app.api.routes.auth import reconcile_pending_account_deletions
    try:
        result = await reconcile_pending_account_deletions()
        if result["reconciled"] or result["failed"]:
            logger.warning("job_reconcile_pending_account_deletions: %s", result)
    except Exception as e:
        logger.error("job_reconcile_pending_account_deletions failed: %s", e)


async def job_vault_reconcile():
    """Every 15 minutes — Nuvos Vault (D.7.2-III): runs every reconcile_*/
    prune_* in vault_reconciliation_service.reconcile_all(), indexing
    investment_decisions/investment_graph_events/library_items/
    user_investment_theses/user_financial_goals into vault_events (the
    Vault Timeline) and pruning deleted source rows. Each source already
    isolates its own failures (D.7.2-I fix to reconcile_all — one
    source's error never stops the others in the same tick), and every
    write is dedup_key-idempotent, so a near-instant no-op on every tick
    where nothing changed — almost always, given today's real usage —
    is the expected steady state, same shape as
    job_reconcile_pending_account_deletions above."""
    from app.services.vault_reconciliation_service import reconcile_all
    try:
        result = await reconcile_all()
        active = {k: v for k, v in result.items() if isinstance(v, dict) and (v.get("processed") or v.get("removed"))}
        if active:
            logger.info("job_vault_reconcile: %s", active)
        errored = {k: v for k, v in result.items() if isinstance(v, dict) and "error" in v}
        if errored:
            logger.error("job_vault_reconcile: source(s) failed: %s", errored)
    except Exception as e:
        logger.error("job_vault_reconcile failed: %s", e)


async def job_refresh_macro_calendar():
    """6:00 AM ET daily — refreshes the Watchlist calendar's macro-economic
    events layer (FOMC, CPI, NFP, GDP, PMIs, jobless claims, etc.) from FMP's
    economic-calendar API into macro_economic_events + the read cache. No
    notification of any kind — display-only data refresh, mirrors
    job_refresh_undervalued_screener's shape."""
    from app.services.macro_calendar_service import refresh_macro_calendar
    try:
        await refresh_macro_calendar()
    except Exception as e:
        logger.error("job_refresh_macro_calendar failed: %s", e)


_QUICK_ANALYSIS_PREWARM_TICKER = "AAPL"

# The Oportunidades screen's most-searched names — kept deliberately small
# (Diego: cost-conscious, ~$2/day LLM budget) rather than the full screener
# universe. Prewarmed on a schedule so a search for any of these is a cache
# hit (<1s) for BOTH tiers instead of paying the live ~15-20s FMP/Finnhub
# fetch (+ a Claude call for Premium) on whichever user happens to search
# it first. AAPL stays first/separate as the screen's hardcoded default
# view (_DEFAULT_VI_TICKER), guaranteed warm regardless of this list.
_QUICK_ANALYSIS_POPULAR_TICKERS = [
    "AAPL", "MSFT", "GOOGL", "AMZN", "NVDA", "META", "TSLA", "BRK.B",
    "JPM", "V", "JNJ", "WMT", "PG", "MA", "HD", "DIS", "NFLX", "KO", "PEP", "XOM",
]


def _market_currently_open_et() -> bool:
    """Intraday check (9:30am-4:00pm ET, Mon-Fri) — distinct from
    _is_market_open_today/_is_market_holiday_today, which only check
    whether TODAY is a trading day at all, not the current clock time.
    Used to keep the two prewarm jobs below from running (and starving
    the scheduler for 10+ minutes, see their 2026-12-17 comments) during
    actual market hours, when real-time price alerts matter far more than
    a cache refresh for the free quick-analysis screen."""
    import pytz
    now_et = datetime.now(pytz.timezone("America/New_York"))
    if now_et.weekday() >= 5:
        return False
    open_t  = now_et.replace(hour=9, minute=30, second=0, microsecond=0)
    close_t = now_et.replace(hour=16, minute=0, second=0, microsecond=0)
    return open_t <= now_et <= close_t


async def _cache_get_resilient(cache_get_fn, key: str):
    """Real bug fixed 2026-09-11: these prewarm jobs fire immediately on
    every worker.py restart (next_run_time=now, by design — so a fresh
    deploy never leaves the default view cold for up to 6h). The very
    first Redis calls right after a fresh process boot are exactly when a
    transient connection hiccup is most likely — and app.core.cache.
    cache_get() silently treats ANY Redis exception as "no value" and
    falls back to this process's own (empty) in-memory dict, not "unsure,
    ask again." For most callers that's the right degrade-gracefully
    behavior; for these specific jobs it meant a real cache entry in
    Redis got silently ignored, "looked" cold, and triggered a real paid
    Claude rebuild — confirmed live: a burst of ~40 unnecessary
    quick_valuation_summary calls (~$1.20) in one worker restart, with
    zero real users involved. One retry after a short pause survives a
    one-off hiccup without meaningfully slowing this already-infrequent
    (every 6h) job."""
    val = cache_get_fn(key)
    if val:
        return val
    await asyncio.sleep(1.5)
    return cache_get_fn(key)


async def job_prewarm_quick_analysis_default():
    """Runs at 9:35am and 3:35pm ET on trading days (see its scheduler
    registration) to guarantee the Oportunidades screen's most-
    searched tickers (see _QUICK_ANALYSIS_POPULAR_TICKERS) are NEVER cold
    in cache — FREE tier only (see screener._quick_analysis_cache_key's
    tier param — 2026-09-07: "los guests y free nunca jamás pueden gastar
    tokens en esta pantalla", so the free entry must be prewarmed too, or
    a first-time free search of a popular ticker would still cache-miss
    and block on a live DCF compute instead of a sub-1s hit).

    Diego, 2026-09-11: the Premium/AI tier used to be prewarmed here too,
    gated to market hours — but even gated, a full cold-cache run across
    20 tickers x 2 langs was real, unavoidable, ~$1.30 the moment it fired
    (confirmed live). Diego's call: stop prewarming Premium's AI narrative
    on a schedule entirely — a real Premium user's own live search still
    generates and caches it (same 90-day cache, same zero-extra-cost
    reuse for every later visitor), so cost now tracks actual demand
    instead of a blanket refresh nobody may even be about to use.

    Each ticker's DCF is only actually recomputed (re-billing FMP/
    Finnhub) when it has reported new earnings since the cached copy was
    built, same check the /quick-analysis route itself does on every
    cache hit (see screener._latest_reported_earnings_period). Most runs
    are a cheap no-op per ticker/lang: one lightweight earnings-period
    check, no full recompute."""
    from app.api.routes.screener import (
        _build_quick_analysis, _latest_reported_earnings_period, _quick_analysis_cache_key, _QUICK_ANALYSIS_CACHE_TTL,
    )
    from app.core.cache import cache_get, cache_set

    if _is_market_holiday_today():
        logger.info("job_prewarm_quick_analysis_default skipped: market holiday")
        return
    if _market_currently_open_et():
        # 2026-12-17: this job fires immediately on every worker restart
        # (next_run_time=now, by design — see _cache_get_resilient's
        # docstring). Its 40 sequential awaited calls (20 tickers x 2 langs,
        # each up to ~20s) ran for 10+ minutes straight after a restart
        # during market hours and starved job_portfolio_alerts/
        # job_target_price_alerts of their own 5-min scheduler ticks the
        # whole time (confirmed live: zero price-mover pushes sent for that
        # whole window) — those jobs' misfire_grace_time=1 means a missed
        # tick is gone for good, not caught up later. During market hours,
        # real user traffic already keeps this cache warm organically, so
        # skipping here trades a theoretical rare cold-cache miss for
        # never again blocking live price alerts.
        logger.info("job_prewarm_quick_analysis_default skipped: market currently open (real traffic keeps cache warm; avoids starving price-alert jobs)")
        return

    for ticker in _QUICK_ANALYSIS_POPULAR_TICKERS:
        for lang in ("es", "en"):
            try:
                cache_key = _quick_analysis_cache_key(ticker, lang, tier="free")
                cached = await _cache_get_resilient(cache_get, cache_key)
                if cached:
                    current_period = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
                    if not current_period or current_period == cached.get("_earnings_period"):
                        continue  # still the same reported quarter — nothing to do
                result = await _build_quick_analysis(ticker, lang, use_ai=False)
                cache_set(cache_key, result, _QUICK_ANALYSIS_CACHE_TTL)
            except Exception as e:
                logger.error("job_prewarm_quick_analysis_default(%s, %s) failed: %s", ticker, lang, e)


async def job_prewarm_company_diagnostic_popular():
    """Same reasoning as job_prewarm_quick_analysis_default, for the
    CompanyDiagnosticCard (/company-diagnostic) — fired in parallel with
    quick-analysis for the same search on the Oportunidades screen, so a
    popular ticker must be warm here too or the screen still blocks on this
    second, slower (~15s uncached) call even after quick-analysis itself is
    instant. FREE tier only — see job_prewarm_quick_analysis_default's
    2026-09-11 note: Premium's AI narrative is no longer prewarmed on a
    schedule, only generated (and cached 90 days) on a real Premium
    user's own live search."""
    from app.api.routes.screener import (
        _company_diagnostic_cache_key, _company_diagnostic_result, _latest_reported_earnings_period,
    )
    from app.core.cache import cache_get

    if _is_market_holiday_today():
        logger.info("job_prewarm_company_diagnostic_popular skipped: market holiday")
        return
    if _market_currently_open_et():
        # Same reasoning/incident as job_prewarm_quick_analysis_default's
        # 2026-12-17 comment above — this job is the other half of that
        # same restart-triggered storm (it starts 5 min after restart,
        # right as the first one is often still running).
        logger.info("job_prewarm_company_diagnostic_popular skipped: market currently open (real traffic keeps cache warm; avoids starving price-alert jobs)")
        return

    for ticker in _QUICK_ANALYSIS_POPULAR_TICKERS:
        for lang in ("es", "en"):
            try:
                cache_key = _company_diagnostic_cache_key(ticker, lang, tier="free")
                cached = await _cache_get_resilient(cache_get, cache_key)
                if cached:
                    current_period = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
                    if not current_period or current_period == cached.get("_earnings_period"):
                        continue  # still the same reported quarter — nothing to do
                # _company_diagnostic_result already does its own cache_get/cache_set
                # under this same key — reuse it directly rather than duplicating its
                # build+cache_set logic here.
                await _company_diagnostic_result(ticker, lang, None, use_ai=False)
            except Exception as e:
                logger.error("job_prewarm_company_diagnostic_popular(%s, %s) failed: %s", ticker, lang, e)


_BACKFILL_LOCK_KEY = "job_backfill_company_valuations_lock:v1"
_BACKFILL_LOCK_TTL_S = 600  # 10 min — generous for one small batch, short enough a crashed tick self-heals


async def job_backfill_company_valuations_batch():
    """Nuvos Radar structural fix, 2026-10-27. The 2026-10-27 read-only
    audit found that company_valuation_service.py's backfill_universe()
    — paced, FMP-budget-aware, cross-process-locked, "never demote a
    valid row" by construction, fully built since the 2026-10-20/21
    persistence work — has never actually been called against the full
    927-ticker UNIVERSE anywhere in this codebase. That is the entire
    reason only 21/927 tickers carried a persisted valuation: coverage
    was a pure side effect of which tickers happened to get real user
    traffic (job_prewarm_company_diagnostic_popular's 20-ticker list),
    never a deliberate process. This job is that deliberate process.

    Runs ONE small, paced slice of the pending backlog per tick — never
    the full 927 in a single call, which would run for hours inside one
    scheduler invocation and block this job's own future ticks. Fully
    resumable without any in-memory or Redis-only cursor: the pending/
    retry/stale classification (get_pending_tickers) is re-derived fresh
    from company_valuations on every tick, so a crash, redeploy, or
    manual stop between ticks loses no progress — the next tick just
    re-reads the real DB state.

    Disabled by default (BACKFILL_ENABLED unset) so this cannot start
    spending FMP/Finnhub/Yahoo quota the moment it deploys. Diego turns
    it on only after reviewing BACKFILL_DRY_RUN=true's report — see the
    2026-10-27 backfill deliverable doc for the exact criteria.

    Env vars (all optional, safe defaults):
      BACKFILL_ENABLED             "true" to actually run (default: off)
      BACKFILL_DRY_RUN             "true" to only log bucket counts +
                                    the next slice, zero external calls,
                                    zero writes, regardless of ENABLED
      BACKFILL_BATCH_SIZE          tickers processed per tick (default 5)
      BACKFILL_MAX_TICKERS_PER_MINUTE  pacing passed to backfill_universe
                                    (default 2.0 — see that function's
                                    own docstring for the FMP-quota math)
      BACKFILL_TICKER_ALLOWLIST    2026-10-27 pilot control: comma-separated
                                    tickers. When set, every ticker NOT in
                                    this list is categorically excluded from
                                    classification and processing — not just
                                    deprioritized — regardless of what else
                                    is pending in the full 927 universe. Used
                                    for the 10-ticker controlled pilot; unset
                                    (default) means the full universe.
      BACKFILL_FULL_SNAPSHOT       2026-10-29, migration 117 extension:
                                    "true" makes this job build and persist
                                    the FULL rendered diagnostic (score,
                                    pillars, competitor/sector comparison,
                                    fair-PE breakdown — everything
                                    CompanyDiagnosticCard.tsx renders), not
                                    just the numeric valuation. Default
                                    "false" preserves today's exact
                                    numeric-only behavior unchanged. See
                                    compute_full_diagnostic_valuation's
                                    docstring — still never calls Claude/
                                    ai_service regardless of this flag.
    """
    import os
    from app.api.routes.screener import UNIVERSE
    from app.core.cache import acquire_lock, release_lock
    from app.services.company_valuation_service import (
        backfill_universe, circuit_is_open, get_pending_tickers,
    )

    dry_run = os.getenv("BACKFILL_DRY_RUN", "false").strip().lower() == "true"
    enabled = os.getenv("BACKFILL_ENABLED", "false").strip().lower() == "true"
    if not enabled and not dry_run:
        return  # the common case until Diego explicitly opts in

    batch_size = int(os.getenv("BACKFILL_BATCH_SIZE", "5"))
    max_per_minute = float(os.getenv("BACKFILL_MAX_TICKERS_PER_MINUTE", "2.0"))
    full_snapshot = os.getenv("BACKFILL_FULL_SNAPSHOT", "false").strip().lower() == "true"

    allowlist_raw = os.getenv("BACKFILL_TICKER_ALLOWLIST", "").strip()
    if allowlist_raw:
        allowlist = {t.strip().upper() for t in allowlist_raw.split(",") if t.strip()}
        all_tickers = [c["ticker"] for c in UNIVERSE if c["ticker"].upper() in allowlist]
        logger.info("job_backfill_company_valuations_batch: ALLOWLIST active — restricted to %s", sorted(all_tickers))
    else:
        all_tickers = [c["ticker"] for c in UNIVERSE]
    buckets = await get_pending_tickers(all_tickers, full_snapshot=full_snapshot)
    priority = buckets["no_valuation"] + buckets["retry_eligible"] + buckets["stale"] + buckets.get("missing_snapshot", [])

    if dry_run:
        logger.info(
            "job_backfill_company_valuations_batch DRY RUN (full_snapshot=%s) — universe=%d no_valuation=%d "
            "retry_eligible=%d backing_off=%d stale=%d missing_snapshot=%d already_valid=%d — next %d would be processed: %s",
            full_snapshot, len(all_tickers), len(buckets["no_valuation"]), len(buckets["retry_eligible"]),
            len(buckets["backing_off"]), len(buckets["stale"]), len(buckets.get("missing_snapshot", [])),
            len(buckets["already_valid"]), batch_size, priority[:batch_size],
        )
        return

    if not priority:
        logger.info("job_backfill_company_valuations_batch: nothing pending — universe fully covered")
        return

    if circuit_is_open():
        logger.warning("job_backfill_company_valuations_batch: circuit breaker open — skipping this tick")
        return

    token = acquire_lock(_BACKFILL_LOCK_KEY, ttl=_BACKFILL_LOCK_TTL_S, fail_closed_on_redis_error=True)
    if token is None:
        logger.info("job_backfill_company_valuations_batch: another run already in progress — skipping this tick")
        return
    try:
        slice_ = priority[:batch_size]
        results = await backfill_universe(slice_, max_tickers_per_minute=max_per_minute, full_snapshot=full_snapshot)
        logger.info("job_backfill_company_valuations_batch: processed %d tickers — %s", len(slice_), results)
    finally:
        release_lock(_BACKFILL_LOCK_KEY, token)


async def job_refresh_company_diagnostic_earnings_freshness():
    """Nuvos Radar P0 latency fix, 2026-11-10. `screener.py`'s
    `_company_diagnostic_result` used to call `_latest_reported_earnings_period`
    (a Finnhub round trip, up to 8s on its own 12h-cold cache) on EVERY
    cache hit, not just misses — confirmed live as a direct contributor to
    the 9-11s latency some fichas showed even with a perfectly good cached
    diagnostic (KO: same `_valuation_computed_at` across repeated calls,
    still ~9s, because this check ran again each time). That inline check
    is now gone from the interactive path entirely.

    This job is where that capability moved to: a cache hit now trusts its
    cached data unconditionally for freshness-of-earnings-period purposes.
    New-earnings-report detection instead happens here, on a schedule, for
    the bounded set of tickers that currently carry a persisted valuation
    (company_valuations, is_current=true) — the same universe the backfill
    job already walks. When a ticker's real latest reported period (per
    Finnhub) differs from what's stamped on its live public-cache entries
    (`_earnings_period`, written by the interactive path on its last real
    build), this invalidates just that ticker's 4 cache keys via the same
    targeted `_invalidate_public_diagnostic_cache` the publish-time fix
    uses — never a bulk flush. The NEXT real visit then rebuilds live,
    exactly as before; this job changes WHEN the staleness is detected
    (on a schedule, cheap and bounded), not WHETHER it ever is.

    2026-11-25 (Fase 1, activación de las 53 empresas): the exact same
    inline check and fix were still present in quick-analysis's own
    cache-hit path — this job now checks and invalidates ITS 4 cache keys
    too (via `_invalidate_public_quick_analysis_cache`), independently per
    ticker (a ticker can be stale for one endpoint's keys and not the
    other's, since each stamps its own `_earnings_period` on its own last
    real build).

    Deliberately conservative about scope: only tickers with a current
    persisted valuation are checked (this job doesn't invent new tickers
    to process), and only the cache is touched — company_valuations rows
    are never written or altered here.

    Disabled by default (EARNINGS_FRESHNESS_SWEEP_ENABLED unset) — same
    discipline as BACKFILL_ENABLED: this is new scheduled Finnhub traffic,
    so Diego opts in explicitly rather than it starting silently the
    moment this deploys.

    Env vars (all optional, safe defaults):
      EARNINGS_FRESHNESS_SWEEP_ENABLED   "true" to actually run (default: off)
      EARNINGS_FRESHNESS_SWEEP_BATCH_SIZE  tickers checked per tick (default 20)
      EARNINGS_FRESHNESS_SWEEP_TICKER_ALLOWLIST  comma-separated tickers;
                                          when set, restricts this sweep to
                                          exactly that list (same allowlist
                                          discipline as the backfill job).
    """
    enabled = os.getenv("EARNINGS_FRESHNESS_SWEEP_ENABLED", "false").strip().lower() == "true"
    if not enabled:
        return

    from app.api.routes.screener import (
        UNIVERSE, _latest_reported_earnings_period, _company_diagnostic_cache_key,
        _quick_analysis_cache_key, _invalidate_public_quick_analysis_cache,
    )
    from app.core.cache import cache_get
    from app.services.company_valuation_service import (
        get_persisted_valuation, normalize_ticker_symbol,
        _invalidate_public_diagnostic_cache,
    )

    batch_size = int(os.getenv("EARNINGS_FRESHNESS_SWEEP_BATCH_SIZE", "20"))
    allowlist_raw = os.getenv("EARNINGS_FRESHNESS_SWEEP_TICKER_ALLOWLIST", "").strip()
    if allowlist_raw:
        allow = {t.strip().upper() for t in allowlist_raw.split(",") if t.strip()}
        candidates = [c["ticker"] for c in UNIVERSE if c["ticker"].upper() in allow]
    else:
        candidates = [c["ticker"] for c in UNIVERSE]

    checked = 0
    invalidated: list[str] = []
    for raw_ticker in candidates:
        if checked >= batch_size:
            break
        ticker = normalize_ticker_symbol(raw_ticker)
        persisted = await get_persisted_valuation(ticker)
        if not persisted:
            continue  # nothing cached is worth checking for a ticker with no valuation at all
        checked += 1
        try:
            current_period = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
        except Exception as e:
            logger.warning("job_refresh_company_diagnostic_earnings_freshness(%s): freshness check failed: %s", ticker, e)
            continue
        if not current_period:
            continue
        stale_found = False
        quick_stale_found = False
        for lang in ("es", "en"):
            for tier in ("free", "premium"):
                entry = cache_get(_company_diagnostic_cache_key(ticker, lang, tier=tier))
                if entry and entry.get("_earnings_period") and entry["_earnings_period"] != current_period:
                    stale_found = True
                # 2026-11-25 (Fase 1, activación de las 53 empresas): quick-
                # analysis's cache-hit path no longer self-checks earnings
                # freshness inline (the same P0 fix company-diagnostic got
                # on 2026-11-10) — this sweep is now the only place that
                # detects a new reported period for it too.
                quick_entry = cache_get(_quick_analysis_cache_key(ticker, lang, tier=tier))
                if quick_entry and quick_entry.get("_earnings_period") and quick_entry["_earnings_period"] != current_period:
                    quick_stale_found = True
        if stale_found:
            _invalidate_public_diagnostic_cache(ticker)
            invalidated.append(ticker)
        if quick_stale_found:
            _invalidate_public_quick_analysis_cache(ticker)
            if ticker not in invalidated:
                invalidated.append(ticker)

    if invalidated:
        logger.info(
            "job_refresh_company_diagnostic_earnings_freshness: checked %d, invalidated %d stale cache entries: %s",
            checked, len(invalidated), invalidated,
        )
    else:
        logger.info("job_refresh_company_diagnostic_earnings_freshness: checked %d, nothing stale", checked)


async def job_prewarm_nif_dashboard_default():
    """DISABLED, Diego 2026-09-11 (cost audit) — no longer registered with
    the scheduler (see setup, below), kept here only so it can be turned
    back on later without rewriting it. build_nif_dashboard has no free/
    deterministic tier at all — it's always 3 real AI calls (nif_
    service.py), so scheduled prewarming of it can never be "mostly free
    no-ops" the way the other two prewarm jobs are; even market-hours-
    gated, this was real, avoidable Claude spend for a dashboard most
    visitors never open. A real Premium user's own live search into the
    NIF dashboard still generates and caches it normally (screener.py's
    /nif-dashboard route, unaffected by this) — cost now tracks actual
    demand instead of a schedule."""
    from app.api.routes.screener import (
        _latest_reported_earnings_period, _nif_dashboard_cache_key, _NIF_DASHBOARD_CACHE_TTL,
    )
    from app.services import nif_service
    from app.core.cache import cache_get, cache_set

    for lang in ("es", "en"):
        try:
            cache_key = _nif_dashboard_cache_key(_QUICK_ANALYSIS_PREWARM_TICKER, lang)
            cached = await _cache_get_resilient(cache_get, cache_key)
            if cached:
                current_period = await asyncio.to_thread(_latest_reported_earnings_period, _QUICK_ANALYSIS_PREWARM_TICKER)
                if not current_period or current_period == cached.get("_earnings_period"):
                    continue
            result = await nif_service.build_nif_dashboard(_QUICK_ANALYSIS_PREWARM_TICKER, lang)
            if result:
                result["_earnings_period"] = await asyncio.to_thread(_latest_reported_earnings_period, _QUICK_ANALYSIS_PREWARM_TICKER)
                cache_set(cache_key, result, _NIF_DASHBOARD_CACHE_TTL)
        except Exception as e:
            logger.error("job_prewarm_nif_dashboard_default(%s) failed: %s", lang, e)


async def job_daily_question():
    """2:00 PM ET Sundays only — Nuvos Weekly Rituals: "Pregunta del Día",
    one shared question for every user (never repeats until the whole
    curated bank has cycled — see weekly_rituals_service.
    pick_next_question_row). See app/services/weekly_rituals_service.py's
    module docstring."""
    from app.services.weekly_rituals_service import send_daily_question_push
    try:
        await send_daily_question_push()
    except Exception as e:
        logger.error("job_daily_question failed: %s", e)


async def job_weekly_opportunities_push():
    """12:10 PM ET Sundays — "5 Nuevas Oportunidades de Inversión", Premium
    only. Diego, 2026-09-09: replaces the old Free "Prepárate para la
    semana" slot at this time (that push moved to 9pm ET and now also
    reaches Premium — see job_weekly_prep_sunday below).

    Real, DCF-backed candidates pulled straight from the SAME "Oportunidades"
    universe the in-app screen shows (undervalued_screener_service.
    get_undervalued, cache-only, zero extra cost) — not the AI-driven
    Screener Semanal pipeline (job_weekly_screener_generate, 8am ET), which
    is a separate, complementary feature. Matched to each user's real
    risk_tolerance (deterministic sector-tier ranking, zero AI/tokens — see
    pick_weekly_opportunities_for_user's docstring) and, critically,
    NEVER repeats a ticker to the same user — weekly_opportunities_history
    is a permanent, durable record (not a TTL'd cache entry), checked and
    appended to on every run, so this guarantee holds forever, not just
    for a rolling few-week window."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.services.undervalued_screener_service import pick_weekly_opportunities_for_user

    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_weekly_opportunities", True)
        )
        pref_uids = {u["user_id"] for u in (prefs_res.data or [])}
        if not pref_uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles")
            .select("user_id,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language,risk_tolerance")
            .in_("user_id", list(pref_uids))
        )
        premium_profiles = [
            r for r in (profiles_res.data or [])
            if _is_premium_user(r.get("subscription_tier"), r.get("trial_started_at"), r.get("streak_bonus_premium_until"))
        ]
        if not premium_profiles:
            return

        history_res = await run_query(
            db.table("weekly_opportunities_history").select("user_id,ticker,sent_at")
            .in_("user_id", [r["user_id"] for r in premium_profiles])
        )
        # The in-app screen now picks on its own for anyone this job hasn't
        # reached yet (Diego, 2026-09-27: always 5 per user all week) — a
        # user who already has this week's list must not get a second,
        # different batch (and a push that doesn't match their screen).
        from app.api.routes.screener import _weekly_opportunities_week_start, _parse_ts
        week_start = _weekly_opportunities_week_start()
        sent_by_user: dict[str, set[str]] = {}
        this_week_count: dict[str, int] = {}
        for row in (history_res.data or []):
            sent_by_user.setdefault(row["user_id"], set()).add(row["ticker"])
            if _parse_ts(row.get("sent_at")) >= week_start:
                this_week_count[row["user_id"]] = this_week_count.get(row["user_id"], 0) + 1

        sent = 0
        for i, r in enumerate(premium_profiles):
            uid = r["user_id"]
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.12))

            if this_week_count.get(uid, 0) >= 5:
                continue
            picks = pick_weekly_opportunities_for_user(r.get("risk_tolerance"), sent_by_user.get(uid, set()), count=5)
            if not picks:
                continue  # honest — no real new candidates for this user this week, never fabricated

            is_en = (r.get("preferred_language") or "es") == "en"
            names = [p.get("company_name") or p["ticker"] for p in picks]
            numbered = "\n".join(f"{idx + 1}. {name}" for idx, name in enumerate(names))
            # Copy reframed (Diego, 2026-09-19, CNBV non-advisory review):
            # was "N opportunities FOR YOU... see if they fit your
            # portfolio and profile" — read as Nuvos having already judged
            # the fit for this specific person, which is the exact signal
            # that risks crossing into individualized advice. Now it's
            # framed as a screener RESULT the user still has to evaluate
            # themselves, with an explicit non-advisory line in the push
            # body itself (not just on the destination screen).
            title = f"📡 Nuvos Radar detected {len(picks)} possibly undervalued stocks this week" if is_en else f"📡 Nuvos Radar detectó {len(picks)} posibles subvaloradas esta semana"
            body = (
                f"{numbered}\n\nReview the fundamentals of each one and decide if it makes sense "
                "for you. This isn't a recommendation — it's information from your Nuvos Radar."
                if is_en else
                f"{numbered}\n\nRevisa los fundamentos de cada una y decide si tiene sentido para "
                "ti. Esto no es una recomendación — es información de tu Nuvos Radar."
            )
            await send_push(uid, "weekly_opportunities", title, body, {"screen": "subvaluadas"}, db)

            try:
                # Diego, 2026-09-24: "si el domingo me diste una lista de 5
                # posiciones" (then didn't see them in-app) — the in-app
                # screen used to re-join these tickers against the CURRENT
                # live undervalued-screener cache, which only holds
                # tickers passing the margin-of-safety gate RIGHT NOW. A
                # real pick can silently drop out of that live list days
                # later (price moved, the cache refreshed) even though it
                # was completely real when sent. Snapshotting the actual
                # picked values here makes the display permanently
                # independent of what happens to the live universe
                # afterward — see migration 107.
                await run_query(
                    db.table("weekly_opportunities_history").upsert(
                        [{
                            "user_id": uid, "ticker": p["ticker"],
                            "snapshot": {
                                "ticker": p.get("ticker"),
                                "company_name": p.get("company_name"),
                                "sector": p.get("sector"),
                                "price": p.get("price"),
                                "intrinsic_value_base": p.get("intrinsic_value_base"),
                                "intrinsic_value_conservative": p.get("intrinsic_value_conservative"),
                                "intrinsic_value_optimistic": p.get("intrinsic_value_optimistic"),
                                "margin_of_safety_pct": p.get("margin_of_safety_pct"),
                                "thesis_scores": p.get("thesis_scores"),
                            },
                        } for p in picks],
                        on_conflict="user_id,ticker",
                    )
                )
            except Exception as exc:
                logger.warning("job_weekly_opportunities_push: failed to record history for %s: %s", uid, exc)
            sent += 1
        logger.info("job_weekly_opportunities_push: sent to %d/%d premium users", sent, len(premium_profiles))
    except Exception as e:
        logger.error("job_weekly_opportunities_push failed: %s", e)


async def job_weekly_prep_sunday():
    """9:00 PM ET Sundays — Nuvos Weekly Rituals: "Prepárate para la
    semana", a real per-user rollup of the coming week's portfolio/
    watchlist events. Free gets counts only (unchanged copy/logic).

    Diego, 2026-09-09: moved from 12:10pm ET (that slot now belongs to
    job_weekly_opportunities_push, "5 Nuevas Oportunidades") and extended
    to ALSO reach Premium here. Note: the Saturday 3:30pm ET slot that
    used to double up on Premium with this same "week ahead" framing
    (job_weekly_prep_saturday_premium, "Tu semana en Nuvos") no longer
    exists — Diego replaced it same day with job_saturday_engagement_push,
    a portfolio-connected-or-not split, so the overlap this docstring used
    to flag is resolved."""
    from app.services.weekly_rituals_service import send_weekly_prep_push
    try:
        await send_weekly_prep_push("free")
        await send_weekly_prep_push("premium")
    except Exception as e:
        logger.error("job_weekly_prep_sunday failed: %s", e)


async def job_saturday_engagement_push():
    """3:30 PM ET Saturdays — Diego, 2026-09-09: replaces the old Premium-
    only "Tu semana en Nuvos" (job_weekly_prep_saturday_premium). Split by
    whether the user has a portfolio connected, not by subscription tier —
    everyone on Weekly Rituals (notification_preferences.push_weekly_
    rituals) gets exactly ONE of two real, non-fabricated pushes:

    - Has a portfolio (a `user_portfolio` row): an Arthur-voiced recap of
      the week's real $/% change, reusing the exact same weekly_range_
      snapshots data/methodology as job_sunday_portfolio_review (migration
      082) — skipped entirely if no real Monday-open/Friday-close pair
      exists yet for that user this week (never invents a number).
    - No portfolio: a real, cache-only count of how many opportunities are
      live right now in Oportunidades (undervalued_screener_service.
      get_undervalued, zero extra cost — same cached data the in-app
      screen reads), nudging them to connect a portfolio so picks can be
      matched to their own profile."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.services.undervalued_screener_service import get_undervalued

    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_weekly_rituals", True)
        )
        pref_uids = {r["user_id"] for r in (prefs_res.data or [])}
        if not pref_uids:
            return

        port_res = await run_query(db.table("user_portfolio").select("user_id"))
        has_portfolio = {r["user_id"] for r in (port_res.data or [])} & pref_uids
        no_portfolio = pref_uids - has_portfolio

        prof_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", list(pref_uids))
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (prof_res.data or [])}

        sent = 0

        # ── Con portafolio: recap de Arthur con el $/% real de la semana ──
        if has_portfolio:
            today = datetime.now(timezone.utc).date()
            week_start = (today - timedelta(days=today.weekday())).isoformat()
            range_res = await run_query(
                db.table("weekly_range_snapshots")
                .select("user_id,snapshot_type,total_value")
                .eq("week_start", week_start)
                .in_("user_id", list(has_portfolio))
            )
            close_by_user: dict[str, float] = {}
            open_by_user: dict[str, float] = {}
            for row in (range_res.data or []):
                if row["snapshot_type"] == "close":
                    close_by_user[row["user_id"]] = row["total_value"]
                else:
                    open_by_user[row["user_id"]] = row["total_value"]

            for uid in has_portfolio:
                total = close_by_user.get(uid)
                prev = open_by_user.get(uid)
                if not total or total <= 0 or not prev:
                    continue  # sin par real apertura/cierre esta semana — nunca se inventa
                is_en = lang_map.get(uid, "es") == "en"
                delta = total - prev
                pct = delta / prev * 100
                gained = delta >= 0

                if is_en:
                    title = "💬 Arthur has a note for you"
                    body = (
                        f"Your portfolio is +${delta:,.0f} (+{pct:.1f}%) this week. Ask me why."
                        if gained else
                        f"Your portfolio is -${abs(delta):,.0f} ({pct:.1f}%) this week. Ask me why."
                    )
                    prefill = "Why did my portfolio move this week?"
                else:
                    title = "💬 Arthur tiene una nota para ti"
                    body = (
                        f"Tu portafolio va +${delta:,.0f} (+{pct:.1f}%) esta semana. Pregúntame por qué."
                        if gained else
                        f"Tu portafolio va -${abs(delta):,.0f} ({pct:.1f}%) esta semana. Pregúntame por qué."
                    )
                    prefill = "¿Por qué se movió mi portafolio esta semana?"

                await send_push(
                    uid, "weekly_rituals_saturday_recap", title, body,
                    {"screen": "chat", "prefill": prefill}, db,
                )
                sent += 1
                await asyncio.sleep(random.uniform(0.05, 0.15))

        # ── Sin portafolio: invitación real a explorar Oportunidades ──
        if no_portfolio:
            data = get_undervalued(limit=10_000, sector=None, lang="es", per_sector_cap=None)
            n = len(data.get("results") or [])
            if n == 0:
                logger.info("job_saturday_engagement_push: undervalued cache vacío — se omite el grupo sin portafolio")
            else:
                for uid in no_portfolio:
                    is_en = lang_map.get(uid, "es") == "en"
                    if is_en:
                        title = "👀 Real opportunities are waiting"
                        body = f"There are {n} real opportunities live in Nuvos right now. Connect your portfolio and I'll match them to your profile."
                    else:
                        title = "👀 Hay oportunidades reales esperándote"
                        body = f"Hay {n} oportunidades reales activas ahora mismo en Nuvos. Conecta tu portafolio y te las ajusto a tu perfil."
                    await send_push(
                        uid, "weekly_rituals_saturday_explore", title, body,
                        {"screen": "subvaluadas"}, db,
                    )
                    sent += 1
                    await asyncio.sleep(random.uniform(0.05, 0.15))

        logger.info(
            "job_saturday_engagement_push: %d enviados (%d con portafolio, %d sin)",
            sent, len(has_portfolio), len(no_portfolio),
        )
    except Exception as e:
        logger.error("job_saturday_engagement_push failed: %s", e)


async def job_saturday_reflection():
    """6:00 PM ET Saturdays — Nuvos Weekly Rituals: "Reflexión de la
    semana" (3 saved free-text prompts, answered in-app). See
    app/services/weekly_rituals_service.py's module docstring."""
    from app.services.weekly_rituals_service import send_saturday_reflection_push
    try:
        await send_saturday_reflection_push()
    except Exception as e:
        logger.error("job_saturday_reflection failed: %s", e)


async def job_refresh_smart_alerts_sources():
    """1:00 PM ET weekdays — Diego, 2026-08-30: Smart Alerts' detectors
    (thesis_change, guidance_change, roic_fcf_deterioration, price_in_range)
    all read research data that used to only refresh when
    some user organically opened that ticker's dossier/NIF dashboard —
    tickers nobody happened to view never accumulated anything new to
    diff against, so their alerts silently never fired. This proactively
    refreshes every Premium user's watchlist ticker (respecting the same
    24h freshness gate + Claude spend cap the on-demand routes already
    use) so job_smart_alerts below always has current data to compare,
    regardless of who's actually looking at what. See
    smart_alerts_service.refresh_watchlist_signal_sources's docstring."""
    if not _is_market_open_today():
        logger.info("job_refresh_smart_alerts_sources: market closed today — skipping")
        return
    from app.services.smart_alerts_service import refresh_watchlist_signal_sources
    try:
        await refresh_watchlist_signal_sources()
    except Exception as e:
        logger.error("job_refresh_smart_alerts_sources failed: %s", e)


async def job_smart_alerts():
    """4:20 PM ET weekdays — Fase 4, Incremento 10 (Alertas Inteligentes).
    Bridges Fase 2/3's Change Detection/Deterioration/DCF outputs into push
    notifications for watchlist tickers. See
    smart_alerts_service.run_smart_alerts_check's docstring for the actual
    logic — kept there (not here) since it's also unit-testable without a
    live scheduler."""
    if not _is_market_open_today():
        logger.info("job_smart_alerts: market closed today — skipping")
        return
    from app.services.smart_alerts_service import run_smart_alerts_check
    try:
        await run_smart_alerts_check()
    except Exception as e:
        logger.error("job_smart_alerts failed: %s", e)


def _earnings_result_badge(actual: float | None, estimate: float | None, is_en: bool) -> tuple[str, str] | tuple[None, None]:
    """Real 🟢/🟡/🔴 classification from actual vs. estimated EPS — a real
    surprise %, never a guess. Returns (None, None) when either number is
    missing (Finnhub hasn't posted actuals yet, or no analyst estimate
    exists) rather than fabricating a verdict."""
    if actual is None or estimate is None or estimate == 0:
        return None, None
    surprise_pct = (actual - estimate) / abs(estimate) * 100
    if surprise_pct > 2:
        return "🟢", ("Better than expected" if is_en else "Mejor de lo esperado")
    if surprise_pct < -2:
        return "🔴", ("Worse than expected" if is_en else "Peor de lo esperado")
    return "🟡", ("In line with expectations" if is_en else "En línea con lo esperado")


def _fetch_ticker_news(ticker: str) -> list[str]:
    from app.services.price_alert_service import fetch_ticker_news
    return fetch_ticker_news(ticker)


_MAJOR_NEWS_DAILY_CAP = 5
_MAJOR_NEWS_LOOKBACK_DAYS = 5  # how far back "don't repeat the same ongoing story" checks
_MAJOR_NEWS_CATEGORY_EMOJI = {"geopolitics": "🌐", "macro": "📊", "corporate": "🏢", "leadership": "🎤", "global_event": "🌍"}
# 5 fixed daily windows (America/New_York) — one scheduled run per window,
# each one mandatory-delivers exactly 1 of the day's 5 alerts. Registered as
# 5 separate cron jobs (one per window start) further down in this file.
_MAJOR_NEWS_WINDOWS = [(8, 10), (11, 13), (14, 16), (17, 19), (20, 22)]


async def _curate_major_news(
    raw_search_text: str, already_sent_headlines: list[str], max_items: int,
    recent_days_headlines: list[str] | None = None,
) -> list[dict]:
    """Ask Claude to filter a broad news search down to ONLY genuinely major
    geopolitical/macro/big-corporate/leadership/global-event stories —
    explicitly excluding analyst opinions (price-target changes,
    upgrades/downgrades), which are noise for this feature even though
    they're valid "why" catalysts elsewhere in the app.

    This now runs once per fixed daily window (see _MAJOR_NEWS_WINDOWS) and
    is expected to deliver exactly 1 real item per run — it's a mandatory
    5-alerts-a-day product decision, not "alert only on truly rare huge
    news." Still never invents a story: it must pick the single best REAL,
    concrete item the search actually returned, relaxing how "major" it
    needs to be rather than fabricating one. Only returns [] if the search
    genuinely surfaced nothing usable in any of the 5 categories, which
    should be rare given how broad the search query is.

    `recent_days_headlines` (last _MAJOR_NEWS_LOOKBACK_DAYS days, not just
    today) fixes a real complaint: the same ongoing situation (e.g. an
    active geopolitical standoff) kept getting resent day after day because
    the old dedup only checked TODAY's sent headlines — an unrelated new
    headline about the same multi-day story always passed that check. Now
    Claude is explicitly told not to resend the same underlying situation
    unless something materially NEW happened (an escalation, a resolution,
    a concrete new development) — continuing tension alone doesn't count.
    Repeating the same CATEGORY, or a different real statement from the
    same or a different public figure (e.g. Bezos today, Musk tomorrow), is
    explicitly fine — only the exact underlying story must not repeat."""
    import anthropic, json as _json

    already_sent_str = (
        "\n".join(f"- {h}" for h in already_sent_headlines)
        if already_sent_headlines else "(ninguna todavía hoy)"
    )
    recent_days_str = (
        "\n".join(f"- {h}" for h in recent_days_headlines)
        if recent_days_headlines else "(sin historial reciente)"
    )

    prompt = f"""Eres un editor senior filtrando noticias para una alerta de "solo lo verdaderamente importante" — nada de ruido, y nada repetitivo.

RESULTADOS DE BÚSQUEDA WEB (fuente cruda, puede contener info irrelevante):
{raw_search_text}

NOTICIAS YA ENVIADAS HOY (no repitas ninguna de estas, aunque aparezcan en la búsqueda):
{already_sent_str}

NOTICIAS ENVIADAS EN LOS ÚLTIMOS {_MAJOR_NEWS_LOOKBACK_DAYS} DÍAS (para evitar fatiga de la misma historia — ver regla abajo):
{recent_days_str}

TU TAREA: de toda esa información, extrae ÚNICAMENTE historias que caigan en estas 5 categorías:

1. GEOPOLÍTICA Y ASUNTOS DE GOBIERNO: desarrollos políticos o de gobierno realmente significativos en CUALQUIER país (no solo potencias económicas) — conflictos, sanciones, crisis o cambios de gobierno, decisiones políticas mayores, situaciones de un país que el mundo esté siguiendo (ej. la situación del gobierno de Venezuela). No tiene que mover mercados globales directamente, pero sí ser un hecho real y de relevancia genuina — no un rumor ni un comentario político menor.
2. INDICADORES MACROECONÓMICOS: decisiones de tasas de interés (Fed u otros bancos centrales), datos de desempleo, PIB, inflación (CPI/PCE), políticas monetarias, condiciones de crédito.
3. NOTICIAS CORPORATIVAS DE GRAN IMPACTO: de empresas grandes y reconocidas (no solo las 10 más grandes del mundo por capitalización) — restricciones o decisiones regulatorias/comerciales que las afecten (ej. China negándole a Nvidia licencias de exportación de chips), expansión estratégica mayor a nuevos mercados (ej. McDonald's abriendo cientos de restaurantes en India), fusiones o adquisiciones grandes, resultados que sorprenden fuertemente, decisiones que cambien significativamente su negocio. Tiene que ser un HECHO real y concreto, no una opinión de analista ni un cambio de precio objetivo.
4. DECLARACIONES O ANUNCIOS DE LÍDERES CLAVE: solo cuando un CEO/fundador de una empresa grande y reconocida comunica algo con impacto real — un anuncio de producto mayor, un acuerdo/alianza importante, una fusión o adquisición grande, un cambio de estrategia relevante, una renuncia/salida sorpresiva. NO cuenta cualquier tweet o declaración menor sin impacto real.
5. EVENTOS GLOBALES DE GRAN RELEVANCIA CULTURAL/DEPORTIVA: resultados o hitos de eventos que el mundo entero sigue (ej. final de un Mundial u Olimpiadas, una elección presidencial mayor, un evento histórico de alcance global) — no necesitan mover mercados, pero sí ser genuinamente de interés masivo y mundial, no un evento deportivo/cultural menor o regional.

En resumen: el criterio ya NO es "¿esto mueve los mercados globales?" para todas las categorías — es "¿esto es un hecho real, concreto, y genuinamente importante que alguien bien informado querría saber hoy?". Sigue siendo un filtro estricto (nada de ruido, nada trivial), pero cubre geopolítica/gobierno, macro, empresas grandes (no solo mega-caps), líderes, y eventos globales — noticias de todo tipo, mientras sean genuinamente relevantes.

REGLA CLAVE CONTRA REPETICIÓN (esto es lo más importante hoy): si una historia de "NOTICIAS ENVIADAS EN LOS ÚLTIMOS {_MAJOR_NEWS_LOOKBACK_DAYS} DÍAS" trata sobre la MISMA situación en desarrollo (ej. la misma tensión geopolítica, el mismo conflicto, la misma negociación) y lo único que cambió es que "sigue tensa" o "continúa" sin un hecho NUEVO y CONCRETO (una escalada real, una resolución, un anuncio oficial, un cambio de postura confirmado), NO la incluyas — no repitas la misma historia solo porque sigue en las noticias.

IMPORTANTE — repetir CATEGORÍA está bien: la regla de arriba es SOLO sobre la misma historia/situación específica. Está perfectamente bien tener varias historias de la misma categoría el mismo día (ej. dos noticias de "declaraciones de líderes" — Jeff Bezos habló de algo hoy en la mañana, Elon Musk habló de otra cosa en la tarde — son dos historias distintas y ambas califican). NO descartes ni penalices una historia real solo porque ya se envió otra de la misma categoría hoy o esta semana — lo único que nunca se repite es la MISMA historia/situación concreta.

EXCLUYE SIEMPRE, sin excepción (esto NO cuenta como noticia relevante aquí):
- Cualquier cosa tipo "Banco X sube/baja el precio objetivo de la acción Y" — esto es ruido, no un evento real
- Upgrades/downgrades de analistas
- Especulación o rumores sin confirmar
- Noticias de empresas pequeñas/desconocidas sin relevancia real para el público general
- Comentarios triviales o de bajo impacto de figuras públicas (chismes, declaraciones políticas sin relación con negocios/mercados, tweets sin consecuencia real)
- Eventos deportivos/culturales menores o regionales sin interés verdaderamente mundial

REGLAS:
- Este es un horario programado y OBLIGATORIO de la alerta — debes devolver EXACTAMENTE 1 historia real y concreta de las 5 categorías (nunca más de {max_items}). Si hay varias que califican, elige la más relevante/reciente. Si ninguna es "muy grande", igual elige la MEJOR historia real disponible ahora mismo entre las categorías — no necesita ser excepcional, solo real, concreta y verificable. Solo responde con items vacío si la búsqueda genuinamente no trajo NADA real y verificable en ninguna de las 5 categorías — esto debería ser rarísimo dado lo amplia que es la búsqueda. NUNCA inventes una historia que no esté en los resultados de búsqueda.
- Si de verdad no hay absolutamente nada real que califique, responde exactamente: {{"items": []}}
- Cada item debe tener una notificación push MUY corta (máximo 90-120 caracteres), directa, sin relleno — el usuario la lee en la pantalla de bloqueo.
- Genera el texto de la notificación en DOS idiomas: español (push_body_es) e inglés (push_body_en) — misma información, mismo tono directo, cada uno natural en su idioma (no una traducción literal palabra por palabra).

Responde ÚNICAMENTE con JSON válido, sin texto adicional, en este formato exacto:
{{"items": [{{"category": "geopolitics|macro|corporate|leadership|global_event", "headline": "título corto interno para dedup", "push_body_es": "texto en español, máx 90-120 caracteres", "push_body_en": "text in English, máx 90-120 characters"}}]}}"""

    try:
        from app.services.ai_service import check_daily_spend_cap
        check_daily_spend_cap()
        client = anthropic.AsyncAnthropic()
        resp = await asyncio.wait_for(
            client.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=500,
                messages=[{"role": "user", "content": prompt}],
            ),
            timeout=20.0,
        )
        in_tok = getattr(resp.usage, "input_tokens", 0)
        out_tok = getattr(resp.usage, "output_tokens", 0)
        logger.info("LLM major_news_curate: in=%d out=%d cost=$%.5f", in_tok, out_tok,
                    in_tok / 1e6 * 0.80 + out_tok / 1e6 * 4.0)
        from app.services.llm_usage import log_llm_usage
        asyncio.create_task(log_llm_usage(None, "job_major_news_alert", "claude-haiku-4-5-20251001", resp.usage))
        raw = resp.content[0].text.strip()
        # Strip accidental markdown code fences
        if raw.startswith("```"):
            raw = raw.strip("`")
            if raw.startswith("json"):
                raw = raw[4:]
            raw = raw.strip()
        parsed = _json.loads(raw)
        items = parsed.get("items", [])
        return items[:max_items]
    except Exception as e:
        logger.warning("Major news curation failed: %s — treating as no qualifying news", e)
        return []


async def job_major_news_alert():
    """Runs once in each of 5 fixed daily windows, 7 days a week (see
    _MAJOR_NEWS_WINDOWS — registered as 5 separate cron triggers at each
    window's start: 8am, 11am, 2pm, 5pm, 8pm ET) — sends exactly 5 genuinely
    major geopolitical/macro/big-corporate/leadership/global-event news
    alerts PER DAY, one per window, MANDATORY (shared across ALL users, not
    per-user, not premium-gated). Unlike the old "up to 3, often 0" design,
    this is a guaranteed 5-a-day product decision — see _curate_major_news's
    docstring for how it stays mandatory without ever inventing a story.

    Runs on weekends too (deliberately, unlike market-hours jobs) since
    geopolitical/macro news doesn't stop when markets are closed.

    Daily cap of _MAJOR_NEWS_DAILY_CAP (5) is enforced via major_news_events
    (DB table), not an in-memory/Redis cache — same lesson as the
    price-alert dedup fix: a cache-based counter resets on every worker
    restart/redeploy.

    Also looks back _MAJOR_NEWS_LOOKBACK_DAYS days (not just today) to stop
    the same underlying story from getting resent every window just because
    it's still in the news — a real complaint (the same geopolitical
    tension alerted day after day). Repeating the same CATEGORY across
    windows/days is explicitly fine (see _curate_major_news's docstring) —
    only the exact same story must never repeat.
    """
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push, _today_et
    from app.services.perplexity_service import search_web
    import hashlib

    db = get_supabase()
    today = _today_et()

    try:
        sent_res = await run_query(
            db.table("major_news_events").select("headline_hash,headline").eq("event_date", today)
        )
        already_sent = sent_res.data or []
        slots_remaining = _MAJOR_NEWS_DAILY_CAP - len(already_sent)
        if slots_remaining <= 0:
            logger.info("job_major_news_alert: %d/%d alerts already sent today — skipping",
                        len(already_sent), _MAJOR_NEWS_DAILY_CAP)
            return

        # Real complaint fixed here: the old dedup only checked TODAY's sent
        # headlines, so an ongoing multi-day story (e.g. an active
        # geopolitical standoff) got resent day after day since each day's
        # headline text was technically "new" against an empty daily list.
        # Looking back _MAJOR_NEWS_LOOKBACK_DAYS lets the curation prompt
        # recognize "same situation, no material new development" and skip it.
        from datetime import datetime, timedelta
        lookback_start = (datetime.strptime(today, "%Y-%m-%d") - timedelta(days=_MAJOR_NEWS_LOOKBACK_DAYS)).strftime("%Y-%m-%d")
        recent_res = await run_query(
            db.table("major_news_events").select("headline")
            .gte("event_date", lookback_start).lt("event_date", today)
        )
        recent_days_headlines = [r["headline"] for r in (recent_res.data or [])]

        query = (
            "¿Cuáles son las noticias más importantes de las últimas horas a nivel mundial? Busca "
            "con la MAYOR diversidad posible de temas y regiones (no te limites a un solo conflicto "
            "o tensión si hay otras noticias igual de relevantes): 1) desarrollos políticos o de "
            "gobierno significativos en cualquier país — conflictos, sanciones, crisis o cambios de "
            "gobierno, situaciones que el mundo esté siguiendo (ej. la situación del gobierno de "
            "Venezuela), no solo entre las potencias económicas más mediáticas, 2) datos o decisiones "
            "macroeconómicas (tasas de interés, Fed, desempleo, PIB, inflación, política monetaria), "
            "3) noticias corporativas de gran impacto de empresas grandes y reconocidas — no solo las "
            "10 más grandes del mundo — incluyendo restricciones comerciales/regulatorias (ej. China "
            "negándole a Nvidia licencias de exportación de chips), expansión estratégica mayor a "
            "nuevos mercados (ej. McDonald's abriendo cientos de restaurantes en India), fusiones y "
            "adquisiciones grandes, resultados que sorprenden fuertemente, 4) declaraciones, anuncios "
            "o acuerdos importantes de líderes de empresas grandes y reconocidas — nuevos productos, "
            "fusiones y adquisiciones, alianzas estratégicas, renuncias sorpresivas, 5) eventos "
            "globales de gran relevancia cultural o deportiva que el mundo entero siga (ej. resultado "
            "de una final de Mundial u Olimpiadas, una elección presidencial mayor). Ignora cambios de "
            "precio objetivo de analistas o notas de research — eso no es lo que busco. Da fecha y "
            "fuente si es posible."
        )
        raw = await asyncio.to_thread(search_web, query, False)
        if not raw:
            logger.info("job_major_news_alert: Perplexity returned nothing this cycle")
            return

        items = await _curate_major_news(
            raw, [r["headline"] for r in already_sent], slots_remaining,
            recent_days_headlines=recent_days_headlines,
        )
        if not items:
            logger.info("job_major_news_alert: no genuinely major news found this cycle")
            return

        # Recipients: ALL users with push_news_general enabled (default on —
        # same opt-out preference used by job_ipo_alerts), not premium-gated.
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_news_general")
            .neq("push_news_general", False)
        )
        opted_in = {p["user_id"] for p in (prefs_res.data or [])}
        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res   = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids  = {r["user_id"] for r in (web_res.data or [])}
        all_uids  = list((expo_uids | web_uids) & opted_in)
        if not all_uids:
            logger.info("job_major_news_alert: no opted-in users with a push channel")
            return
        lang_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", all_uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (lang_res.data or [])}

        sent_count = 0
        for item in items:
            headline = item.get("headline", "").strip()
            push_body_es = item.get("push_body_es", "").strip()
            push_body_en = item.get("push_body_en", "").strip()
            category = item.get("category", "corporate")
            if not headline or not push_body_es:
                continue
            h = hashlib.md5(headline.encode()).hexdigest()
            if h in {r["headline_hash"] for r in already_sent}:
                continue  # model re-suggested something already sent today, skip it

            try:
                # push_body column stores the Spanish version — the English
                # version only ever needs to exist at send time (this row
                # isn't re-read for content elsewhere, just for headline dedup).
                await run_query(db.table("major_news_events").insert({
                    "event_date": today, "headline_hash": h, "headline": headline,
                    "category": category, "push_body": push_body_es,
                }))
            except Exception as e:
                # Unique index on (event_date, headline_hash) — another concurrent
                # tick already inserted this exact story; skip sending a duplicate.
                logger.info("job_major_news_alert: %s already recorded today (%s) — skipping send", headline, e)
                continue

            emoji = _MAJOR_NEWS_CATEGORY_EMOJI.get(category, "📰")
            title_es = f"{emoji} Evento importante"
            title_en = f"{emoji} Important event"
            for i, uid in enumerate(all_uids):
                if i % 100 == 0 and i > 0:
                    await asyncio.sleep(12)
                await asyncio.sleep(random.uniform(0, 0.05))
                is_en = lang_map.get(uid, "es") == "en"
                title = title_en if is_en else title_es
                body  = push_body_en if (is_en and push_body_en) else push_body_es
                await send_push(uid, "major_news_alert", title, body, {"screen": "home"}, db)
            sent_count += 1
            logger.info("job_major_news_alert: sent '%s' (%s) to %d users", headline, category, len(all_uids))

        logger.info("job_major_news_alert: %d new alert(s) sent this cycle", sent_count)
    except Exception as e:
        logger.error("job_major_news_alert failed: %s", e)


async def job_ipo_alerts():
    """7:45 AM ET daily — notify all opted-in users about IPOs priced today or expected tomorrow.
    Deduped per symbol per user so each IPO fires exactly one notification."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.services.market_data_service import fetch_upcoming_ipos_raw

    if _is_market_holiday_today():
        logger.info("job_ipo_alerts skipped: market holiday")
        return

    db   = get_supabase()
    ipos = await asyncio.to_thread(fetch_upcoming_ipos_raw, 2)
    if not ipos:
        logger.info("job_ipo_alerts: no upcoming IPOs in window — skipping")
        return

    today_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    try:
        # Opt-in model: users with push_news_general enabled (default True)
        prefs_res = await run_query(
            db.table("notification_preferences")
            .select("user_id,push_news_general")
            .neq("push_news_general", False)
        )
        opted_in = {p["user_id"] for p in (prefs_res.data or [])}
        if not opted_in:
            return

        # Also include users who have a token but no prefs row yet (defaults to on)
        token_res = await run_query(
            db.table("user_profiles").select("user_id,push_token")
            .neq("push_token", "").not_.is_("push_token", "null")
        )
        expo_uids = {r["user_id"] for r in (token_res.data or [])}
        web_res   = await run_query(db.table("web_push_subscriptions").select("user_id"))
        web_uids  = {r["user_id"] for r in (web_res.data or [])}
        all_uids  = list((expo_uids | web_uids) & opted_in)
        if not all_uids:
            return

        lang_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", all_uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (lang_res.data or [])}

        sent_total = 0
        for ipo in ipos:
            symbol      = ipo["symbol"]
            name        = ipo["name"] or symbol
            ipo_date    = ipo["date"]
            price_range = ipo["price_range"]
            exchange    = ipo["exchange"] or "bolsa"
            status      = ipo["status"]

            is_today    = ipo_date == today_str
            emoji       = "🚀" if is_today else "📅"

            when_es = "hoy" if is_today else "mañana"
            title_es = f"{emoji} IPO {when_es}: {symbol}"
            body_parts_es = [f"{name} debuta {when_es} en {exchange}."]
            if price_range:
                body_parts_es.append(f"Precio esperado: {price_range}.")
            body_parts_es.append("Toca para ver el análisis.")
            body_es = " ".join(body_parts_es)

            when_en = "today" if is_today else "tomorrow"
            title_en = f"{emoji} IPO {when_en}: {symbol}"
            body_parts_en = [f"{name} debuts {when_en} on {exchange}."]
            if price_range:
                body_parts_en.append(f"Expected price: {price_range}.")
            body_parts_en.append("Tap to see the analysis.")
            body_en = " ".join(body_parts_en)

            category = f"ipo_alert:{symbol.upper()}"

            for i, uid in enumerate(all_uids):
                if i % 100 == 0 and i > 0:
                    await asyncio.sleep(8)
                await asyncio.sleep(random.uniform(0, 0.05))
                is_en = lang_map.get(uid, "es") == "en"
                title = title_en if is_en else title_es
                body  = body_en if is_en else body_es
                prefill = f"Analyze the {symbol} IPO — {name}" if is_en else f"Analiza la IPO de {symbol} — {name}"
                await send_push(
                    uid, category, title, body,
                    {"screen": "chat", "prefill": prefill},
                    db,
                )
                sent_total += 1

        logger.info("job_ipo_alerts: %d notifications sent for %d IPOs", sent_total, len(ipos))
    except Exception as e:
        logger.exception("job_ipo_alerts failed: %s", e)


def _build_user_ticker_shares_map(rows: list[dict]) -> dict[str, dict[str, float]]:
    """{user_id: {ticker: total_shares}} — sums every lot of the same ticker
    across all of a user's portfolios into one true share count (buying the
    same stock twice is one holding, not two)."""
    mapping: dict[str, dict[str, float]] = {}
    for row in rows:
        uid = row.get("user_id")
        if not uid:
            continue
        raw = row.get("positions") or {}
        pos = raw.get("positions", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        for p in pos:
            ticker = p.get("ticker")
            shares = float(p.get("shares") or 0)
            if not ticker or shares <= 0:
                continue
            bucket = mapping.setdefault(uid, {})
            bucket[ticker] = bucket.get(ticker, 0) + shares
    return mapping


async def job_dividend_income():
    """9:00 AM ET every day — records dividend payments actually received
    today for ANY user holding the paying stock, regardless of subscription
    tier or push-notification preferences (those gate job_events_alerts'
    notifications, not whether the payment counts toward the user's real
    portfolio total). See migrations/054_dividend_income.sql."""
    from app.core.database import get_supabase, run_query
    from app.api.routes.earnings import _fetch_events_for_symbol

    db = get_supabase()
    today = str(datetime.now(timezone.utc).date())

    try:
        port_res = await run_query(db.table("user_portfolio").select("user_id, positions"))
        if not port_res.data:
            return
        user_ticker_shares = _build_user_ticker_shares_map(port_res.data)

        ticker_holders: dict[str, list[tuple[str, float]]] = {}
        for uid, tickers in user_ticker_shares.items():
            for ticker, shares in tickers.items():
                ticker_holders.setdefault(ticker, []).append((uid, shares))

        recorded = 0
        for i, (ticker, holders) in enumerate(ticker_holders.items()):
            if i % 50 == 0 and i > 0:
                await asyncio.sleep(6)
            try:
                events = await asyncio.to_thread(_fetch_events_for_symbol, ticker)
            except Exception:
                continue
            paying_today = any(
                evt.get("event_type") == "dividend" and evt.get("event_date") == today
                for evt in events
            )
            if not paying_today:
                continue

            amt = await asyncio.to_thread(_finnhub_dividend_amount, ticker)
            if not amt:
                continue

            for uid, shares in holders:
                try:
                    await run_query(
                        db.table("dividend_income").upsert({
                            "user_id": uid,
                            "ticker": ticker,
                            "pay_date": today,
                            "shares_at_payment": shares,
                            "per_share_amount": amt,
                            "amount": shares * amt,
                            "currency": "USD",
                        }, on_conflict="user_id,ticker,pay_date")
                    )
                    recorded += 1
                except Exception as e:
                    logger.warning("job_dividend_income: failed to record for %s/%s: %s", uid, ticker, e)

        logger.info("job_dividend_income: recorded %d dividend payments across %d tickers", recorded, len(ticker_holders))
    except Exception as e:
        logger.exception("job_dividend_income failed: %s", e)


async def job_events_alerts():
    """8:00 AM ET weekdays — push for ex-dividend dates (today AND tomorrow)
    and dividend payment dates (today only — see the dividend-vs-ex_dividend
    check below). Earnings notifications live in job_earnings_watch instead
    (fires the moment Finnhub confirms a report, not on a fixed schedule).
    Skips weekends and NYSE holidays."""
    if not _is_market_open_today():
        logger.info("job_events_alerts: market closed today — skipping")
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.api.routes.earnings import _fetch_events_for_symbol
    from datetime import timedelta
    import random

    db       = get_supabase()
    today    = datetime.now(timezone.utc).date()
    tomorrow = today + timedelta(days=1)
    targets  = {str(today), str(tomorrow)}

    try:
        prefs_res = await run_query(
            db.table("notification_preferences")
            .select("user_id,push_portfolio_alerts,push_watchlist_alerts")
            .or_("push_portfolio_alerts.eq.true,push_watchlist_alerts.eq.true")
        )
        if not prefs_res.data:
            return
        prefs_by_uid = {p["user_id"]: p for p in prefs_res.data}

        # Load tiers once
        tier_res = await run_query(
            db.table("user_profiles").select("user_id,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language").in_("user_id", list(prefs_by_uid.keys()))
        )
        # Nuvos CARE, 2026-09-15: was a raw tier=="premium" map — trial and
        # streak-bonus-premium users got free-tier push copy/limits below.
        tier_map = {r["user_id"]: _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until")) for r in (tier_res.data or [])}
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (tier_res.data or [])}

        processed = notified = 0
        for i, (uid, prefs) in enumerate(prefs_by_uid.items()):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)

            port_tickers: set = set()
            watch_tickers: set = set()

            positions_map: dict[str, dict] = {}
            if prefs.get("push_portfolio_alerts"):
                port_res = await run_query(
                    db.table("user_portfolio").select("positions").eq("user_id", uid)
                )
                if port_res.data:
                    pos_list = _agg_positions(port_res.data or [])
                    positions_map = _agg_positions_by_ticker(pos_list)
                    port_tickers  = set(positions_map.keys())

            if prefs.get("push_watchlist_alerts"):
                watch_res = await run_query(
                    db.table("watchlist").select("ticker").eq("user_id", uid)
                )
                watch_tickers = {r["ticker"] for r in (watch_res.data or [])} - port_tickers

            all_tickers = port_tickers | watch_tickers
            if not all_tickers:
                processed += 1
                continue

            is_premium = tier_map.get(uid, False)
            is_en      = lang_map.get(uid, "es") == "en"

            for ticker in all_tickers:
                events = await asyncio.to_thread(_fetch_events_for_symbol, ticker)
                for evt in events:
                    if evt.get("event_date") not in targets:
                        continue
                    is_today   = evt["event_date"] == str(today)
                    when       = ("today" if is_en else "hoy") if is_today else ("tomorrow" if is_en else "mañana")
                    event_type = evt.get("event_type")

                    if event_type in ("ex_dividend", "dividend"):
                        # Dividend PAYMENT only announces the day it actually
                        # pays — not a day-before pre-notice like ex-dividend
                        # gets. Every payment message below already reads
                        # "today"/"hoy" unconditionally, so this also fixes
                        # what would otherwise be a real copy bug (announcing
                        # "you got paid today" a day early).
                        if event_type == "dividend" and not is_today:
                            continue

                        is_portfolio = ticker in port_tickers
                        company = _company_name(ticker)
                        amt = await asyncio.to_thread(_finnhub_dividend_amount, ticker)
                        if amt is None:
                            raw_amt = evt.get("dividend_amount")
                            amt = float(raw_amt) if raw_amt else None

                        shares_held = float(positions_map.get(ticker, {}).get("shares") or 0) if is_portfolio else 0.0

                        if event_type == "ex_dividend":
                            category = "ex_dividend"
                            if is_premium and is_portfolio and amt and shares_held:
                                pago = shares_held * amt
                                position_value = 0.0
                                q = await asyncio.to_thread(_finnhub_quote, ticker)
                                curr_price = q["curr"] if q else 0.0
                                position_value = shares_held * curr_price if curr_price else 0.0

                                title = f"💰 {company} {'goes ex-dividend' if is_en else 'entra en ex-dividendo'} {when}"
                                if is_en:
                                    holding_str = (
                                        f"You have ${position_value:,.2f} USD, so your next dividend would be approximately ${pago:.2f} USD."
                                        if position_value else
                                        f"You hold {shares_held:g} shares, so your next dividend would be approximately ${pago:.2f} USD."
                                    )
                                    body = f"{ticker} will pay ${amt:.2f} per share.\n{holding_str}"
                                else:
                                    holding_str = (
                                        f"Tienes ${position_value:,.2f} USD, por lo que tu próximo dividendo sería de aproximadamente ${pago:.2f} USD."
                                        if position_value else
                                        f"Tienes {shares_held:g} acciones, por lo que tu próximo dividendo sería de aproximadamente ${pago:.2f} USD."
                                    )
                                    body = f"{ticker} pagará ${amt:.2f} por acción.\n{holding_str}"
                            else:
                                title = f"📅 {company}: {'ex-dividend date' if is_en else 'fecha ex-dividendo'} {when}"
                                if is_en:
                                    body = f"To receive {ticker}'s next dividend, you must hold the shares before {when}."
                                    if amt:
                                        body += f"\n💰 Dividend: ${amt:.2f} per share"
                                else:
                                    body = f"Si quieres recibir el próximo dividendo de {ticker}, debes tener las acciones antes de {when}."
                                    if amt:
                                        body += f"\n💰 Dividendo: ${amt:.2f} por acción"
                        else:
                            category = "dividend_payment"
                            if is_premium and is_portfolio and amt and shares_held:
                                pago = shares_held * amt
                                title = (
                                    f"💵 {'Today you earned' if is_en else 'Hoy ganaste'} ${pago:.2f} USD {'with' if is_en else 'con'} {company}"
                                )
                                body = (
                                    f"{company} just paid the dividend on your position.\n\n+ ${pago:.2f} USD"
                                    if is_en else
                                    f"{company} acaba de pagar el dividendo de tu posición.\n\n+ ${pago:.2f} USD"
                                )
                            else:
                                title = f"💵 {'Today' if is_en else 'Hoy'} {company} {'pays dividend' if is_en else 'paga dividendo'}"
                                if is_en:
                                    body = (
                                        f"{ticker} pays ${amt:.2f} per share to its shareholders today." if amt else
                                        f"{ticker} pays dividend to its shareholders today."
                                    )
                                    body += "\n\nSee details →"
                                else:
                                    body = (
                                        f"{ticker} paga hoy ${amt:.2f} por acción a sus accionistas." if amt else
                                        f"{ticker} paga dividendo hoy a sus accionistas."
                                    )
                                    body += "\n\nVer detalles →"
                    else:
                        continue

                    # Include ticker in category so each stock dedups independently
                    await send_push(
                        uid, f"{category}:{ticker}", title, body,
                        {"ticker": ticker, "screen": "portfolio" if is_portfolio else "watchlist"},
                        db,
                    )
                    notified += 1
                    await asyncio.sleep(random.uniform(0.05, 0.15))

            processed += 1

        logger.info("Events alerts: %d users processed, %d notifications sent", processed, notified)
    except Exception as e:
        logger.error("job_events_alerts failed: %s", e)


async def job_reengagement_push():
    """11:00 AM ET daily — push to users inactive for 3+ days (3 notable portfolio movers)."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    cutoff = (datetime.now(timezone.utc) - timedelta(days=3)).isoformat()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences")
            .select("user_id,last_opened_app,push_market_open")
            .eq("push_market_open", True)
        )
        inactive_uids = [
            r["user_id"]
            for r in (prefs_res.data or [])
            if not r.get("last_opened_app") or r["last_opened_app"] < cutoff
        ]
        if not inactive_uids:
            return

        # Only send personalized portfolio movers to premium users. Nuvos
        # CARE, 2026-09-15: was filtered at the DB level on
        # subscription_tier=="premium" directly, excluding trial/streak-
        # bonus-premium users before any Python logic ran — fetch the
        # extra fields and use the canonical check instead.
        tier_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language,subscription_tier,trial_started_at,streak_bonus_premium_until").in_("user_id", inactive_uids)
        )
        premium_set = {r["user_id"] for r in (tier_res.data or []) if _is_premium_user(r.get("subscription_tier") or "free", r.get("trial_started_at"), r.get("streak_bonus_premium_until"))}
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (tier_res.data or [])}
        inactive_uids = [uid for uid in inactive_uids if uid in premium_set]
        if not inactive_uids:
            return

        # Collect tickers from each inactive user's portfolio
        all_tickers: set[str] = set()
        port_map: dict[str, list] = {}
        for uid in inactive_uids:
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            if port_res.data:
                pos = _agg_positions(port_res.data or [])
                port_map[uid] = pos
                all_tickers.update(p["ticker"] for p in pos if p.get("ticker"))

        prices = await _finnhub_prices_batch(list(all_tickers)) if all_tickers else {}

        sent = 0
        for i, uid in enumerate(inactive_uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.12))
            positions = port_map.get(uid, [])
            movers = []
            for p in positions:
                ticker = p.get("ticker")
                if ticker and ticker in prices:
                    px = prices[ticker]
                    if px["prev"] > 0:
                        pct = (px["curr"] - px["prev"]) / px["prev"] * 100
                        movers.append((ticker, abs(pct), pct))
            # Only a real move justifies this push — same 3.70% bar as
            # job_portfolio_alerts. Arthur nunca debe empujar reapertura de
            # la app por pura inactividad sin una razón concreta detrás
            # (ARTHUR spec §35/§36 — "no optimiza por actividad" / "sabe
            # cuándo callarse"); si no hay un mover real, no se envía nada.
            movers = [m for m in movers if m[1] >= 3.70]
            movers.sort(key=lambda x: x[1], reverse=True)
            top = movers[:3]
            if not top:
                continue
            is_en = lang_map.get(uid, "es") == "en"
            names = ", ".join(t[0] for t in top)
            body = (
                f"3 of your favorite assets had interesting moves: {names}. Have you checked them yet?"
                if is_en else
                f"3 de tus activos favoritos tuvieron movimientos interesantes: {names}. ¿Ya los revisaste?"
            )
            await send_push(
                uid, "reengagement",
                "📱 Your portfolio is waiting for you" if is_en else "📱 Tu portafolio te está esperando",
                body,
                {"screen": "portfolio"},
                db,
            )
            sent += 1
        logger.info("Re-engagement push: %d sent to %d inactive users", sent, len(inactive_uids))
    except Exception as e:
        logger.error("job_reengagement_push failed: %s", e)


async def job_investment_discipline_reminder():
    """10:00 AM ET, the 1st and 15th of each month — a habit/discipline
    nudge, deliberately designed to never feel like a scold (Diego,
    2026-09-09: "no quiero que se sienta como regaño sino una guía para
    mantener la disciplina").

    Only reaches users who stated a real monthly_contribution intent at
    onboarding (nobody who never said they wanted to invest regularly gets
    this) and who haven't opted out via push_investment_reminder.

    Real detection only — checks investment_decisions for an actual logged
    "buy" this period (the same auto-decision-journal entries sync.py's
    _diff_positions_for_auto_decisions writes whenever a position really
    increases), never assumes or guesses:
      - On the 1st: evaluates the month that JUST closed. If they invested,
        the message reinforces the habit (no ask, no question). If they
        didn't, the message re-invites them to pick the habit back up,
        framed around the habit/system, never the person ("nadie invierte
        perfecto cada mes" — not "you didn't invest").
      - On the 15th: evaluates the current month so far, and ONLY sends to
        users who haven't invested yet — someone who already did doesn't
        need a mid-month ping at all; the 1st's closing message already
        covers positive reinforcement once a month, so this doesn't double
        up on it.
    """
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push

    db = get_supabase()
    today = date.today()
    is_month_start = today.day == 1
    if is_month_start:
        # Evaluate the month that just closed.
        period_end = today  # exclusive
        period_start = (today.replace(day=1) - timedelta(days=1)).replace(day=1)
    else:
        # Evaluate the current month so far.
        period_start = today.replace(day=1)
        period_end = today + timedelta(days=1)  # exclusive, include today

    try:
        profiles_res = await run_query(
            db.table("user_profiles").select("user_id, monthly_contribution, preferred_language")
        )
        candidates = [
            r for r in (profiles_res.data or [])
            if str(r.get("monthly_contribution") or "").strip() not in ("", "0", "0.0")
        ]
        if not candidates:
            return
        candidate_ids = [r["user_id"] for r in candidates]

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id")
            .eq("push_investment_reminder", True).in_("user_id", candidate_ids)
        )
        opted_in = {r["user_id"] for r in (prefs_res.data or [])}
        candidates = [r for r in candidates if r["user_id"] in opted_in]
        if not candidates:
            return

        decisions_res = await run_query(
            db.table("investment_decisions").select("user_id")
            .eq("action", "buy")
            .gte("created_at", period_start.isoformat())
            .lt("created_at", period_end.isoformat())
            .in_("user_id", [c["user_id"] for c in candidates])
        )
        invested_uids = {r["user_id"] for r in (decisions_res.data or [])}

        sent = 0
        for i, r in enumerate(candidates):
            uid = r["user_id"]
            invested = uid in invested_uids
            if not is_month_start and invested:
                continue  # mid-month: silence is the reward for already having invested
            is_en = (r.get("preferred_language") or "es") == "en"
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.12))

            if invested:
                title = "🎯 You already invested this month" if is_en else "🎯 Ya invertiste este mes"
                body = (
                    "Consistency — not perfect timing — is what compounds your wealth over the years."
                    if is_en else
                    "La constancia — no el timing perfecto — es lo que compone tu patrimonio con los años."
                )
            elif is_month_start:
                title = "Get back on track" if is_en else "Retoma el ritmo"
                body = (
                    "Nobody invests perfectly every month. If you want to get back on track, here's 2 minutes to do it — the habit matters more than never missing one."
                    if is_en else
                    "Nadie invierte perfecto cada mes. Si quieres retomar el ritmo, aquí tienes 2 minutos para hacerlo — el hábito importa más que no fallar nunca."
                )
            else:
                title = "📅 15 days into the month" if is_en else "📅 Van 15 días del mes"
                body = (
                    "If your plan is to contribute regularly, now's a good time — no pressure, just a reminder from you, to you."
                    if is_en else
                    "Si tu plan es aportar regularmente, este es un buen momento — sin presión, solo un recordatorio tuyo, no nuestro."
                )

            await send_push(uid, "investment_discipline_reminder", title, body, {"screen": "portfolio"}, db)
            sent += 1
        logger.info(
            "job_investment_discipline_reminder: %d sent (%s, %d/%d already invested)",
            sent, "month-start" if is_month_start else "mid-month", len(invested_uids), len(candidates),
        )
    except Exception as e:
        logger.error("job_investment_discipline_reminder failed: %s", e)


async def job_wrapped_notify_available():
    """9:00 AM ET, December 15 every year — the Annual ScoreBoard (Nuvos
    Wrapped) window opens (app/core/wrapped_window.py). Diego, 2026-09-09:
    clicking the card before this date shows a flashcard offering a
    "recibir notificación" opt-in (POST /api/wrapped/notify-me) instead of
    the old silent navigate-through-to-a-locked-page behavior. This is the
    other half — pushes every user who opted in and hasn't already been
    notified this cycle.

    `notified_at` (not a row delete) tracks "already notified this cycle"
    so an opt-in survives across years — a user who opts in once gets
    notified every Dec 15 forever, same recurring-window philosophy as
    is_wrapped_window_open() itself, without needing to re-opt-in annually.
    Compares by year, not by a fixed date, since this job only ever runs
    once (Dec 15), so any real notified_at from THIS run is already
    current-year by construction — this guards a manual re-run/retry, not
    a real yearly gap."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push

    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        current_year = now.year

        optins_res = await run_query(
            db.table("feature_notify_optins")
            .select("user_id,notified_at")
            .eq("feature_key", "annual_wrapped")
        )
        rows = optins_res.data or []
        pending_uids = [
            r["user_id"] for r in rows
            if not r.get("notified_at") or datetime.fromisoformat(r["notified_at"].replace("Z", "+00:00")).year < current_year
        ]
        if not pending_uids:
            return

        prof_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", pending_uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (prof_res.data or [])}

        sent = 0
        for i, uid in enumerate(pending_uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            try:
                is_en = lang_map.get(uid, "es") == "en"
                title = "✨ Your Annual ScoreBoard is here" if is_en else "✨ Tu Annual ScoreBoard ya está disponible"
                body = (
                    "Your year as an investor, recapped. Come see it."
                    if is_en else
                    "Tu año como inversionista, resumido. Ven a verlo."
                )
                await send_push(uid, "annual_scoreboard_available", title, body, {"screen": "wrapped"}, db)
                await run_query(
                    db.table("feature_notify_optins")
                    .update({"notified_at": now.isoformat()})
                    .eq("user_id", uid).eq("feature_key", "annual_wrapped")
                )
                sent += 1
                await asyncio.sleep(random.uniform(0.05, 0.15))
            except Exception as e:
                logger.warning("job_wrapped_notify_available: failed for %s: %s", uid, e)

        logger.info("job_wrapped_notify_available: %d/%d users notified", sent, len(pending_uids))
    except Exception as e:
        logger.error("job_wrapped_notify_available failed: %s", e)


async def job_risk_mgmt_push():
    """3:00 PM ET Friday — push VIX spike warning + stop loss reminder when VIX > 20.
    Uses Finnhub /quote for ^VIX (yfinance blocked on Railway)."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push

    if _is_market_holiday_today():
        logger.info("job_risk_mgmt_push skipped: market holiday")
        return

    db = get_supabase()
    try:
        vix_data = await asyncio.to_thread(_finnhub_quote, "^VIX")
        vix = vix_data["curr"] if vix_data else None

        if vix is None or vix < 20:
            logger.info("Risk mgmt push skipped: VIX=%.1f (threshold 20)", vix or 0)
            return

        title_es = "⚠️ Volatilidad elevada"
        body_es  = f"El VIX está en {vix:.1f} — por encima del nivel de alerta. Revisa tus stop-loss y niveles de exposición en Nuvos AI."
        title_en = "⚠️ Elevated volatility"
        body_en  = f"The VIX is at {vix:.1f} — above the alert threshold. Review your stop-losses and exposure levels on Nuvos AI."

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_portfolio_alerts", True)
        )
        uids = [u["user_id"] for u in (prefs_res.data or [])]
        lang_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (lang_res.data or [])}

        sent = 0
        for i, uid in enumerate(uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            await asyncio.sleep(random.uniform(0, 0.12))
            is_en = lang_map.get(uid, "es") == "en"
            title, body = (title_en, body_en) if is_en else (title_es, body_es)
            await send_push(uid, "risk_management", title, body, {"screen": "portfolio"}, db)
            sent += 1
        logger.info("Risk mgmt push: VIX=%.1f, %d users notified", vix, sent)
    except Exception as e:
        logger.error("job_risk_mgmt_push failed: %s", e)


def _ai_insight_quota_remaining(profile: dict) -> bool:
    """Read-only check — does NOT increment. Hard cap of 2/month per user,
    resetting on a new calendar month. Checked BEFORE paying for the Haiku
    quality-gate call below, so an already-exhausted user costs nothing."""
    this_month = datetime.now(timezone.utc).strftime("%Y-%m")
    count = profile.get("ai_insight_count") or 0
    month = profile.get("ai_insight_month")
    if month != this_month:
        return True  # counter resets on a new month
    return count < 2


async def _increment_ai_insight_quota(user_id: str, profile: dict, db) -> None:
    """Only called AFTER the quality gate approves sending — an insight
    Claude judged not worth interrupting the user for must never cost a
    month's quota slot."""
    this_month = datetime.now(timezone.utc).strftime("%Y-%m")
    count = profile.get("ai_insight_count") or 0
    month = profile.get("ai_insight_month")
    if month != this_month:
        count = 0
    await run_query(
        db.table("user_profiles").update({
            "ai_insight_count": count + 1,
            "ai_insight_month": this_month,
        }).eq("user_id", user_id)
    )


async def _ai_insight_quality_gate(fact: str, lang: str) -> dict | None:
    """The "should I interrupt them?" check — exactly ONE Haiku call per
    candidate found (never per user-tick; this only runs once a candidate
    already exists, so volume is naturally tiny). Returns None if Claude
    judges it's not worth sending — mirrors this codebase's NO_CATALYST
    "never fabricate, say so if nothing concrete" discipline
    (price_alert_service.py), just applied to "is this worth an
    interruption" instead of "is there a real catalyst"."""
    import anthropic
    import json as _json
    from app.core.config import settings as cfg

    lang_instruction = "Responde en inglés." if lang == "en" else "Responde en español."
    prompt = (
        "Eres el analista personal de un usuario de una app de inversión (Nuvos AI). "
        f"Se detectó este hecho real y específico sobre su portafolio:\n\n{fact}\n\n"
        "Esta notificación ('La IA encontró algo') se envía como máximo ~2 veces al mes por "
        "usuario — la gran mayoría de los hechos detectados NO ameritan interrumpir al usuario. "
        "Sé honesto: decide si esto es lo suficientemente importante y accionable como para "
        "justificar una notificación push ahora mismo, o si es mejor no enviar nada.\n\n"
        f"{lang_instruction}\n"
        "Responde SOLO con este JSON, sin texto adicional:\n"
        '{"send": true, "title": "...", "body": "..."} o {"send": false}\n\n'
        "Si send=true, el título debe ser uno de estos estilos (elige el que mejor encaje, "
        "traducido si corresponde):\n"
        "🤖 Encontré una oportunidad para ti / 👀 Detecté un cambio importante / "
        "📈 Una empresa de tu watchlist acaba de destacar / ⚠️ Hay algo que deberías revisar hoy / "
        "💡 Tengo una recomendación para tu portafolio\n"
        "El body debe ser 1-2 oraciones concretas y personalizadas basadas SOLO en el hecho de "
        "arriba, nunca genéricas ni inventadas."
    )
    try:
        from app.services.ai_service import check_daily_spend_cap
        check_daily_spend_cap()
        client = anthropic.Anthropic(api_key=cfg.anthropic_api_key)
        resp = await asyncio.to_thread(
            lambda: client.messages.create(
                model="claude-haiku-4-5-20251001", max_tokens=200,
                messages=[{"role": "user", "content": prompt}],
            )
        )
        from app.services.llm_usage import log_llm_usage
        asyncio.create_task(log_llm_usage(None, "job_ai_insight_scan", "claude-haiku-4-5-20251001", resp.usage))
        raw = resp.content[0].text.strip() if resp.content else "{}"
        parsed = _json.loads(raw)
        if parsed.get("send") and parsed.get("title") and parsed.get("body"):
            return {"title": parsed["title"], "body": parsed["body"]}
        return None
    except Exception as e:
        logger.warning("_ai_insight_quality_gate failed: %s", e)
        return None


async def job_ai_insight_scan():
    """Every ~2h during market hours — "La IA encontró algo": Premium-only,
    quality-gated, never sent on a calendar/quota schedule — most runs find
    nothing and send nothing. Checks two signals not already covered by
    another job:
      1. A portfolio holding's investment-thesis reversal — reuses
         investment_graph_service.get_then_now (compares the user's
         earliest vs. latest logged thesis for that ticker; already flags
         a margin-of-safety sign-flip or an acted-without-a-new-thesis case).
      2. Dangerous single-position concentration (>=40% of portfolio value).
    (Deliberately NOT duplicated here: high-magnitude news hitting a
    followed ticker is already covered by job_major_news_alert. Two
    channels alerting on the same underlying event would violate "never
    send duplicates".)
    Every candidate found goes through exactly one Haiku quality-gate call
    (_ai_insight_quality_gate) asking "is this worth interrupting them
    for?" before anything is sent, gated by a hard cap of 2/month per user
    (_ai_insight_quota_remaining/_increment_ai_insight_quota) that's only
    ever spent on an insight the gate actually approved."""
    if not _is_market_open_today():
        return
    from app.core.database import get_supabase, run_query
    from app.core.cache import acquire_lock
    from app.core.finnhub import fh_quote
    from app.services.notification_engine import send_push
    from app.services import investment_graph_service

    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_ai_recommendations", True)
        )
        pref_uids = {u["user_id"] for u in (prefs_res.data or [])}
        if not pref_uids:
            return

        profiles_res = await run_query(
            db.table("user_profiles")
            .select("user_id,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language,ai_insight_count,ai_insight_month")
            .in_("user_id", list(pref_uids))
        )
        profile_map = {
            r["user_id"]: r for r in (profiles_res.data or [])
            if _is_premium_user(r.get("subscription_tier"), r.get("trial_started_at"), r.get("streak_bonus_premium_until"))
            and _ai_insight_quota_remaining(r)
        }
        if not profile_map:
            return

        sent = 0
        for uid, profile in profile_map.items():
            is_en = (profile.get("preferred_language") or "es") == "en"
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            positions = _agg_positions(port_res.data or [])
            if not positions:
                continue
            tickers = list({p["ticker"] for p in positions if p.get("ticker")})
            if not tickers:
                continue

            candidate_fact: str | None = None
            candidate_category: str | None = None

            # 1. Thesis reversal on any holding — checked first, higher
            # signal value than a static concentration ratio.
            for ticker in tickers:
                try:
                    then_now = await investment_graph_service.get_then_now(uid, ticker)
                except Exception:
                    then_now = None
                if not then_now or not then_now.get("reversal_detected"):
                    continue
                now_id = (then_now.get("now") or {}).get("id") or "unknown"
                lock_key = f"ai_insight_reversal:{uid}:{ticker}:{now_id}"
                if acquire_lock(lock_key, ttl=30 * 24 * 3600) is None:
                    continue  # this exact reversal was already surfaced recently
                if then_now.get("reversal_reason") == "sign_flip":
                    then_mos = (then_now["then"].get("payload") or {}).get("margin_of_safety_pct")
                    now_mos  = (then_now["now"].get("payload") or {}).get("margin_of_safety_pct")
                    candidate_fact = (
                        f"El usuario tiene {ticker} en su portafolio. Su tesis de inversión sobre {ticker} "
                        f"cambió materialmente: el margen de seguridad pasó de {then_mos:+.1f}% a {now_mos:+.1f}% "
                        f"entre su análisis más antiguo y el más reciente registrados en la app."
                    )
                else:
                    candidate_fact = (
                        f"El usuario compró o vendió {ticker} sin haber registrado una nueva tesis desde su "
                        f"último análisis guardado sobre esta empresa — su razonamiento puede estar desactualizado."
                    )
                candidate_category = f"ai_insight_reversal_{ticker}"
                break  # one candidate per user per scan — quality over quantity

            # 2. Concentration risk — only checked if no reversal candidate.
            if not candidate_fact:
                values: dict[str, float] = {}
                total = 0.0
                for p in positions:
                    t, shares = p.get("ticker"), float(p.get("shares") or 0)
                    if not t or not shares:
                        continue
                    q = await asyncio.to_thread(fh_quote, t)
                    price = (q or {}).get("price") or float(p.get("avgPrice") or 0)
                    val = shares * price
                    values[t] = values.get(t, 0) + val
                    total += val
                if total > 0:
                    worst_ticker, worst_val = max(values.items(), key=lambda kv: kv[1])
                    pct = worst_val / total * 100
                    if pct >= 40:
                        lock_key = f"ai_insight_concentration:{uid}:{worst_ticker}"
                        if acquire_lock(lock_key, ttl=30 * 24 * 3600) is not None:
                            candidate_fact = (
                                f"El {pct:.0f}% del portafolio del usuario está concentrado en una sola posición: "
                                f"{worst_ticker}. Esto representa un riesgo de concentración significativo."
                            )
                            candidate_category = f"ai_insight_concentration_{worst_ticker}"

            if not candidate_fact:
                continue

            gate_result = await _ai_insight_quality_gate(candidate_fact, "en" if is_en else "es")
            if not gate_result:
                continue

            await _increment_ai_insight_quota(uid, profile, db)
            await send_push(
                uid, candidate_category,
                gate_result["title"], gate_result["body"],
                {"screen": "chat", "msg": gate_result["body"]},
                db,
            )
            sent += 1
            await asyncio.sleep(random.uniform(0.1, 0.3))

        logger.info("job_ai_insight_scan: %d insight notifications sent", sent)
    except Exception as e:
        logger.error("job_ai_insight_scan failed: %s", e)


_MARKET_CRASH_THRESHOLD_PCT = -3.0  # S&P 500 single-day drop that triggers the alert


async def job_market_crash_alert():
    """Cada 5 min, 9:30 AM–4:00 PM ET lun-vie — detecta una caída del S&P 500
    de -3% o más en un solo día (vía SPY como proxy, igual que job_market_open/
    job_market_close) y manda una alerta urgente. send_push dedupea por
    categoría+día, así que aunque el job corra cada 5 min mientras el mercado
    siga en rojo, cada usuario recibe como máximo un push por día.

    Gated on push_volatility, not push_portfolio_alerts — Diego, 2026-08-30:
    a market-wide S&P crash IS the real "evento de alta volatilidad" the
    push_volatility toggle (Ajustes) describes; it was previously reusing
    push_portfolio_alerts (a per-holding-move toggle) while push_volatility
    sat in the schema/UI read by nothing, a phantom preference a user could
    switch off believing it did something."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.services.price_alert_service import NO_CATALYST

    if _is_market_holiday_today():
        logger.info("job_market_crash_alert skipped: market holiday")
        return

    db = get_supabase()
    try:
        spy_q = await asyncio.to_thread(_finnhub_quote, "SPY")
        pct = spy_q["pct"] if spy_q else None

        if pct is None or pct > _MARKET_CRASH_THRESHOLD_PCT:
            return

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_volatility", True)
        )
        uids = [r["user_id"] for r in (prefs_res.data or [])]
        if not uids:
            return

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,subscription_tier,trial_started_at,preferred_language,streak_bonus_premium_until")
            .in_("user_id", uids)
        )
        prof_map = {r["user_id"]: r for r in (prof_res.data or [])}

        # Premium: "how does this affect YOUR portfolio" — reuses whatever
        # job_portfolio_alerts already computed and cached today for this
        # user's own holdings (real WHY + real-fundamentals verdict), rather
        # than triggering a new AI call here. On a real crash day most of a
        # user's movers will already be cached (they moved individually too).
        # If nothing's cached for any of their holdings, the generic copy
        # below is used unchanged — this never blocks or adds AI spend.
        # Diego, 2026-08-30.
        from app.core.cache import cache_get
        from app.services.notification_engine import _today_et
        today_et = _today_et()
        premium_uids_for_portfolio = [
            uid for uid in uids
            if _is_premium_user(
                prof_map.get(uid, {}).get("subscription_tier", "free"),
                prof_map.get(uid, {}).get("trial_started_at"),
                prof_map.get(uid, {}).get("streak_bonus_premium_until"),
            )
        ]
        portfolio_map: dict[str, list] = {}
        for uid in premium_uids_for_portfolio:
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            pos = _agg_positions(port_res.data or [])
            if pos:
                portfolio_map[uid] = pos

        def _user_portfolio_blurb(uid: str, is_en: bool) -> str | None:
            """Picks the user's own holding with the biggest cached move today
            that also has a real WHY/verdict, and renders "TICKER: reason.
            verdict" — or None if nothing's cached for any of their tickers."""
            tickers = {p["ticker"] for p in portfolio_map.get(uid, []) if p.get("ticker")}
            if not tickers:
                return None
            best_ticker, best_pct, best_why, best_verdict = None, -1.0, None, None
            for t in tickers:
                cached_why = cache_get(f"price_why:{t}:{today_et}")
                if not cached_why:
                    continue
                cached_pct = abs(cached_why.get("pct") or 0)
                if cached_pct <= best_pct:
                    continue
                why_key = "why_en" if is_en else "why"
                why_val = cached_why.get(why_key) or cached_why.get("why")
                if not why_val or why_val == NO_CATALYST:
                    continue
                cached_verdict = cache_get(f"price_verdict:{t}:{today_et}") or {}
                verdict_key = "verdict_en" if is_en else "verdict"
                best_ticker, best_pct = t, cached_pct
                best_why = why_val
                best_verdict = cached_verdict.get(verdict_key) or cached_verdict.get("verdict")
            if not best_ticker:
                return None
            blurb = f"{best_ticker} {best_why}."
            if best_verdict:
                blurb += f" {best_verdict}"
            return blurb

        premium_title_es = "🚨 ¡URGENTE!"
        premium_body_es  = (
            f"Tenemos que hablar de lo que está pasando en la bolsa de valores — "
            f"el S&P 500 cayó {abs(pct):.1f}% hoy. Abre Nuvos y hablemos."
        )
        free_title_es = "📉 El mercado está cayendo fuerte"
        free_body_es  = (
            f"El S&P 500 cayó {abs(pct):.1f}% hoy. Activa Premium para que tu Arthur "
            f"te explique qué está pasando y qué hacer al respecto."
        )
        premium_title_en = "🚨 URGENT!"
        premium_body_en  = (
            f"We need to talk about what's happening in the stock market — "
            f"the S&P 500 dropped {abs(pct):.1f}% today. Open Nuvos and let's talk."
        )
        free_title_en = "📉 The market is dropping hard"
        free_body_en  = (
            f"The S&P 500 dropped {abs(pct):.1f}% today. Activate Premium so your AI Mentor "
            f"can explain what's happening and what to do about it."
        )

        sent = 0
        for i, uid in enumerate(uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            prof = prof_map.get(uid, {})
            is_prem = _is_premium_user(prof.get("subscription_tier", "free"), prof.get("trial_started_at"), prof.get("streak_bonus_premium_until"))
            is_en   = (prof.get("preferred_language") or "es") == "en"
            if is_en:
                title, body = (premium_title_en, premium_body_en) if is_prem else (free_title_en, free_body_en)
            else:
                title, body = (premium_title_es, premium_body_es) if is_prem else (free_title_es, free_body_es)

            # "How does this affect YOUR portfolio" — Premium only, only if
            # it fits, only from what's already cached (no new AI spend here).
            if is_prem:
                blurb = _user_portfolio_blurb(uid, is_en)
                if blurb:
                    candidate = f"{body} {blurb}"
                    if len(candidate) <= 260:
                        body = candidate

            await send_push(
                uid, "market_crash_alert", title, body,
                {"screen": "chat", "sp500_pct": pct}, db,
            )
            sent += 1
            await asyncio.sleep(random.uniform(0, 0.12))

        logger.info("Market crash alert: S&P 500 %.2f%%, %d users notified", pct, sent)
    except Exception as e:
        logger.error("job_market_crash_alert failed: %s", e)


def _finnhub_earnings_today(hour_filter: str | None = None) -> dict[str, dict]:
    """Fetch today's earnings from Finnhub calendar.

    Args:
        hour_filter: "BMO" | "AMC" | None (all). Finnhub values: BMO, AMC, DMT.

    Returns:
        {ticker: {eps_actual, eps_estimate, rev_actual_b, rev_estimate_b, beat_eps, beat_rev, hour}}
    """
    import pytz
    import requests as req_lib

    fh_key = os.getenv("FINNHUB_API_KEY", "")
    if not fh_key:
        return {}

    today_str = datetime.now(pytz.timezone("America/New_York")).strftime("%Y-%m-%d")
    try:
        resp = req_lib.get(
            "https://finnhub.io/api/v1/calendar/earnings",
            params={"from": today_str, "to": today_str, "token": fh_key},
            timeout=10,
        )
        resp.raise_for_status()
        events = resp.json().get("earningsCalendar") or []
    except Exception as e:
        logger.warning("Finnhub earnings calendar failed: %s", e)
        return {}

    out: dict[str, dict] = {}
    for ev in events:
        hour = (ev.get("hour") or "").upper()
        if hour_filter and hour != hour_filter:
            continue
        eps_actual   = ev.get("epsActual")
        eps_estimate = ev.get("epsEstimate")
        # Finnhub revenue is in raw USD — convert to billions for display
        rev_a = ev.get("revenueActual")
        rev_e = ev.get("revenueEstimate")
        beat_eps = (
            eps_actual is not None and eps_estimate is not None and eps_actual >= eps_estimate
        )
        beat_rev = (
            rev_a is not None and rev_e is not None and rev_e > 0 and rev_a >= rev_e
        )
        out[ev["symbol"]] = {
            "eps_actual":     round(float(eps_actual),   2) if eps_actual   is not None else None,
            "eps_estimate":   round(float(eps_estimate), 2) if eps_estimate is not None else None,
            "rev_actual_b":   round(float(rev_a) / 1e9, 2) if rev_a        is not None else None,
            "rev_estimate_b": round(float(rev_e) / 1e9, 2) if rev_e        is not None else None,
            "beat_eps":  beat_eps,
            "beat_rev":  beat_rev,
            "hour":      hour,
            "quarter":   ev.get("quarter"),
            "year":      ev.get("year"),
        }
    return out


def _earnings_push_content(
    ticker: str,
    res: dict,
    language: str = "es",
) -> tuple[str, str]:
    """Return (title, body) for an earnings push notification. Diego,
    2026-08-30: one single fixed format, same for every user (no Premium
    vs Free split) —

    "{Company} reportó ganancias"
    "Ingresos: $96.8B vs $92.3B est. 🟢"
    "EPS: $2.22 vs $2.06 est. 🟢"
    ""
    "Entra a Nuvos para ver cómo afecta a tu portafolio"

    Revenue line before EPS. Badge is the real 🟢/🟡/🔴 surprise-%
    classification (_earnings_result_badge), computed independently for
    revenue and EPS — never a guess, omitted if either real number is
    missing. A figure line is dropped entirely if Finnhub hasn't reported
    that number for this company."""
    is_en = language == "en"
    eps_a = res.get("eps_actual")
    eps_e = res.get("eps_estimate")
    rev_a = res.get("rev_actual_b")
    rev_e = res.get("rev_estimate_b")

    company = _company_name(ticker)
    title = f"{company} reported earnings" if is_en else f"{company} reportó ganancias"

    lines = []
    if rev_a is not None:
        if rev_e is not None:
            emoji, _ = _earnings_result_badge(rev_a, rev_e, is_en)
            badge = f" {emoji}" if emoji else ""
            lines.append(f"Revenue: ${rev_a:.1f}B vs ${rev_e:.1f}B est.{badge}" if is_en else f"Ingresos: ${rev_a:.1f}B vs ${rev_e:.1f}B est.{badge}")
        else:
            lines.append(f"Revenue: ${rev_a:.1f}B" if is_en else f"Ingresos: ${rev_a:.1f}B")
    if eps_a is not None:
        if eps_e is not None:
            emoji, _ = _earnings_result_badge(eps_a, eps_e, is_en)
            badge = f" {emoji}" if emoji else ""
            lines.append(f"EPS: ${eps_a:.2f} vs ${eps_e:.2f} est.{badge}" if is_en else f"EPS: ${eps_a:.2f} vs ${eps_e:.2f} est.{badge}")
        else:
            lines.append(f"EPS: ${eps_a:.2f}")

    if not lines:
        return title, (f"{ticker} just reported earnings" if is_en else f"{ticker} acaba de reportar resultados")

    closing = "Enter Nuvos to see how this affects your portfolio" if is_en else "Entra a Nuvos para ver cómo afecta a tu portafolio"
    body = "\n".join(lines) + "\n\n" + closing
    return title, body


async def _job_earnings_dispatch(hour_filter: str | None = None):
    """Shared earnings-results dispatch. hour_filter=None (the only caller
    now, job_earnings_watch) checks for ANY session (BMO/AMC/DMT) reported
    so far today — the polling cadence, not this filter, is what makes the
    notification arrive close to the moment Finnhub confirms the report."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push

    if not _is_market_open_today():
        return

    db = get_supabase()

    # 1. Fetch today's earnings from Finnhub for the given session
    results_map = await asyncio.to_thread(_finnhub_earnings_today, hour_filter)
    if not results_map:
        return

    # Finnhub's calendar includes every ticker SCHEDULED to report today, even
    # ones whose actuals haven't posted yet (pre-market names before the print,
    # after-market names before the close). Only treat a ticker as "reported"
    # once it has a real actual number — this is what correctly distinguishes
    # BMO vs. AMC timing instead of a fixed clock guess.
    results_map = {
        t: r for t, r in results_map.items()
        if r.get("eps_actual") is not None or r.get("rev_actual_b") is not None
    }
    if not results_map:
        return

    reported_tickers = set(results_map.keys())
    logger.info("job_earnings_watch: %d tickers reported so far: %s", len(reported_tickers), reported_tickers)

    # 2. Load all users
    users_res = await run_query(db.table("user_profiles").select("user_id,name,preferred_language"))
    users = users_res.data or []
    if not users:
        return

    # 3. For efficiency: bulk load all portfolios + watchlists
    port_res  = await run_query(db.table("user_portfolio").select("user_id,positions"))
    watch_res = await run_query(db.table("watchlist").select("user_id,ticker"))

    port_by_uid: dict[str, list] = {}
    for r in (port_res.data or []):
        raw = r.get("positions") or {}
        pos = raw.get("positions", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
        if pos:
            port_by_uid[r["user_id"]] = pos

    # watchlist: {user_id: set(tickers)}
    watch_by_uid: dict[str, set] = {}
    for r in (watch_res.data or []):
        watch_by_uid.setdefault(r["user_id"], set()).add(r["ticker"])

    # 4. Fan out
    notified = 0
    for u in users:
        uid       = u["user_id"]
        positions = port_by_uid.get(uid, [])
        watchlist = watch_by_uid.get(uid, set())

        port_tickers  = {p["ticker"] for p in positions if p.get("ticker")}
        relevant      = (port_tickers | watchlist) & reported_tickers
        if not relevant:
            continue

        language  = (u.get("preferred_language") or "es")
        await asyncio.sleep(random.uniform(0, 0.05))
        for ticker in relevant:
            res  = results_map[ticker]
            title, body = _earnings_push_content(ticker, res, language=language)
            # Investment Graph — earnings reports are the market_event node:
            # they get linked automatically to any user holding/watching
            # this ticker, the same relevance check the push notification
            # itself already uses.
            from app.services import investment_graph_service as graph_service
            asyncio.create_task(graph_service.log_event(
                uid, ticker, "market_event",
                payload={
                    "kind": "earnings", "beat_eps": res.get("beat_eps"),
                    "eps_actual": res.get("eps_actual"), "eps_estimate": res.get("eps_estimate"),
                },
            ))
            # Diego, 2026-08-30: one single notification, same for everyone —
            # no Premium-only extra line, no separate free-tier deep link.
            data = {"ticker": ticker, "screen": f"earnings/{ticker}"}
            await send_push(
                uid, f"earnings_{ticker.lower()}",
                title, body,
                data,
                db,
            )
            notified += 1

    if notified:
        logger.info("job_earnings_watch: %d notifications sent", notified)


async def job_earnings_watch():
    """Every 15 min, 7 AM-7 PM ET Mon-Fri — the single earnings
    notification per company per day: fires as soon as Finnhub confirms a
    report (BMO as early as ~6-7am, AMC after the 4pm close), not on a
    fixed clock. send_push's per-user/category/day dedup (notification_
    engine.py) already guarantees a ticker that's already been notified
    today is skipped on every later tick, so polling frequently just
    shortens the delay — it never double-sends."""
    try:
        await _job_earnings_dispatch(None)
    except Exception as e:
        logger.error("job_earnings_watch failed: %s", e)


# ─────────────────────────────────────────────────────────────────────────────
# Macro economic events (CPI, Core CPI, PCE, Core PCE, NFP, Unemployment,
# FOMC, GDP) — reuses the macro_economic_events table already populated
# daily by job_refresh_macro_calendar (app/services/macro_calendar_service.py)
# for the Watchlist calendar's display-only macro layer. Diego, 2026-09-07:
# same "results just posted" push pattern as job_earnings_watch, but for
# market-moving economic data instead of company earnings. Deliberately NOT
# gated on _is_market_holiday_today() — these are federal/Fed releases, not
# NYSE trading events (same reasoning that keeps job_major_news_alert
# ungated on holidays — see feedback_holiday_notification_suppression).
# ─────────────────────────────────────────────────────────────────────────────

_TRACKED_MACRO_EVENT_TYPES = {
    "cpi", "core_cpi", "pce", "core_pce", "nfp",
    "unemployment_rate", "fomc_rate_decision", "gdp",
}

_MACRO_EVENT_DISPLAY_NAME: dict[str, dict[str, str]] = {
    "cpi":                {"es": "CPI",                                   "en": "CPI"},
    "core_cpi":           {"es": "Core CPI",                              "en": "Core CPI"},
    "pce":                {"es": "PCE",                                   "en": "PCE"},
    "core_pce":           {"es": "Core PCE",                              "en": "Core PCE"},
    "nfp":                {"es": "Nómina no agrícola (NFP)",              "en": "Nonfarm Payrolls (NFP)"},
    "unemployment_rate":  {"es": "Tasa de desempleo",                     "en": "Unemployment rate"},
    "fomc_rate_decision": {"es": "Decisión de tasa de la Fed (FOMC)",     "en": "Fed rate decision (FOMC)"},
    "gdp":                {"es": "PIB",                                  "en": "GDP"},
}

_MACRO_EVENT_VALUE_LABEL: dict[str, dict[str, str]] = {
    "cpi":                {"es": "Interanual",              "en": "YoY"},
    "core_cpi":           {"es": "Interanual (subyacente)",  "en": "Core YoY"},
    "pce":                {"es": "Interanual",              "en": "YoY"},
    "core_pce":           {"es": "Interanual (subyacente)",  "en": "Core YoY"},
    "nfp":                {"es": "Empleos creados",          "en": "Jobs added"},
    "unemployment_rate":  {"es": "Tasa",                     "en": "Rate"},
    "fomc_rate_decision": {"es": "Tasa de referencia",       "en": "Rate"},
    "gdp":                {"es": "Crecimiento QoQ",          "en": "QoQ growth"},
}

_MACRO_MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio",
                    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"]
_MACRO_MONTHS_EN = ["January", "February", "March", "April", "May", "June",
                    "July", "August", "September", "October", "November", "December"]


def _macro_event_push_content(
    event: dict,
    language: str,
    is_premium: bool,
    first_name: str,
) -> tuple[str, str]:
    """(title, body) for a macro-event push. Mirrors _earnings_push_content's
    shape (headline result line, then a CTA) but the CTA branches on Premium
    — Diego, 2026-09-07: Free users get an explicit upsell instead of a
    silent deep link into a paywall, Premium users get a personalized nudge
    by first name straight into the portfolio-impact explanation."""
    import pytz

    is_en = language == "en"
    event_type = event.get("event_type", "")
    name_map  = _MACRO_EVENT_DISPLAY_NAME.get(event_type, {})
    label_map = _MACRO_EVENT_VALUE_LABEL.get(event_type, {})
    event_label = name_map.get("en" if is_en else "es") or event.get("event_name") or event_type
    value_label = label_map.get("en" if is_en else "es") or ("Result" if is_en else "Resultado")

    try:
        dt_utc = datetime.fromisoformat(event["event_date_utc"])
        dt_et  = dt_utc.astimezone(pytz.timezone("America/New_York"))
        months = _MACRO_MONTHS_EN if is_en else _MACRO_MONTHS_ES
        month  = months[dt_et.month - 1]
    except Exception:
        month = None

    title = f"📊 {event_label} ({month}) is out" if is_en and month else \
            f"📊 {event_label} ({month}) se publicó" if month else \
            (f"📊 {event_label} is out" if is_en else f"📊 {event_label} se publicó")

    actual   = event.get("actual_value")
    estimate = event.get("estimate_value")
    previous = event.get("previous_value")

    if actual is None:
        return title, ""

    line = f"{value_label}: {actual}"
    if estimate is not None:
        line += f" vs {estimate} " + ("est." if is_en else "esperado")
    if previous is not None:
        line += f" ({'previous' if is_en else 'anterior'}: {previous})"

    if is_premium:
        cta = f"Come see how this affects you, {first_name}" if is_en else f"Ven a ver cómo te afecta a ti, {first_name}"
    else:
        cta = "Join Premium today to find out how this affects you" if is_en else "Únete a Premium hoy para que conozcas cómo te afecta a ti"

    body = line + "\n\n" + cta
    return title, body


async def job_macro_event_watch():
    """Every 15 min, 8 AM-3 PM ET Mon-Fri — the single macro-event
    notification per release per user: fires as soon as a real `actual_value`
    shows up for one of _TRACKED_MACRO_EVENT_TYPES (CPI/Core CPI/PCE/Core
    PCE/NFP/Unemployment/FOMC/GDP), all released between 8:30am (most) and
    2pm ET (FOMC). Each tick refreshes TODAY's events from FMP itself
    (refresh_todays_macro_events) before checking — the daily 6am full sync
    alone isn't enough, since it runs before same-day releases post (see
    that function's docstring for the 2026-09-13 incident this fixed).
    send_push's per-user/category/day dedup already guarantees a released
    event is only ever pushed once per user, so polling frequently just
    shortens the delay — it never double-sends."""
    import pytz
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.services.macro_calendar_service import refresh_todays_macro_events

    db = get_supabase()
    try:
        # Root-cause fix, 2026-09-13: the daily 6am full sync runs BEFORE
        # same-day releases (e.g. 8:30am CPI) post, so actual_value stayed
        # null here all day and this job never had fresh data to check —
        # a targeted one-day FMP refresh right before the query below closes
        # that gap (see refresh_todays_macro_events's docstring).
        try:
            await refresh_todays_macro_events()
        except Exception as e:
            logger.warning("job_macro_event_watch: refresh_todays_macro_events failed: %s", e)

        today_et = datetime.now(pytz.timezone("America/New_York")).date().isoformat()
        events_res = await run_query(
            db.table("macro_economic_events")
            .select("event_id,event_type,event_name,event_date_utc,actual_value,estimate_value,previous_value")
            .gte("event_date_utc", f"{today_et}T00:00:00+00:00")
            .lt("event_date_utc", f"{today_et}T23:59:59+00:00")
        )
        events = [
            e for e in (events_res.data or [])
            if e.get("event_type") in _TRACKED_MACRO_EVENT_TYPES and e.get("actual_value") is not None
        ]
        if not events:
            return

        users_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,preferred_language,streak_bonus_premium_until")
        )
        users = users_res.data or []
        if not users:
            return

        notified = 0
        for event in events:
            category = f"macro_{event['event_type']}_{event['event_id'][:16]}"
            for u in users:
                uid       = u["user_id"]
                language  = u.get("preferred_language") or "es"
                is_prem   = _is_premium_user(
                    u.get("subscription_tier") or "free",
                    u.get("trial_started_at"),
                    u.get("streak_bonus_premium_until"),
                )
                first_name = (u.get("name") or "Inversor").split()[0]
                title, body = _macro_event_push_content(event, language, is_prem, first_name)
                if not body:
                    continue
                data = {"screen": "watchlist", "event_id": event["event_id"], "macro": True}
                await send_push(uid, category, title, body, data, db)
                notified += 1
                await asyncio.sleep(random.uniform(0, 0.02))

        if notified:
            logger.info("job_macro_event_watch: %d notifications sent across %d event(s)", notified, len(events))
    except Exception as e:
        logger.error("job_macro_event_watch failed: %s", e)


# ─────────────────────────────────────────────────────────────────────────────
# Email jobs
# ─────────────────────────────────────────────────────────────────────────────

async def send_birthday_emails():
    """Daily at 8:00 AM ET — send birthday email + 7-day Premium trial to users with birthday today."""
    if not settings.resend_api_key:
        return
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    db = get_supabase()
    today = datetime.now(timezone.utc).date()
    try:
        users_res = await run_query(
            db.table("user_profiles").select("user_id,name,birth_date,preferred_language")
        )
        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}
        sent = 0
        for u in (users_res.data or []):
            bd_str = u.get("birth_date")
            if not bd_str:
                continue
            try:
                from datetime import date
                bd = date.fromisoformat(str(bd_str)[:10])
                if bd.month != today.month or bd.day != today.day:
                    continue
            except Exception:
                continue
            email = auth_users.get(u["user_id"])
            if not email:
                continue
            is_en = (u.get("preferred_language") or "es") == "en"
            html = build_birthday_html(u.get("name") or "Inversor", language="en" if is_en else "es")
            subject = "🎂 Happy Birthday! Your gift from Nuvos AI" if is_en else "🎂 ¡Feliz cumpleaños! Tu regalo de Nuvos AI"
            ok   = await send_email(email, subject, html)
            if ok:
                sent += 1
                logger.info("Birthday email sent to %s", u["user_id"])
        logger.info("Birthday emails: %d sent", sent)
    except Exception as e:
        logger.error("send_birthday_emails failed: %s", e)


async def send_reengagement_emails():
    """Saturdays — email users inactive for 7+ days with 3 notable portfolio
    movers. Was fully built but never scheduled or wired up (2026-08-21
    audit) — this is the only one of that audit's 3 dormant email jobs
    Diego actually asked to turn on."""
    if not settings.resend_api_key:
        return
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    db = get_supabase()
    cutoff = datetime.now(timezone.utc) - timedelta(days=7)
    try:
        # Inactivity signal: Supabase Auth's own last_sign_in_at, not
        # notification_preferences.last_opened_app — that column is only
        # ever updated when a user opens a PUSH notification
        # (notification_engine.py's track_event, "opened" branch), so
        # someone using the app daily via web without ever tapping a push
        # would look permanently "inactive" and get told their portfolio
        # misses them while they're using it right now (2026-08-21, found
        # while wiring this job up — it was never scheduled before, so this
        # bug had never actually fired on a real user).
        auth_users_list = await fetch_all_auth_users(db)
        auth_users = {u.id: u.email for u in auth_users_list}
        inactive_ids_from_auth = {
            u.id for u in auth_users_list
            if not u.last_sign_in_at or u.last_sign_in_at < cutoff
        }
        if not inactive_ids_from_auth:
            logger.info("Re-engagement email: no inactive users found")
            return

        # No dedicated toggle exists for this specific email (win-back,
        # inactive-users-only) — reuses email_weekly_summary, the closest
        # existing opt-out (same weekly cadence, same "summary-style" email
        # category as job_daily_email's Friday send, which gates on this
        # same column). Without this, a user who explicitly turned off
        # weekly emails would still get this one — the function never
        # checked ANY opt-out before this fix.
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,email_weekly_summary")
            .in_("user_id", list(inactive_ids_from_auth))
        )
        opted_out = {p["user_id"] for p in (prefs_res.data or []) if p.get("email_weekly_summary") is False}
        inactive_uids = [uid for uid in inactive_ids_from_auth if uid not in opted_out]
        if not inactive_uids:
            logger.info("Re-engagement email: no inactive users found (all opted out)")
            return

        users_res = await run_query(
            db.table("user_profiles").select("user_id,name").in_("user_id", inactive_uids)
        )

        all_tickers: set[str] = set()
        port_map: dict[str, list] = {}
        for u in (users_res.data or []):
            uid = u["user_id"]
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            if port_res.data:
                pos = _agg_positions(port_res.data or [])
                port_map[uid] = pos
                all_tickers.update(p["ticker"] for p in pos if p.get("ticker"))

        prices = await _finnhub_prices_batch(list(all_tickers)) if all_tickers else {}

        sent = 0
        for u in (users_res.data or []):
            uid   = u["user_id"]
            email = auth_users.get(uid)
            if not email:
                continue
            positions = port_map.get(uid, [])
            movers = []
            for p in positions:
                ticker = p.get("ticker")
                if ticker and ticker in prices:
                    px = prices[ticker]
                    if px["prev"] > 0:
                        pct = (px["curr"] - px["prev"]) / px["prev"] * 100
                        movers.append({"ticker": ticker, "change_pct": pct})
            movers.sort(key=lambda x: abs(x["change_pct"]), reverse=True)

            html = build_reengagement_html(u.get("name") or "Inversor", movers[:3])
            ok   = await send_email(email, "📱 Tu portafolio te extraña — Nuvos AI", html)
            if ok:
                sent += 1
        logger.info("Re-engagement emails: %d sent to %d inactive users", sent, len(inactive_uids))
    except Exception as e:
        logger.error("send_reengagement_emails failed: %s", e)


_EDUCATIONAL_CONCEPTS = [
    {
        "concept": "El poder del interés compuesto",
        "explanation": "El interés compuesto es la capacidad de tus ganancias de generar más ganancias a lo largo del tiempo. A diferencia del interés simple, donde solo ganas sobre el capital inicial, con el compuesto tus rendimientos se reinvierten y trabajan junto al capital original.\n\nEinstein lo llamó la octava maravilla del mundo. La clave está en el tiempo: cuanto antes comiences, mayor es el efecto multiplicador. Incluso pequeñas contribuciones periódicas pueden convertirse en sumas significativas a largo plazo gracias a este principio.",
        "example": "Si inviertes $200 al mes desde los 25 años con un 8% anual promedio, a los 65 tendrás aproximadamente $702,000. Si empiezas a los 35, tendrás solo $298,000 — menos de la mitad, aunque inviertas la misma cantidad mensual.",
    },
    {
        "concept": "Dollar Cost Averaging (DCA)",
        "explanation": "El Dollar Cost Averaging consiste en invertir una cantidad fija de dinero en intervalos regulares, independientemente de si el mercado está subiendo o bajando. Con esto, compras más participaciones cuando los precios son bajos y menos cuando son altos, reduciendo tu costo promedio por acción a lo largo del tiempo.\n\nEsta estrategia elimina la presión de intentar 'timing' del mercado — uno de los errores más comunes entre inversores. En lugar de preguntarte '¿es el mejor momento para entrar?', simplemente inviertes con consistencia.",
        "example": "Si inviertes $100 cada semana en un ETF: cuando está a $50/acción compras 2, cuando baja a $25 compras 4, cuando sube a $100 compras 1. Tu precio promedio resulta mejor que si hubieras comprado todo de una sola vez.",
    },
    {
        "concept": "El ratio P/E (Precio/Ganancias)",
        "explanation": "El P/E ratio es la métrica más utilizada para valorar empresas en bolsa. Te dice cuántos dólares estás pagando por cada dólar de ganancia anual que genera la empresa. Un P/E alto puede indicar que el mercado espera mucho crecimiento futuro; uno bajo puede señalar que la acción está 'barata' o que el mercado tiene dudas sobre la empresa.\n\nNo existe un P/E 'correcto' universal — depende del sector, el ciclo económico y el crecimiento esperado. Lo más útil es comparar el P/E de una empresa con el de sus competidoras directas y con su propio historial.",
        "example": "Si Apple genera $6 de ganancias por acción y cotiza a $180, su P/E es 30x. Eso significa que pagas $30 por cada $1 de ganancia. Compara eso con el P/E histórico de Apple (que ha variado entre 15x y 35x) para evaluar si está cara o barata.",
    },
    {
        "concept": "Diversificación: real vs. ilusoria",
        "explanation": "Diversificar significa repartir el riesgo entre activos que no se mueven de la misma manera. El problema es que muchos inversores creen que tienen un portafolio diversificado cuando en realidad todos sus activos están correlacionados y caen juntos en momentos de crisis.\n\nLa diversificación real implica combinar activos de distintos sectores, geografías, tamaños de empresa, y clases de activo (acciones, bonos, commodities). Una cartera de 10 acciones tecnológicas norteamericanas tiene muy poca diversificación real.",
        "example": "En la caída del mercado de 2022, quien tenía solo tecnología perdió un 35-40%. Quien tenía también energía, commodities y bonos a corto plazo vio caídas mucho menores, porque esos sectores se comportaron de manera diferente.",
    },
    {
        "concept": "'Comprar el rumor, vender la noticia'",
        "explanation": "Uno de los fenómenos más contraintuitivos del mercado: cuando se confirma una buena noticia, la acción muchas veces baja en lugar de subir. ¿Por qué? Porque los inversores más informados ya habían comprado anticipando la noticia (el 'rumor'), y cuando se confirma, aprovechan para vender y tomar ganancias.\n\nEste patrón aparece constantemente en earnings, anuncios de productos, aprobaciones regulatorias y datos económicos. La buena noticia ya estaba 'descontada' en el precio antes de que fuera pública.",
        "example": "Apple anuncia un iPhone revolucionario. La acción sube semanas antes del evento (el rumor). El día del lanzamiento oficial, aunque las reseñas son excelentes, la acción cae 3%. Los que compraron en el rumor están vendiendo en la noticia.",
    },
    {
        "concept": "El VIX: índice del miedo del mercado",
        "explanation": "El VIX (Volatility Index) mide cuánta volatilidad espera el mercado en los próximos 30 días, calculada a partir de las opciones del S&P 500. Se lo conoce como el 'índice del miedo': cuando el mercado está tranquilo, el VIX es bajo; cuando hay pánico o incertidumbre extrema, el VIX sube.\n\nHabituamente el VIX ronda entre 12 y 20. Por encima de 30 indica turbulencia significativa; sobre 40 es pánico extremo. Para inversores de largo plazo, los picos del VIX han sido históricamente buenos momentos de compra.",
        "example": "Durante el crash de COVID-19 en marzo 2020, el VIX llegó a 85 — el nivel más alto de su historia. Quienes compraron S&P 500 en ese punto vieron retornos del 100%+ en los siguientes 18 meses.",
    },
]


async def send_educational_emails():
    """Biweekly (1st and 15th of month) — rotating educational concept email to all users."""
    if not settings.resend_api_key:
        return
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    from app.services.email_service import build_educational_email_html
    db = get_supabase()
    today = datetime.now(timezone.utc).date()
    # Only run on 1st and 15th
    if today.day not in (1, 15):
        return
    # Pick concept: day-1 = first half of month, day-15 = second half
    # Rotate through concepts by (year * 24 + month * 2 + (0 if day==1 else 1))
    idx = (today.year * 24 + (today.month - 1) * 2 + (0 if today.day == 1 else 1)) % len(_EDUCATIONAL_CONCEPTS)
    concept_data = _EDUCATIONAL_CONCEPTS[idx]
    try:
        users_res  = await run_query(db.table("user_profiles").select("user_id,name"))
        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}
        sent = 0
        for u in (users_res.data or []):
            email = auth_users.get(u["user_id"])
            if not email:
                continue
            html = build_educational_email_html(
                name=u.get("name") or "Inversor",
                concept=concept_data["concept"],
                explanation=concept_data["explanation"],
                example=concept_data["example"],
            )
            ok = await send_email(email, f"📚 Concepto quincenal: {concept_data['concept']}", html)
            if ok:
                sent += 1
        logger.info("Educational emails: %d sent (concept #%d)", sent, idx)
    except Exception as e:
        logger.error("send_educational_emails failed: %s", e)


# ── Daily habit system — Sunday portfolio review ──────────────────────────────
async def job_sunday_portfolio_review():
    """Domingo 5:00 PM ET — resumen semanal del portafolio: cambio de valor
    de Lunes (apertura, precio en vivo) a Viernes (cierre, precio en vivo),
    usando weekly_range_snapshots (migración 082) — no
    fmg_portfolio_snapshots, que es costo de compra y casi no se mueve con
    el mercado. Diego, 2026-08-30: un solo formato fijo con datos 100%
    reales para todos los usuarios ("Ganaste +$325 dólares y tu portafolio
    subió +1.8%. Revisa el detalle en Nuvos") — sin IA, sin variantes por
    tier. Si no hay snapshot de apertura del lunes para calcular el
    cambio real, ese usuario simplemente no recibe el push esa semana
    (nunca se inventa un $/%)."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        today = datetime.now(timezone.utc).date()
        week_start = (today - timedelta(days=today.weekday())).isoformat()
        range_res = await run_query(
            db.table("weekly_range_snapshots")
            .select("user_id,snapshot_type,total_value")
            .eq("week_start", week_start)
        )
        close_by_user: dict[str, float] = {}
        open_by_user: dict[str, float] = {}
        for row in (range_res.data or []):
            if row["snapshot_type"] == "close":
                close_by_user[row["user_id"]] = row["total_value"]
            else:
                open_by_user[row["user_id"]] = row["total_value"]
        if not close_by_user:
            logger.info("job_sunday_portfolio_review: no close snapshots for week_start=%s — skipping", week_start)
            return

        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_portfolio_alerts")
        )
        explicit_prefs = {p["user_id"]: p.get("push_portfolio_alerts", True) for p in (prefs_res.data or [])}

        uids = [uid for uid in close_by_user if explicit_prefs.get(uid, True)]
        if not uids:
            return
        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,preferred_language,streak_bonus_premium_until")
            .in_("user_id", uids)
        )
        prof_map = {r["user_id"]: r for r in (prof_res.data or [])}

        sent = 0
        for uid in uids:
            total = close_by_user[uid]
            prev  = open_by_user.get(uid)
            if total <= 0:
                continue
            # No real Monday-open value for this week — can't compute a real
            # $/% change, and the new copy requires one. Never fabricate it.
            if not prev:
                continue
            prof  = prof_map.get(uid, {})
            is_en = (prof.get("preferred_language") or "es") == "en"

            delta = total - prev
            pct   = delta / prev * 100 if prev else 0
            gained = delta >= 0

            if is_en:
                body = (
                    f"You gained +${delta:,.0f} and your portfolio rose +{pct:.1f}%. Check the details in Nuvos."
                    if gained else
                    f"You lost ${abs(delta):,.0f} and your portfolio fell {pct:.1f}%. Check the details in Nuvos."
                )
            else:
                body = (
                    f"Ganaste +${delta:,.0f} dólares y tu portafolio subió +{pct:.1f}%. Revisa el detalle en Nuvos."
                    if gained else
                    f"Perdiste ${abs(delta):,.0f} dólares y tu portafolio cayó {pct:.1f}%. Revisa el detalle en Nuvos."
                )

            await send_push(
                uid, "sunday_portfolio_review",
                "📅 Your week on Nuvos" if is_en else "📅 Tu semana en Nuvos",
                body,
                # Diego's request (Aug 16): opens its own flashcard with this
                # user's real numbers instead of the generic portfolio screen
                # — see weekly_rituals_service.get_portfolio_review, which
                # reuses this exact `body` (never regenerates it with Claude).
                {"screen": "weekly-ritual/portfolio-review"},
                db,
            )
            sent += 1
            await asyncio.sleep(random.uniform(0.05, 0.2))

        logger.info("Sunday portfolio review: %d sent", sent)
    except Exception as e:
        logger.error("job_sunday_portfolio_review failed: %s", e)


async def job_morning_brief():
    """9:15 AM ET weekdays — Diego's "Morning Brief" (Aug 16, extended
    2026-08-30): a greeting + today's top 3 real market events, each with a
    real personalized "how this affects you" line when there's something
    real to say (real $ dividend amount actually paid to this user, real
    reported earnings numbers + YoY growth, real portfolio sector exposure
    for rate-sensitive macro events — never a fabricated price prediction).
    Premium only (reuses push_portfolio_alerts, same toggle Sunday
    Portfolio Review uses, so no new preference column/migration).

    Deliberately zero Claude calls end to end — see
    morning_brief_service.py's module docstring. The events + their
    per-user impact lines are computed once by build_morning_brief (also
    used by the full-screen flashcard this push deep-links to) — not
    recomputed separately here."""
    if not _is_market_open_today():
        logger.info("job_morning_brief: market closed today — skipping")
        return

    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.services.morning_brief_service import build_morning_brief
    from app.core.subscription import is_premium_active

    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id,push_portfolio_alerts")
        )
        eligible = {p["user_id"] for p in (prefs_res.data or []) if p.get("push_portfolio_alerts", True)}
        if not eligible:
            return

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,trial_started_at,streak_bonus_premium_until,preferred_language")
            .in_("user_id", list(eligible))
        )

        sent = 0
        for prof in (prof_res.data or []):
            uid = prof["user_id"]
            if not is_premium_active(prof.get("subscription_tier"), prof.get("trial_started_at"), prof.get("streak_bonus_premium_until")):
                continue
            is_en = (prof.get("preferred_language") or "es") == "en"
            lang = "en" if is_en else "es"
            try:
                brief = await build_morning_brief(uid, lang=lang)
                # Same audience as before: the push is for people with a
                # real portfolio (the flashcard itself now opens for everyone).
                if not brief.get("has_portfolio"):
                    continue

                first = (prof.get("name") or ("Investor" if is_en else "Inversor")).split()[0]
                top_events = brief.get("events") or []

                if top_events:
                    # Diego, 2026-08-30: push body shows just the event
                    # names — the real personalized impact (dividend $,
                    # earnings YoY, sector exposure) still lives in
                    # brief["events"][i]["impact"], rendered in the
                    # full-screen flashcard this push deep-links to.
                    events_lines = "\n".join(f"{i+1}. {ev['label']}" for i, ev in enumerate(top_events))
                    body = (
                        f"Good morning, {first}\nToday in the markets:\n{events_lines}"
                        if is_en else
                        f"Buenos días, {first}\nHoy en la bolsa:\n{events_lines}"
                    )
                else:
                    # No real events found today — Diego, 2026-09-02: say so
                    # plainly rather than quietly swapping in the portfolio $
                    # summary (that read like the feature just changed
                    # topic; a genuine "nothing major today" is itself real,
                    # useful information — CARE's Confianza means never
                    # papering over an empty day with a different feature).
                    body = (
                        f"Good morning, {first}\nNo major market events today. Have a great day!"
                        if is_en else
                        f"Buenos días, {first}\nHoy no hay eventos importantes en la bolsa. ¡Que tengas un gran día!"
                    )

                await send_push(
                    uid, "morning_brief",
                    "🧠 Morning Brief",
                    body,
                    # Deliberately minimal — the flashcard recomputes the full
                    # brief live (free, no AI) when opened; cramming the full
                    # news/events payload in here risks APNs/FCM/web-push's
                    # ~4KB data-payload limit.
                    {"screen": "morning-brief"},
                    db,
                )
                sent += 1
                await asyncio.sleep(random.uniform(0.05, 0.2))
            except Exception as e:
                logger.warning("job_morning_brief failed for %s: %s", uid, e)

        logger.info("Morning Brief: %d sent", sent)
    except Exception as e:
        logger.error("job_morning_brief failed: %s", e)


_BENCHMARK_MIN_SAMPLE = 5  # never store/serve a cohort distribution smaller than this — privacy floor


def _benchmark_cohort(risk_tolerance: str | None) -> str:
    r = (risk_tolerance or "moderate").lower()
    if "conserv" in r:
        return "conservative"
    if "agres" in r or "aggres" in r:
        return "aggressive"
    return "moderate"


async def job_snapshot_business_overview():
    """7:00 AM ET daily — writes today's /admin/overview numbers (users,
    Premium, MRR, churn, DAU/WAU/MAU) as one row so the panel can show trend
    charts instead of just a same-day snapshot (Diego, 2026-09-14)."""
    from app.services.business_overview_service import snapshot_business_overview
    try:
        await snapshot_business_overview()
    except Exception as e:
        logger.error("job_snapshot_business_overview failed: %s", e)


async def job_compute_benchmarks():
    """Domingo 6:00 AM ET — recalcula las distribuciones anónimas de retorno
    acumulado y constancia por cohorte de riesgo (conservador/moderado/
    agresivo), usadas para el benchmarking entre inversionistas ("le ganas
    al 62% de inversionistas con tu perfil"). Solo usuarios Premium con
    portafolio (mismo universo que ya usa el Investor Progress Engine).
    Nunca se guarda qué valor pertenece a qué usuario — solo la distribución
    agregada y anónima de cada cohorte."""
    from app.core.database import get_supabase, run_query
    from app.services import investor_progress_service
    db = get_supabase()
    try:
        prof_res = await run_query(
            db.table("user_profiles").select("user_id,risk_tolerance,subscription_tier,trial_started_at,streak_bonus_premium_until")
        )
        candidates = [
            r for r in (prof_res.data or [])
            if r.get("risk_tolerance") and _is_premium_user(r.get("subscription_tier", "free"), r.get("trial_started_at"), r.get("streak_bonus_premium_until"))
        ]
        if not candidates:
            return

        port_res = await run_query(db.table("user_portfolio").select("user_id"))
        has_portfolio = {r["user_id"] for r in (port_res.data or [])}
        candidates = [r for r in candidates if r["user_id"] in has_portfolio]
        if not candidates:
            return

        return_by_cohort: dict[str, list[float]] = {"conservative": [], "moderate": [], "aggressive": []}
        streak_by_cohort: dict[str, list[float]] = {"conservative": [], "moderate": [], "aggressive": []}
        # investor_score: Nuvos Wrapped's "tu posición dentro de Nuvos" screen —
        # a composite activity/aprendizaje/paciencia/diversificación percentile,
        # deliberately NOT return or patrimonio, so it never reveals what
        # another user is worth or how well they're doing financially.
        score_by_cohort: dict[str, list[float]] = {"conservative": [], "moderate": [], "aggressive": []}

        sem = asyncio.Semaphore(8)  # bounds concurrent network-bound progress computations

        async def _one(uid: str, cohort: str):
            async with sem:
                try:
                    summary = await investor_progress_service.compute_progress_summary(uid)
                except Exception:
                    summary = {}
                if "cumulative_return_pct" in summary:
                    return_by_cohort[cohort].append(summary["cumulative_return_pct"])
                if "consecutive_months_contributing" in summary:
                    streak_by_cohort[cohort].append(float(summary["consecutive_months_contributing"]))
                try:
                    score = await investor_progress_service.compute_investor_score(uid)
                except Exception:
                    score = None
                if score:
                    score_by_cohort[cohort].append(float(score["score"]))

        await asyncio.gather(*[_one(r["user_id"], _benchmark_cohort(r["risk_tolerance"])) for r in candidates])

        stored = 0
        now_iso = datetime.now(timezone.utc).isoformat()
        for metric_key, by_cohort in (
            ("cumulative_return_pct", return_by_cohort),
            ("consecutive_months_contributing", streak_by_cohort),
            ("investor_score", score_by_cohort),
        ):
            for cohort, values in by_cohort.items():
                if len(values) < _BENCHMARK_MIN_SAMPLE:
                    continue
                await run_query(
                    db.table("benchmark_cohort_stats").upsert(
                        {
                            "cohort_key": cohort,
                            "metric_key": metric_key,
                            "values": sorted(values),
                            "sample_size": len(values),
                            "computed_at": now_iso,
                        },
                        on_conflict="cohort_key,metric_key",
                    )
                )
                stored += 1

        logger.info("Benchmark cohorts: %d distributions stored from %d users", stored, len(candidates))
    except Exception as e:
        logger.error("job_compute_benchmarks failed: %s", e)


# ── Daily habit system — quarterly earnings season digest ────────────────────
async def job_quarterly_earnings_digest():
    """Día 5 de enero/abril/julio/octubre, 9:00 AM ET — resumen de qué activos
    del usuario reportan ganancias esta temporada (los próximos ~45 días),
    reutilizando el mismo calendario de earnings que ya usa el preview diario."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    from app.api.routes.earnings import _fetch_events_for_symbol
    db = get_supabase()
    try:
        prefs_res = await run_query(
            db.table("notification_preferences").select("user_id").eq("push_portfolio_alerts", True)
        )
        uids = [r["user_id"] for r in (prefs_res.data or [])]
        if not uids:
            return

        lang_res = await run_query(
            db.table("user_profiles").select("user_id,preferred_language").in_("user_id", uids)
        )
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (lang_res.data or [])}

        window_end = (datetime.now(timezone.utc) + timedelta(days=45)).date()
        today = datetime.now(timezone.utc).date()

        sent = 0
        for i, uid in enumerate(uids):
            if i % 100 == 0 and i > 0:
                await asyncio.sleep(12)
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            if not port_res.data:
                continue
            positions = _agg_positions(port_res.data or [])
            tickers = [p["ticker"] for p in positions if p.get("ticker")]
            if not tickers:
                continue

            reporting: list[str] = []
            for ticker in tickers[:20]:
                events = await asyncio.to_thread(_fetch_events_for_symbol, ticker)
                for ev in events:
                    if ev.get("event_type") == "earnings":
                        try:
                            ev_date = datetime.strptime(ev["event_date"], "%Y-%m-%d").date()
                        except Exception:
                            continue
                        if today <= ev_date <= window_end:
                            reporting.append(ticker)
                            break

            if not reporting:
                continue
            is_en = lang_map.get(uid, "es") == "en"
            names = ", ".join(reporting[:5])
            if is_en:
                extra = f" and {len(reporting) - 5} more" if len(reporting) > 5 else ""
                body = f"Reporting this earnings season: {names}{extra}. Get ready by reviewing expectations on Nuvos."
                push_title = "📈 Earnings season"
            else:
                extra = f" y {len(reporting) - 5} más" if len(reporting) > 5 else ""
                body = f"Esta temporada de earnings reportan: {names}{extra}. Prepárate revisando expectativas en Nuvos."
                push_title = "📈 Temporada de resultados"
            await send_push(
                uid, "quarterly_earnings_digest",
                push_title,
                body,
                {"screen": "portfolio"},
                db,
            )
            sent += 1
            await asyncio.sleep(random.uniform(0.05, 0.2))

        logger.info("Quarterly earnings digest: %d sent", sent)
    except Exception as e:
        logger.error("job_quarterly_earnings_digest failed: %s", e)


async def job_fmg_snapshot():
    """Daily at 16:05 ET — take portfolio snapshots for all active users."""
    from app.services import fmg_service
    try:
        await fmg_service.snapshot_all_active_users()
        logger.info("FMG portfolio snapshots done")
    except Exception as e:
        logger.error("job_fmg_snapshot failed: %s", e)


async def _snapshot_weekly_range(snapshot_type: str, today: date):
    """Live-priced portfolio value for every user with positions, written to
    weekly_range_snapshots under this ISO week's Monday anchor. Shared by
    job_weekly_open_snapshot ('open', fires the first trading day of the
    week) and job_weekly_close_snapshot ('close', fires the last trading
    day of the week) so both halves of the weekly summary use the exact
    same live-quote methodology (unlike fmg_portfolio_snapshots, which is
    cost-basis and doesn't move with the market — see migration 082).
    `today` is the caller's ET calendar date (already validated as the
    first/last trading day of its week) — used as-is so the week anchor
    can never drift a day off from the trading-day check that gated this."""
    from app.core.database import get_supabase, run_query
    db = get_supabase()

    port_res = await run_query(db.table("user_portfolio").select("user_id,positions"))
    portfolio_map = _build_portfolio_map(port_res.data or [])
    if not portfolio_map:
        return
    all_tickers = {p["ticker"] for pos in portfolio_map.values() for p in pos if p.get("ticker")}
    prices = await _finnhub_prices_batch(list(all_tickers)) if all_tickers else {}

    week_start = (today - timedelta(days=today.weekday())).isoformat()

    rows = []
    for uid, positions in portfolio_map.items():
        total = 0.0
        for p in positions:
            ticker = p.get("ticker")
            shares = float(p.get("shares") or 0)
            if not ticker or not shares or ticker not in prices:
                continue
            total += prices[ticker]["curr"] * shares
        if total > 0:
            rows.append({
                "user_id": uid, "week_start": week_start,
                "snapshot_type": snapshot_type, "total_value": round(total, 2),
            })
    # One upsert per user, not a single batched upsert of all rows — a
    # single FK violation (e.g. an orphaned user_portfolio row left over
    # from an account deleted outside the normal delete_user_data path)
    # rejects the entire batched request, silently losing every other
    # user's snapshot for the week. Confirmed live 2026-08-21: exactly one
    # bad row in user_portfolio blocked all 15 users' writes.
    written = 0
    for row in rows:
        try:
            await run_query(
                db.table("weekly_range_snapshots")
                .upsert(row, on_conflict="user_id,week_start,snapshot_type")
            )
            written += 1
        except Exception as e:
            logger.error("_snapshot_weekly_range: failed for user %s (%s): %s", row["user_id"], snapshot_type, e)
    logger.info("Weekly range snapshot (%s, week_start=%s): %d/%d users", snapshot_type, week_start, written, len(rows))


async def job_weekly_open_snapshot():
    """9:35 AM ET weekdays — on the first trading day of the ISO week
    (normally Monday, later if Monday is a holiday), capture each user's
    live portfolio value as the week's starting point."""
    import pytz
    today = datetime.now(pytz.timezone("America/New_York")).date()
    if not _is_first_trading_day_of_week(today):
        return
    try:
        await _snapshot_weekly_range("open", today)
    except Exception as e:
        logger.error("job_weekly_open_snapshot failed: %s", e)


async def job_weekly_close_snapshot():
    """4:07 PM ET weekdays — on the last trading day of the ISO week
    (normally Friday, earlier if Friday is a holiday), capture each user's
    live portfolio value as the week's ending point."""
    import pytz
    today = datetime.now(pytz.timezone("America/New_York")).date()
    if not _is_last_trading_day_of_week(today):
        return
    try:
        await _snapshot_weekly_range("close", today)
    except Exception as e:
        logger.error("job_weekly_close_snapshot failed: %s", e)


async def job_belvo_resync_all():
    """Every 6h — safety-net re-sync for all valid Belvo links, in case a
    webhook was missed (delivery failure, Belvo-side issue). The primary
    sync trigger is belvo.py's webhook handler (historical_update); this
    is the backstop, not the main path. One try/except per connection —
    a single broken link must never abort the whole batch (same
    convention as job_prewarm_quick_analysis_default). See
    /Users/diegoarria/.claude/plans/cosmic-munching-crown.md."""
    import random
    from app.core.database import get_supabase, run_query
    from app.api.routes.belvo import _sync_belvo_banking

    db = get_supabase()
    try:
        result = await run_query(
            db.table("brokerage_connections")
            .select("*")
            .eq("provider", "belvo").eq("status", "valid").eq("belvo_category", "banking")
        )
        connections = result.data or []
    except Exception as e:
        logger.warning("job_belvo_resync_all: could not list connections: %s", e)
        return

    for conn in connections:
        try:
            await _sync_belvo_banking(conn)
        except Exception as e:
            logger.warning("job_belvo_resync_all: sync failed for connection %s: %s", conn.get("id"), e)
        await asyncio.sleep(random.uniform(0.05, 0.2))
    logger.info("job_belvo_resync_all: resynced %d connection(s)", len(connections))


async def job_heartbeat():
    """Every 60s — upsert this worker process's liveness timestamp, polled by
    the standalone Nuvos Sentinel monitor (GET /sentinel/worker-heartbeat,
    migration 086) to detect a stuck/crashed Railway `worker` process,
    distinct from the `web` process (covered by /health)."""
    from app.core.database import get_supabase, run_query
    db = get_supabase()
    try:
        await run_query(
            db.table("worker_heartbeats").upsert({
                "id": "apscheduler",
                "last_beat_at": datetime.now(timezone.utc).isoformat(),
            })
        )
    except Exception as e:
        logger.warning("job_heartbeat failed: %s", e)


async def job_cleanup_analytics():
    """Hourly — delete notification_log entries older than 90 days."""
    from app.core.database import get_supabase, run_query
    from datetime import timedelta
    db = get_supabase()
    try:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=90)).isoformat()
        await run_query(db.table("notification_log").delete().lt("sent_at", cutoff))
        logger.debug("Analytics cleanup done")
    except Exception as e:
        logger.warning("Analytics cleanup failed: %s", e)


async def _backfill_notification_prefs():
    """Insert default prefs for users who don't have a row, and bump the daily
    push cap for existing users who still have the old limit of 5."""
    from app.core.database import get_supabase, run_query
    from app.api.routes.notification_settings import _DEFAULT_PREFS
    try:
        db = get_supabase()
        existing = await run_query(db.table("notification_preferences").select("user_id,max_push_per_day"))
        existing_rows = existing.data or []
        existing_ids  = {r["user_id"] for r in existing_rows}

        all_users = await run_query(db.table("user_profiles").select("user_id"))
        missing = [r["user_id"] for r in (all_users.data or []) if r["user_id"] not in existing_ids]

        if missing:
            rows = [{**_DEFAULT_PREFS, "user_id": uid} for uid in missing]
            for i in range(0, len(rows), 100):
                await run_query(db.table("notification_preferences").insert(rows[i:i+100]))
            logger.info("Notification prefs backfill: inserted %d rows", len(missing))
        else:
            logger.info("Notification prefs backfill: all users already have a row")

        # Bump cap from old default (5) to new default (15) for existing users
        stale = [r["user_id"] for r in existing_rows if (r.get("max_push_per_day") or 0) < 15]
        if stale:
            for uid in stale:
                await run_query(
                    db.table("notification_preferences")
                    .update({"max_push_per_day": 15, "max_push_per_week": 60})
                    .eq("user_id", uid)
                )
            logger.info("Notification prefs backfill: bumped push cap for %d users", len(stale))
    except Exception as e:
        logger.warning("Notification prefs backfill failed: %s", e)


async def _send_mobile_push(uid: str, category: str, title: str, body: str, data: dict, db) -> bool:
    """Send push notification to mobile (Expo) only — skips web push entirely."""
    from app.core.database import run_query
    from app.services.notification_engine import can_send_push, _log_notification, _today_et
    from app.services.push_service import send_push as _expo_push
    if not await can_send_push(uid, category, db):
        return False
    tok_res = await run_query(db.table("user_profiles").select("push_token").eq("user_id", uid))
    token = (tok_res.data[0].get("push_token") or "") if tok_res.data else ""
    if not token or not token.startswith("ExponentPushToken"):
        return False
    try:
        await _expo_push(token, title=title, body=body, data={**data, "category": category})
        dedup_key = f"{uid}:{category}:{_today_et()}"
        await _log_notification(db, uid, "push", category, title, body, data, "sent", dedup_key=dedup_key)
        return True
    except Exception as e:
        logger.warning("_send_mobile_push failed for %s: %s", uid, e)
        return False


async def job_proactive_vs_market():
    """4:45 PM ET Mon-Fri — alert users whose portfolio moved significantly vs S&P today."""
    from app.core.database import get_supabase, run_query
    import httpx

    if _is_market_holiday_today():
        logger.info("job_proactive_vs_market skipped: market holiday")
        return

    db = get_supabase()
    try:
        # Fetch S&P 500 daily change
        sp_pct: float | None = None
        try:
            r = httpx.get(
                "https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC",
                params={"interval": "1d", "range": "2d"},
                headers={"User-Agent": "Mozilla/5.0"},
                timeout=10,
            )
            data = r.json()
            closes = data["chart"]["result"][0]["indicators"]["quote"][0]["close"]
            closes = [c for c in closes if c is not None]
            if len(closes) >= 2:
                sp_pct = (closes[-1] - closes[-2]) / closes[-2] * 100
        except Exception:
            pass

        if sp_pct is None:
            return

        users_res = await run_query(
            db.table("notification_preferences")
            .select("user_id")
            .eq("push_ai_recommendations", True)
        )
        user_ids = [r["user_id"] for r in (users_res.data or [])]
        if not user_ids:
            return

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,name,subscription_tier,mentor,preferred_language,trial_started_at,streak_bonus_premium_until")
            .in_("user_id", user_ids)
        )
        premium_ids = {
            p["user_id"] for p in (prof_res.data or [])
            if _is_premium_user(p.get("subscription_tier"), p.get("trial_started_at"), p.get("streak_bonus_premium_until"))
        }
        lang_map = {p["user_id"]: (p.get("preferred_language") or "es") for p in (prof_res.data or [])}

        sent = 0
        for uid in premium_ids:
            port_res = await run_query(db.table("user_portfolio").select("positions").eq("user_id", uid))
            if not port_res.data:
                continue
            positions = _agg_positions(port_res.data)
            if not positions:
                continue

            # Compute portfolio daily change
            tickers = [p["ticker"] for p in positions if p.get("ticker")]
            if not tickers:
                continue
            try:
                prices = await asyncio.to_thread(_batch_prices, tickers[:20])
            except Exception as e:
                # Silently drops this user from today's proactive-vs-market
                # comparison, indistinguishable from "no positions" — a
                # real price-fetch failure vs. a legitimate no-op were
                # unrecoverably conflated with zero trace (2026-08-26
                # full-sweep audit).
                logger.warning("job_proactive_vs_market: price fetch failed for user %s: %s", uid, e)
                continue

            total_val = day_gain_val = 0.0
            for p in positions:
                t = p.get("ticker", "")
                q = prices.get(t) or {}
                price = q.get("price") or 0
                prev  = q.get("prev_close") or price
                shares = p.get("shares") or 0
                val   = price * shares
                total_val   += val
                day_gain_val += (price - prev) * shares

            if total_val == 0:
                continue
            port_pct = (day_gain_val / total_val) * 100
            diff = port_pct - sp_pct

            # Only notify if divergence > 1.5%
            if abs(diff) < 1.5:
                continue

            sign = "+" if day_gain_val >= 0 else ""
            sp_sign = "+" if sp_pct >= 0 else ""
            is_en = lang_map.get(uid, "es") == "en"
            if is_en:
                if diff > 0:
                    msg = f"Your portfolio rose {sign}{port_pct:.1f}% today vs S&P {sp_sign}{sp_pct:.1f}%. Want me to analyze what drove it?"
                else:
                    msg = f"Your portfolio fell {port_pct:.1f}% vs S&P {sp_sign}{sp_pct:.1f}%. Want me to explain the difference?"
                push_title = "📊 Your portfolio vs the market today"
            else:
                if diff > 0:
                    msg = f"Tu portafolio subió {sign}{port_pct:.1f}% hoy vs S&P {sp_sign}{sp_pct:.1f}%. ¿Quieres que analice qué lo impulsó?"
                else:
                    msg = f"Tu portafolio bajó {port_pct:.1f}% vs S&P {sp_sign}{sp_pct:.1f}%. ¿Quieres que te explique la diferencia?"
                push_title = "📊 Tu portafolio vs el mercado hoy"

            encoded_msg = msg.replace("&", "%26").replace("?", "%3F")
            ok = await _send_mobile_push(
                uid, "proactive_vs_market",
                push_title,
                msg,
                {"screen": "chat", "msg": encoded_msg},
                db,
            )
            if ok:
                sent += 1
            await asyncio.sleep(0.05)

        logger.info("job_proactive_vs_market: %d notifications sent (S&P %.2f%%)", sent, sp_pct)
    except Exception as e:
        logger.error("job_proactive_vs_market failed: %s", e)




async def job_dispatch_notification_queue():
    """Ticked every 60s — delivers any notification_queue row whose
    scheduled_for has arrived. This is what actually makes
    notification_engine.enqueue_push's delay real: enqueuing only writes a
    row, this job is what calls send_push at the right time. Kept simple
    (small batch, best-effort) since a delayed send arriving a minute late
    is harmless — this is spacing/pacing, not a precision scheduler."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        now = datetime.now(timezone.utc).isoformat()
        due_res = await run_query(
            db.table("notification_queue").select("*")
            .is_("sent_at", "null").lte("scheduled_for", now).limit(50)
        )
        due = due_res.data or []
        for row in due:
            try:
                await send_push(row["user_id"], row["category"], row["title"], row["body"], row.get("data") or {}, db)
            except Exception as e:
                logger.warning("job_dispatch_notification_queue: send_push failed for row %s: %s", row["id"], e)
            finally:
                # Stamp sent_at regardless of send outcome — send_push already
                # has its own retry-free best-effort semantics everywhere else
                # in this codebase; re-attempting a failed send on the next
                # tick would just repeat the same failure every 60s forever.
                await run_query(
                    db.table("notification_queue").update({"sent_at": datetime.now(timezone.utc).isoformat()}).eq("id", row["id"])
                )
        if due:
            logger.info("job_dispatch_notification_queue: dispatched %d queued notifications", len(due))
    except Exception as e:
        logger.error("job_dispatch_notification_queue failed: %s", e)


async def job_action_followup_reminders():
    """Every 30 min — Diego, 2026-08-30: /actions/commit (actions.py) has
    always written a real due_at to pending_actions when a user commits to
    a mentor-suggested action, but until now nothing ever read it — the
    only place that sent the "action_followup" category was the QA-only
    POST /actions/test-reminder endpoint, which ignores due_at entirely.
    Real users who committed to an action never got the reminder they were
    promised. This is the real job: any still-committed action whose
    due_at has passed and hasn't been notified yet gets a real push, then
    notified_at is stamped so it never fires twice for the same commitment
    (the /actions/{id} PATCH "snoozed" path already resets notified_at to
    NULL, which correctly re-arms it for a later due_at)."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        now_iso = datetime.now(timezone.utc).isoformat()
        due_res = await run_query(
            db.table("pending_actions").select("id,user_id,action_label,action_type")
            .eq("status", "committed")
            .is_("notified_at", "null")
            .lte("due_at", now_iso)
            .limit(200)
        )
        rows = due_res.data or []
        if not rows:
            return

        uids = sorted({r["user_id"] for r in rows})
        lang_res = await run_query(db.table("user_profiles").select("user_id,preferred_language").in_("user_id", uids))
        lang_map = {r["user_id"]: (r.get("preferred_language") or "es") for r in (lang_res.data or [])}

        sent = 0
        for row in rows:
            uid = row["user_id"]
            is_en = lang_map.get(uid, "es") == "en"
            label = row.get("action_label") or ""
            is_deferral = row.get("action_type") == "decision_deferral"
            if is_en:
                title = "🔔 You asked to revisit this" if is_deferral else "🔔 Follow-up reminder"
                if is_deferral:
                    body = f"You said you'd come back to this: {label}." if label else "You said you'd come back to something — want to pick it up?"
                else:
                    body = f"A while ago you committed to: {label}. Did you follow through?" if label else "Did you follow through on the action you committed to?"
            else:
                title = "🔔 Pediste que retomáramos esto" if is_deferral else "🔔 Recordatorio de seguimiento"
                if is_deferral:
                    body = f"Dijiste que querías retomar esto: {label}." if label else "Dijiste que querías retomar algo — ¿lo vemos?"
                else:
                    body = f"Hace un tiempo te comprometiste a: {label}. ¿Ya lo hiciste?" if label else "¿Ya hiciste la acción a la que te comprometiste?"
            try:
                await send_push(uid, "action_followup", title, body, {"screen": "chat"}, db)
                sent += 1
            except Exception as exc:
                logger.warning("job_action_followup_reminders: push failed for %s/%s: %s", uid, row["id"], exc)
            try:
                await run_query(
                    db.table("pending_actions").update({"notified_at": datetime.now(timezone.utc).isoformat()}).eq("id", row["id"])
                )
            except Exception as exc:
                logger.warning("job_action_followup_reminders: notified_at update failed for %s: %s", row["id"], exc)
            await asyncio.sleep(random.uniform(0, 0.1))

        logger.info("job_action_followup_reminders: %d reminders sent", sent)
    except Exception as e:
        logger.error("job_action_followup_reminders failed: %s", e)


async def job_family_plan_upsell_nudge():
    """Once daily — Diego, 2026-08-30: upsells.py's Family Plan offer (see
    _is_eligible: tier == premium AND 30+ days of active paid subscription)
    only ever surfaces through GET /upsells/check, called by the frontend
    during an active session — a real Premium subscriber who crosses the
    30-day mark without happening to open the app that exact day never
    sees it, and neither upsells.py nor referral.py ever sent any push at
    all. Subscription age passing 30 days is the one real, server-
    observable "natural moment" in the upsell system that doesn't need
    the user to be in-app to be true. Sent at most once ever per user
    (checked against real "sent" notification_log rows, not just today's
    dedup can_send_push already does) — a "skipped" row (quiet hours,
    fatigue cap) must NOT count as already-notified, or the nudge would
    be silently lost forever instead of retried the next day."""
    from app.core.database import get_supabase, run_query
    from app.services.notification_engine import send_push
    db = get_supabase()
    try:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,preferred_language,subscription_started_at")
            .eq("subscription_tier", "premium")
            .not_.is_("subscription_started_at", "null")
            .lte("subscription_started_at", cutoff)
        )
        rows = prof_res.data or []
        if not rows:
            return
        uids = [r["user_id"] for r in rows]

        dismiss_res = await run_query(
            db.table("upsell_dismissals").select("user_id").eq("offer_type", "family_plan").in_("user_id", uids)
        )
        dismissed = {r["user_id"] for r in (dismiss_res.data or [])}

        already_res = await run_query(
            db.table("notification_log").select("user_id")
            .eq("category", "family_plan_upsell").eq("status", "sent").in_("user_id", uids)
        )
        already_notified = {r["user_id"] for r in (already_res.data or [])}

        sent = 0
        for row in rows:
            uid = row["user_id"]
            if uid in dismissed or uid in already_notified:
                continue
            is_en = (row.get("preferred_language") or "es") == "en"
            if is_en:
                title = "👨‍👩‍👧 Bring your family into Nuvos"
                body = "You've been Premium for a month — add your family to your plan and everyone gets their own Arthur."
            else:
                title = "👨‍👩‍👧 Trae a tu familia a Nuvos"
                body = "Ya llevas un mes en Premium — agrega a tu familia a tu plan y cada quien tiene su propio Arthur."
            try:
                await send_push(uid, "family_plan_upsell", title, body, {"screen": "profile"}, db)
                sent += 1
            except Exception as exc:
                logger.warning("job_family_plan_upsell_nudge: push failed for %s: %s", uid, exc)
            await asyncio.sleep(random.uniform(0, 0.1))
        if sent:
            logger.info("job_family_plan_upsell_nudge: %d nudges sent", sent)
    except Exception as e:
        logger.error("job_family_plan_upsell_nudge failed: %s", e)


async def job_trial_ending_reminder():
    """Once daily — Diego, 2026-08-30: 3 days before a user's free 30-day
    Premium trial (app.core.subscription.TRIAL_DAYS) expires, remind them
    to subscribe. A user still on trial has subscription_tier="free" with
    trial_started_at set (is_premium_active treats them as premium purely
    from that timestamp, see subscription.py) — so "3 days left" means
    trial_started_at is exactly 27 days in the past. Bucketed to a 24h
    window matching this job's own daily cadence, so it's structurally a
    one-time send per user (trial_started_at never changes) — no separate
    "already notified" table needed, only the usual can_send_push dedup as
    a backstop against a same-day re-run.

    Diego, 2026-09-15: "tanto en notificaciones push como en emails" — now
    also emails everyone in this same window, alongside the push, so
    someone without a push token (or notifications off) still gets warned.
    Same category/day-match already computed above is the only gate; no
    separate email dedup needed since this only ever fires once per user
    (trial_started_at doesn't change)."""
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    from app.services.notification_engine import send_push
    from app.core.subscription import TRIAL_DAYS
    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        days_elapsed_for_3_left = TRIAL_DAYS - 3
        window_start = (now - timedelta(days=days_elapsed_for_3_left + 1)).isoformat()
        window_end   = (now - timedelta(days=days_elapsed_for_3_left)).isoformat()

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,preferred_language,subscription_tier,trial_started_at")
            .not_.in_("subscription_tier", ["premium", "pro"])
            .not_.is_("trial_started_at", "null")
            .gt("trial_started_at", window_start)
            .lte("trial_started_at", window_end)
        )
        rows = prof_res.data or []
        if not rows:
            return

        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}

        sent = 0
        for row in rows:
            uid = row["user_id"]
            lang = row.get("preferred_language") or "es"
            is_en = lang == "en"
            if is_en:
                title = "⏳ Your Premium trial ends in 3 days"
                body = "Your free Premium trial ends in 3 days. Subscribe now to keep your Arthur, your alerts, and everything you've used this month."
            else:
                title = "⏳ Tu prueba Premium termina en 3 días"
                body = "Tu prueba Premium gratis termina en 3 días. Suscríbete para no perder a tu Arthur, tus alertas y todo lo que has usado este mes."
            try:
                await send_push(uid, "trial_ending_soon", title, body, {"screen": "profile"}, db)
                sent += 1
            except Exception as exc:
                logger.warning("job_trial_ending_reminder: push failed for %s: %s", uid, exc)
            email = auth_users.get(uid)
            if email:
                try:
                    await send_email(email, build_trial_lifecycle_email_subject("trial_ending_soon", lang),
                                      build_trial_lifecycle_email_html("trial_ending_soon", lang))
                except Exception as exc:
                    logger.warning("job_trial_ending_reminder: email failed for %s: %s", uid, exc)
            await asyncio.sleep(random.uniform(0, 0.1))
        if sent:
            logger.info("job_trial_ending_reminder: %d reminders sent", sent)
    except Exception as e:
        logger.error("job_trial_ending_reminder failed: %s", e)


async def job_trial_ending_tomorrow_reminder():
    """Once daily — Diego, 2026-08-30: same mechanism as
    job_trial_ending_reminder (3 days out), fired again 1 day before the
    free 30-day trial expires — i.e. trial_started_at exactly 29 days in
    the past. Separate category ("trial_ending_tomorrow" vs
    "trial_ending_soon") so this is a real second, more urgent touch
    instead of being silently deduped as a repeat of the 3-day one.

    Diego, 2026-09-15: also emails this same window (see
    job_trial_ending_reminder's docstring — same reasoning, same
    once-per-user guarantee from trial_started_at never changing)."""
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    from app.services.notification_engine import send_push
    from app.core.subscription import TRIAL_DAYS
    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        days_elapsed_for_1_left = TRIAL_DAYS - 1
        window_start = (now - timedelta(days=days_elapsed_for_1_left + 1)).isoformat()
        window_end   = (now - timedelta(days=days_elapsed_for_1_left)).isoformat()

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,preferred_language,subscription_tier,trial_started_at")
            .not_.in_("subscription_tier", ["premium", "pro"])
            .not_.is_("trial_started_at", "null")
            .gt("trial_started_at", window_start)
            .lte("trial_started_at", window_end)
        )
        rows = prof_res.data or []
        if not rows:
            return

        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}

        sent = 0
        for row in rows:
            uid = row["user_id"]
            lang = row.get("preferred_language") or "es"
            is_en = lang == "en"
            if is_en:
                title = "⏰ Your Premium trial ends tomorrow"
                body = "Last day of your free Premium trial. Subscribe today to keep your Arthur, your alerts, and everything you've used this month."
            else:
                title = "⏰ Tu prueba Premium termina mañana"
                body = "Es el último día de tu prueba Premium gratis. Suscríbete hoy para no perder a tu Arthur, tus alertas y todo lo que has usado este mes."
            try:
                await send_push(uid, "trial_ending_tomorrow", title, body, {"screen": "profile"}, db)
                sent += 1
            except Exception as exc:
                logger.warning("job_trial_ending_tomorrow_reminder: push failed for %s: %s", uid, exc)
            email = auth_users.get(uid)
            if email:
                try:
                    await send_email(email, build_trial_lifecycle_email_subject("trial_ending_tomorrow", lang),
                                      build_trial_lifecycle_email_html("trial_ending_tomorrow", lang))
                except Exception as exc:
                    logger.warning("job_trial_ending_tomorrow_reminder: email failed for %s: %s", uid, exc)
            await asyncio.sleep(random.uniform(0, 0.1))
        if sent:
            logger.info("job_trial_ending_tomorrow_reminder: %d reminders sent", sent)
    except Exception as e:
        logger.error("job_trial_ending_tomorrow_reminder failed: %s", e)


async def job_trial_ended_reminder():
    """Once daily — Diego, 2026-08-30: fires the day the free 30-day
    trial actually ends (trial_started_at exactly TRIAL_DAYS days in the
    past — the same day is_premium_active flips this user to Free), a
    separate, more persuasive send from the 3-day/1-day-out reminders
    above (job_trial_ending_reminder / job_trial_ending_tomorrow_
    reminder) — those warn it's coming, this one tells them it just
    happened and makes the case to convert now.

    Skips anyone still covered by an active streak/referral premium bonus
    (streak_bonus_premium_until in the future) — is_premium_active()
    would still say they're premium via that bonus even though their
    trial specifically ended, so "your trial just ended, subscribe" would
    be factually wrong for them today.

    Diego, 2026-09-15: also emails this same window (see
    job_trial_ending_reminder's docstring)."""
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    from app.services.notification_engine import send_push
    from app.core.subscription import TRIAL_DAYS
    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        window_start = (now - timedelta(days=TRIAL_DAYS + 1)).isoformat()
        window_end   = (now - timedelta(days=TRIAL_DAYS)).isoformat()

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,preferred_language,subscription_tier,trial_started_at,streak_bonus_premium_until")
            .not_.in_("subscription_tier", ["premium", "pro"])
            .not_.is_("trial_started_at", "null")
            .gt("trial_started_at", window_start)
            .lte("trial_started_at", window_end)
        )
        rows = prof_res.data or []
        if not rows:
            return

        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}

        sent = 0
        for row in rows:
            bonus_until = row.get("streak_bonus_premium_until")
            if bonus_until:
                try:
                    if datetime.fromisoformat(bonus_until.replace("Z", "+00:00")) > now:
                        continue  # still premium via bonus — not really "ended" today
                except Exception:
                    pass

            uid = row["user_id"]
            lang = row.get("preferred_language") or "es"
            is_en = lang == "en"
            if is_en:
                title = "😔 Your Premium trial just ended"
                body = "You're back on the free plan, but everything you built with Arthur is still there. Subscribe now and get your personal mentor, smart alerts, and deep analysis back — it takes less than a minute."
            else:
                title = "😔 Tu prueba Premium terminó"
                body = "Volviste al plan gratis, pero todo lo que construiste con Arthur sigue ahí guardado. Suscríbete ahora y recupera tu mentor personal, tus alertas inteligentes y el análisis profundo — te toma menos de un minuto."
            try:
                await send_push(uid, "trial_ended", title, body, {"screen": "profile"}, db)
                sent += 1
            except Exception as exc:
                logger.warning("job_trial_ended_reminder: push failed for %s: %s", uid, exc)
            email = auth_users.get(uid)
            if email:
                try:
                    await send_email(email, build_trial_lifecycle_email_subject("trial_ended", lang),
                                      build_trial_lifecycle_email_html("trial_ended", lang))
                except Exception as exc:
                    logger.warning("job_trial_ended_reminder: email failed for %s: %s", uid, exc)
            await asyncio.sleep(random.uniform(0, 0.1))
        if sent:
            logger.info("job_trial_ended_reminder: %d reminders sent", sent)
    except Exception as e:
        logger.error("job_trial_ended_reminder failed: %s", e)


async def job_premium_winback_reminder():
    """Once daily — Diego, 2026-08-30: for users whose free 30-day trial
    already ended and who never converted, invite them back to Premium
    every 14 days — a recurring nudge, distinct from the one-time 3-day/
    1-day-out warnings and the "your trial just ended" hook (job_trial_
    ending_reminder / job_trial_ending_tomorrow_reminder / job_trial_
    ended_reminder above).

    No separate "last sent" tracking table: the 14-day cadence is derived
    straight from trial_started_at — days_since_trial_ended = (today's
    elapsed days) - TRIAL_DAYS, and a user is due exactly when that value
    is a positive multiple of 14 (44 days elapsed, then 58, 72, ...). That
    also means day 30 itself (days_since_trial_ended == 0) is correctly
    excluded — job_trial_ended_reminder already owns that day. A user
    whose trial ended before this job existed just gets swept in on
    whatever future day naturally lands on a multiple of 14 for them,
    with no backfill needed.

    Skips anyone currently covered by an active streak/referral premium
    bonus — is_premium_active() would still call them premium via that
    bonus even though their original trial ended.

    Diego, 2026-09-15: also emails on the same 14-day cadence (see
    job_trial_ending_reminder's docstring) — stops the moment
    subscription_tier flips to premium/pro, same as the push, since both
    read from the same query above."""
    from app.core.database import get_supabase, run_query, fetch_all_auth_users
    from app.services.notification_engine import send_push
    from app.core.subscription import TRIAL_DAYS
    db = get_supabase()
    try:
        now = datetime.now(timezone.utc)
        trial_ended_cutoff = (now - timedelta(days=TRIAL_DAYS)).isoformat()

        prof_res = await run_query(
            db.table("user_profiles")
            .select("user_id,preferred_language,subscription_tier,trial_started_at,streak_bonus_premium_until")
            .not_.in_("subscription_tier", ["premium", "pro"])
            .not_.is_("trial_started_at", "null")
            .lte("trial_started_at", trial_ended_cutoff)
        )
        rows = prof_res.data or []
        if not rows:
            return

        auth_users = {u.id: u.email for u in await fetch_all_auth_users(db)}

        sent = 0
        for row in rows:
            try:
                started = datetime.fromisoformat(row["trial_started_at"].replace("Z", "+00:00"))
            except Exception:
                continue
            days_since_trial_ended = (now - started).days - TRIAL_DAYS
            if days_since_trial_ended <= 0 or days_since_trial_ended % 14 != 0:
                continue

            bonus_until = row.get("streak_bonus_premium_until")
            if bonus_until:
                try:
                    if datetime.fromisoformat(bonus_until.replace("Z", "+00:00")) > now:
                        continue
                except Exception:
                    pass

            uid = row["user_id"]
            lang = row.get("preferred_language") or "es"
            is_en = lang == "en"
            if is_en:
                title = "💎 Ready to go Premium again?"
                body = "You're still on Nuvos's free plan. Premium gives you Arthur as your personal mentor, smart alerts on your stocks, and deep analysis on every company. Subscribe whenever you're ready — it takes less than a minute."
            else:
                title = "💎 ¿Listo para volver a Premium?"
                body = "Sigues en el plan gratis de Nuvos. Con Premium tienes a Arthur como tu mentor personal, alertas inteligentes de tus acciones y análisis profundo de cada empresa. Suscríbete cuando quieras — activar toma menos de un minuto."
            try:
                await send_push(uid, "premium_winback", title, body, {"screen": "profile"}, db)
                sent += 1
            except Exception as exc:
                logger.warning("job_premium_winback_reminder: push failed for %s: %s", uid, exc)
            email = auth_users.get(uid)
            if email:
                try:
                    await send_email(email, build_trial_lifecycle_email_subject("premium_winback", lang),
                                      build_trial_lifecycle_email_html("premium_winback", lang))
                except Exception as exc:
                    logger.warning("job_premium_winback_reminder: email failed for %s: %s", uid, exc)
            await asyncio.sleep(random.uniform(0, 0.1))
        if sent:
            logger.info("job_premium_winback_reminder: %d reminders sent", sent)
    except Exception as e:
        logger.error("job_premium_winback_reminder failed: %s", e)


async def main():
    # misfire_grace_time: if Railway restarts the worker near a job's fire time,
    # APScheduler will still run the job if it missed by less than this window.
    scheduler = AsyncIOScheduler(job_defaults={"misfire_grace_time": 600})

    # ── 7 days/week: major geopolitical/macro/corporate news alerts ─────────────
    # Mandatory 5/day, one per fixed window (see _MAJOR_NEWS_WINDOWS) — 5
    # separate cron triggers at each window's start (8am/11am/2pm/5pm/8pm ET).
    # Deliberately includes weekends — unlike the market-hours jobs below,
    # geopolitical/macro news doesn't pause when markets are closed.
    for _window_start_hour in (w[0] for w in _MAJOR_NEWS_WINDOWS):
        scheduler.add_job(job_major_news_alert, "cron", hour=_window_start_hour, minute=0, timezone="America/New_York")

    # ── Mon-Fri: core daily jobs ──────────────────────────────────────────────
    scheduler.add_job(job_ipo_alerts,            "cron",                        hour=7,       minute=45,    timezone="America/New_York")
    scheduler.add_job(job_events_alerts,        "cron", day_of_week="mon-fri", hour=8,       minute=0,     timezone="America/New_York")
    scheduler.add_job(job_dividend_income,      "cron", hour=9,       minute=0,     timezone="America/New_York")
    # misfire_grace_time=1 (effectively disables the 600s misfire catch-up; 0 itself is rejected by APScheduler as invalid): confirmed
    # live, 2026-10-21 — a Railway worker restart's misfire catch-up run of
    # this job produced a real DUPLICATE earnings push (same user/ticker/
    # day, ~35min after the first), despite the dedup lock correctly
    # blocking every normal 15-min grid tick before and after it (Diego:
    # "los reportes trimestrales... se están mandando varias veces"). A
    # missed tick here is harmless — the next one 15 minutes later re-polls
    # the exact same "has this ticker reported today" check, so there is no
    # real benefit to catching up a missed run, only the proven risk of a
    # duplicate. Root cause of the lock itself not holding across the
    # catch-up run wasn't nailed down further; removing the catch-up firing
    # closes the actual reported symptom regardless.
    scheduler.add_job(job_earnings_watch,       "cron", day_of_week="mon-fri", hour="7-18",  minute="*/15", timezone="America/New_York", misfire_grace_time=1)
    scheduler.add_job(job_morning_brief,        "cron", day_of_week="mon-fri", hour=9,       minute=15,    timezone="America/New_York")
    scheduler.add_job(job_market_open,          "cron", day_of_week="mon-fri", hour=9,       minute=30,    timezone="America/New_York")
    # Same 9:30 slot as job_market_open — the two are mutually exclusive by
    # construction (one requires the market open, the other requires a
    # holiday), so exactly one of them ever actually sends on a given day.
    scheduler.add_job(job_market_holiday_alert, "cron", day_of_week="mon-fri", hour=9,       minute=30,    timezone="America/New_York")
    scheduler.add_job(job_holiday_midday,       "cron", day_of_week="mon-fri", hour=12,      minute=0,     timezone="America/New_York")
    # Same 9:30 slot — early-close days aren't holidays (market opens
    # normally), so this can coexist with job_market_open firing the same
    # morning; it's purely an extra heads-up about today's 1pm ET close.
    scheduler.add_job(job_early_close_alert,    "cron", day_of_week="mon-fri", hour=9,       minute=30,    timezone="America/New_York")
    # Market opens 9:30 ET — first two runs (9:30, 9:35) get their own cron
    # since a single hour="9-15" field can't start mid-hour; 10-15 continues
    # the normal every-5-min cadence.
    scheduler.add_job(job_portfolio_alerts,     "cron", day_of_week="mon-fri", hour=9,       minute="30,35,40,45,50,55", timezone="America/New_York", misfire_grace_time=1)
    # misfire_grace_time=1: same fix/reasoning as job_earnings_watch above —
    # this job also relies on a daily dedup lock + runs every 5 min anyway,
    # so a restart catch-up run only risks reproducing the same proven
    # duplicate-push bug for no real benefit.
    scheduler.add_job(job_portfolio_alerts,     "cron", day_of_week="mon-fri", hour="10-15", minute="*/5", timezone="America/New_York", misfire_grace_time=1)
    # "Mi Precio Objetivo" (price_alerts) — same cadence as job_portfolio_alerts,
    # same job family ("check live prices during market hours").
    scheduler.add_job(job_target_price_alerts,  "cron", day_of_week="mon-fri", hour=9,       minute="30,35,40,45,50,55", timezone="America/New_York", misfire_grace_time=1)
    scheduler.add_job(job_target_price_alerts,  "cron", day_of_week="mon-fri", hour="10-15", minute="*/5", timezone="America/New_York", misfire_grace_time=1)
    scheduler.add_job(job_market_close,         "cron", day_of_week="mon-fri", hour=16,      minute=5,     timezone="America/New_York")
    # Second fire, only actually acted on when today is a NYSE early-close
    # day (see job_market_close's own early-close guard) — captures the
    # REAL closing price at 1:05pm ET on those dates instead of 3-hours-
    # stale after-hours data at the normal 4:05pm slot.
    scheduler.add_job(job_market_close,         "cron", day_of_week="mon-fri", hour=13,      minute=5,     timezone="America/New_York")
    scheduler.add_job(job_refresh_smart_alerts_sources, "cron", day_of_week="mon-fri", hour=13, minute=0, timezone="America/New_York")
    scheduler.add_job(job_smart_alerts,           "cron", day_of_week="mon-fri", hour=16,    minute=20,    timezone="America/New_York")
    scheduler.add_job(job_daily_email,          "cron", day_of_week="fri",     hour=18,      minute=0,     timezone="America/New_York")
    # 9:00am ET, days 1-3 (the report's access window) — job_monthly_report_email's own
    # _is_first_trading_day_of_month gate makes this fire exactly once per
    # month even when the 1st is a weekend/holiday (same idiom as
    # job_weekly_open_snapshot's day-of-week cron + internal gate).
    scheduler.add_job(job_monthly_report_email, "cron", day="1-3",             hour=9,       minute=0,     timezone="America/New_York")
    # "Avísame cuando abra" opt-ins (push + email) — 10 minutes before the recap email so that job can skip them.
    scheduler.add_job(job_monthly_report_notify_available, "cron", day=1, hour=8, minute=50, timezone="America/New_York")
    scheduler.add_job(job_bill_usage_overage, "cron", day=1, hour=0, minute=30, timezone="UTC")
    scheduler.add_job(job_apply_stock_splits, "cron", hour=7, minute=5, timezone="America/New_York")
    scheduler.add_job(job_expire_stale_premium, "cron", hour=6, minute=45, timezone="America/New_York")
    scheduler.add_job(job_sync_connected_brokers, "cron", hour=8, minute=10, timezone="America/New_York")
    # Dec 15, 9:00am ET — same moment job_wrapped_notify_available pushes its
    # opt-in users, but this email reaches every user (see docstring).
    # ── 13:00 ET weekdays: rotating nudge for users WITHOUT a portfolio
    # (app/services/nudge_pushes.py — skips holidays / early-close days itself).
    from app.services.nudge_pushes import job_midday_nudge
    scheduler.add_job(job_midday_nudge, "cron", day_of_week="mon-fri", hour=13, minute=0, timezone="America/New_York")
    # Fridays 10:00 ET: email side of the 1:1-call upsell (same audience rules as
    # the 13:00 push; app/services/session_upsell.py).
    from app.services.session_upsell import job_session_upsell_email
    scheduler.add_job(job_session_upsell_email, "cron", day_of_week="fri", hour=10, minute=0, timezone="America/New_York", misfire_grace_time=3600)
    # ── Official launch: fresh 30-day trial for every non-paying user, once,
    # 2026-09-24 00:05 ET (app/services/trial_reset.py, idempotent per user).
    from app.services.trial_reset import reset_trials_for_launch, send_trial_reset_emails
    scheduler.add_job(
        send_trial_reset_emails, "cron", year=2026, month=9, day=24, hour=10, minute=0,
        timezone="America/New_York", id="launch_trial_reset_email", misfire_grace_time=3600,
    )
    scheduler.add_job(
        reset_trials_for_launch, "cron", year=2026, month=9, day=24, hour=0, minute=5,
        timezone="America/New_York", id="launch_trial_reset", misfire_grace_time=6 * 3600,
    )
    # ── Official launch emails — 2026-09-24 only, 11:00 / 15:00 / 20:00 ET ──
    # Idempotent per user via notification_log (app/services/launch_emails.py),
    # so a restart/misfire re-run never double-sends. 1h misfire grace.
    from app.services.launch_emails import send_launch_email_job
    for _n, _h in ((1, 11), (2, 15), (3, 20)):
        scheduler.add_job(
            send_launch_email_job, "cron", args=[_n], year=2026, month=9, day=24,
            hour=_h, minute=0, timezone="America/New_York",
            id=f"launch_email_{_n}", misfire_grace_time=3600,
        )
    # ── Offers + "share on WhatsApp" email — one-time, 2026-09-24 12:00 ET (10:00 AM
    # Monterrey). Idempotent per user (app/services/offers_share_email.py). The
    # scheduler uses an in-memory job store, so a worker that (re)starts AFTER
    # 12:00 would silently drop a cron job whose time already passed — hence the
    # catch-up: if we boot between 12:00 and 20:00 ET that day, run it right away.
    from app.services.offers_share_email import send_offers_share_email_job
    scheduler.add_job(
        send_offers_share_email_job, "cron", year=2026, month=9, day=24, hour=12, minute=0,
        timezone="America/New_York", id="offers_share_email", misfire_grace_time=3600,
    )
    import pytz as _pytz
    _now_et = datetime.now(_pytz.timezone("America/New_York"))
    if (_now_et.year, _now_et.month, _now_et.day) == (2026, 9, 24) and 12 <= _now_et.hour < 20:
        scheduler.add_job(send_offers_share_email_job, id="offers_share_email_catchup", next_run_time=datetime.now())
    # ── Post-launch: 7 daily recap emails (12:00 ET, 2026-09-25..10-01) plus the
    # two automatic launch promos (+7 Premium days, checked every 30 min from
    # 2026-09-25 to 2026-10-03). Idempotent per user (app/services/recap_emails.py).
    from app.services.recap_emails import send_recap_email_job, run_promo_grants, RECAP_DAYS
    for _day, (_mo, _dd) in RECAP_DAYS.items():
        scheduler.add_job(
            send_recap_email_job, "cron", args=[_day], year=2026, month=_mo, day=_dd,
            hour=12, minute=0, timezone="America/New_York",
            id=f"recap_email_{_day}", misfire_grace_time=3600,
        )
    scheduler.add_job(
        run_promo_grants, "interval", minutes=30,
        start_date="2026-09-25 00:00:00", end_date="2026-10-03 23:59:59",
        timezone="America/New_York", id="launch_promo_grants", misfire_grace_time=600,
    )
    scheduler.add_job(job_wrapped_email,        "cron", month=12, day=15,      hour=9,       minute=0,     timezone="America/New_York")

    # ── DISABLED, Diego 2026-09-24: "el único" Screener Semanal is now the
    # real DCF engine (GET /screener/weekly-opportunities, fed by
    # job_weekly_opportunities_push below) — both web and mobile were
    # switched over, so this AI-narrative pipeline has zero remaining
    # consumers. Left unregistered rather than deleted, matching job_
    # prewarm_nif_dashboard_default's own precedent, in case a stale
    # not-yet-updated mobile install still calls GET /screener/weekly
    # directly — that on-demand fallback path still works even with the
    # scheduled bulk generation off, just uncached (rare, self-resolving
    # as those installs update).
    # scheduler.add_job(job_weekly_screener_generate, "cron", day_of_week="sun", hour=8,  minute=0, timezone="America/New_York")
    # scheduler.add_job(job_poll_weekly_screener_batch, "interval", minutes=10)

    # ── Sunday 12:05pm ET: undervalued-stocks screener cache refresh (real
    # DCF engine) — no notification, just keeps the in-app Oportunidades
    # screen's data current. Separate pipeline from Screener Semanal above.
    scheduler.add_job(job_refresh_undervalued_screener, "cron", day_of_week="sun", hour=12,  minute=5,     timezone="America/New_York")

    # ── Every 10 min: finalize the Oportunidades blurb Batch once Anthropic
    # reports it done (cost optimization — see /Users/diegoarria/.claude/
    # plans/cosmic-munching-crown.md). Near-instant no-op when nothing is
    # pending, which is almost always.
    scheduler.add_job(job_poll_undervalued_screener_batch, "interval", minutes=10)

    # ── Every 15 min: finish any account deletion stuck between its data
    # wipe and the final Auth delete — App Review audit 2026-11-14 point 6,
    # see migration 126. Near-instant no-op when nothing is stuck. ─────────
    scheduler.add_job(job_reconcile_pending_account_deletions, "interval", minutes=15)

    # ── Every 15 min: Nuvos Vault reconciliation (D.7.2-III) — indexes
    # investment_decisions/investment_graph_events/library_items/
    # user_investment_theses/user_financial_goals into the Vault Timeline
    # and prunes deleted source rows. Near-instant no-op when nothing
    # changed, which is almost always. ───────────────────────────────────
    scheduler.add_job(job_vault_reconcile, "interval", minutes=15)

    # ── Daily 6:00am ET: macro-economic events calendar refresh (Watchlist
    # calendar's macro layer) — before market open, no notification. ─────────
    scheduler.add_job(job_refresh_macro_calendar, "cron", hour=6, minute=0, timezone="America/New_York")

    # ── Every 15 min, 8am-3pm ET Mon-Fri: CPI/Core CPI/PCE/Core PCE/NFP/
    # Unemployment/FOMC/GDP push — covers every tracked release's window
    # (8:30am for most, 2pm ET for FOMC). See job_macro_event_watch's docstring.
    # misfire_grace_time=1 — same reasoning as job_earnings_watch above.
    scheduler.add_job(job_macro_event_watch, "cron", day_of_week="mon-fri", hour="8-15", minute="*/15", timezone="America/New_York", misfire_grace_time=1)

    # ── Sunday 7:05pm ET: index futures just came online for the week (5 min
    # after market.py's futures window opens at 7pm ET) ──────────────────────
    scheduler.add_job(job_futures_weekly_push,           "cron", day_of_week="sun", hour=19, minute=5,  timezone="America/New_York")

    # ── Nuvos Weekly Rituals ────────────────────────────────────────────────────
    scheduler.add_job(job_daily_question,               "cron", day_of_week="sun", hour=14, minute=0,  timezone="America/New_York")
    scheduler.add_job(job_weekly_opportunities_push,     "cron", day_of_week="sun", hour=12, minute=10, timezone="America/New_York")
    scheduler.add_job(job_weekly_prep_sunday,            "cron", day_of_week="sun", hour=21, minute=0,  timezone="America/New_York")
    scheduler.add_job(job_saturday_engagement_push,      "cron", day_of_week="sat", hour=15, minute=30, timezone="America/New_York")
    scheduler.add_job(job_saturday_reflection,           "cron", day_of_week="sat", hour=18, minute=0,  timezone="America/New_York")

    # ── AI Portfolio Manager — proactive alerts (written earlier, now scheduled) ──
    scheduler.add_job(job_risk_mgmt_push,        "cron", day_of_week="fri",     hour=15, minute=0, timezone="America/New_York")
    # misfire_grace_time=1 — same reasoning as job_earnings_watch above.
    scheduler.add_job(job_market_crash_alert,    "cron", day_of_week="mon-fri", hour="9-15", minute="*/5", timezone="America/New_York", misfire_grace_time=1)
    # "La IA encontró algo" — roughly every 2h during market hours, never more
    scheduler.add_job(job_ai_insight_scan,       "cron", day_of_week="mon-fri", hour="9,11,13,15", minute=30, timezone="America/New_York")
    scheduler.add_job(job_reengagement_push,     "cron",                        hour=11, minute=0, timezone="America/New_York")
    # 1st and 15th of each month — investment-discipline nudge, see the job's own docstring
    scheduler.add_job(job_investment_discipline_reminder, "cron", day=1,  hour=10, minute=0, timezone="America/New_York")
    scheduler.add_job(job_investment_discipline_reminder, "cron", day=15, hour=10, minute=0, timezone="America/New_York")
    scheduler.add_job(job_wrapped_notify_available, "cron", month=12, day=15, hour=9, minute=0, timezone="America/New_York")

    # ── Daily habit system ──────────────────────────────────────────────────────
    scheduler.add_job(job_sunday_portfolio_review,   "cron", day_of_week="sun", hour=17, minute=0,  timezone="America/New_York")
    scheduler.add_job(job_compute_benchmarks,        "cron", day_of_week="sun", hour=6,  minute=0,  timezone="America/New_York")
    scheduler.add_job(job_snapshot_business_overview, "cron", hour=7, minute=0, timezone="America/New_York")
    scheduler.add_job(job_quarterly_earnings_digest, "cron", month="1,4,7,10", day=5, hour=9, minute=0, timezone="America/New_York")

    # ── Specials ──────────────────────────────────────────────────────────────
    scheduler.add_job(send_birthday_emails,     "cron",                     hour=8,       minute=0,     timezone="America/New_York")
    # Saturday 10am ET — win-back email for users inactive 7+ days (see
    # send_reengagement_emails' docstring). Built earlier but never
    # scheduled until Diego asked to turn this one on specifically
    # (2026-08-21) — the other two dormant email jobs from that same audit
    # (send_weekly_emails, send_educational_emails) stay off.
    scheduler.add_job(send_reengagement_emails, "cron", day_of_week="sat", hour=10,      minute=0,     timezone="America/New_York")

    # ── Proactive Arthur ───────────────────────────────────────────────────
    scheduler.add_job(job_proactive_vs_market,        "cron", day_of_week="mon-fri", hour=16, minute=45, timezone="America/New_York")

    # ── Financial Memory Graph — daily portfolio snapshot ─────────────────────
    scheduler.add_job(job_fmg_snapshot,         "cron", day_of_week="mon-fri", hour=16, minute=5, timezone="America/New_York")
    scheduler.add_job(job_weekly_open_snapshot, "cron", day_of_week="mon-fri", hour=9,  minute=35, timezone="America/New_York")
    scheduler.add_job(job_weekly_close_snapshot, "cron", day_of_week="mon-fri", hour=16, minute=7, timezone="America/New_York")

    # ── Oportunidades default-ticker cache warmer ─────────────────────────────
    # Diego, 2026-09-11: both jobs below now prewarm the FREE/deterministic
    # tier ONLY — zero Claude spend either way, so the market-hours cron
    # window (9:35am/3:35pm ET, weekdays) is kept just because that's when
    # real search traffic actually happens, not because it's cost-gating
    # anything anymore. Premium's AI narrative is no longer prewarmed on a
    # schedule at all (was a real, unavoidable ~$1.30 the moment a cold
    # cache run fired, confirmed live) — it's generated on a real Premium
    # user's own live search and cached 90 days from there, so cost tracks
    # actual demand instead of a blanket refresh. job_prewarm_nif_dashboard_
    # default (100% AI, no free tier at all) is disabled entirely — see its
    # own docstring.
    scheduler.add_job(job_prewarm_quick_analysis_default, "cron", day_of_week="mon-fri", hour="9,15", minute=35, timezone="America/New_York", next_run_time=datetime.now())
    # Staggered 5 min after the quick-analysis prewarm above — both iterate
    # the same 20-ticker popular list; running them at the exact same
    # instant would double up the FMP/Finnhub request burst for no reason
    # since they're independent caches.
    scheduler.add_job(job_prewarm_company_diagnostic_popular, "cron", day_of_week="mon-fri", hour="9,15", minute=40, timezone="America/New_York", next_run_time=datetime.now() + timedelta(minutes=5))
    scheduler.add_job(job_belvo_resync_all,               "interval", hours=6)

    # 2026-10-27 Radar backfill — see job_backfill_company_valuations_batch's
    # own docstring. No-ops unless BACKFILL_ENABLED/BACKFILL_DRY_RUN is set,
    # so registering the tick itself is safe before Diego opts in. Scheduled
    # ONLY outside NYSE hours (evenings/early morning ET + all day weekends)
    # so a real run, once enabled, never competes with interactive Radar
    # traffic for the same FMP/Finnhub/Yahoo quota.
    scheduler.add_job(job_backfill_company_valuations_batch, "cron", day_of_week="mon-fri", hour="0-7,20-23", minute="*/10", timezone="America/New_York")
    scheduler.add_job(job_backfill_company_valuations_batch, "cron", day_of_week="sat,sun", minute="*/10", timezone="America/New_York")
    # 2026-11-10 P0 latency fix — see job_refresh_company_diagnostic_earnings_freshness's
    # own docstring. Gated off by EARNINGS_FRESHNESS_SWEEP_ENABLED (default
    # false); registering the tick here is harmless until Diego opts in.
    scheduler.add_job(job_refresh_company_diagnostic_earnings_freshness, "cron", minute="*/30")

    # ── Cleanup ───────────────────────────────────────────────────────────────
    scheduler.add_job(job_cleanup_analytics,    "interval", hours=1)

    # ── Liveness heartbeat for the standalone Nuvos Sentinel monitor ─────────
    scheduler.add_job(job_heartbeat, "interval", seconds=60, next_run_time=datetime.now())


    # ── Notification delivery queue (spaces out multiple pushes per user) ────
    scheduler.add_job(job_dispatch_notification_queue,   "interval", seconds=60)

    # ── Committed-action follow-up reminders (pending_actions.due_at) ────────
    scheduler.add_job(job_action_followup_reminders,     "interval", minutes=30)

    # ── Family Plan upsell nudge (30-day Premium subscription anniversary) ──
    scheduler.add_job(job_family_plan_upsell_nudge,      "cron", hour=11, minute=0, timezone="America/New_York")

    # ── Trial-ending reminders (30-day free trial) ───────────────────────────
    scheduler.add_job(job_trial_ending_reminder,           "cron", hour=10, minute=0, timezone="America/New_York")
    scheduler.add_job(job_trial_ending_tomorrow_reminder,  "cron", hour=10, minute=0, timezone="America/New_York")
    scheduler.add_job(job_trial_ended_reminder,            "cron", hour=10, minute=0, timezone="America/New_York")
    scheduler.add_job(job_premium_winback_reminder,        "cron", hour=10, minute=0, timezone="America/New_York")

    # Backfill notification_preferences for existing users who never opened settings.
    # Without this row the worker can't find them and push never fires.
    asyncio.create_task(_backfill_notification_prefs())

    # Populate the undervalued-stocks screener immediately if the cache is
    # empty (fresh deploy, flushed Redis) — never wait until the next
    # scheduled Sunday run to have real data for users to see.
    from app.services.undervalued_screener_service import refresh_if_empty_on_startup
    asyncio.create_task(refresh_if_empty_on_startup())

    # Populate the macro-economic events calendar immediately if empty
    # (fresh deploy, first-ever run) — same self-heal shape as above.
    from app.services.macro_calendar_service import refresh_if_empty_on_startup as refresh_macro_if_empty
    asyncio.create_task(refresh_macro_if_empty())

    scheduler.start()
    logger.info("Worker started — %d jobs scheduled", len(scheduler.get_jobs()))
    try:
        while True:
            await asyncio.sleep(60)
    except (KeyboardInterrupt, SystemExit):
        scheduler.shutdown()
        logger.info("Worker stopped")


if __name__ == "__main__":
    asyncio.run(main())
