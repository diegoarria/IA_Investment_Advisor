"""
Undervalued Stocks Screener
============================
Runs the real deterministic DCF/fundamental-analysis engine
(fundamental_analysis_service.get_fundamental_analysis) across the curated
ticker universe (screener.py's UNIVERSE) and caches the ones with a real
positive margin of safety — this is a genuinely different tool than the
existing screener.py endpoints, which layer an LLM narrative over live
Finnhub metrics, not the DCF engine.

Precomputed on a weekly schedule (see worker.py's job_refresh_undervalued_
screener) because get_fundamental_analysis makes several real API calls per
ticker — running it live across ~150 tickers on every request would be far
too slow. The user-facing read (get_undervalued) is cache-only, fast.

Two self-heal mechanisms guarantee the list is never empty (a fresh deploy,
a flushed cache, or a missed weekly run should never show a blank screen):
1. worker.py runs a full refresh once at startup if the cache is empty,
   instead of waiting for the next scheduled Sunday run.
2. The read path (get_undervalued, called from the API endpoint and the
   chat trigger) triggers a smaller, faster BOOTSTRAP scan (a subset of the
   universe) synchronously if the cache is still completely empty — slower
   than a normal cache read, but only ever happens once, and the full
   weekly job overwrites it with the complete/accurate scan on schedule.
"""

from __future__ import annotations

import asyncio
import copy
import logging
from typing import Optional

from app.core.cache import cache_set, cache_get_with_ts, cache_get, cache_delete, acquire_lock, release_lock

logger = logging.getLogger(__name__)


def _market_currently_open_et() -> bool:
    """Intraday check (9:30am-4:00pm ET, Mon-Fri) — duplicated from
    worker.py's own helper of the same name (not imported, to avoid a
    circular import: worker.py already imports from this module) so
    refresh_if_empty_on_startup can avoid colliding with time-sensitive
    price alerts. See that function's 2026-12-17 comment."""
    import pytz
    from datetime import datetime
    now_et = datetime.now(pytz.timezone("America/New_York"))
    if now_et.weekday() >= 5:
        return False
    open_t  = now_et.replace(hour=9, minute=30, second=0, microsecond=0)
    close_t = now_et.replace(hour=16, minute=0, second=0, microsecond=0)
    return open_t <= now_et <= close_t

# v8 — bumped for methodology audit round 5 — mandatory per-share Fair
# Value Engine (see /Users/diegoarria/.claude/plans/cosmic-munching-
# crown.md): GQV's growth-evidence hierarchy now has a new top-priority
# per-share-compounded tier (real revenue CAGR × real buyback yield),
# replacing the old EPS-CAGR-based buyback discount for companies with
# real share-count history — changes `fair_pe`/Bear-Base-Bull scenarios
# for real tickers, especially buyback-heavy ones (AAPL, META, ACN). Also
# the legacy DCF scenarios and Reverse DCF now use a real per-year
# shrinking share count instead of one averaged scalar. A v7 entry
# predates all of this.
# v7 — bumped for methodology audit round 3 (see /Users/diegoarria/.claude/
# plans/cosmic-munching-crown.md): ROIC now falls back to operating
# invested capital when buyback-compressed equity would otherwise blow it
# up unbounded (real case: 1500%+), changing `avg_roic_pct` for affected
# tickers. A v6 entry predates this guard.
# v6 — bumped for methodology audit round 2 (see /Users/diegoarria/.claude/
# plans/cosmic-munching-crown.md): net cash now includes Long Term
# Investments (was understating real liquidity for companies like Apple
# that hold long-duration marketable securities), affecting net-cash-
# dependent multiples (EV/EBITDA, EV/FCF). Also adds real forward P/E and
# P/E-on-normalized-earnings fields. A v5 entry predates all of this.
# v5 — bumped for the FCF maintenance/growth-CapEx normalization fix (see
# /Users/diegoarria/.claude/plans/cosmic-munching-crown.md, methodology
# audit of the external feedback email): `_fcf_margin_adjustment`'s input
# now uses maintenance-capex-only FCF instead of OCF-minus-total-CapEx,
# which changes the Fair P/E — and therefore the Fair Value scenarios —
# for any capex-heavy candidate (e.g. AI-infra/data-center names). A v4
# entry was built with the old, undifferentiated FCF margin.
# v4 — bumped for Nuvos Fair Value Engine V2 Phases 1-4 (2026-08-12/13, see
# /Users/diegoarria/.claude/plans/cosmic-munching-crown.md): Phase 1 changed
# REAL fair-value outputs for real tickers (structural earnings states now
# reclassify several companies from "elevated" to "structurally_elevated",
# changing `high_growth_years`/moat duration and the resulting Bear/Base/
# Bull scenarios — e.g. MELI, TDG, FICO, WMT, META); Phases 2-4 added new
# fields entirely absent from any older cached entry (`business_economics`,
# `uncertainty_profile`, `outlier_flags`). A v3 entry has none of this —
# without this bump, Oportunidades keeps serving pre-Phase-1 fair values and
# is missing every Phase 2-4 field for up to 8 more days (this cache's TTL).
# v2 — bumped for the Nuvos Fair Value Engine (Growth + Quality + Value)
# becoming PRIMARY over the DCF (see /Users/diegoarria/.claude/plans/
# cosmic-munching-crown.md): `_build_candidate` now sources
# `intrinsic_value_base`/`margin_of_safety_pct`/`confidence_meter` through
# `_primary_valuation` (GQV first, DCF fallback) instead of the DCF's own
# scenarios unconditionally. A v1 cache entry was built by the old logic —
# without this bump, Oportunidades keeps serving DCF-only candidates for up
# to 8 more days (this cache's TTL) after the code changed.
# v9 — bumped 2026-09-06, same reason as company_diagnostic's v10 bump:
# dual-track engine (earnings + FCF/DCF recovery blend) became PRIMARY
# over the old P/E-only engine, plus ~10 sector-specific fixes landed the
# same day (BRK.B P/B clamp, REIT exclusion actually working, cyclical
# margin floor, CROX/turnaround gate, LIN/XOM fair-P/E band widening,
# TRGP structural-improvement detection, BABA/NVO FX fixes, TTVO legacy-
# DCF gate, historical P/E recency-weighting). A v8 entry was built with
# the pre-rewrite engine — without this bump, Oportunidades keeps serving
# stale fair values/margin-of-safety for up to 8 more days (this cache's
# TTL) after the code changed.
CACHE_KEY = "undervalued_screener:v9"
CACHE_TTL = 8 * 24 * 3600      # slightly over a week — one missed weekly run doesn't go stale/empty
BOOTSTRAP_TTL = 24 * 3600      # short-lived — the next full weekly/startup refresh supersedes this
# Cost optimization (see /Users/diegoarria/.claude/plans/cosmic-munching-
# crown.md) — holds {batch_id, all_results} between submitting the weekly
# blurb Batch and the poll job finalizing it. TTL is generous (48h, well
# above Anthropic's worst-case 24h batch SLA) so a slow batch never loses
# its pending state before it completes.
_PENDING_BATCH_CACHE_KEY = "undervalued_screener:pending_batch:v1"
_PENDING_BATCH_TTL = 48 * 3600

# Diego, 2026-09-07: "no solo las de margen de seguridad positivo, me
# refiero a todas las empresas del sector" — the Oportunidades sector-
# browse list should show the WHOLE sector, not just real (positive-MOS,
# quality-gate-passing) candidates. Separate cache key/list from CACHE_KEY
# on purpose: CACHE_KEY (and every existing reader of get_undervalued —
# the free-tier teaser count, the featured/AI-enriched carousel, chat's
# context block) must keep meaning "genuine opportunities only," so this
# doesn't touch that filter at all. Built from the SAME weekly scan's
# analysis_cache (see refresh_undervalued_screener) — every ticker in
# UNIVERSE is already fetched there regardless of its MOS sign, so this
# roster costs zero extra get_fundamental_analysis calls.
FULL_ROSTER_CACHE_KEY = "undervalued_screener_full_roster:v1"

# Diego's explicit request (Aug 15) — the Fair Value formula (DCF/GQV
# methodology) is being tuned frequently right now, and EVERY tuning pass
# used to bump CACHE_KEY, which forced the AI blurb to regenerate too
# (real Claude spend) even though the blurb's own prompt/logic never
# changed — the blurb just happened to live bundled in the same versioned
# cache entry as the math. This per-ticker cache is independent of
# CACHE_KEY entirely: it survives any number of formula/CACHE_KEY bumps,
# and is only invalidated by the same real signal as everywhere else in
# this file — the company actually reporting new earnings. Bump
# _BLURB_CACHE_VERSION (separately from CACHE_KEY) only when the BLURB
# PROMPT ITSELF changes.
_BLURB_CACHE_VERSION = "v1"
_BLURB_CACHE_TTL = 100 * 24 * 3600  # long-lived ceiling — real invalidation is the earnings-period check, not this TTL


def _blurb_cache_key(ticker: str) -> str:
    return f"undervalued_screener:blurb:{_BLURB_CACHE_VERSION}:{ticker}"
_BOOTSTRAP_LIMIT = 44          # small subset so a cold-cache request stays reasonably fast — ~4 per GICS sector via _diverse_bootstrap_sample, now that UNIVERSE is the full S&P 500 (bumped from 20, which was fine for the old ~183-ticker curated list but too thin for real sector spread here)
_MAX_PER_SECTOR = 5            # never more than 5 candidates from the same sector in the results shown

_FEATURED_POOL_SIZE = 15  # rotate among the top N by composite_score — stays within "genuinely strong" candidates
_FEATURED_COUNT = 5       # how many appear first each week


_WEAK_DIMENSION_THRESHOLD = 40  # below this on any of these dimensions, flag it — a real value-trap signal, not just "cheap"
_WEAK_DIMENSIONS = [
    ("financial_strength", "Financial Strength"),
    ("predictability", "Predictability"),
]


def _reasonable_range(center: Optional[float], spread_pp: float) -> Optional[dict]:
    if center is None:
        return None
    return {"low": round(center - spread_pp, 1), "high": round(center + spread_pp, 1)}


def build_dcf_guidance(dcf: Optional[dict], thesis_scores: Optional[dict]) -> Optional[dict]:
    """Grounds the DCF calculator's growth/discount/terminal-growth sliders
    in the SAME real numbers Nuvos's own valuation engine already computed
    for this ticker — never a generic placeholder, never fabricated
    "Buffett wisdom" text. Two methodologies exist (see
    valuation.financial_engine.build_financial_fair_value — Residual
    Income/Excess Return — for banks/insurers vs. the standard two-stage
    FCF DCF for everyone else), normalized here into one shape so the
    frontend doesn't need to special-case which one ran.

    Also computes a "reasonable range" (low/high, in percentage points) per
    assumption — the basis for the assumption assistant's 🟢🟡🔴 stoplight,
    which the frontend evaluates live as the user drags a slider (no
    round-trip per drag):
    - Growth: width scales INVERSELY with predictability — a highly
      predictable business (100/100) gets a tight ±1.5pp band; an
      unpredictable one gets up to ±5pp. Never a fixed number for every
      company, per the "no reglas fijas" requirement.
    - Discount rate: fixed ±1.5pp — WACC is already objectively computed
      (real CAPM inputs), so it doesn't get less certain just because the
      business quality is lower; a lower-quality company's higher risk is
      already reflected IN the WACC itself (higher beta/leverage), not in
      how wide a band we draw around it.
    - Terminal growth: fixed ±0.5pp — perpetual growth above roughly 4-5%
      (exceeding real long-run GDP forever) is a classic DCF modeling error
      regardless of which company it is, so this band stays deliberately
      narrow for everyone.

    Returns None only when `dcf` itself is missing — every field inside is
    already a real, previously-computed number (or None if that specific
    sub-computation wasn't available), never guessed here."""
    if not dcf:
        return None
    scenarios = dcf.get("scenarios") or {}
    base = scenarios.get("base") or {}
    growth_buildup = dcf.get("growth_buildup") or {}
    market_expectations = dcf.get("market_expectations") or {}
    thesis_scores = thesis_scores or {}

    suggested_g = base.get("stage1_growth_pct")
    suggested_r = base.get("discount_rate_pct") or dcf.get("base_discount_rate_pct")
    suggested_gt = dcf.get("terminal_growth_pct")
    predictability = thesis_scores.get("predictability")

    g_spread = 1.5 + (100 - predictability) / 100 * 3.5 if predictability is not None else 3.0

    return {
        "methodology": dcf.get("methodology", "two_stage_fcf"),
        "suggested_g": suggested_g,
        "suggested_r": suggested_r,
        "suggested_gt": suggested_gt,
        "g_range": _reasonable_range(suggested_g, g_spread),
        "r_range": _reasonable_range(suggested_r, 1.5),
        "gt_range": _reasonable_range(suggested_gt, 0.5),
        "historical_growth_pct": growth_buildup.get("historical_growth_pct"),
        "moat_adjustment_pct": growth_buildup.get("moat_adjustment_pct"),
        "avg_roic_pct": growth_buildup.get("avg_roic_pct"),
        "avg_roe_pct": dcf.get("avg_roe_pct"),
        "market_implied_growth_pct": market_expectations.get("market_implied_growth_pct"),
        "business_quality": thesis_scores.get("business_quality"),
        "predictability": predictability,
        "financial_strength": thesis_scores.get("financial_strength"),
        "growth_outlook": thesis_scores.get("growth_outlook"),
        "management_capital_allocation": thesis_scores.get("management_capital_allocation"),
    }


def _weak_dimension(thesis_scores: Optional[dict]) -> Optional[dict]:
    """Real signal (from the same Investment Thesis Scorecard already
    computed, not a new estimate) that a high margin of safety might be a
    value trap rather than a genuine bargain — flags the weakest dimension
    below the threshold. Returns the raw {label, score} instead of a
    formatted string so the caller can render it in the requested language
    at read time (see _format_weak_dimension_warning) rather than baking a
    single language in at scan time."""
    if not thesis_scores:
        return None
    worst_label, worst_score = None, 100
    for key, label in _WEAK_DIMENSIONS:
        score = thesis_scores.get(key)
        if score is not None and score < _WEAK_DIMENSION_THRESHOLD and score < worst_score:
            worst_label, worst_score = label, score
    return {"label": worst_label, "score": worst_score} if worst_label else None


def _format_weak_dimension_warning(weak_dimension: Optional[dict], lang: str) -> Optional[str]:
    if not weak_dimension:
        return None
    suffix = "low" if lang == "en" else "bajo"
    return f"{weak_dimension['label']} {suffix} ({weak_dimension['score']}/100)"


# Below this Confidence Meter score (see confidence_engine.py, whose own
# "Especulativo" label starts at 45), the fair-value number is too uncertain
# to publish as a Nuvos "Oportunidad" — mostly thin/short data, not a real
# signal. Combined with debt_cash_missing (financial statements the provider
# genuinely didn't send, not real zeros — see fundamental_analysis_service.py's
# debt/cash read), this is the data-quality gate: better to show fewer,
# trustworthy candidates than many with a possibly-wrong intrinsic value.
_MIN_CONFIDENCE_SCORE = 35
_SCAN_MAX_WORKERS = 10  # bounded concurrency for the S&P 500-sized scan — see _scan's docstring


def _passes_quality_gate(confidence_meter: Optional[dict], data_quality_flags: Optional[dict]) -> bool:
    confidence = confidence_meter or {}
    score = confidence.get("score")
    if score is not None and score < _MIN_CONFIDENCE_SCORE:
        return False
    if (data_quality_flags or {}).get("debt_cash_missing"):
        return False
    return True


def _primary_valuation(dcf: dict) -> dict:
    """Nuvos Fair Value Engine (Growth + Quality + Value) — see
    /Users/diegoarria/.claude/plans/cosmic-munching-crown.md — is primary
    for Oportunidades when it produced a real, gate-passed result for this
    ticker; falls back to the DCF + exit-multiple model's own numbers
    otherwise. Never silently drops a ticker from consideration just
    because GQV alone couldn't value it (negative EPS, short history,
    financial sector) when the DCF still can — a thinner Oportunidades
    list is a worse outcome than showing the best available real number."""
    gqv = dcf.get("gqv_fair_value")
    if gqv and gqv.get("status") == "ok" and gqv.get("scenarios"):
        s = gqv["scenarios"]
        # Diego, 2026-09-24: "escenarios pesimistas, base y optimista" —
        # bear/bull pulled from the SAME scenario set `base` and
        # margin_of_safety_pct already come from, instead of the
        # unrelated `fair_value_range` (a DIFFERENT valuation engine's
        # output — could genuinely disagree with GQV's own base value,
        # exactly the "los datos deben coincidir" problem from earlier).
        return {
            "intrinsic_value_base": s["base"]["fair_value_per_share"],
            "intrinsic_value_conservative": (s.get("bear") or {}).get("fair_value_per_share"),
            "intrinsic_value_optimistic": (s.get("bull") or {}).get("fair_value_per_share"),
            "margin_of_safety_pct": s.get("margin_of_safety_pct"),
            "confidence_meter": gqv.get("confidence_meter"),
            "valuation_source": "gqv",
        }
    # Priority 3 (methodology audit) — `dcf["scenarios"]` can now genuinely
    # be None (GQV-without-DCF fallback path, e.g. MU, when GQV ALSO
    # couldn't produce a result) — `.get()` chains, never direct indexing,
    # so a double-failure degrades to honest Nones instead of a KeyError.
    # Here (GQV unavailable), fair_value_range IS the same DCF engine that
    # produced `base` below — low/high are its real bear/bull, not a
    # mismatched second model.
    fvr = dcf.get("fair_value_range") or {}
    return {
        "intrinsic_value_base": (dcf.get("scenarios") or {}).get("base", {}).get("intrinsic_value_per_share"),
        "intrinsic_value_conservative": fvr.get("low"),
        "intrinsic_value_optimistic": fvr.get("high"),
        "margin_of_safety_pct": dcf.get("margin_of_safety_pct"),
        "confidence_meter": dcf.get("confidence_meter"),
        "valuation_source": "dcf",
    }


def _build_candidate(entry: dict, data: Optional[dict]) -> Optional[dict]:
    """Turns one ticker's raw get_fundamental_analysis() result into an
    Oportunidades candidate, or None when it doesn't qualify — either no
    real positive margin of safety, or the data-quality gate above rejects
    it. Split out of _scan so the threaded scan below can call this from
    worker threads without touching shared state."""
    dcf = data.get("dcf") if data else None
    if not dcf:
        return None
    primary = _primary_valuation(dcf)
    mos = primary["margin_of_safety_pct"]
    if mos is None or mos <= 0 or not _passes_quality_gate(primary["confidence_meter"], dcf.get("data_quality_flags")):
        return None
    thesis_scores = data.get("thesis_scores")
    _fcf_trend_vals = [v for v in (data.get("fcf_trend") or []) if v is not None]
    price = data.get("current_price")
    shares_out = dcf.get("shares_outstanding")
    market_cap = price * shares_out if price and shares_out else None
    return {
        "ticker": entry["ticker"],
        "company_name": data.get("company_name"),
        "sector": entry.get("sector"),
        "price": price,
        "change_pct": data.get("change_pct"),
        "exchange": data.get("exchange"),
        "market_cap": market_cap,
        "intrinsic_value_base": primary["intrinsic_value_base"],
        "intrinsic_value_conservative": primary.get("intrinsic_value_conservative"),
        "intrinsic_value_optimistic": primary.get("intrinsic_value_optimistic"),
        "margin_of_safety_pct": mos,
        "valuation_source": primary["valuation_source"],
        "composite_score": data.get("composite_score"),
        "fair_value_range": dcf.get("fair_value_range"),
        "confidence_meter": primary["confidence_meter"],
        "implied_growth_pct": dcf.get("implied_growth_pct"),
        "market_expectations": dcf.get("market_expectations"),
        "yearly_detail": dcf.get("yearly_detail"),
        "pv_of_fcf_sum": dcf.get("pv_of_fcf_sum"),
        "pv_of_terminal_value": dcf.get("pv_of_terminal_value"),
        "enterprise_value": dcf.get("enterprise_value"),
        "total_debt": dcf.get("total_debt"),
        "cash": dcf.get("cash"),
        "current_fcf": _fcf_trend_vals[-1] if _fcf_trend_vals else None,
        "net_cash": (dcf.get("cash") or 0) - (dcf.get("total_debt") or 0),
        "shares_outstanding": shares_out,
        "dcf_assumptions": build_dcf_guidance(dcf, thesis_scores),
        "momentum": None,  # only computed in the full weekly refresh (see refresh_undervalued_screener) — real historical-price fetch, too costly for the bootstrap subset scan
        "thesis_scores": thesis_scores,
        "weak_dimension": _weak_dimension(thesis_scores),
        "liquidity_gate": data.get("liquidity_gate"),
        # AI text (blurb + checklist reasons), keyed by language —
        # filled in during the full weekly refresh only (see
        # refresh_undervalued_screener). get_undervalued() reads
        # the requested language at serve time.
        "blurb_by_lang": {},
        "business_understanding_by_lang": {},
        "checklist_reasons_by_lang": {},
        "checklist_items_real": data.get("checklist_items_real") or [],
    }


def _build_roster_entry(entry: dict, data: Optional[dict]) -> Optional[dict]:
    """Unlike _build_candidate, keeps EVERY scanned ticker regardless of
    margin-of-safety sign or the quality gate — this is a full sector
    directory (see FULL_ROSTER_CACHE_KEY), not a curated opportunity list.
    Still None when the real data fetch itself failed outright (no
    fabricated placeholder row) or there's no DCF to derive a base fair
    value from at all."""
    if not data:
        return None
    dcf = data.get("dcf") or {}
    intrinsic_value_base = _primary_valuation(dcf).get("intrinsic_value_base") if dcf else None
    price = data.get("current_price")
    shares_out = dcf.get("shares_outstanding")
    market_cap = price * shares_out if price and shares_out else None
    return {
        "ticker": entry["ticker"],
        "company_name": data.get("company_name"),
        "sector": entry.get("sector"),
        "price": price,
        "intrinsic_value_base": intrinsic_value_base,
        "market_cap": market_cap,
    }


def get_sector_roster(sector: str) -> dict:
    """Cache-only read of EVERY real company in one GICS sector — ticker,
    company name, current price, base fair value — no margin-of-safety
    filter, unlike get_undervalued(). Populated by the same weekly full
    refresh (refresh_undervalued_screener), so it goes stale/empty exactly
    the same way; an empty list means "not refreshed yet" (or a real fetch
    failure for every ticker in that sector), never "no companies in this
    sector" — GICS sectors here are never actually empty."""
    results, ts = cache_get_with_ts(FULL_ROSTER_CACHE_KEY)
    results = results or []
    if sector:
        results = [r for r in results if (r.get("sector") or "").lower() == sector.lower()]
    results.sort(key=lambda r: r["ticker"])
    return {"results": results, "generated_at": ts or 0}


def _scan_roster(tickers: list[dict]) -> list[dict]:
    """_scan's counterpart for the full roster — same real, blocking
    get_fundamental_analysis fetch per ticker (bounded thread pool), but
    keeps EVERY ticker via _build_roster_entry instead of filtering to
    positive-MOS candidates via _build_candidate. Used for the live,
    on-demand per-sector fill below — never for the full-universe weekly
    refresh, which builds the roster as a side effect of its own _scan()
    call instead (see refresh_undervalued_screener)."""
    import concurrent.futures
    from app.services.fundamental_analysis_service import get_fundamental_analysis

    def _fetch_one(entry: dict):
        try:
            data = get_fundamental_analysis(entry["ticker"], _compute_peer_dependent_data=False)
            return entry, data, None
        except Exception as exc:
            return entry, None, exc

    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=_SCAN_MAX_WORKERS) as executor:
        futures = [executor.submit(_fetch_one, entry) for entry in tickers]
        for future in concurrent.futures.as_completed(futures):
            entry, data, exc = future.result()
            if exc is not None:
                logger.warning("undervalued_screener_service: roster fetch %s failed: %s", entry["ticker"], exc)
                continue
            built = _build_roster_entry(entry, data)
            if built is not None:
                results.append(built)
    return results


def get_or_build_sector_roster(sector: str) -> dict:
    """get_sector_roster's live-fill fallback (Diego, 2026-09-08: the
    weekly/admin-triggered full-universe refresh proved unreliable under
    Railway's own constraints — build ONE sector on demand instead,
    scoped to just that sector's ~30-170 tickers, same pattern as the
    Earnings screen's on-demand per-ticker fetch, not a 930-ticker batch
    job). Cache-first: only live-scans when this sector genuinely has no
    cached roster entries yet. The result is merged into the SAME
    FULL_ROSTER_CACHE_KEY the weekly refresh writes (replacing only this
    sector's slice, leaving every other sector's cached entries intact)
    — so each sector only ever needs this live scan once (until the
    8-day TTL or the next real weekly refresh), and browsing sector by
    sector progressively fills the whole cache without ever needing the
    full-universe job to succeed."""
    import time

    cached = get_sector_roster(sector)
    if cached["results"]:
        return cached

    from app.api.routes.screener import UNIVERSE
    sector_tickers = [u for u in UNIVERSE if (u.get("sector") or "").lower() == (sector or "").lower()]
    if not sector_tickers:
        return cached  # not a real sector name — nothing to scan, honest empty result

    logger.info("undervalued_screener_service: full roster empty for sector=%s, live-scanning %d tickers", sector, len(sector_tickers))
    fresh = _scan_roster(sector_tickers)
    fresh.sort(key=lambda r: r["ticker"])

    existing, _ = cache_get_with_ts(FULL_ROSTER_CACHE_KEY)
    existing = existing or []
    merged = [r for r in existing if (r.get("sector") or "").lower() != (sector or "").lower()] + fresh
    cache_set(FULL_ROSTER_CACHE_KEY, merged, CACHE_TTL)
    logger.info("undervalued_screener_service: live-filled %d/%d tickers for sector=%s", len(fresh), len(sector_tickers), sector)

    return {"results": fresh, "generated_at": time.time()}


def _scan(tickers: list[dict], analysis_cache: Optional[dict[str, Optional[dict]]] = None) -> list[dict]:
    """Runs the real DCF engine over the given ticker entries, keeps only
    positive-margin-of-safety results that also pass the data-quality gate
    (_passes_quality_gate), sorted descending. Per-ticker try/except — one
    bad ticker must never abort the whole batch.

    Parallelized with a bounded thread pool (_SCAN_MAX_WORKERS) — this scan
    now covers the full S&P 500 (~500+ tickers, see screener.py's UNIVERSE),
    and each ticker is several real blocking HTTP calls; sequential would
    make the weekly refresh job's duration scale linearly with universe
    size. Callers on the async side must still wrap this in asyncio.to_thread
    (it blocks until every worker thread finishes).

    `analysis_cache`, when passed, is populated with EVERY scanned ticker's
    full analysis (not just the positive-margin-of-safety survivors kept in
    the return value) — a scan of the whole curated universe already
    computes most of what Method 3 (Relative Valuation)'s peer lookups need
    later in the same refresh, so this avoids re-fetching a same-sector
    peer that just isn't itself undervalued right now."""
    import concurrent.futures
    from app.services.fundamental_analysis_service import get_fundamental_analysis

    def _fetch_one(entry: dict):
        try:
            # _compute_peer_dependent_data=False — this scan already runs get_fundamental_
            # analysis for the ENTIRE curated universe (~500+ tickers); doing
            # peer-fetching Consensus for every one of them here would fan out
            # into thousands of extra requests and duplicate the real Consensus
            # pass this module already does below (refresh_undervalued_screener,
            # lines ~325-391), on the smaller already-capped candidate list.
            data = get_fundamental_analysis(entry["ticker"], _compute_peer_dependent_data=False)
            return entry, data, None
        except Exception as exc:
            return entry, None, exc

    results = []
    excluded_by_quality_gate = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=_SCAN_MAX_WORKERS) as executor:
        futures = [executor.submit(_fetch_one, entry) for entry in tickers]
        for future in concurrent.futures.as_completed(futures):
            entry, data, exc = future.result()
            if exc is not None:
                logger.warning("undervalued_screener_service: %s failed: %s", entry["ticker"], exc)
                continue
            if analysis_cache is not None:
                analysis_cache[entry["ticker"]] = data
            dcf = data.get("dcf") if data else None
            if dcf:
                primary = _primary_valuation(dcf)
                mos = primary["margin_of_safety_pct"]
                if mos is not None and mos > 0 and not _passes_quality_gate(primary["confidence_meter"], dcf.get("data_quality_flags")):
                    excluded_by_quality_gate += 1
            candidate = _build_candidate(entry, data)
            if candidate is not None:
                results.append(candidate)
    if excluded_by_quality_gate:
        logger.info(
            "undervalued_screener_service: %d candidate(s) had a real positive margin of safety but were "
            "excluded by the data-quality gate (confidence < %d or missing debt/cash data)",
            excluded_by_quality_gate, _MIN_CONFIDENCE_SCORE,
        )
    # "Best Overall" default — the composite score (real business quality +
    # financial strength + predictability + growth + management, not just
    # discount) beats sorting by margin of safety alone, which rewards a
    # value trap just as readily as a real opportunity. Falls back to
    # margin of safety only for the rare case composite_score couldn't be
    # computed (missing thesis_scores), so a result is never silently
    # dropped for lack of one derived field.
    results.sort(key=lambda r: (r["composite_score"] if r["composite_score"] is not None else -1, r["margin_of_safety_pct"]), reverse=True)
    return results


_CHECKLIST_REASON_KEYS = ["moat", "business_quality", "management_capital_allocation", "financial_strength", "growth_predictability", "valuation"]
_SUPPORTED_LANGS = ("es", "en")


def _finalize_checklist(entry: dict, business_understanding: Optional[dict] = None, checklist_reasons: Optional[dict] = None, lang: str = "es") -> None:
    """Merges checklist item 1 ("Entender el negocio"/"Understanding the
    business" — Claude's judgment, or None if not evaluated) with items 2-7
    (real "stars" ratings, 1-5, computed by fundamental_analysis_service.
    _build_checklist_items) into the final 7-item checklist + average-stars
    score, mutating `entry` in place. If Claude returned `checklist_reasons`
    (see ai_service._CHECKLIST_INSTRUCTIONS), those nuanced ~70-word
    explanations OVERWRITE items 2-7's templated "reason" text — never their
    "stars" rating, which stays the real, deterministic value. The
    internal-only `evidence` field (raw numbers fed to Claude) is stripped
    before the checklist reaches the frontend. Only called on a per-request
    COPY of a cached entry (see get_undervalued) — never on the shared
    cached object, since it destructively pops `checklist_items_real` and
    this needs to run once per requested language, not once ever.

    Uses average stars (not "X/7 passed") deliberately — counting pass/fail
    made an excellent-but-currently-expensive business (e.g. PepsiCo: real
    moat, real quality, just not cheap right now) read as "mediocre" to
    users, the opposite of what the underlying scores say. See
    fundamental_analysis_service._stars_from_score's docstring."""
    items = list(entry.pop("checklist_items_real", []))
    checklist_reasons = checklist_reasons or {}
    for item, key in zip(items, _CHECKLIST_REASON_KEYS):
        reason_text = checklist_reasons.get(key)
        if reason_text:
            item["reason"] = reason_text
        item.pop("evidence", None)
    items.insert(0, business_understanding or {
        "key": "business_understanding",
        "name": "Entender el negocio" if lang != "en" else "Understanding the business",
        "stars": None,
        "reason": "No evaluado en esta carga rápida." if lang != "en" else "Not evaluated in this quick load.",
    })
    rated = [it["stars"] for it in items if it.get("stars") is not None]
    avg_stars = round(sum(rated) / len(rated), 1) if rated else None
    entry["checklist"] = {"items": items, "avg_stars": avg_stars}


def _rotate_featured_order(results: list[dict]) -> list[dict]:
    """Rotates which _FEATURED_COUNT candidates appear FIRST each week, so
    the same 5 tickers aren't glued to the top of "Oportunidades" every
    single week — cycles through the top _FEATURED_POOL_SIZE candidates
    (already sorted by composite_score, so still all genuinely strong
    picks) in fixed-size slices.

    Deliberately stateless: the slice to feature is purely a function of
    the ISO week number, so this needs no extra DB row and is naturally
    idempotent if the weekly refresh job ever reruns mid-week (same week
    number → same featured slice, not a fresh shuffle). Only reorders the
    pool — every real candidate that qualified is still in the list, just
    not always in the first 5 positions."""
    if len(results) <= _FEATURED_COUNT:
        return results
    from datetime import datetime
    import zoneinfo

    pool = results[:_FEATURED_POOL_SIZE]
    rest = results[_FEATURED_POOL_SIZE:]
    num_slices = max(1, len(pool) // _FEATURED_COUNT)
    iso_week = datetime.now(zoneinfo.ZoneInfo("America/New_York")).isocalendar().week
    slice_idx = iso_week % num_slices
    start = slice_idx * _FEATURED_COUNT
    featured = pool[start:start + _FEATURED_COUNT]
    featured_tickers = {r["ticker"] for r in featured}
    remaining_pool = [r for r in pool if r["ticker"] not in featured_tickers]
    return featured + remaining_pool + rest


_REUSABLE_MATH_FIELDS = ("relative_valuation", "historical_valuation", "momentum")
_REUSABLE_BLURB_FIELDS = ("blurb_by_lang", "business_understanding_by_lang", "checklist_reasons_by_lang")


def _partition_featured_by_earnings(featured: list[dict], old_by_ticker: dict[str, dict], get_earnings_period_fn) -> list[dict]:
    """MATH ONLY (relative/historical valuation, momentum) — deliberately
    tied to `old_by_ticker`, i.e. to CACHE_KEY's own version, because a
    CACHE_KEY bump means the math methodology itself changed, so old math
    genuinely can't be trusted. Mutates each entry in place, stamps
    `_earnings_period` either way. Returns the subset needing real
    recomputation. AI blurb reuse is a SEPARATE, CACHE_KEY-independent
    decision — see `_partition_featured_by_blurb_cache` below (Diego's
    Aug 15 request: tuning the Fair Value formula, which bumps CACHE_KEY
    often right now, must never force the AI blurb to regenerate too —
    the blurb didn't change just because the math did)."""
    to_recompute: list[dict] = []
    for entry in featured:
        old = old_by_ticker.get(entry["ticker"])
        try:
            current_period = get_earnings_period_fn(entry["ticker"])
        except Exception as exc:
            logger.warning("undervalued_screener_service: earnings-period check failed for %s: %s", entry["ticker"], exc)
            current_period = None
        if old is not None and current_period is not None and old.get("_earnings_period") == current_period:
            for field in _REUSABLE_MATH_FIELDS:
                if field in old:
                    entry[field] = old[field]
            entry["_earnings_period"] = current_period
        else:
            entry["_earnings_period"] = current_period
            to_recompute.append(entry)
    return to_recompute


def _partition_featured_by_blurb_cache(featured: list[dict], get_earnings_period_fn, cache_get_fn) -> list[dict]:
    """AI BLURB ONLY — reused from the independent per-ticker
    `_blurb_cache_key` cache (survives any number of CACHE_KEY/formula
    bumps) whenever the real earnings period still matches, regardless of
    whether the math for that ticker was just recomputed under a new
    CACHE_KEY. Mutates `featured` entries in place with the 3 blurb
    fields when reused. Returns the subset that still needs a real Claude
    call — this, not the math-recompute list, is what
    `refresh_undervalued_screener` submits to the Batch API."""
    to_recompute: list[dict] = []
    for entry in featured:
        ticker = entry["ticker"]
        try:
            current_period = get_earnings_period_fn(ticker)
        except Exception as exc:
            logger.warning("undervalued_screener_service: earnings-period check failed for %s (blurb cache): %s", ticker, exc)
            current_period = None
        cached_blurb = cache_get_fn(_blurb_cache_key(ticker)) if current_period is not None else None
        if cached_blurb is not None and cached_blurb.get("_earnings_period") == current_period and cached_blurb.get("blurb_by_lang"):
            for field in _REUSABLE_BLURB_FIELDS:
                if field in cached_blurb:
                    entry[field] = cached_blurb[field]
        else:
            to_recompute.append(entry)
    return to_recompute


async def refresh_undervalued_screener(submit_blurbs: bool = True) -> None:
    """Full weekly refresh — the entire curated universe (now the real S&P
    500, see screener.py's UNIVERSE). Caches EVERY real positive-margin-of-
    safety + data-quality-gate-passing candidate (potentially 100-200+ once
    the universe grew from ~183 to the full index), not just a handful —
    that full list is what the Oportunidades screen browses/filters. Only
    the per-sector-capped subset (_MAX_PER_SECTOR, `featured=True`) gets the
    expensive per-candidate enrichment below (Relative/Historical Valuation,
    AI blurb in both languages) — that cost stays bounded regardless of how
    large the universe grows, since _MAX_PER_SECTOR × sector count doesn't
    change with it. Non-featured candidates are still real, still DCF-backed
    (see _scan/_build_candidate), just shown with a simpler card (no blurb,
    no relative/historical reference points) — see get_undervalued()'s
    `per_sector_cap` param and OpportunitiesListPanel.tsx on the frontend.

    Generates the AI text (blurb, business-understanding judgment, checklist
    reasons) ONCE PER SUPPORTED LANGUAGE per FEATURED candidate — doubling
    the Claude calls here (still a weekly batch job, not a live request) is
    how English UI users get real, non-mixed-language checklist text instead
    of either always seeing Spanish or paying for a live translation call
    per read. Nothing is finalized into a single "checklist" here — that
    merge happens per-request, per-language, in get_undervalued().

    `submit_blurbs=False` (Diego, 2026-09-11 cost audit) skips submitting a
    new AI blurb batch entirely — the real DCF math/roster still refreshes
    (zero Claude cost either way), candidates needing a fresh blurb just
    keep last week's real one (or none) until the next run with blurbs
    enabled. Used by refresh_if_empty_on_startup so a worker restart/deploy
    — at any hour, including after market close — can never trigger real
    AI spend on its own; only the scheduled Sunday cron (job_refresh_
    undervalued_screener, the default True) and an explicit admin trigger
    actually submit blurbs."""
    from app.api.routes.screener import UNIVERSE, _latest_reported_earnings_period
    analysis_cache: dict[str, Optional[dict]] = {}
    all_results = _scan(UNIVERSE, analysis_cache=analysis_cache)

    # Full sector roster (see FULL_ROSTER_CACHE_KEY) — every ticker this
    # scan just fetched, kept regardless of MOS sign, unlike `all_results`
    # above. Written independently of the blurb-batch pending/finalize
    # dance below since it carries no AI text at all.
    roster = [
        entry for entry in (
            _build_roster_entry(u, analysis_cache.get(u["ticker"])) for u in UNIVERSE
        ) if entry is not None
    ]
    cache_set(FULL_ROSTER_CACHE_KEY, roster, CACHE_TTL)
    logger.info("undervalued_screener_service: full sector roster refreshed, %d/%d tickers", len(roster), len(UNIVERSE))

    featured = _cap_per_sector(all_results, _MAX_PER_SECTOR)
    featured_tickers = {r["ticker"] for r in featured}
    for entry in all_results:
        entry["featured"] = entry["ticker"] in featured_tickers

    # Cost optimization (see /Users/diegoarria/.claude/plans/cosmic-
    # munching-crown.md) — a featured candidate that hasn't reported new
    # earnings since the LAST real refresh gets its relative/historical
    # valuation, momentum, and AI blurb (all 3, both languages) reused
    # VERBATIM from last week instead of recomputed. `_latest_reported_
    # earnings_period` (screener.py, real Finnhub call, 12h-cached) is the
    # same mechanism /quick-analysis and /company-diagnostic already use
    # for "has this company reported since we last cached it" — reused
    # here, not reinvented. Never a guess: only reused when the real
    # period key genuinely matches; a ticker with no real period data
    # (`current_period is None`) always gets recomputed rather than risk
    # silently going stale forever.
    old_results, _ = cache_get_with_ts(CACHE_KEY)
    old_by_ticker = {r["ticker"]: r for r in (old_results or []) if r.get("ticker")}
    to_recompute = _partition_featured_by_earnings(featured, old_by_ticker, _latest_reported_earnings_period)
    logger.info(
        "undervalued_screener_service: %d/%d featured candidates' math reused verbatim (no new earnings since last refresh), %d recomputed",
        len(featured) - len(to_recompute), len(featured), len(to_recompute),
    )

    # AI blurb reuse — deliberately a SEPARATE decision from the math
    # above, sourced from its own CACHE_KEY-independent cache (Diego's
    # Aug 15 request: the Fair Value formula is being tuned frequently
    # right now, and every tuning pass bumps CACHE_KEY — that must never
    # force a real Claude spend to regenerate blurb text that never
    # changed). A ticker whose math just got recomputed under a new
    # CACHE_KEY can still reuse its blurb here if earnings haven't moved.
    to_recompute_blurb = _partition_featured_by_blurb_cache(featured, _latest_reported_earnings_period, cache_get)
    logger.info(
        "undervalued_screener_service: %d/%d featured candidates' AI blurb reused from the independent blurb cache, %d recomputed",
        len(featured) - len(to_recompute_blurb), len(featured), len(to_recompute_blurb),
    )

    # Relative/Historical Valuation — deliberately only run here, on the
    # featured (per-sector-capped, ~30-55 tickers) subset, never in the live
    # quick-analysis path: Relative alone means a full analysis per real
    # peer, and Historical means a real historical-price fetch — exactly the
    # kind of per-request cost this weekly batch job exists to amortize
    # instead. Consensus Engine (which used to blend these with Conservative/
    # Professional DCF here) is retired — Incremento 12, Nuvos AI Fair Value
    # Engine redesign; the single engine's Bear/Base/Bull is what's shown.
    from app.services.relative_valuation_service import compute_relative_valuation
    from app.services.historical_valuation_service import compute_historical_valuation
    from app.services.fundamental_analysis_service import get_financials

    for entry in to_recompute:
        try:
            candidate_data = analysis_cache.get(entry["ticker"]) or {}
            dcf = candidate_data.get("dcf") or {}
            thesis_scores = candidate_data.get("thesis_scores") or {}
            price = entry.get("price")
            shares_out = dcf.get("shares_outstanding") or dcf.get("shares_out")
            total_debt = candidate_data.get("total_debt") or 0
            cash = candidate_data.get("cash") or 0
            sector = entry.get("sector")

            fin = get_financials(entry["ticker"], limit=10)
            income = fin.get("incomeStatement", {}).get("annual", [])
            balance = fin.get("balanceSheet", {}).get("annual", [])
            cashflow = fin.get("cashFlow", {}).get("annual", [])
            n = min(len(income), len(balance), len(cashflow))
            income, balance, cashflow = income[-n:], balance[-n:], cashflow[-n:]
            latest_income = income[-1] if income else {}
            latest_eps = latest_income.get("Diluted EPS") or latest_income.get("Basic EPS")
            latest_ebitda = latest_income.get("EBITDA")
            fcf_trend_vals = [v for v in (candidate_data.get("fcf_trend") or []) if v is not None]
            latest_fcf = fcf_trend_vals[-1] if fcf_trend_vals else None
            industry = next((u["industry"] for u in UNIVERSE if u["ticker"] == entry["ticker"]), None)

            relative = None
            historical = None
            if price and shares_out:
                relative = compute_relative_valuation(
                    entry["ticker"], price, shares_out, latest_eps, latest_ebitda, latest_fcf,
                    total_debt, cash, sector, industry, analysis_cache=analysis_cache,
                )
                if n >= 5:
                    historical = compute_historical_valuation(
                        entry["ticker"], income, balance, cashflow, price, shares_out, total_debt, cash,
                        latest_eps, latest_ebitda, latest_fcf,
                    )

            entry["relative_valuation"] = relative
            entry["historical_valuation"] = historical
            # Nuvos AI Fair Value Engine redesign, Incremento 11 (THE FLIP) —
            # `fair_value_range` is now just this candidate's own Bear/Base/
            # Bull scenarios (already computed by get_fundamental_analysis,
            # on `dcf["nuvos_fair_value"]`); no longer refreshed from this
            # loop's Consensus. Same helper as everywhere else this range
            # is built.
            from app.services.fundamental_analysis_service import combine_fair_value_range
            entry["fair_value_range"] = combine_fair_value_range(dcf.get("nuvos_fair_value"), entry.get("fair_value_range") or {})
        except Exception as exc:
            # NOTE: deliberately does NOT touch entry["current_fcf"] /
            # "net_cash" / "shares_outstanding" / "dcf_assumptions" here —
            # _scan() already set those correctly for every entry, before
            # this relative/historical valuation enrichment step ever runs.
            # A single rate-limited get_financials() call in this loop used
            # to null out the DCF calculator's real inputs for every ticker
            # after it, even though nothing was wrong with them — this
            # except is only about relative/historical valuation failing.
            logger.warning("undervalued_screener_service: valuation engine (relative/historical) failed for %s: %s", entry["ticker"], exc)
            entry["relative_valuation"] = None
            entry["historical_valuation"] = None

        try:
            entry["momentum"] = _compute_momentum(entry["ticker"], entry.get("price"))
        except Exception as exc:
            logger.warning("undervalued_screener_service: momentum failed for %s: %s", entry["ticker"], exc)
            entry["momentum"] = None

    # Cost optimization (see /Users/diegoarria/.claude/plans/cosmic-
    # munching-crown.md) — blurb generation for `to_recompute_blurb` (the
    # CACHE_KEY-independent partition, NOT the math one) now goes through
    # the Anthropic Message Batches API (50% cheaper, plus prompt-caching
    # reads across the batch) instead of a sequential per-call loop. A
    # batch is NOT synchronous — it can take minutes to hours to complete
    # — so this function SUBMITS and returns; a separate poll job
    # (worker.py's job_poll_undervalued_screener_batch, calling
    # `poll_and_finalize_undervalued_screener_batch` below) finalizes the
    # actual CACHE_KEY once the batch is done. Until then, `get_undervalued`
    # keeps serving last week's real cached data — never a half-updated or
    # empty-blurb result.
    batch_pending = False
    # Diego, 2026-09-11 (cost audit): the old check-then-set on
    # _PENDING_BATCH_CACHE_KEY (plain cache_get, then cache_set further
    # down) had a real TOCTOU race — two near-simultaneous callers (an
    # admin manual trigger landing right as the Sunday cron also fires, or
    # two admin clicks from different Railway instances) could both read
    # "nothing pending" before either wrote the key, and both submit a
    # real batch for the same candidates. acquire_lock is the same atomic
    # Redis SET-NX primitive already used for this exact "only one
    # submitter" guarantee elsewhere (e.g. screener.py's sector-roster
    # scan lock) — held for the same TTL as the pending-batch record so a
    # crashed submitter can't wedge this lock forever.
    # fail_closed_on_redis_error=True — a Redis hiccup on this exact check
    # must never fall back to a per-process in-memory lock (which has never
    # seen this key, since every prior real acquire went through Redis) and
    # silently allow a second submitter through: that's a real duplicate
    # paid Claude Batch, not just wasted CPU. See acquire_lock's own
    # docstring (2026-09-24, the AutoZone duplicate-push incident) for the
    # same reasoning applied to push-notification dedup.
    submit_lock_token = acquire_lock(f"{_PENDING_BATCH_CACHE_KEY}:lock", ttl=_PENDING_BATCH_TTL, fail_closed_on_redis_error=True)
    try:
        if submit_lock_token is None:
            # Another process is mid-way through this exact decision right
            # now — never proceed unprotected; treat it the same as "already
            # pending" and let that other caller be the one to submit (or not).
            logger.warning(
                "undervalued_screener_service: another process is deciding on blurb submission right now — "
                "skipping this run to avoid a duplicate batch"
            )
            batch_pending = True
        else:
            already_pending = cache_get(_PENDING_BATCH_CACHE_KEY)
            if already_pending:
                # Real duplicate-spend guard: a manual /admin/refresh-undervalued-
                # screener trigger (or two redeploys close together) while a
                # previous batch hasn't finalized yet would otherwise submit a
                # SECOND full batch and silently orphan the first one's cost —
                # never double-pay for the same candidates. The existing pending
                # batch is left to finish; this run's blurb generation is skipped
                # entirely (CACHE_KEY keeps serving last week's real data either
                # way, same as the normal pending-batch path below).
                logger.warning(
                    "undervalued_screener_service: batch %s already pending — skipping blurb (re)submission to avoid a duplicate batch",
                    already_pending.get("batch_id"),
                )
                batch_pending = True
            elif not submit_blurbs:
                logger.info(
                    "undervalued_screener_service: %d candidates need a fresh AI blurb but submit_blurbs=False — "
                    "deferring to the next run with blurbs enabled (never spends Claude tokens from this path)",
                    len(to_recompute_blurb),
                )
            elif to_recompute_blurb:
                from app.services.ai_service import submit_candidate_blurb_batch
                try:
                    batch_id = await submit_candidate_blurb_batch(to_recompute_blurb)
                    cache_set(_PENDING_BATCH_CACHE_KEY, {"batch_id": batch_id, "all_results": all_results}, _PENDING_BATCH_TTL)
                    logger.info(
                        "undervalued_screener_service: submitted blurb batch %s for %d candidates — refresh will finalize once it completes",
                        batch_id, len(to_recompute_blurb),
                    )
                    batch_pending = True
                except Exception as exc:
                    # Emergency fix (Aug 15, real-money incident) — this used to fall
                    # back to _fill_blurbs_sequentially(), a real per-call loop that
                    # (a) never called log_llm_usage, so it was 100% invisible to
                    # /admin/llm-usage, and (b) could fire automatically on every
                    # worker restart via refresh_if_empty_on_startup with ZERO real
                    # users involved, silently burning real Anthropic credits any
                    # time batch submission failed for any reason. Never again:
                    # a batch failure now just skips this run's blurb generation
                    # (featured candidates keep last week's real blurb or none —
                    # same "never fabricate" discipline as everywhere else) and
                    # logs loudly so an admin investigates, instead of silently
                    # spending money nobody can see.
                    logger.error(
                        "undervalued_screener_service: batch submission failed (%s) — skipping blurb generation this run "
                        "(NOT falling back to the sequential per-call loop, see Aug 15 incident)", exc,
                    )
    finally:
        if submit_lock_token is not None:
            release_lock(f"{_PENDING_BATCH_CACHE_KEY}:lock", submit_lock_token)

    if not batch_pending:
        all_results = _rotate_featured_order(all_results)
        cache_set(CACHE_KEY, all_results, CACHE_TTL)
        logger.info(
            "undervalued_screener_service: refreshed, %d/%d tickers had a real positive margin of safety "
            "(%d featured/enriched)", len(all_results), len(UNIVERSE), len(featured),
        )
    # else: CACHE_KEY is finalized later by poll_and_finalize_undervalued_
    # screener_batch once the pending batch completes — the code below
    # (valuation backtest refresh) is independent of blurbs and still runs
    # now regardless.

    # Valuation Backtest panel ("What $10,000 became") — reuses THIS scan's
    # own analysis_cache (every ticker in UNIVERSE, not just the positive-MoS
    # survivors kept in `results`), so it costs zero extra get_fundamental_
    # analysis calls. See valuation_backtest_service.py's module docstring
    # for why this is real-data-honest despite not being a true point-in-time
    # backtest. Its own failure must never affect the screener refresh above.
    try:
        from app.services.valuation_backtest_service import refresh_valuation_backtest
        await refresh_valuation_backtest(analysis_cache)
    except Exception as exc:
        logger.warning("undervalued_screener_service: valuation backtest refresh failed: %s", exc)


async def poll_and_finalize_undervalued_screener_batch() -> bool:
    """Called frequently by worker.py's job_poll_undervalued_screener_batch
    (cost optimization, see /Users/diegoarria/.claude/plans/cosmic-
    munching-crown.md). Checks whether a blurb batch is pending; if it's
    done, merges its results onto the stored candidate list and finalizes
    CACHE_KEY — this is the second half of refresh_undervalued_screener,
    split out because a Batch can take minutes to hours and must never
    block a synchronous cron tick.

    Returns True if a pending batch was found (whether finalized this call
    or still processing — the caller only needs to know whether there WAS
    something to check), False if there was nothing pending."""
    pending = cache_get(_PENDING_BATCH_CACHE_KEY)
    if not pending:
        return False

    batch_id = pending.get("batch_id")
    all_results = pending.get("all_results") or []
    from app.services.ai_service import client, parse_candidate_blurb_batch_results

    try:
        batch = await client.messages.batches.retrieve(batch_id)
    except Exception as exc:
        logger.error("undervalued_screener_service: failed to check batch %s status: %s", batch_id, exc)
        return True
    if batch.processing_status != "ended":
        logger.info("undervalued_screener_service: batch %s still processing (%s)", batch_id, batch.processing_status)
        return True

    try:
        results_by_key = await parse_candidate_blurb_batch_results(batch_id)
    except Exception as exc:
        logger.error("undervalued_screener_service: failed to parse batch %s results: %s", batch_id, exc)
        cache_delete(_PENDING_BATCH_CACHE_KEY)
        return True

    for entry in all_results:
        if not entry.get("featured"):
            continue
        got_any_result = False
        for lang in _SUPPORTED_LANGS:
            result = results_by_key.get(f"{entry['ticker']}:{lang}")
            if not result:
                continue  # missing/failed batch item — leave whatever was there (reused or empty), never fabricate
            got_any_result = True
            entry["blurb_by_lang"][lang] = result.get("blurb")
            entry["business_understanding_by_lang"][lang] = {
                "key": "business_understanding",
                "name": "Entender el negocio" if lang == "es" else "Understanding the business",
                "stars": result.get("business_understanding_stars"),
                "reason": result.get("business_understanding_reason", ""),
            }
            entry["checklist_reasons_by_lang"][lang] = result.get("checklist_reasons") or {}
        if got_any_result:
            # Independent of CACHE_KEY — see _blurb_cache_key's docstring.
            # This is what lets a future formula/CACHE_KEY bump reuse this
            # exact blurb instead of re-paying Claude for text that never
            # changed.
            cache_set(_blurb_cache_key(entry["ticker"]), {
                "_earnings_period": entry.get("_earnings_period"),
                "blurb_by_lang": entry.get("blurb_by_lang"),
                "business_understanding_by_lang": entry.get("business_understanding_by_lang"),
                "checklist_reasons_by_lang": entry.get("checklist_reasons_by_lang"),
            }, _BLURB_CACHE_TTL)

    all_results = _rotate_featured_order(all_results)
    cache_set(CACHE_KEY, all_results, CACHE_TTL)
    cache_delete(_PENDING_BATCH_CACHE_KEY)
    logger.info("undervalued_screener_service: finalized blurb batch %s — screener cache updated", batch_id)
    return True


async def refresh_if_empty_on_startup() -> None:
    """Called once when worker.py boots. Emergency fix (Aug 15, real-money
    incident): this USED TO run the FULL, AI-heavy screener refresh (real
    Claude spend for every featured candidate) whenever EITHER this
    screener's own cache OR the unrelated valuation-backtest cache was
    empty — meaning a redeploy that had nothing to do with the screener
    could still trigger real, repeated AI spend on every restart if the
    backtest cache ever came up empty, with zero real users involved.

    Now: the FULL AI-heavy refresh only fires when the screener's OWN
    cache is genuinely empty (first-ever run, or an intentional CACHE_KEY
    bump). A missing backtest cache alone gets a cheap, LLM-free repair —
    `_scan()` never calls Claude — never drags the AI-heavy blurb path
    along with it.

    2026-09-08 addition: FULL_ROSTER_CACHE_KEY (the Oportunidades sector-
    browse "every company" list) is also treated as part of "the
    screener's own cache" here — it's written by this SAME refresh_
    undervalued_screener() call, just never existed before this cache key
    shipped. Without this, a deploy that adds FULL_ROSTER_CACHE_KEY for
    the first time would never trigger a real refresh on worker startup:
    CACHE_KEY alone can look "non-empty" from nothing more than a live
    request's own bootstrap_fill_if_empty_sync() fallback (a thin ~44-
    ticker subset, not a real refresh), which would otherwise mask the
    roster forever staying empty. This is also the reliable path around
    the ad-hoc /admin/refresh-undervalued-screener endpoint being fragile
    under Railway's own constraints (see the 2026-09-08 incident) —
    restarting the worker service is a simpler, more robust way to force
    a real refresh than that HTTP trigger.

    2026-12-17: confirmed live as the real cause of a much bigger incident
    than any of the above — cache_get_with_ts silently treats ANY Redis
    exception as "empty, timestamp 0" (same fallback cache_get has, see
    _cache_get_resilient's 2026-09-11 comment elsewhere in this codebase),
    and Redis is routinely still not reachable in the first moment or two
    right after a fresh worker process boots ("Redis unavailable...
    retrying in 60s", observed on every restart today). That made a
    perfectly warm cache look cold on startup, which fired the FULL
    AI-heavy refresh across the whole ~900-ticker UNIVERSE (each with
    peer-comparable enrichment) on EVERY restart — not just the rare
    genuinely-empty case this function was designed for. One retry after a
    short pause survives that one-off hiccup, same fix as
    _cache_get_resilient, applied here too.

    2026-12-17, round 2: a 1.5s retry (and even an 8s one, directly inside
    _get_redis's own first-connect attempt) still wasn't long enough —
    confirmed live, twice, Redis's private DNS name took longer than that
    to resolve after a cold worker boot. Worse: _get_redis() sets a 60s
    process-wide lockout on ANY first failure, however it happens to be
    triggered (not necessarily by this function — whichever cache call
    anywhere in startup happens to go first) — so a short wait here can
    land right in the middle of someone ELSE's lockout window and get
    skipped without even trying. This call is already a detached
    asyncio.create_task from main() (never awaited, blocks nothing else
    at startup), so there's no cost to waiting out that whole lockout
    window on purpose: by construction, whatever the real DNS delay was,
    it's long over after a full 60s, and the NEXT cache call (this one)
    gets a clean, fresh attempt instead of inheriting someone else's
    retry-at timer.

    2026-12-17, round 3 — real finding: this worker's REDIS_URL points at
    redis.railway.internal, but `railway service redis` in this exact
    project returns "Service not found" — there is no Redis instance
    actually running in this project at all. The hostname will NEVER
    resolve here, on any boot, no matter how long this waits (confirmed:
    still failing a full 73s after boot). So Redis is down for this
    worker's entire lifetime, every single restart, not just a brief
    startup race — every restart was paying for the full-universe
    refresh below, 100% of the time. That's a Railway project
    configuration gap (wrong/copied REDIS_URL, or no Redis attached to
    this project) for a human to fix, not something a longer retry can
    paper over. Until that's fixed, the one guard that actually matters
    is market hours: never let this expensive full refresh collide with
    time-sensitive price alerts, regardless of why the cache looks
    empty."""
    if _market_currently_open_et():
        logger.info("undervalued_screener_service: startup refresh skipped — market currently open (see this function's 2026-12-17 round-3 comment: Redis isn't reachable from this project at all, so this would otherwise run the full-universe refresh on every restart)")
        return
    await asyncio.sleep(65.0)
    if _market_currently_open_et():
        # Market opened during the 65s wait above — re-check before paying
        # for the actual refresh below.
        logger.info("undervalued_screener_service: startup refresh skipped post-wait — market opened while waiting")
        return

    async def _ts_resilient(key: str) -> float:
        _, ts = cache_get_with_ts(key)
        if ts:
            return ts
        await asyncio.sleep(3.0)
        _, ts = cache_get_with_ts(key)
        return ts

    screener_ts = await _ts_resilient(CACHE_KEY)
    roster_ts = await _ts_resilient(FULL_ROSTER_CACHE_KEY)
    if screener_ts and roster_ts:
        from app.services.valuation_backtest_service import CACHE_KEY as _BACKTEST_CACHE_KEY, refresh_valuation_backtest
        backtest_ts = await _ts_resilient(_BACKTEST_CACHE_KEY)
        if backtest_ts:
            return
        logger.info("undervalued_screener_service: backtest cache empty at worker startup, repairing (no AI spend)")
        from app.api.routes.screener import UNIVERSE
        analysis_cache: dict[str, Optional[dict]] = {}
        _scan(UNIVERSE, analysis_cache=analysis_cache)
        try:
            await refresh_valuation_backtest(analysis_cache)
        except Exception as exc:
            logger.warning("undervalued_screener_service: valuation backtest repair failed: %s", exc)
        return

    logger.info(
        "undervalued_screener_service: screener cache%s empty at worker startup, refreshing now "
        "(submit_blurbs=False — a deploy/restart must never spend Claude tokens on its own; "
        "candidates needing a fresh blurb wait for the scheduled Sunday refresh or an explicit admin trigger)",
        "" if not screener_ts else " (full roster)",
    )
    await refresh_undervalued_screener(submit_blurbs=False)


def _diverse_bootstrap_sample(universe: list[dict], limit: int) -> list[dict]:
    """Round-robins across sectors instead of taking `universe[:limit]` —
    real bug found in production: UNIVERSE is now the real S&P 500 list,
    grouped and sorted alphabetically by sector (see screener.py), so a
    plain prefix slice used to silently return only "Communication
    Services" tickers (that sector sorts first alphabetically) whenever the
    cache went cold — the emergency fallback showing 5 candidates, all the
    same sector, was this bug, not a data problem. Distributing round-robin
    guarantees every sector gets a fair shot at the small bootstrap sample
    regardless of how UNIVERSE happens to be ordered."""
    by_sector: dict[str, list[dict]] = {}
    for entry in universe:
        by_sector.setdefault(entry.get("sector") or "", []).append(entry)
    buckets = list(by_sector.values())
    sample: list[dict] = []
    i = 0
    while len(sample) < limit and any(buckets):
        bucket = buckets[i % len(buckets)]
        if bucket:
            sample.append(bucket.pop(0))
        i += 1
        if i > limit * len(buckets):  # safety valve — every bucket exhausted
            break
    return sample


def bootstrap_fill_if_empty_sync() -> None:
    """Blocking. Called from the read path (API endpoint / chat trigger)
    when the cache is completely empty — scans a small subset of the
    universe so the screener never shows a blank list, even before the
    worker's startup/weekly refresh has had a chance to run. Cached with a
    short TTL so the next full refresh (worker startup or the Sunday job)
    overwrites it with the complete, accurate scan."""
    from app.api.routes.screener import UNIVERSE
    results = _scan(_diverse_bootstrap_sample(UNIVERSE, _BOOTSTRAP_LIMIT))
    results = _cap_per_sector(results, _MAX_PER_SECTOR)
    for entry in results:
        entry["featured"] = True  # every bootstrap entry stayed within the cap — same shape as a full refresh's featured candidates
    # Deliberately NOT finalized here (no AI calls, no language pref known
    # yet at this layer) — left in the same un-finalized shape as a full
    # refresh's results, so get_undervalued()'s per-request/per-language
    # finalize step works identically regardless of which path populated
    # the cache. Real checklist "reason" text still shows the deterministic
    # Python templates until the next full refresh replaces this bootstrap
    # entry with real AI-generated text in both languages.
    if results:
        cache_set(CACHE_KEY, results, BOOTSTRAP_TTL)
        logger.info("undervalued_screener_service: bootstrap-filled %d results from a %d-ticker subset", len(results), _BOOTSTRAP_LIMIT)


def _compute_momentum(ticker: str, current_price: Optional[float]) -> Optional[dict]:
    """Real short/medium-term price-momentum signal for the "Momentum Turns"
    ranking lens, computed from actual historical closes (financial_data_
    service.get_historical_prices_near_dates — the same real FMP historical-
    price endpoint Method 4 uses), never invented. `turn_score` is
    return_1m_pct - return_6m_pct: positive when a stock has been recovering
    recently (up over the last month) after a longer decline (down over the
    last six months) — a genuine "turning around while still cheap" signal,
    distinct from raw momentum-chasing. Returns None (never a fabricated 0)
    if either real historical price is unavailable."""
    if not current_price:
        return None
    import datetime
    from app.services.financial_data_service import get_historical_prices_near_dates

    today = datetime.date.today()
    date_1m = (today - datetime.timedelta(days=30)).isoformat()
    date_6m = (today - datetime.timedelta(days=182)).isoformat()
    try:
        prices = get_historical_prices_near_dates(ticker, [date_1m, date_6m])
    except Exception:
        return None
    price_1m, price_6m = prices.get(date_1m), prices.get(date_6m)
    if not price_1m or not price_6m:
        return None
    return_1m_pct = round((current_price - price_1m) / price_1m * 100, 1)
    return_6m_pct = round((current_price - price_6m) / price_6m * 100, 1)
    return {
        "return_1m_pct": return_1m_pct,
        "return_6m_pct": return_6m_pct,
        "turn_score": round(return_1m_pct - return_6m_pct, 1),
    }


def _cap_per_sector(results: list[dict], max_per_sector: int) -> list[dict]:
    """Keeps at most `max_per_sector` entries per sector — results are
    already sorted by margin of safety descending, so this keeps each
    sector's BEST candidates, not an arbitrary subset. A sector with fewer
    than max_per_sector real candidates just contributes fewer — never
    padded to reach the cap."""
    counts: dict[str, int] = {}
    capped = []
    for r in results:
        sector = r.get("sector") or "N/D"
        counts[sector] = counts.get(sector, 0) + 1
        if counts[sector] <= max_per_sector:
            capped.append(r)
    return capped


def get_undervalued(limit: int = 60, sector: Optional[str] = None, lang: str = "es", per_sector_cap: Optional[int] = _MAX_PER_SECTOR) -> dict:
    """Fast, cache-only read. `generated_at` (unix timestamp, 0 if the cache
    is empty) lets callers disclose honestly how stale the snapshot is.
    Callers should call bootstrap_fill_if_empty_sync() first if they need a
    guarantee of non-empty results (see screener.py's endpoint and chat.py's
    context-block builder).

    `per_sector_cap` defaults to _MAX_PER_SECTOR (5) — every EXISTING caller
    (chat.py's context block, the weekly-picks-adjacent callers) keeps
    exactly the old "top ~5 per sector, fully AI-enriched" behavior without
    passing anything. Pass `per_sector_cap=None` (or a higher number) to
    browse the full real, DCF-backed universe cached by refresh_undervalued_
    screener — every candidate is a genuine positive-margin-of-safety result
    that passed the data-quality gate, but only the `featured=True` ones
    (still capped at 5/sector) carry the AI blurb and relative/historical
    valuation; the rest serve their real numeric fields with those as null
    (see refresh_undervalued_screener's docstring) — the frontend's
    OpportunitiesListPanel renders a simpler card for those instead of
    inventing text.

    The cache stores AI text keyed by language (see refresh_undervalued_
    screener) — this is where the requested `lang` is actually applied,
    on a per-request DEEP COPY of each cached entry (never mutating the
    shared cached object, since the same cache entry is finalized
    differently for an "es" request and an "en" request)."""
    lang = lang if lang in _SUPPORTED_LANGS else "es"
    results, ts = cache_get_with_ts(CACHE_KEY)
    results = results or []
    if sector:
        results = [r for r in results if (r.get("sector") or "").lower() == sector.lower()]
    if per_sector_cap is not None:
        results = _cap_per_sector(results, per_sector_cap)

    finalized = []
    for r in results[:limit]:
        # One malformed/stale cached entry (e.g. from an older cache-schema
        # version) must never take down the entire list — same "one bad
        # ticker can't abort the batch" rule already used in _scan().
        try:
            entry = copy.deepcopy(r)
            blurb_by_lang = entry.pop("blurb_by_lang", {}) or {}
            business_understanding_by_lang = entry.pop("business_understanding_by_lang", {}) or {}
            checklist_reasons_by_lang = entry.pop("checklist_reasons_by_lang", {}) or {}
            weak_dimension = entry.pop("weak_dimension", None)

            # Never cross languages — a missing English blurb used to
            # silently fall back to the Spanish one, showing Spanish text
            # under an English UI with no indication. Better to show nothing
            # for that one entry than the wrong language.
            entry["blurb"] = blurb_by_lang.get(lang)
            entry["weak_dimension_warning"] = _format_weak_dimension_warning(weak_dimension, lang)
            # checklist_items_real may already be gone if this entry was
            # finalized once by an older cache version — nothing to merge in
            # that case, "checklist" (if present) is left as-is.
            if "checklist_items_real" in entry:
                _finalize_checklist(
                    entry,
                    business_understanding_by_lang.get(lang),
                    checklist_reasons_by_lang.get(lang),
                    lang=lang,
                )
            finalized.append(entry)
        except Exception as exc:
            logger.warning("get_undervalued: skipping malformed cached entry for %s: %s", r.get("ticker"), exc)

    return {"results": finalized, "generated_at": ts}


# Diego, 2026-09-09 — GICS sector risk tiers for the weekly "5 Nuevas
# Oportunidades" push (worker.py's job_weekly_opportunities_push). Standard,
# defensible defensive/cyclical/growth convention — Utilities/Staples/
# Healthcare are classically the lowest-beta sectors; Tech/Discretionary/
# Energy classically the highest. Deterministic on purpose (real sector
# data, zero AI/tokens) — matching a real candidate's real sector to a
# user's stated risk_tolerance doesn't need judgment, per this codebase's
# own cost-discipline rule (prefer computed logic over an LLM call
# wherever the answer doesn't actually require one).
_SECTOR_RISK_TIER: dict[str, str] = {
    "Utilities": "low", "Consumer Staples": "low", "Healthcare": "low", "Real Estate": "low",
    "Financials": "medium", "Industrials": "medium", "Materials": "medium", "Communication Services": "medium",
    "Technology": "high", "Consumer Discretionary": "high", "Energy": "high",
}
# risk_tolerance (8 real levels, see chat.py's riskLabel/onboarding) bucketed
# into which sector risk tier(s) to prefer, ordered by preference — the
# first tier listed is tried first, falling back to the next only if not
# enough new (never-sent) candidates remain in it that week.
_RISK_TOLERANCE_TIER_PREFERENCE: dict[str, list[str]] = {
    "conservative":            ["low", "medium", "high"],
    "conservative_moderate":   ["low", "medium", "high"],
    "moderate":                ["medium", "low", "high"],
    "moderate_growth":         ["medium", "high", "low"],
    "growth":                  ["high", "medium", "low"],
    "aggressive":              ["high", "medium", "low"],
    "aggressive_speculative":  ["high", "medium", "low"],
    "speculative":             ["high", "medium", "low"],
}


def pick_weekly_opportunities_for_user(
    risk_tolerance: Optional[str], already_sent: set[str], count: int = 5,
) -> list[dict]:
    """Real, DCF-backed candidates for the Sunday "5 Nuevas Oportunidades de
    Inversión" push — cache-only read of the SAME Oportunidades universe the
    in-app screen shows (get_undervalued, uncapped per sector so nothing in
    a large sector is silently excluded), filtered to exclude every ticker
    this user has ever already been sent (the `already_sent` set — the
    caller loads this from weekly_opportunities_history, the durable "never
    repeat" record), then ranked by fit to the user's real risk_tolerance
    tier preference (falling back to the next tier only when the preferred
    one doesn't have enough new candidates left this week). Ties within a
    tier break on composite_score, same ordering Oportunidades itself uses.

    Returns fewer than `count` (never fabricated placeholders) when the
    real universe genuinely doesn't have that many new, never-sent
    candidates this week — the caller sends however many real ones exist."""
    full = get_undervalued(limit=10_000, sector=None, lang="es", per_sector_cap=None)
    candidates = [r for r in (full.get("results") or []) if r.get("ticker") not in already_sent]
    if not candidates:
        return []

    tier_order = _RISK_TOLERANCE_TIER_PREFERENCE.get(risk_tolerance or "", ["medium", "low", "high"])
    by_tier: dict[str, list[dict]] = {"low": [], "medium": [], "high": [], "unknown": []}
    for c in candidates:
        tier = _SECTOR_RISK_TIER.get(c.get("sector") or "", "unknown")
        by_tier[tier].append(c)
    for bucket in by_tier.values():
        bucket.sort(key=lambda r: (r.get("composite_score") if r.get("composite_score") is not None else -1), reverse=True)

    picked: list[dict] = []
    for tier in tier_order + ["unknown"]:
        for c in by_tier.get(tier, []):
            if len(picked) >= count:
                break
            picked.append(c)
        if len(picked) >= count:
            break
    return picked
