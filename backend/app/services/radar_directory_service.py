"""Nuvos Radar — sector + quality/valuation "chips combinables" directory
(Fase 4, 2026-12-28). Backs `GET /api/market/radar-directory`: one cheap,
cache-first, read-only snapshot of every published Radar ticker's sector,
price, Fair Value verdict and Score Nuvos — so the frontend's chips
("Infravaloradas en Energía", "Alta calidad en Tecnología", ...) can filter
instantly client-side, without a network round trip per click and without
ever recomputing a diagnostic live.

Scope discipline (Diego's Fase 4 authorization):
  - Reads EXCLUSIVELY `company_valuations` (`is_current=True`) for every
    financial field — never a live provider call, never a fresh DCF/
    diagnostic build.
  - Universe is the real published Radar catalog (`get_published_
    instrument_catalog()` — the SAME backend source of truth the Home/
    Radar catalog itself uses), never the full 927-ticker UNIVERSE.
  - Sector/company name come from the static `UNIVERSE` list in
    screener.py (no financial meaning, just labels).

Eligibility-gate decision (Diego, asked explicitly during Fase 4 planning):
`undervalued_screener_service._passes_quality_gate()` — the gate behind
the real "Oportunidades" list — needs `confidence_meter.score` and
`data_quality_flags.debt_cash_missing`, NEITHER of which is persisted on
`company_valuations` or inside its `diagnostic_snapshot`. Reproducing it
exactly would require a second live fetch per ticker, which this endpoint
must never do. Diego chose the "honest approximation with persisted data"
option: a ticker only counts as a valuation-based opportunity when its
persisted `diagnostic_snapshot.valuation.validationStatus == "valid"` (this
already excludes `under_review`/`insufficient_data`/`failed` — the same
family of state `_passes_quality_gate` also guards against) AND the same
±5% noise-band rule the rest of the product already uses for the
undervalued/fair/overvalued badge (`shared.tsx`'s `_valuationStatus`,
ported 1:1 below as `_valuation_verdict`). This is NOT byte-for-byte
`_passes_quality_gate` — it is deliberately a narrower, always-available
signal, documented here so nobody mistakes the two for the same rule.
"""
from __future__ import annotations

import logging
import time
from datetime import datetime, timezone
from typing import Optional

from app.core.cache import cache_get, cache_set
from app.core.database import get_supabase, run_query

logger = logging.getLogger("uvicorn.error")

_CACHE_KEY = "radar_directory:v1"
_CACHE_TTL = 24 * 3600  # 24h — rebuilt lazily on the first request past staleness

# Separate, long-lived fallback copy of the LAST successful build — kept
# apart from `_CACHE_KEY` precisely so that key's own 24h expiry never
# erases the last good snapshot. Only ever read when a rebuild fails after
# `_CACHE_KEY` has gone stale; always rewritten (same payload) whenever
# `_CACHE_KEY` is.
_STALE_FALLBACK_CACHE_KEY = "radar_directory:v1:last_good"
_STALE_FALLBACK_TTL = 30 * 24 * 3600

# Same ±5% "noise, not a real verdict" band as shared.tsx's _valuationStatus
# — ported here so the backend's "undervalued" label can never disagree
# with what the per-ticker page itself would show for the same numbers.
_VERDICT_BAND_PCT = 5.0

# The 6 sectors Fase 4 v1 ships chips for — GICS strings exactly as they
# appear in screener.py's UNIVERSE (and therefore in diagnostic_snapshot's
# own `sector` field), so a typo here would silently zero out a whole chip
# rather than erroring.
SUPPORTED_SECTORS = (
    "Energy", "Technology", "Healthcare", "Utilities", "Industrials", "Materials",
)

# Score Nuvos "alta calidad" threshold — reuses the EXISTING tier boundary
# already shown to users elsewhere (company_diagnostic_service.py's
# `_SCORE_TIER_LABEL_ES/EN`, where 80 is where "Calidad Máxima"/"Top
# Quality" starts). Not a new number invented for this feature.
QUALITY_SCORE_THRESHOLD = 80


def _valuation_verdict(current_price: Optional[float], base_fair_value: Optional[float]) -> tuple[Optional[str], Optional[float]]:
    """Mirrors shared.tsx's `_valuationStatus` exactly: null unless both
    inputs are real positive numbers; ±5% band around fair value reads as
    "fair", not a real verdict."""
    if current_price is None or current_price <= 0 or base_fair_value is None or base_fair_value <= 0:
        return None, None
    if current_price > base_fair_value:
        premium_pct = ((current_price - base_fair_value) / current_price) * 100
        return ("overvalued" if premium_pct >= _VERDICT_BAND_PCT else "fair"), premium_pct
    mos_pct = ((base_fair_value - current_price) / base_fair_value) * 100
    return ("undervalued" if mos_pct >= _VERDICT_BAND_PCT else "fair"), mos_pct


def _entry_for_row(ticker: str, row: dict, label: dict) -> dict:
    """Builds one directory entry. `row` is a `company_valuations` record
    (or {} if the ticker has none yet); `label` is its {name, sector} from
    the static UNIVERSE. Every financial field defaults to None and stays
    None unless a real, valid, persisted number backs it — never a
    fabricated 0/placeholder."""
    snapshot = row.get("diagnostic_snapshot") or {}
    valuation = snapshot.get("valuation") or {}
    validation_status = valuation.get("validationStatus")

    score = snapshot.get("score")
    # A diagnostic_snapshot that genuinely has no `score` key (an older
    # shape, or a snapshot built before the pillar-score field existed)
    # must read exactly like "no diagnostic at all" — never as a 0.
    score_nuvos = score if isinstance(score, (int, float)) else None

    current_price = valuation.get("currentPrice")
    base_fair_value = valuation.get("baseFairValue")
    verdict, mos_pct = (None, None)
    if validation_status == "valid":
        verdict, mos_pct = _valuation_verdict(current_price, base_fair_value)
    # validation_status in ("under_review", "insufficient_data", "failed",
    # None) → verdict/mos_pct stay None, regardless of what the raw
    # currentPrice/baseFairValue numbers happen to be — an unreliable
    # valuation must never present as "infravalorada".

    return {
        "ticker": ticker,
        "name": label.get("name") or ticker,
        "sector": label.get("sector"),
        "price": current_price if validation_status == "valid" else None,
        "intrinsic_value_base": base_fair_value if validation_status == "valid" else None,
        "valuation_verdict": verdict,
        "mos_pct": round(mos_pct, 2) if mos_pct is not None else None,
        "score_nuvos": score_nuvos,
        "valuation_computed_at": snapshot.get("computedAt") if validation_status == "valid" else None,
        "diagnostic_computed_at": snapshot.get("computedAt") if score_nuvos is not None else None,
    }


async def build_radar_directory() -> dict:
    """Fresh build, straight from `company_valuations` + the static
    UNIVERSE labels — no provider calls, no live diagnostic build. Raises
    on a genuine Supabase failure; the caller (get_radar_directory) decides
    whether to fall back to a stale cache or surface a controlled error."""
    from app.services.qualitative_content_service import get_published_instrument_catalog
    from app.api.routes.screener import UNIVERSE
    from app.services.company_valuation_service import normalize_ticker_symbol

    catalog = await get_published_instrument_catalog()
    tickers = sorted({normalize_ticker_symbol(c["ticker"]) for c in catalog if c.get("ticker")})
    if not tickers:
        # An empty published catalog is "try again" (see that function's own
        # docstring), never "there are zero published companies" — same
        # discipline applies one level up: never cache/serve an empty
        # directory as if it were a real, final answer.
        raise RuntimeError("build_radar_directory: published instrument catalog is empty")

    labels_by_ticker = {normalize_ticker_symbol(u["ticker"]): u for u in UNIVERSE}

    db = get_supabase()
    result = await run_query(
        db.table("company_valuations")
        .select("ticker,created_at,diagnostic_snapshot")
        .in_("ticker", tickers)
        .eq("is_current", True)
    )
    rows_by_ticker = {r["ticker"]: r for r in (result.data or [])}

    results = []
    tickers_with_score = 0
    diagnostic_computed_ats: list[str] = []
    valuation_computed_ats: list[str] = []
    for ticker in tickers:
        label = labels_by_ticker.get(ticker, {})
        row = rows_by_ticker.get(ticker, {})
        entry = _entry_for_row(ticker, row, label)
        if entry["score_nuvos"] is not None:
            tickers_with_score += 1
        if entry["diagnostic_computed_at"]:
            diagnostic_computed_ats.append(entry["diagnostic_computed_at"])
        if entry["valuation_computed_at"]:
            valuation_computed_ats.append(entry["valuation_computed_at"])
        results.append(entry)

    return {
        "generated_at": time.time(),
        # Conservative ("not fresher than this"), not optimistic — the
        # OLDEST contributing snapshot, so the disclosed freshness is never
        # more flattering than the actual data backing it. In this
        # architecture price and fair value both live inside the SAME
        # diagnostic_snapshot as the score, so this and
        # diagnostic_data_as_of will usually coincide — they're computed
        # separately anyway since a future data source could decouple them.
        "valuation_data_as_of": min(valuation_computed_ats) if valuation_computed_ats else None,
        "diagnostic_data_as_of": min(diagnostic_computed_ats) if diagnostic_computed_ats else None,
        "total_published_tickers": len(tickers),
        "tickers_with_score": tickers_with_score,
        "tickers_without_score": len(tickers) - tickers_with_score,
        "results": results,
    }


async def get_radar_directory() -> dict:
    """Cache-first read used by the API route. Serves the cached snapshot
    unconditionally when present (TTL handles staleness). On a cache miss,
    builds once; if that build fails, falls back to the last known-good
    snapshot (`_STALE_FALLBACK_CACHE_KEY`, 30-day TTL, independent of the
    24h main cache) rather than losing it. Raises ONLY when there is
    neither a fresh build nor any prior good snapshot at all — the route
    turns that into a controlled 503, never an empty-looking 200."""
    cached = cache_get(_CACHE_KEY)
    if cached is not None:
        return cached

    try:
        fresh = await build_radar_directory()
    except Exception as exc:
        logger.error("get_radar_directory: rebuild failed, falling back to last known-good snapshot: %s", exc, exc_info=True)
        stale = cache_get(_STALE_FALLBACK_CACHE_KEY)
        if stale is not None:
            return stale
        logger.error("get_radar_directory: no prior snapshot exists either — nothing to serve")
        raise

    cache_set(_CACHE_KEY, fresh, _CACHE_TTL)
    cache_set(_STALE_FALLBACK_CACHE_KEY, fresh, _STALE_FALLBACK_TTL)
    return fresh
