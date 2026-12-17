"""
Nuvos ETF — Fase 2A: the HTTP surface for the ETF engine (app/services/etf/).

Fase 8C (2026-11-12, Diego): "no Nuvos Plus subscription for now — ship
what's built as free for every authenticated user, decide monetization
later." The admin-only gate from Fase 2A is gone; every route below now
only requires a verified session (`get_current_user`), same as any other
free screen in the app. Nothing else changed here — rate limits, FMP
caching/budget and input validation are exactly as they were.
"""
import logging
import re

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import get_current_user
from app.core.limiter import limiter
from app.services.etf.categories import get_categories
from app.services.etf.comparison import MAX_COMPARE, MIN_COMPARE, ComparisonValidationError, compare_etfs
from app.services.etf.service import NotAnETFError, get_etf_card_summary, get_etf_overview
from app.services.etf.universe import search_etf_universe

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/etf", tags=["etf"])

# Global ETF listings commonly include numbers, hyphens and an exchange
# suffix (for example a local share class such as ZWT-T.TO). Keep a strict
# bounded symbol grammar while accepting those valid international forms.
_TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{0,14}(\.[A-Z0-9-]{1,8})?$")

# Onboarding 2.0 (2026-11-15, Diego): "mostrar valor de lo que viene dentro
# con Explorar ETFs... antes de crearte una cuenta... pero sin meterlo como
# guest, sino como parte del onboarding" — a real preview inside the
# Personalización flow, not the full guest-mode Explorer. A fixed, tiny
# whitelist (not every ticker, unlike the real /{ticker} route) keeps this
# genuinely a curated preview rather than a backdoor around the auth
# requirement every other /api/etf/* route has.
_PREVIEW_TICKERS = ("VOO", "QQQ", "VXUS")


@router.get("/categories")
@limiter.limit("20/minute")
async def get_etf_categories(request: Request, user: dict = Depends(get_current_user)):
    """Curated, explicitly limited category buckets — see categories.py's
    docstring for why these are hand-picked rather than inferred."""
    import asyncio
    categories = await asyncio.to_thread(get_categories)
    return {"categories": categories}


@router.get("/search")
@limiter.limit("30/minute")
async def search_etf(request: Request, q: str = "", limit: int = 30, offset: int = 0, user: dict = Depends(get_current_user)):
    """Paginated search over FMP's worldwide ETF directory, with a
    provider-verified exact-ticker fallback for newly listed funds."""
    q = (q or "").strip()
    limit = max(1, min(limit, 100))
    offset = max(0, min(offset, 10000))
    if len(q) < 1:
        return {"query": q, "results": [], "offset": offset, "limit": limit, "has_more": False}
    import asyncio
    results = await asyncio.to_thread(search_etf_universe, q, limit + 1, offset)
    has_more = len(results) > limit
    return {"query": q, "results": results[:limit], "offset": offset, "limit": limit, "has_more": has_more}


_MAX_CARDS_PER_REQUEST = 6
_CARD_FETCH_CONCURRENCY = 3


@router.get("/cards")
@limiter.limit("20/minute")
async def get_etf_cards(request: Request, tickers: str = "", lang: str = "es", user: dict = Depends(get_current_user)):
    """Enriched-card data for the Explorer — Fase 2B redesign. Capped at
    _MAX_CARDS_PER_REQUEST per call (the frontend's "cargar más" loads the
    next batch as a separate request, never more at once) and fetched
    with bounded concurrency (_CARD_FETCH_CONCURRENCY) so one request
    can't fire off an unbounded burst of FMP calls — each ticker's
    underlying data is cached 24h after its first fetch regardless.

    Returns one entry per requested ticker, success or a clearly-marked
    unavailable one — never silently drops a ticker from the response."""
    requested = [t.strip().upper() for t in tickers.split(",") if t.strip()][:_MAX_CARDS_PER_REQUEST]
    if not requested:
        return {"cards": []}
    for t in requested:
        if not _TICKER_RE.match(t):
            raise HTTPException(status_code=400, detail=f"'{t}' no parece un símbolo de ticker válido")

    import asyncio
    semaphore = asyncio.Semaphore(_CARD_FETCH_CONCURRENCY)

    async def _fetch_one(ticker: str) -> dict:
        async with semaphore:
            try:
                return await asyncio.to_thread(get_etf_card_summary, ticker, True, lang)
            except NotAnETFError:
                return {"ticker": ticker, "available": False, "reason": "not_etf"}
            except Exception:
                logger.exception("etf route: get_etf_card_summary(%s) raised unexpectedly", ticker)
                return {"ticker": ticker, "available": False, "reason": "unavailable"}

    cards = await asyncio.gather(*(_fetch_one(t) for t in requested))
    for c in cards:
        c.setdefault("available", True)
    return {"cards": cards}


@router.get("/compare")
@limiter.limit("15/minute")
async def compare_etf_route(request: Request, tickers: str = "", lang: str = "es", user: dict = Depends(get_current_user)):
    """Fase 3A, Etapa 1 — educational ETF comparator (backend only, no UI
    yet). Reuses get_etf_overview()'s cache entirely — comparing 2-3
    tickers already visited in the ficha individual costs zero new FMP
    calls. 400 for a malformed ticker, wrong count, or duplicates; never
    silently drops a requested ticker — one that isn't an ETF or whose
    fetch fails shows up in the response's `unavailable` list instead."""
    requested = [t.strip().upper() for t in tickers.split(",") if t.strip()]
    if len(requested) < MIN_COMPARE or len(requested) > MAX_COMPARE:
        raise HTTPException(status_code=400, detail=f"Se requieren entre {MIN_COMPARE} y {MAX_COMPARE} tickers para comparar.")
    if len(set(requested)) != len(requested):
        raise HTTPException(status_code=400, detail="No se puede comparar un ticker consigo mismo — hay tickers duplicados.")
    for t in requested:
        if not _TICKER_RE.match(t):
            raise HTTPException(status_code=400, detail=f"'{t}' no parece un símbolo de ticker válido")

    import asyncio
    try:
        result = await asyncio.to_thread(compare_etfs, requested, lang, True)
    except ComparisonValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        logger.exception("etf route: compare_etfs(%s) raised unexpectedly", requested)
        raise HTTPException(status_code=503, detail="No pudimos generar la comparación en este momento. Intenta de nuevo en unos segundos.")

    return result


@router.get("/preview")
@limiter.limit("30/minute")
async def get_etf_preview(request: Request, ticker: str = "VOO", lang: str = "es"):
    """No-auth counterpart of GET /{ticker}, restricted to _PREVIEW_TICKERS —
    real data from the same engine, just for a fixed small set, so a
    first-time visitor can see one genuine ETF ficha inside onboarding
    before being asked to create an account. Not a general-purpose public
    ETF lookup: unlike /{ticker}, an unlisted symbol here is a 400, not a
    503/real-data attempt."""
    ticker = (ticker or "").strip().upper()
    if ticker not in _PREVIEW_TICKERS:
        raise HTTPException(status_code=400, detail=f"'{ticker}' no está disponible en la vista previa.")

    import asyncio
    try:
        overview = await asyncio.to_thread(get_etf_overview, ticker, True, lang)
    except NotAnETFError:
        raise HTTPException(status_code=503, detail=f"No pudimos obtener los datos de {ticker} en este momento. Intenta de nuevo en unos segundos.")
    except Exception:
        logger.exception("etf route: get_etf_preview(%s) raised unexpectedly", ticker)
        raise HTTPException(status_code=503, detail=f"No pudimos obtener los datos de {ticker} en este momento. Intenta de nuevo en unos segundos.")

    if len(overview["data_quality"]["missing_fields"]) >= 7:
        raise HTTPException(status_code=503, detail=f"No pudimos obtener los datos de {ticker} en este momento. Intenta de nuevo en unos segundos.")

    return overview


# Must come AFTER /categories, /search, /compare and /preview — a literal
# path segment always matches before this catch-all {ticker} path
# parameter in FastAPI's routing, but keeping declaration order correct
# here too avoids ever depending on that implementation detail.
@router.get("/{ticker}")
@limiter.limit("20/minute")
async def get_etf(request: Request, ticker: str, lang: str = "es", user: dict = Depends(get_current_user)):
    """Returns get_etf_overview()'s structured result for `ticker`. 422 if
    it isn't an ETF, 400 for a malformed ticker, 503 if every provider
    call failed (degrades, never a raw 500)."""
    ticker = (ticker or "").strip().upper()
    if not ticker or not _TICKER_RE.match(ticker):
        raise HTTPException(status_code=400, detail=f"'{ticker}' no parece un símbolo de ticker válido")

    import asyncio
    try:
        overview = await asyncio.to_thread(get_etf_overview, ticker, True, lang)
    except NotAnETFError:
        raise HTTPException(
            status_code=422,
            detail={"is_etf": False, "ticker": ticker, "message": f"{ticker} no se clasifica como un ETF."},
        )
    except Exception:
        logger.exception("etf route: get_etf_overview(%s) raised unexpectedly", ticker)
        raise HTTPException(status_code=503, detail=f"No pudimos obtener los datos de {ticker} en este momento. Intenta de nuevo en unos segundos.")

    if len(overview["data_quality"]["missing_fields"]) >= 7:
        raise HTTPException(status_code=503, detail=f"No pudimos obtener los datos de {ticker} en este momento. Intenta de nuevo en unos segundos.")

    return overview
