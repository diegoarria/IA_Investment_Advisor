"""
Nuvos ETF — Fase 2B: the searchable ETF universe.

`/stable/etf-list` is FMP's worldwide ETF symbol catalog, including
listings across exchanges. It is fetched once and searched locally, so
ordinary search keystrokes do not fan out into provider requests. For an
exact ticker not yet present in the catalog snapshot, we verify it against
FMP's ETF-specific `/etf/info` endpoint before returning it; this handles
new and less common listings without ever treating an ordinary stock as
an ETF.

Refreshed twice daily and shared through the application cache, rather
than re-fetched on every search keystroke.
"""
import logging
import time

from app.core.cache import cache_get, cache_set
from app.services.etf.provider import FMP_BASE, FMP_KEY, _REQ_HEADERS, _REQ_TIMEOUT

import requests

logger = logging.getLogger(__name__)

_CACHE_KEY = "etf_universe:list:v2"
_TTL_S = 12 * 3600  # FMP updates the global ETF list in real time; refresh twice daily.
_DIRECT_LOOKUP_TTL_S = 12 * 3600
_DIRECT_LOOKUP_MISS_TTL_S = 5 * 60


def _fetch_universe() -> list[dict]:
    if not FMP_KEY:
        return []
    from app.core.fmp_budget import fmp_call_allowed
    if not fmp_call_allowed():
        logger.warning("etf/universe: shared FMP request budget exhausted; keep cached catalogue")
        return []
    try:
        r = requests.get(f"{FMP_BASE}/etf-list", params={"apikey": FMP_KEY}, headers=_REQ_HEADERS, timeout=_REQ_TIMEOUT)
        if r.status_code != 200:
            logger.warning("etf/universe: /etf-list returned status %s", r.status_code)
            return []
        data = r.json()
        if not isinstance(data, list):
            return []
        return [
            {"symbol": str(row.get("symbol")), "name": row.get("name")}
            for row in data
            if isinstance(row, dict) and row.get("symbol")
        ]
    except Exception as exc:
        logger.warning("etf/universe: /etf-list fetch failed: %s", exc)
        return []


def get_etf_universe(use_cache: bool = True) -> list[dict]:
    """The full {symbol, name} list, cached. Returns [] (never raises) if
    FMP is unreachable — callers must treat that as "search unavailable
    right now," not "there are zero ETFs."""
    if use_cache:
        cached = cache_get(_CACHE_KEY)
        if cached is not None:
            return cached
    universe = _fetch_universe()
    if universe:
        cache_set(_CACHE_KEY, universe, ttl=_TTL_S)
        return universe
    # Keep the last known catalogue available during a provider outage
    # after the cache-key version change, but retry the live endpoint soon.
    legacy = cache_get("etf_universe:list") if use_cache else None
    if legacy:
        cache_set(_CACHE_KEY, legacy, ttl=5 * 60)
        return legacy
    return universe


def _direct_ticker_lookup(query: str) -> dict | None:
    """Verify an exact, ticker-shaped query against FMP when the cached
    catalogue has no match. FMP's ETF info endpoint is the authority here;
    no generic symbol search result is promoted to ETF status."""
    import re

    from app.core.cache import cache_get, cache_set
    from app.services.etf.provider import fetch

    ticker = (query or "").strip().upper()
    if not re.fullmatch(r"[A-Z0-9][A-Z0-9-]{1,14}(?:\.[A-Z0-9-]{1,8})?", ticker):
        return None

    cache_key = f"etf_universe:direct_lookup:{ticker}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached or None

    result = fetch("/etf/info", ticker)
    if not result.ok or not isinstance(result.data, list):
        return None  # transient provider failures are not cached as a negative
    row = next(
        (item for item in result.data if isinstance(item, dict) and str(item.get("symbol") or "").upper() == ticker),
        None,
    )
    found = {"symbol": ticker, "name": row.get("name") or ticker} if row else None
    cache_set(cache_key, found or {}, ttl=_DIRECT_LOOKUP_TTL_S if found else _DIRECT_LOOKUP_MISS_TTL_S)
    return found


def search_etf_universe(query: str, limit: int = 20, offset: int = 0) -> list[dict]:
    """Case-insensitive substring match against symbol OR name — real,
    local, zero extra FMP calls per search.

    Ranked in tiers (found live, 2026-11: without this, a query like
    "Vanguard" buried VOO/VTI under dozens of less-relevant "...Vanguard
    ... ETF" matches, because the raw FMP list isn't alphabetized or
    relevance-sorted — a full scan + tiered rank fixes it, not an early
    stop, since a full in-memory string scan is cheap and a partial scan
    would hide valid results):
      0 — exact symbol match
      1 — symbol starts with query
      2 — name starts with query
      3 — query is a whole word inside name (e.g. "Technology" in
          "Technology Select Sector SPDR Fund")
      4 — query is a substring anywhere in name or symbol
    Within a tier, alphabetical by symbol — deterministic, not an
    artifact of FMP's own list order."""
    query = (query or "").strip().lower()
    if not query:
        return []
    universe = get_etf_universe()
    ranked: list[tuple[int, dict]] = []
    for row in universe:
        symbol = (row.get("symbol") or "")
        name = (row.get("name") or "")
        symbol_l, name_l = symbol.lower(), name.lower()
        if symbol_l == query:
            tier = 0
        elif symbol_l.startswith(query):
            tier = 1
        elif name_l.startswith(query):
            tier = 2
        elif f" {query} " in f" {name_l} " or name_l.startswith(f"{query} ") or name_l.endswith(f" {query}"):
            tier = 3
        elif query in name_l or query in symbol_l:
            tier = 4
        else:
            continue
        ranked.append((tier, row))
    exact_ticker_found = any((row.get("symbol") or "").upper() == query.upper() for _, row in ranked)
    if not exact_ticker_found and offset == 0:
        direct = _direct_ticker_lookup(query)
        if direct and not any((row.get("symbol") or "").upper() == direct["symbol"] for _, row in ranked):
            ranked.append((0, direct))
    ranked.sort(key=lambda t: (t[0], t[1].get("symbol") or ""))
    start = max(0, offset)
    return [row for _, row in ranked[start:start + limit]]
