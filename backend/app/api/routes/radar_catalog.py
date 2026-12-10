# Nuvos Radar — dynamic published-instruments catalog (Radar Mobile
# parity audit, 2026-12-09, Fase 1 — approved contract).
#
# Replaces, for any NEW caller (Mobile first), the manually-maintained
# `frontend/web/src/lib/radarConfirmedPublishedTickers.ts` static
# snapshot: instead of a point-in-time list someone has to remember to
# update, this reads the live source of truth
# (`company_qualitative_content`, published + current + real content)
# on every call. Web's own static snapshot is intentionally left
# untouched by this delivery — it exists as its own independent safety
# net against a content-check outage and nothing here changes that.
#
# Public, read-only, same access tier as GET /api/qualitative-content/
# {ticker} (no Depends — this is non-sensitive catalog metadata, not
# user data). Returns ONLY: ticker, officialName (from the existing
# UNIVERSE company-name list, never a live provider call), aliases
# (always [] today — no backend alias/name-catalog table exists yet;
# see module docstring below, not invented), and issuerKey (only
# populated for the one real, already-documented GOOG/GOOGL case; null
# for every other ticker — a general issuer-grouping table does not
# exist in this codebase and none is invented here).
import logging

from fastapi import APIRouter

from app.services import qualitative_content_service as qcs

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/radar", tags=["radar-catalog"])


@router.get("/published-instruments")
async def get_published_instruments():
    """GET /api/radar/published-instruments

    Response: {"instruments": [{"ticker": str, "officialName": str,
    "aliases": list[str], "issuerKey": str | None}, ...]} — sorted by
    ticker, no duplicates. Never 500s: a Supabase failure degrades to
    an empty list (same discipline as every other read in this service),
    so a transient outage here must never block the Mobile/Web search
    bar entirely — callers should treat an empty list as "try again
    shortly", not as "nothing is published".
    """
    catalog = await qcs.get_published_instrument_catalog()

    # Local import (established pattern in this codebase — see
    # app/services/company_names.py, app/services/sector_lookup.py — to
    # avoid a circular import with screener.py, which itself imports from
    # several services). UNIVERSE lookup only, deliberately no Finnhub
    # fallback here (unlike company_names.company_name()) — this is a
    # cheap, no-I/O catalog endpoint and must never trigger a live
    # provider call just to resolve a display name.
    try:
        from app.api.routes.screener import UNIVERSE
        name_by_ticker = {u["ticker"]: u["name"] for u in UNIVERSE}
    except Exception as exc:
        logger.warning("get_published_instruments: UNIVERSE lookup failed, falling back to bare tickers: %s", exc)
        name_by_ticker = {}

    instruments = [
        {
            "ticker": entry["ticker"],
            "officialName": name_by_ticker.get(entry["ticker"], entry["ticker"]),
            # No backend alias/name-catalog table exists yet (that
            # catalog — officialName + aliases for name/alias search —
            # currently lives only in frontend/web/src/lib/
            # radarCompanyCatalog.ts). Returning [] here is an honest
            # "not available", never a fabricated guess.
            "aliases": [],
            "issuerKey": entry["issuer_key"],
        }
        for entry in catalog
    ]
    return {"instruments": instruments}
