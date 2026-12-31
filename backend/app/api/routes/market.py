import asyncio
import logging
import os
import threading
from fastapi import APIRouter, Depends, Form, HTTPException, Query, Request, UploadFile, File
from concurrent.futures import ThreadPoolExecutor

logger = logging.getLogger("uvicorn.error")

_INDICES_POOL = ThreadPoolExecutor(max_workers=5, thread_name_prefix="indices")
_MARKET_POOL = ThreadPoolExecutor(max_workers=20, thread_name_prefix="market")
_NEWS_POOL = ThreadPoolExecutor(max_workers=10, thread_name_prefix="news")
import yfinance as yf
import anthropic
import json
import requests as _requests
import time as time
from app.api.deps import get_current_user_id
from app.core.config import settings
from app.core.database import get_supabase, run_query
from app.models.user import UserProfile, coerce_profile_row
from app.services import market_service, ai_service
from app.core.cache import cache_get, cache_set, cache_incr, cache_delete, acquire_lock, release_lock
from app.core.after_hours_cache import backfill_after_hours
from app.core.limiter import limiter

# Semaphore for the sync Anthropic call in the screenshot/pdf endpoints
_screenshot_sem = threading.Semaphore(10)


def _extract_json(text: str) -> list:
    """Robustly extract a JSON array from a model response."""
    import re
    text = text.strip()
    if "```" in text:
        match = re.search(r"```(?:json)?\s*(\[[\s\S]*?\])\s*```", text)
        if match:
            text = match.group(1)
    start = text.find("[")
    end = text.rfind("]")
    if start != -1 and end > start:
        text = text[start:end + 1]
    return json.loads(text)

router = APIRouter(prefix="/market", tags=["market"])

_NEWS_CACHE_TTL      = 900   # 15 minutes
_INDEX_CACHE_TTL     = 60    # seconds (market closed)
_INDEX_CACHE_TTL_RT  = 10    # seconds (market open — real-time)
_SEARCH_CACHE_TTL    = 300   # 5 minutes

# ── Optional enrichment API keys ─────────────────────────────────────────────
_FINNHUB_KEY  = os.getenv("FINNHUB_API_KEY", "")
_FMP_KEY      = os.getenv("FMP_API_KEY", "")
_FINNHUB_BASE = "https://finnhub.io/api/v1"
_FMP_BASE     = "https://financialmodelingprep.com/api"
_DETAIL_TTL   = 1800   # 30 min detail cache

INDICES = {
    "S&P 500":   "^GSPC",
    "Nasdaq":    "^IXIC",
    "Dow Jones": "^DJI",
    "Russell":   "^RUT",
    "VIX":       "^VIX",
}

# CME index futures — real, continuous-front-month Yahoo symbols, same
# v8/finance/chart endpoint _fetch_one_index already calls (verified live:
# Yahoo returns real regularMarketPrice/previousClose for all 4). An index
# itself has no "pre-market"/"after-hours" price of its own (only its
# component stocks do) — the futures contract is what actually trades
# nearly 24/5, so it's the real data source for all 3 non-regular session
# windows (pre-market, after-hours, and overnight/weekend), not just a
# "futures-only" state. VIX has no futures entry here (VX=F exists on CME
# but isn't the retail-familiar "market futures" this feature is about).
FUTURES = {
    "^GSPC": "ES=F",
    "^IXIC": "NQ=F",
    "^DJI":  "YM=F",
    "^RUT":  "RTY=F",
}


def _get_user_profile(user_id: str) -> UserProfile | None:
    """Sync helper — safe to call from sync contexts (e.g. _compute_performance callers).
    For async route usage, prefer calling run_query directly."""
    db = get_supabase()
    result = db.table("user_profiles").select("*").eq("user_id", user_id).execute()
    if result.data:
        try:
            return UserProfile(**coerce_profile_row(result.data[0]))
        except Exception as exc:
            # This used to swallow ANY validation error silently — a row
            # existing but failing to parse (the exact Aug 16 incident,
            # coerce_profile_row's own docstring: risk_tolerance=None
            # raising ValidationError) surfaced to the user as "Profile
            # not found. Complete onboarding first." with zero trace
            # anywhere, indistinguishable from a genuinely missing
            # profile. Logging here is what would have let that
            # incident (or the next field-shape mismatch like it) be
            # diagnosed in minutes instead of by manually reading the
            # DB row (2026-08-26, Diego: "por qué no salen los valores
            # intrínsecos... si antes sí salían").
            logger.error("_get_user_profile(%s): row exists but failed to parse: %s", user_id, exc)
            return None
    return None


_YF_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "application/json,text/plain,*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://finance.yahoo.com/",
    "Origin": "https://finance.yahoo.com",
}


def _us_market_holidays(year: int) -> set:
    """NYSE holidays for the given year (date objects)."""
    from datetime import date, timedelta
    import calendar

    def nth_weekday(y: int, month: int, n: int, weekday: int):
        first = date(y, month, 1)
        offset = (weekday - first.weekday()) % 7
        return first + timedelta(days=offset + (n - 1) * 7)

    def last_weekday(y: int, month: int, weekday: int):
        last_day = calendar.monthrange(y, month)[1]
        last = date(y, month, last_day)
        return last - timedelta(days=(last.weekday() - weekday) % 7)

    def observed(d):
        if d.weekday() == 5: return d - timedelta(days=1)   # Sat → Fri
        if d.weekday() == 6: return d + timedelta(days=1)   # Sun → Mon
        return d

    def easter_sunday(y: int):
        a = y % 19; b = y // 100; c = y % 100
        d = b // 4; e = b % 4; f = (b + 8) // 25
        g = (b - f + 1) // 3
        h = (19 * a + b - d - g + 15) % 30
        i = c // 4; k = c % 4
        l = (32 + 2 * e + 2 * i - h - k) % 7
        m = (a + 11 * h + 22 * l) // 451
        month = (h + l - 7 * m + 114) // 31
        day = ((h + l - 7 * m + 114) % 31) + 1
        return date(y, month, day)

    holidays = set()
    holidays.add(observed(date(year, 1, 1)))                     # New Year's Day
    holidays.add(nth_weekday(year, 1, 3, 0))                     # MLK Day — 3rd Mon Jan
    holidays.add(nth_weekday(year, 2, 3, 0))                     # Presidents' Day — 3rd Mon Feb
    holidays.add(easter_sunday(year) - timedelta(days=2))        # Good Friday
    holidays.add(last_weekday(year, 5, 0))                       # Memorial Day — last Mon May
    if year >= 2022:
        holidays.add(observed(date(year, 6, 19)))                # Juneteenth — Jun 19
    holidays.add(observed(date(year, 7, 4)))                     # Independence Day
    holidays.add(nth_weekday(year, 9, 1, 0))                     # Labor Day — 1st Mon Sep
    holidays.add(nth_weekday(year, 11, 4, 3))                    # Thanksgiving — 4th Thu Nov
    holidays.add(observed(date(year, 12, 25)))                   # Christmas
    return holidays


def _is_market_open() -> bool:
    """True when US equities market is open (Mon–Fri 09:30–16:00 ET, excluding holidays)."""
    from zoneinfo import ZoneInfo
    from datetime import datetime
    now = datetime.now(ZoneInfo("America/New_York"))
    if now.weekday() >= 5:
        return False
    if now.date() in _us_market_holidays(now.year):
        return False
    mins = now.hour * 60 + now.minute
    return 9 * 60 + 30 <= mins < 16 * 60


def _market_session() -> str:
    """Real US equities session right now: "pre" (4:00-9:30am ET),
    "regular" (9:30am-4:00pm ET, weekdays, non-holiday), "after"
    (4:00-8:00pm ET), "futures" (CME index futures are actually trading —
    weeknights Mon-Thu after 8pm through next day's pre-market, and Sunday
    from 7:00pm ET through Monday's pre-market), or "closed" (everything
    else — Friday evening through Sunday 7pm ET, Saturday, and holidays —
    when futures markets are shut too, so there's no live proxy to show).
    Single server-side source of truth so web and mobile never compute
    this independently and drift out of sync."""
    from zoneinfo import ZoneInfo
    from datetime import datetime
    now = datetime.now(ZoneInfo("America/New_York"))
    is_weekday = now.weekday() < 5 and now.date() not in _us_market_holidays(now.year)
    mins = now.hour * 60 + now.minute
    if is_weekday:
        if 4 * 60 <= mins < 9 * 60 + 30:
            return "pre"
        if 9 * 60 + 30 <= mins < 16 * 60:
            return "regular"
        if 16 * 60 <= mins < 20 * 60:
            return "after"
        # Weeknight after 8pm ET — CME futures resume Mon-Thu nights, but
        # Friday's post-close session is the weekly close until Sunday 7pm.
        return "closed" if now.weekday() == 4 else "futures"
    if now.weekday() == 6 and mins >= 19 * 60:  # Sunday from 7:00pm ET
        return "futures"
    return "closed"  # Saturday, Sunday before 7pm, and holidays


def _fetch_one_index(symbol: str) -> tuple[float | None, float | None]:
    """Returns (regularMarketPrice, chartPreviousClose) direct from Yahoo meta."""
    import httpx
    encoded = _yf_symbol(symbol).replace("^", "%5E")

    # Use meta fields: regularMarketPrice + chartPreviousClose are always correct
    # regardless of market hours — no need to compute from bar closes.
    # Try 2m intraday first (fresher during market hours), then 1d daily as fallback.
    for interval, rng in (("2m", "1d"), ("1d", "5d")):
        for base in ("query1", "query2"):
            try:
                url = (
                    f"https://{base}.finance.yahoo.com/v8/finance/chart/{encoded}"
                    f"?interval={interval}&range={rng}"
                )
                r = httpx.get(url, headers=_YF_HEADERS, timeout=10, follow_redirects=True)
                if r.status_code != 200:
                    continue
                meta = r.json()["chart"]["result"][0].get("meta", {})
                price = meta.get("regularMarketPrice")
                prev  = meta.get("chartPreviousClose") or meta.get("previousClose")
                if price:
                    return float(price), float(prev) if prev else None
            except Exception:
                pass

    # Last resort: Finnhub quote
    try:
        from app.core.finnhub import fh_quote as _fh_quote
        q = _fh_quote(symbol)
        if q and q.get("price"):
            return q["price"], q.get("prev_close")
    except Exception:
        pass

    return None, None


def _fetch_indices() -> list[dict]:
    cached = cache_get("market:indices")
    if cached:
        return cached
    result = []
    session = _market_session()
    prices = dict(zip(INDICES.values(), _INDICES_POOL.map(_fetch_one_index, INDICES.values())))
    # Only fetch futures when they'd actually be shown — during regular
    # hours the real index price is shown instead, and during "closed"
    # (weekend/holiday, futures markets themselves shut) there's nothing
    # live to fetch, so skip the extra Yahoo calls both times.
    futures_prices: dict = {}
    if session in ("pre", "after", "futures") and FUTURES:
        futures_prices = dict(zip(FUTURES.values(), _INDICES_POOL.map(_fetch_one_index, FUTURES.values())))
    for name, symbol in INDICES.items():
        entry = {
            "name": name, "symbol": symbol, "price": None, "change": 0.0, "change_pct": 0.0,
            "futures_price": None, "futures_change_pct": None, "session": session,
        }
        price, prev = prices.get(symbol, (None, None))
        if price and prev:
            entry["price"]      = round(price, 2)
            entry["change"]     = round(price - prev, 2)
            entry["change_pct"] = round((price - prev) / prev * 100, 2)
        fut_symbol = FUTURES.get(symbol)
        if fut_symbol:
            fut_price, fut_prev = futures_prices.get(fut_symbol, (None, None))
            if fut_price and fut_prev:
                entry["futures_price"] = round(fut_price, 2)
                entry["futures_change_pct"] = round((fut_price - fut_prev) / fut_prev * 100, 2)
        result.append(entry)
    ttl = _INDEX_CACHE_TTL_RT if _is_market_open() else _INDEX_CACHE_TTL
    cache_set("market:indices", result, ttl=ttl)
    return result



@router.get("/indices")
@limiter.limit("30/minute")
async def get_indices(request: Request, user_id: str = Depends(get_current_user_id)):
    import asyncio
    data = await asyncio.to_thread(_fetch_indices)
    return data


@router.get("/indices/public")
@limiter.limit("30/minute")
async def get_indices_public(request: Request):
    """Same real index data as /indices, deliberately with no auth
    dependency — market indices are public information, not user data.
    Powers the Home screen's "Mercados en vivo" section for guests browsing
    without an account (Diego: "esa pantalla de Inicio realmente no muestra
    nada" — every other section there needs a real user_id and 401s for a
    guest, so this was the one section that could show real, live, honest
    data instead of an empty state or fabricated numbers)."""
    import asyncio
    data = await asyncio.to_thread(_fetch_indices)
    return data


@router.get("/index-news")
async def get_index_news(
    symbol: str = Query(..., description="Index symbol, e.g. ^GSPC"),
    user_id: str = Depends(get_current_user_id),
):
    import asyncio
    ck = f"market:index-news:{symbol}"
    cached = cache_get(ck)
    if cached is not None:
        return cached
    articles = await asyncio.to_thread(_fetch_symbol_news, symbol)
    top3 = sorted(articles, key=lambda x: x.get("timestamp", 0), reverse=True)[:3]
    cache_set(ck, top3, ttl=_NEWS_CACHE_TTL)
    return top3


@router.get("/search")
async def search_tickers(q: str = Query(""), user_id: str = Depends(get_current_user_id)):
    q = q.strip().upper()
    if len(q) < 1:
        return {"results": []}

    ck = f"market:search:{q}"
    cached = cache_get(ck)
    if cached is not None:
        return {"results": cached}

    # Type-ahead first (Diego, 2026-09-27): instant local match against the
    # SEC's US company list — partial tickers ("NVD" → NVDA) and names
    # ("coca" → KO), biggest companies first. The network search below
    # only tops it up (non-US listings, anything the local list lacks).
    local: list[dict] = []
    try:
        from app.services.ticker_search import search_local
        local = await asyncio.to_thread(search_local, q, 8)
    except Exception:
        local = []
    if len(local) >= 5:
        cache_set(ck, local, ttl=_SEARCH_CACHE_TTL)
        return {"results": local}

    def _merge(extra: list[dict]) -> list[dict]:
        seen = {r["ticker"] for r in local}
        return (local + [r for r in extra if r["ticker"] not in seen])[:8]

    # Primary: Finnhub search
    try:
        from app.core.finnhub import fh_search
        fh_results = fh_search(q)
        if fh_results:
            results = [
                {"ticker": item["symbol"], "name": item.get("name") or item["symbol"]}
                for item in fh_results
                if item.get("symbol") and item.get("type", "") in ("", "Common Stock", "ETP", "ETF")
            ][:6]
            if results:
                results = _merge(results)
                cache_set(ck, results, ttl=_SEARCH_CACHE_TTL)
                return {"results": results}
    except Exception:
        pass

    # Fallback: Yahoo Finance search
    try:
        url = "https://query2.finance.yahoo.com/v1/finance/search"
        params = {"q": q, "lang": "en-US", "region": "US", "quotesCount": 8, "newsCount": 0, "listsCount": 0}
        headers = {"User-Agent": "Mozilla/5.0"}
        resp = _requests.get(url, params=params, headers=headers, timeout=5)
        data = resp.json()
        quotes = data.get("quotes", [])
        results = [
            {"ticker": item["symbol"], "name": item.get("longname") or item.get("shortname") or item["symbol"]}
            for item in quotes
            if item.get("symbol") and item.get("quoteType") in ("EQUITY", "ETF", "MUTUALFUND")
        ][:6]
        results = _merge(results)
        cache_set(ck, results, ttl=_SEARCH_CACHE_TTL)
        return {"results": results}
    except Exception:
        return {"results": local}


@router.get("/radar-directory")
async def get_radar_directory_route(user_id: str = Depends(get_current_user_id)):
    """Nuvos Radar — sector + quality/valuation chips (Fase 4, 2026-12-28).
    Cache-first, read-only snapshot of every published Radar ticker's
    sector/price/Fair Value verdict/Score Nuvos, straight from
    `company_valuations` — no live provider calls, no diagnostic rebuild.
    See radar_directory_service.py's module docstring for the exact
    eligibility rule and why it's a documented approximation of (not
    identical to) the Oportunidades screener's own quality gate."""
    from app.services.radar_directory_service import get_radar_directory
    try:
        return await get_radar_directory()
    except Exception:
        raise HTTPException(status_code=503, detail={
            "code": "radar_directory_unavailable",
            "message": "El directorio de Nuvos Radar no está disponible en este momento.",
        })


@router.post("/prices")
@limiter.limit("30/minute")
async def get_prices(request: Request, body: dict, user_id: str = Depends(get_current_user_id)):
    symbols = [s.upper() for s in body.get("symbols", [])]

    def _fetch(symbol: str) -> tuple[str, dict]:
        import httpx
        encoded = _yf_symbol(symbol).replace("^", "%5E")
        price, prev, currency, name = None, None, "USD", symbol
        market_state = None
        pre_market_price = pre_market_change_pct = None
        post_market_price = post_market_change_pct = None

        # Primary: direct Yahoo Finance API — use regularMarketPrice (always current, no lag).
        # includePrePost=true so meta also carries preMarketPrice/postMarketPrice/
        # marketState — same fields+extraction as watchlist.py's
        # _fetch_extended_price, kept consistent so Portfolio (this endpoint)
        # and Watchlist show identical pre/after-hours numbers for the same ticker.
        for domain in ("query1", "query2"):
            if price:
                break
            for interval, rng in (("2m", "1d"), ("1d", "5d")):
                try:
                    url = f"https://{domain}.finance.yahoo.com/v8/finance/chart/{encoded}"
                    r = httpx.get(
                        url, headers=_YF_HEADERS,
                        params={"interval": interval, "range": rng, "includePrePost": "true"},
                        timeout=8, follow_redirects=True,
                    )
                    if r.status_code == 200:
                        res = r.json()["chart"]["result"][0]
                        meta = res.get("meta", {})
                        p = meta.get("regularMarketPrice")
                        if p:
                            price = float(p)
                            prev  = meta.get("chartPreviousClose") or meta.get("previousClose")
                            if prev: prev = float(prev)
                            currency = meta.get("currency", "USD")
                            name = meta.get("shortName") or meta.get("longName") or symbol
                            market_state = meta.get("marketState")

                            pre_price = meta.get("preMarketPrice")
                            if pre_price:
                                pre_market_price = round(float(pre_price), 4)
                                base = prev or price
                                if base:
                                    pre_market_change_pct = round((float(pre_price) - base) / base * 100, 2)

                            post_price = meta.get("postMarketPrice")
                            if post_price:
                                post_market_price = round(float(post_price), 4)
                                base = price or prev
                                if base:
                                    post_market_change_pct = round((float(post_price) - base) / base * 100, 2)
                            break
                except Exception:
                    pass
            if price:
                break

        # Fallback: Finnhub quote
        if not price:
            try:
                from app.core.finnhub import fh_quote as _fh_quote
                q = _fh_quote(symbol)
                if q and q.get("price"):
                    price = q["price"]
                    prev  = q.get("prev_close")
            except Exception:
                pass

        change_pct = 0.0
        if price and prev and prev != 0:
            change_pct = round((price - prev) / prev * 100, 2)
        result = {
            "price":      round(price, 4) if price else None,
            "change_pct": change_pct,
            "currency":   currency,
            "name":       name,
            "market_state": market_state,
            "pre_market_price": pre_market_price,
            "pre_market_change_pct": pre_market_change_pct,
            "post_market_price": post_market_price,
            "post_market_change_pct": post_market_change_pct,
        }
        backfill_after_hours(symbol, result)
        return symbol, result

    _PRICE_TTL = 30
    cached_result: dict = {}
    uncached: list[str] = []
    for sym in symbols:
        hit = cache_get(f"price:{sym}")
        if hit is not None:
            cached_result[sym] = hit
        else:
            uncached.append(sym)

    if uncached:
        # Must go through asyncio.to_thread — ThreadPoolExecutor.map() forced
        # with list() blocks synchronously, and this sits inside an `async
        # def` route, so an unwrapped call freezes this worker's entire
        # event loop (every other concurrent request, auth checks included)
        # for as long as _fetch takes (worst case ~40s: 4 sequential 8s
        # Yahoo attempts + an 8s Finnhub fallback, per uncached symbol).
        # Confirmed as the root cause of "Agregar posición" hanging
        # indefinitely, 2026-08-12.
        new_pairs = await asyncio.to_thread(lambda: list(_MARKET_POOL.map(_fetch, uncached)))
        for sym, data in new_pairs:
            cache_set(f"price:{sym}", data, ttl=_PRICE_TTL)
            cached_result[sym] = data

    return cached_result


@router.post("/sectors")
@limiter.limit("30/minute")
async def get_sectors(request: Request, body: dict, user_id: str = Depends(get_current_user_id)):
    """Real sector per ticker — see app/services/sector_lookup.py. Diego,
    2026-08-29: no ticker should ever show as "Otro"; this replaces the
    frontend's small hardcoded map with a live lookup that covers any
    real, listed ticker.

    Returns both granularities from the SAME underlying classification:
    "sectors" is the granular sub-industry label (e.g. "Semiconductores"),
    still used by the risk-score heuristic and stress-test drawdown
    mapping. "sector_groups" is Diego's 2026-08-30 spec — exactly the 11
    GICS top-level sectors + "ETFs", used by the portfolio diversification
    breakdown. Both are computed together (get_sector_es/get_sector_group_es
    share one cached Finnhub resolution per ticker), so this stays one
    network round-trip for the frontend either way."""
    from app.services.sector_lookup import get_sector_es, get_sector_group_es

    tickers = list({s.upper() for s in body.get("tickers", []) if s})
    if not tickers:
        return {"sectors": {}, "sector_groups": {}}

    cached_result: dict[str, str] = {}
    cached_groups: dict[str, str] = {}
    uncached: list[str] = []
    for t in tickers:
        hit = cache_get(f"sector_lookup:industry_en:{t}")
        if hit is not None:
            sector = get_sector_es(t)
            group = get_sector_group_es(t)
            if sector:
                cached_result[t] = sector
            if group:
                cached_groups[t] = group
        else:
            uncached.append(t)

    if uncached:
        def _resolve(t: str) -> tuple[str, str | None, str | None]:
            return t, get_sector_es(t), get_sector_group_es(t)
        triples = await asyncio.to_thread(lambda: list(_MARKET_POOL.map(_resolve, uncached)))
        for t, sector, group in triples:
            if sector:
                cached_result[t] = sector
            if group:
                cached_groups[t] = group

    return {"sectors": cached_result, "sector_groups": cached_groups}


@router.get("/summary")
async def get_market_summary(user_id: str = Depends(get_current_user_id)):
    return market_service.get_market_summary()


@router.get("/asset/{symbol:path}")
async def get_asset(symbol: str, user_id: str = Depends(get_current_user_id)):
    return market_service.get_asset_data(_yf_symbol(symbol.upper()))


# ── Yahoo Finance v8 direct chart (same data as Google Finance) ───────────────

_YF_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Origin": "https://finance.yahoo.com",
    "Referer": "https://finance.yahoo.com/",
}

# Persistent session for quoteSummary — Yahoo Finance requires cookies + crumb
_YF_SESSION = _requests.Session()
_YF_SESSION.headers.update(_YF_HEADERS)
_yf_crumb: str | None = None
_yf_crumb_ts: float = 0.0
_yf_crumb_lock = threading.Lock()

def _get_yf_crumb() -> str | None:
    """Get (or refresh) Yahoo Finance crumb token — required for quoteSummary."""
    global _yf_crumb, _yf_crumb_ts
    with _yf_crumb_lock:
        if _yf_crumb and (time.time() - _yf_crumb_ts) < 3600:
            return _yf_crumb
        try:
            _YF_SESSION.get("https://fc.yahoo.com", timeout=6)
            r = _YF_SESSION.get(
                "https://query1.finance.yahoo.com/v1/test/getcrumb",
                timeout=6,
            )
            if r.status_code == 200 and r.text and len(r.text) < 60:
                _yf_crumb = r.text.strip()
                _yf_crumb_ts = time.time()
                return _yf_crumb
        except Exception:
            pass
        return None

_CHART_PERIOD_MAP = {
    "1d":  ("1d",  "5m"),
    "5d":  ("5d",  "15m"),
    "1m":  ("1mo", "1d"),
    "3m":  ("3mo", "1d"),
    "6m":  ("6mo", "1wk"),
    "ytd": ("ytd", "1wk"),
    "1y":  ("1y",  "1wk"),
    "5y":  ("5y",  "1mo"),
    "max": ("max", "3mo"),
}

def _yf_v8_chart(symbol: str, yf_range: str, interval: str) -> dict | None:
    """Call Yahoo Finance v8 chart API directly — same source as Google Finance."""
    try:
        r = _requests.get(
            f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}",
            params={"interval": interval, "range": yf_range, "includePrePost": "false"},
            headers=_YF_HEADERS,
            timeout=10,
        )
        if r.status_code != 200:
            # try query2 mirror
            r = _requests.get(
                f"https://query2.finance.yahoo.com/v8/finance/chart/{symbol}",
                params={"interval": interval, "range": yf_range, "includePrePost": "false"},
                headers=_YF_HEADERS,
                timeout=10,
            )
        if r.status_code != 200:
            return None
        data   = r.json()
        result = (data.get("chart") or {}).get("result") or []
        if not result:
            return None
        chart      = result[0]
        meta       = chart.get("meta") or {}
        timestamps = chart.get("timestamp") or []
        quotes     = (chart.get("indicators") or {}).get("quote") or [{}]
        closes     = quotes[0].get("close") or []
        pairs      = [(ts, c) for ts, c in zip(timestamps, closes) if c is not None and ts is not None]
        if not pairs:
            return None
        ts_list, price_list = zip(*pairs)
        from datetime import datetime, timezone as _tz
        intraday = interval in ("1m", "2m", "5m", "15m", "30m", "60m", "90m", "1h")
        date_strs = [
            datetime.fromtimestamp(int(t), tz=_tz.utc).strftime("%Y-%m-%d %H:%M" if intraday else "%Y-%m-%d")
            for t in ts_list
        ]
        prices      = [round(float(p), 2) for p in price_list]
        current     = round(float(meta.get("regularMarketPrice") or prices[-1]), 2)
        prev_close  = round(float(meta.get("chartPreviousClose") or meta.get("previousClose") or prices[0]), 2)
        name        = meta.get("longName") or meta.get("shortName") or symbol
        change_pct  = round((current - prev_close) / prev_close * 100, 2) if prev_close else 0
        return {"name": name, "prices": prices, "timestamps": date_strs,
                "current_price": current, "change_pct": change_pct}
    except Exception:
        return None


def _finnhub_candles(symbol: str, resolution: str, from_ts: int, to_ts: int) -> dict | None:
    """Finnhub candle data — real-time, no delay on US stocks."""
    if not _FINNHUB_KEY:
        return None
    try:
        r = _requests.get(
            f"{_FINNHUB_BASE}/stock/candle",
            params={"symbol": symbol, "resolution": resolution,
                    "from": from_ts, "to": to_ts, "token": _FINNHUB_KEY},
            timeout=8,
        )
        if r.status_code != 200:
            return None
        data = r.json()
        if data.get("s") != "ok":
            return None
        closes, tss = data.get("c", []), data.get("t", [])
        if not closes:
            return None
        from datetime import datetime, timezone as _tz
        date_strs = [datetime.fromtimestamp(t, tz=_tz.utc).strftime("%Y-%m-%d") for t in tss]
        prices    = [round(float(p), 2) for p in closes]
        current   = prices[-1]
        change_pct = round((current - prices[0]) / prices[0] * 100, 2) if prices[0] else 0
        return {"prices": prices, "timestamps": date_strs,
                "current_price": current, "change_pct": change_pct}
    except Exception:
        return None


def _yfinance_chart_fallback(symbol: str, yf_period: str, interval: str) -> dict | None:
    """yfinance as last-resort fallback."""
    try:
        t    = yf.Ticker(_yf_symbol(symbol))
        hist = t.history(period=yf_period, interval=interval, raise_errors=False)
        if hist is None or hist.empty:
            return None
        prices     = [round(float(p), 2) for p in hist["Close"].dropna().tolist()]
        timestamps = [str(idx.date()) if hasattr(idx, "date") else str(idx)[:10] for idx in hist.index]
        if not prices:
            return None
        try:
            current = round(float(t.fast_info.last_price), 2)
        except Exception:
            current = prices[-1]
        name = (t.info or {}).get("shortName") or symbol
        change_pct = round((prices[-1] - prices[0]) / prices[0] * 100, 2) if prices[0] else 0
        return {"name": name, "prices": prices, "timestamps": timestamps,
                "current_price": current, "change_pct": change_pct}
    except Exception:
        return None


@router.get("/chart/{ticker:path}")
@limiter.limit("60/minute")
async def get_chart(
    request: Request,
    ticker: str,
    period: str = "1y",
    user_id: str = Depends(get_current_user_id),
):
    sym = _yf_symbol(ticker.upper().strip())
    cache_key = f"chart3:{sym}:{period}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    yf_range, interval = _CHART_PERIOD_MAP.get(period, ("1y", "1wk"))

    def _fetch() -> dict | None:
        import time as _time

        # ── 1. Finnhub candles (real-time, most reliable when key is set) ──
        if _FINNHUB_KEY and period not in ("max",):
            now_ts = int(_time.time())
            range_secs = {
                "1d": 86400, "5d": 5*86400, "1m": 30*86400,
                "3m": 90*86400, "6m": 180*86400, "ytd": 365*86400,
                "1y": 365*86400, "5y": 5*365*86400,
            }
            fh_resolution = {"1d": "5", "5d": "15", "1m": "D", "3m": "D",
                             "6m": "W", "ytd": "W", "1y": "W", "5y": "M"}.get(period, "W")
            from_ts = now_ts - range_secs.get(period, 365*86400)
            result  = _finnhub_candles(sym, fh_resolution, from_ts, now_ts)
            if result:
                return result

        # ── 2. Yahoo Finance v8 direct API (Google Finance underlying source) ──
        result = _yf_v8_chart(sym, yf_range, interval)
        if result:
            return result

        # ── 3. yfinance wrapper fallback ──
        return _yfinance_chart_fallback(sym, yf_range, interval)

    result = await asyncio.to_thread(_fetch)
    if not result:
        return {"error": "No data available", "ticker": sym, "prices": [], "timestamps": [], "change_pct": 0}

    payload = {"ticker": sym, "period": period, **result}
    ttl = 60 if period == "1d" else 300 if period in ("5d", "1m") else 900
    cache_set(cache_key, payload, ttl=ttl)
    return payload


@router.post("/portfolio/historical-backtest")
async def historical_backtest(
    body: dict,
    user_id: str = Depends(get_current_user_id),
):
    """Real year-by-year backtest (1985-today) of the user's current portfolio composition."""
    from app.services.historical_backtest_service import run_historical_backtest

    positions = body.get("positions", [])
    if not positions:
        return {"years": []}
    return await run_historical_backtest(positions)


@router.post("/portfolio/from-screenshot")
@limiter.limit("20/minute")
async def portfolio_from_screenshot(
    request: Request,
    body: dict,
    user_id: str = Depends(get_current_user_id)
):
    import base64 as _b64

    image_data = body.get("image", "")
    image_type = body.get("type", "image/jpeg")
    screenshot_currency = body.get("currency", "USD").upper()

    if not image_data:
        return {"positions": [], "error": "No image provided"}

    # Same cap as /portfolio/from-pdf below — this endpoint had none at all,
    # so a client could send an arbitrarily large base64 body repeatedly
    # (rate-limited at 20/min, but still) and drive up server memory and
    # Anthropic API cost with no server-side ceiling.
    if len(image_data) > 28 * 1024 * 1024:
        return {"positions": [], "error": "La imagen es demasiado grande (máx. ~20 MB)"}

    # Normalize image type — Claude only accepts jpeg, png, gif, webp
    _TYPE_MAP = {
        "image/jpg": "image/jpeg",
        "image/heic": "image/jpeg",
        "image/heif": "image/jpeg",
        "image/tiff": "image/jpeg",
        "image/bmp": "image/jpeg",
    }
    image_type = _TYPE_MAP.get(image_type.lower(), image_type)
    if image_type not in ("image/jpeg", "image/png", "image/gif", "image/webp"):
        image_type = "image/jpeg"

    _SYSTEM = """Eres un experto en visión por computadora especializado en extraer datos de portafolios de inversión de capturas de pantalla. Tu tarea es extraer TODOS los activos visibles y devolver un JSON estructurado. Analizas cualquier app: Robinhood, Fidelity, GBM+, Interactive Brokers, Schwab, TD Ameritrade, E*Trade, Webull, eToro, Degiro, Trading212, Kuspit, Bursanet, Bitso, Nu Invest, y cualquier otra app de inversión en cualquier idioma."""

    _PROMPT = """Analiza esta imagen de un portafolio de inversión y extrae TODAS las posiciones visibles.

Responde ÚNICAMENTE con un JSON array con este formato exacto (sin texto adicional, sin markdown):
[{"ticker":"AAPL","name":"Apple Inc.","shares":10.5,"avg_price":150.00,"current_price":187.50,"gain_loss_pct":25.0,"purchase_date":"2023-08-15"}]

CAMPOS:
- ticker: símbolo bursátil en MAYÚSCULAS (BTC-USD, ETH-USD para cripto)
- name: nombre de la empresa/activo (usa ticker si no aparece)
- shares: cantidad exacta de unidades (acepta decimales). Si el número de acciones NO es legible o no aparece para esta posición, pon null — NUNCA inventes ni asumas 0.
- avg_price: precio promedio de COMPRA por unidad (ver cálculo abajo)
- current_price: precio actual por unidad (null si no visible)
- gain_loss_pct: porcentaje de ganancia/pérdida (null si no visible)
- purchase_date: fecha de compra en formato "YYYY-MM-DD" (null si no visible)

CÓMO OBTENER avg_price (en orden de prioridad — NUNCA saltes al paso 2 si el paso 1 es visible):

1. ETIQUETA DIRECTA (máxima prioridad absoluta): Si ves CUALQUIERA de estas etiquetas junto a un número, usa ese número DIRECTAMENTE como avg_price SIN hacer ningún cálculo:
   - "Precio de compra", "Precio promedio de compra", "Precio Prom. de compra"
   - "Precio promedio", "Precio Prom", "Precio de adquisición", "Precio de entrada"
   - "Precio base", "Valor de compra", "Costo promedio", "Costo por acción"
   - "Coste medio", "Coste de adquisición", "Precio medio"
   - "Average Cost", "Avg Cost", "Avg Buy Price", "Average Buy Price"
   - "Cost Per Share", "Cost Basis Per Share", "Purchase Price", "Buy Price"
   - "Average Price", "Avg Price", "Price Paid", "Price per share paid"
   - "Break-even", "Break even price"
   - "Preço Médio", "Preço de Compra", "P.M.", "P. Médio"
   - Cualquier variante que incluya las palabras: compra / purchase / buy / cost / average / promedio / medio / adquisición
   → USA ESE NÚMERO DIRECTAMENTE. No calcules. No promedies. No transformes.

2. Si ves valor_total_mercado y ganancia/pérdida en color:
   - Verde/positivo: avg_price = (valor_mercado - ganancia) / shares
   - Rojo/negativo: avg_price = (valor_mercado + pérdida_absoluta) / shares
3. Si ves % de retorno y valor actual: avg_price = (valor_actual / (1 + pct/100)) / shares
4. Si ves "Invertido", "Cost Basis", "Capital invertido", "Monto invertido" total: avg_price = monto_total / shares
5. Si no puedes calcular: avg_price = 0

CÓMO ENCONTRAR purchase_date:
- Busca cualquier etiqueta de fecha junto a la posición: "Fecha de compra", "Date acquired", "Bought on", "Open date", "Trade date", "Fecha de apertura", "Since", "Purchase date", "Fecha", "Comprado el", "Adquirido"
- Busca fechas en formato visual (ej: "15 ene 2024", "Jan 15, 2024", "01/15/2024", "2024-01-15") y conviértelas a YYYY-MM-DD
- Si la pantalla muestra el detalle de la posición con una sola fecha, es la fecha de compra
- Si hay múltiples fechas (por ejemplo historial de transacciones), usa la más antigua (primera compra)
- Si no aparece ninguna fecha para esta posición → null

NOTAS IMPORTANTES:
- En apps latinoamericanas: el punto puede ser separador de miles (1.234,56 = 1234.56)
- Incluye TODAS las posiciones visibles sin excepción
- Acciones fraccionadas son válidas (0.5 acciones, 0.00234 BTC)
- Si la lista está cortada, extrae las posiciones que SÍ están visibles
- Responde SOLO el JSON array, nada más"""

    # Inject currency hint so the AI knows not to convert prices
    _PROMPT += f"\n- MONEDA DE LOS PRECIOS: El usuario indicó que los precios en esta captura están en {screenshot_currency}. Extrae avg_price exactamente como aparece, sin convertir."

    # Diego, 2026-09-08 cost audit: this call was gated by check_daily_spend_cap()
    # but never called log_llm_usage() afterward — real cost happened but was
    # invisible in /admin/llm-usage AND never fed the same counter
    # check_daily_spend_cap() reads, so this call site alone could never trip
    # the daily circuit breaker no matter how much it actually spent. Captured
    # via this holder (closures can't reassign an outer local) and logged by
    # the route after _run_sync returns, matching every other real call site.
    _usage_holder: list = []

    def _call_claude(img_data: str, img_type: str) -> list:
        import logging as _log
        from app.services.ai_service import check_daily_spend_cap
        check_daily_spend_cap()
        sc = anthropic.Anthropic(api_key=settings.anthropic_api_key)
        msg = sc.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=2048,
            system=_SYSTEM,
            messages=[{"role": "user", "content": [
                {"type": "image", "source": {"type": "base64", "media_type": img_type, "data": img_data}},
                {"type": "text", "text": _PROMPT},
            ]}],
        )
        _usage_holder.append(msg.usage)
        _log.getLogger(__name__).info(
            "OCR screenshot: in=%d out=%d cost≈$%.4f",
            msg.usage.input_tokens, msg.usage.output_tokens,
            msg.usage.input_tokens / 1e6 * 0.80 + msg.usage.output_tokens / 1e6 * 4.0,
        )
        raw = next((b.text for b in msg.content if hasattr(b, "type") and b.type == "text"), "")
        return _extract_json(raw)

    def _run_sync(img_data: str, img_type: str) -> dict:
        with _screenshot_sem:
            positions_raw = None
            last_error = None

            try:
                positions_raw = _call_claude(img_data, img_type)
            except Exception as e:
                last_error = str(e)

            if positions_raw is None:
                return {"positions": [], "error": last_error or "Error al procesar la imagen"}

            result = []
            for p in positions_raw:
                ticker = str(p.get("ticker") or "").strip().upper()
                if not ticker:
                    continue
                avg_price = p.get("avg_price")
                raw_date = p.get("purchase_date")
                purchase_date = None
                if raw_date and isinstance(raw_date, str):
                    import re as _re
                    if _re.match(r"^\d{4}-\d{2}-\d{2}$", raw_date.strip()):
                        purchase_date = raw_date.strip()
                # None (not 0) when the model couldn't read a share count —
                # 0 would be indistinguishable from "this position really has
                # zero shares," and the frontend needs to tell the user to
                # fill it in themselves rather than silently importing a
                # position worth $0.
                raw_shares = p.get("shares")
                shares = None
                if raw_shares is not None:
                    try:
                        shares = float(raw_shares)
                    except (TypeError, ValueError):
                        shares = None
                result.append({
                    "ticker": ticker,
                    "name": p.get("name") or ticker,
                    "shares": shares,
                    "avg_price": float(avg_price) if avg_price else 0,
                    "purchase_date": purchase_date,
                })
            return {"positions": result}

    try:
        result = await asyncio.to_thread(_run_sync, image_data, image_type)
    except Exception as e:
        return {"positions": [], "error": str(e)}
    if _usage_holder:
        from app.services.llm_usage import log_llm_usage
        await log_llm_usage(user_id, "portfolio_screenshot_import", "claude-haiku-4-5-20251001", _usage_holder[0])
    return result


@router.post("/portfolio/from-pdf")
@limiter.limit("10/minute")
async def portfolio_from_pdf(
    request: Request,
    file: UploadFile = File(...),
    currency: str = Form("USD"),
    user_id: str = Depends(get_current_user_id),
):
    import base64 as _b64

    screenshot_currency = currency.upper()

    if not file.content_type == "application/pdf" and not (file.filename or "").lower().endswith(".pdf"):
        return {"positions": [], "error": "Solo se aceptan archivos PDF"}

    pdf_bytes = await file.read()
    if len(pdf_bytes) > 32 * 1024 * 1024:
        return {"positions": [], "error": "El PDF es demasiado grande (máx. 32 MB)"}

    pdf_b64 = _b64.b64encode(pdf_bytes).decode("utf-8")

    _SYSTEM = (
        "Eres un experto en extracción de datos de estados de cuenta de inversión. "
        "Analizas documentos de GBM+, Actinver, Kuspit, Bursanet, Interactive Brokers, "
        "Fidelity, Schwab, Vanguard, BBVA Bancomer Fondos, y cualquier otra casa de bolsa "
        "o broker en México, LATAM, EEUU y Europa. "
        "Extraes TODAS las posiciones de inversión y devuelves un JSON estructurado."
    )

    _PROMPT = """Analiza este estado de cuenta de inversión y extrae TODAS las posiciones visibles.

Responde ÚNICAMENTE con un JSON array con este formato exacto (sin texto adicional, sin markdown):
[{"ticker":"AAPL","name":"Apple Inc.","shares":10.5,"avg_price":150.00}]

CAMPOS:
- ticker: símbolo bursátil en MAYÚSCULAS. Para la BMV usa el sufijo MX si es necesario (AMXL.MX).
- name: nombre completo de la emisora, fondo o instrumento.
- shares: número de títulos o unidades (acepta decimales). Si no es legible o no aparece, pon null — NUNCA inventes ni asumas 0.
- avg_price: precio promedio de compra por título (0 si no aparece en el documento).

GUÍA POR BROKER:
• GBM+: sección "Posiciones" o "Mi portafolio" — columnas Título, Cantidad, P.M. (precio medio)
• Actinver: sección "Posiciones en valores" o "Cartera de valores" — columnas Emisora, Títulos, Precio Promedio
• Kuspit / Bursanet: tabla de cartera con columnas similares
• Brokers EEUU (Fidelity, Schwab, etc.): columnas Shares, Average Cost / Cost Basis Per Share

FORMATO DE NÚMEROS MEXICO:
  El punto es separador de miles y la coma es decimal: 1.234,56 → 1234.56

Responde SOLO el JSON array, nada más."""

    _PROMPT += f"\n- MONEDA DE LOS PRECIOS: El usuario indicó que los precios en este documento están en {screenshot_currency}. Extrae avg_price exactamente como aparece, sin convertir."

    # Same cost-tracking gap fix as portfolio_from_screenshot above.
    _usage_holder: list = []

    def _call_claude_pdf(pdf_data: str) -> list:
        import logging as _log
        from app.services.ai_service import check_daily_spend_cap
        check_daily_spend_cap()
        sc = anthropic.Anthropic(api_key=settings.anthropic_api_key)
        msg = sc.beta.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=2048,
            betas=["pdfs-2024-09-25"],
            system=_SYSTEM,
            messages=[{
                "role": "user",
                "content": [
                    {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": pdf_data}},
                    {"type": "text", "text": _PROMPT},
                ],
            }],
        )
        _usage_holder.append(msg.usage)
        _log.getLogger(__name__).info(
            "OCR PDF: in=%d out=%d cost≈$%.4f",
            msg.usage.input_tokens, msg.usage.output_tokens,
            msg.usage.input_tokens / 1e6 * 0.80 + msg.usage.output_tokens / 1e6 * 4.0,
        )
        raw = next((b.text for b in msg.content if hasattr(b, "type") and b.type == "text"), "")
        return _extract_json(raw)

    def _run_sync_pdf(pdf_data: str) -> dict:
        with _screenshot_sem:
            try:
                positions_raw = _call_claude_pdf(pdf_data)
            except Exception as e:
                return {"positions": [], "error": str(e)}

            result = []
            for p in positions_raw:
                ticker = str(p.get("ticker") or "").strip().upper()
                if not ticker:
                    continue
                avg_price = p.get("avg_price")
                # None (not 0) when the model couldn't read a share count —
                # see the matching comment in portfolio_from_screenshot.
                raw_shares = p.get("shares")
                shares = None
                if raw_shares is not None:
                    try:
                        shares = float(raw_shares)
                    except (TypeError, ValueError):
                        shares = None
                result.append({
                    "ticker": ticker,
                    "name": p.get("name") or ticker,
                    "shares": shares,
                    "avg_price": float(avg_price) if avg_price else 0,
                })
            return {"positions": result}

    try:
        result = await asyncio.to_thread(_run_sync_pdf, pdf_b64)
    except Exception as e:
        return {"positions": [], "error": str(e)}
    if _usage_holder:
        from app.services.llm_usage import log_llm_usage
        await log_llm_usage(user_id, "portfolio_pdf_import", "claude-haiku-4-5-20251001", _usage_holder[0])
    return result


@router.get("/earnings")
async def get_upcoming_earnings(
    symbols: list[str] = Query(default=None),
    user_id: str = Depends(get_current_user_id)
):
    return market_service.get_upcoming_earnings(symbols)


@router.get("/movers")
async def get_significant_movers(
    threshold: float = Query(default=3.0, ge=0.5, le=20.0),
    user_id: str = Depends(get_current_user_id)
):
    return market_service.detect_significant_moves(threshold_pct=threshold)


def _fetch_symbol_news(symbol: str) -> list[dict]:
    """Fetch recent news for a symbol via Yahoo Finance search API."""
    import httpx, time

    encoded = _yf_symbol(symbol).replace("^", "%5E")
    cutoff  = time.time() - 7 * 86400  # 7 days ago
    results = []

    for domain in ("query1", "query2"):
        try:
            url = (
                f"https://{domain}.finance.yahoo.com/v1/finance/search"
                f"?q={encoded}&newsCount=20&enableFuzzyQuery=false&enableCb=false"
            )
            r = httpx.get(url, headers=_YF_HEADERS, timeout=8, follow_redirects=True)
            if r.status_code != 200:
                continue
            articles = r.json().get("news", [])
            for a in articles:
                ts = a.get("providerPublishTime", 0)
                if ts < cutoff:
                    continue
                thumbnail = None
                resolutions = a.get("thumbnail", {}).get("resolutions", [])
                if resolutions:
                    best = max(resolutions, key=lambda r: r.get("width", 0))
                    thumbnail = best.get("url")
                results.append({
                    "uuid":      a.get("uuid", ""),
                    "title":     a.get("title", ""),
                    "publisher": a.get("publisher", ""),
                    "url":       a.get("link", ""),
                    "timestamp": ts,
                    "symbol":    symbol,
                    "thumbnail": thumbnail,
                })
            if results:
                break
        except Exception:
            continue

    return results


@router.get("/news")
@limiter.limit("30/minute")
async def get_portfolio_news(
    request: Request,
    symbols: str = Query(..., description="Comma-separated tickers, e.g. AAPL,NVDA"),
    user_id: str = Depends(get_current_user_id)
):
    import asyncio, time

    tickers = [s.strip().upper() for s in symbols.split(",") if s.strip()][:20]
    if not tickers:
        return []

    ck = f"market:news:{','.join(sorted(tickers))}"
    cached = cache_get(ck)
    if cached is not None:
        return cached

    all_articles: list[dict] = []
    seen_uuids: set = set()

    results = list(_NEWS_POOL.map(_fetch_symbol_news, tickers))

    for articles in results:
        for a in articles:
            if a["uuid"] and a["uuid"] not in seen_uuids:
                seen_uuids.add(a["uuid"])
                all_articles.append(a)

    all_articles.sort(key=lambda x: x["timestamp"], reverse=True)
    cache_set(ck, all_articles, ttl=_NEWS_CACHE_TTL)
    return all_articles


# Fase 2, Incremento 6: this extraction logic is now shared with the
# Quality Engine's real-evidence sources (SEC filing text, transcript
# scraping) — see app/services/html_extraction.py, which this used to
# define privately. Kept as a thin alias so every existing call site in
# this file keeps working unchanged.
from app.services.html_extraction import extract_main_text as _extract_article_text


_NEWS_SUMMARY_TTL = 6 * 3600  # article content/summary don't change once written


@router.post("/summarize-news")
@limiter.limit("20/minute")
async def summarize_news(request: Request, body: dict, user_id: str = Depends(get_current_user_id)):
    """AI summary of a news article — premium-only.
    The summary depends only on the article + language, never on who's asking,
    so it's cached and shared across every user who opens the same article —
    same pattern as stock-score/income-analysis below."""
    import hashlib
    import httpx
    from app.api.routes.chat import _is_premium
    # Diego, 2026-09-08 (pre-launch audit, P1): this was documented as
    # "premium-only, enforced on the frontend" but never actually checked
    # server-side — any authenticated free user could call this route
    # directly and get the real AI summary. Matches the pattern every other
    # premium AI route in this codebase already uses (see earnings.py).
    if not _is_premium(_get_user_profile(user_id)):
        raise HTTPException(status_code=403, detail="El resumen con IA es exclusivo de Premium")
    title = (body.get("title") or "").strip()
    url   = (body.get("url") or "").strip()
    if not title:
        return {"summary": "No se pudo resumir: falta el titular."}

    language = "es"
    try:
        db = get_supabase()
        prof_res = await run_query(db.table("user_profiles").select("preferred_language").eq("user_id", user_id))
        if prof_res.data:
            language = prof_res.data[0].get("preferred_language") or "es"
    except Exception:
        pass

    article_key = url or title
    cache_key = f"news_summary:{language}:{hashlib.sha256(article_key.encode()).hexdigest()}"
    cached = cache_get(cache_key)
    if cached:
        return {"summary": cached}

    # Attempt to extract readable article text — this is the actual content the AI
    # summarizes. If the source blocks scraping (paywall/bot-detection), we tell the
    # user honestly instead of letting the AI guess from the headline alone.
    content = ""
    if url:
        _HEADERS = {
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
            "Accept": "text/html,application/xhtml+xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            "Accept-Language": "es-419,en-US;q=0.7",
            # No explicit Accept-Encoding — httpx already negotiates the correct
            # set based on what's actually installed (brotli isn't, so forcing
            # "br" here would risk an undecodable response).
            "Referer": "https://www.google.com/",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "cross-site",
            "Upgrade-Insecure-Requests": "1",
        }
        # SSRF guard: `url` is client-supplied — without this, an authenticated
        # user could point the server at its own internal network (Railway's
        # internal services, localhost, cloud metadata) and have the result
        # reflected back via the "summary". Validated on the initial URL AND
        # on every redirect hop (see fetch_external_url) — httpx's own
        # follow_redirects=True never re-validates a Location header.
        from app.core.url_safety import fetch_external_url, is_safe_external_url
        if not is_safe_external_url(url):
            logger.warning("summarize-news: rejected unsafe URL %s", url)
            url = ""

        # One retry — a cloud server's outbound IP can get transiently rate-limited
        # by finance sites in a way a single request wouldn't recover from otherwise.
        for attempt in range(2 if url else 0):
            try:
                async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
                    r = await fetch_external_url(client, url, headers=_HEADERS)
                if r is None:
                    logger.warning("summarize-news: redirect to unsafe target for %s", url)
                    break
                if r.status_code == 200:
                    content = _extract_article_text(r.text)
                else:
                    logger.warning("summarize-news fetch got HTTP %s for %s", r.status_code, url)
                break
            except Exception as e:
                logger.warning("summarize-news fetch failed (attempt %s) for %s: %s", attempt + 1, url, e)
                if attempt == 0:
                    await asyncio.sleep(1)

    summary = await ai_service.summarize_news_article(title, content, language=language)
    cache_set(cache_key, summary, ttl=_NEWS_SUMMARY_TTL)
    return {"summary": summary}


# ── Portfolio period returns ────────────────────────────────────────────────

from pydantic import BaseModel as _BaseModel
from datetime import datetime as _dt, timedelta as _td, timezone as _tz
from typing import Optional as _Opt
import pandas as _pd

class _PortfolioReturnsItem(_BaseModel):
    id: _Opt[str] = None       # position/lot id — lets inferred dates be written back precisely
    ticker: str
    shares: float
    purchase_date: _Opt[str] = None  # "YYYY-MM-DD"
    avg_price: _Opt[float] = None    # precio de compra promedio por acción

class _ClosedPositionItem(_BaseModel):
    """A fully or partially sold position — realized gain/loss is already known
    (no market data lookup needed), unlike a currently-held position."""
    ticker: str
    shares: float
    avg_price: float          # cost basis paid per share
    close_price: float        # price it was sold at
    purchase_date: _Opt[str] = None
    close_date: _Opt[str] = None

class _PortfolioReturnsRequest(_BaseModel):
    positions: list[_PortfolioReturnsItem]
    closed_positions: list[_ClosedPositionItem] = []
    inception_date: _Opt[str] = None


def _phased_bench_value(
    lots: list[tuple[float, "_pd.Timestamp"]], bench: str, close: "_pd.DataFrame", bench_current: float,
) -> "_Opt[float]":
    """The S&P 500 comparison used to price the WHOLE current cost basis as
    if it had been a single lump sum invested on day one — wrong for a
    real portfolio built via separate contributions over time (Diego,
    2026-08-18: "yo no invertí $1865.98 desde el día 1, fui haciendo
    distintos aportes"). This buys the equivalent DOLLAR AMOUNT of `bench`
    on each lot's own effective date instead — a real dollar-cost-averaged
    benchmark, phased exactly like the portfolio side already is. Returns
    None (never a fabricated number) when no lot could be priced against
    the benchmark at all."""
    if bench not in close.columns or bench_current <= 0:
        return None
    total_bench_shares = 0.0
    any_priced = False
    for cost, eff_date in lots:
        if cost <= 0:
            continue
        subset = close[close.index >= eff_date]
        if subset.empty:
            continue
        bench_price = _safe_price(subset.iloc[0], bench)
        if bench_price and bench_price > 0:
            total_bench_shares += cost / bench_price
            any_priced = True
    return total_bench_shares * bench_current if any_priced else None


def _infer_purchase_date(ticker: str, avg_price: float, close_df: "_pd.DataFrame") -> "_Opt[str]":
    """Find the most recent date where closing price was within 5% of avg_price."""
    if ticker not in close_df.columns or avg_price <= 0:
        return None
    series = close_df[ticker].dropna()
    if series.empty:
        return None
    diffs = (series - avg_price).abs()
    tolerance = avg_price * 0.05
    candidates = diffs[diffs <= tolerance]
    if candidates.empty:
        tolerance = avg_price * 0.15
        candidates = diffs[diffs <= tolerance]
    best_idx = candidates.index[-1] if not candidates.empty else diffs.idxmin()
    try:
        return str(best_idx.date())
    except Exception:
        return str(best_idx)[:10]

def _safe_price(row, ticker: str) -> float:
    """Safely extract a price from a pandas Series row."""
    try:
        val = row[ticker]
        if _pd.isna(val):
            return 0.0
        return float(val)
    except Exception:
        return 0.0


def _yf_symbol(ticker: str) -> str:
    """Normalize ticker for Yahoo Finance.

    BRK.B → BRK-B  (single-letter class suffix: dot → hyphen)
    ENB.TO → ENB.TO (exchange suffix with 2+ letters: unchanged)
    """
    import re
    return re.sub(r'\.([A-Z])$', r'-\1', ticker)


_YF_BREAKER_KEY = "yf:breaker:open"
_YF_BREAKER_FAIL_KEY = "yf:breaker:fails"
_YF_BREAKER_THRESHOLD = 15   # consecutive ticker failures across the process before tripping
_YF_BREAKER_COOLDOWN = 90    # seconds to skip Yahoo direct entirely once tripped


def _yf_breaker_is_open() -> bool:
    """True if Yahoo Finance's direct API has been failing enough that we
    should stop hammering it and go straight to the yfinance-library
    fallback for a cooldown window. Shared across all backend processes via
    the cache layer (Redis when configured), so one worker tripping the
    breaker protects the whole fleet's egress IP reputation, not just itself."""
    return bool(cache_get(_YF_BREAKER_KEY))


def _yf_breaker_record_failure() -> None:
    count = cache_incr(_YF_BREAKER_FAIL_KEY, ttl=120)
    if count >= _YF_BREAKER_THRESHOLD:
        cache_set(_YF_BREAKER_KEY, True, ttl=_YF_BREAKER_COOLDOWN)
        logger.warning("Yahoo Finance circuit breaker OPEN — falling back to yfinance library for %ss", _YF_BREAKER_COOLDOWN)


def _yf_breaker_record_success() -> None:
    cache_delete(_YF_BREAKER_FAIL_KEY)


def _fx_to_usd_multiplier(currency: str) -> float:
    """Returns the multiplier that converts a price denominated in
    `currency` into USD (price_usd = price_in_currency * this). Synchronous
    — every caller already runs inside asyncio.to_thread. Shares its cache
    key (`fx:USD:{currency}:v2`) with GET /fx-rate so a live fetch from
    either path warms the other's cache instead of duplicating it. Falls
    back to the same hardcoded table GET /fx-rate uses if a live rate can't
    be fetched — an approximate rate beats silently treating a foreign
    price as if it were USD (see _fetch_ticker_history's docstring)."""
    currency = (currency or "USD").upper()
    if currency == "USD":
        return 1.0
    cache_key = f"fx:USD:{currency}:v2"
    cached = cache_get(cache_key)
    if cached and cached.get("rate"):
        try:
            return 1.0 / float(cached["rate"])
        except (TypeError, ZeroDivisionError):
            pass
    try:
        import httpx as _httpx
        r = _httpx.get("https://open.er-api.com/v6/latest/USD", timeout=6)
        d = r.json()
        if d.get("result") == "success":
            rate = (d.get("rates") or {}).get(currency)
            if rate and float(rate) > 0:
                rate = round(float(rate), 6)
                cache_set(cache_key, {"rate": rate, "pair": f"USD/{currency}", "source": "open.er-api"}, ttl=3600)
                return 1.0 / rate
    except Exception:
        pass
    rate = _FX_FALLBACK_RATES.get(currency)
    if rate:
        return 1.0 / rate
    return 1.0  # unknown currency — no signal to convert by; better to show it un-converted (investigable) than guess


def _yfinance_history_fallback(
    ticker: str, period1: int, period2: int, interval: str = "1d"
) -> tuple[list[int], list[float], float | None, str]:
    """Second-tier fallback for _fetch_ticker_history: the `yfinance` library
    itself (different code path/session handling than our direct httpx calls
    to Yahoo's v8 endpoint — enough to sometimes succeed when the direct
    calls are being throttled). Returns the same shape as _fetch_ticker_history."""
    try:
        start = _dt.fromtimestamp(period1, tz=_tz.utc)
        end = _dt.fromtimestamp(period2, tz=_tz.utc)
        t = yf.Ticker(_yf_symbol(ticker))
        hist = t.history(start=start, end=end, interval=interval, raise_errors=False, auto_adjust=True)
        if hist is None or hist.empty:
            return [], [], None, "USD"
        closes = [float(c) for c in hist["Close"].dropna().tolist()]
        ts = [int(idx.timestamp()) for idx in hist.index]
        rt_price = None
        try:
            rt_price = float(t.fast_info.last_price)
        except Exception:
            pass
        currency = "USD"
        try:
            currency = (t.fast_info.currency or "USD").upper()
        except Exception:
            pass
        return ts, closes, rt_price, currency
    except Exception:
        return [], [], None, "USD"


def _fetch_ticker_history(
    ticker: str, period1: int, period2: int, interval: str = "1d"
) -> tuple[list[int], list[float], float | None, str]:
    """Fetch historical adjusted-close prices + regularMarketPrice via Yahoo Finance Chart API,
    with a circuit breaker + yfinance-library fallback so a Yahoo throttling episode degrades
    gracefully instead of returning empty data to every user simultaneously.

    Returns (timestamps, closes, rt_price, currency) where rt_price is always the current
    real-time price from the meta field — regardless of what the historical bars show (which
    can lag one day) — and currency is the ticker's OWN quote currency (e.g. "MXN" for a
    BMV-listed stock), consumed by _build_close_df to normalize everything to USD (see the
    2026-09-08 pre-launch audit note there — mixing a non-USD live price with a USD-entered
    avg_price silently produced wildly wrong portfolio returns for foreign-exchange-listed
    tickers).
    """
    if _yf_breaker_is_open():
        return _yfinance_history_fallback(ticker, period1, period2, interval)

    import httpx
    encoded = _yf_symbol(ticker).replace("^", "%5E")
    params = {"period1": period1, "period2": period2, "interval": interval, "includePrePost": "false"}
    for domain in ("query1", "query2"):
        try:
            r = httpx.get(
                f"https://{domain}.finance.yahoo.com/v8/finance/chart/{encoded}",
                headers=_YF_HEADERS, params=params, timeout=20, follow_redirects=True,
            )
            if r.status_code != 200:
                continue
            res = r.json()["chart"]["result"][0]
            meta = res.get("meta", {})
            rt_price = meta.get("regularMarketPrice")
            currency = (meta.get("currency") or "USD").upper()
            ts = res.get("timestamp") or []
            # Prefer adjclose (accounts for splits + dividends)
            ac = (res.get("indicators", {}).get("adjclose") or [])
            closes = ac[0].get("adjclose") if ac else None
            if not closes:
                closes = (res.get("indicators", {}).get("quote") or [{}])[0].get("close")
            if ts and closes and len(ts) == len(closes):
                _yf_breaker_record_success()
                return ts, closes, float(rt_price) if rt_price else None, currency
        except Exception:
            continue

    # Direct Yahoo call failed for this ticker on both mirrors — count it
    # toward the breaker, then try the yfinance-library fallback before
    # giving up entirely.
    _yf_breaker_record_failure()
    return _yfinance_history_fallback(ticker, period1, period2, interval)


_CLOSE_DF_CACHE_TTL = 60        # matches the frontend's fastest poll cadence — see portfolio page
_CLOSE_DF_LOCK_TTL = 20         # generous vs. typical fetch time, bounds worst-case staleness
_CLOSE_DF_LOCK_WAIT = 8.0       # how long a follower waits for the winner before fetching itself
_CLOSE_DF_LOCK_POLL = 0.2


def _build_close_df(
    tickers: list[str], period1: int, period2: int, interval: str = "1d"
) -> "tuple[_pd.DataFrame, dict[str, float]]":
    """Parallel fetch of historical close prices via direct Yahoo Finance API (with circuit-breaker
    fallback — see _fetch_ticker_history), cached and single-flighted so that if 1,000 users are all
    asking about the same tickers within the same ~minute, only ONE outbound fetch actually happens —
    everyone else reads the cache the winner just populated. Index is timezone-naive.

    Returns (df, rt_prices) where rt_prices maps ticker → regularMarketPrice (always current).
    Historical adjclose can lag one day; rt_prices is always up to date.
    """
    # Bucket period2 (usually "now") to the cache TTL granularity so requests
    # arriving within the same window share a cache key instead of each
    # computing a unique key from the current second.
    bucket = period2 - (period2 % _CLOSE_DF_CACHE_TTL)
    cache_key = f"closedf:{','.join(sorted(t.upper() for t in tickers))}:{period1}:{bucket}:{interval}"

    cached = cache_get(cache_key)
    if cached is not None:
        try:
            df = _pd.read_json(cached["df"], orient="split")
            df.index = _pd.to_datetime(df.index)
            return df, cached["rt_prices"]
        except Exception:
            pass  # fall through and refetch on any deserialization hiccup

    def _one(t: str) -> "tuple[str, _pd.Series | None, float | None]":
        ts, closes, rt_price, currency = _fetch_ticker_history(t, period1, period2, interval)
        # Normalize to USD right here, once, so every consumer of the
        # returned df/rt_prices (portfolio returns, portfolio chart) never
        # has to think about currency again — see _fetch_ticker_history's
        # docstring for why this exists. A single current FX rate applied
        # across the whole historical window is a deliberate approximation
        # (not a true per-date historical rate), same simplification this
        # codebase already makes elsewhere (e.g. the cash-holdings currency
        # table) — far more correct than the prior silent no-conversion.
        fx = _fx_to_usd_multiplier(currency) if currency != "USD" else 1.0
        if fx != 1.0:
            closes = [c * fx if c is not None else None for c in closes]
            if rt_price is not None:
                rt_price = rt_price * fx
        if not ts:
            return t, None, rt_price
        pairs = [
            (_pd.Timestamp(s, unit="s").normalize(), float(c))
            for s, c in zip(ts, closes) if c is not None
        ]
        if not pairs:
            return t, None, rt_price
        dates, vals = zip(*pairs)
        return t, _pd.Series(list(vals), index=list(dates), name=t, dtype=float), rt_price

    def _fetch_fresh() -> "tuple[_pd.DataFrame, dict[str, float]]":
        results = list(_MARKET_POOL.map(_one, tickers))
        rt_prices: dict[str, float] = {t: rt for t, _, rt in results if rt is not None}
        series = [s for _, s, _ in results if s is not None]
        if not series:
            return _pd.DataFrame(), rt_prices
        return _pd.concat(series, axis=1).ffill().dropna(how="all"), rt_prices

    lock_key = f"lock:{cache_key}"
    token = acquire_lock(lock_key, ttl=_CLOSE_DF_LOCK_TTL)
    if token is None:
        # Someone else is already fetching this exact (tickers, window,
        # interval) combination — wait briefly for them to populate the
        # cache rather than issuing a duplicate outbound fetch storm.
        waited = 0.0
        while waited < _CLOSE_DF_LOCK_WAIT:
            time.sleep(_CLOSE_DF_LOCK_POLL)
            waited += _CLOSE_DF_LOCK_POLL
            cached = cache_get(cache_key)
            if cached is not None:
                try:
                    df = _pd.read_json(cached["df"], orient="split")
                    df.index = _pd.to_datetime(df.index)
                    return df, cached["rt_prices"]
                except Exception:
                    break
        # Winner never finished in time (or we couldn't deserialize its
        # result) — fetch ourselves rather than waiting indefinitely.
        df, rt_prices = _fetch_fresh()
        return df, rt_prices

    try:
        df, rt_prices = _fetch_fresh()
        if not df.empty:
            try:
                cache_set(cache_key, {"df": df.to_json(orient="split", date_format="iso"), "rt_prices": rt_prices},
                          ttl=_CLOSE_DF_CACHE_TTL)
            except Exception:
                pass
        return df, rt_prices
    finally:
        release_lock(lock_key, token)


def _build_close_df_range(
    tickers: list[str], range_str: str, interval: str = "1h"
) -> "_pd.DataFrame":
    """Fetch short-range intraday data (1d, 5d) via Yahoo Finance range parameter."""
    import httpx

    def _one(t: str) -> tuple[str, "_pd.Series | None"]:
        encoded = _yf_symbol(t).replace("^", "%5E")
        params = {"range": range_str, "interval": interval, "includePrePost": "false"}
        for domain in ("query1", "query2"):
            try:
                r = httpx.get(
                    f"https://{domain}.finance.yahoo.com/v8/finance/chart/{encoded}",
                    headers=_YF_HEADERS, params=params, timeout=15, follow_redirects=True,
                )
                if r.status_code != 200:
                    continue
                res = r.json()["chart"]["result"][0]
                ts = res.get("timestamp") or []
                closes = (res.get("indicators", {}).get("quote") or [{}])[0].get("close") or []
                # Same USD normalization as _build_close_df — see
                # _fetch_ticker_history's docstring (2026-09-08 audit).
                currency = ((res.get("meta") or {}).get("currency") or "USD").upper()
                fx = _fx_to_usd_multiplier(currency) if currency != "USD" else 1.0
                pairs = [(s, float(c) * fx) for s, c in zip(ts, closes) if c is not None]
                if pairs:
                    dates, vals = zip(*pairs)
                    return t, _pd.Series(list(vals), index=[_pd.Timestamp(d, unit="s") for d in dates], name=t)
            except Exception:
                continue
        return t, None

    results = list(_MARKET_POOL.map(_one, tickers))

    series = [s for _, s in results if s is not None]
    if not series:
        return _pd.DataFrame()
    return _pd.concat(series, axis=1).ffill().dropna(how="all")


def _compute_portfolio_returns(
    positions: list[_PortfolioReturnsItem],
    closed_positions: list[_ClosedPositionItem] | None = None,
    inception_date: _Opt[str] = None,
) -> tuple[dict, dict]:
    closed_positions = closed_positions or []
    if not positions and not closed_positions:
        return {}, {}

    # Realized gain/loss from positions already sold never needs market data —
    # the price they were sold at is already fixed. This is what lets
    # "since_purchase" reflect true since-inception performance instead of
    # forgetting everything the moment a position is no longer held.
    realized_cost = sum(c.shares * c.avg_price for c in closed_positions)
    realized_gain = sum(c.shares * (c.close_price - c.avg_price) for c in closed_positions)

    if not positions:
        # Everything was sold — since_purchase is purely realized performance.
        results: dict[str, dict] = {}
        if realized_cost > 0:
            results["since_purchase"] = {
                "pct": round(realized_gain / realized_cost * 100, 2),
                "amount": round(realized_gain, 2),
                "date": inception_date,
            }
        return results, {}

    # Each entry in `positions` is an individual purchase lot — the same ticker
    # can appear more than once (bought at different dates/prices). Everything
    # below works per-lot and aggregates into per-ticker totals afterward,
    # instead of collapsing straight into ticker-keyed dicts up front (which
    # silently kept only the *last* lot whenever a ticker had more than one —
    # e.g. a 2025 buy immediately followed by a 2026 top-up would lose 2025).
    tickers = list(dict.fromkeys(p.ticker.upper() for p in positions))

    today = _dt.now()
    # Include ^GSPC (S&P 500 index) as benchmark — preferred over SPY because the index
    # has no dividends so adjclose == regular close, eliminating the adjclose/price mismatch.
    # SPY is included as fallback in case ^GSPC fetch fails.
    all_tickers = list(dict.fromkeys(tickers + ["^GSPC", "SPY"]))

    # Fetch 5+ years via direct Yahoo Finance Chart API (same as getPrices — guaranteed to work)
    today_ts = int(today.timestamp())
    start_ts = int((today - _td(days=1835)).timestamp())
    close, rt_prices = _build_close_df(all_tickers, start_ts, today_ts, interval="1d")

    # Infer purchase dates per lot (not per ticker) — two lots of the same
    # ticker bought at different times have different avg_price, so each
    # infers its own date independently. Keyed by lot id (falling back to a
    # ticker:index key for older clients that don't send one yet) so the
    # client can write the inferred date back onto exactly the right lot.
    inferred_dates: dict[str, str] = {}
    lot_purchase_date: list[_Opt[str]] = []
    for i, p in enumerate(positions):
        t = p.ticker.upper()
        pd_str = p.purchase_date
        if not pd_str and p.avg_price and p.avg_price > 0 and t in close.columns:
            inferred = _infer_purchase_date(t, p.avg_price, close)
            if inferred:
                pd_str = inferred
                inferred_dates[p.id or f"{t}:{i}"] = inferred
        lot_purchase_date.append(pd_str)

    if close.empty and not rt_prices:
        return {}, inferred_dates

    # Bail if none of the user's tickers returned data
    if not any(t in close.columns or t in rt_prices for t in tickers):
        return {}, inferred_dates

    # Ensure all portfolio tickers are present (SPY might be missing in some envs)
    missing = [t for t in tickers if t not in close.columns and t not in rt_prices]
    if missing == tickers:
        return {}, inferred_dates

    current_row = close.iloc[-1] if not close.empty else None

    # rt_prices contains regularMarketPrice — always current (adjclose can lag one session).
    # Use it for the "current" side of every calculation; fall back to last historical row only
    # if the real-time fetch failed for a specific ticker.
    def _cp(t: str) -> float:
        if t in rt_prices:
            return rt_prices[t]
        return _safe_price(current_row, t) if current_row is not None else 0.0

    current_val = sum(
        p.shares * _cp(p.ticker.upper())
        for p in positions if p.ticker.upper() in close.columns or p.ticker.upper() in rt_prices
    )
    if current_val <= 0:
        return {}, inferred_dates

    # Prefer ^GSPC (pure price index, no dividend distortion) over SPY as benchmark
    _BENCH = "^GSPC" if ("^GSPC" in close.columns or "^GSPC" in rt_prices) else "SPY"
    spy_current = _cp(_BENCH) if (_BENCH in close.columns or _BENCH in rt_prices) else 0.0

    # All cutoffs use timezone-naive today (index is also timezone-naive from _build_close_df)
    ytd_start = _pd.Timestamp(f"{today.year}-01-01")

    # Month/year periods used a padded day-count (e.g. 35 days for "1mo")
    # instead of a real calendar month — meant as fetch-window slack, but
    # `subset.iloc[0]` then took the padded cutoff itself as the period
    # START, landing several real calendar days before the period actually
    # began. Confirmed live (2026-08-18) against Google Finance's own S&P
    # 500 numbers: real 1mo was +3.85% (from exactly Jul 17), this backend
    # showed +3.06% (from the padded Jul 13) — a real, meaningful gap
    # during a week the market moved sharply, not rounding noise. Precise
    # calendar arithmetic matches how every standard "1M/3M/6M/1Y" period
    # is actually defined.
    from dateutil.relativedelta import relativedelta
    _PERIOD_RELATIVEDELTA = {
        "1mo": relativedelta(months=1), "3mo": relativedelta(months=3), "6mo": relativedelta(months=6),
        "1y": relativedelta(years=1), "3y": relativedelta(years=3), "5y": relativedelta(years=5),
    }

    PERIODS: list[tuple[str, _td | None]] = [
        ("1d",  _td(days=2)),
        ("5d",  _td(days=8)),
        ("1mo", None),
        ("3mo", None),
        ("6mo", None),
        ("ytd", None),
        ("1y",  None),
        ("3y",  None),
        ("5y",  None),
        ("max", None),
    ]

    # "max" cutoff — the portfolio's own real inception, same anchor
    # "since_purchase" already displays as its date (line ~1673), not a
    # fixed lookback like 1y/3y/5y. Falls back to the earliest known lot
    # purchase date when inception_date wasn't sent (legacy accounts) —
    # same fallback sync.py's own portfolio parser already uses.
    _max_cutoff_str = inception_date
    if not _max_cutoff_str:
        _known_dates = [pd_str for pd_str in lot_purchase_date if pd_str]
        _max_cutoff_str = min(_known_dates) if _known_dates else None

    results: dict[str, dict] = {}

    # "Desde compra" — each lot's own purchase date, aggregated per ticker,
    # plus realized gain/loss from anything already sold (closed_positions).
    if any(lot_purchase_date) or closed_positions:
        try:
            total_cost = 0.0; total_gain = 0.0
            cost_by_ticker: dict[str, float] = {}
            gain_by_ticker: dict[str, float] = {}
            oldest_date_str: _Opt[str] = None
            bench_lots: list[tuple[float, "_pd.Timestamp"]] = []

            for i, p in enumerate(positions):
                t = p.ticker.upper()
                pd_str = lot_purchase_date[i]
                if not pd_str or (t not in close.columns and t not in rt_prices):
                    continue
                cutoff = _pd.Timestamp(pd_str)
                subset = close[close.index >= cutoff] if not close.empty else _pd.DataFrame()
                if subset.empty and t not in rt_prices:
                    continue
                # Use avg_price (real cost paid) when available — more accurate than historical close
                sp = (p.avg_price if p.avg_price and p.avg_price > 0 else None) \
                    or (_safe_price(subset.iloc[0], t) if not subset.empty else 0.0)
                cp = _cp(t)
                if sp > 0 and cp > 0:
                    cost = p.shares * sp
                    gain = p.shares * (cp - sp)
                    total_cost += cost
                    total_gain += gain
                    cost_by_ticker[t] = cost_by_ticker.get(t, 0.0) + cost
                    gain_by_ticker[t] = gain_by_ticker.get(t, 0.0) + gain
                    bench_lots.append((cost, cutoff))
                    if oldest_date_str is None or pd_str < oldest_date_str:
                        oldest_date_str = pd_str

            # Realized lots (already sold) contribute to the phased benchmark
            # too, using their own real purchase date when known — a closed
            # position's original contribution was still made on its own
            # date, not lumped into day one either.
            for c in closed_positions:
                if c.purchase_date and c.shares and c.avg_price:
                    bench_lots.append((c.shares * c.avg_price, _pd.Timestamp(c.purchase_date)))

            breakdown = {
                t: round(gain_by_ticker[t] / cost_by_ticker[t] * 100, 2)
                for t in cost_by_ticker if cost_by_ticker[t] > 0
            }

            # Fold in realized performance from positions no longer held — this
            # is what keeps "since inception" accurate after a sale, instead of
            # forgetting it the moment the position leaves the current list.
            total_cost += realized_cost
            total_gain += realized_gain

            # The displayed anchor date is the frozen inception date the client
            # sends (set once, the first position ever added) — not whichever
            # currently-held position happens to be oldest, which would shift
            # every time an older position is edited or sold. Still used as
            # the display label; no longer as a lump-sum benchmark anchor.
            benchmark_date = inception_date or oldest_date_str

            if total_cost > 0:
                spy_equiv_value = _phased_bench_value(bench_lots, _BENCH, close, spy_current)
                spy_pct_buy = round((spy_equiv_value - total_cost) / total_cost * 100, 2) if spy_equiv_value is not None else None
                avg_pct = round(sum(breakdown.values()) / len(breakdown), 2) if breakdown else None
                results["since_purchase"] = {
                    "pct": round(total_gain / total_cost * 100, 2),
                    "avg_pct": avg_pct,
                    "amount": round(total_gain, 2),
                    "date": benchmark_date,
                    "breakdown": breakdown,
                    **({"spy_pct": spy_pct_buy} if spy_pct_buy is not None else {}),
                }
        except Exception:
            pass

    # Diego, 2026-09-09 (perf audit): every period except "1d" (which reuses
    # the wide `close` fetched above) used to call _build_close_df one at a
    # time in this loop — 8 sequential real network fetches for a single
    # /portfolio-returns request, confirmed the single biggest contributor
    # to Portfolio's slow load. Each call is independent (different
    # `period1`, same `all_tickers`/`today_ts`) and _build_close_df is
    # already internally parallel across tickers — this just also
    # parallelizes ACROSS periods, computing each one's real cutoff first
    # (same logic as below, unchanged) and firing all the fetches at once
    # instead of waiting for each to finish before starting the next. The
    # per-period cost/value math right after stays exactly as it was,
    # sequential on the main thread — it's pure CPU work on an
    # already-fetched DataFrame, not the bottleneck.
    from concurrent.futures import ThreadPoolExecutor as _TPE
    _period_cutoffs: dict[str, _pd.Timestamp] = {}
    _period_futures: dict[str, "Future"] = {}
    with _TPE(max_workers=len(PERIODS), thread_name_prefix="portfolio-returns-period") as _period_pool:
        for key, delta in PERIODS:
            if key == "1d":
                continue
            if key == "ytd":
                _cutoff = ytd_start
            elif key == "max":
                if not _max_cutoff_str:
                    continue
                _cutoff = _pd.Timestamp(_max_cutoff_str)
            elif key in _PERIOD_RELATIVEDELTA:
                _cutoff = _pd.Timestamp(today - _PERIOD_RELATIVEDELTA[key])
            else:
                _cutoff = _pd.Timestamp(today - delta)
            _cutoff = _cutoff.normalize()
            _period_cutoffs[key] = _cutoff
            _period_futures[key] = _period_pool.submit(_build_close_df, all_tickers, int(_cutoff.timestamp()), today_ts, interval="1d")
        # __exit__ below blocks (shutdown(wait=True)) until every submitted
        # fetch above has completed — the loop below then just collects
        # already-finished results via .result(), never blocks on I/O itself.

    for key, delta in PERIODS:
        try:
            if key == "1d":
                # Was `cutoff = today - 2 calendar days` — on a Monday that
                # window only contains TODAY's own row (Sat/Sun have no
                # trading data), so `start_row` ended up being today's price
                # compared against today's live price: an exact 0.00% for
                # every single position, confirmed live (2026-08-18) even
                # though the real intraday VAR% elsewhere showed genuine
                # movement. A trading-session lookup (most recent close
                # strictly before today) is immune to weekend/holiday gaps
                # in a way a calendar-day cutoff never can be.
                today_normalized = _pd.Timestamp(today.date())
                prior_close = close[close.index < today_normalized]
                if prior_close.empty:
                    continue
                start_row = prior_close.iloc[-1]
                cutoff = start_row.name
                close_for_period = close
            else:
                # cutoff already computed + midnight-normalized, and the fetch
                # already submitted/completed, in the pre-fetch pass above —
                # same values, same _build_close_df call, just done for every
                # period concurrently instead of one at a time here. `key not
                # in _period_cutoffs` only happens for "max" with no known
                # purchase date (the pre-fetch pass `continue`s that case too).
                if key not in _period_cutoffs:
                    continue
                cutoff = _period_cutoffs[key]
                period_close, _ = _period_futures[key].result()
                if period_close.empty:
                    continue
                subset = period_close[period_close.index >= cutoff]
                if subset.empty:
                    continue

                start_row = subset.iloc[0]
                close_for_period = period_close

            # For each position, use its own cost basis:
            # - Bought BEFORE period start → price at period start (normal)
            # - Bought AFTER period start  → avg_price paid (only counts from purchase)
            # For 1D/5D: ALWAYS use period-start price — avg_price as cost basis
            # only makes sense for longer periods where a position clearly didn't exist.
            short_period = key in ("1d", "5d")
            start_cost = 0.0
            end_value  = 0.0
            cost_by_ticker: dict[str, float] = {}
            value_by_ticker: dict[str, float] = {}
            for i, p in enumerate(positions):
                t = p.ticker.upper()
                if t not in close_for_period.columns and t not in rt_prices:
                    continue
                shares = p.shares
                cp = _cp(t)
                pd_str = lot_purchase_date[i]
                if not short_period and pd_str and _pd.Timestamp(pd_str) > cutoff:
                    # Bought mid-period (only for periods > 5D): cost is what we actually paid
                    mid_subset = close_for_period[close_for_period.index >= _pd.Timestamp(pd_str)] if not close_for_period.empty else _pd.DataFrame()
                    sp = (p.avg_price if p.avg_price and p.avg_price > 0 else None) \
                        or (_safe_price(mid_subset.iloc[0], t) if not mid_subset.empty else 0.0)
                else:
                    # Use price at start of period (always for 1D/5D)
                    sp = _safe_price(start_row, t) if not close_for_period.empty else 0.0
                if sp > 0 and cp > 0:
                    cost = shares * sp
                    value = shares * cp
                    start_cost += cost
                    end_value  += value
                    cost_by_ticker[t]  = cost_by_ticker.get(t, 0.0) + cost
                    value_by_ticker[t] = value_by_ticker.get(t, 0.0) + value

            if start_cost <= 0:
                continue

            breakdown = {
                t: round((value_by_ticker[t] - cost_by_ticker[t]) / cost_by_ticker[t] * 100, 2)
                for t in cost_by_ticker if cost_by_ticker[t] > 0
            }

            # S&P 500 benchmark — the REAL index return over this fixed
            # calendar period (period start -> now), same for every user
            # regardless of portfolio composition. Was briefly changed to a
            # per-lot phased comparison (matching how the PORTFOLIO side's
            # start_cost is phased) — wrong for a fixed-window period like
            # YTD/1Y/6M: those have an objective, externally-verifiable
            # answer ("what did the S&P 500 actually return this year"),
            # and phasing it to the user's own contribution timing produces
            # a different, lower, portfolio-specific number instead
            # (confirmed live 2026-08-18: real YTD was 12.93%, the phased
            # version showed 8.73%). Phasing stays correct ONLY for
            # "since_purchase" above, which has no fixed calendar meaning to
            # begin with — it's inherently about the user's own timeline.
            spy_pct = None
            if spy_current > 0 and _BENCH in close_for_period.columns:
                spy_start = _safe_price(start_row, _BENCH)
                if spy_start > 0:
                    spy_pct = round((spy_current - spy_start) / spy_start * 100, 2)

            results[key] = {
                "pct":    round((end_value - start_cost) / start_cost * 100, 2),
                "amount": round(end_value - start_cost, 2),
                "breakdown": breakdown,
                **({"spy_pct": spy_pct} if spy_pct is not None else {}),
            }
        except Exception:
            continue

    return results, inferred_dates


_PREMIUM_RETURN_PERIODS = {"3mo", "6mo", "ytd", "1y", "3y", "5y", "max"}


@router.post("/portfolio-returns")
@limiter.limit("20/minute")
async def get_portfolio_returns(
    request: Request,
    body: _PortfolioReturnsRequest,
    user_id: str = Depends(get_current_user_id),
):
    data, inferred_dates = await asyncio.to_thread(
        _compute_portfolio_returns, body.positions, body.closed_positions, body.inception_date
    )
    from app.api.routes.chat import _is_premium
    # The UI only locks 3mo/6mo/ytd/1y/3y/5y/max behind Premium on the
    # frontend — this endpoint used to compute and return every period
    # regardless of tier, so a free user could see the "locked" numbers
    # straight from the API response before ever clicking a period tab.
    if not _is_premium(_get_user_profile(user_id)):
        data = {k: v for k, v in data.items() if k not in _PREMIUM_RETURN_PERIODS}
    return {"returns": data, "inferred_dates": inferred_dates}


# ─── Portfolio historical chart ───────────────────────────────────────────────

class _PortfolioChartRequest(_BaseModel):
    positions: list[_PortfolioReturnsItem]
    period: str = "1y"  # "1d","5d","1mo","3mo","6mo","ytd","1y","3y","5y","max","since_purchase"


def _compute_portfolio_chart(
    positions: list[_PortfolioReturnsItem], period: str,
    custom_start: "_Opt[_dt]" = None, custom_end: "_Opt[_dt]" = None,
) -> dict:
    """`custom_start`/`custom_end` (both optional, both must be given
    together): overrides `period`'s own start/end-date resolution with an
    exact calendar window instead — added for Nuvos Monthly Report
    (2026-09), which needs a SPECIFIC calendar month's return (e.g.
    "August 2026"), not `period="1mo"`'s rolling "30ish days back from
    right now" window. Every existing caller (the live /portfolio-chart
    route, Wrapped's `_real_ytd_return`) passes neither and is completely
    unaffected — this only activates when both are explicitly supplied.
    When `custom_end` is before today (a closed historical month), the
    real-time end-price overlay below is also skipped — overwriting a
    closed month's real closing value with TODAY's live quote would be
    wrong, not just imprecise."""
    if not positions:
        return {"history": []}

    # Each entry in `positions` is an individual lot — the same ticker can
    # repeat (bought at different dates). Everything below tracks per-lot
    # purchase dates/costs instead of collapsing into ticker-keyed dicts,
    # which previously kept only the last lot's shares/date per ticker and
    # silently undercounted total shares whenever a ticker had more than one.
    tickers = list(dict.fromkeys(p.ticker.upper() for p in positions))
    # ^GSPC (no-dividend index) preferred over SPY — fetched alongside the
    # portfolio tickers in the same window so the S&P 500 comparison is real
    # data computed over the exact same period, not a separately-fetched number.
    fetch_tickers = list(dict.fromkeys(tickers + ["^GSPC", "SPY"]))

    today = _dt.now()
    today_ts = int(today.timestamp())
    # end_ts is what the chart-window FETCH actually uses; today_ts (real
    # "now") stays the reference for purchase-date inference below,
    # regardless of custom_end — inferring when a lot was bought from its
    # avg_price should always scan price history up to the real present.
    end_ts = int(custom_end.timestamp()) if custom_end else today_ts

    # Pre-fetch 5y to infer purchase dates from avg_price before deciding chart range
    lot_purchase_date: list[_Opt[str]] = [p.purchase_date for p in positions]
    if any(lot_purchase_date[i] is None and positions[i].avg_price for i in range(len(positions))):
        start_inf = int((today - _td(days=1835)).timestamp())
        close_inf, _ = _build_close_df(tickers, start_inf, today_ts, interval="1d")
        for i, p in enumerate(positions):
            t = p.ticker.upper()
            if lot_purchase_date[i] is None and p.avg_price and p.avg_price > 0 and t in close_inf.columns:
                inferred = _infer_purchase_date(t, p.avg_price, close_inf)
                if inferred:
                    lot_purchase_date[i] = inferred

    # Use direct Yahoo Finance API — same as getPrices (guaranteed to work)
    if period in ("1d", "5d"):
        range_str = "2d" if period == "1d" else "5d"
        close = _build_close_df_range(fetch_tickers, range_str, interval="1h")
        intraday = True
    elif period == "since_purchase":
        dated = [d for d in lot_purchase_date if d]
        if not dated:
            return {"history": []}
        oldest_str = min(dated)
        try:
            oldest_dt = _dt.fromisoformat(oldest_str)
            days_held = (today - oldest_dt).days
            interval = "1wk" if days_held > 1800 else "1d"
        except Exception:
            interval = "1d"
        start_ts = int(_dt.fromisoformat(oldest_str).timestamp())
        close, rt_prices = _build_close_df(fetch_tickers, start_ts, today_ts, interval=interval)
        intraday = False
    else:
        # Was a padded day-count per period (e.g. 35 days for "1mo") instead
        # of a real calendar month/year — `close.iloc[0]` (the padded
        # fetch's first row) became the period's start reference, landing
        # several real calendar days before the period actually began.
        # Confirmed live (2026-08-18) against Google Finance's own S&P 500
        # numbers: real 1mo was +3.85% (from exactly Jul 17), this endpoint
        # showed +3.06% (from the padded Jul 13) — a real gap during a week
        # the market moved sharply, not rounding noise. Same fix as
        # _compute_portfolio_returns's PERIODS cutoff, applied here too
        # since this endpoint has its own separate fetch-window logic.
        from dateutil.relativedelta import relativedelta
        PERIOD_RELATIVEDELTA = {
            "1mo": relativedelta(months=1), "3mo": relativedelta(months=3), "6mo": relativedelta(months=6),
            "1y": relativedelta(years=1), "3y": relativedelta(years=3), "5y": relativedelta(years=5),
        }
        PERIOD_INTERVAL: dict[str, str] = {"3y": "1wk", "5y": "1wk", "max": "1mo"}
        interval = PERIOD_INTERVAL.get(period, "1d")
        if custom_start is not None:
            start_ts = int(custom_start.timestamp())
        elif period == "ytd":
            start_ts = int(_dt(today.year, 1, 1).timestamp())
        elif period == "max":
            start_ts = int(_dt(1993, 1, 1).timestamp())
        elif period in PERIOD_RELATIVEDELTA:
            start_ts = int((today - PERIOD_RELATIVEDELTA[period]).timestamp())
        else:
            start_ts = int((today - _td(days=370)).timestamp())
        close, rt_prices = _build_close_df(fetch_tickers, start_ts, end_ts, interval=interval)
        intraday = False

    if close is None or close.empty:
        return {"history": []}

    if not any(t in close.columns for t in tickers):
        return {"history": []}

    # For 1D: keep ONLY today's real session — never silently substitute a
    # different day's data. This used to fall back to whatever the last
    # available trading day was (`elif len(close) > 0: last_day = ...`)
    # whenever today's own bars weren't in the fetch yet, which is the
    # common case on a Monday (today's Monday bars not posted yet at the
    # time the user checks, but Friday's full session is right there in the
    # same "2d" range fetch) — that silently plotted FRIDAY's real intraday
    # swings under TODAY's time-of-day x-axis labels (13:30-20:00 UTC),
    # while the separate /portfolio-returns endpoint correctly showed
    # +0.00%/+$0 for today, producing the exact contradiction Diego
    # reported (a chart with real movement next to 0% stat badges) — "esto
    # solo se ve así los lunes", confirmed 2026-08-18. An honest empty
    # history (the frontend already renders "Sin datos históricos para
    # este período" for this) is correct here, never a stale day mislabeled
    # as today.
    if period == "1d":
        today_str = today.strftime("%Y-%m-%d")
        mask = [str(idx)[:10] == today_str for idx in close.index]
        close = close.iloc[[i for i, m in enumerate(mask) if m]] if any(mask) else close.iloc[0:0]

    if close.empty or len(close) < 2:
        return {"history": []}

    # Build portfolio value time series — each LOT only counts from its own
    # purchase date, so two lots of the same ticker bought months apart
    # correctly phase in their shares at different points on the chart.
    fmt = "%Y-%m-%d %H:%M" if intraday else "%Y-%m-%d"
    lot_purchase_ts: list[_Opt["_pd.Timestamp"]] = [
        _pd.Timestamp(d) if d else None for d in lot_purchase_date
    ]
    history: list[dict] = []
    for idx, row in close.iterrows():
        val = 0.0
        for i, p in enumerate(positions):
            t = p.ticker.upper()
            if t not in close.columns:
                continue
            ts = lot_purchase_ts[i]
            if ts is not None and idx < ts:
                continue
            val += p.shares * _safe_price(row, t)
        if val > 0:
            try:
                date_str = idx.strftime(fmt)
            except Exception:
                date_str = str(idx)[:16]
            history.append({"date": date_str, "value": round(val, 2)})

    if len(history) < 2:
        return {"history": []}

    # For non-intraday charts, replace the last data point with real-time prices so the
    # chart always ends at the current price (adjclose from daily bars lags one session).
    # Skipped entirely for a CLOSED historical window (custom_end in the
    # past, e.g. Monthly Report viewing August after September started) —
    # overwriting that month's real closing value with today's live quote
    # would silently corrupt an otherwise-immutable historical number.
    is_closed_historical_window = custom_end is not None and custom_end < today
    if not intraday and rt_prices and not is_closed_historical_window:
        last_idx = close.index[-1] if not close.empty else _pd.Timestamp.now()
        rt_end_val = sum(
            p.shares * rt_prices[p.ticker.upper()]
            for i, p in enumerate(positions)
            if p.ticker.upper() in rt_prices
            and (lot_purchase_ts[i] is None or last_idx >= lot_purchase_ts[i])
        )
        if rt_end_val > 0:
            history[-1]["value"] = round(rt_end_val, 2)

    start_val = history[0]["value"]
    end_val   = history[-1]["value"]

    if period == "since_purchase":
        # Base = what you actually paid across all lots
        total_cost = sum(p.shares * p.avg_price for p in positions if p.avg_price and p.avg_price > 0)
        base = total_cost if total_cost > 0 else start_val
    else:
        # For other periods: base = start_val + cost of lots bought mid-period.
        # history[0] only includes lots held at period start, so mid-period
        # purchases aren't in the denominator — we add their cost to fix this.
        first_chart_ts = close.index[0] if len(close) > 0 else None
        extra_cost = 0.0
        if first_chart_ts is not None:
            for i, p in enumerate(positions):
                ts = lot_purchase_ts[i]
                if ts is not None and ts > first_chart_ts and p.avg_price:
                    extra_cost += p.shares * p.avg_price
        base = (start_val + extra_cost) if (start_val + extra_cost) > 0 else start_val

    for h in history:
        h["pct"] = round((h["value"] - base) / base * 100, 4) if base > 0 else 0.0

    period_pct    = round((end_val - base) / base * 100, 2) if base > 0 else 0.0
    period_amount = round(end_val - base, 2)

    # S&P 500 return over the exact same window, from the same fetch — real
    # data every time, never a placeholder or a separately-fetched number.
    #
    # For a fixed calendar period (YTD/1Y/6M/3M/1M/...), this is the REAL
    # index return over that window — the same, objective, externally-
    # verifiable number for every user (confirmed live 2026-08-18: real
    # YTD was 12.93%). A per-lot phased version was tried here briefly to
    # match how the portfolio side's own `base` phases in mid-period
    # purchases, but that answers a different question ("how would MY
    # contributions have done in the S&P 500") and silently produced a
    # lower, portfolio-specific number (8.73%) instead of the real index
    # return — wrong for a period whose whole point is a fixed calendar
    # window. Phasing stays correct ONLY for "since_purchase", which has
    # no fixed calendar meaning to begin with (see below).
    spy_pct = None
    _bench = "^GSPC" if "^GSPC" in close.columns else ("SPY" if "SPY" in close.columns else None)
    if _bench and not close.empty:
        if period == "since_purchase":
            bench_lots: list[tuple[float, "_pd.Timestamp"]] = []
            for i, p in enumerate(positions):
                ts = lot_purchase_ts[i]
                if ts is not None and p.avg_price and p.avg_price > 0:
                    bench_lots.append((p.shares * p.avg_price, ts))
            spy_end = rt_prices.get(_bench) if (not intraday and rt_prices and _bench in rt_prices) else _safe_price(close.iloc[-1], _bench)
            total_bench_cost = sum(c for c, _ in bench_lots)
            if spy_end and spy_end > 0 and total_bench_cost > 0:
                spy_equiv_value = _phased_bench_value(bench_lots, _bench, close, spy_end)
                if spy_equiv_value is not None:
                    spy_pct = round((spy_equiv_value - total_bench_cost) / total_bench_cost * 100, 2)
        else:
            spy_start = _safe_price(close.iloc[0], _bench)
            spy_end = rt_prices.get(_bench) if (not intraday and rt_prices and _bench in rt_prices and not is_closed_historical_window) else _safe_price(close.iloc[-1], _bench)
            if spy_start and spy_start > 0 and spy_end and spy_end > 0:
                spy_pct = round((spy_end - spy_start) / spy_start * 100, 2)

    return {
        "history": history,
        "period_pct": period_pct,
        "period_amount": period_amount,
        **({"spy_pct": spy_pct} if spy_pct is not None else {}),
        "inferred_dates": {
            (p.id or f"{p.ticker.upper()}:{i}"): lot_purchase_date[i]
            for i, p in enumerate(positions) if lot_purchase_date[i] and not p.purchase_date
        },
    }


@router.post("/portfolio-chart")
@limiter.limit("30/minute")
async def get_portfolio_chart(
    request: Request,
    body: _PortfolioChartRequest,
    user_id: str = Depends(get_current_user_id),
):
    if body.period in _PREMIUM_RETURN_PERIODS:
        from app.api.routes.chat import _is_premium
        if not _is_premium(_get_user_profile(user_id)):
            raise HTTPException(
                status_code=403,
                detail={"code": "limit_reached", "message": "Este rango de fechas es exclusivo de Premium."}
            )
    data = await asyncio.to_thread(_compute_portfolio_chart, body.positions, body.period)
    return data


_QUOTE_DETAILS_TTL = 120  # 2 min cache


def _fetch_quote_light(symbol: str) -> dict | None:
    """Per-ticker quoteSummary with only market-data modules — works from cloud IPs."""
    modules = "price,summaryDetail,calendarEvents"
    crumb = _get_yf_crumb()
    params: dict[str, str] = {"modules": modules, "corsDomain": "finance.yahoo.com"}
    if crumb:
        params["crumb"] = crumb
    for host in ("query2", "query1"):
        try:
            r = _YF_SESSION.get(
                f"https://{host}.finance.yahoo.com/v10/finance/quoteSummary/{symbol.replace('.', '-')}",
                params=params,
                timeout=10,
            )
            if r.status_code == 200:
                data = r.json().get("quoteSummary", {}).get("result", [])
                if data:
                    return data[0]
            elif r.status_code in (401, 403):
                global _yf_crumb
                _yf_crumb = None
        except Exception:
            pass
    return None


def _parse_quote_light(qs: dict) -> dict:
    """Extract quote detail fields from a lightweight quoteSummary result."""
    def _r(obj, key):
        v = (obj or {}).get(key)
        return v.get("raw") if isinstance(v, dict) else v

    price_m   = qs.get("price") or {}
    summary_m = qs.get("summaryDetail") or {}
    cal_m     = qs.get("calendarEvents") or {}

    reg_price = _r(price_m, "regularMarketPrice")
    chg_abs   = _r(price_m, "regularMarketChange")
    # quoteSummary returns change percent as decimal fraction (e.g. -0.0028 = -0.28%)
    chg_frac  = _r(price_m, "regularMarketChangePercent")
    volume    = _r(price_m, "regularMarketVolume")
    mkt_cap   = _r(price_m, "marketCap")
    mstate    = (price_m.get("marketState") or "").upper()

    wk52hi = _r(summary_m, "fiftyTwoWeekHigh")
    wk52lo = _r(summary_m, "fiftyTwoWeekLow")
    w52_pct = None
    if reg_price and wk52lo and float(wk52lo) > 0:
        w52_pct = round((float(reg_price) - float(wk52lo)) / float(wk52lo) * 100, 2)

    pe = _r(summary_m, "trailingPE") or _r(summary_m, "forwardPE")

    # Earnings date from calendarEvents
    earnings_date = None
    earnings_list = (cal_m.get("earnings") or {}).get("earningsDate") or []
    if earnings_list:
        ed = earnings_list[0]
        if isinstance(ed, dict):
            earnings_date = ed.get("fmt")
        elif isinstance(ed, (int, float)):
            try:
                from datetime import datetime, timezone
                earnings_date = datetime.fromtimestamp(float(ed), tz=timezone.utc).strftime("%Y-%m-%d")
            except Exception:
                pass

    # Pre/post-market
    ext_price, ext_pct_frac, ext_label = None, None, None
    if mstate in ("PRE", "PREPRE"):
        ext_price    = _r(price_m, "preMarketPrice")
        ext_pct_frac = _r(price_m, "preMarketChangePercent")
        ext_label    = "Pre"
    elif mstate in ("POST", "POSTPOST", "CLOSED"):
        ext_price    = _r(price_m, "postMarketPrice")
        ext_pct_frac = _r(price_m, "postMarketChangePercent")
        ext_label    = "Post"

    ext_price_f = round(float(ext_price), 4) if ext_price else None
    ext_change  = round(float(ext_price_f) - float(reg_price), 4) if (ext_price_f and reg_price) else None

    return {
        "price":       round(float(reg_price), 4) if reg_price else None,
        "change":      round(float(chg_abs), 4) if chg_abs is not None else None,
        "changePct":   round(float(chg_frac) * 100, 2) if chg_frac is not None else None,
        "volume":      volume,
        "marketCap":   mkt_cap,
        "pe":          pe,
        "week52Low":   wk52lo,
        "week52High":  wk52hi,
        "week52Pct":   w52_pct,
        "earningsDate": earnings_date,
        "extPrice":    ext_price_f,
        "extPct":      round(float(ext_pct_frac) * 100, 2) if ext_pct_frac else None,
        "extChange":   ext_change,
        "extLabel":    ext_label,
        "marketState": mstate,
        "companyName": price_m.get("shortName") or price_m.get("longName"),
        "currency":    price_m.get("currency") or "USD",
    }


def _fetch_quote_details(tickers: list[str]) -> dict[str, dict]:
    """Batch-fetch extended quote data using quoteSummary v10 (works from cloud IPs).

    Yahoo Finance v7 /quote is blocked from datacenter IPs (Railway, AWS, etc.).
    quoteSummary v10 with crumb auth is the same API used for financial statements
    and is reliably accessible from server environments.
    """
    if not tickers:
        return {}

    missing = []
    cached: dict[str, dict] = {}
    for t in tickers:
        hit = cache_get(f"qdetailv2:{t}")
        if hit:
            cached[t] = hit
        else:
            missing.append(t)

    if not missing:
        return cached

    results: dict[str, dict] = dict(cached)

    from concurrent.futures import as_completed
    futures = {_MARKET_POOL.submit(_fetch_quote_light, t): t for t in missing}
    for fut in as_completed(futures):
        sym = futures[fut]
        try:
            qs = fut.result()
            if qs:
                entry = _parse_quote_light(qs)
                results[sym] = entry
                cache_set(f"qdetailv2:{sym}", entry, ttl=_QUOTE_DETAILS_TTL)
            else:
                results[sym] = {}
        except Exception:
            results[sym] = {}

    return results


@router.get("/quote-details")
@limiter.limit("30/minute")
async def get_quote_details(
    request: Request,
    symbols: str = "",
    user_id: str = Depends(get_current_user_id),
):
    """Extended quote data: volume, market cap, P/E, 52-week range, earnings date."""
    # Was hard-capped at 30 with no relation to any real constraint (no
    # external batch-API limit here — each ticker is fetched individually
    # via _MARKET_POOL) — tickers past position 30 in a watchlist/portfolio
    # simply never got volume/market-cap/P-E/52-week data, silently, with no
    # error. Premium watchlists have no size cap (see watchlist.py's
    # FREE_LIMIT, premium-only), so this was cutting off exactly the users
    # paying for a bigger watchlist. Raised to a generous ceiling that's
    # still a real bound (protects _MARKET_POOL from a truly pathological
    # request) rather than removing the cap outright.
    tickers = [s.strip().upper() for s in symbols.split(",") if s.strip()][:150]
    if not tickers:
        return {}
    data = await asyncio.to_thread(_fetch_quote_details, tickers)
    return data


@router.get("/ws-token")
async def get_ws_token(user_id: str = Depends(get_current_user_id)):
    """Returns the Finnhub WebSocket token so the frontend can connect without
    exposing the key in client-side env vars."""
    if not _FINNHUB_KEY:
        return {"token": None}
    return {"token": _FINNHUB_KEY}


# ─── Stock Detail ──────────────────────────────────────────────────────────────

_DETAIL_TTL = 1800  # 30 min


def _fmt_number(v) -> float | None:
    try:
        f = float(v)
        return None if (f != f) else round(f, 4)  # NaN check
    except Exception:
        return None


def _pb_ratio_guarded(info: dict) -> float | None:
    """P/B is economically meaningless when book value isn't positive (e.g. MSCI's
    negative book equity) — a negative ratio isn't a 'cheap' stock, it's undefined.
    Only null it out when bookValue is confirmed <= 0; if bookValue itself is
    missing/unparseable we can't verify the sign, so fall back to the raw value."""
    book_value = info.get("bookValue")
    try:
        bv = float(book_value)
    except (TypeError, ValueError):
        return _fmt_number(info.get("priceToBook"))
    if bv <= 0:
        return None
    return _fmt_number(info.get("priceToBook"))


def _de_ratio_guarded(info: dict) -> float | None:
    """Debt/Equity is economically meaningless when book value isn't positive
    (e.g. YUM/PM's negative book equity from aggressive buybacks) — a negative
    ratio there isn't low leverage, it's undefined. Same sign-check source
    (bookValue) and same fallback discipline as _pb_ratio_guarded: only null it
    out when bookValue is confirmed <= 0; if bookValue itself is missing/
    unparseable we can't verify the sign, so fall back to the raw value rather
    than assume either sign (Fase 13B)."""
    book_value = info.get("bookValue")
    try:
        bv = float(book_value)
    except (TypeError, ValueError):
        return _fmt_number(info.get("debtToEquity"))
    if bv <= 0:
        return None
    return _fmt_number(info.get("debtToEquity"))


def _fmp_analyst(symbol: str) -> dict:
    """Analyst recommendations + price targets from FMP."""
    try:
        rt = _requests.get(
            f"{_FMP_BASE}/v3/price-target-consensus/{symbol}",
            params={"apikey": _FMP_KEY},
            timeout=5,
        )
        pt = (rt.json() or [{}])[0] if rt.status_code == 200 else {}

        rr = _requests.get(
            f"{_FMP_BASE}/v3/analyst-stock-recommendations/{symbol}",
            params={"limit": 10, "apikey": _FMP_KEY},
            timeout=5,
        )
        recs = rr.json() if rr.status_code == 200 else []

        ratings = {"strong_buy": 0, "buy": 0, "hold": 0, "sell": 0, "strong_sell": 0}
        for rec in recs:
            sb = int(rec.get("analystRatingsStrongBuy") or 0)
            b  = int(rec.get("analystRatingsBuy") or 0)
            h  = int(rec.get("analystRatingsHold") or 0)
            ss = int(rec.get("analystRatingsStrongSell") or 0)
            s  = int(rec.get("analystRatingsSell") or 0)
            ratings["strong_buy"]  += sb
            ratings["buy"]         += b
            ratings["hold"]        += h
            ratings["sell"]        += s
            ratings["strong_sell"] += ss
            break  # only most recent period

        return {
            "ratings": ratings,
            "target_mean":  _fmt_number(pt.get("targetConsensus")),
            "target_high":  _fmt_number(pt.get("targetHigh")),
            "target_low":   _fmt_number(pt.get("targetLow")),
        }
    except Exception:
        return {}


# ── Finnhub helpers ───────────────────────────────────────────────────────────

def _finnhub_analyst(symbol: str) -> dict:
    """Analyst recommendations + EPS surprises from Finnhub."""
    if not _FINNHUB_KEY:
        return {}
    headers = {"X-Finnhub-Token": _FINNHUB_KEY}
    try:
        # Recommendations
        rr = _requests.get(
            f"{_FINNHUB_BASE}/stock/recommendation",
            params={"symbol": symbol},
            headers=headers,
            timeout=5,
        )
        recs = rr.json() if rr.status_code == 200 else []
        ratings = {"strong_buy": 0, "buy": 0, "hold": 0, "sell": 0, "strong_sell": 0}
        if recs:
            latest = recs[0]
            ratings["strong_buy"]  = int(latest.get("strongBuy", 0))
            ratings["buy"]         = int(latest.get("buy", 0))
            ratings["hold"]        = int(latest.get("hold", 0))
            ratings["sell"]        = int(latest.get("sell", 0))
            ratings["strong_sell"] = int(latest.get("strongSell", 0))

        # Price target
        ptr = _requests.get(
            f"{_FINNHUB_BASE}/stock/price-target",
            params={"symbol": symbol},
            headers=headers,
            timeout=5,
        )
        pt = ptr.json() if ptr.status_code == 200 else {}

        # EPS surprises
        esr = _requests.get(
            f"{_FINNHUB_BASE}/stock/earnings",
            params={"symbol": symbol, "limit": 8},
            headers=headers,
            timeout=5,
        )
        surprises_raw = esr.json() if esr.status_code == 200 else []
        surprises = [
            {
                "period":     s.get("period", ""),
                "actual":     _fmt_number(s.get("actual")),
                "estimate":   _fmt_number(s.get("estimate")),
                "surprise":   _fmt_number(s.get("surprise")),
                "surprise_pct": _fmt_number(s.get("surprisePercent")),
            }
            for s in surprises_raw[:8]
        ]

        return {
            "ratings":     ratings,
            "target_mean": _fmt_number(pt.get("targetMean")),
            "target_high": _fmt_number(pt.get("targetHigh")),
            "target_low":  _fmt_number(pt.get("targetLow")),
            "n_analysts":  int(pt.get("targetNumberAnalysts", 0)),
            "eps_surprises": surprises,
        }
    except Exception:
        return {}


def _finnhub_insiders(symbol: str) -> list[dict]:
    if not _FINNHUB_KEY:
        return []
    try:
        r = _requests.get(
            f"{_FINNHUB_BASE}/stock/insider-transactions",
            params={"symbol": symbol},
            headers={"X-Finnhub-Token": _FINNHUB_KEY},
            timeout=5,
        )
        data = (r.json() or {}).get("data", []) if r.status_code == 200 else []
        result = []
        for tx in sorted(data, key=lambda x: x.get("transactionDate", ""), reverse=True)[:15]:
            result.append({
                "name":        tx.get("name", ""),
                "title":       tx.get("officerTitle", ""),
                "transaction": tx.get("transactionCode", ""),
                "shares":      int(tx.get("share", 0) or 0),
                "value":       _fmt_number(tx.get("value")),
                "price":       _fmt_number(tx.get("transactionPrice")),
                "date":        tx.get("transactionDate", ""),
            })
        return result
    except Exception:
        return []


# ── Yahoo Finance quoteSummary (direct HTTP — more reliable than yfinance lib) ─

def _yf_quote_summary(symbol: str) -> dict:
    """Call YF v10 quoteSummary directly with browser headers + crumb auth."""
    modules = ",".join([
        "price", "summaryProfile", "summaryDetail",
        "financialData", "defaultKeyStatistics",
        "incomeStatementHistory", "incomeStatementHistoryQuarterly",
        "balanceSheetHistory", "balanceSheetHistoryQuarterly",
        "cashflowStatementHistory", "cashflowStatementHistoryQuarterly",
        "recommendationTrend", "earningsTrend", "earningsHistory",
    ])
    crumb = _get_yf_crumb()
    params: dict = {"modules": modules, "corsDomain": "finance.yahoo.com"}
    if crumb:
        params["crumb"] = crumb
    for host in ("query2", "query1"):
        try:
            r = _YF_SESSION.get(
                f"https://{host}.finance.yahoo.com/v10/finance/quoteSummary/{symbol}",
                params=params,
                timeout=14,
            )
            if r.status_code == 200:
                data = r.json().get("quoteSummary", {}).get("result", [])
                if data:
                    return data[0]
            elif r.status_code in (401, 403):
                # Crumb likely expired — force refresh next call
                global _yf_crumb
                _yf_crumb = None
        except Exception:
            pass
    return {}


def _qs_raw(obj: dict | None, key: str):
    if not obj:
        return None
    v = obj.get(key)
    if isinstance(v, dict):
        return v.get("raw")
    return v


# ── Main detail fetcher ───────────────────────────────────────────────────────

def _fetch_stock_detail(symbol: str) -> dict:
    symbol = _yf_symbol(symbol)
    cache_key = f"detail2:{symbol}"
    cached = cache_get(cache_key)
    # Discard stale cache entries where name wasn't resolved (empty data bug).
    # Name lives under profile.name, not top-level — fixed a bug where this
    # check always read None and the cache was never actually reused, meaning
    # every request re-hit yfinance live even during its frequent rate-limits.
    _cached_name = (cached or {}).get("profile", {}).get("name") if cached else None
    if cached and _cached_name and _cached_name != symbol:
        return cached

    t = yf.Ticker(symbol)
    _qs: dict = {}  # quoteSummary — fetched lazily, at most once

    # t.info is the most common failure point (Yahoo Finance rate limits)
    # Wrap it so we never throw a 500 — fall back to quoteSummary instead.
    try:
        info = t.info or {}
    except Exception:
        info = {}

    # If yfinance returned empty/minimal info, use quoteSummary for profile data
    if not info.get("shortName") and not info.get("longName"):
        _qs = _yf_quote_summary(symbol)
        if _qs:
            _p   = _qs.get("price") or {}
            _sd  = _qs.get("summaryDetail") or {}
            _sp  = _qs.get("summaryProfile") or {}
            _fd  = _qs.get("financialData") or {}
            _ks  = _qs.get("defaultKeyStatistics") or {}
            def _rv(d, k):
                v = d.get(k)
                return v.get("raw") if isinstance(v, dict) else v
            info = {
                "shortName":                     _p.get("shortName") or _p.get("longName") or symbol,
                "longName":                       _p.get("longName"),
                "sector":                         _sp.get("sector"),
                "industry":                       _sp.get("industry"),
                "longBusinessSummary":            _sp.get("longBusinessSummary"),
                "fullTimeEmployees":              _sp.get("fullTimeEmployees"),
                "website":                        _sp.get("website"),
                "country":                        _sp.get("country"),
                "city":                           _sp.get("city"),
                "exchange":                       _p.get("exchange"),
                "currentPrice":                   _rv(_p, "regularMarketPrice"),
                "regularMarketPrice":             _rv(_p, "regularMarketPrice"),
                "regularMarketPreviousClose":     _rv(_p, "regularMarketPreviousClose"),
                "regularMarketOpen":              _rv(_p, "regularMarketOpen"),
                "regularMarketDayHigh":           _rv(_p, "regularMarketDayHigh"),
                "regularMarketDayLow":            _rv(_p, "regularMarketDayLow"),
                "regularMarketVolume":            _rv(_p, "regularMarketVolume"),
                "marketCap":                      _rv(_p, "marketCap"),
                "enterpriseValue":                _rv(_ks, "enterpriseValue"),
                "trailingPE":                     _rv(_sd, "trailingPE"),
                "forwardPE":                      _rv(_sd, "forwardPE"),
                "pegRatio":                       _rv(_ks, "pegRatio"),
                "priceToSalesTrailing12Months":   _rv(_sd, "priceToSalesTrailing12Months"),
                "priceToBook":                    _rv(_ks, "priceToBook"),
                "enterpriseToEbitda":             _rv(_ks, "enterpriseToEbitda"),
                "enterpriseToRevenue":            _rv(_ks, "enterpriseToRevenue"),
                "trailingEps":                    _rv(_ks, "trailingEps"),
                "forwardEps":                     _rv(_ks, "forwardEps"),
                "bookValue":                      _rv(_ks, "bookValue"),
                "dividendYield":                  _rv(_sd, "dividendYield"),
                "dividendRate":                   _rv(_sd, "dividendRate"),
                "payoutRatio":                    _rv(_sd, "payoutRatio"),
                "beta":                           _rv(_ks, "beta"),
                "fiftyTwoWeekHigh":               _rv(_sd, "fiftyTwoWeekHigh"),
                "fiftyTwoWeekLow":                _rv(_sd, "fiftyTwoWeekLow"),
                "fiftyDayAverage":                _rv(_sd, "fiftyDayAverage"),
                "twoHundredDayAverage":           _rv(_sd, "twoHundredDayAverage"),
                "averageVolume":                  _rv(_sd, "averageVolume"),
                "averageVolume10days":            _rv(_sd, "averageVolume10days"),
                "floatShares":                    _rv(_ks, "floatShares"),
                "sharesOutstanding":              _rv(_ks, "sharesOutstanding"),
                "shortRatio":                     _rv(_ks, "shortRatio"),
                "shortPercentOfFloat":            _rv(_ks, "shortPercentOfFloat"),
                "targetMeanPrice":                _rv(_fd, "targetMeanPrice"),
                "targetLowPrice":                 _rv(_fd, "targetLowPrice"),
                "targetHighPrice":                _rv(_fd, "targetHighPrice"),
                "recommendationKey":              _fd.get("recommendationKey"),
                "numberOfAnalystOpinions":        _rv(_fd, "numberOfAnalystOpinions"),
                "revenueGrowth":                  _rv(_fd, "revenueGrowth"),
                "earningsGrowth":                 _rv(_fd, "earningsGrowth"),
                "profitMargins":                  _rv(_fd, "profitMargins"),
                "grossMargins":                   _rv(_fd, "grossMargins"),
                "operatingMargins":               _rv(_fd, "operatingMargins"),
                "ebitdaMargins":                  _rv(_fd, "ebitdaMargins"),
                "returnOnAssets":                 _rv(_fd, "returnOnAssets"),
                "returnOnEquity":                 _rv(_fd, "returnOnEquity"),
                "debtToEquity":                   _rv(_fd, "debtToEquity"),
                "currentRatio":                   _rv(_fd, "currentRatio"),
                "quickRatio":                     _rv(_fd, "quickRatio"),
                "totalCash":                      _rv(_fd, "totalCash"),
                "totalDebt":                      _rv(_fd, "totalDebt"),
                "freeCashflow":                   _rv(_fd, "freeCashflow"),
                "operatingCashflow":              _rv(_fd, "operatingCashflow"),
                "totalRevenue":                   _rv(_fd, "totalRevenue"),
                "ebitda":                         _rv(_fd, "ebitda"),
            }

    # ── Profile ──────────────────────────────────────────────────────────────
    profile = {
        "name":            info.get("shortName") or info.get("longName") or symbol,
        "sector":          info.get("sector"),
        "industry":        info.get("industry"),
        "description":     info.get("longBusinessSummary"),
        "employees":       info.get("fullTimeEmployees"),
        "website":         info.get("website"),
        "country":         info.get("country"),
        "city":            info.get("city"),
        "exchange":        info.get("exchange") or info.get("fullExchangeName"),
        "quote_type":      info.get("quoteType"),
        "market_cap":      _fmt_number(info.get("marketCap")),
        "enterprise_value":_fmt_number(info.get("enterpriseValue")),
        "current_price":   _fmt_number(info.get("currentPrice") or info.get("regularMarketPrice")),
        "open":            _fmt_number(info.get("regularMarketOpen") or info.get("open")),
        "day_high":        _fmt_number(info.get("dayHigh") or info.get("regularMarketDayHigh")),
        "day_low":         _fmt_number(info.get("dayLow") or info.get("regularMarketDayLow")),
        "prev_close":      _fmt_number(info.get("regularMarketPreviousClose") or info.get("previousClose")),
        "volume":          _fmt_number(info.get("regularMarketVolume") or info.get("volume")),
        "currency":        info.get("currency", "USD"),
        "pe_ratio":        _fmt_number(info.get("trailingPE")),
        "forward_pe":      _fmt_number(info.get("forwardPE")),
        "peg_ratio":       _fmt_number(info.get("pegRatio")),
        "ps_ratio":        _fmt_number(info.get("priceToSalesTrailing12Months")),
        "pb_ratio":        _pb_ratio_guarded(info),
        "ev_to_ebitda":    _fmt_number(info.get("enterpriseToEbitda")),
        "ev_to_revenue":   _fmt_number(info.get("enterpriseToRevenue")),
        "eps":             _fmt_number(info.get("trailingEps")),
        "forward_eps":     _fmt_number(info.get("forwardEps")),
        "book_value":      _fmt_number(info.get("bookValue")),
        "dividend_yield":  _fmt_number((info.get("dividendYield") or 0) * 100),
        "dividend_rate":   _fmt_number(info.get("dividendRate")),
        "ex_dividend_date":str(info.get("exDividendDate") or ""),
        "payout_ratio":    _fmt_number((info.get("payoutRatio") or 0) * 100),
        "beta":            _fmt_number(info.get("beta")),
        "week_52_high":    _fmt_number(info.get("fiftyTwoWeekHigh")),
        "week_52_low":     _fmt_number(info.get("fiftyTwoWeekLow")),
        "sma_50":          _fmt_number(info.get("fiftyDayAverage")),
        "sma_200":         _fmt_number(info.get("twoHundredDayAverage")),
        "avg_volume":      _fmt_number(info.get("averageVolume")),
        "avg_volume_10d":  _fmt_number(info.get("averageVolume10days")),
        "float_shares":    _fmt_number(info.get("floatShares")),
        "shares_outstanding": _fmt_number(info.get("sharesOutstanding")),
        "short_ratio":     _fmt_number(info.get("shortRatio")),
        "short_pct_float": _fmt_number((info.get("shortPercentOfFloat") or 0) * 100),
        "target_mean":     _fmt_number(info.get("targetMeanPrice")),
        "target_low":      _fmt_number(info.get("targetLowPrice")),
        "target_high":     _fmt_number(info.get("targetHighPrice")),
        "recommendation":  info.get("recommendationKey"),
        "number_of_analysts": info.get("numberOfAnalystOpinions"),
        "revenue_growth":  _fmt_number((info.get("revenueGrowth") or 0) * 100),
        "earnings_growth": _fmt_number((info.get("earningsGrowth") or 0) * 100),
        "revenue_quarterly_growth": _fmt_number((info.get("revenueQuarterlyGrowth") or 0) * 100),
        "profit_margins":  _fmt_number((info.get("profitMargins") or 0) * 100),
        "gross_margins":   _fmt_number((info.get("grossMargins") or 0) * 100),
        "operating_margins": _fmt_number((info.get("operatingMargins") or 0) * 100),
        "ebitda_margins":  _fmt_number((info.get("ebitdaMargins") or 0) * 100),
        "return_on_assets": _fmt_number((info.get("returnOnAssets") or 0) * 100),
        "return_on_equity": _fmt_number((info.get("returnOnEquity") or 0) * 100),
        "debt_to_equity":  _de_ratio_guarded(info),
        "current_ratio":   _fmt_number(info.get("currentRatio")),
        "quick_ratio":     _fmt_number(info.get("quickRatio")),
        "total_cash":      _fmt_number(info.get("totalCash")),
        "total_debt":      _fmt_number(info.get("totalDebt")),
        "free_cashflow":   _fmt_number(info.get("freeCashflow")),
        "operating_cashflow": _fmt_number(info.get("operatingCashflow")),
        "revenue_ttm":     _fmt_number(info.get("totalRevenue")),
        "ebitda_ttm":      _fmt_number(info.get("ebitda")),
    }

    # Finnhub as primary source for ROE / net margin — yfinance's returnOnEquity
    # and profitMargins go stale or blank whenever Yahoo rate-limits (frequent),
    # silently showing 0% instead of a real number. Finnhub's TTM metrics are
    # already percentage-scale, matching this field's expected format.
    if _FINNHUB_KEY:
        try:
            from app.core.finnhub import fh_metrics as _fh_metrics
            _fhm = _fh_metrics(symbol)
            if _fhm.get("netProfitMarginTTM") is not None:
                profile["profit_margins"] = _fmt_number(_fhm.get("netProfitMarginTTM"))
            if _fhm.get("roeTTM") is not None:
                profile["return_on_equity"] = _fmt_number(_fhm.get("roeTTM"))
        except Exception:
            pass

    # ── Financial Statements ─────────────────────────────────────────────────
    # Delegates to financial_data_service's provider chain (Fiscal.ai → FMP →
    # yfinance, tried per-call with automatic fallback) instead of a bespoke
    # fetch here that leaned on yfinance for quarterly data unconditionally
    # and had no fallback beyond it — yfinance rate-limits constantly, and
    # this is the same resilient pipeline that already powers the Financieros
    # tab via /financials, so both surfaces now share one source of truth.
    from app.services.financial_data_service import get_financials as _get_rich_financials
    _fin = _get_rich_financials(symbol, limit=5)
    income_annual  = _fin["incomeStatement"]["annual"]
    balance_annual = _fin["balanceSheet"]["annual"]
    financials = {
        "income":   _fin["incomeStatement"],
        "balance":  _fin["balanceSheet"],
        "cashflow": _fin["cashFlow"],
        "source":   _fin["provider"],
    }

    # ── ROIC (computed — not provided directly by Finnhub's basic tier or
    # yfinance's .info; derived from the same statements already fetched above) ──
    profile["roic"] = None
    try:
        _is_latest = income_annual[-1] if income_annual else {}
        _bs_latest = balance_annual[-1] if balance_annual else {}
        _op_income = _is_latest.get("Operating Income")
        _tax_prov  = _is_latest.get("Tax Provision")
        _net_inc   = _is_latest.get("Net Income")
        _equity    = _bs_latest.get("Stockholders Equity") or _bs_latest.get("Common Stock Equity")
        _total_debt = _bs_latest.get("Total Debt")
        _cash      = (_bs_latest.get("Cash And Cash Equivalents")
                      or _bs_latest.get("Cash Cash Equivalents And Short Term Investments"))
        if _op_income is not None and _equity is not None:
            _pretax = (_net_inc + _tax_prov) if (_net_inc is not None and _tax_prov is not None) else None
            _tax_rate = (_tax_prov / _pretax) if (_pretax and _pretax > 0 and _tax_prov is not None) else 0.21
            _tax_rate = max(0.0, min(_tax_rate, 0.45))
            _nopat = _op_income * (1 - _tax_rate)
            _invested_capital = (_total_debt or 0) + _equity - (_cash or 0)
            if _invested_capital > 0:
                profile["roic"] = _fmt_number((_nopat / _invested_capital) * 100)
    except Exception:
        pass

    # ── Analyst Data — priority: Finnhub > FMP > yfinance ────────────────────
    ratings = {"strong_buy": 0, "buy": 0, "hold": 0, "sell": 0, "strong_sell": 0}
    target_mean = profile["target_mean"]
    target_low  = profile["target_low"]
    target_high = profile["target_high"]
    eps_surprises: list[dict] = []
    n_analysts = profile["number_of_analysts"] or 0

    if _FINNHUB_KEY:
        fh = _finnhub_analyst(symbol)
        if fh.get("ratings"):
            ratings = fh["ratings"]
        if fh.get("target_mean"):
            target_mean = fh["target_mean"]
            target_low  = fh.get("target_low") or target_low
            target_high = fh.get("target_high") or target_high
            n_analysts  = fh.get("n_analysts") or n_analysts
        eps_surprises = fh.get("eps_surprises", [])
    elif _FMP_KEY:
        fa = _fmp_analyst(symbol)
        if fa.get("ratings"):
            ratings = fa["ratings"]
        if fa.get("target_mean"):
            target_mean = fa["target_mean"]
            target_low  = fa.get("target_low") or target_low
            target_high = fa.get("target_high") or target_high
    else:
        # yfinance recommendations summary
        try:
            rec = t.recommendations_summary
            if rec is not None and not rec.empty:
                row = rec.iloc[0]
                for c in rec.columns.tolist():
                    cl = c.lower().replace(" ", "_")
                    if "strongbuy" in cl or "strong_buy" in cl:
                        ratings["strong_buy"]  += int(row[c] or 0)
                    elif "buy" in cl:
                        ratings["buy"]         += int(row[c] or 0)
                    elif "hold" in cl:
                        ratings["hold"]        += int(row[c] or 0)
                    elif "strongsell" in cl or "strong_sell" in cl:
                        ratings["strong_sell"] += int(row[c] or 0)
                    elif "sell" in cl:
                        ratings["sell"]        += int(row[c] or 0)
        except Exception:
            pass

    # Fase Fair Value Engine redesign, Incremento 3: the primary yfinance
    # earnings_estimate/revenue_estimate fetch now lives in
    # analyst_estimates_service.py (so the valuation engine can use it too)
    # — moved, not duplicated. The earningsTrend quoteSummary fallback right
    # below is unchanged and stays here (tightly coupled to this endpoint's
    # own crumb/session machinery).
    from app.services.analyst_estimates_service import get_analyst_estimates
    _analyst_estimates = get_analyst_estimates(symbol)
    eps_estimates = _analyst_estimates.eps_estimates if _analyst_estimates else []
    revenue_estimates = _analyst_estimates.revenue_estimates if _analyst_estimates else []

    # EPS surprises from yfinance if Finnhub not available
    if not eps_surprises:
        try:
            eh = t.earnings_history
            if eh is not None and not eh.empty:
                for idx, r in eh.iterrows():
                    period = str(idx.date()) if hasattr(idx, "date") else str(idx)[:10]
                    eps_surprises.append({
                        "period":       period,
                        "actual":       _fmt_number(r.get("epsActual")),
                        "estimate":     _fmt_number(r.get("epsEstimate")),
                        "surprise":     _fmt_number(r.get("epsDifference")),
                        "surprise_pct": _fmt_number(r.get("surprisePercent")),
                    })
                eps_surprises = list(reversed(eps_surprises))[:8]
        except Exception:
            pass

    # ── quoteSummary fallback for analyst data when yfinance library fails ─────
    _no_ratings  = sum(ratings.values()) == 0
    _no_targets  = not target_mean
    _no_eps_est  = not eps_estimates
    _no_rev_est  = not revenue_estimates
    _no_eps_surp = not eps_surprises
    if _no_ratings or _no_targets or _no_eps_est or _no_rev_est or _no_eps_surp:
        _qs = _qs or _yf_quote_summary(symbol)
        if _qs:
            # Ratings from recommendationTrend
            if _no_ratings:
                trend = (_qs.get("recommendationTrend") or {}).get("trend", [])
                if trend:
                    row = trend[0]
                    ratings = {
                        "strong_buy":  int(row.get("strongBuy", 0) or 0),
                        "buy":         int(row.get("buy", 0) or 0),
                        "hold":        int(row.get("hold", 0) or 0),
                        "sell":        int(row.get("sell", 0) or 0),
                        "strong_sell": int(row.get("strongSell", 0) or 0),
                    }
            # Price targets from financialData
            fd = _qs.get("financialData") or {}
            if _no_targets:
                target_mean = _qs_raw(fd, "targetMeanPrice") or target_mean
                target_low  = _qs_raw(fd, "targetLowPrice")  or target_low
                target_high = _qs_raw(fd, "targetHighPrice") or target_high
                n_analysts  = int(_qs_raw(fd, "numberOfAnalystOpinions") or n_analysts or 0)
            # EPS / revenue estimates from earningsTrend
            et = (_qs.get("earningsTrend") or {}).get("trend", [])
            if et:
                for item in et:
                    end_date = item.get("endDate") or item.get("period", "")
                    ee  = item.get("earningsEstimate") or {}
                    re_ = item.get("revenueEstimate") or {}
                    if _no_eps_est:
                        eps_estimates.append({
                            "period": end_date,
                            "avg":    _qs_raw(ee, "avg"),
                            "low":    _qs_raw(ee, "low"),
                            "high":   _qs_raw(ee, "high"),
                            "growth": (_qs_raw(ee, "growth") or 0) * 100,
                        })
                    if _no_rev_est:
                        revenue_estimates.append({
                            "period": end_date,
                            "avg":    _qs_raw(re_, "avg"),
                            "low":    _qs_raw(re_, "low"),
                            "high":   _qs_raw(re_, "high"),
                            "growth": (_qs_raw(re_, "growth") or 0) * 100,
                        })
            # EPS surprises from earningsHistory
            if _no_eps_surp:
                hist = (_qs.get("earningsHistory") or {}).get("history", [])
                for item in hist[:8]:
                    q = (item.get("quarter") or {})
                    period = q.get("fmt") or q.get("raw", "")
                    if isinstance(period, (int, float)):
                        from datetime import datetime as _dt
                        period = _dt.utcfromtimestamp(int(period)).strftime("%Y-%m-%d")
                    eps_surprises.append({
                        "period":       str(period)[:7],
                        "actual":       _qs_raw(item, "epsActual"),
                        "estimate":     _qs_raw(item, "epsEstimate"),
                        "surprise":     _qs_raw(item, "epsDifference"),
                        "surprise_pct": (_qs_raw(item, "surprisePercent") or 0) * 100,
                    })
                eps_surprises = list(reversed(eps_surprises))

    analyst = {
        "ratings":           ratings,
        "price_target":      {
            "mean":    target_mean,
            "low":     target_low,
            "high":    target_high,
            "current": profile["current_price"],
        },
        "n_analysts":        n_analysts,
        "eps_estimates":     eps_estimates,
        "revenue_estimates": revenue_estimates,
        "eps_surprises":     eps_surprises,
    }

    # ── Institutional Holders ─────────────────────────────────────────────────
    holders_inst: list[dict] = []
    holders_major: dict = {}
    try:
        ih = t.institutional_holders
        if ih is not None and not ih.empty:
            for _, row in ih.head(10).iterrows():
                holders_inst.append({
                    "holder":  str(row.get("Holder", "")),
                    "shares":  int(row.get("Shares", 0) or 0),
                    "value":   _fmt_number(row.get("Value")),
                    "pct_held":_fmt_number(row.get("% Out")),
                })
    except Exception:
        pass

    try:
        mh = t.major_holders
        if mh is not None and not mh.empty:
            for _, row in mh.iterrows():
                key = str(row.iloc[1] if len(row) > 1 else "").strip()
                val = _fmt_number(row.iloc[0] if len(row) > 0 else None)
                if val is not None and key:
                    holders_major[key] = val
    except Exception:
        pass

    holders = {"institutional": holders_inst, "major": holders_major}

    # ── Insider Transactions ──────────────────────────────────────────────────
    insiders: list[dict] = []
    if _FINNHUB_KEY:
        insiders = _finnhub_insiders(symbol)
    else:
        try:
            it = t.insider_transactions
            if it is not None and not it.empty:
                for _, row in it.head(15).iterrows():
                    dt = row.get("Start Date") or row.get("Date")
                    insiders.append({
                        "name":        str(row.get("Insider", "") or row.get("Name", "")),
                        "title":       str(row.get("Title", "") or ""),
                        "transaction": str(row.get("Transaction", "") or row.get("Type", "")),
                        "shares":      int(row.get("Shares", 0) or 0),
                        "value":       _fmt_number(row.get("Value")),
                        "price":       _fmt_number(row.get("Price")),
                        "date":        str(dt.date() if hasattr(dt, "date") else dt or ""),
                    })
        except Exception:
            pass

    # ── Dividend History ──────────────────────────────────────────────────────
    dividends: list[dict] = []
    try:
        dh = t.dividends
        if dh is not None and len(dh) > 0:
            for dt, amount in dh.tail(12).items():
                dividends.append({
                    "date":   str(dt.date() if hasattr(dt, "date") else dt)[:10],
                    "amount": _fmt_number(amount),
                })
            dividends.reverse()
    except Exception:
        pass

    result = {
        "profile":    profile,
        "financials": financials,
        "analyst":    analyst,
        "holders":    holders,
        "insiders":   insiders,
        "dividends":  dividends,
        "sources": {
            "financials": financials["source"],
            "analyst":    "finnhub" if _FINNHUB_KEY else ("fmp" if _FMP_KEY else "yfinance"),
            "insiders":   "finnhub" if _FINNHUB_KEY else "yfinance",
        },
    }
    cache_set(cache_key, result, ttl=_DETAIL_TTL)
    return result


@router.get("/stock-detail/{symbol:path}")
async def get_stock_detail(
    symbol: str,
    include_score: bool = Query(False),
    user_id: str = Depends(get_current_user_id),
):
    """Full stock detail: profile, financial statements, analyst data."""
    result = await asyncio.to_thread(_fetch_stock_detail, symbol.upper())
    if include_score:
        sym = symbol.upper()
        score_cache_key = f"score6:{sym}"
        cached_score = cache_get(score_cache_key)
        if cached_score:
            return {**result, "score": cached_score}
        score_data = _compute_stock_score(result)
        usage = score_data.pop("_usage", None)
        if usage is not None:
            from app.services.llm_usage import log_llm_usage
            await log_llm_usage(user_id, "stock_score", "claude-haiku-4-5-20251001", usage)
        cache_set(score_cache_key, score_data, ttl=3600)
        return {**result, "score": score_data}
    return result


@router.get("/peers/{symbol:path}")
async def get_peers(
    symbol: str,
    user_id: str = Depends(get_current_user_id),
):
    """Return peer/competitor companies using Finnhub + basic price info."""
    sym = _yf_symbol(symbol.upper())
    cache_key = f"peers:{sym}"
    if cached := await redis_get(cache_key):
        return cached

    def _fetch():
        peers = []
        # 1. Get peer tickers from Finnhub
        if _FINNHUB_KEY:
            try:
                r = _requests.get(
                    f"{_FINNHUB_BASE}/stock/peers",
                    params={"symbol": sym},
                    headers={"X-Finnhub-Token": _FINNHUB_KEY},
                    timeout=6,
                )
                if r.status_code == 200:
                    tickers = [t for t in r.json() if t != sym][:7]

                    def _fetch_peer(t: str):
                        try:
                            from app.core.finnhub import fh_quote as _fh_q, fh_profile as _fh_p
                            q = _fh_q(t)
                            pr = _fh_p(t)
                            name = (pr or {}).get("name") or t
                            return {
                                "ticker": t,
                                "name":   name,
                                "price":  round(q["price"], 2) if q and q.get("price") else None,
                                "change_pct": q["change_pct"] if q else None,
                            }
                        except Exception:
                            return {"ticker": t, "name": t, "price": None, "change_pct": None}

                    if tickers:
                        peers = list(_MARKET_POOL.map(_fetch_peer, tickers))
            except Exception:
                pass
        return peers

    result = await asyncio.to_thread(_fetch)
    await redis_set(cache_key, result, ttl=3600)
    return result


# ── Stock Score / Veredicto ───────────────────────────────────────────────────

def _score_val(v, tiers):
    """Apply tier list [(threshold, score), ...] ascending. Returns last score if above all."""
    if v is None:
        return None
    for threshold, score in tiers:
        if v <= threshold:
            return score
    return tiers[-1][1]


def _score_val_sign_guarded(v, tiers, negative_score: int = 20):
    """Like _score_val, but for ratios that are economically meaningless at <= 0
    (e.g. P/B with negative book equity, EV/EBITDA with negative EBITDA — see
    MSCI, Fase 11B/12A). Plain _score_val's ascending tier scan would otherwise
    read a negative ratio as "below the lowest threshold" and hand out the best
    possible score. Penalizes instead, matching the existing pe_score<0 pattern."""
    if v is not None and v <= 0:
        return negative_score
    return _score_val(v, tiers)


def _parse_fin(val) -> float | None:
    """Parse formatted financial number (e.g. '$1.2B', '450M') to float."""
    if val is None:
        return None
    try:
        return float(
            str(val).replace("$","").replace(",","")
                    .replace("B","e9").replace("M","e6")
                    .replace("T","e12").replace("K","e3")
        )
    except Exception:
        return None


# Sector-specific P/E tiers: (threshold, score) — lower P/E → higher score within each sector's norms
_SECTOR_PE_TIERS: dict[str, list] = {
    # Tech & growth: higher P/E is normal; 25-35 is "fair"
    "Technology":             [(12,96),(18,88),(25,80),(30,72),(38,60),(50,44),(70,28),(999,14)],
    "Communication Services": [(12,95),(18,87),(24,78),(30,68),(38,55),(50,38),(70,22),(999,12)],
    # Healthcare: moderate-high P/E acceptable; 20-28 fair
    "Healthcare":             [(12,95),(16,87),(22,78),(28,68),(35,55),(45,38),(60,22),(999,12)],
    # Consumer Cyclical: 15-22 fair
    "Consumer Cyclical":      [(10,96),(14,88),(18,80),(22,70),(28,56),(36,38),(50,22),(999,12)],
    # Consumer Defensive / Staples: 14-20 fair
    "Consumer Defensive":     [(10,96),(14,90),(18,82),(22,72),(27,57),(35,38),(999,18)],
    # Industrials: 14-20 fair
    "Industrials":            [(10,96),(14,88),(18,80),(22,70),(28,55),(36,36),(999,15)],
    # Financials: P/E 8-14 normal; use P/B too
    "Financial Services":     [(7,97),(10,90),(13,82),(16,70),(20,55),(26,36),(999,15)],
    # Materials: 10-16 fair, cyclical
    "Basic Materials":        [(8,96),(12,88),(16,80),(20,68),(25,52),(32,34),(999,14)],
    # Real Estate: 20-30 fair (FFO-based)
    "Real Estate":            [(12,94),(18,86),(24,77),(30,66),(40,48),(55,28),(999,12)],
    # Utilities: 12-18 fair, stable
    "Utilities":              [(10,96),(14,90),(18,82),(23,70),(28,53),(36,32),(999,12)],
    # Energy: cyclical, 8-14 fair
    "Energy":                 [(7,96),(10,88),(14,80),(18,68),(23,52),(30,32),(999,12)],
}
_DEFAULT_PE_TIERS = [(10,95),(15,85),(20,75),(25,65),(30,55),(40,40),(50,28),(999,15)]


def _compute_stock_score(detail: dict) -> dict:
    p = detail.get("profile", {})
    fin = detail.get("financials", {})
    analyst = detail.get("analyst", {})

    sector = p.get("sector", "") or ""

    # ── Valuation metrics ──────────────────────────────────────────────────────
    pe = p.get("pe_ratio")
    fpe = p.get("forward_pe")
    ev_ebitda = p.get("ev_to_ebitda")
    ps = p.get("ps_ratio")
    pb = p.get("pb_ratio")

    # P/E score — sector-adjusted tiers (tech P/E 30 ≠ bank P/E 30)
    pe_tiers = _SECTOR_PE_TIERS.get(sector, _DEFAULT_PE_TIERS)
    if pe is not None and pe < 0:
        pe_score = 20
    else:
        pe_score = _score_val(pe, pe_tiers)
    fpe_score = _score_val(fpe, pe_tiers) if fpe and fpe > 0 else pe_score
    ev_score  = _score_val_sign_guarded(ev_ebitda, [(8,95),(12,85),(16,75),(20,60),(25,45),(35,28),(999,15)])
    ps_score  = _score_val(ps,  [(1,95),(2,85),(4,70),(8,55),(15,35),(999,20)])
    pb_score  = _score_val_sign_guarded(pb,  [(1,90),(2,85),(3,75),(5,60),(10,40),(999,25)])

    val_scores = [s for s in [pe_score, fpe_score, ev_score, ps_score, pb_score] if s is not None]
    val_score  = round(sum(val_scores) / len(val_scores)) if val_scores else 50

    # Trend data for valuation (P/E over annual income periods)
    pe_trend, fcf_multiple_trend = [], []
    income_annual = fin.get("income", {}).get("annual", [])
    cashflow_annual = fin.get("cashflow", {}).get("annual", [])
    price = p.get("current_price") or 0
    shares = p.get("shares_outstanding") or 0
    mktcap = p.get("market_cap") or (price * shares)

    for row in reversed(income_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        eps_raw = row.get("Diluted EPS") or row.get("Basic EPS")
        if eps_raw and price:
            try:
                eps_val = float(str(eps_raw).replace("$","").replace(",",""))
                if eps_val > 0:
                    pe_trend.append({"year": period, "value": round(price / eps_val, 1)})
            except Exception:
                pass

    for row in reversed(cashflow_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        fcf_raw = row.get("Free Cash Flow") or row.get("Capital Expenditures")
        if fcf_raw and mktcap:
            try:
                fcf_val = float(str(fcf_raw).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12"))
                if fcf_val > 0:
                    pe_trend.append({"year": period, "value": round(mktcap / fcf_val, 1)})
            except Exception:
                pass

    # ── Growth metrics ─────────────────────────────────────────────────────────
    # Profile stores these as percentages (×100 from yfinance decimal) — convert back to decimal
    _raw_rg  = p.get("revenue_growth")
    _raw_eg  = p.get("earnings_growth")
    rev_growth  = _raw_rg  / 100 if _raw_rg  is not None else None
    earn_growth = _raw_eg  / 100 if _raw_eg  is not None else None

    rev_score  = _score_val(rev_growth,  [(-0.1,10),(-0.05,20),(0,35),(0.05,50),(0.1,65),(0.15,75),(0.2,85),(0.3,92),(1,100)])
    earn_score = _score_val(earn_growth, [(-0.1,10),(-0.05,20),(0,35),(0.05,50),(0.1,65),(0.15,75),(0.2,85),(0.3,92),(1,100)])

    grow_scores = [s for s in [rev_score, earn_score] if s is not None]
    grow_score  = round(sum(grow_scores) / len(grow_scores)) if grow_scores else 50

    # Revenue trend bars from income annual
    rev_trend, fcf_trend = [], []
    for row in reversed(income_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        raw = row.get("Total Revenue")
        if raw:
            try:
                v = float(str(raw).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
                rev_trend.append({"year": period, "value": round(v / 1e9, 2)})
            except Exception:
                pass
    for row in reversed(cashflow_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        raw = row.get("Free Cash Flow")
        if raw:
            try:
                v = float(str(raw).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
                fcf_trend.append({"year": period, "value": round(v / 1e9, 2)})
            except Exception:
                pass

    # ── Quality metrics ────────────────────────────────────────────────────────
    # Profile stores these as percentages (×100 from yfinance decimal) — convert back to decimal
    _raw_gm  = p.get("gross_margins")
    _raw_om  = p.get("operating_margins")
    _raw_nm  = p.get("profit_margins")
    _raw_roe = p.get("return_on_equity")
    _raw_roa = p.get("return_on_assets")
    gm  = _raw_gm  / 100 if _raw_gm  is not None else None
    om  = _raw_om  / 100 if _raw_om  is not None else None
    nm  = _raw_nm  / 100 if _raw_nm  is not None else None
    roe = _raw_roe / 100 if _raw_roe is not None else None
    roa = _raw_roa / 100 if _raw_roa is not None else None

    gm_score  = _score_val(gm,  [(-1,10),(0,25),(0.1,40),(0.2,55),(0.3,65),(0.4,75),(0.5,85),(0.6,92),(1,100)])
    om_score  = _score_val(om,  [(-1,10),(0,25),(0.05,45),(0.1,60),(0.15,70),(0.2,80),(0.25,90),(1,100)])
    nm_score  = _score_val(nm,  [(-1,10),(0,25),(0.05,50),(0.1,65),(0.15,75),(0.2,85),(0.3,92),(1,100)])
    roe_score = _score_val(roe, [(-1,10),(0,25),(0.05,40),(0.1,55),(0.15,65),(0.2,78),(0.25,88),(0.35,95),(1,100)])
    roa_score = _score_val(roa, [(-1,10),(0,25),(0.03,40),(0.05,55),(0.08,65),(0.12,78),(0.18,90),(1,100)])

    # ── ROIC — must be computed before qual_scores ────────────────────────────
    _bal_annual_q = fin.get("balance", {}).get("annual", [])
    roic: float | None = None
    roic_pct: float | None = None
    roic_trend: list[dict] = []
    roic_score: int | None = None
    is_financial = "Financial" in sector or "Insurance" in sector or "Bank" in sector
    if not is_financial and income_annual and _bal_annual_q:
        inc_rows = list(reversed(income_annual[-5:]))
        bal_rows = list(reversed(_bal_annual_q[-5:]))
        for i, inc_row in enumerate(inc_rows):
            if i >= len(bal_rows):
                break
            bal_row = bal_rows[i]
            period  = str(inc_row.get("period", ""))[:7]
            op_inc  = _parse_fin(inc_row.get("Operating Income"))
            tax_p   = _parse_fin(inc_row.get("Tax Provision"))
            net_inc = _parse_fin(inc_row.get("Net Income"))
            equity  = _parse_fin(bal_row.get("Total Stockholder Equity") or bal_row.get("Stockholders Equity"))
            t_debt  = _parse_fin(bal_row.get("Total Debt") or bal_row.get("Long Term Debt"))
            cash    = _parse_fin(bal_row.get("Cash And Cash Equivalents") or bal_row.get("Cash And Short Term Investments"))
            if op_inc is None or equity is None:
                continue
            pretax = (net_inc or 0) + (tax_p or 0) if net_inc is not None else None
            if pretax and pretax > 0 and tax_p is not None and tax_p >= 0:
                tax_rate = min(max(tax_p / pretax, 0.0), 0.40)
            else:
                tax_rate = 0.21
            nopat   = op_inc * (1 - tax_rate)
            inv_cap = equity + (t_debt or 0) - (cash or 0)
            if inv_cap > 0:
                r = round(nopat / inv_cap * 100, 1)
                roic_trend.append({"year": period, "value": r})
                if i == 0:
                    roic     = nopat / inv_cap
                    roic_pct = r
        if roic is not None:
            roic_score = _score_val(roic, [
                (0.04,12),(0.07,28),(0.10,48),(0.12,62),(0.15,74),(0.20,86),(0.25,94),(999,100)
            ])

    qual_scores = [s for s in [gm_score, om_score, nm_score, roe_score, roa_score, roic_score] if s is not None]
    qual_score  = round(sum(qual_scores) / len(qual_scores)) if qual_scores else 50

    # Margin trend from income annual
    margin_trend = []
    for row in reversed(income_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        try:
            rev_raw = float(str(row.get("Total Revenue","0")).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
            ni_raw  = float(str(row.get("Net Income","0")).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
            if rev_raw > 0:
                margin_trend.append({"year": period, "value": round(ni_raw / rev_raw * 100, 1)})
        except Exception:
            pass

    # Shares dilution trend
    dilution_trend = []
    balance_annual = fin.get("balance", {}).get("annual", [])
    for row in reversed(balance_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        raw = row.get("Total Stockholder Equity") or row.get("Stockholders Equity")
        if raw:
            try:
                v = float(str(raw).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
                dilution_trend.append({"year": period, "value": round(v / 1e9, 2)})
            except Exception:
                pass

    # ── Financial health metrics ───────────────────────────────────────────────
    de   = p.get("debt_to_equity")
    cr   = p.get("current_ratio")
    fcf_val = p.get("free_cashflow")

    # Fixed in Fase 13B (was an open issue from Fase 12A): when book equity is
    # negative, `de` is already None here via _de_ratio_guarded (same bookValue
    # sign-check source as the P/B guard), so it's excluded below rather than
    # scored. Previously a negative D/E slipped through _score_val's ascending
    # tier scan as "below the lowest threshold" and got de_score=100 — the best
    # possible score — for a company with negative book equity (e.g. YUM, PM).
    de_score  = _score_val(de,  [(0,100),(20,95),(50,88),(100,75),(150,60),(200,45),(300,30),(999,15)]) if de is not None else None
    cr_score  = _score_val(cr,  [(0.5,20),(0.8,35),(1.0,50),(1.3,65),(1.5,75),(2.0,85),(3.0,92),(99,100)])
    fcf_score = 80 if fcf_val and fcf_val > 0 else (40 if fcf_val is not None else None)

    health_scores = [s for s in [de_score, cr_score, fcf_score] if s is not None]
    health_score  = round(sum(health_scores) / len(health_scores)) if health_scores else 50

    # Debt vs equity bars
    capital_trend = []
    for row in reversed(balance_annual[-5:]):
        period = str(row.get("period", ""))[:7]
        try:
            debt_raw   = row.get("Long Term Debt") or row.get("Total Debt") or "0"
            equity_raw = row.get("Total Stockholder Equity") or row.get("Stockholders Equity") or "0"
            debt_v   = float(str(debt_raw).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
            equity_v = float(str(equity_raw).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
            capital_trend.append({"year": period, "debt": round(debt_v/1e9,2), "equity": round(equity_v/1e9,2)})
        except Exception:
            pass

    # ROE trend
    roe_trend = []
    for i, row in enumerate(reversed(income_annual[-5:])):
        period = str(row.get("period", ""))[:7]
        if i < len(balance_annual):
            try:
                ni_raw  = float(str(row.get("Net Income","0")).replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
                eq_raw  = float(str((list(reversed(balance_annual[-5:]))[i]).get("Total Stockholder Equity","1") or "1").replace("$","").replace(",","").replace("B","e9").replace("M","e6").replace("T","e12").replace("K","e3"))
                if eq_raw > 0:
                    roe_trend.append({"year": period, "value": round(ni_raw / eq_raw * 100, 1)})
            except Exception:
                pass

    # ── Shares dilution score ──────────────────────────────────────────────────
    shares_now  = p.get("shares_outstanding") or p.get("float_shares")
    # Look for shares change in the trend
    dilution_score = 70  # default neutral

    # ── Overall score (weighted) ───────────────────────────────────────────────
    weights = {"val": 0.25, "grow": 0.25, "qual": 0.30, "health": 0.20}
    overall = round(
        val_score   * weights["val"]   +
        grow_score  * weights["grow"]  +
        qual_score  * weights["qual"]  +
        health_score * weights["health"]
    )

    # Grade + a DESCRIPTIVE label of the business profile. Diego, 2026-10-02:
    # this used to be "COMPRA FUERTE / COMPRA / MANTENER / VENDER / VENTA
    # FUERTE" — a buy/sell call shown on every stock, which breaks "Nuvos
    # nunca prescribe / no es asesor". The label now says what the score
    # measures (how strong the business looks), never what to do.
    if overall >= 85:   grade, signal = "A+", "EXCEPCIONAL"
    elif overall >= 75: grade, signal = "A",  "SÓLIDA"
    elif overall >= 65: grade, signal = "B+", "BUENA"
    elif overall >= 55: grade, signal = "B",  "MIXTA"
    elif overall >= 45: grade, signal = "C",  "MIXTA"
    elif overall >= 35: grade, signal = "D",  "DÉBIL"
    else:               grade, signal = "F",  "MUY DÉBIL"

    # ── Claude AI verdict ─────────────────────────────────────────────────────
    verdict_short = ""
    verdict_long  = ""
    _usage = None  # returned as result["_usage"] below — _compute_stock_score is
    # sync (called via a plain function call, not asyncio.to_thread), so it can't
    # await log_llm_usage() itself; the two async route callers pop this off and
    # log it. Diego, 2026-09-08 cost audit: this call was gated by check_daily_
    # spend_cap() but nothing ever logged/counted it — same gap as the portfolio
    # import routes and stock-income-analysis fixed alongside this.
    try:
        _ant_key = os.getenv("ANTHROPIC_API_KEY", "")
        if _ant_key:
            from app.services.ai_service import check_daily_spend_cap
            check_daily_spend_cap()
            name = p.get("name", "Esta empresa")
            sector = p.get("sector", "")
            client_ant = anthropic.Anthropic(api_key=_ant_key)
            prompt = (
                f"Eres un educador financiero que explica negocios a personas sin experiencia en finanzas. Nunca recomiendas comprar, vender ni mantener. Analiza '{name}' ({sector}) con estos datos internos (NO los menciones directamente):\n"
                f"- Score general: {overall}/100 (Valoración:{val_score} Crecimiento:{grow_score} Calidad:{qual_score} Salud:{health_score})\n"
                f"- P/E: {pe}, Forward P/E: {fpe}, EV/EBITDA: {ev_ebitda}\n"
                f"- Margen bruto: {round((gm or 0)*100,1)}%, Margen operativo: {round((om or 0)*100,1)}%, Margen neto: {round((nm or 0)*100,1)}%\n"
                f"- Crecimiento de ingresos: {round((rev_growth or 0)*100,1)}%, Crecimiento de ganancias: {round((earn_growth or 0)*100,1)}%\n"
                f"- ROE: {round((roe or 0)*100,1)}%, ROA: {round((roa or 0)*100,1)}%\n"
                f"- Deuda/Capital: {de}, Ratio corriente: {cr}\n"
                f"- Perfil general del negocio: {signal}\n\n"
                "REGLAS ESTRICTAS:\n"
                "- Usa lenguaje simple que entienda alguien que nunca ha invertido\n"
                "- PROHIBIDO mencionar: P/E, EV/EBITDA, ROE, ROA, ratio corriente, deuda/capital, márgenes operativos, ni ningún término técnico financiero\n"
                "- Traduce los datos a ideas concretas: en vez de 'P/E alto' di 'la acción está cara comparada con lo que gana'; en vez de 'ROE alto' di 'la empresa es muy eficiente generando ganancias'\n"
                "- Sé directo y conversacional, como si le explicaras a un amigo\n"
                "- PROHIBIDO decir si conviene comprar, vender, mantener, entrar o salir; solo describe el negocio\n\n"
                "Responde en español con exactamente DOS partes:\n"
                "CORTO: Una sola oración de máximo 20 palabras resumiendo si el negocio es bueno o no (sin mencionar precios ni términos técnicos).\n"
                "LARGO: Dos oraciones en lenguaje simple: primero qué tiene de bueno la empresa, luego qué riesgo tiene o por qué hay que tener cuidado."
            )
            msg = client_ant.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=220,
                messages=[{"role": "user", "content": prompt}],
            )
            _usage = msg.usage
            text = msg.content[0].text.strip()
            lines = [l.strip() for l in text.split("\n") if l.strip()]
            for line in lines:
                if line.upper().startswith("CORTO:"):
                    verdict_short = line[6:].strip()
                elif line.upper().startswith("LARGO:"):
                    verdict_long = line[6:].strip()
            if not verdict_short and lines:
                verdict_short = lines[0]
            if not verdict_long and len(lines) > 1:
                verdict_long = " ".join(lines[1:])
    except Exception:
        pass

    # Fallback text if Claude not available
    if not verdict_short:
        parts = []
        if qual_score >= 75:  parts.append("márgenes sólidos")
        if grow_score >= 70:  parts.append("crecimiento saludable")
        if health_score >= 75: parts.append("balance robusto")
        if val_score >= 75:   parts.append("valoración atractiva")
        if not parts:         parts = ["métricas mixtas"]
        verdict_short = f"{p.get('name','Empresa')} muestra {', '.join(parts)}."
    if not verdict_long:
        verdict_long = f"Score de calidad {qual_score}/100. Crecimiento {grow_score}/100. Salud financiera {health_score}/100. Valoración {val_score}/100."

    # ── Entry range ───────────────────────────────────────────────────────────
    _SECTOR_PE = {
        "Technology": 28, "Communication Services": 22, "Healthcare": 22,
        "Consumer Cyclical": 20, "Consumer Defensive": 19, "Industrials": 20,
        "Financial Services": 14, "Basic Materials": 15, "Real Estate": 20,
        "Utilities": 16, "Energy": 14,
    }
    entry_ranges: list[dict] = []
    try:
        analyst_target = analyst.get("price_target", {}).get("mean") if isinstance(analyst.get("price_target"), dict) else None
        if not analyst_target:
            analyst_target = analyst.get("target_mean")

        if analyst_target:
            try:
                analyst_target = float(str(analyst_target).replace("$", "").replace(",", ""))
            except Exception:
                analyst_target = None

        # Fair value calculation
        # 1. Analyst consensus target — most reliable, use directly
        # 2. PEG-adjusted intrinsic value:
        #    fair_pe = sector_pe × growth_mult × quality_mult
        #    growth_mult: companies growing faster than market (10%) deserve higher P/E
        #    quality_mult: high ROIC/margins deserve a premium
        #    This prevents "everything is cheap" when P/E < sector median
        fair_value = analyst_target
        fair_value_src = "analyst"
        if not fair_value and price:
            base_pe = _SECTOR_PE.get(sector, 20)
            # Growth premium/discount vs 10% market norm (capped at ±100%)
            eg = earn_growth if earn_growth is not None else 0.0
            growth_mult = max(0.5, min(2.0, 1.0 + (eg - 0.10) * 3))
            # Quality premium: score 75+ adds 10%, score <45 subtracts 15%
            qual_mult = 1.10 if qual_score >= 75 else (0.85 if qual_score < 45 else 1.0)
            fair_pe = base_pe * growth_mult * qual_mult

            if fpe and fpe > 0:
                # Forward earnings already priced in — compare fair_pe vs actual fpe
                eps_fwd = price / fpe
                fair_value = round(eps_fwd * fair_pe, 2)
                fair_value_src = "P/E ajustado (fwd)"
            elif pe and pe > 0:
                eps = price / pe
                fair_value = round(eps * fair_pe, 2)
                fair_value_src = "P/E ajustado"

        if fair_value and fair_value > 0 and price:
            fv = fair_value
            price_ratio = price / fv

            def _rng(lo, hi):
                return (None if lo is None else round(lo, 2),
                        None if hi is None else round(hi, 2))

            tiers = [
                # Descriptive bands (price vs. estimated value), never "when to
                # buy" — see the grade comment above. `signal` keys unchanged
                # so existing clients keep keying/coloring them.
                {"label": "Muy por encima de su valor estimado", "signal": "avoid",   "color": "#ef4444", "lo": fv * 1.15, "hi": None},
                {"label": "Por encima de su valor estimado",     "signal": "wait",    "color": "#f97316", "lo": fv * 1.05, "hi": fv * 1.15},
                {"label": "Cerca de su valor estimado",          "signal": "neutral", "color": "#f59e0b", "lo": fv * 0.95, "hi": fv * 1.05},
                {"label": "Por debajo de su valor estimado",     "signal": "good",    "color": "#22c55e", "lo": fv * 0.80, "hi": fv * 0.95},
                {"label": "Muy por debajo de su valor estimado", "signal": "strong",  "color": "#10b981", "lo": None,      "hi": fv * 0.80},
            ]
            for t in tiers:
                lo, hi = t["lo"], t["hi"]
                is_current = (
                    (lo is None or price >= lo) and
                    (hi is None or price < hi)
                )
                entry_ranges.append({
                    "label":      t["label"],
                    "signal":     t["signal"],
                    "color":      t["color"],
                    "min":        round(lo, 2) if lo is not None else None,
                    "max":        round(hi, 2) if hi is not None else None,
                    "is_current": is_current,
                })

            entry_ranges_meta = {
                "fair_value":     round(fair_value, 2),
                "fair_value_src": fair_value_src,
                "current_price":  round(price, 2),
            }
        else:
            entry_ranges_meta = None
    except Exception:
        entry_ranges_meta = None

    return {
        "overall_score": overall,
        "grade": grade,
        "signal": signal,
        "verdict_short": verdict_short,
        "verdict_long": verdict_long,
        "entry_ranges": entry_ranges,
        "entry_ranges_meta": entry_ranges_meta,
        # Popped and logged by the two async callers below (never cached,
        # never sent to the client) — see the comment above the Claude
        # verdict block for why this can't just be awaited in here.
        "_usage": _usage,
        "categories": [
            {
                "key": "valuation",
                "name": "Valoración",
                "score": val_score,
                "metrics": [
                    {
                        "name": "Múltiplo de Ganancias (P/E)",
                        "value": f"{pe:.1f}x" if pe else "—",
                        "score": pe_score,
                        "label": _pe_label(pe, sector),
                        "trend": pe_trend,
                        "chart_type": "line",
                        "lower_is_better": True,
                    },
                    {
                        "name": "Múltiplo EV/EBITDA",
                        "value": f"{ev_ebitda:.1f}x" if ev_ebitda else "—",
                        "score": ev_score,
                        "label": _ev_label(ev_ebitda),
                        "trend": fcf_trend,
                        "chart_type": "line",
                        "lower_is_better": True,
                    },
                ],
            },
            {
                "key": "growth",
                "name": "Crecimiento",
                "score": grow_score,
                "metrics": [
                    {
                        "name": "Crecimiento de Ingresos",
                        "value": f"+{rev_growth*100:.1f}%" if rev_growth and rev_growth >= 0 else (f"{rev_growth*100:.1f}%" if rev_growth else "—"),
                        "score": rev_score,
                        "label": _growth_label(rev_growth),
                        "trend": rev_trend,
                        "chart_type": "bar",
                        "lower_is_better": False,
                    },
                    {
                        "name": "Flujo de Caja Libre",
                        "value": f"${p.get('free_cashflow',0)/1e9:.1f}B" if p.get("free_cashflow") else "—",
                        "score": fcf_score,
                        "label": "FCF positivo y creciente" if (fcf_val or 0) > 0 else "FCF negativo o sin datos",
                        "trend": fcf_trend,
                        "chart_type": "bar",
                        "lower_is_better": False,
                    },
                ],
            },
            {
                "key": "quality",
                "name": "Calidad del Negocio",
                "score": qual_score,
                "metrics": [
                    {
                        "name": "Tendencia de Márgenes",
                        "value": f"{round((nm or 0)*100,1)}%" if nm is not None else "—",
                        "score": nm_score,
                        "label": _margin_label(nm),
                        "trend": margin_trend,
                        "chart_type": "line",
                        "lower_is_better": False,
                    },
                    {
                        "name": "Retorno sobre Capital (ROE)",
                        "value": f"{round((roe or 0)*100,1)}%" if roe is not None else "—",
                        "score": roe_score,
                        "label": _roe_label(roe),
                        "trend": roe_trend,
                        "chart_type": "line",
                        "lower_is_better": False,
                    },
                    *([{
                        "name": "Retorno sobre Capital Invertido (ROIC)",
                        "value": f"{roic_pct:.1f}%" if roic_pct is not None else "—",
                        "score": roic_score,
                        "label": _roic_label(roic),
                        "trend": roic_trend,
                        "chart_type": "line",
                        "lower_is_better": False,
                    }] if roic_score is not None else []),
                ],
            },
            {
                "key": "health",
                "name": "Salud Financiera",
                "score": health_score,
                "metrics": [
                    {
                        "name": "Estructura de Capital",
                        "value": f"{de:.1f}x D/E" if de is not None else "—",
                        "score": de_score,
                        "label": _de_label(de),
                        "trend": capital_trend,
                        "chart_type": "stacked_bar",
                        "lower_is_better": True,
                    },
                    {
                        "name": "Dilución de Acciones",
                        "value": f"{round((p.get('revenue_quarterly_growth') or 0)*100,1)}%" if p.get("shares_outstanding") else "—",
                        "score": dilution_score,
                        "label": "Recompras netas o dilución mínima",
                        "trend": dilution_trend,
                        "chart_type": "bar",
                        "lower_is_better": False,
                    },
                ],
            },
        ],
    }


def _pe_label(v, sector: str = "") -> str:
    if v is None: return "Sin datos"
    if v < 0:     return "Empresa no rentable"
    # Use sector-aware thresholds for descriptive labels
    tech_like = sector in ("Technology", "Communication Services")
    fin_like  = "Financial" in sector
    if fin_like:
        if v < 8:   return "Muy barato para el sector"
        if v < 12:  return "Valoración atractiva"
        if v < 16:  return "Valoración razonable"
        if v < 22:  return "Ligeramente elevado"
        return "Caro para el sector financiero"
    if tech_like:
        if v < 15:  return "Muy barato para tecnología"
        if v < 25:  return "Valoración razonable"
        if v < 35:  return "Prima de crecimiento normal"
        if v < 50:  return "Valoración exigente"
        return "Muy caro, descuenta mucho crecimiento"
    # Default
    if v < 10:    return "Valoración muy atractiva"
    if v < 15:    return "Por debajo de 15x, atractivo"
    if v < 20:    return "Valoración razonable"
    if v < 25:    return "Ligeramente elevado"
    if v < 35:    return "Prima de crecimiento"
    return "Valoración exigente"


def _roic_label(v: float | None) -> str:
    if v is None: return "Sin datos"
    if v >= 0.25: return "Excepcional — ventaja competitiva clara"
    if v >= 0.20: return "Muy alto — negocio de alta calidad"
    if v >= 0.15: return "Sólido — genera valor por encima del costo de capital"
    if v >= 0.12: return "Bueno — por encima del promedio del mercado"
    if v >= 0.08: return "Aceptable — cerca del costo de capital"
    if v >= 0.04: return "Bajo — destruye poco o nada de valor"
    return "Negativo — destruye valor para los accionistas"


def _ev_label(v):
    if v is None: return "Sin datos"
    if v < 8:     return "Muy atractivo"
    if v < 12:    return "Por debajo de 12x, razonable"
    if v < 16:    return "Valoración justa"
    if v < 20:    return "Ligeramente por encima"
    return "Múltiplo elevado"


def _growth_label(v):
    if v is None:  return "Sin datos"
    if v >= 0.3:   return f"Crecimiento excepcional +{v*100:.0f}%"
    if v >= 0.15:  return f"Crecimiento sólido +{v*100:.0f}%"
    if v >= 0.05:  return f"Crecimiento moderado +{v*100:.0f}%"
    if v >= 0:     return f"Crecimiento lento +{v*100:.1f}%"
    return f"Ingresos en contracción {v*100:.1f}%"


def _margin_label(v):
    if v is None: return "Sin datos"
    if v >= 0.25: return f"Márgenes excelentes {v*100:.1f}%"
    if v >= 0.15: return f"Márgenes sólidos {v*100:.1f}%"
    if v >= 0.05: return f"Márgenes aceptables {v*100:.1f}%"
    if v >= 0:    return f"Márgenes ajustados {v*100:.1f}%"
    return "Pérdidas netas"


def _roe_label(v):
    if v is None: return "Sin datos"
    if v >= 0.25: return f"Retorno excepcional {v*100:.1f}%"
    if v >= 0.15: return f"Por encima del 15%, eficiente"
    if v >= 0.08: return f"Retorno moderado {v*100:.1f}%"
    if v >= 0:    return f"Retorno bajo {v*100:.1f}%"
    return "Capital destruido"


def _de_label(v):
    if v is None: return "Sin datos"
    if v < 20:    return "Deuda mínima, muy sólido"
    if v < 50:    return "Apalancamiento moderado"
    if v < 100:   return "Deuda manejable"
    if v < 200:   return "Apalancamiento elevado"
    return "Deuda muy alta, riesgo"


@router.get("/stock-score/{symbol:path}")
async def get_stock_score(
    symbol: str,
    user_id: str = Depends(get_current_user_id),
):
    """AI quality score + verdict for a stock (0-100, 8 metrics, 4 categories)."""
    sym = _yf_symbol(symbol.upper())
    cache_key = f"score6:{sym}"
    cached = cache_get(cache_key)
    if cached:
        return cached
    detail = await asyncio.to_thread(_fetch_stock_detail, sym)
    result = _compute_stock_score(detail)
    usage = result.pop("_usage", None)
    if usage is not None:
        from app.services.llm_usage import log_llm_usage
        await log_llm_usage(user_id, "stock_score", "claude-haiku-4-5-20251001", usage)
    cache_set(cache_key, result, ttl=3600)
    return result


@router.get("/stock-income-analysis/{symbol:path}")
async def get_stock_income_analysis(
    symbol: str,
    user_id: str = Depends(get_current_user_id),
):
    """AI-generated analysis of a stock's income statement trends (cached 12h)."""
    sym = _yf_symbol(symbol.upper())
    cache_key = f"income_ai:{sym}"
    cached = cache_get(cache_key)
    if cached:
        return cached

    detail = await asyncio.to_thread(_fetch_stock_detail, sym)
    income_rows = detail.get("financials", {}).get("income", {}).get("annual", [])
    name = detail.get("profile", {}).get("name", sym)

    if not income_rows:
        return {"analysis": ""}

    def _fmt(v):
        if v is None:
            return "N/A"
        try:
            n = float(v)
            if abs(n) >= 1e12: return f"${n/1e12:.1f}T"
            if abs(n) >= 1e9:  return f"${n/1e9:.1f}B"
            if abs(n) >= 1e6:  return f"${n/1e6:.1f}M"
            return f"${n:,.0f}"
        except Exception:
            return str(v)

    def _pct(v):
        try:
            return f"{float(v):.1f}%" if v is not None else "N/A"
        except Exception:
            return "N/A"

    rows_text = []
    for r in income_rows[-5:]:
        period = str(r.get("period", ""))[:4]
        rows_text.append(
            f"{period}: Ingresos={_fmt(r.get('Total Revenue'))} | "
            f"Utilidad Bruta={_fmt(r.get('Gross Profit'))} ({_pct(r.get('Gross Margin %'))}) | "
            f"EBITDA={_fmt(r.get('EBITDA'))} | "
            f"Utilidad Neta={_fmt(r.get('Net Income'))} ({_pct(r.get('Net Margin %'))})"
        )

    prompt = (
        f"Eres un analista financiero experto. Analiza el Estado de Resultados de {name} ({sym}):\n\n"
        + "\n".join(rows_text)
        + "\n\nEscribe un análisis en español de 3-4 oraciones para inversionistas. Cubre: "
        "1) Tendencia de ingresos, 2) Evolución de márgenes, 3) Una señal positiva y un riesgo. "
        "Sé concreto con cifras. No uses bullet points."
    )

    analysis = ""
    try:
        _ant_key = os.getenv("ANTHROPIC_API_KEY", "")
        if _ant_key:
            from app.services.ai_service import check_daily_spend_cap
            check_daily_spend_cap()
            client_ant = anthropic.Anthropic(api_key=_ant_key)
            msg = client_ant.messages.create(
                model="claude-haiku-4-5-20251001",
                max_tokens=320,
                messages=[{"role": "user", "content": prompt}],
            )
            analysis = msg.content[0].text.strip()
            # Diego, 2026-09-08 cost audit: same gap as the two portfolio
            # import routes above — check_daily_spend_cap() gated this call
            # but nothing ever fed its counter back, so real cost here was
            # both invisible in /admin/llm-usage and uncounted against the
            # daily circuit breaker.
            from app.services.llm_usage import log_llm_usage
            await log_llm_usage(user_id, "stock_income_analysis", "claude-haiku-4-5-20251001", msg.usage)
    except Exception:
        pass

    result = {"analysis": analysis}
    cache_set(cache_key, result, ttl=43200)
    return result


_FX_FALLBACK_RATES: dict[str, float] = {
    "MXN": 18.5,  "EUR": 0.92, "GBP": 0.79, "CAD": 1.38,
    "ARS": 1150,  "BRL": 5.7,  "COP": 4200, "CLP": 960,
    "PEN": 3.75,  "JPY": 155,  "AUD": 1.55, "CHF": 0.89,
    "NZD": 1.68,  "INR": 83.5, "CNY": 7.25, "HKD": 7.82,
    "SGD": 1.35,  "TRY": 32.5, "ZAR": 18.8, "SEK": 10.6,
    "NOK": 10.8,  "DKK": 6.85, "PLN": 4.05, "HUF": 365,
    "CZK": 22.8,  "KRW": 1360, "THB": 35.5, "PHP": 56.5,
}


@router.get("/fx-rate")
async def get_fx_rate(to: str = "USD"):
    """Real-time USD → {to} exchange rate. Cached 1 hour.

    Source priority:
    1. open.er-api.com  — free, no key, 1500+ currencies, updated every 24h
    2. frankfurter.app  — ECB official rates (EUR-centric, covers ~30 currencies)
    3. yfinance         — market FX tick (slow on Railway, kept as last live option)
    4. hardcoded fallback — always returns something reasonable
    """
    if to.upper() == "USD":
        return {"rate": 1.0, "pair": "USD/USD", "source": "exact"}

    to = to.upper()
    cache_key = f"fx:USD:{to}:v2"
    cached = cache_get(cache_key)
    if cached:
        return cached

    result = None
    import httpx as _httpx

    # 1. open.er-api.com — free, no auth, covers ARS/COP/CLP/PEN/etc.
    if not result:
        try:
            async with _httpx.AsyncClient(timeout=6) as client:
                resp = await client.get("https://open.er-api.com/v6/latest/USD")
                d = resp.json()
                if d.get("result") == "success":
                    rate = (d.get("rates") or {}).get(to)
                    if rate and float(rate) > 0:
                        result = {"rate": round(float(rate), 6), "pair": f"USD/{to}", "source": "open.er-api"}
        except Exception:
            pass

    # 2. frankfurter.app — ECB rates, ~30 currencies
    if not result:
        try:
            async with _httpx.AsyncClient(timeout=5) as client:
                resp = await client.get(f"https://api.frankfurter.app/latest?from=USD&to={to}")
                d = resp.json()
                rate = (d.get("rates") or {}).get(to)
                if rate and float(rate) > 0:
                    result = {"rate": round(float(rate), 6), "pair": f"USD/{to}", "source": "frankfurter"}
        except Exception:
            pass

    # 3. yfinance — market FX tick (slow, last live resort)
    if not result:
        try:
            import asyncio as _asyncio

            def _yf_rate():
                t = yf.Ticker(f"USD{to}=X")
                try:
                    rate = t.fast_info.last_price
                    if rate and float(rate) > 0:
                        return float(rate)
                except Exception:
                    pass
                try:
                    hist = t.history(period="5d", interval="1d")
                    if not hist.empty:
                        return float(hist["Close"].iloc[-1])
                except Exception:
                    pass
                return None

            rate = await _asyncio.to_thread(_yf_rate)
            if rate:
                result = {"rate": round(rate, 6), "pair": f"USD/{to}", "source": "yfinance"}
        except Exception:
            pass

    # 4. Hardcoded fallback — always returns something
    if not result and to in _FX_FALLBACK_RATES:
        result = {"rate": _FX_FALLBACK_RATES[to], "pair": f"USD/{to}", "source": "fallback"}

    if result:
        ttl = 3600 if result["source"] not in ("fallback",) else 300
        cache_set(cache_key, result, ttl=ttl)
        return result

    return {"rate": _FX_FALLBACK_RATES.get(to, 1.0), "pair": f"USD/{to}", "source": "fallback"}
