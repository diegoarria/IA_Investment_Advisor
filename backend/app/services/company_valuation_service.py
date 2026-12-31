"""Nuvos Radar — durable, versioned persistence of computed intrinsic
valuations (migrations/114_company_valuations.sql). Diego, 2026-10-20:
"que Nuvos Radar almacene los valores intrínsecos... sin depender de
recalcularlos cada vez que un usuario abre una ficha."

Supabase's `company_valuations` table is the source of truth; Redis (via
app.core.cache) is a short fast-path layer in front of it, same role it
already plays everywhere else in this codebase — never the only copy.

This module computes NOTHING new: it calls the exact same
`get_fundamental_analysis` + `_primary_scenarios`/`_fallback_relative_
scenarios` the live /company-diagnostic route already uses (company_
diagnostic_service.py), so the GQV engine, the legacy DCF/financial-
sector/REIT routing, and every valuation formula are completely
untouched — this module only decides WHETHER and WHEN to persist their
output, never HOW they're computed.

Deliberately does NOT call build_company_diagnostic() or go through the
competitor/sector comparison cards — those fan out 1-10 extra peer
fetches purely for UI side panels that a backfill/refresh job has no use
for. Computing just the core scenario keeps this job's real FMP cost to
roughly one get_fundamental_analysis call per ticker (itself already
peer-enriched internally for the relative-valuation fallback, time-
boxed, 2026-10-20 cost-audit-safe).

Never generates AI/Claude narrative — this module has no import of
ai_service at all, by construction, not by a flag that could be flipped.
"""
from __future__ import annotations

import asyncio
import logging
import random
import time
from datetime import datetime, timedelta, timezone
from typing import Callable, Optional

from app.core.cache import acquire_lock, release_lock, cache_get, cache_set, cache_incr, cache_delete
from app.core.database import get_supabase, run_query

logger = logging.getLogger(__name__)

# Bumped whenever the underlying valuation logic this table persists
# changes materially (same discipline as screener.py's company_diagnostic
# cache-key version, e.g. "v10") — a stored row from an older version is
# recognizably stale even though its number isn't literally wrong.
#
# 2026-11-24 (Nuvos Radar P1 D.1 follow-up): this IS the system's
# "valuation schema version" — it governs intrinsic_value_usd/assumptions/
# methodology/validation_status staleness (compared independently at
# get_pending_tickers' "stale" bucket and refresh_if_needed's freshness
# shortcut below), and is completely separate from screener.py's
# _DIAGNOSTIC_SHAPE_VERSION / this module's _DIAGNOSTIC_SHAPE_VERSION_
# FOR_BACKFILL (which govern only the rendered diagnostic's presentational
# shape — financialTrends, narrative, badges — via the snapshot_schema_
# version column). Only bump THIS constant when a real formula/WACC/
# growth/scenario change makes an old persisted number genuinely wrong —
# never for a purely diagnostic/presentational addition.
MODEL_VERSION = "v1"


def canonicalize_ticker_suffix(ticker: str) -> str:
    """Dot -> hyphen for dual-class share suffixes (BRK.B -> BRK-B) — FMP
    and this codebase's UNIVERSE list both use the hyphen form, never a
    dot, even though the dot form is how it's commonly written/quoted.
    Does NOT change case — screener._resolve_quick_ticker's own
    case-sensitivity check (an already-uppercase input is trusted as a
    deliberate literal ticker) depends on the original case surviving
    this step, so case normalization is a separate function below."""
    import re
    return re.sub(r'\.([A-Za-z])$', r'-\1', ticker.strip())


def normalize_ticker_symbol(ticker: str) -> str:
    """The one canonical form every persistence-layer caller (company_
    valuations reads/writes, the backfill, the future weekly refresh)
    must key on. Confirmed live 2026-10-21: before this existed, "BRK.B"
    and "BRK-B" ended up as two separate `is_current=true` rows in
    company_valuations for the same real company, because the route
    layer normalized dots to hyphens (screener._resolve_quick_ticker) but
    this module only ever did a bare `.upper()`. Any caller that writes
    or reads a persisted valuation — including a future caller that never
    goes through the route's resolver — must use this, not `.upper()`
    alone."""
    return canonicalize_ticker_suffix(ticker).upper()


_CLAIM_TTL_S = 600  # 10 min — generous for one ticker's real compute time, short enough that a crashed worker self-heals fast
_READ_CACHE_TTL_S = 3600  # Redis fast-path in front of Supabase reads; Supabase stays authoritative
_READ_CACHE_KEY = "company_valuation:v1:{ticker}"

# ── Backoff for failed/insufficient_data retries (migration 115 columns) ──
# 2026-10-27: the backfill job (worker.py job_backfill_company_valuations_
# batch) needs to tell "never attempted" apart from "failed recently, not
# due for retry yet" apart from "failed a while ago, retry now" without
# re-deriving that from the growing history table on every tick — these
# three nullable columns (attempt_count/last_attempt_at/next_retry_at) on
# the *current* row are that answer, kept in sync by persist_valuation().
_BACKOFF_BASE_MINUTES = 30
_BACKOFF_CAP_MINUTES = 24 * 60  # never wait more than a day between retries
_BACKOFF_JITTER_PCT = 0.2  # avoid every stuck ticker retrying in lockstep


def _compute_backoff(prior_attempt_count: int) -> tuple[int, Optional[str]]:
    """Returns (new_attempt_count, next_retry_at ISO string) for a failed/
    insufficient_data outcome. Exponential with jitter, capped at 24h."""
    new_attempt_count = prior_attempt_count + 1
    base_minutes = min(_BACKOFF_BASE_MINUTES * (2 ** prior_attempt_count), _BACKOFF_CAP_MINUTES)
    jitter = base_minutes * _BACKOFF_JITTER_PCT * (random.random() * 2 - 1)
    minutes = max(1.0, base_minutes + jitter)
    next_retry_at = (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()
    return new_attempt_count, next_retry_at


# ── Circuit breaker for the backfill job ──────────────────────────────────
# 2026-10-27 Radar reliability audit: a provider-wide outage (confirmed
# live — Yahoo Finance returning 429 for AMZN/ROST/TJX during the audit)
# must pause the WHOLE backfill run, not just mark individual tickers
# failed one by one while continuing to hammer a provider that's already
# struggling. Same soft-counter pattern as app/core/fmp_budget.py
# (cache_incr, fixed window, not millisecond-precise — acceptable for a
# protective breaker, not a billing-accurate meter).
_CIRCUIT_ATTEMPTS_KEY = "company_valuation_backfill:circuit:attempts:v1"
_CIRCUIT_FAILURES_KEY = "company_valuation_backfill:circuit:failures:v1"
_CIRCUIT_OPEN_KEY = "company_valuation_backfill:circuit:open:v1"
_CIRCUIT_WINDOW_S = 900  # 15 min fixed window
_CIRCUIT_MIN_SAMPLE = 8  # don't trip on the first couple of unlucky tickers
_CIRCUIT_FAILURE_RATE_THRESHOLD = 0.5
_CIRCUIT_COOLDOWN_S = 1800  # 30 min pause once tripped


def circuit_is_open() -> bool:
    return cache_get(_CIRCUIT_OPEN_KEY) is not None


def record_backfill_outcome(validation_status: str) -> None:
    """Only call this for a REAL compute attempt (not a skip-because-
    fresh or a claimed-elsewhere no-op) — see backfill_universe below."""
    attempts = cache_incr(_CIRCUIT_ATTEMPTS_KEY, ttl=_CIRCUIT_WINDOW_S)
    if validation_status == "failed":
        failures = cache_incr(_CIRCUIT_FAILURES_KEY, ttl=_CIRCUIT_WINDOW_S)
    else:
        failures = cache_get(_CIRCUIT_FAILURES_KEY) or 0
    if attempts >= _CIRCUIT_MIN_SAMPLE and failures / attempts > _CIRCUIT_FAILURE_RATE_THRESHOLD:
        cache_set(_CIRCUIT_OPEN_KEY, True, ttl=_CIRCUIT_COOLDOWN_S)
        logger.warning(
            "backfill circuit breaker OPEN: %d/%d failures in %ds window — pausing %ds",
            failures, attempts, _CIRCUIT_WINDOW_S, _CIRCUIT_COOLDOWN_S,
        )


async def get_pending_tickers(universe_tickers: list[str], full_snapshot: bool = False) -> dict[str, list[str]]:
    """Classifies every ticker in `universe_tickers` by querying
    company_valuations' CURRENT rows — the single source of truth both
    the backfill job's real processing and BACKFILL_DRY_RUN's report use,
    so a dry-run's bucket counts are never approximate or stale relative
    to what a real run would actually do a moment later.

    Buckets, in the job's processing priority order:
      - no_valuation: never has a current row at all (the 906/927 gap
        confirmed by the 2026-10-27 live audit).
      - retry_eligible: current row is insufficient_data/under_review and
        its backoff window (next_retry_at) has elapsed, or was never set.
      - backing_off: current row is insufficient_data/under_review but
        still inside its backoff window.
      - stale: current row is valid but computed under an older
        MODEL_VERSION than today's.
      - already_valid: current row is valid under today's MODEL_VERSION
        (and, when `full_snapshot=True`, already carries a complete
        current-schema snapshot too). refresh_if_needed will still no-op
        these until the real financial report period changes, so the
        backfill job never schedules them.
      - missing_snapshot (only populated when `full_snapshot=True`): a
        row that's already `valid` under today's MODEL_VERSION — so the
        plain/numeric-mode backfill would call it "done" and skip it
        forever — but has no complete current-schema `diagnostic_
        snapshot` yet (migration 117). This is the real gap full-snapshot
        mode exists to close: most of today's `valid` rows were written
        before the snapshot column existed, or by numeric-only backfill
        runs, and would never otherwise get upgraded.
    """
    tickers = [normalize_ticker_symbol(t) for t in universe_tickers]
    db = get_supabase()
    select_cols = "ticker,validation_status,model_version,next_retry_at"
    if full_snapshot:
        select_cols += ",diagnostic_snapshot,snapshot_schema_version"
    result = await run_query(
        db.table("company_valuations")
        .select(select_cols)
        .in_("ticker", tickers)
        .eq("is_current", True)
    )
    rows_by_ticker = {r["ticker"]: r for r in (result.data or [])}

    now = datetime.now(timezone.utc)
    buckets: dict[str, list[str]] = {
        "no_valuation": [], "retry_eligible": [], "backing_off": [], "stale": [],
        "already_valid": [], "missing_snapshot": [],
    }
    for ticker in tickers:
        row = rows_by_ticker.get(ticker)
        if row is None:
            buckets["no_valuation"].append(ticker)
            continue
        status = row.get("validation_status")
        if status == "valid":
            if row.get("model_version") != MODEL_VERSION:
                buckets["stale"].append(ticker)
                continue
            if full_snapshot:
                has_complete_snapshot = (
                    row.get("diagnostic_snapshot") is not None
                    and row.get("snapshot_schema_version") == _DIAGNOSTIC_SHAPE_VERSION_FOR_BACKFILL
                )
                buckets["missing_snapshot" if not has_complete_snapshot else "already_valid"].append(ticker)
            else:
                buckets["already_valid"].append(ticker)
            continue
        next_retry_at_raw = row.get("next_retry_at")
        due = now
        if next_retry_at_raw:
            try:
                due = datetime.fromisoformat(next_retry_at_raw.replace("Z", "+00:00"))
            except Exception:
                due = now
        buckets["retry_eligible" if due <= now else "backing_off"].append(ticker)
    return buckets


def _claim_key(ticker: str) -> str:
    return f"company_valuation_claim:v1:{normalize_ticker_symbol(ticker)}"


def claim_ticker(ticker: str) -> Optional[str]:
    """Cross-process, self-expiring claim so two workers (the initial
    backfill and, later, the weekly refresh) never compute the same
    ticker at the same time. Returns a token to pass to release_claim(),
    or None if someone else already holds it. Reuses the exact same
    acquire_lock primitive undervalued_screener_service.py already relies
    on for its own single-flight submission lock — not reinvented here."""
    return acquire_lock(_claim_key(ticker), ttl=_CLAIM_TTL_S, fail_closed_on_redis_error=True)


def release_claim(ticker: str, token: str) -> None:
    release_lock(_claim_key(ticker), token)


def _methodology_label(scenarios: dict, dcf: dict) -> str:
    source = scenarios.get("source")
    if source == "gqv":
        return "gqv"
    if source == "relative_valuation":
        return "relative_valuation_fallback"
    if source == "dcf":
        note = dcf.get("sector_model_note") or {}
        if note.get("sector_type") == "reit":
            return "reit_ffo_affo"
        return "legacy_dcf_or_financial_sector"
    return "unknown"


# Dual-track persistence shape, 2026-11-12. `shadow_result` is the raw dict
# `compute_shadow_dual_track()` returns (see shadow_dual_track_service.py),
# carried here via `_primary_scenarios`'s `shadow_dual_track` key — None
# whenever the dual-track computation didn't run or produced no usable
# result (REIT sector, no real WACC, missing EPS, etc.). Reads only, never
# recomputes/reweights anything; every field is None (not 0) when the
# underlying computation didn't produce it, so a reader can tell "this
# component is genuinely unavailable" apart from "this component is zero".
_DUAL_TRACK_VERSION = "dual_track_v1"


def _dual_track_assumptions(shadow_result: Optional[dict]) -> Optional[dict]:
    if not shadow_result:
        return None
    blend = shadow_result.get("blend")  # None whenever blend_tracks() itself didn't fire
    return {
        "version": _DUAL_TRACK_VERSION,
        # Prefer the blend's own (rounded) copies when a real blend ran —
        # falls back to the top-level pre-blend values so the earnings-
        # track figure is still available even on tickers where the FCF
        # track (and therefore the blend) never fired.
        "earnings_track_value": (blend or {}).get("earnings_track_value", shadow_result.get("earnings_track_value")),
        "fcf_track_value": (blend or {}).get("fcf_track_value", shadow_result.get("fcf_track_value")),
        # Weights only ever exist once a real blend ran — genuinely absent
        # (None), never defaulted to e.g. 50/50 or 0, when it didn't.
        "earnings_track_weight_pct": (blend or {}).get("earnings_track_weight_pct"),
        "fcf_track_weight_pct": (blend or {}).get("fcf_track_weight_pct"),
        # Same number already used to overwrite scenarios["base"] upstream
        # (or the plain earnings-track value when no blend fired) — kept
        # here too so this sub-object is self-contained for an auditor
        # reading Supabase directly, without needing to cross-reference
        # intrinsic_value_usd and trust they still mean the same thing.
        "blended_fair_value": shadow_result.get("blended_fair_value"),
    }


def compute_numeric_valuation(ticker: str) -> dict:
    """Real core valuation only — no competitor/sector comparison, no AI.
    Returns a dict matching set_current_company_valuation's RPC params
    (minus ticker), plus `validation_status`/`error_detail`. Never raises
    — a real failure becomes `validation_status="failed"`, same "never
    fabricate, never silently succeed" discipline as the rest of this
    codebase's valuation path."""
    from app.services.fundamental_analysis_service import get_fundamental_analysis

    try:
        # 2026-10-27 P0 latency fix: the backfill never needs relative/
        # historical/industry peer enrichment (the GQV scenarios and the
        # anomaly guard are both driven by this ticker's OWN historical
        # trend, not its peers') — and that enrichment submits work to the
        # same 8-worker pool (_PEER_ENRICHMENT_POOL) real interactive
        # requests use. Running the backfill with peer-dependent data ON
        # meant a batch of background jobs could occupy every worker with
        # abandoned-but-still-running Yahoo/FMP calls, starving a live
        # user's own 12s-budgeted enrichment attempt — confirmed as a
        # contributing factor to DLR's 273s hang during the 50-ticker
        # batch. Disabling it here removes that contention at the source.
        data = get_fundamental_analysis(ticker, _compute_peer_dependent_data=False)
    except Exception as e:
        logger.warning("compute_numeric_valuation(%s): get_fundamental_analysis raised: %s", ticker, e)
        return {"validation_status": "failed", "error_detail": f"get_fundamental_analysis raised: {e}"}

    if not data:
        return {"validation_status": "insufficient_data", "error_detail": "no fundamental data available"}

    return scenarios_from_fetched_data(ticker, data)


# Migration 117 full-snapshot backfill (2026-10-29). Deliberately a
# SEPARATE, LARGER budget from screener.py's _LIVE_BUILD_TIMEOUT_S (8.0s)
# — that one guards an HTTP request a real user is waiting on; this one
# guards a background job nobody is waiting on. Reusing the same 8s value
# here (as the first cut of this feature did) was the actual bug behind
# the 25-ticker pilot's 6 incomplete snapshots (2026-10-29 Fase de
# optimización): real per-ticker instrumentation showed build_company_
# diagnostic alone taking up to 12.53s (NEE — heavy utilities-sector peer
# enrichment under live Yahoo 429 rate-limiting) and 8.54s (SLB — FMP
# shared-budget contention), both over the old 8s cap, while most other
# tickers finished in under 2s — NOT a uniform cause, a tail-latency one.
# 25s covers that measured tail with real margin without being unbounded.
#
# This value MUST stay below backfill_universe's pacing interval
# (60/max_tickers_per_minute, 30s at the default 2/min) — see the assert
# in backfill_universe below. That invariant, not this timeout's size, is
# what actually isolates the backfill from interactive traffic: tickers
# are processed strictly one at a time, so as long as one ticker's build
# (even an abandoned one still finishing in the background past its own
# timeout) can't still be running when the NEXT ticker's build starts,
# the shared _DIAG_ENRICHMENT_POOL (16 workers) never sees more than one
# backfill ticker's worth of enrichment tasks at once — independent of
# whether this constant is 8s or 25s.
#
# Not an import of _LIVE_BUILD_TIMEOUT_S because screener.py imports this
# module lazily/function-local specifically to avoid a circular import
# (this module -> screener -> this module); importing the other direction
# here would reintroduce that cycle at module load time.
_FULL_SNAPSHOT_BUILD_TIMEOUT_S = 25.0


def compute_full_diagnostic_valuation(ticker: str, compute_peer_dependent_data: bool = False) -> dict:
    """Backfill counterpart to compute_numeric_valuation — same inputs,
    same `_compute_peer_dependent_data=False` isolation BY DEFAULT (the
    DLR-273s fix), but additionally attempts the FULL rendered diagnostic
    (build_company_diagnostic) so the result can be persisted as a
    `diagnostic_snapshot` (migration 117), not just a number. Returns a
    dict with the same keys compute_numeric_valuation returns, PLUS
    `diagnostic_snapshot`/`snapshot_schema_version` when the full build
    succeeds — both None when it doesn't (REIT/insufficient-pillar-data
    tickers, same as the live route's own `build_company_diagnostic`
    returning None), in which case the caller still has the numeric-only
    result to persist, same as today.

    `compute_peer_dependent_data` (2026-12-04, INTC Radar coverage gap):
    OFF by default — same DLR-273s isolation as always, for every ordinary
    (mass/scheduled) backfill call. The ONLY intended caller of `True` is
    `refresh_if_needed`'s own explicit per-ticker opt-in (see its own
    docstring), itself only reachable from a deliberately small, targeted
    admin call — `backfill_universe`'s own hard guard is what actually
    PREVENTS this from ever reaching a mass sweep; this parameter alone is
    not that guard. When True, a negative/non-positive-FCF-margin ticker
    (INTC, and the same population `_fallback_relative_scenarios` already
    names) gets a REAL chance at a relative-valuation-sourced diagnostic_
    snapshot instead of persisting an empty one forever.

    Deliberately NEVER calls generate_company_diagnostic_narrative (the
    Claude/AI step) — this module has no ai_service import by construction
    (see module docstring), and a mass backfill calling Claude per ticker
    would be real, unbounded LLM spend against the documented ~$2/day
    cost-discipline budget (app/core/config.py's daily_llm_spend_cap_usd),
    for a field (investmentThesis/noiseVsReality/actionPlan) the frontend
    already treats as optional (same None-fallback the live route itself
    uses when ITS narrative call fails, screener.py ~line 3251). A ticker
    opened live by a real user still gets the full AI narrative as normal
    — this only affects what the backfill pre-persists for tickers no
    user has visited yet.

    build_company_diagnostic itself still fans out to _DIAG_ENRICHMENT_POOL
    for competitor/sector comparison (company_diagnostic_service.py, a
    SEPARATE 16-worker pool from the 8-worker _PEER_ENRICHMENT_POOL the
    `_compute_peer_dependent_data=False` flag protects) — this is a real,
    not-fully-isolated shared resource with live interactive traffic.
    Mitigated, not eliminated, by backfill_universe's existing pacing
    (one ticker in flight at a time, paced by max_tickers_per_minute) —
    at most ~2 of 16 workers briefly occupied per backfill ticker, a much
    smaller footprint than the old uncontrolled concurrent batch run that
    caused the original DLR incident. Flagged here, not silently assumed
    safe — a future full isolation would need its own dedicated pool."""
    from app.services.fundamental_analysis_service import get_fundamental_analysis

    try:
        data = get_fundamental_analysis(ticker, _compute_peer_dependent_data=compute_peer_dependent_data)
    except Exception as e:
        logger.warning("compute_full_diagnostic_valuation(%s): get_fundamental_analysis raised: %s", ticker, e)
        return {"validation_status": "failed", "error_detail": f"get_fundamental_analysis raised: {e}"}

    if not data:
        return {"validation_status": "insufficient_data", "error_detail": "no fundamental data available"}

    numeric = scenarios_from_fetched_data(ticker, data)

    diagnostic = None
    try:
        from app.services.company_diagnostic_service import build_company_diagnostic
        import concurrent.futures
        # Hard cap, same pattern as screener.py's _attempt_build — a
        # background job must never hang indefinitely on a slow provider
        # either, just because nobody's waiting on an HTTP response.
        #
        # Deliberately NOT a `with ThreadPoolExecutor(...) as pool:` block
        # — found 2026-10-29 via this function's own hang test:
        # ThreadPoolExecutor.__exit__ calls shutdown(wait=True) by
        # default, which blocks the CALLER on the very same abandoned
        # thread future.result()'s timeout just gave up on, defeating the
        # entire point of the hard cap (a 0.3s-timeout test measured 30s
        # wall time — the exact "abandoned task still occupies/blocks"
        # class of bug flagged as an open risk in the 2026-10-29 latency
        # deploy report). shutdown(wait=False) lets this function return
        # promptly; the orphaned thread finishes on its own and the pool
        # object is garbage-collected once it does — no different from
        # the already-accepted, already-documented risk of an abandoned
        # live-request attempt continuing to occupy a worker.
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        try:
            future = pool.submit(build_company_diagnostic, ticker, data, "es")
            try:
                diagnostic = future.result(timeout=_FULL_SNAPSHOT_BUILD_TIMEOUT_S)
            except concurrent.futures.TimeoutError:
                logger.warning(
                    "compute_full_diagnostic_valuation(%s): build_company_diagnostic exceeded %ss cap — "
                    "persisting numeric-only this round", ticker, _FULL_SNAPSHOT_BUILD_TIMEOUT_S,
                )
        finally:
            pool.shutdown(wait=False)
    except Exception as e:
        logger.warning("compute_full_diagnostic_valuation(%s): build_company_diagnostic raised: %s", ticker, e)
        diagnostic = None

    if diagnostic:
        # Never-fabricated narrative, same discipline as the live route's
        # own AI-failure fallback — None, not a templated guess, so the
        # frontend's existing "optional field" handling covers this as-is.
        diagnostic["oneLinerPitch"] = f"{diagnostic.get('companyName', ticker)} ({ticker}) — {diagnostic.get('scoreLabel', '')}."
        diagnostic["investmentThesis"] = None
        diagnostic["noiseVsReality"] = None
        diagnostic["actionPlan"] = None
        diagnostic["_backfilled"] = True  # distinguishes a backfill-sourced snapshot from a live-visit one, for observability only — never read by the serving path
        numeric["diagnostic_snapshot"] = diagnostic
        numeric["snapshot_schema_version"] = _DIAGNOSTIC_SHAPE_VERSION_FOR_BACKFILL
    else:
        numeric["diagnostic_snapshot"] = None
        numeric["snapshot_schema_version"] = None

    return numeric


# Mirrors screener.py's _DIAGNOSTIC_SHAPE_VERSION (currently 3) — kept as
# its own constant for the same lazy-import/circular-import reason as
# _FULL_SNAPSHOT_BUILD_TIMEOUT_S above. MUST be bumped in lockstep with
# screener.py's constant whenever the rendered diagnostic shape changes,
# or a backfill-written snapshot would be silently treated as stale by the
# read path's version check (safe failure mode — falls back to cut-down
# reconstruction — but defeats the point of this feature). Covered by
# test_radar_full_snapshot_backfill.py's version-parity test.
#
# 2026-11-24 — bumped 2->3 in lockstep with screener.py: see that file's
# comment on _DIAGNOSTIC_SHAPE_VERSION (financialTrends backfill gap).
# Renamed from _DIAGNOSTIC_SCHEMA_VERSION_FOR_BACKFILL the same day to make
# explicit this governs ONLY presentational shape, never intrinsic-value
# staleness — see MODEL_VERSION's own comment above for that separate,
# independently-compared concern.
_DIAGNOSTIC_SHAPE_VERSION_FOR_BACKFILL = 3

# Hotfix 2026-12-29: screener.py's _degraded_diagnostic (added in
# f795efa9, "Freemium gate — Fases 1-3") imports this constant, but the
# constant itself was never committed here — it only ever existed in an
# unrelated, still-uncommitted local WIP branch. Production has been
# raising ImportError on every degraded-diagnostic fallback since that
# commit deployed. Restoring just the allow-list screener.py needs;
# the fuller "selective recovery" mechanism that originally defined it
# stays out of this commit — minimal fix only.
SELECTIVE_RECOVERY_SAFE_FIELDS = (
    "financialTrends", "revenueBreakdown", "financialHealth", "roicAdjustedForBuybacks",
)


def _extract_fundamentals(data: dict) -> tuple[dict, dict]:
    """Fase 12B, 2026-12-23: pulls the raw-fundamentals block get_fundamental_
    analysis now exposes (book_value, shares_outstanding_latest, market_cap,
    enterprise_value, total_debt, cash, ebitda, data_source, fiscal_period_dates
    — all already fetched/computed for the DCF, zero new provider calls here)
    into the two JSONB shapes company_valuations.fundamentals/
    fundamentals_calculated expect. Returns (fundamentals, fundamentals_calculated),
    each possibly containing None values for whatever wasn't available — never
    fabricated.

    Mirrors Fase 12A's sign-guard discipline for the DERIVED ratios (P/B null
    when book_value <= 0, EV/EBITDA null when ebitda <= 0) — this is a
    separate persisted record from market.py's score, but the same economic
    rule applies: a ratio over non-positive book value/EBITDA is undefined,
    not a real number to store as if it meant something.

    reported_currency is recorded as "USD" because financial_data_service's
    per-period converters (_income_period/_balance_period/_cashflow_period)
    discard the original reported currency once a row is FX-converted — the
    pipeline has no way to report the pre-conversion currency today (a known
    gap, not silently assumed to not exist; see Fase 11B Frente 2's finding
    on financial_data_service.py). provider_filing_date is omitted for the
    same reason (fillingDate/acceptedDate aren't propagated from FMP's raw
    response into these builders yet)."""
    book_value = data.get("book_value")
    shares_out = data.get("shares_outstanding_latest")
    market_cap = data.get("market_cap")
    enterprise_value = data.get("enterprise_value")
    total_debt = data.get("total_debt")
    ebitda = data.get("ebitda")
    fiscal_dates = data.get("fiscal_period_dates") or []

    fundamentals = {
        "book_value_total": book_value,
        "shares_outstanding": shares_out,
        "ebitda": ebitda,
        "enterprise_value": enterprise_value,
        "total_debt": total_debt,
        "total_equity": book_value,
        "reported_currency": "USD",
        "fiscal_period_end_date": fiscal_dates[-1] if fiscal_dates else None,
        "provider_name": data.get("data_source"),
        "provider_filing_date": None,
    }

    book_value_per_share = (
        round(book_value / shares_out, 4) if book_value is not None and shares_out else None
    )
    price_to_book = (
        round(data["current_price"] / book_value_per_share, 4)
        if book_value_per_share and book_value_per_share > 0
        and data.get("current_price") is not None
        else None
    )
    ev_to_ebitda_computed = (
        round(enterprise_value / ebitda, 4)
        if enterprise_value is not None and ebitda and ebitda > 0
        else None
    )
    debt_to_equity_computed = (
        round(total_debt / book_value, 4) if total_debt is not None and book_value else None
    )

    fundamentals_calculated = {
        "book_value_per_share": book_value_per_share,
        "price_to_book": price_to_book,
        "ev_to_ebitda": ev_to_ebitda_computed,
        "debt_to_equity": debt_to_equity_computed,
        "calc_version": "v1",
    }
    return fundamentals, fundamentals_calculated


def scenarios_from_fetched_data(ticker: str, data: dict, scenarios_override: dict | None = None) -> dict:
    """Same result shape as compute_numeric_valuation, but takes a `data`
    dict the caller ALREADY fetched via get_fundamental_analysis — used by
    the live /company-diagnostic route (screener.py) to persist a write-
    through valuation from its own existing fetch, instead of this module
    re-fetching the same ticker a second time (2026-10-20, "sin recalcular
    innecesariamente los estados financieros").

    `scenarios_override` (2026-11-24, Redis/Supabase divergence fix): the
    live /company-diagnostic route's `build_company_diagnostic` already
    computes bear/base/bull/current_price from this same `dcf` block
    (company_diagnostic_service.py's own `_primary_scenarios`/
    `_fallback_relative_scenarios` calls) before this function ever runs.
    Passing that result back in here — screener.py reconstructs it from
    the diagnostic's own `valuation.{conservative,baseFairValue,
    optimistic,currentPrice}` — skips a second, independent recomputation
    of the exact same numbers from the exact same inputs. Two separate
    calls to the same scenario functions can diverge (different fallback
    branch taken, subtle float/rounding path) even when neither is wrong
    on its own; this makes "what gets shown" and "what gets persisted as
    vigente" structurally the same computation, not two. Omit (or pass
    None) to recompute from `dcf` as before — e.g. the backfill path,
    which has no live-built diagnostic to reuse."""
    from app.services.company_diagnostic_service import _primary_scenarios, _fallback_relative_scenarios
    from app.api.routes.screener import _latest_reported_earnings_period

    dcf = data.get("dcf") or {}
    if not dcf:
        fundamentals, fundamentals_calculated = _extract_fundamentals(data)
        return {
            "validation_status": "insufficient_data",
            "error_detail": "no dcf block on fundamental_analysis result",
            "fundamentals": fundamentals,
            "fundamentals_calculated": fundamentals_calculated,
        }

    if scenarios_override is not None and scenarios_override.get("base") is not None:
        scenarios = scenarios_override
    else:
        scenarios = _primary_scenarios(dcf)
        if not scenarios or scenarios.get("current_price") is None:
            scenarios = _fallback_relative_scenarios(dcf, data)
    if not scenarios or scenarios.get("base") is None:
        fundamentals, fundamentals_calculated = _extract_fundamentals(data)
        return {
            "validation_status": "insufficient_data",
            "error_detail": (
                f"no primary or relative-valuation scenario "
                f"(gqv_status={(dcf.get('gqv_fair_value') or {}).get('status')}, "
                f"legacy_dcf_present={bool(dcf.get('scenarios'))}, "
                f"relative_valuation_present={bool(dcf.get('relative_valuation'))})"
            ),
            "fundamentals": fundamentals,
            "fundamentals_calculated": fundamentals_calculated,
        }

    try:
        financial_report_period = _latest_reported_earnings_period(ticker) or None
    except Exception as e:
        logger.info("scenarios_from_fetched_data(%s): earnings-period lookup failed: %s", ticker, e)
        financial_report_period = None

    review_reason = _anomaly_review_reason(scenarios, dcf, ticker=ticker)
    validation_status = "under_review" if review_reason else "valid"
    fundamentals, fundamentals_calculated = _extract_fundamentals(data)

    return {
        "validation_status": validation_status,
        "error_detail": review_reason,
        "intrinsic_value_usd": scenarios["base"],
        "currency": "USD",
        "company_name": data.get("company_name"),
        "fundamentals": fundamentals,
        "fundamentals_calculated": fundamentals_calculated,
        "methodology": _methodology_label(scenarios, dcf),
        "model_version": MODEL_VERSION,
        "financial_report_period": financial_report_period,
        "assumptions": {
            # Radar legacy-engine audit, 2026-10-29: `dcf["wacc_details"]`
            # (set by `_calc_wacc`/`financial_engine.build_financial_
            # fair_value`) never carries a "wacc_pct" key — only `dcf[
            # "gqv_fair_value"]["wacc_details"]` does, for GQV-methodology
            # rows. This made every persisted row's assumptions.discount_
            # rate_pct silently NULL regardless of methodology (confirmed:
            # every row in company_valuations, GQV or legacy/financial,
            # had it null) — a real gap for anyone reviewing an under_
            # review case from Supabase without recomputing the whole
            # pipeline. `dcf["base_discount_rate_pct"]` is the real,
            # always-present field (legacy/financial engines) that this
            # should have read; GQV rows fall back to their own nested copy.
            "discount_rate_pct": (
                dcf.get("base_discount_rate_pct")
                or (dcf.get("gqv_fair_value") or {}).get("wacc_details", {}).get("wacc_pct")
            ),
            "fcf_assumptions": scenarios.get("fcf_assumptions"),
            "bear": scenarios.get("bear"),
            "bull": scenarios.get("bull"),
            "peer_count": scenarios.get("_peer_count"),
            # Dual-track transparency (2026-11-12 audit, GOOGL review):
            # fundamental_analysis_service.py already computes these every
            # time the GQV path runs (see shadow_dual_track_service.py),
            # and its blended value silently overwrites base/bear/bull
            # above — but until now nothing persisted the two tracks' own
            # values/weights, making that overwrite unauditable from
            # Supabase alone. Purely additive: reads data already computed
            # upstream, invents nothing, changes no formula/weight. A
            # missing/None sub-field here means the dual-track computation
            # genuinely didn't produce that component (e.g. REIT sector, no
            # real WACC, or the blend itself didn't fire because one track
            # was unavailable) — never coerced to 0.
            "dual_track": _dual_track_assumptions(scenarios.get("shadow_dual_track")),
        },
    }


# Backfill-pilot audit, 2026-10-27 (AXON) — a completed, non-failing
# computation can still be untrustworthy. These two triggers never adjust
# a single number the engine produced; they only decide whether that
# number is allowed to present as `valid` or must wait for human review
# as `under_review`. Deliberately conservative (wide bands) — this must
# never fire on the normal 12-27% intrinsic-vs-price spread already seen
# across this universe's real tickers.
_REVIEW_GAP_RATIO_LOW = 0.20   # intrinsic < 20% of price
_REVIEW_GAP_RATIO_HIGH = 5.0   # intrinsic > 5x price

# BRK.B audit, 2026-11-13: the Residual Income engine's target ROE blends
# historical GAAP ROE with a quality-factor view. For BRK.B that blend's
# quality weight renormalizes from its nominal 20% to an effective 40%
# (wall_street_value_pct/industry_value_pct both None for this ticker — see
# assumptions_engine.py's weighted_mean), amplifying a historical ROE already
# distorted by unrealized gains/losses on Berkshire's equity portfolio
# (ASU 2016-01). Independent cross-checks (normalized-ROE Residual Income,
# sum-of-parts, reconstructed multiples) all land well below the engine's
# $755.92 output. This is a narrow, explicit flag — NOT a general rule based
# on the correlation-based distortion detector explored in that audit (not
# validated on enough tickers yet to automate). Ticker keys use the
# normalize_ticker_symbol canonical form (dots -> hyphens, uppercase).
_CONGLOMERATE_ROE_REVIEW_TICKERS = {"BRK-B", "BRK-A"}

_CONGLOMERATE_ROE_REVIEW_REASON = (
    "Valoración en revisión metodológica. En Berkshire Hathaway, las "
    "fluctuaciones contables de su cartera de inversiones pueden distorsionar "
    "el ROE histórico y afectar la estimación de valor."
)


def _anomaly_review_reason(scenarios: dict, dcf: dict, ticker: str | None = None) -> Optional[str]:
    """None when the valuation is trustworthy; otherwise a human-readable
    reason to store in error_detail and surface as validation_status=
    'under_review' instead of 'valid'."""
    if ticker and normalize_ticker_symbol(ticker) in _CONGLOMERATE_ROE_REVIEW_TICKERS:
        return _CONGLOMERATE_ROE_REVIEW_REASON

    if dcf.get("operating_margin_anchor_reliable") is False:
        return dcf.get("operating_margin_anchor_warning") or (
            "operating_margin_anchor computed from a thin mixed-regime trend — unreliable 10-year anchor"
        )

    base = scenarios.get("base")
    price = scenarios.get("current_price")
    if base is not None and price and price > 0:
        ratio = base / price
        if ratio < _REVIEW_GAP_RATIO_LOW or ratio > _REVIEW_GAP_RATIO_HIGH:
            return (
                f"intrinsic/price ratio {ratio:.3f}x fuera del rango esperado "
                f"({_REVIEW_GAP_RATIO_LOW}x-{_REVIEW_GAP_RATIO_HIGH}x) — requiere revisión manual antes de publicarse como válida"
            )
    return None


async def get_persisted_valuation(ticker: str, *, force_fresh: bool = False) -> Optional[dict]:
    """The current (is_current=true) row for `ticker`, or None if it has
    never been computed. Redis fast-path in front of Supabase, same role
    Redis already plays everywhere in this codebase — Supabase stays the
    source of truth; a cache miss or expiry always falls through to it.

    `force_fresh` (2026-11-24, Redis/Supabase divergence fix): skips this
    1h read-through cache entirely and reads Supabase directly — used by
    screener.py whenever this call is deciding WHICH valuation is
    authoritative (reconciling a `company_diagnostic:v10:*` cache hit, or
    deciding what to fall back to after a failed persist). That decision
    must never depend on a cache that can itself lag a just-confirmed
    write by up to an hour; every normal "do we have a valuation at all"
    read keeps using the fast path unchanged. Still refreshes the 1h
    cache afterward so other, non-identity-critical callers benefit."""
    ticker = normalize_ticker_symbol(ticker)
    cache_key = _READ_CACHE_KEY.format(ticker=ticker)
    if not force_fresh:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached or None  # a cached explicit "no row" is stored as {} below

    db = get_supabase()
    try:
        result = await run_query(
            db.table("company_valuations").select("*").eq("ticker", ticker).eq("is_current", True).limit(1)
        )
    except Exception:
        # 2026-10-28 P0: this was the ONLY unguarded Supabase call on the
        # /company-diagnostic cache-miss path (screener.py's
        # _company_diagnostic_result calls this unconditionally, before
        # _attempt_build even starts) — a transient Postgrest/connection
        # hiccup under concurrent load (confirmed reproducible for NVDA:
        # ~75% failure in a 10-request burst, same "fast <1s generic 500"
        # signature as the AAPL incident this same day) propagated straight
        # past every fallback below it into main.py's generic 500 handler.
        # Treat a failed read exactly like "no row cached yet" — callers
        # already handle None/falsy by either retrying the live build or
        # degrading honestly, never by fabricating a valuation.
        logger.exception("get_persisted_valuation(%s): Supabase read failed", ticker)
        return None
    row = (result.data or [None])[0]
    cache_set(cache_key, row or {}, ttl=_READ_CACHE_TTL_S)
    return row


async def _invalidate_read_cache(ticker: str) -> None:
    cache_delete(_READ_CACHE_KEY.format(ticker=normalize_ticker_symbol(ticker)))


# 2026-10-30 P0 (CHTR incident): `_invalidate_read_cache` above only ever
# cleared THIS module's own internal 1h read-through cache
# (`company_valuation:v1:*`, the one `get_persisted_valuation` uses) — it
# never touched the much longer-lived PUBLIC ficha cache screener.py
# writes under `company_diagnostic:v10:{lang}:{ticker}[:premium]`
# (`_COMPANY_DIAGNOSTIC_CACHE_TTL` = 2 years). That cache is checked FIRST
# in `_company_diagnostic_result`, before this table is ever consulted —
# so any publish that happens outside the live /company-diagnostic route
# (a backfill run, a one-off recompute script, anything calling
# `persist_valuation` directly) left a stale v10 entry fully able to
# outlive the new, correct Supabase row by up to 2 years. Confirmed live:
# CHTR's Supabase row updated to $1,156.84, its public endpoint kept
# serving $3,025.33 from a v10 entry cached before the recompute.
#
# Deliberately a LAZY import of screener's own key-builder (not a
# module-level one) — screener.py already imports this module at call
# time inside several of its functions, so a module-level import here
# would be circular; by the time any valuation is actually persisted,
# both modules are already fully loaded.
def _invalidate_public_diagnostic_cache(ticker: str) -> None:
    try:
        from app.api.routes.screener import _company_diagnostic_cache_key
    except Exception as e:
        # Never let a refactor of screener.py's private key format turn an
        # otherwise-successful valuation publish into a crash — worst case
        # here is the OLD staleness bug returning for this one publish,
        # not a failed write. Logged loudly so it's never silently stale.
        logger.warning("_invalidate_public_diagnostic_cache(%s): couldn't import key builder, cache left untouched: %s", ticker, e)
        return
    ticker = normalize_ticker_symbol(ticker)
    for lang in ("es", "en"):
        for tier in ("free", "premium"):
            # cache_delete swallows its own Redis errors (app/core/cache.py)
            # and never raises in real operation — this per-key try/except
            # is belt-and-suspenders so even an unexpected failure (or a
            # test double standing in for one) can't abort the remaining
            # 3 keys, let alone escape this function. A Redis outage here
            # degrades to "cache left stale for now", never to a failed/
            # aborted publish — the read-time reconciliation check in
            # screener.py's _company_diagnostic_result (the
            # `_valuation_computed_at` stamp) is the backstop for exactly
            # that case.
            try:
                cache_delete(_company_diagnostic_cache_key(ticker, lang, tier=tier))
            except Exception as e:
                logger.warning("_invalidate_public_diagnostic_cache(%s): cache_delete raised for lang=%s tier=%s: %s", ticker, lang, tier, e)


async def persist_valuation(
    ticker: str, computed: dict, prior_attempt_count: int = 0,
    diagnostic_snapshot: dict | None = None, snapshot_schema_version: int | None = None,
) -> dict:
    """Writes `compute_numeric_valuation`'s output to Supabase. A 'valid'
    or 'insufficient_data' result atomically becomes the new current row
    (via the set_current_company_valuation RPC — see migrations/114's own
    docstring for why this needs to be one DB transaction, not two
    separate calls from here). A 'failed' result is logged as plain
    history (is_current=false) and NEVER touches the existing current
    row — a transient FMP/Finnhub hiccup can never erase a real,
    previously-valid valuation.

    `prior_attempt_count` (the existing current row's attempt_count, 0 if
    none) drives the migration-115 backoff columns: a 'valid' result
    resets the backoff entirely; 'failed'/'insufficient_data' advance it.
    These columns are maintained here, not in the migration-114 RPC
    itself, so that RPC's original atomicity guarantee needs no change —
    a crash between the RPC and this follow-up update only leaves retry
    *timing* stale, never the valuation itself, which already committed."""
    ticker = normalize_ticker_symbol(ticker)
    db = get_supabase()
    now_iso = datetime.now(timezone.utc).isoformat()

    if computed["validation_status"] == "failed":
        new_attempt_count, next_retry_at = _compute_backoff(prior_attempt_count)
        row = {
            "ticker": ticker,
            "currency": "USD",
            "methodology": "n/a",
            "model_version": MODEL_VERSION,
            "validation_status": "failed",
            "error_detail": computed.get("error_detail"),
            "is_current": False,
            "attempt_count": new_attempt_count,
            "last_attempt_at": now_iso,
            "next_retry_at": next_retry_at,
        }
        await run_query(db.table("company_valuations").insert(row))
        return row

    # Bug found 2026-10-29 while testing the full-snapshot backfill
    # extension: set_current_company_valuation's RPC (migration 114) always
    # INSERTs a brand-new row — its column list has never included
    # diagnostic_snapshot/snapshot_schema_version (migration 117 widened
    # the status CHECK/enum, not this INSERT) — so every write through
    # this RPC silently started the new current row with a NULL snapshot,
    # regardless of whether the row it just replaced had a real one. The
    # follow-up UPDATE below only ever WROTE a snapshot when the caller
    # passed a fresh one; it never preserved an existing one when the
    # caller didn't (e.g. any numeric-only recompute of an already-
    # snapshotted ticker) — directly contradicting this module's own
    # documented guarantee ("a backfill-only write can't erase a snapshot
    # a real user visit already persisted"). Carry the PRIOR current row's
    # snapshot forward explicitly whenever this call doesn't have a newer
    # one of its own, so a plain numeric recompute never regresses a
    # ticker that already had a rich ficha.
    # Fase 12B, 2026-12-23: fundamentals (book value, EBITDA, EV, etc.) follow
    # the exact same carry-forward discipline as diagnostic_snapshot above —
    # a recompute that genuinely didn't fetch fresh fundamentals this tick
    # (e.g. a pure cache-hit re-validation) must never null out a real,
    # previously-persisted fundamentals block. Read in the SAME query as the
    # snapshot carry-forward (one round trip, not two).
    carried_snapshot, carried_schema_version = diagnostic_snapshot, snapshot_schema_version
    carried_fundamentals = computed.get("fundamentals")
    carried_fundamentals_calc = computed.get("fundamentals_calculated")
    carried_company_name = computed.get("company_name")
    # Fresh fundamentals this tick get "now" as their fetch timestamp; carried
    # (not re-fetched) ones must carry their OWN original timestamp forward too
    # — otherwise a plain cache-hit recompute would look like it re-fetched
    # fundamentals it actually just inherited.
    fundamentals_fetched_at = now_iso if carried_fundamentals is not None else None
    if carried_snapshot is None or carried_fundamentals is None:
        try:
            prior = await run_query(
                db.table("company_valuations")
                .select("diagnostic_snapshot,snapshot_schema_version,fundamentals,fundamentals_calculated,company_name,fundamentals_fetched_at")
                .eq("ticker", ticker).eq("is_current", True).limit(1)
            )
            prior_row = (prior.data or [None])[0]
            if prior_row:
                if carried_snapshot is None and prior_row.get("diagnostic_snapshot") is not None:
                    carried_snapshot = prior_row["diagnostic_snapshot"]
                    carried_schema_version = prior_row.get("snapshot_schema_version")
                if carried_fundamentals is None and prior_row.get("fundamentals") is not None:
                    carried_fundamentals = prior_row["fundamentals"]
                    carried_fundamentals_calc = prior_row.get("fundamentals_calculated")
                    fundamentals_fetched_at = prior_row.get("fundamentals_fetched_at")
                if carried_company_name is None and prior_row.get("company_name"):
                    carried_company_name = prior_row["company_name"]
        except Exception as e:
            logger.warning("persist_valuation(%s): couldn't read prior snapshot/fundamentals to carry forward (non-fatal): %s", ticker, e)

    result = await run_query(
        db.rpc("set_current_company_valuation", {
            "p_ticker": ticker,
            "p_intrinsic_value_usd": computed.get("intrinsic_value_usd"),
            "p_currency": computed.get("currency", "USD"),
            "p_methodology": computed.get("methodology") or "n/a",
            "p_model_version": computed.get("model_version", MODEL_VERSION),
            "p_financial_report_period": computed.get("financial_report_period"),
            "p_assumptions": computed.get("assumptions"),
            "p_validation_status": computed["validation_status"],
            "p_company_name": carried_company_name,
            "p_fundamentals": carried_fundamentals,
            "p_fundamentals_calculated": carried_fundamentals_calc,
            "p_fundamentals_fetched_at": fundamentals_fetched_at,
        })
    )
    row = (result.data or [{}])[0] if isinstance(result.data, list) else result.data

    if computed["validation_status"] in ("insufficient_data", "under_review"):
        new_attempt_count, next_retry_at = _compute_backoff(prior_attempt_count)
    else:  # 'valid' — a real success resets backoff entirely
        new_attempt_count, next_retry_at = 0, None
    try:
        row_id = row.get("id") if isinstance(row, dict) else None
        if row_id:
            follow_up = {
                "attempt_count": new_attempt_count,
                "last_attempt_at": now_iso,
                "next_retry_at": next_retry_at,
                # set_current_company_valuation's RPC signature (migration
                # 114/116) has no p_error_detail param, so a 'valid'/
                # 'under_review'/'insufficient_data' row written through it
                # never got the human-readable review reason persisted —
                # found 2026-10-27 during the Fase-2 50-ticker batch, where
                # PLTR/F landed under_review with error_detail=NULL despite
                # _anomaly_review_reason() computing a real reason. Folded
                # into this already-existing follow-up UPDATE rather than
                # widening the RPC, since this column update is already
                # unconditional.
                "error_detail": computed.get("error_detail"),
            }
            # migration 117, fixed 2026-10-29 (see the carry-forward block
            # above): writes the NEW snapshot when this call built one, or
            # re-applies the PRIOR row's snapshot so the RPC's bare INSERT
            # (which never includes this column) can't silently null it —
            # either way, never leaves a real existing snapshot behind.
            if carried_snapshot is not None:
                follow_up["diagnostic_snapshot"] = carried_snapshot
                follow_up["snapshot_schema_version"] = carried_schema_version
            await run_query(
                db.table("company_valuations").update(follow_up).eq("id", row_id)
            )
            row = {**row, **follow_up}
    except Exception as e:
        logger.warning("persist_valuation(%s): backoff-tracking update failed (non-fatal): %s", ticker, e)

    await _invalidate_read_cache(ticker)
    # Any publish that reaches this point just changed what `ticker`'s
    # CURRENT valuation is — the public ficha cache must stop serving
    # whatever it had cached before, in every language/tier combination,
    # regardless of which code path (live route vs. backfill/recompute
    # script) produced this publish. Supabase has already committed by
    # this line — wrapped so even an unexpected bug in the invalidation
    # helper itself can only leave the cache stale (same failure mode as
    # today's Redis-unreachable case, covered by the read-time
    # reconciliation backstop in screener.py), never undo or fail this
    # already-successful publish.
    try:
        _invalidate_public_diagnostic_cache(ticker)
    except Exception as e:
        logger.warning("persist_valuation(%s): public cache invalidation raised, publish already committed: %s", ticker, e)
    return row


async def persist_diagnostic_snapshot_only(
    ticker: str, diagnostic_snapshot: dict, shape_version: int, expected_row_id: str,
) -> bool:
    """2026-11-24 (Nuvos Radar P1 D.1 follow-up). A narrow write path for
    screener.py's `_diagnostic_only_refresh`: updates ONLY `diagnostic_
    snapshot` and `snapshot_schema_version` on the ticker's current row —
    never `intrinsic_value_usd`, `assumptions`, `methodology`,
    `model_version`, `financial_report_period`, or `validation_status`,
    and never through `set_current_company_valuation` (that RPC always
    INSERTs a brand-new current row, which is exactly the "republish a
    valuation" behavior this function exists to avoid). Callers MUST NOT
    use this as a substitute for persist_valuation when a real valuation
    needs to change.

    Concurrency: `expected_row_id` is the id of the row the caller read
    BEFORE running its (possibly slow, provider-bound) live rebuild. The
    UPDATE is scoped to `.eq("id", expected_row_id).eq("is_current", True)`
    — if a real valuation republish (persist_valuation/set_current_company_
    valuation) landed concurrently, that row's id changed and/or is_current
    flipped, so this UPDATE matches zero rows. Returns False in that case
    — the caller must re-read get_persisted_valuation and serve THAT,
    never retry blindly, since retrying would risk clobbering the newer
    valuation's own diagnostic_snapshot with this stale merge."""
    db = get_supabase()
    try:
        result = await run_query(
            db.table("company_valuations")
            .update({"diagnostic_snapshot": diagnostic_snapshot, "snapshot_schema_version": shape_version})
            .eq("id", expected_row_id).eq("is_current", True)
        )
    except Exception as e:
        logger.warning("persist_diagnostic_snapshot_only(%s): Supabase write failed, non-fatal: %s", ticker, e)
        return False

    updated = bool(result.data)
    if not updated:
        logger.info(
            "persist_diagnostic_snapshot_only(%s): row id=%s is no longer the current row (concurrent valuation "
            "republish) — skipped, nothing written", ticker, expected_row_id,
        )
        return False

    await _invalidate_read_cache(ticker)
    try:
        _invalidate_public_diagnostic_cache(ticker)
    except Exception as e:
        logger.warning("persist_diagnostic_snapshot_only(%s): public cache invalidation raised, write already committed: %s", ticker, e)
    return True


async def persist_financial_trends_only(ticker: str) -> dict:
    """2026-11-24 (Diego: "no autorizo ejecutar compute_full_diagnostic_
    valuation para la carga inicial de las 80 empresas... el objetivo es
    completar los datos diagnósticos sin republicar ni modificar los
    valores de las empresas"). A narrower sibling of screener.py's
    `_diagnostic_only_refresh` for exactly ONE field: `financialTrends`.

    Structurally CANNOT touch `intrinsic_value_usd`, `assumptions`,
    `validation_status`, `error_detail`, `model_version`,
    `financial_report_period`, or which row `is_current` points at — it
    never imports or calls `persist_valuation`, `set_current_company_
    valuation`, or `compute_full_diagnostic_valuation`; its only write is
    `persist_diagnostic_snapshot_only`, whose own column list is just
    `diagnostic_snapshot`/`snapshot_schema_version` (see that function's
    docstring above). Never creates a row — a ticker with no persisted
    valuation is skipped outright, never seeded with one here (that
    decision belongs to an explicit, separately-authorized backfill).

    Deliberately passes the row's EXISTING `snapshot_schema_version`
    through unchanged — never bumps it to `_DIAGNOSTIC_SHAPE_VERSION_FOR_
    BACKFILL`/3 itself, even though company_diagnostic_service.py's
    `build_financial_trends` is the same v3-introducing field. This
    function only verifies `financialTrends` itself; the rest of the v3
    contract (narrative/badges/competitor-sector formatting) is NOT
    recomputed here, so claiming full v3 compliance would be dishonest —
    that labeling decision is left to the existing `_diagnostic_only_
    refresh` path (screener.py), which actually rebuilds the whole
    diagnostic before stamping v3.

    2026-11-24, AAPL-canary follow-up: calls `get_historical_financials_
    only` (fundamental_analysis_service.py), NOT the full `get_fundamental_
    analysis` — the full function has a single return point at its very
    end, so a transient slowdown in ANYTHING after the historical section
    (both Yahoo `get_analyst_estimates` call sites, the DCF/Fair-Value-
    Engine computation, or the ~10x peer-enrichment fan-out) discarded the
    already-computed historical data too, which is exactly what happened
    in the real AAPL canary (confirmed timeout, root-caused to Yahoo
    rate-limiting amplified by peer fan-out — see that investigation's own
    report). `get_historical_financials_only` reuses the IDENTICAL
    historical-computation logic (verified: no sector-conditional code
    anywhere modifies revenue/margin/FCF/debt trends after their initial
    computation) while skipping Yahoo/DCF/peers entirely — see its own
    docstring for exactly what it does and does not call, and for the one
    disclosed residual risk it does NOT remove (get_financials' own
    dedup-claim wait and YFinance-provider fallback)."""
    from app.services.fundamental_analysis_service import get_historical_financials_only
    from app.services.company_diagnostic_service import build_financial_trends

    # Canonical form used end-to-end below (persisted-row lookup, provider
    # call, earnings-period cache key, snapshot write, and this function's
    # own returned/logged `ticker`) — without this, a caller passing an
    # alternate spelling (e.g. "brk.b") would still resolve the right row
    # via get_persisted_valuation (which normalizes internally), but every
    # OTHER call below would key off the raw, unnormalized string instead,
    # silently diverging from the canonical identity the live route
    # (_company_diagnostic_result, which normalizes before ever reaching
    # _diagnostic_only_refresh) always uses for the same ticker.
    ticker = normalize_ticker_symbol(ticker)

    persisted = await get_persisted_valuation(ticker, force_fresh=True)
    if not persisted or not persisted.get("id"):
        return {"ticker": ticker, "outcome": "skipped_no_row"}

    row_id = persisted["id"]
    existing_snapshot = persisted.get("diagnostic_snapshot") or {}
    existing_schema_version = persisted.get("snapshot_schema_version")

    # NOT the 8.0s `_LIVE_BUILD_TIMEOUT_S` used by the full live-rebuild
    # path — that budget was sized for the FULL get_fundamental_analysis
    # (Yahoo + DCF + ~10x peer fan-out), which this path no longer runs.
    # `get_historical_financials_only` makes exactly one real provider
    # call: `get_financials` (financial_data_service.py), which fetches 6
    # statement types in parallel, each individually bounded at a 14s
    # `requests` timeout (financial_data_service.py: FMPProvider's income/
    # balance/cashflow calls) — so 15.0s (14s + a small buffer) is the
    # genuine, justified ceiling for the NORMAL case, not an arbitrary
    # round number and not the old number quietly raised to hide the
    # problem. Disclosed, not hidden: `get_financials` itself still has a
    # ~60s worst-case dedup/claim wait under concurrent-fetch contention,
    # and can still fall back to `YFinanceProvider` if both FMP and
    # Fiscal.ai fail — this path cannot remove that, since it deliberately
    # reuses `get_financials` unchanged rather than forking a parallel
    # fetch path (see get_historical_financials_only's own docstring). On
    # timeout here, nothing is written — same failure-preservation
    # behavior as always.
    _HISTORICAL_ONLY_TIMEOUT_S = 15.0

    try:
        data = await asyncio.wait_for(
            asyncio.to_thread(get_historical_financials_only, ticker), timeout=_HISTORICAL_ONLY_TIMEOUT_S,
        )
    except asyncio.TimeoutError:
        logger.warning(
            "persist_financial_trends_only(%s): get_historical_financials_only exceeded %ss cap — "
            "preserving existing financialTrends untouched, nothing written", ticker, _HISTORICAL_ONLY_TIMEOUT_S,
        )
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": "timeout"}
    except Exception as e:
        logger.warning(
            "persist_financial_trends_only(%s): get_historical_financials_only raised — "
            "preserving existing financialTrends untouched, nothing written: %s", ticker, e,
        )
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": str(e)}

    if not data:
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": "empty result"}

    trends = build_financial_trends(data)
    if trends is None:
        return {"ticker": ticker, "outcome": "no_trend_data"}

    # 2026-11-25 (PCG incident, write-ordering fix): the freshness stamp
    # used to be fetched AFTER already persisting `trends` — a Finnhub
    # miss (no validly reported period) still left `financialTrends`
    # written with `_earningsPeriodAsOf: None`, real data but permanently
    # unstampable until some LATER run got lucky with Finnhub. Now this is
    # a gate: nothing is written at all — not `financialTrends`, not
    # `computedAt`, not Redis — unless a real reported period is obtained
    # first. A ticker with no valid period today is retried on its next
    # scheduled run, same as a provider failure, rather than leaving a
    # stamped-but-unstamped row to reconcile later. Reuses the existing
    # earnings-period signal already used elsewhere in screener.py to
    # invalidate the quick-analysis cache ("a NEW reported earnings
    # period") — not an arbitrary TTL — so _diagnostic_only_refresh can
    # later tell "fresh" from "stale" without re-running get_fundamental_
    # analysis just to find out.
    from app.api.routes.screener import _latest_reported_earnings_period
    earnings_period = await asyncio.to_thread(_latest_reported_earnings_period, ticker)
    if earnings_period is None:
        return {"ticker": ticker, "outcome": "skipped_no_reported_period"}
    trends["_earningsPeriodAsOf"] = earnings_period

    merged_snapshot = dict(existing_snapshot)
    merged_snapshot["financialTrends"] = trends
    wrote = await persist_diagnostic_snapshot_only(
        ticker, merged_snapshot, existing_schema_version, expected_row_id=row_id,
    )
    if not wrote:
        return {"ticker": ticker, "outcome": "lost_race_skipped"}

    return {"ticker": ticker, "outcome": "updated", "computedAt": trends.get("computedAt")}


# 2026-12-09 Fase 2, Opción A (Diego: "sin recalcular, modificar ni mostrar
# valoraciones no confirmadas"). Explicit allowlist — this mechanism must
# NEVER silently reach any other `insufficient_data` ticker (SPG, OTIS,
# EQIX, PANW, PLD, RNR, WY, NLY, MRSH remain exactly as they were). Adding
# a ticker here is a deliberate, separate decision, never automatic.
SELECTIVE_RECOVERY_TICKERS = frozenset({"LRCX", "BA", "DOW", "MRNA", "ROK"})

# Explicit ALLOW-list (Diego: "lista blanca explícita, no lista negra") of
# `build_company_diagnostic`'s own top-level keys that are safe to persist
# through this path — each one verified by reading its own construction
# code (company_diagnostic_service.py) before being added here:
#   - "financialTrends": already the pre-existing persist_financial_
#     trends_only precedent — pure historical revenue/margin/FCF arrays.
#   - "revenueBreakdown": `[{"category": segment_name, "percentage": pct}]`
#     — segment mix of REPORTED revenue, no price or fair value involved.
#   - "financialHealth": long-term debt, net cash, ROIC%, operating/net
#     margin, operating cash flow — all balance-sheet/profitability facts
#     about the business itself, never a price multiple or a valuation
#     conclusion.
#   - "roicAdjustedForBuybacks": a bool methodology-disclosure flag (was a
#     buyback-compressed-equity ROIC fallback used), not a number and not
#     a conclusion about whether the stock is cheap or expensive.
# Deliberately EXCLUDED, even though build_company_diagnostic also returns
# them: "score"/"scoreLabel"/"pillarScores"/"badges"/"valuation" (explicit
# per Diego's instructions), "sectorModelNote" (explicitly narrates HOW/
# whether a Fair Value could be built — valuation-adjacent commentary),
# and "moatPoints"/"competitorComparison"/"sectorComparison" (not expressly
# authorized — "si aparece un campo nuevo que no esté expresamente
# autorizado, no debe persistirse automáticamente"; competitor/sector
# comparisons in particular are peer-multiple comparisons, exactly the
# kind of valuation-adjacent signal this mechanism must not surface).
SELECTIVE_RECOVERY_SAFE_FIELDS = (
    "financialTrends", "revenueBreakdown", "financialHealth", "roicAdjustedForBuybacks",
)

# Fields that must NEVER appear in what this function persists, checked
# defensively even though SELECTIVE_RECOVERY_SAFE_FIELDS is itself an
# allow-list (belt-and-suspenders against a future edit widening the
# allow-list by accident, or an old_snapshot that somehow already carried
# one of these from a different code path).
_SELECTIVE_RECOVERY_FORBIDDEN_FIELDS = (
    "score", "scoreLabel", "pillarScores", "badges", "valuation", "baseFairValue",
    "sectorModelNote", "moatPoints", "competitorComparison", "sectorComparison",
    "investmentThesis", "noiseVsReality", "actionPlan",
)

_SELECTIVE_RECOVERY_BUILD_TIMEOUT_S = 15.0


async def rebuild_diagnostic_snapshot_fields_only(ticker: str, lang: str = "es") -> dict:
    """2026-12-09 Fase 2, Opción A — selective, allowlist-restricted
    recovery for the 5 tickers in SELECTIVE_RECOVERY_TICKERS ONLY (hard
    guard below; refuses outright for any other ticker, never silently).

    Structurally CANNOT touch `intrinsic_value_usd`, `assumptions`,
    `methodology`, `model_version`, `validation_status`, `attempt_count`,
    `next_retry_at`, `last_attempt_at`, or `is_current` — exactly like its
    sibling `persist_financial_trends_only` above, it never imports or
    calls `persist_valuation`, `set_current_company_valuation`, or
    `compute_numeric_valuation`/`compute_full_diagnostic_valuation`. Its
    only write is `persist_diagnostic_snapshot_only`, whose own column
    list is just `diagnostic_snapshot`/`snapshot_schema_version`.

    Unlike `persist_financial_trends_only` (which calls the narrower
    `get_historical_financials_only`), this needs the FULL `get_
    fundamental_analysis` + `build_company_diagnostic` pair — revenue-
    Breakdown/financialHealth/roicAdjustedForBuybacks all read from the
    `dcf`/`segments` fields that only the full build computes. This is
    real, but still read-only/pure-derivation: neither function writes to
    Supabase on its own.

    Passes the row's EXISTING `snapshot_schema_version` through UNCHANGED
    (never bumps it to the "complete ficha" version) — a partial,
    filtered snapshot must never be mistaken for a complete, validated
    one; that's exactly what `_usable_snapshot`/`_is_presentable_
    diagnostic_snapshot` (screener.py) use to decide whether to skip
    ever building a real ficha, and this function has no business making
    that claim on `validation_status`'s behalf.

    Merges onto the EXISTING `diagnostic_snapshot` (never replaces it
    wholesale) so a field this function doesn't touch — or a field some
    other path already wrote (e.g. BA/DOW's existing `financialTrends`-
    only shape) — is preserved, not silently dropped; `persist_
    diagnostic_snapshot_only`'s own UPDATE is a full-column JSON replace,
    so the caller (here) is responsible for building the complete merged
    object before calling it, not Postgres."""
    ticker = normalize_ticker_symbol(ticker)
    if ticker not in SELECTIVE_RECOVERY_TICKERS:
        logger.warning(
            "rebuild_diagnostic_snapshot_fields_only(%s): not in the allowlist — refusing outright, "
            "this mechanism must never reach an unauthorized ticker", ticker,
        )
        return {"ticker": ticker, "outcome": "refused_not_allowlisted"}

    existing = await get_persisted_valuation(ticker, force_fresh=True)
    if not existing or not existing.get("id"):
        return {"ticker": ticker, "outcome": "skipped_no_row"}

    row_id = existing["id"]
    existing_snapshot = existing.get("diagnostic_snapshot") or {}
    existing_schema_version = existing.get("snapshot_schema_version")

    from app.services.fundamental_analysis_service import get_fundamental_analysis
    from app.services.company_diagnostic_service import build_company_diagnostic
    from app.core.fmp_budget import fmp_background

    try:
        with fmp_background():
            # 2026-12-09 audit fix (Diego, pre-persistence review): this
            # call was missing `_compute_peer_dependent_data=False` —
            # without it, `get_fundamental_analysis` defaults to True and
            # fans out into Consensus (Method 5), industry benchmarks, and
            # relative/historical peer valuation, none of which this
            # function ever reads (SELECTIVE_RECOVERY_SAFE_FIELDS pulls
            # only own-company facts — segments/debt/cash/margins/ROIC,
            # none of it peer-derived). Confirmed live during the Fase 2
            # read-only diagnosis: the DEFAULT (peer-dependent ON) path
            # measurably exhausted the shared FMP budget window for a
            # single ticker. `compute_numeric_valuation` (this same file,
            # line ~319) already established this exact pattern for the
            # real valuation path — this just brings the diagnostic-only
            # path in line with it. Own-company dcf/scenarios (what `build_
            # company_diagnostic` actually needs to return non-None) are
            # computed regardless of this flag; only the peer-fetching
            # enrichment is skipped.
            data = await asyncio.wait_for(
                asyncio.to_thread(get_fundamental_analysis, ticker, _compute_peer_dependent_data=False),
                timeout=_SELECTIVE_RECOVERY_BUILD_TIMEOUT_S,
            )
    except asyncio.TimeoutError:
        logger.warning(
            "rebuild_diagnostic_snapshot_fields_only(%s): get_fundamental_analysis exceeded %ss cap — "
            "preserving existing snapshot untouched, nothing written", ticker, _SELECTIVE_RECOVERY_BUILD_TIMEOUT_S,
        )
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": "timeout"}
    except Exception as e:
        logger.warning(
            "rebuild_diagnostic_snapshot_fields_only(%s): get_fundamental_analysis raised — "
            "preserving existing snapshot untouched, nothing written: %s", ticker, e,
        )
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": str(e)}

    if not data:
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": "empty result"}

    try:
        # 2026-12-09 cost-audit fix (Diego, post-LRCX-persistence review):
        # confirmed live that without `skip_comparables=True`, this call
        # computed a full competitorComparison/sectorComparison/
        # priceHistoryContext/fairValueChart — real Yahoo/FMP peer
        # fetches (LRCX's own run hit Yahoo 429s for ADBE/PLTR/DDOG and
        # others) — then threw all of it away before persisting, since
        # none of SELECTIVE_RECOVERY_SAFE_FIELDS depends on any of it.
        # `skip_comparables=True` (company_diagnostic_service.py) skips
        # submitting those enrichment tasks at all, never just discarding
        # their result afterward — zero comparable-provider calls from
        # this path now.
        fresh = await asyncio.to_thread(build_company_diagnostic, ticker, data, lang, skip_comparables=True)
    except Exception as e:
        logger.warning(
            "rebuild_diagnostic_snapshot_fields_only(%s): build_company_diagnostic raised — "
            "preserving existing snapshot untouched, nothing written: %s", ticker, e,
        )
        return {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": str(e)}

    if not fresh:
        # Same honest outcome as today — the underlying data still can't
        # support a diagnosis of any kind (no dcf, no pillar inputs, etc.).
        # Never fabricated, nothing written.
        return {"ticker": ticker, "outcome": "still_insufficient"}

    merged = dict(existing_snapshot)
    updated_fields = []
    for field in SELECTIVE_RECOVERY_SAFE_FIELDS:
        if field in fresh and fresh[field] is not None:
            merged[field] = fresh[field]
            updated_fields.append(field)

    # Defensive strip — see _SELECTIVE_RECOVERY_FORBIDDEN_FIELDS' own
    # comment. Should never actually remove anything given the loop above
    # only ever ADDS from the allow-list, but a merge base (`existing_
    # snapshot`) from some future/unexpected code path is not something
    # this function controls, so it's verified rather than assumed.
    leaked = [f for f in _SELECTIVE_RECOVERY_FORBIDDEN_FIELDS if f in merged]
    for f in leaked:
        del merged[f]
    if leaked:
        logger.error(
            "rebuild_diagnostic_snapshot_fields_only(%s): stripped forbidden field(s) %s that should never "
            "have reached this merge — investigate the source", ticker, leaked,
        )

    if not updated_fields:
        return {"ticker": ticker, "outcome": "no_new_safe_fields"}

    wrote = await persist_diagnostic_snapshot_only(
        ticker, merged, existing_schema_version, expected_row_id=row_id,
    )
    if not wrote:
        return {"ticker": ticker, "outcome": "lost_race_skipped"}

    return {"ticker": ticker, "outcome": "updated", "fields": updated_fields}


async def repair_financial_health_operating_cash_flow(ticker: str) -> dict:
    """2026-12-09 — global data-quality fix (Diego, 105-instrument audit):
    `financialHealth.operatingCashFlow` was mislabeled in `company_
    diagnostic_service.py`'s `build_company_diagnostic` — it read `data[
    "fcf_trend"]` (free cash flow) instead of `data["ocf_trend"]`
    (operating cash flow), for every ticker whose full diagnostic was
    built before that fix. Confirmed live via a read-only audit of all
    105 published instruments' persisted `diagnostic_snapshot`: 86
    tickers carry the wrong value today.

    **NOT YET EXECUTED against Supabase for any ticker as of writing this
    function** — this is the repair mechanism itself, prepared for review
    and explicit per-ticker/per-batch authorization, same discipline as
    `rebuild_diagnostic_snapshot_fields_only`.

    Scope and safety, by construction (not by convention):
    - Reads the CURRENT persisted row (`get_persisted_valuation`,
      `force_fresh=True`) and its existing `diagnostic_snapshot` —
      never a fresh provider fetch, never `get_fundamental_analysis`/
      `build_company_diagnostic`. The correct OCF value already lives in
      the SAME snapshot's `financialTrends.operatingCashFlow` — no new
      external call of any kind.
    - Modifies ONLY the single nested key `financialHealth.
      operatingCashFlow` inside a shallow-copied snapshot dict — every
      other key (financialTrends, revenueBreakdown, roicAdjustedForBuybacks,
      score, valuation, competitorComparison, sectorModelNote, etc. — on
      tickers that have them) is carried over completely untouched, not
      regenerated.
    - Writes through `persist_diagnostic_snapshot_only` — the same
      narrow, two-column UPDATE used throughout this file. Never touches
      `intrinsic_value_usd`, `assumptions`, `methodology`, `model_version`,
      `validation_status`, `attempt_count`, `next_retry_at`,
      `last_attempt_at`, or `is_current`. Passes the row's EXISTING
      `snapshot_schema_version` through unchanged.
    - Scoped to exactly ONE ticker's current row (`expected_row_id`) —
      never touches any other ticker, same concurrency guard as every
      other write in this module.
    - Idempotent: computes the correct value fresh each call and compares
      it against what's already persisted BEFORE writing; if they already
      match, returns `"already_correct"` and writes nothing — running
      this twice (or on a ticker the earlier read-only audit already
      fixed, like LRCX) produces no second write and no drift.
    - Never invents a number: if `financialTrends`/`fcfReported`/
      `operatingCashFlow`/`years` are missing, mismatched in length, or
      the latest index is null in either array, returns `"not_verifiable"`
      and writes nothing — the exact same discipline the read-only audit
      used to classify APO/ATO/BAC/DIS/QCOM/WFC/LRCX as not verifiable
      rather than guessing.
    """
    from app.services.company_diagnostic_service import _fmt_money

    existing = await get_persisted_valuation(ticker, force_fresh=True)
    if not existing or not existing.get("id"):
        return {"ticker": ticker, "outcome": "skipped_no_row"}

    row_id = existing["id"]
    snapshot = existing.get("diagnostic_snapshot")
    schema_version = existing.get("snapshot_schema_version")

    if not snapshot or not snapshot.get("financialHealth") or snapshot["financialHealth"].get("operatingCashFlow") is None:
        return {"ticker": ticker, "outcome": "not_verifiable", "reason": "no financialHealth.operatingCashFlow persisted"}

    trends = snapshot.get("financialTrends")
    if not trends:
        return {"ticker": ticker, "outcome": "not_verifiable", "reason": "financialHealth exists but financialTrends is absent"}

    years = trends.get("years") or []
    fcf = trends.get("fcfReported") or []
    ocf = trends.get("operatingCashFlow") or []
    if not (years and fcf and ocf) or not (len(years) == len(fcf) == len(ocf)):
        return {
            "ticker": ticker, "outcome": "not_verifiable",
            "reason": f"missing or mismatched-length arrays (years={len(years)}, fcfReported={len(fcf)}, operatingCashFlow={len(ocf)})",
        }

    # Same exact index the live bug itself used — never a "last non-null"
    # approximation, which could silently pick a different fiscal period
    # than the one actually mislabeled.
    fcf_raw, ocf_raw = fcf[-1], ocf[-1]
    if fcf_raw is None or ocf_raw is None:
        return {"ticker": ticker, "outcome": "not_verifiable", "reason": f"latest period ({years[-1]!r}) has a null fcfReported or operatingCashFlow value"}

    current_value = snapshot["financialHealth"]["operatingCashFlow"]
    fcf_formatted = _fmt_money(fcf_raw, "es")
    ocf_formatted = _fmt_money(ocf_raw, "es")

    if current_value == ocf_formatted:
        return {"ticker": ticker, "outcome": "already_correct", "value": current_value}

    if current_value != fcf_formatted:
        # Doesn't match what the KNOWN bug would have produced for this
        # exact period either — some other, unexplained discrepancy.
        # Never guess; a human needs to look at this one specifically.
        return {
            "ticker": ticker, "outcome": "not_verifiable",
            "reason": f"persisted value ({current_value!r}) matches neither fcfReported[-1] ({fcf_formatted!r}) nor operatingCashFlow[-1] ({ocf_formatted!r})",
        }

    repaired_snapshot = dict(snapshot)
    repaired_snapshot["financialHealth"] = {**snapshot["financialHealth"], "operatingCashFlow": ocf_formatted}

    wrote = await persist_diagnostic_snapshot_only(ticker, repaired_snapshot, schema_version, expected_row_id=row_id)
    if not wrote:
        return {"ticker": ticker, "outcome": "lost_race_skipped"}

    return {
        "ticker": ticker, "outcome": "repaired",
        "period": years[-1], "old_value": current_value, "new_value": ocf_formatted,
    }


async def persist_financial_trends_only_batch(tickers: list[str], delay_s: float = 1.0) -> list[dict]:
    """Sequential, per-ticker-isolated wrapper around `persist_financial_
    trends_only` — one ticker's failure (any `outcome` other than
    "updated") never aborts the rest of the list. Not wired to any HTTP
    endpoint; a deliberate, separately-authorized decision for later."""
    results = []
    for i, raw_ticker in enumerate(tickers):
        # Normalized here too (persist_financial_trends_only normalizes
        # internally as well, redundant but harmless) so this loop's OWN
        # exception-fallback dict below always matches the same canonical
        # identity the per-ticker call logs/returns — never the caller's
        # raw spelling diverging from it.
        ticker = normalize_ticker_symbol(raw_ticker)
        if i > 0:
            await asyncio.sleep(delay_s)
        try:
            result = await persist_financial_trends_only(ticker)
        except Exception as e:
            logger.warning("persist_financial_trends_only_batch(%s): unexpected error, continuing: %s", ticker, e)
            result = {"ticker": ticker, "outcome": "failed_preserved_existing", "reason": str(e)}
        results.append(result)
    return results


async def refresh_if_needed(
    ticker: str, force: bool = False, full_snapshot: bool = False,
    compute_peer_dependent_data: bool = False,
) -> dict:
    """The one entry point both the initial backfill and the future
    per-ticker refresh use. Idempotent: if the persisted row already
    reflects the same financial_report_period under the current
    MODEL_VERSION, this is a no-op (returns the existing row) unless
    `force=True` — never re-spends real FMP quota recomputing a ticker
    that hasn't actually changed. Claims a short cross-process lock first
    so a concurrent caller for the same ticker backs off instead of
    duplicating the real work.

    `full_snapshot=True` (migration 117 backfill extension, 2026-10-29):
    builds and persists the FULL rendered diagnostic (compute_full_
    diagnostic_valuation), not just the number — AND the usual
    already-fresh no-op shortcut below is additionally gated on the
    existing row already carrying a complete current-schema snapshot, so
    a `valid` row written by numeric-only mode (or before migration 117
    existed) still gets picked up and upgraded exactly once, instead of
    being skipped forever as "already done."

    2026-11-10 (ficha coverage gap, AXON/F/PLTR audit): `needs_snapshot_
    upgrade` used to require `validation_status == "valid"` — an
    `under_review`/`insufficient_data` row with an already-current
    MODEL_VERSION was therefore treated as "nothing to do" by the
    freshness shortcut below and silently skipped by every full-snapshot
    backfill wave forever, even though it's just as entitled to a fast,
    persisted ficha as a valid one. Ficha coverage and valuation
    confidence are two separate concerns — a company under human review
    still deserves a snapshot; it just must never let that snapshot's
    compute run promote it out of review on its own (see the guard right
    before persist_valuation below).

    `compute_peer_dependent_data` (2026-12-04, INTC Radar coverage gap):
    OFF by default (the DLR-273s isolation every mass/scheduled backfill
    call relies on) and only meaningful together with `full_snapshot=True`
    (ignored otherwise — compute_numeric_valuation never builds a
    diagnostic_snapshot at all). This is a per-ticker, caller-opted-in
    flag, NOT itself a safety boundary — `backfill_universe`'s own hard
    guard (see its docstring) is what actually prevents this from ever
    reaching a mass sweep; a caller that bypasses backfill_universe and
    calls this function directly for many tickers with this flag True
    would NOT be stopped here. The only sanctioned caller today is the
    admin `/backfill-company-valuations` endpoint's explicit `tickers=`
    path, itself meant for a small, named, deliberate list."""
    ticker = normalize_ticker_symbol(ticker)
    token = claim_ticker(ticker)
    if token is None:
        existing = await get_persisted_valuation(ticker)
        row = existing or {"ticker": ticker, "validation_status": "claimed_elsewhere"}
        # Not a real compute attempt — the backfill job's circuit breaker
        # must never count this (see backfill_universe below).
        return {**row, "_backfill_attempted": False}

    try:
        # Fetched regardless of `force` — even a forced recompute must
        # never let a fresh "insufficient_data" result demote a real
        # previously-valid row (see the check right before persist()
        # below); only the SKIP logic right below this is conditional on
        # `not force`.
        existing = await get_persisted_valuation(ticker)
        existing_has_complete_snapshot = bool(existing) and (
            existing.get("diagnostic_snapshot") is not None
            and existing.get("snapshot_schema_version") == _DIAGNOSTIC_SHAPE_VERSION_FOR_BACKFILL
        )
        # Independent of validation_status: a valid, under_review, or
        # insufficient_data row is equally eligible for a snapshot upgrade
        # — ficha coverage must not depend on a valuation's confidence
        # level (2026-11-10 ficha-coverage gap fix). "failed"/"claimed_
        # elsewhere" rows are deliberately excluded: there's no real
        # financial data behind them to render a snapshot from anyway.
        needs_snapshot_upgrade = (
            full_snapshot and existing
            and existing.get("validation_status") in ("valid", "under_review", "insufficient_data")
            and not existing_has_complete_snapshot
        )
        if not force and not needs_snapshot_upgrade and existing and existing.get("model_version") == MODEL_VERSION:
            from app.api.routes.screener import _latest_reported_earnings_period
            try:
                current_period = _latest_reported_earnings_period(ticker)
            except Exception:
                current_period = None
            if current_period and current_period == existing.get("financial_report_period"):
                return {**existing, "_backfill_attempted": False}
            # The earnings-period signal itself is unavailable right now
            # (Finnhub plan/outage — confirmed happens for real, not just
            # in tests) — rather than always recomputing blindly (which
            # would defeat quota protection every time this signal is
            # down), fall back to a plain time-based freshness check: a
            # row computed within the last 24h is still trusted as-is.
            if current_period is None and existing.get("computed_at") and not needs_snapshot_upgrade:
                try:
                    computed_at = datetime.fromisoformat(existing["computed_at"].replace("Z", "+00:00"))
                    age_hours = (datetime.now(timezone.utc) - computed_at).total_seconds() / 3600
                except Exception:
                    age_hours = None
                if age_hours is not None and age_hours < 24:
                    return {**existing, "_backfill_attempted": False}
        # compute_numeric_valuation does real blocking HTTP calls — off the
        # event loop, same convention the live /company-diagnostic route
        # already uses for get_fundamental_analysis. Wrapped in
        # fmp_background() so every FMP call this triggers (however many
        # layers deep) draws from the shared budget's background share,
        # not the live-user share — refresh_if_needed is what both the
        # 927-ticker backfill and the future weekly refresh call, neither
        # of which should be able to starve a real user's own request.
        from app.core.fmp_budget import fmp_background
        with fmp_background():
            if full_snapshot:
                computed = await asyncio.to_thread(compute_full_diagnostic_valuation, ticker, compute_peer_dependent_data)
            else:
                computed = await asyncio.to_thread(compute_numeric_valuation, ticker)
        # 2026-10-20, confirmed live for BRK.B: all 3 financial-data
        # providers (FMP/Fiscal.ai/yfinance) transiently empty at once is
        # a real, observed outage pattern, indistinguishable at this layer
        # from "this company genuinely has <3 years of statements." If a
        # real VALID valuation already exists, treat a fresh "no data"
        # result as a transient failure instead — never let a provider
        # hiccup demote a real previous value to "insufficient data." Only
        # when there's no prior valid row at all is "insufficient_data"
        # the honest, legitimate classification (we've simply never had
        # enough data for this ticker).
        # 2026-11-10 ficha-coverage gap fix: the same transient-outage
        # protection above, extended to under_review rows — a provider
        # hiccup that makes a human-reviewed ticker look like "no data"
        # must never silently erase that review's live row either.
        if computed["validation_status"] == "insufficient_data" and existing and existing.get("validation_status") in ("valid", "under_review"):
            computed = {"validation_status": "failed", "error_detail": f"demoted from insufficient_data (prior {existing.get('validation_status')} row exists): {computed.get('error_detail')}"}
        # 2026-11-10 ficha-coverage gap fix: ANY recompute of a human-
        # reviewed ticker — not only a first-time snapshot-upgrade pass —
        # must never let a fresh guard evaluation silently publish it out
        # of review. Confirmed this session for Ford (a fixed-WACC
        # recompute cleared the review band to $39.87/valid, and Diego
        # explicitly refused to let that publish; it was escalated into
        # company_valuation_reviews as an informational note instead).
        # Originally scoped to `needs_snapshot_upgrade` only, but that
        # left a real gap: an already-snapshotted under_review ticker's
        # ordinary scheduled/forced refresh (e.g. after a new earnings
        # report changes `financial_report_period`, or force=True) skips
        # straight to persist() with NO such protection, since needs_
        # snapshot_upgrade is false once a snapshot already exists.
        # Unconditional on needs_snapshot_upgrade/full_snapshot now, so
        # this protection can't be bypassed by which refresh path ran.
        # Keep the row's EXISTING status, reason, value and assumptions,
        # and only take the fresh diagnostic_snapshot/snapshot_schema_
        # version this call built — a human must explicitly re-review and
        # approve any status change, this code path never does it for them.
        if (
            existing
            and existing.get("validation_status") == "under_review"
            and computed.get("validation_status") not in ("under_review", "failed")
        ):
            logger.warning(
                "refresh_if_needed(%s): snapshot-upgrade recompute produced validation_status=%s "
                "for a human-reviewed (under_review) ticker — keeping existing status/value, "
                "publishing only the new snapshot. Needs a human to re-review before this can change.",
                ticker, computed.get("validation_status"),
            )
            # 2026-11-10 snapshot-coherence fix (Diego's explicit PASO 1
            # concern before deploy): pinning these TOP-LEVEL fields back
            # to the existing row is NOT enough on its own. The freshly
            # built `computed["diagnostic_snapshot"]` (compute_full_
            # diagnostic_valuation -> build_company_diagnostic) embeds its
            # OWN independently-derived `valuation.validationStatus`/
            # `baseFairValue`/`reviewReason` (company_diagnostic_service.py
            # ~line 821-834) from the FRESH (would-clear-review) scenario —
            # and that nested `valuation` object, not any top-level field,
            # is what the frontend actually reads (companyDiagnostic.ts:
            # validationStatus/reviewReason live under `valuation`, see
            # CompanyDiagnosticCard.tsx's `data.valuation.validationStatus`
            # checks). `score`/`scoreLabel`/`pillarScores`/`badges` are
            # ALSO derived from the same fresh scenario's margin-of-safety,
            # so they'd tell the same "looks fine now" story too. Without
            # this, persisting the fresh snapshot here would silently leak
            # the unpublished/un-reviewed number and status straight to
            # users through the snapshot — e.g. Ford's $39.87/valid-clears
            # recompute rendering as a trustworthy ficha with no warning,
            # exactly what Diego has explicitly refused to publish.
            #
            # Rather than hand-reconstruct a score/pillarScores/valuation
            # set that's internally consistent with the OLD pinned number
            # (real financial-derivation logic, out of scope for a ficha-
            # coverage fix and risky to get right blind), don't claim a
            # "complete" snapshot this round at all: suppress it so the
            # serving path (_degraded_diagnostic, screener.py) falls back
            # to its existing, already-safe `valuation_only` synthesis —
            # which renders the real pinned intrinsic_value_usd/assumptions/
            # validation_status/error_detail with score/pillarScores/badges
            # left None (never fabricated), same honest treatment already
            # used for any ticker without a full snapshot. A human must
            # explicitly re-review before this ticker's full, rich ficha
            # (and a true snapshot_schema_version) can be generated.
            computed = {
                **computed,
                "validation_status": "under_review",
                "error_detail": existing.get("error_detail"),
                "intrinsic_value_usd": existing.get("intrinsic_value_usd"),
                "currency": existing.get("currency", computed.get("currency", "USD")),
                "methodology": existing.get("methodology", computed.get("methodology")),
                "assumptions": existing.get("assumptions"),
                "financial_report_period": existing.get("financial_report_period", computed.get("financial_report_period")),
                "diagnostic_snapshot": None,
                "snapshot_schema_version": None,
            }
        prior_attempt_count = (existing or {}).get("attempt_count") or 0
        row = await persist_valuation(
            ticker, computed, prior_attempt_count=prior_attempt_count,
            diagnostic_snapshot=computed.get("diagnostic_snapshot"),
            snapshot_schema_version=computed.get("snapshot_schema_version"),
        )
        return {**row, "_backfill_attempted": True}
    finally:
        release_claim(ticker, token)


async def _wait_for_fmp_background_capacity(
    min_margin: int = 5, max_wait_s: float = 90.0, cancel_check: Optional[Callable[[], bool]] = None,
) -> bool:
    """Diego, 2026-11-10 (third controlled batch halted — the shared
    counter climbed to 197 against the 140/min background ceiling):
    before starting EACH ticker in a batch, make sure there's real
    headroom left in the CURRENT window rather than firing that ticker's
    ~15-100+ FMP calls into an already-near-exhausted window and relying
    on `fmp_call_allowed()`'s per-call rejection alone to absorb the
    waste — by the time that rejection fires, real, counted HTTP calls
    have usually already gone out for other parts of that same ticker's
    build.

    This is a SCHEDULING optimization, not a replacement for the atomic
    per-call budget check: `fmp_call_allowed()` still gates every
    individual FMP request regardless of thread/worker (see
    `app.core.fmp_budget.submit_with_context`/`map_with_context` for the
    separate fix making that true even inside the comparables thread
    pools, where it silently wasn't before).

    Returns True once at least `min_margin` background slots of real,
    Redis-verified headroom exist. Returns False — meaning "stop the
    batch, don't guess" — if: (a) the shared counter can't be verified
    reliably at all (no Redis reachable right now — a local in-memory
    count is a single-process guess, not the real cross-worker state,
    so this refuses to proceed blind rather than risk repeating the
    exact failure mode that triggered this fix); (b) `max_wait_s` elapses
    before the window frees up (never waits forever); or (c)
    `cancel_check()` (if given) returns True, so a batch can be stopped
    safely mid-wait instead of blocking until the deadline. Sleeps in
    short slices specifically so a cancellation signal is noticed
    promptly, never issuing a repeated FMP request of its own while it
    waits."""
    from app.core.fmp_budget import remaining_background_capacity
    deadline = time.monotonic() + max_wait_s
    while True:
        remaining, reliable = remaining_background_capacity()
        if not reliable:
            logger.warning(
                "_wait_for_fmp_background_capacity: Redis unreachable — cannot verify "
                "the real shared FMP budget, refusing to proceed blind"
            )
            return False
        if remaining >= min_margin:
            return True
        if cancel_check and cancel_check():
            logger.info("_wait_for_fmp_background_capacity: cancelled while waiting for budget headroom")
            return False
        if time.monotonic() >= deadline:
            logger.warning(
                "_wait_for_fmp_background_capacity: window never freed up within %.0fs "
                "(remaining=%d, needed=%d) — stopping rather than consuming blind",
                max_wait_s, remaining, min_margin,
            )
            return False
        await asyncio.sleep(2.0)


_MAX_PEER_DEPENDENT_BACKFILL_TICKERS = 10  # see backfill_universe's own docstring on compute_peer_dependent_data


async def backfill_universe(
    tickers: list[str], max_tickers_per_minute: float = 2.0, limit: Optional[int] = None,
    full_snapshot: bool = False, fmp_capacity_margin: int = 5, fmp_capacity_max_wait_s: float = 90.0,
    cancel_check: Optional[Callable[[], bool]] = None, compute_peer_dependent_data: bool = False,
) -> dict:
    """Processes `tickers` in small, paced batches instead of one
    unbounded sweep (Diego, 2026-10-20: "con un límite global de llamadas
    FMP que respete la cuota compartida con las solicitudes de
    usuarios"). Each ticker's own real compute costs roughly 15-100+ FMP
    calls depending on how much peer enrichment it needs (2026-10-20 cost
    audit) — `max_tickers_per_minute` defaults conservatively, well under
    the documented 300-calls/min FMP Starter-plan cap, leaving headroom
    for live user traffic sharing the same key.

    Resumable by construction, not by any extra bookkeeping here:
    refresh_if_needed() already skips a ticker whose persisted row
    reflects the current MODEL_VERSION and financial_report_period, so
    re-running this after an interruption (crash, redeploy, manual stop)
    never re-spends quota on tickers already completed — it just picks
    up wherever it left off. Saves each ticker's result the moment that
    ticker finishes (inside refresh_if_needed/persist_valuation), never
    batching writes, so a stop at ticker 400 of 927 leaves exactly 400
    real, durable rows behind.

    By default (`full_snapshot=False`), never calls build_company_
    diagnostic or ai_service — no competitor/sector comparison fan-out, no
    AI narrative. `full_snapshot=True` (migration 117 extension) calls
    build_company_diagnostic (still never ai_service/Claude — see
    compute_full_diagnostic_valuation's own docstring for why) to persist
    the full rendered ficha, not just the number.

    2026-10-27: now circuit-breaker aware — if a provider-wide outage has
    tripped the breaker (record_backfill_outcome, above), this stops
    issuing NEW real compute attempts for the remainder of `tickers` and
    reports them as `circuit_breaker_skipped` rather than quietly working
    through a list while a provider is clearly struggling. Only counts a
    REAL attempt (row["_backfill_attempted"] is True, set by
    refresh_if_needed) toward the breaker — a claimed-elsewhere or
    already-fresh skip carries no provider-health signal.

    `compute_peer_dependent_data` (2026-12-04, INTC Radar coverage gap):
    OFF by default, same DLR-273s cost/latency isolation as every ordinary
    call here. This is the ONE place that actually ENFORCES that default —
    not just documents it: `True` raises ValueError outright unless
    `len(tickers) <= _MAX_PEER_DEPENDENT_BACKFILL_TICKERS`, so a caller
    cannot accidentally (or via a copy-pasted call site) turn this on for
    a real mass/scheduled sweep. Intended only for a deliberate, named,
    small batch (the admin `/backfill-company-valuations?tickers=...`
    path) targeting tickers whose primary engine has no scenarios at all
    (negative/non-positive average FCF margin) and so would otherwise
    persist an empty diagnostic_snapshot forever."""
    if compute_peer_dependent_data and len(tickers) > _MAX_PEER_DEPENDENT_BACKFILL_TICKERS:
        raise ValueError(
            f"backfill_universe(compute_peer_dependent_data=True): refusing to run against "
            f"{len(tickers)} tickers (max {_MAX_PEER_DEPENDENT_BACKFILL_TICKERS}) — this flag is for a "
            f"small, deliberate, named batch, never a mass/scheduled sweep (DLR-273s isolation)."
        )
    if limit:
        tickers = tickers[:limit]
    results: dict[str, int] = {
        "valid": 0, "insufficient_data": 0, "failed": 0,
        "skipped_claimed": 0, "unchanged": 0, "circuit_breaker_skipped": 0,
        "fmp_budget_stopped": 0,
    }
    batch_interval = 60.0 / max_tickers_per_minute if max_tickers_per_minute > 0 else 0.0
    if full_snapshot and batch_interval and batch_interval < _FULL_SNAPSHOT_BUILD_TIMEOUT_S:
        # The resource-isolation argument above only holds while a ticker's
        # build (or an abandoned one still finishing past its own timeout)
        # can't overlap the next ticker's — caught here, not just documented,
        # so a future config change can't silently reintroduce the
        # _DIAG_ENRICHMENT_POOL contention this was built to avoid.
        raise ValueError(
            f"backfill_universe(full_snapshot=True): max_tickers_per_minute={max_tickers_per_minute} "
            f"gives a {batch_interval:.1f}s pacing interval, shorter than "
            f"_FULL_SNAPSHOT_BUILD_TIMEOUT_S={_FULL_SNAPSHOT_BUILD_TIMEOUT_S}s — this would let two "
            f"tickers' diagnostic builds overlap on the shared enrichment pool. Lower "
            f"max_tickers_per_minute or shorten the build timeout."
        )

    for i, ticker in enumerate(tickers):
        if circuit_is_open():
            logger.warning(
                "backfill_universe: circuit breaker open — stopping at ticker %d/%d (%s)",
                i, len(tickers), ticker,
            )
            results["circuit_breaker_skipped"] += len(tickers) - i
            break

        if not await _wait_for_fmp_background_capacity(
            min_margin=fmp_capacity_margin, max_wait_s=fmp_capacity_max_wait_s, cancel_check=cancel_check,
        ):
            logger.warning(
                "backfill_universe: stopping at ticker %d/%d (%s) — no verified FMP background headroom",
                i, len(tickers), ticker,
            )
            results["fmp_budget_stopped"] += len(tickers) - i
            break

        t0 = time.monotonic()
        try:
            row = await refresh_if_needed(
                ticker, full_snapshot=full_snapshot, compute_peer_dependent_data=compute_peer_dependent_data,
            )
            status = row.get("validation_status")
            if row.get("_backfill_attempted"):
                record_backfill_outcome(status)
            if status == "claimed_elsewhere":
                results["skipped_claimed"] += 1
            elif status == "valid":
                results["valid"] += 1
            elif status == "insufficient_data":
                results["insufficient_data"] += 1
            elif status == "failed":
                results["failed"] += 1
            else:
                results["unchanged"] += 1
            logger.info("backfill_universe(%s): %s", ticker, status)
        except Exception:
            logger.exception("backfill_universe(%s): unexpected error", ticker)
            record_backfill_outcome("failed")
            results["failed"] += 1

        elapsed = time.monotonic() - t0
        sleep_s = max(0.0, batch_interval - elapsed)
        if sleep_s:
            await asyncio.sleep(sleep_s)

    return results


async def persist_from_fetched_data(
    ticker: str, data: dict, diagnostic: dict | None = None, snapshot_schema_version: int | None = None,
) -> Optional[dict]:
    """Write-through save for the live /company-diagnostic route (2026-10-
    20): once a real, successful card build already has `data` in hand,
    persist its numeric valuation too — no second fetch (uses
    scenarios_from_fetched_data, not compute_numeric_valuation), so this
    costs one cheap Supabase write, nothing more.

    2026-11-24 (Redis/Supabase divergence fix): now returns the confirmed
    persisted row (or None on any failure/skip) instead of nothing —
    screener.py AWAITS this call and uses that row's own `id` as
    `_source_valuation_id` before deciding what to cache or serve, so a
    valuation the user's own request is about to show is never one that
    silently failed to persist. Still swallows its own errors (logs
    instead of raising) for the caller's sake: a Supabase failure here
    must never crash the request — the caller's job is to fall back to
    whatever IS currently persisted, not to propagate this exception.

    `diagnostic` (migration 117, 2026-10-29): the FULL rendered diagnostic
    dict the route already built for this request (score, competitor
    comparison, sector comparison, fair-PE breakdown — everything
    CompanyDiagnosticCard.tsx renders), passed through unchanged so a
    future fallback/read can serve the exact same rich ficha with zero
    recomputation. Also (2026-11-24) the source of `scenarios_override` —
    see `scenarios_from_fetched_data`'s own docstring for why this must
    reuse those exact numbers rather than recomputing them a second time.
    Optional and additive — omitting it just means no snapshot gets
    persisted this time and scenarios recompute from `data` as before."""
    try:
        scenarios_override = None
        if diagnostic and diagnostic.get("valuation", {}).get("baseFairValue") is not None:
            v = diagnostic["valuation"]
            scenarios_override = {
                "bear": v.get("conservative"), "base": v.get("baseFairValue"),
                "bull": v.get("optimistic"), "current_price": v.get("currentPrice"),
            }
        computed = scenarios_from_fetched_data(ticker, data, scenarios_override=scenarios_override)
        if computed["validation_status"] != "valid":
            return None  # don't persist insufficient_data here — that's a
            # genuine "couldn't build a diagnostic at all" case the route
            # already handles separately; this path only fires after a
            # successful card build, so a non-valid result here would be
            # surprising and isn't the case this write-through exists for.
        return await persist_valuation(
            ticker, computed,
            diagnostic_snapshot=diagnostic, snapshot_schema_version=snapshot_schema_version,
        )
    except Exception as e:
        logger.info("persist_from_fetched_data(%s): skipped, non-fatal: %s", ticker, e)
        return None
