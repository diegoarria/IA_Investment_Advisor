"""
Fundamental Analysis Service
=============================
Deterministic (non-LLM) fundamental-analysis engine for the Arthur
"analyze this company" chat flow (Premium only — see chat.py's
_DEEP_ANALYSIS_RE gate). Computes real multi-year financial trends, ROIC/
ROE/ROA, and a genuine two-stage DCF from Fiscal.ai's 10-year statements
(financial_data_service.get_financials) — Claude only narrates around these
numbers in the chat prompt, it never invents them. This is what lets the
"FORMATO OBLIGATORIO" scorecard show a real computed valuation instead of
LLM-guessed assumptions.
"""

from __future__ import annotations

import logging
import statistics
import time
import concurrent.futures
from datetime import datetime, timezone
from dataclasses import asdict
from typing import Optional

from app.services.financial_data_service import get_financials, get_revenue_segments, get_beta, get_risk_free_rate, get_shares_float
from app.core.finnhub import fh_quote, fh_profile, fh_price_target, fh_metrics, fh_recommendation
from app.services.valuation.dcf_engine import (
    project_driver_based_dcf, recency_weighted_average, compute_reinvestment_rate_anchor, is_reit_sector,
    mixed_regime_reliability,
)
from app.services.valuation.robustness import UnstableGordonGrowthError, clamp
# Fase 1, Incremento 7 (Parte I — modular reorganization): these used to be
# private functions defined in this file. They're now real, independently
# testable modules under valuation/, imported back here under their
# original names so every internal call site below (`_run_dcf(...)`,
# `_num(...)`, etc.) keeps working completely unchanged — see each new
# module's docstring for the full rationale.
from app.services.valuation.numeric_helpers import _num, _cagr, _score, _coefficient_of_variation, calc_margin_of_safety, split_maintenance_growth_capex, combine_cash_and_long_term_investments, compute_roic_with_fallback
from app.services.valuation.legacy_dcf_core import _project_path, _run_dcf, _run_dcf_constant_growth
from app.services.valuation.reverse_dcf_engine import (
    _implied_growth_rate, _implied_fcf_margin_at_fixed_growth, _implied_constant_growth_rate,
    _implied_operating_margin, _implied_terminal_roic, _implied_base_revenue,
    sanity_check_reverse_dcf,
)
from app.services.valuation.confidence_engine import (
    _confidence_score, compute_confidence_meter_v3, compute_uncertainty_profile,
    compute_financial_statement_quality_score, compute_management_consistency_score,
)
from app.services.valuation.outlier_detection_engine import detect_valuation_outliers
from app.services.quality.capital_allocation_engine import evaluate_dividend_consistency, evaluate_reinvestment_quality
from app.services.valuation.growth_engine import compute_weighted_growth
from app.services.quality.moat_engine import compute_moat_score
from app.services.quality.deterioration_engine import compute_deterioration_signals
from app.services.quality.moat_duration_engine import estimate_moat_duration, MoatDurationResult
from app.services.quality.business_economics_engine import compute_business_economics
from app.services.quality.quality_engine import compute_incremental_roic, compute_cagr_windows
from app.services.valuation.nuvos_engine.engine import compute_nuvos_fair_value

logger = logging.getLogger(__name__)

# Diego, 2026-10-17: "Nuvos Radar JAMÁS debe fallar al abrir" — confirmed
# live for UNH: the broad try/except around the peer-dependent block below
# already keeps a real exception there from crashing the whole analysis,
# but it does nothing to bound TIME — a slow/rate-limited external call
# inside it (Yahoo peer data, confirmed live hitting 429s) can still eat
# 40-50+ seconds before the except even fires, blowing past the frontend's
# timeout even though the CORE valuation (everything above this block)
# never depended on it. This caps the ENTIRE enrichment block at a hard
# wall-clock budget — if it's not done in time, the result is exactly the
# same as any other failure in that block (relative_valuation/historical_
# valuation/industry_benchmarks stay None, logged, nothing fabricated) and
# the core result ships on time regardless of what peers/Yahoo are doing.
_PEER_ENRICHMENT_POOL = concurrent.futures.ThreadPoolExecutor(max_workers=8, thread_name_prefix="peer-enrich")
_PEER_ENRICHMENT_TIMEOUT_S = 12


def _with_time_budget(fn, seconds: float):
    """Runs `fn()` with a hard deadline — returns `fn`'s result, or raises
    concurrent.futures.TimeoutError (a normal Exception) if it overruns.

    2026-11-10: submits via `submit_with_context`, not a bare
    `_PEER_ENRICHMENT_POOL.submit(fn)` — a plain submit loses the calling
    thread's FMP-budget "background" tag (see app.core.fmp_budget), which
    is exactly what let this peer-dependent block's FMP calls dodge the
    927-ticker backfill's reserved share and eat into live-user budget."""
    from app.core.fmp_budget import submit_with_context
    future = submit_with_context(_PEER_ENRICHMENT_POOL, fn)
    return future.result(timeout=seconds)


def _compute_relative_historical_industry_enrichment(
    ticker: str, price: Optional[float], shares_out: Optional[float],
    income: list, cashflow: list, balance: list, fcf_valid: list,
    sector: Optional[str], total_debt: float, cash_latest: float,
    latest_rev: Optional[float], n: int, compute_peer_dependent_data: bool,
) -> tuple[Optional[dict], Optional[dict], Optional[dict]]:
    """Real peer/historical/industry enrichment (relative_valuation,
    historical_valuation, industry_benchmarks) — shared by every `dcf`
    construction site in `get_fundamental_analysis`, not just the legacy
    driver-based-DCF branch.

    2026-12-04 (INTC coverage gap): this used to live ONLY inside the
    `elif avg_fcf_margin > 0...` branch below, as a nested closure —
    meaning any ticker that branch's own precondition excluded (negative/
    non-positive average FCF margin: a real, structural state for a
    genuine turnaround, not an edge case — INTC, and the exact tickers
    `_fallback_relative_scenarios` in company_diagnostic_service.py
    names as what this enrichment exists to rescue) could NEVER reach
    this code at all, regardless of how good the underlying peer data
    was. Extracted here, with explicit parameters instead of closure
    capture, so the `dcf is None` GQV-only fallback further below (the
    actual path negative-FCF-margin tickers take) can call it too."""
    relative_valuation = None
    historical_valuation = None
    industry_benchmarks = None
    if not compute_peer_dependent_data:
        return relative_valuation, historical_valuation, industry_benchmarks

    def _compute_peer_enrichment():
        from app.services.relative_valuation_service import (
            compute_relative_valuation, resolve_universe_sector_industry,
        )
        from app.services.historical_valuation_service import compute_historical_valuation
        from app.services.quality.industry_engine import compute_industry_benchmarks

        _latest_income_row = income[-1] if income else {}
        _latest_eps = _num(_latest_income_row.get("Diluted EPS")) or _num(_latest_income_row.get("Basic EPS"))
        _latest_ebitda = _num(_latest_income_row.get("EBITDA"))
        _latest_fcf = fcf_valid[-1] if fcf_valid else None
        _univ_sector, _univ_industry = resolve_universe_sector_industry(ticker)
        _peer_sector = _univ_sector or sector

        # Shared across relative_valuation AND industry_benchmarks — both
        # resolve the SAME peer group here via _find_peers, so without
        # this a real live request fetched every peer's full analysis
        # TWICE (~20 sequential peer fetches instead of ~10), found via a
        # real-network smoke test that took 94s before this cache was
        # added.
        _enrich_deadline = time.monotonic() + _PEER_ENRICHMENT_TIMEOUT_S
        _peer_analysis_cache: dict = {}
        _rel_val = None
        _hist_val = None
        if price and shares_out:
            _rel_val = compute_relative_valuation(
                ticker, price, shares_out, _latest_eps, _latest_ebitda, _latest_fcf,
                total_debt, cash_latest, _peer_sector, _univ_industry,
                analysis_cache=_peer_analysis_cache,
                latest_revenue=latest_rev,
                deadline=_enrich_deadline,
            )
            if n >= 5:
                _hist_val = compute_historical_valuation(
                    ticker, income, balance, cashflow, price, shares_out, total_debt, cash_latest,
                    _latest_eps, _latest_ebitda, _latest_fcf,
                )
        _industry_result = compute_industry_benchmarks(
            ticker, _peer_sector, _univ_industry, analysis_cache=_peer_analysis_cache,
            deadline=_enrich_deadline,
        )
        return _rel_val, _hist_val, (asdict(_industry_result) if _industry_result else None)

    try:
        relative_valuation, historical_valuation, industry_benchmarks = _with_time_budget(
            _compute_peer_enrichment, _PEER_ENRICHMENT_TIMEOUT_S,
        )
    except concurrent.futures.TimeoutError:
        logger.info(
            "get_fundamental_analysis(%s): peer-dependent enrichment exceeded %ss budget — "
            "shipping the core valuation without it (likely a rate-limited external peer fetch)",
            ticker, _PEER_ENRICHMENT_TIMEOUT_S,
        )
    except Exception as e:
        logger.info("get_fundamental_analysis(%s): relative/historical/industry not computable: %s", ticker, e)
    return relative_valuation, historical_valuation, industry_benchmarks


_MIN_YEARS = 3
_PROJECTION_YEARS = 10
# Fase 1.5, Incremento 2 — placeholder high-growth plateau for the driver-
# based DCF's three-stage growth (dcf_engine.project_driver_based_dcf's
# high_growth_years), fixed until the Growth Engine (Fase 1.5, Incremento 8)
# determines this per-company from real signals (business maturity, moat,
# industry growth stage) instead of one constant for every ticker. A short,
# conservative plateau was chosen over 0 (which would make Incremento 1's
# work invisible even in shadow mode) and over a longer one (which would
# overstate durability for companies the Growth Engine hasn't assessed yet).
_DEFAULT_HIGH_GROWTH_YEARS = 2
_SENSITIVITY_DISCOUNT_RATES = (0.08, 0.10, 0.12)  # classic Wall-Street-style sensitivity table, independent of the real WACC used for the 3 growth scenarios
_DEFAULT_DISCOUNT_RATE = 0.09  # fallback when WACC inputs (beta/risk-free rate) aren't available

# ── Sector-proxy discount rate — FALLBACK ONLY ────────────────────────────────
# Used only when a real CAPM-based WACC can't be computed (beta or the live
# risk-free rate is unavailable). When both are available, _calc_wacc() below
# is authoritative and this table is skipped entirely.
_SECTOR_DISCOUNT_RATES: list[tuple[str, float]] = [
    ("utilities", 0.065),
    ("real estate", 0.07),
    ("consumer defensive", 0.075),
    ("financial services", 0.075),
    ("bank", 0.075),
    ("insurance", 0.075),
    ("healthcare", 0.08),
    ("drug", 0.08),
    ("industrials", 0.08),
    ("basic materials", 0.085),
    ("consumer cyclical", 0.085),
    ("retail", 0.085),
    ("energy", 0.085),
    ("communication services", 0.09),
    ("technology", 0.095),
    ("biotechnology", 0.11),
]


def _sector_discount_rate(sector: str | None) -> float:
    if not sector:
        return _DEFAULT_DISCOUNT_RATE
    s = sector.lower()
    for key, rate in _SECTOR_DISCOUNT_RATES:
        if key in s:
            return rate
    return _DEFAULT_DISCOUNT_RATE


# ── Terminal growth rate — varies by sector, bounded by long-run nominal GDP
# growth (~2-3.5% in the US) so the perpetuity never implies a business
# outgrowing the overall economy forever, which is what makes a Gordon-growth
# terminal value economically meaningful in the first place. Higher for
# secularly-growing sectors (tech, healthcare — larger realistic long-run
# TAM expansion), lower for mature/regulated/cyclical ones.
_SECTOR_TERMINAL_GROWTH: list[tuple[str, float]] = [
    ("utilities", 0.015),
    ("energy", 0.018),
    ("consumer defensive", 0.02),
    ("financial services", 0.02),
    ("bank", 0.02),
    ("insurance", 0.02),
    ("basic materials", 0.02),
    ("industrials", 0.0225),
    ("consumer cyclical", 0.0225),
    ("retail", 0.0225),
    ("real estate", 0.0225),
    ("communication services", 0.025),
    ("healthcare", 0.025),
    ("biotechnology", 0.028),
    # Lowered from 0.03 — real testing (TSM/Adobe/Intuit all showing
    # 55-67% "margin of safety") traced back to this being the single
    # highest terminal-growth ceiling combined with a high-ROIC moat bonus,
    # producing systematically inflated intrinsic values for quality tech
    # names. Terminal value dominates a DCF (often 60-70%+ of EV), so this
    # is the highest-leverage lever — 2% matches the more conservative
    # standard practitioner ceiling (~long-run inflation) instead of
    # assuming tech keeps outgrowing the economy forever.
    ("technology", 0.02),
]
_DEFAULT_TERMINAL_GROWTH = 0.025


def _sector_terminal_growth(sector: str | None) -> float:
    if not sector:
        return _DEFAULT_TERMINAL_GROWTH
    s = sector.lower()
    for key, rate in _SECTOR_TERMINAL_GROWTH:
        if key in s:
            return rate
    return _DEFAULT_TERMINAL_GROWTH


# ── Sector cyclicality dampener (Top Opportunities ranking score) ────────────
# A commodity/cyclical business mid-upcycle can show a real, honestly-computed
# margin of safety that's really just "the cycle hasn't turned yet" — not the
# same kind of opportunity as a durable compounder trading cheap for no good
# reason. This damps the composite ranking score for structurally cyclical
# sectors, [0.9, 1.0], so a cyclical name needs a genuinely stronger score to
# out-rank a defensive/durable one — never a hard exclusion, just a fair tilt.
_SECTOR_CYCLICALITY_DAMPENER: list[tuple[str, float]] = [
    ("energy", 0.90),
    ("basic materials", 0.90),
    ("consumer cyclical", 0.92),
    ("industrials", 0.93),
    ("retail", 0.93),
    ("financial services", 0.95),
    ("bank", 0.95),
    ("insurance", 0.95),
    ("real estate", 0.95),
    ("utilities", 0.95),
    ("biotechnology", 0.95),
    ("communication services", 0.97),
    ("healthcare", 0.98),
    ("consumer defensive", 1.0),
    ("technology", 1.0),
]
_DEFAULT_CYCLICALITY_DAMPENER = 0.95


def _sector_cyclicality_dampener(sector: str | None) -> float:
    if not sector:
        return _DEFAULT_CYCLICALITY_DAMPENER
    s = sector.lower()
    for key, factor in _SECTOR_CYCLICALITY_DAMPENER:
        if key in s:
            return factor
    return _DEFAULT_CYCLICALITY_DAMPENER


# ── Financial-sector detection ────────────────────────────────────────────────
# Banks/insurers/brokers don't generate a normal "free cash flow" the way the
# 2-stage DCF below assumes (deposits, underwriting float, and regulatory
# capital requirements make "operating cash flow minus capex" meaningless) —
# confirmed for real with Progressive Corp (PGR), whose DCF produced a
# 7x-of-price intrinsic value purely from this mismatch, not a real signal.
# Reuses the exact same substring keys already used for the WACC/terminal-
# growth sector tables, for consistency.
_FINANCIAL_SECTOR_KEYS = ("financial services", "bank", "insurance")


def get_analyst_price_target(ticker: str):
    """Thin wrapper around `fh_price_target` — named/exposed at module
    level (rather than called inline) so it can be mocked directly in
    tests the same way `get_beta`/`get_risk_free_rate`/`get_revenue_
    segments` already are, instead of needing to reach into
    `app.core.finnhub` to patch it."""
    return fh_price_target(ticker)


def _is_financial_sector(sector: str | None) -> bool:
    if not sector:
        return False
    s = sector.lower()
    return any(k in s for k in _FINANCIAL_SECTOR_KEYS)


# Real validation finding (live smoke test, 13 real financial tickers) — the
# Residual Income model assumes real economic value comes from capital
# deployed on the balance sheet (book equity), which is exactly right for
# deposit-taking banks and underwriting insurers, but WRONG for asset-light,
# fee-based financial businesses: payment networks (Visa/Mastercard don't
# extend credit themselves — they toll transaction volume) and asset
# managers (BlackRock earns fees on AUM, not a return on its own thin
# balance sheet). Confirmed: V/MA/BLK all tripped `valuation_sanity_warning`
# with implied P/B multiples wildly divergent from real market/peer
# comparables — a genuine model-fit problem, not noise. Live Finnhub's
# `finnhubIndustry` is too coarse to tell these apart from real banks/
# brokers (V, MA, BLK, AXP, and Goldman Sachs ALL report the identical
# "Financial Services" string) — this instead uses the curated UNIVERSE's
# real GICS sub-industry (screener.py), which IS granular enough
# ("Transaction & Payment Processing Services", "Asset Management & Custody
# Banks"). Only refines companies already inside the curated universe —
# `industry=None` (any ticker outside it) keeps the prior, safer default
# (stays in the Residual Income model, same as before this fix).
#
# Same mismatch, found later (methodology audit, 2026-08-19): insurance
# BROKERS (AJG, AON, BRO, WTW in the curated universe — "Insurance Brokers")
# don't underwrite risk or carry an investment float the way an insurer like
# Progressive/AIG does — they earn commissions placing policies with real
# carriers, an asset-light fee business exactly like the payment networks
# above. `_is_financial_sector`'s coarse "insurance" substring match (needed
# to catch real underwriters, whose Finnhub sector is also just "Insurance")
# can't tell the two apart, so brokers need the same curated-universe
# refinement V/MA/BLK already get.
_ASSET_LIGHT_FINANCIAL_INDUSTRY_KEYS = (
    "transaction & payment processing", "asset management", "financial exchanges & data",
    "insurance brokers",
)


# Diego, 2026-09-04 — real gap found auditing the full financial-sector
# universe: "Investment Banking & Brokerage" groups real balance-sheet
# dealers (Goldman Sachs, real leverage ~4.9x) with pure advisory
# boutiques (Evercore/Houlihan Lokey, real leverage <0.3x, HLI literally
# $0 debt) whose value comes from advisory fees, not book-value
# compounding — the same asset-light mismatch as the payment-network/
# asset-manager keyword carve-outs above, just not catchable by industry
# name alone since this one industry string covers BOTH real dealer banks
# and pure advisory shops. Scoped specifically to this one industry (not
# a general "any financial with low leverage" rule) — a low-leverage
# READING elsewhere could just mean incomplete balance-sheet data for an
# otherwise real deposit-taking/underwriting business.
_LOW_LEVERAGE_CARVEOUT_INDUSTRY = "investment banking & brokerage"
_LOW_LEVERAGE_CARVEOUT_MAX_RATIO = 0.5  # total_debt / book_equity


def _is_asset_light_financial_industry(
    industry: str | None, total_debt: Optional[float] = None, book_equity: Optional[float] = None,
) -> bool:
    if not industry:
        return False
    if any(k in industry.lower() for k in _ASSET_LIGHT_FINANCIAL_INDUSTRY_KEYS):
        return True
    if (
        industry.lower() == _LOW_LEVERAGE_CARVEOUT_INDUSTRY
        and total_debt is not None and book_equity and book_equity > 0
    ):
        return (total_debt / book_equity) < _LOW_LEVERAGE_CARVEOUT_MAX_RATIO
    return False


# ── Liquidity gate ─────────────────────────────────────────────────────────────
# Running a full DCF on a stock with minimal free float or trading volume
# produces a precise-looking number built on a price that barely trades —
# a real case seen with GNP Seguros (thin ADR/foreign-ordinary volume). This
# must run BEFORE the valuation is presented with normal confidence, not as
# an afterthought — a low-liquidity stock's price itself is less trustworthy,
# independent of whether the underlying business or the DCF math is sound.
_MIN_AVG_VOLUME_30D = 50_000       # shares/day — below this, price discovery itself is suspect
_MIN_FREE_FLOAT_PCT = 10.0         # % of shares outstanding actually tradeable
_MIN_ANALYST_COVERAGE = 1          # at least one analyst actively covering


def check_liquidity_gate(ticker: str) -> dict:
    """Real, pre-valuation liquidity check — average 3-month daily trading
    volume (Finnhub), free float % (FMP shares-float), and analyst coverage
    count (Finnhub recommendation trend). Returns:
    {"paso": bool, "avg_volume_30d": float|None, "free_float_pct": float|None,
     "analyst_coverage": int, "detalle": str}

    `paso=False` (gate failed) only when we have REAL data showing volume or
    float below threshold — never fabricated. If both volume and float are
    genuinely unavailable (data gap, not a real low-liquidity signal), the
    gate reports `paso=True` but with `detalle` disclosing the data gap
    honestly, rather than either silently passing as if fully verified or
    blocking a legitimate ticker just because one data source lacks
    coverage."""
    metrics = fh_metrics(ticker) or {}
    avg_volume = _num(metrics.get("3MonthAverageTradingVolume"))
    # Finnhub reports this in MILLIONS of shares — normalize to raw shares
    # so it's comparable against _MIN_AVG_VOLUME_30D.
    if avg_volume is not None:
        avg_volume = avg_volume * 1_000_000

    float_data = get_shares_float(ticker)
    free_float_pct = float_data.get("free_float_pct") if float_data else None

    rec = fh_recommendation(ticker)
    analyst_coverage = (
        (rec.get("buy", 0) + rec.get("hold", 0) + rec.get("sell", 0) + rec.get("strong_buy", 0) + rec.get("strong_sell", 0))
        if rec else 0
    )

    reasons = []
    if avg_volume is not None and avg_volume < _MIN_AVG_VOLUME_30D:
        reasons.append(f"volumen promedio real de {avg_volume:,.0f} acciones/día (mínimo esperado: {_MIN_AVG_VOLUME_30D:,})")
    if free_float_pct is not None and free_float_pct < _MIN_FREE_FLOAT_PCT:
        reasons.append(f"free float real de {free_float_pct}% (mínimo esperado: {_MIN_FREE_FLOAT_PCT}%)")

    if reasons:
        return {
            "paso": False,
            "avg_volume_30d": avg_volume,
            "free_float_pct": free_float_pct,
            "analyst_coverage": analyst_coverage,
            "detalle": "Liquidez real baja: " + "; ".join(reasons) + ". El precio de mercado es menos confiable como referencia — trátalo con más cautela que una acción líquida.",
        }

    data_gap = avg_volume is None and free_float_pct is None
    return {
        "paso": True,
        "avg_volume_30d": avg_volume,
        "free_float_pct": free_float_pct,
        "analyst_coverage": analyst_coverage,
        "detalle": (
            "No se pudo verificar volumen/free float real para este ticker (dato no disponible) — no es una señal de baja liquidez, solo un vacío de datos."
            if data_gap else "Liquidez real dentro de rangos esperados."
        ),
    }


# ── Versioned scenario assumptions ────────────────────────────────────────────
# Single source of truth for the 3-scenario (pessimistic/base/optimistic)
# multipliers used in every DCF run — never improvised inline. Every `dcf`
# dict this module returns carries `scenario_config_version`, so a stored or
# cached result is always traceable to exactly which assumption-set produced
# it; bump the version string whenever these numbers change, so an old
# cached result is never silently compared against a new one as if they used
# the same methodology.
SCENARIO_CONFIG_VERSION = "v1.0.0"

# FCF-based 2-stage DCF (non-financial companies) — growth_multiplier scales
# the raw quality-adjusted growth rate; discount_rate_delta_pct shifts WACC;
# the caps bound how high growth can go even after the multiplier, so a
# very-high-growth company doesn't blow through a sane ceiling.
FCF_DCF_SCENARIOS = {
    "pessimistic": {"growth_multiplier": 0.5, "discount_rate_delta_pct": 1.5, "revenue_growth_cap_pct": 15.0, "fcf_growth_cap_pct": 15.0},
    "base":        {"growth_multiplier": 1.0, "discount_rate_delta_pct": 0.0, "revenue_growth_cap_pct": 25.0, "fcf_growth_cap_pct": 25.0},
    "optimistic":  {"growth_multiplier": 1.3, "discount_rate_delta_pct": -1.0, "revenue_growth_cap_pct": 40.0, "fcf_growth_cap_pct": 35.0},
}

# Nuvos AI Fair Value Engine redesign, Incremento 5 — Bear/Base/Bull for the
# NEW engine (nuvos_fair_value, wired in Incremento 6). Deliberately
# separate from FCF_DCF_SCENARIOS above, not a replacement of it yet — the
# legacy `scenarios` block keeps using FCF_DCF_SCENARIOS unchanged until
# Incremento 12's teardown (never break the screen mid-migration).
#
# Structurally different from FCF_DCF_SCENARIOS in the 2 ways the audit
# flagged as the actual mechanism of the "same treatment for an exceptional
# business and an average one" bias Diego wants gone:
#
# 1. `growth_delta_pp` is a DELTA in percentage points applied on top of the
#    Assumptions Engine's real blended growth (Incremento 4), not a flat
#    multiplier (FCF_DCF_SCENARIOS' 0.5x/1.0x/1.3x) — a multiplier punishes
#    a low-growth business less in absolute terms than a high-growth one
#    for the identical "how much worse could this go" judgment.
# 2. There is no static `revenue_growth_cap_pct` here — see
#    `bear_base_bull_growth_cap_pct` below, which scales the ceiling with
#    the business's own real quality signal instead of applying the same
#    flat cap (15/25/40, FCF_DCF_SCENARIOS) to every company regardless of
#    whether it's an exceptional compounder or an average business.
#
# `operating_margin_start_delta_pp`/`operating_margin_terminal_delta_pp` are
# genuinely separate (unlike every current production call site, which
# passes the SAME margin value to both `operating_margin_anchor_pct` and
# `terminal_operating_margin_pct` — dcf_engine.py has always supported an
# evolving margin, nothing in the orchestrator ever used it until now).
#
# `exit_multiple_delta_fraction` scales the multiple exit_multiple_engine.py
# derives (Incremento 1) — bear contracts it, bull expands it, same
# direction as the growth/margin deltas so all three levers agree on which
# story each scenario is telling.
BEAR_BASE_BULL = {
    "bear": {
        "growth_delta_pp": -4.0,
        "discount_rate_delta_pct": 1.5,
        "operating_margin_start_delta_pp": -2.0,
        "operating_margin_terminal_delta_pp": -3.0,
        "exit_multiple_delta_fraction": -0.15,
    },
    "base": {
        "growth_delta_pp": 0.0,
        "discount_rate_delta_pct": 0.0,
        "operating_margin_start_delta_pp": 0.0,
        "operating_margin_terminal_delta_pp": 0.0,
        "exit_multiple_delta_fraction": 0.0,
    },
    "bull": {
        "growth_delta_pp": 4.0,
        "discount_rate_delta_pct": -1.0,
        "operating_margin_start_delta_pp": 1.5,
        "operating_margin_terminal_delta_pp": 2.5,
        "exit_multiple_delta_fraction": 0.15,
    },
}

# Nuvos Fair Value Engine V2, Phase 1 (2026-08-12) — high_growth_years used
# to be a flat 1/2/3 (bear/base/bull) for EVERY company, regardless of how
# durable its actual competitive advantage is. Replaced with a table keyed
# by the real, evidence-derived Moat Duration bucket (moat_duration_engine.
# estimate_moat_duration) — a business with a deep, stable moat plausibly
# holds elevated growth for longer than one with none. The "3_5" row is
# deliberately IDENTICAL to the old flat 1/2/3 default: it's the
# no-evidence/thin-history fallback bucket, so a company with no real moat
# signal gets EXACTLY today's prior behavior, never a new untested one.
# Bull values capped below dcf_engine._PROJECTION_YEARS=10. Honest v1 — not
# backtested against real moat-duration outcomes, flagged explicitly like
# every other tier table in this codebase.
_HIGH_GROWTH_YEARS_BY_DURATION = {
    "0_3":     {"bear": 0, "base": 1, "bull": 2},
    "3_5":     {"bear": 1, "base": 2, "bull": 3},
    "5_10":    {"bear": 2, "base": 4, "bull": 6},
    "10_15":   {"bear": 3, "base": 6, "bull": 8},
    "15_plus": {"bear": 4, "base": 7, "bull": 9},
}


def high_growth_years_for_scenario(duration_result: Optional[MoatDurationResult], scenario: str) -> int:
    bucket = duration_result.bucket.value if duration_result is not None else "3_5"
    return _HIGH_GROWTH_YEARS_BY_DURATION[bucket][scenario]


def bear_base_bull_growth_cap_pct(business_quality_score: Optional[float], scenario: str) -> float:
    """Growth ceiling that SCALES with the business's own real quality
    signal (0-100 Business Quality score, same one thesis_scores already
    computes) instead of the flat 15/25/40 cap FCF_DCF_SCENARIOS applies to
    every company alike — an exceptional compounder (high, stable ROIC, a
    durable moat) genuinely can sustain faster growth for longer than an
    average business, and a cap that can't reflect that is, mechanically,
    the "same treatment for the exceptional and the average business" bias
    the audit flagged (docs/FAIR_VALUE_ENGINE_REDESIGN_AUDIT.md, section
    1.12). `business_quality_score=None` (data gap, not a real 50) falls
    back to the neutral midpoint so an unscored company still gets a real,
    sane cap rather than an exception."""
    quality = business_quality_score if business_quality_score is not None else 50.0
    base_cap = {"bear": 12.0, "base": 20.0, "bull": 30.0}[scenario]
    quality_swing_pp = (quality - 50.0) / 50.0 * 10.0  # +-10pp across the full 0-100 range
    return max(base_cap + quality_swing_pp, 5.0)


# Financial-sector (banks/insurers/brokers) scenarios live in
# valuation/financial_engine.py (_financial_scenario_deltas) — replaced the
# old fixed EXCESS_RETURN_SCENARIOS multiplier table (Residual Income
# Excess-Return redesign): scenario width now scales with the company's
# own ROE stability and business quality instead of a flat 0.5x/1.0x/1.3x
# applied identically to every financial company.


# ── Real CAPM-based WACC ──────────────────────────────────────────────────────
_EQUITY_RISK_PREMIUM = 0.046  # long-run US equity risk premium (Damodaran-style estimate)
_MIN_COST_OF_DEBT = 0.03
_MAX_COST_OF_DEBT = 0.15


_QUALITATIVE_ADJUSTMENT_MIN_PCT = -0.5
_QUALITATIVE_ADJUSTMENT_MAX_PCT = 2.0


def _calc_wacc(
    beta: Optional[float],
    risk_free_rate: Optional[float],
    market_cap: Optional[float],
    total_debt: float,
    interest_expense: Optional[float],
    tax_rate: float,
    sector: Optional[str],
    qualitative_adjustment_pct: float = 0.0,
    qualitative_adjustment_reason: Optional[str] = None,
) -> tuple[float, dict]:
    """Real WACC via CAPM: cost of equity = risk-free + beta × ERP, cost of
    debt = interest expense / total debt (with a floor/ceiling), blended by
    market-value weights of equity and debt, net of the tax shield on debt.
    Falls back to the sector-proxy table ONLY if beta or the live risk-free
    rate genuinely isn't available (e.g. FMP down) — this is disclosed
    explicitly in the output so it's never silently mistaken for a real WACC.

    `qualitative_adjustment_pct`: an optional analyst override added directly
    to the discount rate for a company-specific risk not captured by beta
    (e.g. "active DOJ antitrust investigation", "customer concentration in
    4 hyperscalers") — range [-0.5%, +2.0%]. This is infrastructure for a
    future analyst-driven override (no caller sets it yet; defaults to 0/
    None, i.e. no adjustment). It's deliberately NEVER allowed as a bare
    number: any non-zero value MUST come with `qualitative_adjustment_
    reason`, or this raises — a discount-rate fudge factor with no recorded
    justification is exactly the "ad hoc" failure mode this whole hardening
    effort exists to prevent."""
    if qualitative_adjustment_pct != 0.0:
        if not qualitative_adjustment_reason:
            raise ValueError("qualitative_adjustment_pct distinto de 0 requiere qualitative_adjustment_reason — nunca un ajuste sin justificación registrada.")
        if not (_QUALITATIVE_ADJUSTMENT_MIN_PCT <= qualitative_adjustment_pct <= _QUALITATIVE_ADJUSTMENT_MAX_PCT):
            raise ValueError(f"qualitative_adjustment_pct debe estar en [{_QUALITATIVE_ADJUSTMENT_MIN_PCT}%, {_QUALITATIVE_ADJUSTMENT_MAX_PCT}%], recibido {qualitative_adjustment_pct}%.")

    if beta is None or risk_free_rate is None or not market_cap:
        return _sector_discount_rate(sector), {"method": "sector_fallback (beta o tasa libre de riesgo no disponibles)"}

    beta_clamped = max(min(beta, 3.0), 0.3)  # sanity clamp — an extreme/negative beta breaks CAPM
    cost_of_equity = risk_free_rate + beta_clamped * _EQUITY_RISK_PREMIUM + qualitative_adjustment_pct / 100

    if total_debt > 0 and interest_expense:
        cost_of_debt = min(max(abs(interest_expense) / total_debt, _MIN_COST_OF_DEBT), _MAX_COST_OF_DEBT)
    else:
        cost_of_debt = risk_free_rate + 0.015  # investment-grade-ish spread floor for debt-light/debt-free companies

    e, d = market_cap, total_debt
    v = e + d
    wacc = (e / v) * cost_of_equity + (d / v) * cost_of_debt * (1 - tax_rate)
    # Radar legacy-engine audit, 2026-10-29 — the static 4% floor below was
    # set back when the risk-free rate was ~1-2%; today's real risk_free_rate
    # (~5%) makes it non-binding exactly when it matters most. Confirmed live
    # for two real cases: Ford (equity_weight 23%/debt_weight 77% from Ford
    # Credit's captive-finance debt sitting in total_debt) computed a 5.02%
    # WACC, and Charter (13%/87%, aggressive buyback-funded leverage) computed
    # 4.56% — both BELOW the prevailing 4.99% risk-free rate, which is
    # economically incoherent (no operating company's blended cost of capital
    # can be cheaper than a riskless government bond — equity alone must
    # clear the risk-free rate by definition of a positive equity risk
    # premium). A near-miss case was found too: General Mills (beta -0.05,
    # clamped to the 0.3 floor above) computed 4.65%, pushing its intrinsic/
    # price ratio to 4.51x — just under the 5.0x anomaly-review threshold,
    # undetected until this audit. The floor is now tied to the SAME
    # risk_free_rate already flowing through this function (never a fixed
    # number stale across rate cycles), with a 150bp spread — a conservative
    # floor even for the safest investment-grade non-financial issuer, well
    # below the 9% practitioner floor financial_engine.py already applies to
    # banks/insurers (deliberately not reused here — that floor is sized for
    # a cost of EQUITY, this one for a blended WACC, which is always lower).
    # This narrows but does not eliminate Ford's/Charter's extreme ratios
    # (confirmed: Ford 9.995x->5.44x, Charter 27.76x->10.6x) — both stay
    # correctly under_review; this fix corrects a real, universal WACC-floor
    # defect, it does not tune any single company's number toward its price.
    wacc_floor = max(0.04, risk_free_rate + 0.015)
    wacc = max(min(wacc, 0.20), wacc_floor)  # sanity floor/ceiling — CAPM with an extreme beta can otherwise produce nonsense

    return wacc, {
        "method": "capm",
        "beta": round(beta, 2),
        "risk_free_rate_pct": round(risk_free_rate * 100, 2),
        "equity_risk_premium_pct": round(_EQUITY_RISK_PREMIUM * 100, 2),
        "qualitative_adjustment_pct": round(qualitative_adjustment_pct, 2),
        "qualitative_adjustment_reason": qualitative_adjustment_reason,
        "cost_of_equity_pct": round(cost_of_equity * 100, 2),
        "cost_of_debt_pct": round(cost_of_debt * 100, 2),
        "tax_rate_pct": round(tax_rate * 100, 1),
        "equity_weight_pct": round(e / v * 100, 1),
        "debt_weight_pct": round(d / v * 100, 1),
    }


def _stars_from_score(score: Optional[float]) -> Optional[int]:
    """Maps a real 0-100 score onto a 1-5 star rating — deliberately
    graduated instead of a single pass/fail threshold. Counting "X/7 passed"
    made an excellent-but-expensive business (high moat/quality/management,
    just not currently cheap) read as "mediocre" to users, which is the
    opposite of what the underlying scores actually say — a real user
    complaint about PepsiCo scoring 4/7 despite being a business Buffett
    would call excellent. Stars per dimension avoid collapsing "great
    business, rich price" into the same bucket as "weak business"."""
    if score is None:
        return None
    if score >= 80: return 5
    if score >= 60: return 4
    if score >= 40: return 3
    if score >= 20: return 2
    return 1


def _stars_from_roic(avg_roic: Optional[float]) -> Optional[int]:
    """Moat stars — graduated on real ROIC (or ROE for financials, see
    _is_financial_sector), not a single 15% pass/fail cutoff. Still a real,
    measured number (never a fabricated composite of unmeasured factors
    like brand/network-effect/switching-costs — see the AI's qualitative
    moat-type reasoning for that nuance), just presented with more
    resolution than a boolean."""
    if avg_roic is None:
        return None
    if avg_roic >= 22: return 5
    if avg_roic >= 16: return 4
    if avg_roic >= 10: return 3
    if avg_roic >= 5: return 2
    return 1


# ── Composite ranking score ("Top Opportunities" — Best Overall) ─────────────
# Sorting a discovery list by margin of safety alone rewards businesses the
# market may be right to avoid — a real value trap reads as the #1 result on
# that sort. This blends 6 already-real, already-multi-factor pillars (each
# one itself a blend, not a single metric) into one sortable number, then
# applies the sector-cyclicality dampener above so a cyclical name mid-upcycle
# needs a genuinely stronger score to out-rank a durable compounder.
_COMPOSITE_SCORE_WEIGHTS: dict[str, float] = {
    "valuation": 0.25,
    "business_quality": 0.20,
    "financial_strength": 0.15,
    "predictability": 0.15,
    "growth_outlook": 0.15,
    "management_capital_allocation": 0.10,
}


def _fair_value_range(scenarios: dict) -> dict:
    """Real range, not a single point estimate — reuses the pessimistic/base/
    optimistic scenarios already computed (no new math, no waiting on a
    multi-method consensus engine to exist first). "An analyst thinks in
    ranges, not exact figures" — low/high are the real bear/bull intrinsic
    values already in `scenarios`, base is the real base-case value."""
    low = scenarios["pessimistic"]["intrinsic_value_per_share"]
    high = scenarios["optimistic"]["intrinsic_value_per_share"]
    return {
        "low": round(min(low, high), 2),
        "high": round(max(low, high), 2),
        "base": scenarios["base"]["intrinsic_value_per_share"],
    }


def combine_fair_value_range(nuvos_fair_value: Optional[dict], fallback_range: dict) -> dict:
    """Nuvos AI Fair Value Engine redesign, Incremento 11 (THE FLIP — see
    /Users/diegoarria/.claude/plans/stateful-painting-flurry.md) — supersedes
    Fase 1.5's Monte Carlo + Consensus combination formula. `fair_value_range`
    is now simply the single engine's own Bear/Base/Bull scenarios: `low` is
    the Bear Case fair value, `high` is the Bull Case fair value, `base` is
    the Base Case fair value. No more blending two independently-uncertain
    sources (a Monte Carlo distribution AND a spread across separately-
    computed methods) — one engine, three real scenarios, done. Never None:
    falls back to `fallback_range` (the legacy scenario-based range) when
    `nuvos_fair_value` isn't available (e.g. financials/REITs, which the
    engine skips — decision #5) or any of its 3 scenario values is missing,
    so every caller can rely on this always returning a real low/base/high
    dict.

    Pulled out as a single reusable function (not inlined at each call site)
    per Diego's dedup mandate — used inside get_fundamental_analysis() and
    by screener.py/undervalued_screener_service.py, which just read back
    `dcf["nuvos_fair_value"]` (or their own candidate's) rather than
    re-deriving the formula."""
    scenarios = (nuvos_fair_value or {}).get("scenarios") or {}
    bear = (scenarios.get("bear") or {}).get("fair_value_per_share")
    base = (scenarios.get("base") or {}).get("fair_value_per_share")
    bull = (scenarios.get("bull") or {}).get("fair_value_per_share")

    if bear is None or base is None or bull is None:
        return fallback_range

    low, high = min(bear, bull), max(bear, bull)
    return {"low": round(low, 2), "high": round(high, 2), "base": round(base, 2)}


def _composite_ranking_score(thesis_scores: Optional[dict], sector: Optional[str]) -> Optional[float]:
    """Weighted blend of the 6 Investment Thesis Scorecard dimensions (all
    already real, already computed) — never a fresh metric of its own.
    Gracefully degrades: if one pillar is missing (rare), its weight is
    redistributed proportionally across the pillars that ARE available,
    rather than either failing outright or silently treating a missing
    pillar as a zero (which would unfairly punish a company just because
    one input couldn't be computed)."""
    if not thesis_scores:
        return None
    available = {k: v for k, v in thesis_scores.items() if k in _COMPOSITE_SCORE_WEIGHTS and v is not None}
    if not available:
        return None
    total_weight = sum(_COMPOSITE_SCORE_WEIGHTS[k] for k in available)
    raw = sum(_COMPOSITE_SCORE_WEIGHTS[k] * v for k, v in available.items()) / total_weight
    dampener = _sector_cyclicality_dampener(sector)
    return round(raw * dampener, 1)


def _build_checklist_items(dcf: dict, thesis_scores: dict, evidence: Optional[dict] = None) -> list[dict]:
    """6 of the 7 items of the investment checklist (in order of importance,
    skipping item 1 "Entender el negocio" — that one is inherently
    qualitative/subjective and added separately by the caller via Claude's
    judgment, disclosed as such). "stars" (1-5, or None if not enough data)
    is always a real, deterministic rating computed from numbers already
    produced by this module — never an AI guess — graduated rather than a
    pass/fail boolean so a great-but-pricey business doesn't read as
    mediocre (see _stars_from_score's docstring). The templated "reason"
    strings here are only a FALLBACK, used if the AI call (which reasons
    over `evidence`, the real multi-factor data for each dimension) fails
    or is skipped — see ai_service.generate_quick_valuation_summary/
    generate_candidate_blurb, which overwrite "reason" with a nuanced,
    non-absolutist explanation grounded in `evidence` without changing
    "stars"."""
    items = []
    evidence = evidence or {}

    gb = dcf.get("growth_buildup") or {}
    avg_roic = gb.get("avg_roic_pct")
    moat_stars = _stars_from_roic(avg_roic)
    items.append({
        "key": "moat",
        "name": "Ventaja competitiva (Moat)",
        "stars": moat_stars,
        "reason": (
            f"ROIC promedio real de {avg_roic}%."
            if avg_roic is not None else "No hay suficiente historial de ROIC real para evaluar esto."
        ),
        "evidence": evidence.get("moat"),
    })

    bq = thesis_scores.get("business_quality")
    items.append({
        "key": "business_quality",
        "name": "Calidad del negocio",
        "stars": _stars_from_score(bq),
        "reason": f"Business Quality Score real: {bq}/100." if bq is not None else "No disponible.",
        "evidence": evidence.get("business_quality"),
    })

    mgmt = thesis_scores.get("management_capital_allocation")
    items.append({
        "key": "management_capital_allocation",
        "name": "Management y asignación de capital",
        "stars": _stars_from_score(mgmt),
        "reason": f"Management & Capital Allocation Score real: {mgmt}/100." if mgmt is not None else "No disponible.",
        "evidence": evidence.get("management_capital_allocation"),
    })

    fs = thesis_scores.get("financial_strength")
    items.append({
        "key": "financial_strength",
        "name": "Fortaleza financiera",
        "stars": _stars_from_score(fs),
        "reason": f"Financial Strength Score real: {fs}/100." if fs is not None else "No disponible.",
        "evidence": evidence.get("financial_strength"),
    })

    go = thesis_scores.get("growth_outlook")
    pred = thesis_scores.get("predictability")
    growth_pred_avg = (go + pred) / 2 if go is not None and pred is not None else None
    items.append({
        "key": "growth_predictability",
        "name": "Crecimiento futuro predecible",
        "stars": _stars_from_score(growth_pred_avg),
        "reason": (
            f"Growth Outlook real {go}/100, Predictability real {pred}/100."
            if go is not None and pred is not None else "No disponible."
        ),
        "evidence": evidence.get("growth_predictability"),
    })

    mos = dcf.get("margin_of_safety_pct")
    valuation_score = thesis_scores.get("valuation")
    items.append({
        "key": "valuation",
        "name": "Valor intrínseco y margen de seguridad",
        "stars": _stars_from_score(valuation_score),
        "reason": f"Margen de seguridad real: {'+' if mos >= 0 else ''}{mos}%." if mos is not None else "No se pudo calcular el DCF.",
        "evidence": evidence.get("valuation"),
    })

    return items


def _apply_dual_track_blend_to_scenarios(scenarios: dict, blended: Optional[float]) -> None:
    """Shared by both shadow_dual_track call sites below (the rich one and
    the recovery-DCF fallback one) — extracted 2026-11-17 while fixing a
    real bug: both sites independently overwrote `base`/`bear`/`bull`
    `fair_value_per_share` with the blended dual-track result, but neither
    refreshed `margin_of_safety_pct`, which `scenarios.py::build_scenarios`
    had already computed once from the PRE-blend base value. That stale
    field is exactly what `company_diagnostic_service._primary_scenarios`/
    `_pillar_scores` read for the `value` pillar and overall score — so a
    ticker whose dual-track blend moved the shown fair value also silently
    carried a wrong margin/score (confirmed live: GOOGL's score pillar was
    0 instead of 40, NVDA 23 instead of 47, with the post-blend base value
    itself always correct).

    Mutates `scenarios` in place. No-op if `blended`/the existing base
    aren't usable (mirrors the guard each call site already had). Reuses
    the SAME `calc_margin_of_safety` helper the rest of the engine uses —
    never a parallel formula — and the SAME `current_price` already carried
    on this scenarios dict (set by `build_scenarios`), never a new price
    source. Never touches `financial_engine.py`'s sector-specific (bank/
    insurance) path, which doesn't go through this function at all."""
    old_base = (scenarios.get("base") or {}).get("fair_value_per_share")
    if not (blended and blended > 0 and old_base and old_base > 0):
        return
    ratio = blended / old_base
    scenarios["base"]["fair_value_per_share"] = round(blended, 2)
    if scenarios.get("bear", {}).get("fair_value_per_share") is not None:
        scenarios["bear"]["fair_value_per_share"] = round(scenarios["bear"]["fair_value_per_share"] * ratio, 2)
    if scenarios.get("bull", {}).get("fair_value_per_share") is not None:
        scenarios["bull"]["fair_value_per_share"] = round(scenarios["bull"]["fair_value_per_share"] * ratio, 2)
    price = scenarios.get("current_price")
    if price:
        scenarios["margin_of_safety_pct"] = calc_margin_of_safety(blended, price)


def _compute_per_year_trend_arrays(income: list[dict], balance: list[dict], cashflow: list[dict], n: int) -> dict:
    """2026-11-24 (historical-only extraction follow-up). Pure extract of
    `get_fundamental_analysis`'s original per-year loop — identical logic,
    moved here verbatim so `get_historical_financials_only` below can reuse
    it without duplicating it (Diego: "reutilizando exactamente la lógica y
    las fuentes históricas actuales"). Zero provider calls here — `income`/
    `balance`/`cashflow` are already-fetched statement lists. `get_fundamental_
    analysis`'s own call site unpacks every key of the returned dict into the
    exact same local variable names it always used — this changes nothing
    about its behavior for any existing caller."""
    revenue_trend, fcf_trend, net_income_trend = [], [], []
    ocf_trend: list[Optional[float]] = []
    capex_trend: list[Optional[float]] = []
    fcf_normalized_trend: list[Optional[float]] = []
    maintenance_capex_trend: list[Optional[float]] = []
    growth_capex_trend: list[Optional[float]] = []
    gross_margin_trend, operating_margin_trend, net_margin_trend = [], [], []
    roic_trend, roe_trend, roa_trend = [], [], []
    roic_adjusted_trend: list[bool] = []
    owner_earnings_trend = []
    fcf_per_share_trend, implied_shares_trend = [], []
    reinvestment_rate_trend = []
    dividends_paid_trend: list[Optional[float]] = []
    nopat_trend, invested_capital_trend = [], []
    total_assets_trend, current_assets_trend, current_liabilities_trend, inventory_trend = [], [], [], []
    prev_working_capital: Optional[float] = None
    eps_trend: list[Optional[float]] = []
    book_value_trend: list[Optional[float]] = []

    for i in range(n):
        inc, bal, cf = income[i], balance[i], cashflow[i]

        rev = _num(inc.get("Total Revenue"))
        gp  = _num(inc.get("Gross Profit"))
        oi  = _num(inc.get("Operating Income"))
        ni  = _num(inc.get("Net Income"))
        revenue_trend.append(rev)
        net_income_trend.append(ni)
        gross_margin_trend.append(round(gp / rev * 100, 1) if rev and gp is not None else None)
        operating_margin_trend.append(round(oi / rev * 100, 1) if rev and oi is not None else None)
        net_margin_trend.append(round(ni / rev * 100, 1) if rev and ni is not None else None)

        ocf   = _num(cf.get("Operating Cash Flow"))
        capex = _num(cf.get("Capital Expenditure"))
        fcf_i = ocf - abs(capex) if ocf is not None and capex is not None else None
        fcf_trend.append(fcf_i)
        ocf_trend.append(ocf)
        capex_trend.append(abs(capex) if capex is not None else None)

        da_i = _num(cf.get("Depreciation And Amortization")) or _num(inc.get("Depreciation And Amortization"))
        maintenance_capex_i, growth_capex_i = split_maintenance_growth_capex(capex, da_i)
        fcf_normalized_i = ocf - maintenance_capex_i if (ocf is not None and maintenance_capex_i is not None) else None
        fcf_normalized_trend.append(fcf_normalized_i)
        maintenance_capex_trend.append(maintenance_capex_i)
        growth_capex_trend.append(growth_capex_i)

        div_paid = _num(cf.get("Dividends Paid"))
        dividends_paid_trend.append(abs(div_paid) if div_paid is not None else None)

        diluted_eps = _num(inc.get("Diluted EPS"))
        implied_shares = ni / diluted_eps if ni is not None and diluted_eps else None
        implied_shares_trend.append(implied_shares)
        fcf_per_share_trend.append(fcf_i / implied_shares if fcf_i is not None and implied_shares and implied_shares > 0 else None)

        da = da_i
        working_capital = _num(bal.get("Working Capital"))
        delta_wc = (working_capital - prev_working_capital) if (working_capital is not None and prev_working_capital is not None) else None
        if ni is not None and da is not None and capex is not None:
            oe = ni + da - abs(capex) - (delta_wc or 0)
            owner_earnings_trend.append(round(oe, 0))
        else:
            owner_earnings_trend.append(None)
        prev_working_capital = working_capital if working_capital is not None else prev_working_capital

        pretax  = _num(inc.get("Pretax Income"))
        tax     = _num(inc.get("Tax Provision"))
        equity  = _num(bal.get("Stockholders Equity"))
        assets  = _num(bal.get("Total Assets"))
        lt_debt = _num(bal.get("Long Term Debt")) or 0
        st_debt = _num(bal.get("Short Term Debt")) or 0
        cash = combine_cash_and_long_term_investments(
            _num(bal.get("Cash And Short Term Investments")) or _num(bal.get("Cash And Cash Equivalents")),
            _num(bal.get("Long Term Investments")),
        )

        if pretax and pretax > 0 and tax is not None and tax >= 0:
            tax_rate = min(max(tax / pretax, 0.0), 0.40)
        else:
            tax_rate = 0.21
        if oi is not None and equity is not None:
            nopat = oi * (1 - tax_rate)
            inv_cap = equity + lt_debt + st_debt - cash
            roic_i, roic_adjusted_i = compute_roic_with_fallback(
                nopat, inv_cap, assets, _num(bal.get("Current Liabilities")),
            )
            roic_trend.append(roic_i)
            roic_adjusted_trend.append(roic_adjusted_i)
            nopat_trend.append(round(nopat, 0))
            invested_capital_trend.append(round(inv_cap, 0) if inv_cap > 0 else None)
        else:
            roic_trend.append(None)
            roic_adjusted_trend.append(False)
            nopat_trend.append(None)
            invested_capital_trend.append(None)
        roe_trend.append(round(ni / equity * 100, 1) if ni is not None and equity else None)
        roa_trend.append(round(ni / assets * 100, 1) if ni is not None and assets else None)
        eps_trend.append(diluted_eps if diluted_eps is not None else _num(inc.get("Basic EPS")))
        book_value_trend.append(equity)

        total_assets_trend.append(assets)
        current_assets_trend.append(_num(bal.get("Current Assets")))
        current_liabilities_trend.append(_num(bal.get("Current Liabilities")))
        inventory_trend.append(_num(bal.get("Inventory")))

        if oi is not None:
            nopat_i = oi * (1 - tax_rate)
            if nopat_i > 0 and da is not None and capex is not None:
                reinvestment_i = abs(capex) + (delta_wc or 0) - da
                reinvestment_rate_trend.append(reinvestment_i / nopat_i)
            else:
                reinvestment_rate_trend.append(None)
        else:
            reinvestment_rate_trend.append(None)

    return {
        "revenue_trend": revenue_trend, "fcf_trend": fcf_trend, "net_income_trend": net_income_trend,
        "ocf_trend": ocf_trend, "capex_trend": capex_trend, "fcf_normalized_trend": fcf_normalized_trend,
        "maintenance_capex_trend": maintenance_capex_trend, "growth_capex_trend": growth_capex_trend,
        "gross_margin_trend": gross_margin_trend, "operating_margin_trend": operating_margin_trend,
        "net_margin_trend": net_margin_trend, "roic_trend": roic_trend, "roe_trend": roe_trend,
        "roa_trend": roa_trend, "roic_adjusted_trend": roic_adjusted_trend,
        "owner_earnings_trend": owner_earnings_trend, "fcf_per_share_trend": fcf_per_share_trend,
        "implied_shares_trend": implied_shares_trend, "reinvestment_rate_trend": reinvestment_rate_trend,
        "dividends_paid_trend": dividends_paid_trend, "nopat_trend": nopat_trend,
        "invested_capital_trend": invested_capital_trend, "total_assets_trend": total_assets_trend,
        "current_assets_trend": current_assets_trend, "current_liabilities_trend": current_liabilities_trend,
        "inventory_trend": inventory_trend, "eps_trend": eps_trend, "book_value_trend": book_value_trend,
        # Latest (final-iteration) tax rate — `get_fundamental_analysis`
        # uses this standalone scalar extensively downstream (WACC, cost-
        # of-capital, reinvestment-rate math) as "the current effective tax
        # rate," relying on the inline loop's natural variable leakage
        # after its last iteration. Preserved explicitly here since this
        # extraction gives the loop its own function scope.
        "tax_rate": tax_rate,
    }


def _compute_latest_debt_cash(balance: list[dict]) -> tuple[float, float, float, bool]:
    """2026-11-24 — pure extract of `get_fundamental_analysis`'s original
    latest-year debt/cash computation (uses only `balance[-1]`, independent
    of the per-year loop above). Returns (total_debt, cash_latest, net_cash,
    debt_cash_missing)."""
    latest_bal = balance[-1]
    _long_debt_raw = _num(latest_bal.get("Long Term Debt"))
    _short_debt_raw = _num(latest_bal.get("Short Term Debt"))
    _cash_raw = _num(latest_bal.get("Cash And Short Term Investments")) or _num(latest_bal.get("Cash And Cash Equivalents"))
    _lt_investments_raw = _num(latest_bal.get("Long Term Investments"))
    total_debt = (_long_debt_raw or 0) + (_short_debt_raw or 0)
    cash_latest = combine_cash_and_long_term_investments(_cash_raw, _lt_investments_raw)
    net_cash = cash_latest - total_debt
    debt_cash_missing = _long_debt_raw is None and _short_debt_raw is None and _cash_raw is None
    return total_debt, cash_latest, net_cash, debt_cash_missing


def get_historical_financials_only(ticker: str) -> Optional[dict]:
    """2026-11-24 (Diego: "crear una ruta de cálculo exclusiva para
    financialTrends, reutilizando exactamente la lógica y las fuentes
    históricas actuales... evitar consultas a Yahoo, comparables, DCF y
    enriquecimientos que no sean necesarios"). A narrow sibling of
    `get_fundamental_analysis` — NOT a mode/kwarg on it, so that function's
    signature, return shape, and behavior stay 100% identical for every
    existing caller (chat.py, screener.py, company_diagnostic_service.py,
    nif_service.py, the quality/relative-valuation/research engines,
    undervalued_screener_service.py, valuation/confidence_engine.py,
    valuation/financial_engine.py).

    Calls ONLY `get_financials` (FMP/Fiscal.ai/yfinance fallback chain,
    unchanged — same provider, same cache, same dedup-claim mechanism as
    the full function) and the two pure-computation helpers above. Does
    NOT call: Finnhub quote/profile, the liquidity gate, analyst price
    target, segment revenue, EITHER `get_analyst_estimates` (Yahoo) call
    site, the sector-specific DCF/Fair-Value dispatch, or the peer-
    enrichment block (which would otherwise recursively re-invoke this
    same module's functions for up to ~10 comparable tickers). Verified by
    reading `get_fundamental_analysis` end to end: no sector-conditional
    logic anywhere modifies `revenue_trend`/`net_income_trend`/margins/
    `fcf_*`/`total_debt`/`net_cash` after their initial computation in the
    two helpers above — those fields are pure, sector-independent
    arithmetic over the raw statements, so this narrower path produces
    numbers byte-identical to what the full function's own `data` dict
    would carry for the same ticker/inputs.

    Residual risk, disclosed rather than hidden: `get_financials` itself
    retains its own ~60s worst-case dedup/claim wait under concurrent-fetch
    contention, and its own provider-fallback chain can still reach
    `YFinanceProvider` (Yahoo-backed statements, not the separate Yahoo
    analyst-estimates call this path otherwise avoids entirely) if both FMP
    and Fiscal.ai fail for this ticker — this path does not and cannot
    change that, since it deliberately reuses `get_financials` unchanged
    rather than forking a parallel fetch path. What it DOES remove
    entirely versus the full function: both Yahoo analyst-estimates call
    sites, the full DCF/Fair-Value-Engine computation, and the ~10x peer-
    enrichment fan-out (each of which would otherwise make its own full
    set of these same calls)."""
    ticker = ticker.upper().strip()
    from app.services.asset_classification import classify_asset, ETF
    if classify_asset(ticker) == ETF:
        return None  # no equity-shaped historical trends for an ETF

    try:
        fin = get_financials(ticker, limit=10)
    except Exception as e:
        logger.warning("get_historical_financials_only(%s): get_financials failed: %s", ticker, e)
        return None

    income   = fin.get("incomeStatement", {}).get("annual", [])
    balance  = fin.get("balanceSheet", {}).get("annual", [])
    cashflow = fin.get("cashFlow", {}).get("annual", [])
    n = min(len(income), len(balance), len(cashflow))
    if n < _MIN_YEARS:
        logger.warning(
            "get_historical_financials_only(%s): only %d years of statements (need %d) — income=%d balance=%d cashflow=%d",
            ticker, n, _MIN_YEARS, len(income), len(balance), len(cashflow),
        )
        return None

    income, balance, cashflow = income[-n:], balance[-n:], cashflow[-n:]
    years = [str(row.get("period", ""))[:4] for row in income]

    trend_arrays = _compute_per_year_trend_arrays(income, balance, cashflow, n)
    total_debt, cash_latest, net_cash, _debt_cash_missing = _compute_latest_debt_cash(balance)

    return {
        "years": years,
        "revenue_trend": trend_arrays["revenue_trend"],
        "net_income_trend": trend_arrays["net_income_trend"],
        "operating_margin_trend": trend_arrays["operating_margin_trend"],
        "net_margin_trend": trend_arrays["net_margin_trend"],
        "ocf_trend": trend_arrays["ocf_trend"],
        "capex_trend": trend_arrays["capex_trend"],
        "fcf_trend": trend_arrays["fcf_trend"],
        "fcf_normalized_trend": trend_arrays["fcf_normalized_trend"],
        "total_debt": total_debt,
        "net_cash": net_cash,
    }


def get_fundamental_analysis(ticker: str, _compute_peer_dependent_data: bool = True) -> Optional[dict]:
    """Returns a fully computed fundamental-analysis dict for `ticker`, or
    None if there isn't enough real financial data to compute one reliably
    (fewer than 3 years of statements, or no live quote).

    `_compute_peer_dependent_data` (Fase 1.5, Incremento 10; broadened in
    the Nuvos AI Fair Value Engine redesign, Incremento 3b — see
    /Users/diegoarria/.claude/plans/stateful-painting-flurry.md) guards
    against real recursion: Consensus (Method 5), industry benchmarks
    (`industry_engine.compute_industry_benchmarks`), and Relative/
    Historical Valuation all fetch real PEERS via
    `relative_valuation_service._find_peers`, and each peer fetch calls
    get_fundamental_analysis() again — peers are frequently mutual (AAPL
    and MSFT are each other's peer in the curated UNIVERSE), so an
    unguarded call would recurse: AAPL → industry benchmarks → peer MSFT →
    MSFT's own industry benchmarks → peer AAPL → ... Internal callers that
    fetch a PEER's analysis (relative_valuation_service, industry_engine,
    peer_comparison_engine, the undervalued screener's universe scan) pass
    `_compute_peer_dependent_data=False` to cut the recursion at depth 1 —
    that peer's own analysis skips Consensus AND industry/relative/
    historical, since none of those would ever be used for a peer lookup
    anyway. Every real top-level caller (the API routes, Arthur, the
    thesis engine) keeps the default and gets all of it.

    Nuvos ETF Phase 0 (2026-11): single choke point for the ETF guard —
    every known caller (Arthur, Research Engine, screener, peer lookups)
    funnels through this one function, so checking classification here
    once protects all of them instead of needing a copy of this check at
    every call site, present or future. Does not touch any valuation
    formula below — purely an early return before `get_financials` is
    even called."""
    ticker = ticker.upper().strip()
    from app.services.asset_classification import classify_asset, etf_placeholder_response, ETF
    if classify_asset(ticker) == ETF:
        return etf_placeholder_response(ticker)
    try:
        fin = get_financials(ticker, limit=10)
    except Exception as e:
        logger.warning("get_fundamental_analysis(%s): get_financials failed: %s", ticker, e)
        return None

    income   = fin.get("incomeStatement", {}).get("annual", [])
    balance  = fin.get("balanceSheet", {}).get("annual", [])
    cashflow = fin.get("cashFlow", {}).get("annual", [])
    n = min(len(income), len(balance), len(cashflow))
    if n < _MIN_YEARS:
        logger.warning(
            "get_fundamental_analysis(%s): only %d years of statements (need %d) — income=%d balance=%d cashflow=%d",
            ticker, n, _MIN_YEARS, len(income), len(balance), len(cashflow),
        )
        return None

    income, balance, cashflow = income[-n:], balance[-n:], cashflow[-n:]
    years = [str(row.get("period", ""))[:4] for row in income]

    # 2026-09-23, Diego: "TTM vs año anterior, año dinámico" — real trailing-
    # twelve-months from FMP's own quarterly statements (get_financials
    # already fetches 8 real quarters), never a hardcoded/guessed year.
    ttm_data = _compute_ttm(fin)

    # Cross-validation summary — each period's Revenue-COGS-OpEx≈Operating
    # Income check was already computed per-period in financial_data_service.
    # _income_period (applies uniformly across providers). Aggregate here so
    # a real inconsistency in ANY reported year surfaces as "requiere
    # revisión manual" instead of being silently absorbed into the trends/
    # DCF as if every year were equally clean.
    flagged_years = [
        y for y, row in zip(years, income)
        if (row.get("validation") or {}).get("valido") is False
    ]
    data_validation = {
        "requiere_revision_manual": bool(flagged_years),
        "years_flagged": flagged_years,
        "detalle": (
            f"Los años {', '.join(flagged_years)} tienen inconsistencias reales entre Revenue-COGS-OpEx y el Operating "
            f"Income reportado (más allá de la tolerancia) — trátalos con cautela, podrían reflejar cargos especiales, "
            f"reclasificaciones contables, o un error del proveedor de datos."
            if flagged_years else "Todos los años disponibles pasaron la validación cruzada de consistencia contable."
        ),
    }

    quote   = fh_quote(ticker) or {}
    profile = fh_profile(ticker) or {}
    if not profile.get("name") or not profile.get("finnhubIndustry") or not profile.get("exchange"):
        # Finnhub's profile endpoint occasionally has no real data for a
        # given ticker at all (confirmed live for META, WMT, CPRT — company
        # name/sector/exchange all silently fell back to the raw ticker
        # and "N/D") — independent second source (FMP's own /profile,
        # already used for get_beta above) fills only the missing fields,
        # never overwrites a real Finnhub value that IS present.
        try:
            from app.services.financial_data_service import get_company_profile_fmp
            _fmp_profile = get_company_profile_fmp(ticker)
            for _k in ("name", "finnhubIndustry", "exchange", "shareOutstanding", "marketCapitalization"):
                if not profile.get(_k) and _fmp_profile.get(_k):
                    profile[_k] = _fmp_profile[_k]
        except Exception as e:
            logger.warning("get_fundamental_analysis(%s): FMP profile fallback failed: %s", ticker, e)
    price = _num(quote.get("price"))
    if price is None:
        # Finnhub quote hiccup (rate limit/timeout/transient gap) used to
        # take down the ENTIRE valuation here — no dcf at all, even though
        # FCF/ROE/debt above were already fetched successfully from FMP.
        # Confirmed with AXP: its financial-sector model is real and
        # tested, it just had no price to anchor to that moment.
        try:
            from app.services.financial_data_service import get_fmp_quote_price
            price = get_fmp_quote_price(ticker)
        except Exception as e:
            logger.warning("get_fundamental_analysis(%s): FMP quote fallback failed: %s", ticker, e)
    shares_out_m = _num(profile.get("shareOutstanding"))  # Finnhub reports this in millions
    shares_out = shares_out_m * 1_000_000 if shares_out_m else None
    # Dual-class share tickers (BRK.B, BF.B, etc.) — Finnhub's
    # `/stock/profile2` sometimes reports `shareOutstanding` as the WHOLE
    # COMPANY's Class-A-equivalent count regardless of which class was
    # actually queried, while `price` above is the real quote for the
    # exact ticker queried (Class B). Dividing Class-B-scale FCF/equity by
    # the tiny Class-A-equivalent share count produced a ~1500x-too-high
    # "intrinsic value" for BRK.B — confirmed live 2026-08-19 ($1.7M/share
    # implied vs. a real $499 price). `marketCapitalization` on the same
    # profile response IS computed against the exact ticker's own price
    # (cap = shares-of-THIS-class × price-of-THIS-class), so deriving
    # shares from cap/price is self-consistent by construction — prefer it
    # whenever both are available, instead of trusting the raw field.
    market_cap_m = _num(profile.get("marketCapitalization"))
    if market_cap_m and price and price > 0:
        shares_out = market_cap_m * 1_000_000 / price
    if shares_out is None:
        # Finnhub's profile endpoint occasionally has no shareOutstanding/
        # marketCapitalization for a given ticker at all (confirmed live
        # for META) — independent second source (FMP's shares-float
        # endpoint, already used for the liquidity gate) rather than
        # letting every shares_out-dependent computation below silently
        # go None for a ticker whose data is genuinely available elsewhere.
        try:
            from app.services.financial_data_service import get_shares_float
            _float_data = get_shares_float(ticker)
            if _float_data and _float_data.get("outstanding_shares"):
                shares_out = _float_data["outstanding_shares"]
        except Exception as e:
            logger.warning("get_fundamental_analysis(%s): FMP shares_out fallback failed: %s", ticker, e)

    # Liquidity gate — must run before the valuation is shown with normal
    # confidence (see check_liquidity_gate's docstring: a precise-looking
    # DCF built on a barely-traded price is worse than no DCF at all).
    try:
        liquidity_gate = check_liquidity_gate(ticker)
    except Exception as e:
        logger.warning("get_fundamental_analysis(%s): liquidity gate failed: %s", ticker, e)
        liquidity_gate = {"paso": True, "avg_volume_30d": None, "free_float_pct": None, "analyst_coverage": 0, "detalle": "No se pudo verificar la liquidez real por un error técnico."}

    # Analyst consensus price target — a SEPARATE reference point, never
    # blended into the DCF math. It answers a different question (where
    # sell-side analysts expect the price to go, largely multiple-based and
    # momentum-sensitive) than the DCF does (what the cash flows are
    # actually worth today) — showing both, clearly labeled, is more honest
    # than picking one.
    try:
        analyst_target = get_analyst_price_target(ticker)
    except Exception as e:
        logger.warning("get_fundamental_analysis(%s): analyst price target fetch failed: %s", ticker, e)
        analyst_target = None
    if analyst_target is None:
        # Finnhub's /stock/price-target confirmed live to 403 on this
        # plan (not a transient outage) — FMP's own consensus endpoint
        # covers the same real data.
        try:
            from app.services.financial_data_service import get_analyst_price_target_fmp
            analyst_target = get_analyst_price_target_fmp(ticker)
        except Exception as e:
            logger.warning("get_fundamental_analysis(%s): FMP analyst price target fallback failed: %s", ticker, e)

    # Real segment revenue straight from the company's own filings (FMP-only —
    # no equivalent on Fiscal.ai/yfinance). Replaces the LLM's "approximate,
    # from general knowledge" segment guess in the chat prompt with actual
    # numbers. [] (not fabricated) if the plan/ticker doesn't have it.
    try:
        segments_raw = get_revenue_segments(ticker, by="product", limit=1)
    except Exception as e:
        logger.warning("get_fundamental_analysis(%s): segments failed: %s", ticker, e)
        segments_raw = []
    segments: list[dict] = []
    if segments_raw:
        seg_data = segments_raw[0].get("data") or {}
        seg_total = sum(v for v in seg_data.values() if isinstance(v, (int, float)))
        for name, rev in sorted(seg_data.items(), key=lambda kv: kv[1] if isinstance(kv[1], (int, float)) else 0, reverse=True):
            if not isinstance(rev, (int, float)) or rev <= 0:
                continue
            segments.append({
                "name": name,
                "revenue": round(rev, 0),
                "pct_of_total": round(rev / seg_total * 100, 1) if seg_total else None,
            })

    # ── Per-year trends: revenue, FCF, net income, margins, ROIC/ROE/ROA ──
    # 2026-11-24: this used to be an inline loop here — extracted verbatim
    # into `_compute_per_year_trend_arrays` (module-level, defined above)
    # so `get_historical_financials_only` can reuse the EXACT same
    # computation without duplicating it. Every local variable below is
    # unpacked from that call, identically to what the inline loop used to
    # assign directly — no behavior change for this function.
    _trend_arrays = _compute_per_year_trend_arrays(income, balance, cashflow, n)
    revenue_trend = _trend_arrays["revenue_trend"]
    fcf_trend = _trend_arrays["fcf_trend"]
    net_income_trend = _trend_arrays["net_income_trend"]
    ocf_trend = _trend_arrays["ocf_trend"]
    capex_trend = _trend_arrays["capex_trend"]
    fcf_normalized_trend = _trend_arrays["fcf_normalized_trend"]
    maintenance_capex_trend = _trend_arrays["maintenance_capex_trend"]
    growth_capex_trend = _trend_arrays["growth_capex_trend"]
    gross_margin_trend = _trend_arrays["gross_margin_trend"]
    operating_margin_trend = _trend_arrays["operating_margin_trend"]
    net_margin_trend = _trend_arrays["net_margin_trend"]
    roic_trend = _trend_arrays["roic_trend"]
    roe_trend = _trend_arrays["roe_trend"]
    roa_trend = _trend_arrays["roa_trend"]
    roic_adjusted_trend = _trend_arrays["roic_adjusted_trend"]
    owner_earnings_trend = _trend_arrays["owner_earnings_trend"]
    fcf_per_share_trend = _trend_arrays["fcf_per_share_trend"]
    implied_shares_trend = _trend_arrays["implied_shares_trend"]
    reinvestment_rate_trend = _trend_arrays["reinvestment_rate_trend"]
    dividends_paid_trend = _trend_arrays["dividends_paid_trend"]
    nopat_trend = _trend_arrays["nopat_trend"]
    invested_capital_trend = _trend_arrays["invested_capital_trend"]
    total_assets_trend = _trend_arrays["total_assets_trend"]
    current_assets_trend = _trend_arrays["current_assets_trend"]
    current_liabilities_trend = _trend_arrays["current_liabilities_trend"]
    inventory_trend = _trend_arrays["inventory_trend"]
    eps_trend = _trend_arrays["eps_trend"]
    book_value_trend = _trend_arrays["book_value_trend"]
    tax_rate = _trend_arrays["tax_rate"]

    rev_valid = [v for v in revenue_trend if v is not None]
    fcf_valid = [v for v in fcf_trend if v is not None]
    ni_valid  = [v for v in net_income_trend if v is not None]
    rev_cagr = _cagr(rev_valid[0], rev_valid[-1], len(rev_valid) - 1) if len(rev_valid) >= 2 else None
    fcf_cagr = _cagr(fcf_valid[0], fcf_valid[-1], len(fcf_valid) - 1) if len(fcf_valid) >= 2 else None
    ni_cagr  = _cagr(ni_valid[0], ni_valid[-1], len(ni_valid) - 1) if len(ni_valid) >= 2 else None

    # FCF-per-share CAGR — real capital-allocation signal (buybacks shrinking
    # the share count make per-share value grow faster than total FCF; this
    # is the concrete, computed version of "management is returning capital
    # well," not a narrative guess).
    fcf_ps_valid = [v for v in fcf_per_share_trend if v is not None]
    fcf_per_share_cagr = _cagr(fcf_ps_valid[0], fcf_ps_valid[-1], len(fcf_ps_valid) - 1) if len(fcf_ps_valid) >= 2 else None

    # Average ROIC — real moat-strength proxy. A business that has SUSTAINED
    # an extraordinary ROIC across every available year has proven it can
    # redeploy capital at high returns, which is real evidence supporting a
    # more durable growth assumption than the raw historical CAGR alone
    # implies — this is what lets a mature-but-excellent compounder (Apple-
    # like: low revenue CAGR, ROIC ~95%) get a growth boost a pure CAGR
    # projection would never give it.
    #
    # Recency-weighted, NOT a flat mean — same technique (and the exact same
    # bug it fixes) as avg_fcf_margin above. A flat average across every
    # available year let a company's oldest, deeply loss-making years drag
    # avg_roic negative or near-zero even after it turned durably profitable
    # (Uber, Spotify, Nu Holdings — years of real operating losses while
    # scaling, now solidly ROIC-positive). Since nuvos_fair_value's entire
    # computation is gated on `avg_roic > 0` below, this flat-average bug
    # didn't just under-value these companies — it silently produced NO fair
    # value at all for some of them (avg_roic <= 0), and a near-zero,
    # visibly-broken one for others (avg_roic barely positive, dragging the
    # blended terminal ROIC assumption down with it).
    roic_pairs = [(i, v) for i, v in enumerate(roic_trend) if v is not None]
    avg_roic = recency_weighted_average(roic_pairs)

    # Recency-weighted average FCF margin across the available years (paired
    # by index with revenue, not just fcf_valid[-1] in isolation) — a flat
    # (unweighted) average was tried first and traded one distortion for
    # another: it fixed a single temporarily-depressed recent year (e.g. a
    # capex ramp dragging down FCF while revenue keeps growing), but let old,
    # no-longer-representative years drag the average the WRONG way for
    # companies with a genuinely improving margin trend, and produced a
    # near-zero base for companies mid-way through a multi-year capex
    # supercycle (their oldest positive years averaged against their newest
    # deeply-negative one). Weighting each year by its recency (oldest=1,
    # newest=n) keeps the current trend dominant while still smoothing out
    # any single outlier year — the newest year alone is never the entire
    # signal, but it's no longer diluted equally against years that may no
    # longer represent the business.
    #
    # Uses fcf_normalized_trend (maintenance-capex-only), not raw fcf_trend
    # — methodology audit fix (see /Users/diegoarria/.claude/plans/cosmic-
    # munching-crown.md): a business mid-ramp on heavy GROWTH capex (data
    # centers, AI infra) was previously read as having deteriorating cash
    # economics by this exact "capex supercycle" scenario the comment above
    # already described, even though growth capex isn't a quality signal
    # this formula should penalize. `fcf_trend` (FCF Reported) is still
    # kept and surfaced separately for the assumptions-transparency toggle.
    fcf_margin_pairs = [(i, f / r) for i, (f, r) in enumerate(zip(fcf_normalized_trend, revenue_trend)) if f is not None and r]
    if fcf_margin_pairs:
        weight_sum = sum(i + 1 for i, _ in fcf_margin_pairs)
        avg_fcf_margin = sum((i + 1) * m for i, m in fcf_margin_pairs) / weight_sum
    else:
        avg_fcf_margin = None

    # Diego, 2026-09-06 — real bug found auditing the full Communication
    # Services sector: TTWO (Take-Two, mid-2022 Zynga mega-acquisition)
    # had 3 real years of substantial FCF-margin losses sandwiched between
    # a mild first year and a strong most-recent year, recency-weighted
    # down to a barely-positive 0.39% average — the legacy DCF's old
    # `avg_fcf_margin > 0` gate below accepted that at face value and
    # projected it 10 years forward, producing a near-worthless fair
    # value against a real market price (a -22,739% "margin of safety").
    # A thin recency-weighted average built from a REAL mix of loss and
    # profit years (not just noisy-but-consistently-positive years) isn't
    # a trustworthy anchor for a full 10-year projection — same "don't
    # trust a number that doesn't represent a stable regime" discipline
    # `earnings_state.py`'s own mixed-regime baseline check already
    # applies elsewhere in this pipeline.
    _fcf_margin_mixed_regime = (
        any(m < 0 for _, m in fcf_margin_pairs) and any(m > 0 for _, m in fcf_margin_pairs)
    ) if fcf_margin_pairs else False
    _fcf_margin_unreliable_thin_mixed = (
        _fcf_margin_mixed_regime and avg_fcf_margin is not None and abs(avg_fcf_margin) < 0.02
    )

    # Driver-based DCF anchors (Fase 1, Incremento 2 — valuation.dcf_engine):
    # same recency-weighting technique as avg_fcf_margin above, applied to
    # operating margin and net reinvestment rate instead of FCF margin.
    om_pairs = [(i, m / 100) for i, m in enumerate(operating_margin_trend) if m is not None]
    operating_margin_anchor = recency_weighted_average(om_pairs)
    reinvestment_pairs = [(i, v) for i, v in enumerate(reinvestment_rate_trend) if v is not None]
    reinvestment_rate_anchor = compute_reinvestment_rate_anchor(reinvestment_pairs)

    # 2026-10-27, AXON pilot audit — the same "thin mixed-regime average
    # isn't a trustworthy 10-year anchor" bug already fixed for
    # avg_fcf_margin (see _fcf_margin_mixed_regime/_fcf_margin_unreliable_
    # thin_mixed above) was never ported to operating_margin_anchor, which
    # feeds the ENTIRE GQV driver-based engine (nuvos_fair_value scenarios,
    # every implied_* reverse-DCF solve, driver_based_valuation). Confirmed
    # real case: AXON's operating_margin_trend ([-19.3, 7.8, 10.2, 2.8,
    # -2.2]%) is driven by genuinely lumpy GAAP stock-based comp (SBC =
    # 22.8% of latest-year revenue, not a demand-cyclical swing) —
    # recency-weighted straight into a hollow 1.81% base-case anchor, which
    # then compounds through 10 years of EBIT and the EV/EBIT terminal
    # value, producing a $36.30 "intrinsic value" against a $425.87 price
    # (0.085x — every other ticker in this universe sits at 0.7-0.9x).
    # This flag does NOT change operating_margin_anchor or any downstream
    # number — it's a reliability signal only, read by the backfill's
    # publish-time anomaly guard (company_valuation_service.py) to keep an
    # unreliable anchor's output out of `valid` until reviewed, never to
    # nudge the number itself toward the market price.
    operating_margin_anchor_reliable = mixed_regime_reliability(om_pairs, operating_margin_anchor)
    operating_margin_anchor_warning = (
        None if operating_margin_anchor_reliable else
        "El margen operativo histórico alterna entre años positivos y negativos sin un promedio "
        "ponderado por recencia claro (thin mixed-regime) — probablemente por un gasto contable "
        "elevado y variable (ej. compensación en acciones), no por un patrón cíclico de demanda. "
        "Este ancla no es una base confiable para proyectar 10 años; la valoración resultante "
        "requiere revisión manual antes de publicarse como válida."
    )

    # ── Hoisted OUT of the `avg_fcf_margin > 0` DCF branch below (Nuvos Fair
    # Value Engine rearchitecture, Priority 3 — see /Users/diegoarria/.claude/
    # plans/cosmic-munching-crown.md and the methodology audit). None of these
    # four values actually depend on anything computed inside that branch —
    # they only need trend arrays and rev_cagr, both already available here.
    # Moving them up lets the GQV engine run (via `_run_gqv` below) even when
    # the legacy DCF's FCF-margin precondition fails (confirmed real case:
    # MU/Micron — one severe down-cycle year drags its 5-year average FCF
    # margin negative, so the DCF branch never runs, but GQV's own cyclical-
    # earnings normalization is built for exactly this situation and
    # shouldn't be blocked by an unrelated DCF precondition).
    base_historical_growth = max(rev_cagr / 100, 0.0) if rev_cagr is not None else 0.08
    fcf_margin_trend_full = [
        round(f / r * 100, 1) if f is not None and r else None
        for f, r in zip(fcf_trend, revenue_trend)
    ]
    gross_margin_latest = next((v for v in reversed(gross_margin_trend) if v is not None), None)
    growth_engine_moat = compute_moat_score(
        avg_roic_pct=avg_roic, roic_trend=roic_trend,
        avg_operating_margin_pct=operating_margin_anchor * 100 if operating_margin_anchor is not None else None,
        operating_margin_trend=operating_margin_trend,
        gross_margin_latest_pct=gross_margin_latest,
        industry_median_roic_pct=None, industry_median_operating_margin_pct=None,
    )
    growth_engine_deterioration = compute_deterioration_signals(
        roic_trend=roic_trend, operating_margin_trend=operating_margin_trend,
        net_margin_trend=net_margin_trend, fcf_margin_trend=fcf_margin_trend_full,
        revenue_trend=revenue_trend,
    )
    growth_engine_result = compute_weighted_growth(
        historical_growth_pct=base_historical_growth,
        cagr_windows=compute_cagr_windows(revenue_trend),
        avg_roic_pct=avg_roic,
        incremental_roic_pct=compute_incremental_roic(nopat_trend, invested_capital_trend),
        moat_result=growth_engine_moat,
        deterioration_result=growth_engine_deterioration,
    )

    # 2026-11-24: extracted into `_compute_latest_debt_cash` (module-level,
    # defined above) — identical computation, reused by
    # `get_historical_financials_only`. No behavior change here.
    total_debt, cash_latest, net_cash, debt_cash_missing = _compute_latest_debt_cash(balance)

    # ── Deterministic 2-stage DCF, 3 scenarios (pessimistic/base/optimistic) ──
    # Both FCF and revenue in every scenario grow at the SAME rate (revenue
    # CAGR, a stable demand-driven signal) applied to a margin-normalized FCF
    # base — i.e. the model assumes a roughly stable FCF margin going
    # forward, disclosed as such, rather than extrapolating whatever the
    # single most recent year's margin happened to be.
    dcf = None
    # Unconditional defaults (Priority 3, methodology audit) — these four
    # are normally only assigned inside the `avg_fcf_margin > 0` DCF branch
    # further down, which means they'd be genuinely undefined (NameError)
    # for any ticker that takes the new GQV-without-DCF fallback path
    # instead. Declaring them here costs nothing for every other path (the
    # branch below still overwrites them exactly as before) and makes the
    # fallback path safe.
    relative_valuation = None
    historical_valuation = None
    industry_benchmarks = None
    nuvos_fair_value = None
    latest_rev = rev_valid[-1] if rev_valid else None
    sector = profile.get("finnhubIndustry")
    terminal_growth = _sector_terminal_growth(sector)

    market_cap = price * shares_out if price and shares_out else None
    beta = None
    risk_free_rate = None
    try:
        beta = get_beta(ticker)
    except Exception as e:
        logger.warning("get_fundamental_analysis(%s): beta fetch failed: %s", ticker, e)
    try:
        risk_free_rate = get_risk_free_rate()
    except Exception as e:
        logger.warning("get_fundamental_analysis(%s): risk-free rate fetch failed: %s", ticker, e)
    latest_interest_expense = _num(income[-1].get("Interest Expense")) if income else None
    base_discount_rate, wacc_details = _calc_wacc(
        beta, risk_free_rate, market_cap, total_debt, latest_interest_expense, tax_rate, sector,
    )

    # Nuvos Fair Value Engine V2, Phase 2 (2026-08-12) — purely additive
    # signals (CROIC, capital intensity, multi-year value-creation
    # consistency), computed unconditionally right after WACC is available
    # so financial-sector/REIT tickers whose legacy `dcf` branch never runs
    # still get a real result. NOT consumed by any Fair Value/DCF/GQV/Fair
    # P/E/Classification/Moat Score output this phase — see
    # /Users/diegoarria/.claude/plans/cosmic-munching-crown.md.
    try:
        business_economics_result = compute_business_economics(
            roic_trend=roic_trend, nopat_trend=nopat_trend, invested_capital_trend=invested_capital_trend,
            fcf_trend=fcf_trend, revenue_trend=revenue_trend, net_income_trend=net_income_trend,
            avg_roic_pct=avg_roic, reinvestment_rate_anchor=reinvestment_rate_anchor,
            cost_of_capital_pct=base_discount_rate * 100 if base_discount_rate is not None else None,
        )
    except Exception as e:
        logger.info("get_fundamental_analysis(%s): business_economics not computable: %s", ticker, e)
        business_economics_result = None

    # ── Quality score (0-10, matches the "Calidad del negocio: X.X/10" format) ──
    # Hoisted here (was previously computed much further down, near where
    # `thesis_scores` gets assembled) so both the standard FCF bear/base/bull
    # loop's growth cap AND the financial-sector engine's scenario-width
    # calibration can receive a REAL business_quality_score instead of the
    # neutral-50 fallback — every input this block needs (trend arrays,
    # rev_cagr, avg_fcf_margin, total_debt/cash_latest/net_cash,
    # latest_interest_expense) is already available by this point in the
    # function; there was never a genuine dependency forcing this later,
    # only code-ordering history.
    latest_roic = next((v for v in reversed(roic_trend) if v is not None), None)
    latest_om   = next((v for v in reversed(operating_margin_trend) if v is not None), None)
    latest_nm   = next((v for v in reversed(net_margin_trend) if v is not None), None)

    roic_score   = _score(latest_roic, [(4, 20), (7, 40), (10, 55), (15, 70), (20, 85), (999, 95)])
    margin_score = _score(latest_om,   [(0, 10), (10, 35), (15, 55), (20, 70), (30, 85), (999, 95)])
    net_margin_score = _score(latest_nm, [(0, 15), (5, 40), (10, 55), (15, 70), (25, 85), (999, 95)])
    growth_score = _score(rev_cagr,    [(0, 15), (5, 40), (10, 60), (15, 75), (20, 88), (999, 95)])
    fcf_margin_score = _score(avg_fcf_margin * 100 if avg_fcf_margin is not None else None, [(0, 15), (5, 40), (10, 55), (15, 70), (25, 85), (999, 95)])
    if cash_latest > 0:
        debt_score = _score(total_debt / cash_latest, [(0.5, 90), (1, 75), (2, 55), (4, 35), (999, 15)])
    else:
        debt_score = 90 if net_cash >= 0 else 20

    # Interest coverage — real, from actual interest expense, a genuine
    # additional (not redundant with net-debt/cash) signal of financial
    # resilience: a company can carry debt comfortably if operating income
    # covers interest many times over, even with modest net cash.
    interest_coverage_score = None
    interest_coverage = None
    if latest_interest_expense and latest_interest_expense > 0 and latest_om is not None and latest_rev:
        operating_income_latest = latest_om / 100 * latest_rev
        interest_coverage = operating_income_latest / latest_interest_expense
        interest_coverage_score = _score(interest_coverage, [(1, 15), (2, 35), (4, 55), (8, 75), (15, 88), (999, 95)])
    financial_strength_components = [s for s in [debt_score, interest_coverage_score] if s is not None]
    financial_strength_score = round(sum(financial_strength_components) / len(financial_strength_components)) if financial_strength_components else debt_score

    # Business Quality — a genuine blend across profitability, margin
    # quality, cash generation and growth, NOT a single metric (ROIC alone
    # used to be the entire score here — replaced per the Buffett-checklist
    # redesign, which explicitly requires multi-factor evaluation for every
    # criterion).
    business_quality_components = [s for s in [roic_score, margin_score, net_margin_score, fcf_margin_score, growth_score] if s is not None]
    business_quality_score = round(sum(business_quality_components) / len(business_quality_components)) if business_quality_components else None

    sector_model_note = None

    # Real GICS sub-industry from the curated UNIVERSE (screener.py) —
    # looked up here, before the dispatch decision, so it can refine WHICH
    # financial companies get the Residual Income model (see
    # _is_asset_light_financial_industry's docstring). `None` for any ticker
    # outside the curated universe — that's fine, the asset-light check
    # below just can't refine those and they keep the prior default.
    from app.api.routes.screener import UNIVERSE as _FIN_UNIVERSE
    _fin_industry = next((u["industry"] for u in _FIN_UNIVERSE if u["ticker"] == ticker), None)

    def _attach_gqv_fair_value(target: dict, *, extras: Optional[dict] = None) -> None:
        """Nuvos Fair Value Engine (Growth + Quality + Value) — see
        /Users/diegoarria/.claude/plans/cosmic-munching-crown.md. Extracted
        into a closure (methodology audit, Priority 3) so it can run from
        TWO call sites: the normal path (after the full DCF/relative/
        historical pipeline below has computed its richer inputs — peer
        P/E, dividend yield, forward consensus, financial-statement
        quality) AND a fallback path for when the legacy DCF's own
        `avg_fcf_margin > 0` precondition fails (e.g. MU/Micron — one
        severe down-cycle year drags the 5-year average negative) and
        `dcf` never gets built at all. GQV's own cyclical-earnings
        normalization doesn't share that precondition and shouldn't be
        blocked by it — see the fallback call site below.

        `extras` carries the richer, call-site-specific inputs (all
        Optional — every one already degrades gracefully to None inside
        compute_nuvos_fair_value/its sub-modules); omitted keys default to
        None, which is exactly what the fallback call site needs.
        Own try/except: a failure here must never cost the caller's `dcf`
        dict (which may already be fully built)."""
        extras = extras or {}
        _gqv_latest_eps = eps_trend[-1] if eps_trend else None
        # Bug fix (found while re-validating Priorities 1-6): this was
        # hardcoded `False` regardless of the ticker's real sector — same
        # condition the DCF/financial-engine dispatch above already uses,
        # so a financial company reaching this closure (either via the
        # rich call site, whose `dcf` came from build_financial_fair_value,
        # or in principle the Priority 3 fallback, which already excludes
        # financials on its own) is correctly routed to
        # `status="financial_sector"` instead of GQV silently applying its
        # Growth+Quality+Value framework to a bank/card network, where
        # ROIC/leverage/FCF-margin don't mean the same thing they do for a
        # normal operating company.
        _gqv_is_financial_sector = _is_financial_sector(sector) and not _is_asset_light_financial_industry(_fin_industry, total_debt=total_debt, book_equity=book_value_trend[-1] if book_value_trend else None)
        try:
            gqv_result = compute_nuvos_fair_value(
                sector=sector, industry=None, is_financial_sector=_gqv_is_financial_sector,
                current_price=price, latest_eps=_gqv_latest_eps,
                eps_trend=eps_trend, revenue_trend=revenue_trend, net_margin_trend=net_margin_trend,
                fcf_trend=fcf_trend, fcf_normalized_trend=fcf_normalized_trend,
                net_income_trend=net_income_trend, implied_shares_trend=implied_shares_trend,
                deterioration_result=growth_engine_deterioration, moat_result=growth_engine_moat,
                management_score=extras.get("management_consistency_score"),
                avg_roic_pct=avg_roic, cost_of_capital_pct=base_discount_rate * 100,
                net_debt_to_ebitda=extras.get("net_debt_to_ebitda"), interest_coverage=interest_coverage,
                dividend_yield_pct=extras.get("dividend_yield_pct"),
                industry_median_roic_pct=extras.get("industry_median_roic_pct"),
                expected_eps_growth_pct=extras.get("expected_eps_growth_pct"),
                # Priority 1 (methodology audit) — last-resort growth
                # evidence tier, real (growth_engine.py's 6-signal blend),
                # already computed unconditionally above; not a new fetch.
                normalized_growth_pct=growth_engine_result.quality_adjusted_growth_pct * 100,
                forward_pe=extras.get("forward_pe"),
                historical_median_pe=extras.get("historical_median_pe"),
                peer_median_pe=extras.get("peer_median_pe"),
                financials_response=fin, years_available=n,
                liquidity_ok=liquidity_gate.get("paso", True),
                business_quality_score=business_quality_score, financial_strength_score=financial_strength_score,
                financial_statement_quality_score=extras.get("financial_statement_quality_score"),
                management_consistency_score=extras.get("management_consistency_score"),
            )
            target["gqv_fair_value"] = {
                "status": gqv_result.status,
                "classification": asdict(gqv_result.classification) if gqv_result.classification else None,
                "earnings_state": asdict(gqv_result.earnings_state) if gqv_result.earnings_state else None,
                "growth_quality": asdict(gqv_result.growth_quality) if gqv_result.growth_quality else None,
                "fair_pe": asdict(gqv_result.fair_pe) if gqv_result.fair_pe else None,
                "peg": asdict(gqv_result.peg) if gqv_result.peg else None,
                "pegy": asdict(gqv_result.pegy) if gqv_result.pegy else None,
                "fcf_quality": asdict(gqv_result.fcf_quality) if gqv_result.fcf_quality else None,
                "scenarios": asdict(gqv_result.scenarios) if gqv_result.scenarios else None,
                "reality_gate": asdict(gqv_result.reality_gate) if gqv_result.reality_gate else None,
                "divergence": asdict(gqv_result.divergence) if gqv_result.divergence else None,
                "confidence_meter": gqv_result.confidence_meter,
                "uncertainty_profile": gqv_result.uncertainty_profile,
                "outlier_flags": gqv_result.outlier_flags,
                "data_provenance": {k: asdict(v) for k, v in (gqv_result.provenance.points if gqv_result.provenance else {}).items()},
                "insufficient_data_reason": gqv_result.insufficient_data_reason,
                # Methodology-audit transparency (see /Users/diegoarria/
                # .claude/plans/cosmic-munching-crown.md, point 4) — lets the
                # UI show "FCF Reportado" vs. "FCF Normalizado" (maintenance-
                # capex-only) plus the real WACC assumption, instead of the
                # model's inputs being a black box. `wacc_details` was
                # already computed above as a sibling key on `dcf`; also
                # attached here so gqv_fair_value is self-contained.
                "fcf_assumptions": {
                    "fcf_reported": fcf_trend[-1] if fcf_trend else None,
                    "fcf_normalized": fcf_normalized_trend[-1] if fcf_normalized_trend else None,
                    "maintenance_capex_estimate": maintenance_capex_trend[-1] if maintenance_capex_trend else None,
                    "growth_capex_estimate": growth_capex_trend[-1] if growth_capex_trend else None,
                    "methodology_note": (
                        "CapEx de mantenimiento estimado como el menor entre el CapEx total y la "
                        "Depreciación y Amortización — una heurística estándar, no un dato reportado "
                        "directamente por la empresa."
                    ),
                },
                "wacc_details": {**wacc_details, "wacc_pct": round(base_discount_rate * 100, 2) if base_discount_rate is not None else None},
                # P/E on normalized earnings alongside the raw GAAP figure
                # (methodology audit) — computed purely from data already
                # safe in this closure at BOTH call sites (`price`,
                # `_gqv_latest_eps`, `gqv_result.earnings_state`), never the
                # function-scope `pe_ratio`/`forward_pe_real` computed later
                # in the pipeline (those aren't in scope yet at the
                # Priority 3 fallback call site). Only meaningfully
                # different from the plain GAAP P/E when the latest year
                # was flagged ELEVATED/DEPRESSED/STRUCTURALLY_*.
                "pe_on_normalized_eps": (
                    round(price / gqv_result.earnings_state.normalized_eps, 1)
                    if (price and gqv_result.earnings_state and gqv_result.earnings_state.normalized_eps
                        and gqv_result.earnings_state.normalized_eps > 0)
                    else None
                ),
                "pe_gaap": round(price / _gqv_latest_eps, 1) if (price and _gqv_latest_eps and _gqv_latest_eps > 0) else None,
            }
        except Exception as e:
            logger.info("get_fundamental_analysis(%s): gqv_fair_value not computable: %s", ticker, e)
            target["gqv_fair_value"] = None

    if _is_financial_sector(sector) and not _is_asset_light_financial_industry(_fin_industry, total_debt=total_debt, book_equity=book_value_trend[-1] if book_value_trend else None):
        # Banks/insurers/brokers/consumer lenders: the FCF-based DCF below
        # is unreliable for this sector (confirmed with Progressive Corp) —
        # use the real Residual Income / Excess Return model instead
        # (valuation.financial_engine), same Bear/Base/Bull architecture as
        # the standard engine below. Asset-light financials (payment
        # networks, asset managers — see _is_asset_light_financial_industry)
        # fall through to the standard FCF engine instead, confirmed via a
        # live smoke test to fit them better.
        from app.services.valuation.financial_engine import build_financial_fair_value

        cost_of_equity_capm = (
            wacc_details.get("cost_of_equity_pct") / 100
            if wacc_details.get("method") == "capm" and wacc_details.get("cost_of_equity_pct") is not None
            else base_discount_rate
        )
        _dividends_paid_raw = _num(cashflow[-1].get("Dividends Paid")) if cashflow else None
        latest_dividends_paid_fin = abs(_dividends_paid_raw) if _dividends_paid_raw is not None else None
        latest_net_income = ni_valid[-1] if ni_valid else None
        _fin_latest_income = income[-1] if income else {}
        _fin_latest_eps = _num(_fin_latest_income.get("Diluted EPS")) or _num(_fin_latest_income.get("Basic EPS"))
        _fin_pe_ratio = round(price / _fin_latest_eps, 1) if price and _fin_latest_eps and _fin_latest_eps > 0 else None
        _fin_wall_street_eps_growth = None
        try:
            from app.services.analyst_estimates_service import get_analyst_estimates
            _fin_estimates = get_analyst_estimates(ticker)
            _fin_wall_street_eps_growth = _fin_estimates.eps_growth_next_year_pct if _fin_estimates else None
        except Exception as e:
            logger.warning("get_fundamental_analysis(%s): analyst estimates fetch failed (financial engine): %s", ticker, e)

        dcf = build_financial_fair_value(
            ticker=ticker, sector=sector, industry=_fin_industry, price=price, shares_out=shares_out,
            roe_trend=roe_trend, eps_trend=eps_trend, book_value_trend=book_value_trend,
            latest_dividends_paid=latest_dividends_paid_fin, latest_net_income=latest_net_income,
            total_debt=total_debt, cash=cash_latest, cost_of_equity_capm=cost_of_equity_capm,
            business_quality_score=business_quality_score, latest_eps=_fin_latest_eps, pe_ratio=_fin_pe_ratio,
            wall_street_eps_growth_next_year_pct=_fin_wall_street_eps_growth, wacc_details=wacc_details,
            compute_peer_dependent_data=_compute_peer_dependent_data,
        )
        # `dcf["sector_model_note"]` (NOT this function's own top-level
        # `sector_model_note` local, which stays None here — reserved for
        # REIT's "no DCF at all" case) already carries the always-on
        # financial-sector methodology note; financial_engine.py itself
        # appends the valuation_sanity_warning caution onto it when that
        # fires, so nothing else is needed here.

    elif is_reit_sector(sector) or is_reit_sector(_fin_industry):
        # Diego, 2026-09-04 — real, severe bug found auditing the full Real
        # Estate universe (59 real tickers): Finnhub's real `sector` value
        # for the WHOLE REIT asset class is just the coarse "Real Estate"
        # (no "reit" substring anywhere) — `is_reit_sector(sector)` alone
        # NEVER fired for a single real REIT, so every one of them silently
        # fell through to the standard FCF-DCF below (which this branch
        # exists specifically to prevent), producing absurd margins (DLR
        # -859.6%, KRC -660.7%, EQIX -443.3%) with zero disclosure.
        # `shadow_dual_track_service.py` already correctly checked BOTH
        # `is_reit_sector(sector) or is_reit_sector(industry)` — this call
        # site just never got the same fix. `_fin_industry` (the curated
        # UNIVERSE's real GICS sub-industry, e.g. "Retail REITs") is
        # granular enough to catch what the coarse sector string can't.
        #
        # REITs don't generate a normal operating-company FCF the way the
        # standard DCF below assumes — GAAP depreciation on real property is
        # a real economic distortion (buildings typically appreciate, not
        # depreciate, over a REIT's holding period), so NOPAT/reinvestment
        # built on GAAP D&A systematically understates cash-generating
        # power. FFO/AFFO is the standard REIT-specific metric.
        #
        # Fase 2 (2026-12-25) of the standalone REIT engine initiative (see
        # docs/NUVOS_RADAR_FFO_AFFO_REIT_ENGINE_PLAN.md): `reit_ffo_engine`
        # (Fase 1, same date) computes REAL FFO/AFFO numbers here instead
        # of just showing a "not built yet" message.
        #
        # Fase 4b (2026-12-25): the P/FFO fair-value multiple itself —
        # blending this REIT's own historical P/FFO band (real own-
        # history, `compute_historical_pffo_band`) with real peer
        # comparables from the same GICS REIT sub-industry
        # (`compute_peer_pffo_multiples`, `REIT_SUBINDUSTRY_PEERS`). This
        # is what finally lets `dcf["scenarios"]` carry a real number —
        # `_primary_scenarios`'s existing legacy-DCF branch (`dcf.get(
        # "scenarios")`) and `_methodology_label`'s pre-existing
        # `"reit_ffo_affo"` branch (dead code until now, since `source`
        # could never be `"dcf"` for a REIT before this) both pick this
        # up with zero changes on their end. Still never fabricated: if
        # neither a real own-history band nor real peer multiples exist,
        # `compute_relative_pffo_valuation` itself returns
        # `insufficient_data` and `dcf["scenarios"]` stays `None`, exactly
        # like before this Fase.
        ffo_affo_detail = {}
        try:
            from app.services.valuation.reit_ffo_engine import (
                compute_ffo, compute_affo, compute_historical_pffo_band,
                compute_peer_pffo_multiples, compute_relative_pffo_valuation,
                check_structural_rerating, REIT_SUBINDUSTRY_PEERS,
            )

            _reit_latest_income = income[-1] if income else {}
            _reit_latest_net_income = ni_valid[-1] if ni_valid else None
            _reit_latest_da = _num(_reit_latest_income.get("Depreciation And Amortization"))

            _ffo_result = compute_ffo(ticker, _reit_latest_net_income, _reit_latest_da)
            _affo_result = compute_affo(_ffo_result, ticker=ticker)

            ffo_affo_detail = {
                "ffo": _ffo_result.get("ffo"),
                "ffo_confidence": _ffo_result.get("confidence"),
                "ffo_per_share": (
                    round(_ffo_result["ffo"] / shares_out, 2)
                    if _ffo_result.get("ffo") is not None and shares_out else None
                ),
                "affo": _affo_result.get("affo"),
                "affo_confidence": _affo_result.get("confidence"),
                "affo_per_share": (
                    round(_affo_result["affo"] / shares_out, 2)
                    if _affo_result.get("affo") is not None and shares_out else None
                ),
                "notes": (_ffo_result.get("notes") or []) + (_affo_result.get("notes") or []),
            }
            _ffo_per_share = ffo_affo_detail["ffo_per_share"]
            if _ffo_per_share and _ffo_per_share > 0 and price:
                ffo_affo_detail["current_pffo_multiple"] = round(price / _ffo_per_share, 2)

            _reit_pffo_valuation = None
            if _ffo_per_share and _ffo_per_share > 0:
                _hist_band = compute_historical_pffo_band(ticker)
                _reit_peer_group = REIT_SUBINDUSTRY_PEERS.get(_fin_industry, [])
                # CRITICAL recursion guard — REIT sub-industry peer groups
                # are mutual (O's peer list includes FRT, FRT's own peer
                # list includes O right back), so computing peer P/FFO
                # unconditionally here recurses without bound: get_
                # fundamental_analysis(O) -> peer FRT -> FRT's OWN REIT
                # branch computes ITS peers -> peer O -> ... (confirmed
                # live, hit Python's real recursion limit). Gating on
                # `_compute_peer_dependent_data` is the exact same
                # recursion-cut-at-depth-1 convention this function's own
                # docstring already documents for Consensus/industry-
                # benchmarks/relative-valuation — a peer's own analysis
                # must never try to fetch ITS peers' analyses too.
                _peer_result = (
                    compute_peer_pffo_multiples(ticker, _reit_peer_group)
                    if _reit_peer_group and _compute_peer_dependent_data
                    else {"peer_pffo_multiples": [], "peers_used": [], "notes": []}
                )
                _reit_pffo_valuation = compute_relative_pffo_valuation(
                    _hist_band["historical_pffo_multiples"], _ffo_per_share,
                    peer_pffo_multiples=_peer_result["peer_pffo_multiples"],
                )
                ffo_affo_detail["pffo_valuation"] = _reit_pffo_valuation
                ffo_affo_detail["notes"] = (
                    ffo_affo_detail["notes"] + _hist_band.get("notes", [])
                    + _peer_result.get("notes", []) + (_reit_pffo_valuation.get("notes") or [])
                )
                # Structured (not just prose) history-quality signal for
                # company_diagnostic_service._reit_simplicity_score (Fase
                # 3C) — carried separately from `pffo_valuation` itself
                # since compute_relative_pffo_valuation's own return has
                # no concept of "how many real periods backed this,"
                # only the blended multiple it produced from them.
                ffo_affo_detail["historical_band_periods_used"] = _hist_band.get("periods_used")
                ffo_affo_detail["historical_band_periods_excluded_negative_da"] = (
                    _hist_band.get("periods_excluded_negative_da") or []
                )

                # Fase 3C, Part D — see reit_ffo_engine.check_structural_
                # rerating's own docstring for the full rationale (never
                # ticker-specific, never changes the calculation or MOS).
                _rerating_notice = check_structural_rerating(
                    ffo_affo_detail.get("current_pffo_multiple"),
                    _hist_band.get("historical_pffo_multiples", []),
                )
                ffo_affo_detail["structural_rerating_flag"] = _rerating_notice is not None
                if _rerating_notice:
                    ffo_affo_detail["notes"].append(_rerating_notice)
        except Exception as e:
            logger.warning("get_fundamental_analysis(%s): reit_ffo_engine failed, REIT shows no FFO/AFFO: %s", ticker, e)
            ffo_affo_detail = {}
            _reit_pffo_valuation = None

        _reit_fair_value = (
            _reit_pffo_valuation.get("fair_value_per_share")
            if _reit_pffo_valuation and _reit_pffo_valuation.get("confidence") == "valid" else None
        )

        if _reit_fair_value is not None:
            detalle = (
                "Este es un REIT (fideicomiso de inversión inmobiliaria) — su flujo de caja real se mide con "
                "FFO/AFFO, no con el DCF estándar de flujo de caja libre, que distorsiona su valor por cómo la "
                "depreciación contable trata las propiedades. Nuvos AI calcula FFO/AFFO reales para este REIT y "
                "un valor intrínseco vía múltiplo P/FFO (historial propio + comparables de su sub-industria), "
                "no un DCF tradicional."
            )
            # Fase 3C Part D — surface the structural-re-rating disclosure
            # (computed above, generic/never ticker-specific) in the
            # user-facing note too, not just ffo_affo.notes, since this is
            # what the diagnostic card's sectorModelNote actually renders.
            if ffo_affo_detail.get("structural_rerating_flag"):
                detalle += (
                    " ⚠️ Advertencia adicional: el múltiplo P/FFO actual de este REIT supera todo su rango "
                    "histórico propio usado por el modelo — puede ser una revalorización estructural real del "
                    "sector, no necesariamente una sobrevaloración. El Fair Value/MOS mostrado debe leerse con "
                    "esa cautela, no como una certeza."
                )
        elif ffo_affo_detail.get("ffo") is not None:
            detalle = (
                "Este es un REIT (fideicomiso de inversión inmobiliaria) — su flujo de caja real se mide con "
                "FFO/AFFO, no con el DCF estándar de flujo de caja libre, que distorsiona su valor por cómo la "
                "depreciación contable trata las propiedades. Nuvos AI ya calcula FFO/AFFO reales para este "
                "REIT (ver abajo); el valor intrínseco vía múltiplo P/FFO no se pudo calcular por falta de "
                "historial propio o comparables suficientes este período."
            )
        else:
            detalle = (
                "Este es un REIT (fideicomiso de inversión inmobiliaria) — su flujo de caja real se mide con "
                "FFO/AFFO, no con el DCF estándar de flujo de caja libre, que distorsiona su valor por cómo la "
                "depreciación contable trata las propiedades. No fue posible calcular FFO/AFFO para este REIT "
                "con los datos disponibles; el valor intrínseco no se muestra para evitar un número engañoso."
            )
        sector_model_note = {"sector_type": "reit", "detalle": detalle, "ffo_affo": ffo_affo_detail or None}

        # Fase 4b: when a real P/FFO fair value exists, populate the SAME
        # legacy-DCF `scenarios` shape `_primary_scenarios` (company_
        # diagnostic_service.py) already knows how to read (`dcf["scenarios"
        # ]["base"]["intrinsic_value_per_share"]`, etc.) — ±12% bear/bull
        # band around the blended P/FFO base, same disclosed-band
        # convention `_fallback_relative_scenarios` already uses for a
        # single-multiple relative valuation (this IS one: P/FFO, not an
        # earnings multiple). `None` whenever Fase 4b itself couldn't
        # produce a `valid` result — never a fabricated fallback number.
        _reit_scenarios = None
        _reit_margin_of_safety_pct = None
        if _reit_fair_value is not None:
            _reit_bear = round(_reit_fair_value * 0.88, 2)
            _reit_bull = round(_reit_fair_value * 1.12, 2)
            _reit_scenarios = {
                "pessimistic": {"intrinsic_value_per_share": _reit_bear},
                "base": {"intrinsic_value_per_share": _reit_fair_value},
                "optimistic": {"intrinsic_value_per_share": _reit_bull},
            }
            _reit_margin_of_safety_pct = calc_margin_of_safety(_reit_fair_value, price)

        # Diego, 2026-10-03: "los valores intrinsecos se muestran siempre
        # siempre siempre" -- `dcf` used to stay `None` entirely for every
        # REIT (see the block comment above: a deliberate guardrail against
        # the standard FCF-DCF's REIT-specific absurd-margin bug, correctly
        # NOT reverted here). This minimal dict carries no DCF/GQV number of
        # any kind -- just enough real structure (price/shares/debt/cash,
        # same shape as the Priority-3 GQV-fallback dict below) for the
        # unconditional relative_valuation/historical_valuation attach
        # block near this function's return to reach REITs too, so
        # CompanyDiagnosticCard's peer-multiple fallback (company_
        # diagnostic_service._fallback_relative_scenarios) has something
        # real to work with instead of 404ing outright.
        dcf = {
            "sector": sector, "current_price": price,
            "scenarios": _reit_scenarios, "fair_value_range": None,
            "margin_of_safety_pct": _reit_margin_of_safety_pct, "confidence_score": None, "confidence_meter": None,
            "shares_outstanding": round(shares_out, 0) if shares_out else None,
            "total_debt": round(total_debt, 0), "cash": round(cash_latest, 0),
            "nuvos_fair_value": _reit_fair_value,
            "dcf_unavailable_reason": None if _reit_fair_value is not None else sector_model_note["detalle"],
            "sector_model_note": sector_model_note,
            "ffo_affo": ffo_affo_detail or None,
        }

    elif avg_fcf_margin and avg_fcf_margin > 0 and not _fcf_margin_unreliable_thin_mixed and latest_rev and shares_out and price:
        base_fcf = avg_fcf_margin * latest_rev

        # High-ROIC discount-rate floor — same fix already applied to the
        # financial-sector model (Chubb/Amex testing): a low measured beta
        # can make CAPM understate the true cost of capital for a genuinely
        # excellent, capital-efficient business — low beta reflects price
        # defensiveness, not the same thing as low business risk. Real
        # testing (TSM/Adobe/Intuit, all avg ROIC 25%+) showed this
        # combining with the terminal-growth ceiling to inflate intrinsic
        # value specifically for the highest-quality names.
        if avg_roic is not None and avg_roic >= 25 and wacc_details.get("method") == "capm" and base_discount_rate < 0.09:
            base_discount_rate = 0.09
            wacc_details["high_roic_floor_applied"] = True

        # ── Quality-adjusted growth rate ──────────────────────────────────
        # A pure historical-CAGR projection is exactly the trap flagged after
        # testing this against real companies: a mature, low-revenue-growth
        # compounder with an extraordinary moat (Apple: 3.3% revenue CAGR,
        # 95% ROIC, heavy buybacks) got projected as if it were a mediocre
        # business, because the CAGR alone can't see the moat or the capital
        # allocation. Two REAL, computed adjustments are added on top of the
        # historical base — never invented, never from "general knowledge":
        #
        # 1) Moat adjustment: sustained high ROIC is real evidence a business
        #    can redeploy capital at extraordinary returns for a long time —
        #    that supports a higher/more durable growth assumption than the
        #    raw CAGR implies, in proportion to how exceptional the ROIC is.
        # 2) Capital-allocation adjustment: FCF-per-share growing faster than
        #    total FCF (from real buybacks shrinking the share count) is
        #    literally more value delivered per share than the topline
        #    growth number alone shows — this captures Apple/buyback-style
        #    compounders correctly instead of penalizing them.
        #
        # TAM/industry growth (the other classic input a human analyst would
        # use) has no clean numeric source on any provider here — that stays
        # a qualitative overlay for Claude's narrative (section 14), not
        # faked into this formula.
        # base_historical_growth hoisted above (Priority 3) — no longer
        # (re)computed here, same value.

        # Moat adjustment REMOVED (was up to +3pp on top of the already-real
        # historical CAGR for avg_roic >= 40%) — real testing (TSM/Adobe/
        # Intuit, all high-ROIC) showed this stacked with a generous
        # terminal-growth ceiling to systematically inflate intrinsic value
        # for exactly the highest-quality names, producing 55-67% "margin
        # of safety" that doesn't hold up. It was also arguably double-
        # counting quality already reflected in the FCF margin/ROIC feeding
        # base_fcf and the confidence/business-quality scores elsewhere —
        # a business's real moat should show up in its ACTUAL margins and
        # cash generation, not an extra speculative growth bonus on top.
        # Kept as a field (always 0.0) rather than removed outright since
        # growth_buildup's moat_adjustment_pct is read by the prompt
        # formatter and thesis-scorecard code below.
        moat_adjustment = 0.0

        # Buyback rate — real annual % reduction in share count implied by
        # FCF-per-share growing faster than total FCF. This does NOT get
        # folded into the revenue/FCF growth rate below: buybacks don't make
        # the underlying BUSINESS grow faster in absolute (total-dollar)
        # terms, they make PER-SHARE value grow faster by shrinking the
        # denominator. Blending it into g1 would inflate the projected
        # revenue/FCF path for a business that isn't actually growing that
        # fast, AND separately shrink the share count — double-counting the
        # same real phenomenon. Kept separate: applied only to the share-
        # count path used for the per-share conversion below (Fase 6).
        buyback_rate = 0.0
        if fcf_per_share_cagr is not None and fcf_cagr is not None:
            implied_buyback_rate = (fcf_per_share_cagr - fcf_cagr) / 100
            buyback_rate = max(min(implied_buyback_rate, 0.05), 0.0)

        g1_rev_raw = base_historical_growth + moat_adjustment

        # ── Growth Engine (Fase 1.5, Incremento 8) — feeds ONLY the driver-
        # based shadow calculations below (driver_based_valuation/scenarios/
        # sensitivity_matrix/value_drivers, Monte Carlo, and the driver-based
        # Reverse DCF calls), never the legacy model above/below (which keeps
        # using g1_rev_raw/base_historical_growth completely untouched,
        # exactly as before this increment). See growth_engine.py's module
        # docstring for why this is a more disciplined, bounded, bidirectional
        # replacement for the removed moat_adjustment, not a return to it.
        # Every input is already-computed (trends already built earlier in
        # this function) or a cheap, deterministic, NETWORK-FREE Fase 2
        # engine call (moat_engine/deterioration_engine both take real trends
        # directly, no fetching) — capital_allocation_score and
        # industry_median_revenue_cagr_pct are left as their defaults (None)
        # since computing those for real requires network I/O
        # (capital_allocation_engine's historical price lookups,
        # industry_engine's peer fetches) this otherwise-synchronous
        # function deliberately doesn't add; the engine degrades gracefully
        # (weighted_mean renormalizes over whatever signals ARE available).
        # fcf_margin_trend_full/gross_margin_latest/growth_engine_moat/
        # growth_engine_deterioration/growth_engine_result all hoisted above
        # (Priority 3) — no longer (re)computed here, same values.
        driver_based_g1_rev_raw = growth_engine_result.quality_adjusted_growth_pct
        # Same "base" scenario cap the legacy model applies (FCF_DCF_SCENARIOS
        # never changes) — the driver-based "base case" growth used wherever
        # a single representative growth number is needed (driver_based_
        # valuation, Monte Carlo's anchor, the driver-based Reverse DCF's
        # fixed-growth question).
        driver_based_base_g1 = min(driver_based_g1_rev_raw, FCF_DCF_SCENARIOS["base"]["revenue_growth_cap_pct"] / 100)

        # Projected share count path — gradual reduction if the company has a
        # real, sustained buyback track record (never assumed constant when
        # real buybacks are happening). buyback_rate=0 makes every year equal
        # shares_out, so no special-casing is needed.
        #
        # `shares_path_full` (mandatory per-share Fair Value Engine,
        # methodology audit round 5 — see /Users/diegoarria/.claude/plans/
        # cosmic-munching-crown.md) is the REAL per-year path, now passed
        # directly into _run_dcf/project_driver_based_dcf's `shares_path`
        # param for the PRIMARY scenarios and Reverse DCF below — each
        # year's aggregate FCF divided by THAT YEAR's real, shrinking share
        # count before discounting, letting the buyback-driven denominator
        # compound year over year through the whole projection.
        #
        # `projected_shares` (the OLD average-into-one-scalar approach)
        # stays as the per-share denominator ONLY for the secondary/
        # diagnostic what-if calculations below (moat impact, WACC impact,
        # margin-normalization impact, sensitivity table, driver-based
        # valuation, Monte Carlo, Expectations Investing) — converting
        # those to the full per-share mechanism too is real future work,
        # not done in this pass; disclosed here rather than silently mixed.
        shares_path_full = [shares_out * ((1 - buyback_rate) ** t) for t in range(1, _PROJECTION_YEARS + 1)]
        projected_shares = statistics.mean(shares_path_full)
        # Raw (unclamped) quality-adjusted growth rate — clamping happens PER
        # SCENARIO below, each with its own ceiling. Clamping here first (to
        # the base scenario's own ceiling) before applying the optimistic/
        # pessimistic multiplier used to collapse base and optimistic into
        # the exact same number for any real high-growth company (e.g. a
        # ~68% revenue CAGR — NVIDIA-like — hit the old 25% ceiling before
        # the 1.3x optimistic multiplier ever got a chance to differentiate
        # it).

        scenarios = {}
        for name, assumptions in FCF_DCF_SCENARIOS.items():
            mult = assumptions["growth_multiplier"]
            dr = base_discount_rate + assumptions["discount_rate_delta_pct"] / 100
            rev_cap = assumptions["revenue_growth_cap_pct"] / 100
            fcf_cap = assumptions["fcf_growth_cap_pct"] / 100
            g1_fcf = min(g1_rev_raw * mult, fcf_cap)
            # Mandatory per-share Fair Value Engine (methodology audit round
            # 5): base_fcf/g1_fcf stay AGGREGATE (revenue-driven growth is a
            # corporate-level concept), but shares_path_full makes _run_dcf
            # divide each projected year's FCF by that year's real,
            # shrinking share count before discounting — enterprise_value
            # below is therefore already PER-SHARE. Net cash is bridged in
            # per Diego's NFPps formula (today's real shares_out, not a
            # projected count — net cash is a snapshot, not a growing
            # stream), added directly rather than dividing an aggregate
            # equity value by an averaged share count.
            dcf_result = _run_dcf(base_fcf, g1_fcf, dr, terminal_growth, shares_path=shares_path_full)
            ev_per_share = dcf_result["enterprise_value"]
            net_cash_per_share = net_cash / shares_out
            intrinsic_per_share = ev_per_share + net_cash_per_share
            # Aggregate FCF path kept separately (via a plain _project_path
            # call, not the per-share _run_dcf result) purely for the
            # fcf_year1/fcf_year5 DISPLAY fields below — those are shown to
            # users/AI-narrative as real company-level dollar figures
            # ("FCF proyectado: $94,500M"); silently switching them to tiny
            # per-share numbers under the same label would be confusing,
            # not an improvement.
            fcf_path_aggregate = _project_path(base_fcf, g1_fcf, terminal_growth)

            scenario = {
                "stage1_growth_pct": round(g1_fcf * 100, 1),
                "discount_rate_pct": round(dr * 100, 1),
                "intrinsic_value_per_share": round(intrinsic_per_share, 2),
                "fcf_year1": fcf_path_aggregate[0],
                "fcf_year5": fcf_path_aggregate[_PROJECTION_YEARS - 1],
            }
            if latest_rev:
                g1_rev = min(g1_rev_raw * mult, rev_cap)
                rev_path = _project_path(latest_rev, g1_rev, terminal_growth)
                scenario.update({
                    "revenue_growth_pct": round(g1_rev * 100, 1),
                    "revenue_year1": rev_path[0],
                    "revenue_year5": rev_path[_PROJECTION_YEARS - 1],
                })
            scenarios[name] = scenario

        base_scenario = scenarios["base"]

        # Year-by-year audit table (Nivel 3 / "Ver modelo completo") — the
        # real AGGREGATE (company-level) FCF path at the base scenario's own
        # growth/discount rate, for transparency. Deliberately re-run in
        # aggregate mode (no shares_path) even though the headline
        # intrinsic_per_share above now comes from the per-share _run_dcf
        # call — this table's whole purpose is showing real dollar-level
        # cash flows, not per-share ones (same reasoning as fcf_year1/
        # fcf_year5 above).
        base_g1 = base_scenario["stage1_growth_pct"] / 100
        base_dr_for_detail = base_scenario["discount_rate_pct"] / 100
        base_run_detail = _run_dcf(base_fcf, base_g1, base_dr_for_detail, terminal_growth)
        yearly_detail = [
            {
                "year": yr,
                "fcf": round(cf, 0),
                "discount_factor": round(1 / ((1 + base_dr_for_detail) ** yr), 4),
                "present_value": round(cf / ((1 + base_dr_for_detail) ** yr), 0),
            }
            for yr, cf in enumerate(base_run_detail["fcf_path"], start=1)
        ]

        # Sanity floor: a negative "intrinsic value per share" is never a
        # meaningful number to show a user — it means debt so overwhelms the
        # DCF-derived enterprise value that the model itself is unreliable
        # for this company right now (seen on a company mid-way through a
        # multi-year capex supercycle with heavy debt, e.g. Oracle's 2025
        # AI-datacenter buildout). Suppress the whole DCF rather than present
        # a nonsensical negative price — the prompt is instructed to say so
        # explicitly instead of inventing a number.
        if base_scenario["intrinsic_value_per_share"] > 0:
            margin_of_safety = calc_margin_of_safety(base_scenario["intrinsic_value_per_share"], price)
            # Classic sensitivity table: same base-case growth rate, only the
            # discount rate changes (8%/10%/12%) — separate from the 3
            # growth scenarios above, which vary growth AND discount rate
            # together. This isolates how much the discount-rate assumption
            # alone moves the valuation.
            base_g1_fcf = base_scenario["stage1_growth_pct"] / 100
            sensitivity = []
            for rate in _SENSITIVITY_DISCOUNT_RATES:
                sens_result = _run_dcf(base_fcf, base_g1_fcf, rate, terminal_growth)
                sens_equity = sens_result["enterprise_value"] - total_debt + cash_latest
                sensitivity.append((round(rate * 100), round(sens_equity / projected_shares, 2)))

            # Reverse DCF: what growth rate would the CURRENT price actually
            # require, holding every other real input (margin, reinvestment,
            # WACC, terminal growth) fixed at Nuvos's own estimates? This is
            # the concrete, computed answer to "what is the investor buying
            # at this price" — not a narrative guess. Fase 1.5, Incremento 3:
            # solved against the SAME driver-based engine that computes
            # driver_based_valuation below, not the legacy model
            # — see reverse_dcf_engine.py's module docstring for why that
            # coherence matters. None when the driver-based inputs
            # (operating margin/reinvestment anchors, ROIC) aren't
            # computable — same guard driver_based_valuation uses below.
            implied_growth_pct = None
            if (
                operating_margin_anchor is not None and reinvestment_rate_anchor is not None
                and avg_roic is not None and avg_roic > 0
            ):
                # Mandatory per-share Fair Value Engine (methodology audit
                # round 5) — shares_out is TODAY's real count (required for
                # the per-share net-cash bridge), shares_path_full is the
                # real buyback-yield-derived per-year share count. Passing
                # both makes this solve for the ORGANIC growth rate needed
                # to justify the price, holding the company's REAL,
                # already-known buyback yield fixed — instead of implicitly
                # demanding the entire return come from organic growth
                # alone. This is the literal fix for the "system falsely
                # claims 20%+ growth is needed" complaint.
                implied_growth_pct = _implied_growth_rate(
                    revenue_0=latest_rev,
                    operating_margin_anchor_pct=operating_margin_anchor,
                    terminal_operating_margin_pct=operating_margin_anchor,
                    tax_rate=tax_rate,
                    reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                    terminal_roic_pct=avg_roic / 100,
                    discount_rate=base_discount_rate,
                    terminal_growth=terminal_growth,
                    net_cash=net_cash,
                    shares_out=shares_out,
                    target_price=price,
                    high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    shares_path=shares_path_full,
                )

            # Mandatory sanity check — never present the implied growth
            # rate as a bare percentage. Compares it against the company's
            # OWN real historical FCF CAGR and flags a "regime change"
            # signal when the market prices in more than 2x that pace.
            reverse_dcf_sanity_check = sanity_check_reverse_dcf(implied_growth_pct, base_fcf, fcf_cagr)

            # ── Reverse DCF — market expectations panel ─────────────────────
            # Complements implied_growth_pct with the OTHER half of the
            # "what does today's price assume" question: holding growth at
            # Nuvos's own real trend-based estimate (never backed out from
            # price), what FCF margin would the market need to believe in for
            # the current price to be fair? Presented as belief-vs-belief,
            # never as "the market is wrong" — both are real, disclosed model
            # outputs, not certainties.
            implied_margin_pct = None
            if (
                latest_rev and operating_margin_anchor is not None
                and avg_roic is not None and avg_roic > 0
            ):
                implied_margin_pct = _implied_fcf_margin_at_fixed_growth(
                    revenue_0=latest_rev,
                    growth_fixed=driver_based_base_g1,
                    operating_margin_anchor_pct=operating_margin_anchor,
                    terminal_operating_margin_pct=operating_margin_anchor,
                    tax_rate=tax_rate,
                    terminal_roic_pct=avg_roic / 100,
                    discount_rate=base_discount_rate,
                    terminal_growth=terminal_growth,
                    net_cash=net_cash,
                    shares_out=shares_out,
                    target_price=price,
                    high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    shares_path=shares_path_full,
                )
            # ── Reverse DCF 2.0 — Fase 1.5, Incremento 12: three more implied
            # variables (operating margin, terminal ROIC, base revenue), same
            # "hold everything else fixed at Nuvos's real estimate, solve for
            # this one" technique as implied_growth_pct/implied_margin_pct
            # above. "Implied FCF" (the 4th variable the increment asks for)
            # is deliberately NOT a 4th root-find — in this waterfall FCF is
            # never an independent lever, it's a RESULT of margin +
            # reinvestment + revenue, so it's derived arithmetically below
            # from implied_margin_pct's own already-solved year-1 figures
            # instead of re-running Brent's method for a question the model
            # doesn't actually treat as a free variable.
            implied_operating_margin_pct = None
            implied_terminal_roic_pct = None
            implied_base_revenue = None
            implied_fcf_year_1 = None
            if (
                operating_margin_anchor is not None and reinvestment_rate_anchor is not None
                and avg_roic is not None and avg_roic > 0
            ):
                implied_operating_margin_pct = _implied_operating_margin(
                    revenue_0=latest_rev,
                    growth_fixed=driver_based_base_g1,
                    reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                    tax_rate=tax_rate,
                    terminal_roic_pct=avg_roic / 100,
                    discount_rate=base_discount_rate,
                    terminal_growth=terminal_growth,
                    net_cash=net_cash,
                    shares_out=shares_out,
                    target_price=price,
                    high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    shares_path=shares_path_full,
                )
                implied_terminal_roic_pct = _implied_terminal_roic(
                    revenue_0=latest_rev,
                    growth_fixed=driver_based_base_g1,
                    operating_margin_anchor_pct=operating_margin_anchor,
                    terminal_operating_margin_pct=operating_margin_anchor,
                    reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                    tax_rate=tax_rate,
                    discount_rate=base_discount_rate,
                    terminal_growth=terminal_growth,
                    net_cash=net_cash,
                    shares_out=shares_out,
                    target_price=price,
                    high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    shares_path=shares_path_full,
                )
                implied_base_revenue = _implied_base_revenue(
                    revenue_0_estimate=latest_rev,
                    growth_fixed=driver_based_base_g1,
                    operating_margin_anchor_pct=operating_margin_anchor,
                    terminal_operating_margin_pct=operating_margin_anchor,
                    reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                    tax_rate=tax_rate,
                    terminal_roic_pct=avg_roic / 100,
                    discount_rate=base_discount_rate,
                    terminal_growth=terminal_growth,
                    net_cash=net_cash,
                    shares_out=shares_out,
                    target_price=price,
                    high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    shares_path=shares_path_full,
                )
                if implied_margin_pct is not None:
                    implied_fcf_year_1 = round(implied_margin_pct / 100 * latest_rev * (1 + driver_based_base_g1), 0)

            market_expectations = {
                "market_implied_growth_pct": implied_growth_pct,
                "market_implied_fcf_margin_pct": implied_margin_pct,
                "market_implied_operating_margin_pct": implied_operating_margin_pct,
                "market_implied_terminal_roic_pct": implied_terminal_roic_pct,
                "market_implied_base_revenue": implied_base_revenue,
                "market_implied_fcf_year_1": implied_fcf_year_1,
                "nuvos_growth_estimate_pct": round(base_historical_growth * 100, 1),
                "nuvos_fcf_margin_estimate_pct": round(avg_fcf_margin * 100, 1),
                "nuvos_operating_margin_estimate_pct": round(operating_margin_anchor * 100, 1) if operating_margin_anchor is not None else None,
                "nuvos_terminal_roic_estimate_pct": round(avg_roic, 1) if avg_roic is not None else None,
                "nuvos_base_revenue_estimate": round(latest_rev, 0) if latest_rev else None,
            }

            # ── Reverse DCF — Expectations Investing (Rappaport) ───────────
            # A distinct question from the "DCF inverso" above: instead of
            # the year-1-fading-to-terminal growth rate, this solves for a
            # CONSTANT annual growth rate held flat for the full 10-year
            # explicit period — the standard formulation of "what growth,
            # sustained without interruption, does today's price require."
            # Uses the latest year's real Owner Earnings (Buffett's actual
            # cash-generation definition) as FCF_0, not the recency-weighted
            # margin-normalized base used in the forward DCF — this module
            # is anchored to "what did the business actually generate last
            # year," not a smoothed multi-year average, since the exercise
            # is explicitly about today's price vs. today's real number.
            latest_oe = next((v for v in reversed(owner_earnings_trend) if v is not None), None)
            if latest_oe is not None and latest_oe > 0:
                fcf0_expectations = latest_oe
                fcf0_source = "owner_earnings_latest_year"
            else:
                fcf0_expectations = base_fcf
                fcf0_source = "dcf_base_fcf_fallback"

            expectations_investing = None
            if market_cap and fcf0_expectations > 0:
                implied_multiple_pfcf = round(market_cap / fcf0_expectations, 1)
                growth_by_rate = []
                for name in ("pessimistic", "base", "optimistic"):
                    dr = scenarios[name]["discount_rate_pct"] / 100
                    g = _implied_constant_growth_rate(
                        fcf0_expectations, dr, terminal_growth, total_debt, cash_latest, projected_shares, price,
                    )
                    growth_by_rate.append({
                        "scenario": name,
                        "discount_rate_pct": scenarios[name]["discount_rate_pct"],
                        "implied_growth_pct": g,
                    })
                base_g = next((r["implied_growth_pct"] for r in growth_by_rate if r["scenario"] == "base"), None)
                fcf_year10_base = round(fcf0_expectations * (1 + base_g / 100) ** 10, 0) if base_g is not None else None

                # Real evidence of cyclicality: count actual YoY FCF declines
                # in the historical trend — objective, not a narrative guess.
                fcf_valid_pairs = [v for v in fcf_trend if v is not None]
                fcf_decline_years = sum(
                    1 for i in range(1, len(fcf_valid_pairs)) if fcf_valid_pairs[i] < fcf_valid_pairs[i - 1]
                )

                expectations_investing = {
                    "fcf0": round(fcf0_expectations, 0),
                    "fcf0_source": fcf0_source,
                    "implied_multiple_pfcf": implied_multiple_pfcf,
                    "growth_by_rate": growth_by_rate,
                    "fcf_year10_base_scenario": fcf_year10_base,
                    "historical_fcf_decline_years": fcf_decline_years,
                    "years_available": n,
                }

            # Confidence Score (0-100): a REAL measure of how volatile/
            # predictable this business's FCF and ROIC actually are — not
            # how good the business is (that's the Business Quality Score).
            # A capex-supercycle company can be an excellent business with
            # LOW confidence in the near-term projection; a mature, stable
            # compounder can have a mediocre Quality Score but HIGH
            # confidence. Feeds the probability weights below: a low-
            # confidence company gets a wider bear/bull spread instead of
            # pretending the base case is as reliable as a predictable one.
            fcf_cv = _coefficient_of_variation(fcf_trend)
            confidence_score = _confidence_score(fcf_cv, roic_trend, n)
            if confidence_score >= 80:
                prob_weights = (0.15, 0.70, 0.15)
            elif confidence_score >= 60:
                prob_weights = (0.20, 0.60, 0.20)
            elif confidence_score >= 40:
                prob_weights = (0.25, 0.50, 0.25)
            else:
                prob_weights = (0.30, 0.40, 0.30)
            expected_value_per_share = round(
                scenarios["pessimistic"]["intrinsic_value_per_share"] * prob_weights[0]
                + scenarios["base"]["intrinsic_value_per_share"] * prob_weights[1]
                + scenarios["optimistic"]["intrinsic_value_per_share"] * prob_weights[2],
                2,
            )

            # ── Value drivers ("why $X and not $Y") — real counterfactual
            # DCFs, each changing ONE assumption at a time and holding
            # everything else at the base scenario's real values. The delta
            # vs. the actual base value is a real, computed answer to "what
            # is pulling the value up or down," not a narrative guess.
            base_value = base_scenario["intrinsic_value_per_share"]

            g1_no_moat = min(base_historical_growth, 0.25)
            no_moat_result = _run_dcf(base_fcf, g1_no_moat, base_discount_rate, terminal_growth)
            no_moat_equity = no_moat_result["enterprise_value"] - total_debt + cash_latest
            moat_impact = round(base_value - no_moat_equity / projected_shares, 2)

            base_ev = _run_dcf(base_fcf, base_g1_fcf, base_discount_rate, terminal_growth)["enterprise_value"]
            no_buyback_equity = base_ev - total_debt + cash_latest
            buyback_impact = round(base_value - no_buyback_equity / shares_out, 2)

            lower_wacc_result = _run_dcf(base_fcf, base_g1_fcf, max(base_discount_rate - 0.01, 0.01), terminal_growth)
            lower_wacc_equity = lower_wacc_result["enterprise_value"] - total_debt + cash_latest
            wacc_impact_per_1pp = round(lower_wacc_equity / projected_shares - base_value, 2)

            latest_fcf_raw = fcf_valid[-1] if fcf_valid else None
            if latest_fcf_raw:
                raw_margin_result = _run_dcf(latest_fcf_raw, base_g1_fcf, base_discount_rate, terminal_growth)
                raw_margin_equity = raw_margin_result["enterprise_value"] - total_debt + cash_latest
                margin_normalization_impact = round(base_value - raw_margin_equity / projected_shares, 2)
            else:
                margin_normalization_impact = None

            value_drivers = {
                "moat_impact_per_share": moat_impact,
                "buyback_impact_per_share": buyback_impact,
                "wacc_impact_per_1pp_lower_per_share": wacc_impact_per_1pp,
                "margin_normalization_impact_per_share": margin_normalization_impact,
            }

            # ── Sensitivity heatmap — WACC (rows) x FCF growth (columns),
            # both centered on the real base-case values, real _run_dcf calls
            # for every cell (no interpolation/estimation).
            wacc_rows = [round(base_discount_rate - 0.01, 4), round(base_discount_rate, 4), round(base_discount_rate + 0.01, 4)]
            growth_cols = [
                max(base_g1_fcf - 0.04, 0.0), max(base_g1_fcf - 0.02, 0.0),
                base_g1_fcf, base_g1_fcf + 0.02,
            ]
            sensitivity_matrix = {
                "wacc_rows_pct": [round(r * 100, 1) for r in wacc_rows],
                "growth_cols_pct": [round(g * 100, 1) for g in growth_cols],
                "values": [
                    [
                        round((_run_dcf(base_fcf, g, r, terminal_growth)["enterprise_value"] - total_debt + cash_latest) / projected_shares, 2)
                        for g in growth_cols
                    ]
                    for r in wacc_rows
                ],
            }

            # ── Driver-based DCF (Revenue -> Operating Margin -> EBIT ->
            # NOPAT -> Reinvestment -> FCF) — Fase 1, Incremento 2 of the
            # valuation-engine redesign (see
            # /Users/diegoarria/.claude/plans/stateful-painting-flurry.md).
            # Computed IN ADDITION to (never replacing) the FCF-fade model
            # above: the existing scenarios/sensitivity/reverse-DCF/scores
            # keep using the proven model above completely untouched. This
            # is surfaced as a second, more granular figure the frontend
            # can start showing once reviewed — a failure here must never
            # affect the primary valuation, hence the broad guard.
            driver_based_valuation = None
            if (
                operating_margin_anchor is not None and reinvestment_rate_anchor is not None
                and avg_roic is not None and avg_roic > 0
            ):
                try:
                    driver_result = project_driver_based_dcf(
                        revenue_0=latest_rev,
                        revenue_growth_1=driver_based_base_g1,
                        terminal_growth=terminal_growth,
                        operating_margin_anchor_pct=operating_margin_anchor,
                        terminal_operating_margin_pct=operating_margin_anchor,
                        tax_rate=tax_rate,
                        reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                        terminal_roic_pct=avg_roic / 100,
                        discount_rate=base_discount_rate,
                        net_cash=net_cash,
                        shares_out=projected_shares,
                        high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    )
                    driver_based_valuation = {
                        "value_per_share": driver_result.value_per_share,
                        "enterprise_value": driver_result.enterprise_value,
                        "assumptions": driver_result.assumptions,
                        "yearly": [asdict(row) for row in driver_result.yearly],
                    }
                except (UnstableGordonGrowthError, ValueError) as e:
                    logger.info("get_fundamental_analysis(%s): driver-based DCF not computable: %s", ticker, e)

            # ── Driver-based scenarios + sensitivity matrix — Fase 1.5,
            # Incremento 4. Same shadow-mode discipline as
            # driver_based_valuation above (computed IN ADDITION to, never
            # replacing, the legacy scenarios/sensitivity_matrix): the exact
            # same FCF_DCF_SCENARIOS multipliers/caps and the exact same
            # WACC-rows x growth-cols grid, but every run is a real
            # project_driver_based_dcf call instead of legacy _run_dcf. This
            # is what the validation harness (Incremento 6) compares against
            # the legacy numbers above before the production flip
            # (Incremento 7) — a failure here must never affect the primary
            # valuation, hence the broad guard.
            driver_based_scenarios = None
            driver_based_sensitivity_matrix = None
            driver_based_value_drivers = None
            if (
                operating_margin_anchor is not None and reinvestment_rate_anchor is not None
                and avg_roic is not None and avg_roic > 0
            ):
                try:
                    driver_based_scenarios = {}
                    for name, assumptions in FCF_DCF_SCENARIOS.items():
                        mult = assumptions["growth_multiplier"]
                        dr = base_discount_rate + assumptions["discount_rate_delta_pct"] / 100
                        rev_cap = assumptions["revenue_growth_cap_pct"] / 100
                        g1_rev = min(driver_based_g1_rev_raw * mult, rev_cap)
                        scenario_result = project_driver_based_dcf(
                            revenue_0=latest_rev,
                            revenue_growth_1=g1_rev,
                            terminal_growth=terminal_growth,
                            operating_margin_anchor_pct=operating_margin_anchor,
                            terminal_operating_margin_pct=operating_margin_anchor,
                            tax_rate=tax_rate,
                            reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                            terminal_roic_pct=avg_roic / 100,
                            discount_rate=dr,
                            net_cash=net_cash,
                            shares_out=projected_shares,
                            high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                        )
                        driver_based_scenarios[name] = {
                            "revenue_growth_pct": round(g1_rev * 100, 1),
                            "discount_rate_pct": round(dr * 100, 1),
                            "intrinsic_value_per_share": scenario_result.value_per_share,
                            "revenue_year1": scenario_result.yearly[0].revenue,
                            "revenue_year10": scenario_result.yearly[-1].revenue,
                            "fcf_year1": scenario_result.yearly[0].fcf,
                            "fcf_year10": scenario_result.yearly[-1].fcf,
                        }

                    base_g1_rev = driver_based_scenarios["base"]["revenue_growth_pct"] / 100
                    db_wacc_rows = [
                        round(base_discount_rate - 0.01, 4), round(base_discount_rate, 4), round(base_discount_rate + 0.01, 4),
                    ]
                    db_growth_cols = [
                        max(base_g1_rev - 0.04, 0.0), max(base_g1_rev - 0.02, 0.0),
                        base_g1_rev, base_g1_rev + 0.02,
                    ]
                    driver_based_sensitivity_matrix = {
                        "wacc_rows_pct": [round(r * 100, 1) for r in db_wacc_rows],
                        "growth_cols_pct": [round(g * 100, 1) for g in db_growth_cols],
                        "values": [
                            [
                                project_driver_based_dcf(
                                    revenue_0=latest_rev,
                                    revenue_growth_1=g,
                                    terminal_growth=terminal_growth,
                                    operating_margin_anchor_pct=operating_margin_anchor,
                                    terminal_operating_margin_pct=operating_margin_anchor,
                                    tax_rate=tax_rate,
                                    reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                                    terminal_roic_pct=avg_roic / 100,
                                    discount_rate=r,
                                    net_cash=net_cash,
                                    shares_out=projected_shares,
                                    high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                                ).value_per_share
                                for g in db_growth_cols
                            ]
                            for r in db_wacc_rows
                        ],
                    }

                    # ── Value drivers ("why $X and not $Y") — Fase 1.5,
                    # Incremento 5. Same four real counterfactual DCFs as the
                    # legacy value_drivers above, each changing ONE
                    # assumption at a time and holding everything else at
                    # the base scenario's real values — but every run is now
                    # project_driver_based_dcf, and the shape adaptation the
                    # plan flagged: the legacy version reads
                    # dcf_result["fcf_path"] (a plain list); the driver-based
                    # result exposes `yearly: list[YearlyDriverRow]`
                    # instead, so "the base value" here is
                    # driver_based_scenarios["base"] rather than a
                    # re-derived local, and every counterfactual reads
                    # `.value_per_share` directly instead of manually adding
                    # back debt/cash (project_driver_based_dcf already does
                    # that internally when given net_cash + shares_out).
                    db_base_value = driver_based_scenarios["base"]["intrinsic_value_per_share"]

                    g1_no_moat = min(base_historical_growth, 0.25)
                    no_moat_result = project_driver_based_dcf(
                        revenue_0=latest_rev, revenue_growth_1=g1_no_moat, terminal_growth=terminal_growth,
                        operating_margin_anchor_pct=operating_margin_anchor, terminal_operating_margin_pct=operating_margin_anchor,
                        tax_rate=tax_rate, reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                        terminal_roic_pct=avg_roic / 100, discount_rate=base_discount_rate,
                        net_cash=net_cash, shares_out=projected_shares, high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    )
                    db_moat_impact = round(db_base_value - no_moat_result.value_per_share, 2)

                    # Buyback impact: today's STATIC share count instead of
                    # the buyback-projected average — same real counterfactual
                    # question as the legacy driver, same base growth/margin/
                    # reinvestment/WACC otherwise.
                    no_buyback_result = project_driver_based_dcf(
                        revenue_0=latest_rev, revenue_growth_1=base_g1_rev, terminal_growth=terminal_growth,
                        operating_margin_anchor_pct=operating_margin_anchor, terminal_operating_margin_pct=operating_margin_anchor,
                        tax_rate=tax_rate, reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                        terminal_roic_pct=avg_roic / 100, discount_rate=base_discount_rate,
                        net_cash=net_cash, shares_out=shares_out, high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    )
                    db_buyback_impact = round(db_base_value - no_buyback_result.value_per_share, 2)

                    lower_wacc_result = project_driver_based_dcf(
                        revenue_0=latest_rev, revenue_growth_1=base_g1_rev, terminal_growth=terminal_growth,
                        operating_margin_anchor_pct=operating_margin_anchor, terminal_operating_margin_pct=operating_margin_anchor,
                        tax_rate=tax_rate, reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                        terminal_roic_pct=avg_roic / 100, discount_rate=max(base_discount_rate - 0.01, 0.01),
                        net_cash=net_cash, shares_out=projected_shares, high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                    )
                    db_wacc_impact_per_1pp = round(lower_wacc_result.value_per_share - db_base_value, 2)

                    # Margin-normalization impact: the analog of the legacy
                    # driver's "raw last-year FCF vs. recency-weighted
                    # normalized FCF" is "raw last-year operating margin vs.
                    # the recency-weighted operating_margin_anchor" — same
                    # question (what does normalizing actually buy you),
                    # same lever this model actually has.
                    latest_om_raw = next((v for v in reversed(operating_margin_trend) if v is not None), None)
                    if latest_om_raw is not None:
                        raw_margin_result = project_driver_based_dcf(
                            revenue_0=latest_rev, revenue_growth_1=base_g1_rev, terminal_growth=terminal_growth,
                            operating_margin_anchor_pct=latest_om_raw / 100, terminal_operating_margin_pct=latest_om_raw / 100,
                            tax_rate=tax_rate, reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                            terminal_roic_pct=avg_roic / 100, discount_rate=base_discount_rate,
                            net_cash=net_cash, shares_out=projected_shares, high_growth_years=_DEFAULT_HIGH_GROWTH_YEARS,
                        )
                        db_margin_normalization_impact = round(db_base_value - raw_margin_result.value_per_share, 2)
                    else:
                        db_margin_normalization_impact = None

                    driver_based_value_drivers = {
                        "moat_impact_per_share": db_moat_impact,
                        "buyback_impact_per_share": db_buyback_impact,
                        "wacc_impact_per_1pp_lower_per_share": db_wacc_impact_per_1pp,
                        "margin_normalization_impact_per_share": db_margin_normalization_impact,
                    }
                except (UnstableGordonGrowthError, ValueError) as e:
                    logger.info("get_fundamental_analysis(%s): driver-based scenarios not computable: %s", ticker, e)
                    driver_based_scenarios = None
                    driver_based_sensitivity_matrix = None
                    driver_based_value_drivers = None

            # ── Relative Valuation + Historical Valuation + Industry
            # Benchmarks. Peer matching needs a sector/industry string that
            # exact-matches UNIVERSE's own GICS taxonomy — Finnhub's
            # `sector` (finnhubIndustry, e.g. "Consumer Cyclical") uses a
            # DIFFERENT taxonomy from UNIVERSE's GICS ("Consumer
            # Discretionary"), so passing it straight through silently
            # zeroed out peer matching for the whole mismatched-taxonomy
            # population (confirmed live 2026-10-03 for RIVN, and the
            # CPRT gap referenced elsewhere in this codebase). When this
            # ticker is itself one of UNIVERSE's ~927 members, its REAL
            # sector+industry from there is used instead — same taxonomy
            # as `_find_peers` compares against, by construction. Falls
            # back to the Finnhub string unchanged for anything outside
            # UNIVERSE (smaller/foreign tickers), exactly as before.
            #
            # Callers that already recompute these with their OWN
            # UNIVERSE-sourced sector/industry (screener.py,
            # undervalued_screener_service.py) pass
            # `_compute_peer_dependent_data=False` here to avoid paying for
            # this weaker version too. Broad except: these are an
            # enrichment (they feed the exit multiple anchor — decision #1
            # — and display), never allowed to break the primary DCF result.
            #
            # Incremento 12 — Consensus Engine (the archetype-weighted blend
            # of Conservative DCF/Professional DCF/Relative/Historical that
            # used to be shown as "5 methods") is retired: the Nuvos AI Fair
            # Value Engine's Bear/Base/Bull IS the single number shown to
            # users now (Incremento 11 — THE FLIP).
            # 2026-12-04: extracted to the shared module-level
            # `_compute_relative_historical_industry_enrichment` (see its
            # own docstring) so the GQV-only fallback further below (the
            # path a negative-FCF-margin ticker like INTC actually takes)
            # can compute the exact same enrichment instead of silently
            # staying None forever for that whole population.
            relative_valuation, historical_valuation, industry_benchmarks = _compute_relative_historical_industry_enrichment(
                ticker, price, shares_out, income, cashflow, balance, fcf_valid,
                sector, total_debt, cash_latest, latest_rev, n, _compute_peer_dependent_data,
            )

            # ── Nuvos AI Fair Value Engine — Incremento 6 (see
            # /Users/diegoarria/.claude/plans/stateful-painting-flurry.md).
            # The convergence point: one engine, three named scenarios
            # (Bear/Base/Bull), each with its own exit-multiple terminal
            # value (Incremento 2) derived from real anchors (Incremento 1,
            # fed by relative_valuation/historical_valuation/
            # industry_benchmarks above), and its own growth/margin/ROIC
            # assumptions blended by the Assumptions Engine (Incremento 4)
            # across BEAR_BASE_BULL's deltas (Incremento 5). Computed IN
            # ADDITION to driver_based_scenarios above — shadow mode, same
            # broad guard, until the validation gate (Incremento 8) clears
            # and the flip (Incremento 11) happens.
            nuvos_fair_value = None
            if (
                operating_margin_anchor is not None and reinvestment_rate_anchor is not None
                and avg_roic is not None and avg_roic > 0
            ):
                try:
                    from app.services.valuation.exit_multiple_engine import select_exit_metric, derive_exit_multiple, derive_exit_multiple_ladder
                    from app.services.valuation.assumptions_engine import compute_weighted_assumption
                    from app.services.quality.industry_engine import classify_industry
                    from app.services.analyst_estimates_service import get_analyst_estimates

                    analyst_estimates = None
                    try:
                        analyst_estimates = get_analyst_estimates(ticker)
                    except Exception as e:
                        logger.info("get_fundamental_analysis(%s): analyst estimates not computable: %s", ticker, e)

                    # Recomputed locally rather than reusing the peer-
                    # dependent block's _latest_ebitda/_latest_fcf above —
                    # those are only defined when _compute_peer_dependent_
                    # data=True, and this block must work either way.
                    _nuvos_latest_income_row = income[-1] if income else {}
                    _nuvos_own_ebitda = _num(_nuvos_latest_income_row.get("EBITDA"))
                    _nuvos_own_ebit = _num(_nuvos_latest_income_row.get("Operating Income"))
                    _nuvos_own_fcf = fcf_valid[-1] if fcf_valid else None
                    _nuvos_own_net_income = ni_valid[-1] if ni_valid else None

                    exit_category = classify_industry(sector, None)
                    exit_metric = select_exit_metric(exit_category)

                    growth_assumption = compute_weighted_assumption(
                        dimension="revenue_growth_1",
                        historical_value_pct=base_historical_growth * 100,
                        industry_value_pct=(industry_benchmarks or {}).get("median_revenue_cagr_pct"),
                        wall_street_value_pct=analyst_estimates.revenue_growth_next_year_pct if analyst_estimates else None,
                        business_quality_value_pct=growth_engine_result.quality_adjusted_growth_pct * 100,
                    )
                    # 2026-12-25, SPOT real-world audit — operating_margin_anchor
                    # is a recency-weighted average across ALL available years,
                    # so a company with a genuine, recent, structural margin
                    # inflection (SPOT: -5.6% in 2022 -> +12.8% in 2025, driven
                    # by 2023's cost restructuring, not a cyclical blip) still
                    # gets its terminal margin dragged down by its own loss
                    # years years after they stopped being representative —
                    # unlike revenue_growth_1 above, which already has a real
                    # forward counterweight (wall_street + business_quality).
                    # Fix: when growth_engine_deterioration's own operating_margin
                    # factor (first-half-of-history vs. second-half-of-history,
                    # >=4 real years, already computed at the top of this
                    # function, zero new fetching) independently confirms a REAL
                    # structural improvement — not a single noisy year — feed the
                    # latest actual reported margin in as this dimension's
                    # business_quality signal, exactly the role business_quality
                    # already plays for growth. No signal, no override: a company
                    # without a confirmed "mejorando" direction gets business_
                    # quality_value_pct=None here, same as before this fix.
                    _om_deterioration_factor = next(
                        (f for f in growth_engine_deterioration.factors if f.name == "operating_margin"), None
                    )
                    _latest_om_raw = next((v for v in reversed(operating_margin_trend) if v is not None), None)
                    margin_business_quality_pct = (
                        _latest_om_raw
                        if _om_deterioration_factor is not None
                        and _om_deterioration_factor.direction == "mejorando"
                        and _latest_om_raw is not None
                        else None
                    )
                    margin_assumption = compute_weighted_assumption(
                        dimension="terminal_operating_margin",
                        historical_value_pct=operating_margin_anchor * 100,
                        industry_value_pct=(industry_benchmarks or {}).get("median_operating_margin_pct"),
                        wall_street_value_pct=None,
                        business_quality_value_pct=margin_business_quality_pct,
                        business_quality_reason=(
                            f"Margen operativo en mejora estructural real (primera mitad del historial vs. "
                            f"segunda mitad: {_om_deterioration_factor.change_pct:+.1f}%) — se usa el margen "
                            f"real del último año reportado ({_latest_om_raw:.1f}%) en vez de solo el promedio "
                            "histórico ponderado, que todavía arrastra años que ya no representan el negocio."
                            if margin_business_quality_pct is not None else None
                        ),
                    )
                    roic_assumption = compute_weighted_assumption(
                        dimension="terminal_roic",
                        historical_value_pct=avg_roic,
                        industry_value_pct=(industry_benchmarks or {}).get("median_roic_pct"),
                        wall_street_value_pct=None,
                        business_quality_value_pct=None,
                    )

                    blended_growth_pct = growth_assumption.blended_value_pct if growth_assumption.blended_value_pct is not None else base_historical_growth * 100
                    blended_margin_pct = margin_assumption.blended_value_pct if margin_assumption.blended_value_pct is not None else operating_margin_anchor * 100
                    blended_roic_pct = roic_assumption.blended_value_pct if roic_assumption.blended_value_pct is not None else avg_roic

                    exit_multiple_result = derive_exit_multiple(
                        metric=exit_metric,
                        own_historical_ev_ebitda=(historical_valuation or {}).get("historical_median_ev_ebitda"),
                        own_historical_ev_fcf=None,
                        peer_median_ev_ebitda=(relative_valuation or {}).get("peer_median_ev_ebitda"),
                        peer_median_ev_fcf=(relative_valuation or {}).get("peer_median_ev_fcf"),
                        own_ebitda=_nuvos_own_ebitda,
                        own_ebit=_nuvos_own_ebit,
                        own_revenue=latest_rev,
                        own_fcf=_nuvos_own_fcf,
                        expected_eps_growth_pct=analyst_estimates.eps_growth_next_year_pct if analyst_estimates else None,
                        roic_pct=avg_roic,
                        cost_of_capital_pct=base_discount_rate * 100,
                        fcf_margin_pct=round(avg_fcf_margin * 100, 1),
                        net_debt_to_ebitda=round((total_debt - cash_latest) / _nuvos_own_ebitda, 2) if _nuvos_own_ebitda else None,
                        interest_coverage=None,
                        dividend_yield_pct=None,
                        moat_score=None,
                        management_score=None,
                    )
                    exit_multiple_ladder = derive_exit_multiple_ladder(
                        metric=exit_metric,
                        own_historical_ev_ebitda=(historical_valuation or {}).get("historical_median_ev_ebitda"),
                        own_historical_ev_fcf=None,
                        peer_median_ev_ebitda=(relative_valuation or {}).get("peer_median_ev_ebitda"),
                        peer_median_ev_fcf=(relative_valuation or {}).get("peer_median_ev_fcf"),
                        own_ebitda=_nuvos_own_ebitda,
                        own_ebit=_nuvos_own_ebit,
                        own_revenue=latest_rev,
                        own_fcf=_nuvos_own_fcf,
                    )
                    revenue_cagr_windows = compute_cagr_windows(revenue_trend)

                    # Nuvos Fair Value Engine V2, Phase 1 — a SECOND, refined
                    # moat-score recompute using the real industry medians
                    # (industry_benchmarks, only available here — the earlier
                    # growth_engine_moat at the top of this function was
                    # computed with industry_median_roic_pct=None because
                    # compute_industry_benchmarks hadn't run yet at that
                    # point). ROIC premium + margin premium are 60% of
                    # moat_score's weight, so growth_engine_moat alone would
                    # starve Moat Duration of its two heaviest inputs.
                    # Deliberately scoped ONLY to this DCF/duration wiring —
                    # growth_engine_moat (the weak version) still feeds
                    # compute_nuvos_fair_value's GQV path unchanged above, to
                    # avoid regression risk in that already-tested behavior.
                    moat_duration_result: Optional[MoatDurationResult] = None
                    try:
                        _moat_refined = compute_moat_score(
                            avg_roic_pct=avg_roic, roic_trend=roic_trend,
                            avg_operating_margin_pct=operating_margin_anchor * 100 if operating_margin_anchor is not None else None,
                            operating_margin_trend=operating_margin_trend,
                            gross_margin_latest_pct=gross_margin_latest,
                            industry_median_roic_pct=(industry_benchmarks or {}).get("median_roic_pct"),
                            industry_median_operating_margin_pct=(industry_benchmarks or {}).get("median_operating_margin_pct"),
                        )
                        moat_duration_result = estimate_moat_duration(
                            moat_result=_moat_refined,
                            deterioration=growth_engine_deterioration,
                            years_of_real_roic_history=sum(1 for v in roic_trend if v is not None),
                        )
                    except Exception as e:
                        logger.info("get_fundamental_analysis(%s): moat duration not computable: %s", ticker, e)

                    nuvos_scenarios = {}
                    for name, deltas in BEAR_BASE_BULL.items():
                        growth_cap_pct = bear_base_bull_growth_cap_pct(business_quality_score, name)
                        g1 = clamp((blended_growth_pct + deltas["growth_delta_pp"]) / 100, -0.5, growth_cap_pct / 100)
                        margin_start = max((blended_margin_pct + deltas["operating_margin_start_delta_pp"]) / 100, 0.0)
                        margin_terminal = max((blended_margin_pct + deltas["operating_margin_terminal_delta_pp"]) / 100, 0.0)
                        dr = max(base_discount_rate + deltas["discount_rate_delta_pct"] / 100, 0.04)
                        scenario_exit_multiple = exit_multiple_result.exit_multiple * (1 + deltas["exit_multiple_delta_fraction"])

                        scenario_result = project_driver_based_dcf(
                            revenue_0=latest_rev,
                            revenue_growth_1=g1,
                            terminal_growth=terminal_growth,
                            operating_margin_anchor_pct=margin_start,
                            terminal_operating_margin_pct=margin_terminal,
                            tax_rate=tax_rate,
                            reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                            terminal_roic_pct=max(blended_roic_pct, 0.5) / 100,
                            discount_rate=dr,
                            net_cash=net_cash,
                            shares_out=projected_shares,
                            high_growth_years=high_growth_years_for_scenario(moat_duration_result, name),
                            exit_multiple=scenario_exit_multiple,
                            exit_metric=exit_metric,
                        )
                        year1_fcf = scenario_result.yearly[0].fcf if scenario_result.yearly else None
                        nuvos_scenarios[name] = {
                            "fair_value_per_share": scenario_result.value_per_share,
                            "assumptions": scenario_result.assumptions,
                            "yearly": [asdict(row) for row in scenario_result.yearly],
                            "pv_of_fcf_sum": scenario_result.pv_of_fcf_sum,
                            "terminal_value": scenario_result.terminal_value,
                            "pv_of_terminal_value": scenario_result.pv_of_terminal_value,
                            "enterprise_value": scenario_result.enterprise_value,
                            "equity_value": scenario_result.equity_value,
                            # FCF Conversion = Year-1 FCF / latest real Net Income — how much of
                            # accounting earnings this scenario's projection actually converts to
                            # cash. None when latest_net_income isn't a real positive number, never
                            # a fabricated ratio off a non-comparable base.
                            "fcf_conversion_pct": (
                                round(year1_fcf / _nuvos_own_net_income * 100, 1)
                                if year1_fcf is not None and _nuvos_own_net_income and _nuvos_own_net_income > 0
                                else None
                            ),
                        }

                    price_implied_scenario = None
                    if price:
                        real_values = {k: v["fair_value_per_share"] for k, v in nuvos_scenarios.items() if v["fair_value_per_share"] is not None}
                        if real_values:
                            price_implied_scenario = min(real_values.items(), key=lambda kv: abs(kv[1] - price))[0]

                    # ── Sensitivity matrix — Nuvos AI Fair Value Engine
                    # redesign, Incremento 15. WACC x exit multiple, not WACC
                    # x growth: this engine's terminal value comes from a real
                    # exit multiple (Incremento 2), so growth alone would miss
                    # the actual lever driving the number. The 5 multiple
                    # columns use the SAME exit_multiple_delta_fraction spread
                    # BEAR_BASE_BULL already applies (-25/-15/0/+15/+25%) —
                    # the 3 middle columns ARE Bear/Base/Bull's own multiple,
                    # so this heatmap and the scenario panel tell one story,
                    # not two. Base-case growth/margin/ROIC held fixed (only
                    # WACC and the multiple vary) — same "one lever at a time"
                    # discipline as value_drivers/driver_based_sensitivity_matrix
                    # above. Own try/except: a failure here must never cost
                    # the 3 real scenarios already computed above.
                    nuvos_sensitivity_matrix = None
                    try:
                        nuvos_wacc_rows = [
                            round(base_discount_rate - 0.01, 4), round(base_discount_rate, 4), round(base_discount_rate + 0.01, 4),
                        ]
                        nuvos_multiple_cols = [
                            round(exit_multiple_result.exit_multiple * (1 + f), 2)
                            for f in (-0.25, -0.15, 0.0, 0.15, 0.25)
                        ]
                        base_g1 = clamp(blended_growth_pct / 100, -0.5, bear_base_bull_growth_cap_pct(None, "base") / 100)
                        base_margin = max(blended_margin_pct / 100, 0.0)
                        nuvos_sensitivity_matrix = {
                            "wacc_rows_pct": [round(r * 100, 1) for r in nuvos_wacc_rows],
                            "multiple_cols": nuvos_multiple_cols,
                            "exit_metric": exit_metric,
                            "values": [
                                [
                                    project_driver_based_dcf(
                                        revenue_0=latest_rev,
                                        revenue_growth_1=base_g1,
                                        terminal_growth=terminal_growth,
                                        operating_margin_anchor_pct=base_margin,
                                        terminal_operating_margin_pct=base_margin,
                                        tax_rate=tax_rate,
                                        reinvestment_rate_anchor_pct=reinvestment_rate_anchor,
                                        terminal_roic_pct=max(blended_roic_pct, 0.5) / 100,
                                        discount_rate=r,
                                        net_cash=net_cash,
                                        shares_out=projected_shares,
                                        high_growth_years=high_growth_years_for_scenario(moat_duration_result, "base"),
                                        exit_multiple=m,
                                        exit_metric=exit_metric,
                                    ).value_per_share
                                    for m in nuvos_multiple_cols
                                ]
                                for r in nuvos_wacc_rows
                            ],
                        }
                    except (UnstableGordonGrowthError, ValueError) as e:
                        logger.info("get_fundamental_analysis(%s): nuvos sensitivity matrix not computable: %s", ticker, e)

                    nuvos_fair_value = {
                        "scenarios": nuvos_scenarios,
                        "exit_metric": exit_metric,
                        "exit_multiple_anchor_source": exit_multiple_result.anchor_source,
                        "exit_multiple_ladder": exit_multiple_ladder,
                        "price_implied_scenario": price_implied_scenario,
                        "growth_factors": [asdict(f) for f in growth_assumption.factors],
                        "operating_margin_factors": [asdict(f) for f in margin_assumption.factors],
                        "terminal_roic_factors": [asdict(f) for f in roic_assumption.factors],
                        "sensitivity_matrix": nuvos_sensitivity_matrix,
                        # Phase 1 (2026-08-12) — the real, evidence-derived
                        # duration bucket that now drives high_growth_years
                        # above, surfaced so the UI/user can see WHY a
                        # company got more or fewer high-growth years than
                        # the old flat default.
                        "moat_duration": asdict(moat_duration_result) if moat_duration_result else None,
                        # Reference bands for the "Modelo Completo" business-projection
                        # tab — real windows only (None when < window+1 years of history),
                        # never a fabricated CAGR off a partial series.
                        "revenue_cagr_3y_pct": revenue_cagr_windows.get("3y"),
                        "revenue_cagr_5y_pct": revenue_cagr_windows.get("5y"),
                        "wall_street_revenue_growth_next_year_pct": analyst_estimates.revenue_growth_next_year_pct if analyst_estimates else None,
                        "wall_street_eps_growth_next_year_pct": analyst_estimates.eps_growth_next_year_pct if analyst_estimates else None,
                    }
                except (UnstableGordonGrowthError, ValueError) as e:
                    logger.info("get_fundamental_analysis(%s): nuvos_fair_value not computable: %s", ticker, e)

            dcf = {
                "base_fcf": round(base_fcf, 0),
                "avg_fcf_margin_pct": round(avg_fcf_margin * 100, 1),
                "base_revenue": round(latest_rev, 0) if latest_rev else None,
                "sector": sector,
                "base_discount_rate_pct": round(base_discount_rate * 100, 2),
                "wacc_details": wacc_details,
                "scenario_config_version": SCENARIO_CONFIG_VERSION,
                "terminal_growth_pct": round(terminal_growth * 100, 2),
                "projection_years": _PROJECTION_YEARS,
                "total_debt": round(total_debt, 0),
                "cash": round(cash_latest, 0),
                "shares_outstanding": round(shares_out, 0),
                "projected_shares_outstanding": round(projected_shares, 0),
                "buyback_rate_pct": round(buyback_rate * 100, 1),
                "operating_margin_anchor_reliable": operating_margin_anchor_reliable,
                "operating_margin_anchor_warning": operating_margin_anchor_warning,
                "current_price": price,
                "scenarios": scenarios,
                "fair_value_range": combine_fair_value_range(nuvos_fair_value, _fair_value_range(scenarios)),
                "relative_valuation": relative_valuation,
                "historical_valuation": historical_valuation,
                "industry_benchmarks": industry_benchmarks,
                "nuvos_fair_value": nuvos_fair_value,
                "margin_of_safety_pct": margin_of_safety,
                "sensitivity": sensitivity,
                "implied_growth_pct": implied_growth_pct,
                "reverse_dcf_sanity_check": reverse_dcf_sanity_check,
                "market_expectations": market_expectations,
                "expectations_investing": expectations_investing,
                "confidence_score": confidence_score,
                "fcf_volatility_cv": round(fcf_cv, 2) if fcf_cv is not None else None,
                "probability_weights": {"pessimistic": prob_weights[0], "base": prob_weights[1], "optimistic": prob_weights[2]},
                "expected_value_per_share": expected_value_per_share,
                "value_drivers": value_drivers,
                "sensitivity_matrix": sensitivity_matrix,
                "yearly_detail": yearly_detail,
                "pv_of_fcf_sum": round(base_run_detail["pv_of_fcf_sum"], 0),
                "pv_of_terminal_value": round(base_run_detail["pv_of_terminal_value"], 0),
                "enterprise_value": round(base_run_detail["enterprise_value"], 0),
                "growth_buildup": {
                    "historical_growth_pct": round(base_historical_growth * 100, 1),
                    "moat_adjustment_pct": round(moat_adjustment * 100, 1),
                    "avg_roic_pct": round(avg_roic, 1) if avg_roic is not None else None,
                    "quality_adjusted_growth_pct": round(g1_rev_raw * 100, 1),
                    "buyback_rate_pct": round(buyback_rate * 100, 1),
                    "fcf_per_share_cagr_pct": fcf_per_share_cagr,
                },
                "driver_based_valuation": driver_based_valuation,
                "driver_based_scenarios": driver_based_scenarios,
                "driver_based_sensitivity_matrix": driver_based_sensitivity_matrix,
                "driver_based_value_drivers": driver_based_value_drivers,
                "growth_engine": {
                    "historical_growth_pct": growth_engine_result.historical_growth_pct,
                    "quality_adjusted_growth_pct": round(growth_engine_result.quality_adjusted_growth_pct * 100, 1),
                    "total_adjustment_pct": growth_engine_result.total_adjustment_pct,
                    "factors": [asdict(f) for f in growth_engine_result.factors],
                },
            }

    # Priority 3 (methodology audit) — GQV fallback when the legacy DCF's
    # own precondition (avg_fcf_margin > 0) failed but this isn't a REIT or
    # a financial-sector company (both of those are deliberately out of
    # GQV's scope). Confirmed real case: MU/Micron, whose 5-year average FCF
    # margin sits at -3.1% because of a single severe down-cycle year
    # (-39.4%), even though 4 of its 5 years were solidly positive — the
    # DCF's simple average has no cyclical-earnings handling, but GQV's
    # earnings-state machine (see nuvos_engine/earnings_state.py) does. This
    # `dcf` dict is intentionally minimal — no legacy-DCF numbers exist to
    # populate it with — just enough structure for every downstream
    # `dcf.get(...)` call site (screener.py, undervalued_screener_service.py,
    # the frontend) to keep working unchanged.
    if dcf is None and not is_reit_sector(sector) and not is_reit_sector(_fin_industry) and not (
        _is_financial_sector(sector) and not _is_asset_light_financial_industry(_fin_industry, total_debt=total_debt, book_equity=book_value_trend[-1] if book_value_trend else None)
    ):
        # 2026-12-04 (INTC coverage gap): this is the real path a negative/
        # non-positive average-FCF-margin ticker takes — exactly the
        # population `_fallback_relative_scenarios` (company_diagnostic_
        # service.py) was built to rescue via relative_valuation, which
        # previously only ever got computed in the OTHER (positive-margin)
        # branch above and so silently stayed unavailable here forever.
        relative_valuation, historical_valuation, industry_benchmarks = _compute_relative_historical_industry_enrichment(
            ticker, price, shares_out, income, cashflow, balance, fcf_valid,
            sector, total_debt, cash_latest, latest_rev, n, _compute_peer_dependent_data,
        )
        dcf = {
            "sector": sector, "current_price": price,
            "scenarios": None, "fair_value_range": None,
            "margin_of_safety_pct": None, "confidence_score": None, "confidence_meter": None,
            "shares_outstanding": round(shares_out, 0) if shares_out else None,
            "total_debt": round(total_debt, 0), "cash": round(cash_latest, 0),
            "nuvos_fair_value": None,
            "relative_valuation": relative_valuation,
            "historical_valuation": historical_valuation,
            "industry_benchmarks": industry_benchmarks,
            "dcf_unavailable_reason": (
                "El DCF estándar no aplica (margen de FCF promedio no positivo, típicamente un negocio cíclico "
                "en un año de caída severa) — se intentó valorar de forma independiente con el motor Growth+Quality+Value."
            ),
        }
        _attach_gqv_fair_value(dcf)
        # Dual-track fair value, Priority-3 fallback call site — same logic
        # as the rich call site further below, but with fewer inputs
        # available this early (no historical/peer P/E, no confidence_meter
        # yet) since the legacy DCF never ran to compute them. This is
        # exactly the case the recovery-DCF track was built for (a real
        # capex-supercycle company like META, whose average FCF margin
        # dips negative and skips the standard DCF entirely) — without this
        # second call site, precisely the companies this feature targets
        # would never get it. See the rich call site's own comment for the
        # full rationale/plan reference.
        try:
            _gqv_fb = dcf.get("gqv_fair_value") or {}
            _fair_pe_fb = _gqv_fb.get("fair_pe") or {}
            _classification_fb = _gqv_fb.get("classification") or {}
            _earnings_state_fb = _gqv_fb.get("earnings_state") or {}
            _confidence_score_fb = _classification_fb.get("confidence")
            _revenue_per_share_fb = (
                round(revenue_trend[-1] / shares_out, 2)
                if revenue_trend and revenue_trend[-1] and shares_out else None
            )
            _fcf_per_share_fb = (
                round(fcf_trend[-1] / shares_out, 2)
                if fcf_trend and fcf_trend[-1] and shares_out else None
            )
            # sbc_latest isn't computed yet this early in the pipeline (see
            # the rich call site below, which runs after it) — owner-
            # earnings SBC adjustment simply isn't available at this
            # fallback site; compute_shadow_dual_track degrades gracefully
            # (uses raw FCF/share) when sbc_per_share is None.
            _sbc_per_share_fb = None
            _growth_pct_fb = (
                growth_engine_result.quality_adjusted_growth_pct * 100
                if growth_engine_result and growth_engine_result.quality_adjusted_growth_pct is not None else None
            )
            from app.services.valuation.fair_value_engine import sector_base_multiple as _sector_base_multiple_fb
            from app.services.valuation.shadow_dual_track_service import compute_shadow_dual_track as _compute_shadow_dual_track_fb

            shadow_result_fb = _compute_shadow_dual_track_fb(
                ticker, sector=sector, industry=_fin_industry,
                fair_pe_base_multiple=_sector_base_multiple_fb(sector),
                fair_pe_adjustments=_fair_pe_fb.get("adjustments"),
                historical_median_pe=None, classification_confidence=_confidence_score_fb,
                confidence_score=_confidence_score_fb,
                wacc_pct=round(base_discount_rate * 100, 2) if base_discount_rate is not None else None,
                revenue_per_share_today=_revenue_per_share_fb, fcf_per_share_today=_fcf_per_share_fb,
                growth_pct=_growth_pct_fb, historical_normalized_eps=_earnings_state_fb.get("normalized_eps"),
                fair_pe_band=tuple(_fair_pe_fb["band"]) if _fair_pe_fb.get("band") else None,
                production_raw_eps=eps_trend[-1] if eps_trend else None, sbc_per_share=_sbc_per_share_fb,
            )
            dcf["gqv_fair_value"]["shadow_dual_track"] = shadow_result_fb
            _blended_fb = (shadow_result_fb or {}).get("blended_fair_value")
            _scenarios_fb = dcf["gqv_fair_value"].get("scenarios") or {}
            _apply_dual_track_blend_to_scenarios(_scenarios_fb, _blended_fb)
        except Exception as e:
            logger.info("get_fundamental_analysis(%s): shadow_dual_track (fallback site) not computable: %s", ticker, e)

    # business_quality_score/financial_strength_score (and their component
    # scores: roic_score, margin_score, net_margin_score, growth_score,
    # fcf_margin_score, debt_score, interest_coverage_score) are now
    # computed earlier in this function, right after wacc_details — see
    # that block's comment for why. Reused here unchanged.

    # Payout sanity — real, from actual dividends paid vs. net income:
    # penalizes distributing more than the business earns (unsustainable),
    # rewards disciplined, sustainable capital return. Distinct from
    # financial_strength's leverage focus — this is about capital
    # allocation judgment, not balance-sheet resilience.
    payout_sanity_score = None
    latest_ni_for_payout = ni_valid[-1] if ni_valid else None
    latest_dividends_paid_mgmt = abs(_num(cashflow[-1].get("Dividends Paid")) or 0) if cashflow else 0
    if latest_ni_for_payout and latest_ni_for_payout > 0:
        payout_ratio_mgmt = latest_dividends_paid_mgmt / latest_ni_for_payout if latest_dividends_paid_mgmt else 0.0
        payout_sanity_score = _score(payout_ratio_mgmt, [(0.6, 90), (0.8, 75), (1.0, 55), (1.2, 30), (999, 10)])

    comp_scores = [s for s in [roic_score, margin_score, growth_score, debt_score] if s is not None]
    quality_score_100 = round(sum(comp_scores) / len(comp_scores)) if comp_scores else None
    quality_score_10 = round(quality_score_100 / 10, 1) if quality_score_100 is not None else None

    # ── Relative valuation (P/E, EV/EBITDA, PEG) — real, from the latest
    # reported year + current price. A "5-year historical average P/E" would
    # need historical daily prices at each fiscal year-end, which isn't
    # wired up yet — flagged as a known gap rather than faked.
    latest_income = income[-1] if income else {}
    latest_eps = _num(latest_income.get("Diluted EPS")) or _num(latest_income.get("Basic EPS"))
    latest_ebitda = _num(latest_income.get("EBITDA"))
    # Fase 2, Incremento 5 (Earnings Quality Engine): the raw SBC field has
    # been fetched into every cashflow-statement row since before this
    # project started (see financial_data_service.py) but nothing ever
    # read it until now.
    latest_cashflow_row = cashflow[-1] if cashflow else {}
    sbc_latest = _num(latest_cashflow_row.get("Stock Based Compensation"))
    market_cap = price * shares_out if price and shares_out else None
    pe_ratio = round(price / latest_eps, 1) if price and latest_eps and latest_eps > 0 else None

    # Real forward P/E (methodology audit, see /Users/diegoarria/.claude/
    # plans/cosmic-munching-crown.md) — reuses the same lightweight,
    # already-proven `_fetch_quote_light` call earnings.py relies on
    # (modules "price,summaryDetail,calendarEvents" — NOT the heavier
    # `earningsTrend` module, which has been intermittently rate-limited).
    # Best-effort: a failure here must never break the rest of this
    # function. `forward_pe_real` is None (never a fabricated number, never
    # the trailing-P/E stand-in mislabeled as forward) when the live fetch
    # doesn't return a usable value.
    forward_pe_real: Optional[float] = None
    try:
        from app.api.routes.market import _fetch_quote_light
        _quote = _fetch_quote_light(ticker)
        _fwd_pe_raw = ((_quote or {}).get("summaryDetail") or {}).get("forwardPE")
        _fwd_pe_val = _fwd_pe_raw.get("raw") if isinstance(_fwd_pe_raw, dict) else _fwd_pe_raw
        forward_pe_real = round(float(_fwd_pe_val), 1) if _fwd_pe_val else None
    except Exception as e:
        logger.debug("get_fundamental_analysis(%s): real forward P/E fetch failed: %s", ticker, e)

    ev_ebitda = (
        round((market_cap + total_debt - cash_latest) / latest_ebitda, 1)
        if market_cap and latest_ebitda and latest_ebitda > 0 else None
    )
    growth_for_peg = rev_cagr if rev_cagr is not None else ni_cagr
    peg_ratio = round(pe_ratio / growth_for_peg, 2) if pe_ratio and growth_for_peg and growth_for_peg > 0 else None

    # ── Multiple Check (Fase 9) — never trust the DCF in isolation. EV/FCF
    # and P/FCF use the latest reported year's actual FCF (not the DCF's
    # margin-normalized base), so they're an independent cross-check, not a
    # restatement of the DCF's own assumptions. Dividend Yield is real, from
    # actual dividends paid in the latest cash-flow statement.
    latest_fcf_actual = fcf_valid[-1] if fcf_valid else None
    ev_fcf = (
        round((market_cap + total_debt - cash_latest) / latest_fcf_actual, 1)
        if market_cap and latest_fcf_actual and latest_fcf_actual > 0 else None
    )
    p_fcf = (
        round(market_cap / latest_fcf_actual, 1)
        if market_cap and latest_fcf_actual and latest_fcf_actual > 0 else None
    )
    latest_dividends_paid = abs(_num(cashflow[-1].get("Dividends Paid")) or 0) if cashflow else 0
    dividend_yield_pct = (
        round(latest_dividends_paid / market_cap * 100, 2)
        if market_cap and latest_dividends_paid > 0 else None
    )

    # ── Fair Value Score (0-100) — how attractive is the PRICE, distinct from
    # how good the BUSINESS is (quality_score_100 above). Derived from the
    # DCF's margin of safety on a bounded curve, not from PE/EV-EBITDA/PEG
    # directly (those vary too much by sector/growth stage to score fairly
    # without historical/peer context this engine doesn't have yet — they're
    # shown as real supporting data instead, for Claude to interpret in
    # context, not folded into a falsely-precise score).
    fair_value_score = None
    if dcf and dcf.get("margin_of_safety_pct") is not None:
        fair_value_score = _score(-dcf["margin_of_safety_pct"], [
            (-50, 95), (-20, 85), (0, 70), (20, 55), (50, 40), (100, 25), (999, 10),
        ])

    # ── Investment Opportunity Score — kept internally for backward
    # compatibility, no longer the headline metric shown to the user (see
    # thesis_scores below, which decomposes this into 6 dimensions instead of
    # forcing a single blended number).
    investment_opportunity_score = None
    if quality_score_100 is not None and fair_value_score is not None:
        investment_opportunity_score = round(quality_score_100 * 0.6 + fair_value_score * 0.4)

    # ── Investment Thesis Scorecard — 6 real, independently-computed
    # dimensions instead of one blended "should I buy this" number. Forces
    # the user to weigh several factors at once (a business can be a 92 on
    # quality and a 58 on valuation at the same time — that's information a
    # single averaged score destroys).
    growth_score_adj = None
    buyback_component = None
    thesis_scores = None
    # `dcf.get("scenarios")` (not just `dcf`) — Priority 3's GQV-without-DCF
    # fallback path builds a minimal `dcf` dict with `scenarios: None` (no
    # legacy DCF ran, so there are no pessimistic/base/optimistic scenarios
    # for this block's thesis-scores/checklist/confidence-interval logic to
    # read). `gqv_fair_value` was already attached to that minimal dict in
    # the fallback branch above — skipping this legacy-DCF-shaped
    # post-processing doesn't touch it.
    # REITs populate `dcf["scenarios"]` (from the FFO/AFFO P/FFO engine) in a
    # deliberately minimal shape — just enough for `_primary_scenarios`/
    # `_methodology_label` to read a real "reit_ffo_affo" fair value. None of
    # the legacy-DCF machinery below (GQV, shadow dual-track, growth_buildup,
    # confidence_score, historical/relative valuation, etc.) is computed for
    # REITs, so this whole block must not run for them — it would KeyError on
    # fields like `expected_value_per_share` that only the legacy DCF/GQV
    # path sets.
    if dcf and dcf.get("scenarios") and (dcf.get("sector_model_note") or {}).get("sector_type") != "reit":
        # Confidence Meter — computed once here, generically, for whichever
        # methodology produced `dcf` (FCF DCF or Justified P/B both populate
        # the same "confidence_score"/"fair_value_range" keys).
        #
        # Fase 1.5, Incremento 18 (Confidence Engine 2.0) — the 2 signals
        # the original brief asked for and the audit found missing:
        # financial-statement quality (data_validation, computed near the
        # top of this function, previously only used to warn in the LLM
        # prompt) and management consistency (dividend-cut history +
        # reinvestment-rate stability, both already-real trends this
        # function computes for the DCF engine itself — reused here, not
        # re-derived). Both network-free, so both are always computable
        # here (unlike Methods 3/4's cross-method spread, which needs the
        # peer/historical fetches only screener.py's live path does).
        financial_statement_quality_score = compute_financial_statement_quality_score(data_validation["years_flagged"])
        dividend_consistency_score, _dividend_cuts = evaluate_dividend_consistency(dividends_paid_trend)
        reinvestment_quality_score = evaluate_reinvestment_quality(reinvestment_rate_trend)
        management_consistency_score = compute_management_consistency_score(
            dividend_consistency_score, reinvestment_quality_score,
        )
        dcf["financial_statement_quality_score"] = financial_statement_quality_score
        dcf["management_consistency_score"] = management_consistency_score
        # Real, non-narrative flags for inputs the provider genuinely didn't
        # send (as opposed to sending a real 0) — set by the debt/cash read
        # above and, for financial-sector companies, by
        # _build_financial_sector_valuation's own dividends check. Never
        # invented here; a missing flag key just means that check doesn't
        # apply to this dcf's methodology.
        dcf.setdefault("data_quality_flags", {})["debt_cash_missing"] = debt_cash_missing

        dcf["confidence_meter"] = compute_confidence_meter_v3(
            dcf.get("confidence_score"), n, dcf.get("fair_value_range") or {}, liquidity_ok=liquidity_gate.get("paso", True),
            business_quality_score=business_quality_score, financial_strength_score=financial_strength_score,
            financial_statement_quality_score=financial_statement_quality_score,
            management_consistency_score=management_consistency_score,
        )
        # Phase 3 (2026-08-13) — decomposes the same inputs above into
        # separate Data/Valuation/Business-Quality confidence buckets
        # instead of one blended score; see confidence_engine.py's
        # compute_uncertainty_profile docstring. Purely additive — does
        # not change confidence_meter's own score/label/stars.
        dcf["uncertainty_profile"] = asdict(compute_uncertainty_profile(
            predictability_score=dcf.get("confidence_score"), years_available=n,
            fair_value_range=dcf.get("fair_value_range") or {},
            business_quality_score=business_quality_score,
            financial_statement_quality_score=financial_statement_quality_score,
        ))

        # Nuvos Fair Value Engine (Growth + Quality + Value) — see
        # _attach_gqv_fair_value's own docstring above. Rich call site: every
        # extra signal this later part of the pipeline has by now (peer/
        # historical P/E, dividend yield, forward consensus, financial-
        # statement quality) is passed through. Guarded: the Priority 3
        # fallback branch above already attached `gqv_fair_value` onto its
        # own minimal `dcf` dict (no legacy DCF numbers exist to enrich this
        # call with in that case) — never recompute it a second time.
        _gqv_net_debt_to_ebitda = (
            round((total_debt - cash_latest) / latest_ebitda, 2) if latest_ebitda else None
        )
        if "gqv_fair_value" not in dcf:
            _attach_gqv_fair_value(dcf, extras={
                "net_debt_to_ebitda": _gqv_net_debt_to_ebitda,
                "dividend_yield_pct": dividend_yield_pct,
                "industry_median_roic_pct": (industry_benchmarks or {}).get("median_roic_pct"),
                "expected_eps_growth_pct": (nuvos_fair_value or {}).get("wall_street_eps_growth_next_year_pct"),
                # Real forward P/E when the live fetch succeeded (methodology
                # audit); falls back to trailing P/E as a documented proxy
                # only when it didn't — same "honest degraded case, never a
                # silently wrong number" discipline as everywhere else here.
                "forward_pe": forward_pe_real if forward_pe_real is not None else pe_ratio,
                "historical_median_pe": (historical_valuation or {}).get("historical_median_pe"),
                "peer_median_pe": (relative_valuation or {}).get("peer_median_pe"),
                "financial_statement_quality_score": financial_statement_quality_score,
                "management_consistency_score": management_consistency_score,
            })

        # Dual-track fair value (earnings track + FCF/DCF track, confidence-
        # weighted blend) — see /Users/diegoarria/.claude/plans/dapper-
        # scribbling-honey.md, Fase 4 (full replacement, 2026-09-03, Diego
        # confirmed twice via AskUserQuestion). Reuses gqv_fair_value's own
        # fair_pe adjustments/classification/confidence rather than
        # recomputing them. Own try/except: a failure here must never cost
        # the real gqv_fair_value/dcf already built above.
        try:
            _gqv = dcf.get("gqv_fair_value") or {}
            _fair_pe = _gqv.get("fair_pe") or {}
            _classification = _gqv.get("classification") or {}
            _earnings_state = _gqv.get("earnings_state") or {}
            _confidence_meter = dcf.get("confidence_meter") or {}
            _revenue_per_share_today = (
                round(revenue_trend[-1] / shares_out, 2)
                if revenue_trend and revenue_trend[-1] and shares_out else None
            )
            _fcf_per_share_today = (
                round(fcf_trend[-1] / shares_out, 2)
                if fcf_trend and fcf_trend[-1] and shares_out else None
            )
            _sbc_per_share = round(sbc_latest / shares_out, 2) if sbc_latest and shares_out else None
            _shadow_growth_pct = (
                growth_engine_result.quality_adjusted_growth_pct * 100
                if growth_engine_result and growth_engine_result.quality_adjusted_growth_pct is not None else None
            )
            from app.services.valuation.fair_value_engine import sector_base_multiple as _sector_base_multiple
            from app.services.valuation.shadow_dual_track_service import compute_shadow_dual_track

            shadow_result = compute_shadow_dual_track(
                ticker, sector=sector, industry=_fin_industry,
                fair_pe_base_multiple=_sector_base_multiple(sector),
                fair_pe_adjustments=_fair_pe.get("adjustments"),
                historical_median_pe=(historical_valuation or {}).get("historical_median_pe"),
                classification_confidence=_classification.get("confidence"),
                confidence_score=_confidence_meter.get("score"),
                wacc_pct=round(base_discount_rate * 100, 2) if base_discount_rate is not None else None,
                revenue_per_share_today=_revenue_per_share_today,
                fcf_per_share_today=_fcf_per_share_today,
                growth_pct=_shadow_growth_pct,
                historical_normalized_eps=_earnings_state.get("normalized_eps"),
                fair_pe_band=tuple(_fair_pe["band"]) if _fair_pe.get("band") else None,
                production_raw_eps=eps_trend[-1] if eps_trend else None,
                sbc_per_share=_sbc_per_share,
            )
            dcf["gqv_fair_value"]["shadow_dual_track"] = shadow_result
            _blended = (shadow_result or {}).get("blended_fair_value")
            _scenarios = dcf["gqv_fair_value"].get("scenarios") or {}
            _apply_dual_track_blend_to_scenarios(_scenarios, _blended)
        except Exception as e:
            logger.info("get_fundamental_analysis(%s): shadow_dual_track not computable: %s", ticker, e)

        gb = dcf.get("growth_buildup") or {}
        qual_growth = gb.get("quality_adjusted_growth_pct")
        growth_score_adj = _score(qual_growth, [(0, 15), (5, 40), (10, 60), (15, 75), (20, 88), (999, 95)])
        buyback_rate_pct = gb.get("buyback_rate_pct") or 0.0
        buyback_component = _score(buyback_rate_pct, [(0, 30), (1, 50), (2, 65), (3, 80), (5, 90), (999, 95)])
        # Management & Capital Allocation — buyback discipline blended with
        # payout sustainability (NOT leverage, which financial_strength
        # already covers — duplicating it here would make the two
        # dimensions redundant instead of independent signals).
        mgmt_components = [s for s in [buyback_component, payout_sanity_score] if s is not None]
        management_capital_allocation = round(sum(mgmt_components) / len(mgmt_components)) if mgmt_components else None
        thesis_scores = {
            "business_quality": business_quality_score,  # blend: ROIC, operating margin, net margin, FCF margin, growth — not a single metric
            "valuation": fair_value_score,
            "predictability": dcf.get("confidence_score"),
            "financial_strength": financial_strength_score,  # blend: net-debt/cash coverage + interest coverage
            "growth_outlook": growth_score_adj,  # scored from the quality-adjusted growth rate, not raw historical CAGR
            "management_capital_allocation": management_capital_allocation,  # real buyback-rate + payout-sustainability blend
        }

        # ── Operational risk vs. Valuation risk — kept as two SEPARATE labels
        # (never blended) because they answer different questions: can the
        # BUSINESS deteriorate (operational) vs. is the PRICE vulnerable to a
        # re-rating even if the business performs fine (valuation). A
        # low-operational/high-valuation-risk profile (e.g. a wonderful,
        # stable business trading at a rich multiple) is a completely
        # different situation than the reverse, and averaging them into one
        # "risk score" would hide that.
        conf = dcf.get("confidence_score")
        if conf is not None:
            if conf >= 80: operational_risk_label = "Bajo"
            elif conf >= 60: operational_risk_label = "Medio"
            elif conf >= 40: operational_risk_label = "Alto"
            else: operational_risk_label = "Muy alto"
        else:
            operational_risk_label = None

        mos = dcf.get("margin_of_safety_pct")
        if mos is not None:
            if mos >= 0: valuation_risk_label = "Bajo"
            elif mos >= -30: valuation_risk_label = "Medio"
            elif mos >= -100: valuation_risk_label = "Alto"
            else: valuation_risk_label = "Muy alto"
        else:
            valuation_risk_label = None

        dcf["operational_risk_label"] = operational_risk_label
        dcf["valuation_risk_label"] = valuation_risk_label

        # ── Confidence interval around the intrinsic value — an honest
        # approximation (NOT a rigorous statistical distribution, disclosed
        # as such in the prompt) built from the real pessimistic/base/
        # optimistic scenarios already computed: the widest real spread
        # (pessimistic-optimistic) anchors the 90% band, narrowing
        # proportionally for 70%/50% — communicates uncertainty instead of
        # a single point estimate.
        pess_v = dcf["scenarios"]["pessimistic"]["intrinsic_value_per_share"]
        opt_v = dcf["scenarios"]["optimistic"]["intrinsic_value_per_share"]
        center = dcf["expected_value_per_share"]
        half_spread = (opt_v - pess_v) / 2
        dcf["confidence_interval"] = {
            "90": [round(center - half_spread, 2), round(center + half_spread, 2)],
            "70": [round(center - half_spread * 0.6, 2), round(center + half_spread * 0.6, 2)],
            "50": [round(center - half_spread * 0.35, 2), round(center + half_spread * 0.35, 2)],
        }

        # Phase 4 (2026-08-13) — purely advisory "does this look
        # economically strange?" flags, never suppresses or changes any
        # Fair Value/DCF/GQV output. See outlier_detection_engine.py.
        dcf["outlier_flags"] = asdict(detect_valuation_outliers(
            current_price=price,
            fair_value_bear=pess_v, fair_value_base=dcf["scenarios"]["base"]["intrinsic_value_per_share"], fair_value_bull=opt_v,
            avg_roic_pct=(dcf.get("growth_buildup") or {}).get("avg_roic_pct"),
            industry_median_roic_pct=(dcf.get("industry_benchmarks") or {}).get("median_roic_pct"),
            implied_multiple=((dcf.get("gqv_fair_value") or {}).get("fair_pe") or {}).get("fair_pe"),
            historical_median_pe=(dcf.get("historical_valuation") or {}).get("historical_median_pe"),
            peer_median_pe=(dcf.get("relative_valuation") or {}).get("peer_median_pe"),
            pv_of_terminal_value=dcf.get("pv_of_terminal_value"),
            enterprise_value=dcf.get("enterprise_value"),
            regime_change_flag=(dcf.get("reverse_dcf_sanity_check") or {}).get("regime_change_flag"),
            regime_change_detail=(dcf.get("reverse_dcf_sanity_check") or {}).get("detalle"),
        ))

    # Real, multi-factor evidence per checklist dimension — handed to Claude
    # (see ai_service.generate_quick_valuation_summary/generate_candidate_blurb)
    # so it can write a nuanced, non-absolutist explanation grounded in
    # actual numbers instead of a single templated metric per item. Every
    # value here is already computed above from real financial-statement
    # data — nothing here is invented for the sake of narration.
    checklist_evidence = {
        "moat": {
            "avg_roic_pct": (dcf.get("growth_buildup") or {}).get("avg_roic_pct") if dcf else None,
            "quality_metric_label": (dcf.get("growth_buildup") or {}).get("quality_metric_label", "ROIC") if dcf else "ROIC",
            "roic_trend_pct": roic_trend if not _is_financial_sector(sector) else roe_trend,
            "gross_margin_trend_pct": gross_margin_trend,
            "operating_margin_trend_pct": operating_margin_trend,
            "revenue_cagr_pct": rev_cagr,
            "market_cap": round(market_cap, 0) if market_cap else None,
            "sector": sector,
        } if dcf else None,
        "business_quality": {
            "roic_score": roic_score, "operating_margin_score": margin_score,
            "net_margin_score": net_margin_score, "fcf_margin_score": fcf_margin_score,
            "growth_score": growth_score,
            "latest_operating_margin_pct": latest_om, "latest_net_margin_pct": latest_nm,
            "avg_fcf_margin_pct": round(avg_fcf_margin * 100, 1) if avg_fcf_margin is not None else None,
            "revenue_cagr_pct": rev_cagr,
        },
        "management_capital_allocation": {
            "buyback_rate_pct": (dcf.get("growth_buildup") or {}).get("buyback_rate_pct") if dcf else None,
            "payout_ratio_pct": round(payout_ratio_mgmt * 100, 1) if latest_ni_for_payout and latest_ni_for_payout > 0 else None,
            "net_income_cagr_pct": ni_cagr,
            "data_years_available": n,
        },
        "financial_strength": {
            "total_debt": round(total_debt, 0), "cash": round(cash_latest, 0), "net_cash": round(net_cash, 0),
            "interest_coverage_score": interest_coverage_score, "net_debt_to_cash_score": debt_score,
        },
        "growth_predictability": {
            "growth_outlook_score": growth_score_adj,
            "revenue_cagr_pct": rev_cagr, "fcf_cagr_pct": fcf_cagr, "net_income_cagr_pct": ni_cagr,
            "predictability_score": dcf.get("confidence_score") if dcf else None,
        },
        "valuation": dcf,
    }

    checklist_items_real = _build_checklist_items(dcf, thesis_scores, checklist_evidence) if dcf and thesis_scores else []

    if dcf is not None:
        dcf["business_economics"] = asdict(business_economics_result) if business_economics_result else None
        # Diego, 2026-10-03: `relative_valuation`/`historical_valuation`/
        # `industry_benchmarks` were computed above (real peer/history
        # data) but only ever reached `dcf` on the standard-FCF-DCF success
        # path's own dict literal (which already sets these directly) —
        # every OTHER path that builds `dcf` (the REIT and Priority-3
        # GQV-fallback minimal dicts, and the financial-sector dict from
        # build_financial_fair_value, none of which set these keys at all)
        # silently discarded them, even though the values themselves were
        # real and already paid for. `setdefault` so the standard-DCF path
        # (which already assigned the SAME real values directly above)
        # stays exactly as before.
        dcf.setdefault("relative_valuation", relative_valuation)
        dcf.setdefault("historical_valuation", historical_valuation)
        dcf.setdefault("industry_benchmarks", industry_benchmarks)

    return {
        "ticker": ticker,
        "company_name": profile.get("name", ticker),
        "sector": profile.get("finnhubIndustry"),
        "segments": segments,
        "years": years,
        "ttm": ttm_data,
        "current_price": price,
        "change_pct": _num(quote.get("change_pct")),
        # 2026-12-09 (Diego: "quiero que los precios... muestren su
        # movimiento constante del día") — the dollar move, same `quote`
        # call already made for `price`/`change_pct` above, just never
        # carried through before.
        "change": _num(quote.get("change")),
        "exchange": profile.get("exchange"),
        "revenue_trend": revenue_trend,
        "net_income_trend": net_income_trend,
        "fcf_trend": fcf_trend,
        # Radar 2.0 Fase 2, 2026-11-15: real reported OCF/CapEx (separate
        # from the already-netted fcf_trend above) for the "genera efectivo"
        # visual, plus Nuvos's own FCF-normalized series — exposed here only
        # so the frontend can keep the two clearly separate (reported vs.
        # Nuvos's own maintenance/growth-capex adjustment), never conflate
        # them. Additive; nothing existing reads these three new keys.
        "ocf_trend": ocf_trend,
        "capex_trend": capex_trend,
        "fcf_normalized_trend": fcf_normalized_trend,
        "owner_earnings_trend": owner_earnings_trend,
        "gross_margin_trend": gross_margin_trend,
        "operating_margin_trend": operating_margin_trend,
        "net_margin_trend": net_margin_trend,
        "roic_trend": roic_trend,
        # True if ANY year's ROIC used the operating-invested-capital
        # fallback (methodology audit round 3) instead of the standard
        # equity-based denominator — surfaced so the UI can disclose it
        # rather than silently showing a swapped-methodology number.
        "roic_adjusted_for_buybacks": any(roic_adjusted_trend),
        "roe_trend": roe_trend,
        "roa_trend": roa_trend,
        "nopat_trend": nopat_trend,
        "invested_capital_trend": invested_capital_trend,
        "total_assets_trend": total_assets_trend,
        "current_assets_trend": current_assets_trend,
        "current_liabilities_trend": current_liabilities_trend,
        "inventory_trend": inventory_trend,
        "eps_trend": [
            _num(row.get("Diluted EPS")) or _num(row.get("Basic EPS")) for row in income
        ],
        # Fase 2, Incremento 4 (Capital Allocation Engine): real per-year
        # dividends paid and implied share count, plus the full fiscal
        # period date strings (get_historical_prices_near_dates needs real
        # "YYYY-MM-DD" dates, not the truncated 4-char `years` above) —
        # feeds buyback-timing analysis (was a real historical price cheap
        # or expensive vs. today) the same way historical_valuation_service
        # already uses this exact function for its own multiples.
        "dividends_paid_trend": dividends_paid_trend,
        "implied_shares_trend": implied_shares_trend,
        "reinvestment_rate_trend": reinvestment_rate_trend,
        "fiscal_period_dates": [row.get("period") for row in income],
        "revenue_cagr_pct": rev_cagr,
        "fcf_cagr_pct": fcf_cagr,
        "net_income_cagr_pct": ni_cagr,
        "total_debt": round(total_debt, 0),
        "cash": round(cash_latest, 0),
        "net_cash": round(net_cash, 0),
        "dcf": dcf,
        "quality_score_10": quality_score_10,
        "quality_score_100": quality_score_100,
        "fair_value_score_100": fair_value_score,
        "investment_opportunity_score_100": investment_opportunity_score,
        "thesis_scores": thesis_scores,
        "composite_score": _composite_ranking_score(thesis_scores, sector),
        "checklist_items_real": checklist_items_real,
        "pe_ratio": pe_ratio,
        "pe_ratio_forward": forward_pe_real,
        "ev_ebitda": ev_ebitda,
        "peg_ratio": peg_ratio,
        "ev_fcf": ev_fcf,
        "p_fcf": p_fcf,
        "dividend_yield_pct": dividend_yield_pct,
        "ebitda": round(latest_ebitda, 0) if latest_ebitda else None,
        "sbc_latest": round(sbc_latest, 0) if sbc_latest is not None else None,
        "interest_coverage": round(interest_coverage, 2) if interest_coverage is not None else None,
        "latest_eps": round(latest_eps, 2) if latest_eps is not None else None,
        "analyst_target": analyst_target,
        "data_years_available": n,
        "data_source": fin.get("provider"),
        "liquidity_gate": liquidity_gate,
        "data_validation": data_validation,
        "sector_model_note": sector_model_note,
        # Real, already-computed above (line ~1156/1164) unconditionally —
        # previously only reachable via `thesis_scores`, which is gated on
        # `dcf.get("scenarios")` (the LEGACY DCF's own scenarios, not GQV's).
        # That gate silently hid these two scores for every ticker that
        # only has a real GQV result (Priority 3's GQV-without-DCF fallback
        # path — capital-intensive names like utilities, whose average FCF
        # margin is often negative, and MU/Micron-style single-bad-year
        # cyclicals). Exposed here, unconditionally, so any caller that
        # needs "is this a good business / a financially strong one" no
        # longer has to depend on the legacy DCF having run at all.
        "business_quality_score": business_quality_score,
        "financial_strength_score": financial_strength_score,
        # Fase 12B, 2026-12-23: raw fundamentals already computed above for
        # the financial-sector routing guard / DCF inputs — exposed here so
        # company_valuation_service.persist_valuation can persist them as a
        # byproduct of this same fetch, with zero additional provider calls.
        # `book_value`/`shares_outstanding`/`market_cap` reuse the exact same
        # local variables the DCF/financial-sector logic above already uses;
        # `enterprise_value` mirrors the ev_ebitda calculation's own formula
        # (market_cap + total_debt - cash) rather than introducing a second one.
        "book_value": round(book_value_trend[-1], 0) if book_value_trend and book_value_trend[-1] is not None else None,
        "shares_outstanding_latest": round(shares_out, 0) if shares_out else None,
        "market_cap": round(market_cap, 0) if market_cap else None,
        "enterprise_value": (
            round(market_cap + total_debt - cash_latest, 0)
            if market_cap is not None and total_debt is not None and cash_latest is not None else None
        ),
    }


def _compute_ttm(fin: dict) -> Optional[dict]:
    """Real trailing-twelve-months, built from FMP's own quarterly income/
    cash-flow statements (get_financials already fetches the last 8 real
    quarters) — never estimated, never a stale annual figure passed off as
    current. TTM = sum of the 4 most recent real quarters; the comparison
    period is the 4 real quarters immediately before that (i.e. the SAME
    trailing-12-month window a year earlier), not a calendar year. Diego,
    2026-09-23: "si estamos en el 2026, el TTM es 2026 vs 2025" — the label
    years below come from the real report dates, not from today's date, so
    a company with an off-calendar fiscal year still gets a correct label;
    for a normal Dec-fiscal-year company mid-2026 this naturally reads as
    "TTM 2026 vs 2025" exactly as described.
    Returns None (never a fabricated/partial result) if fewer than 4 real
    quarters are available — callers must show "TTM no disponible", not
    guess one from annual data."""
    income_q = fin.get("incomeStatement", {}).get("quarterly", [])
    cf_q     = fin.get("cashFlow", {}).get("quarterly", [])
    if len(income_q) < 4:
        return None

    def _sum4(rows: list[dict], key: str) -> Optional[float]:
        vals = [_num(r.get(key)) for r in rows]
        vals = [v for v in vals if v is not None]
        return round(sum(vals), 2) if len(vals) == 4 else None

    # Oldest→newest (see FMPProvider.get_income's own `result[::-1]`), so the
    # last 4 rows are the current TTM and the 4 before that are the prior one.
    curr = income_q[-4:]
    prior = income_q[-8:-4] if len(income_q) >= 8 else []
    cf_curr = cf_q[-4:] if len(cf_q) >= 4 else []
    cf_prior = cf_q[-8:-4] if len(cf_q) >= 8 else []

    curr_end_date = curr[-1].get("period", "")
    prior_end_date = prior[-1].get("period", "") if prior else ""
    current_label = curr_end_date[:4] or str(datetime.now(timezone.utc).year)
    prior_label = prior_end_date[:4] or str(int(current_label) - 1)

    return {
        "current_label": current_label,
        "prior_label": prior_label,
        "quarters_used": len(curr),
        "prior_quarters_used": len(prior),
        "as_of_date": curr_end_date or None,
        "revenue":            _sum4(curr, "Total Revenue"),
        "net_income":         _sum4(curr, "Net Income"),
        "eps_diluted":        _sum4(curr, "Diluted EPS"),
        "prior_revenue":      _sum4(prior, "Total Revenue") if prior else None,
        "prior_net_income":   _sum4(prior, "Net Income") if prior else None,
        "prior_eps_diluted":  _sum4(prior, "Diluted EPS") if prior else None,
        "fcf":                _sum4(cf_curr, "Free Cash Flow") if cf_curr else None,
        "prior_fcf":          _sum4(cf_prior, "Free Cash Flow") if cf_prior else None,
    }


def _fmt_money(v: Optional[float]) -> str:
    if v is None:
        return "N/D"
    a = abs(v)
    sign = "-" if v < 0 else ""
    if a >= 1e9:
        return f"{sign}${a / 1e9:.2f}B"
    if a >= 1e6:
        return f"{sign}${a / 1e6:.1f}M"
    return f"{sign}${a:,.0f}"


def _fmt_trend(years: list[str], values: list[Optional[float]], suffix: str = "") -> str:
    pairs = [f"{y}: {v}{suffix}" for y, v in zip(years, values) if v is not None]
    return ", ".join(pairs) if pairs else "N/D"


def _fmt_yoy_trend(years: list[str], values: list[Optional[float]]) -> str:
    """Year-over-year % change per year (first year has no prior, skipped) —
    additional guidance for Claude on top of the raw per-year figures
    already shown, so an anomalous year (a capex ramp, a one-off dip) is an
    explicit, impossible-to-miss signal instead of something Claude would
    otherwise have to notice by eyeballing raw dollar figures."""
    pairs = []
    for i in range(1, len(values)):
        v, prev = values[i], values[i - 1]
        if v is None or prev is None or prev == 0:
            continue
        pct = (v - prev) / abs(prev) * 100
        pairs.append(f"{years[i]}: {pct:+.1f}%")
    return ", ".join(pairs) if pairs else "N/D"


def _yoy_pct(curr: Optional[float], prev: Optional[float]) -> str:
    """Single YoY % change, for the TTM-vs-prior-TTM comparison — same
    "never fabricate" convention as everything else here: N/D when either
    side (or a zero denominator) is missing, rather than a misleading 0%."""
    if curr is None or prev is None or prev == 0:
        return "N/D"
    return f"{(curr - prev) / abs(prev) * 100:+.1f}%"


def format_segments_summary(segments: list[dict]) -> str:
    """Renders the company's real revenue-segment breakdown (`segments`,
    already computed above from `financial_data_service.
    get_revenue_segments` — never re-fetched here) into plain text for an
    AI prompt. Promoted here (Fase 3, Incremento 3) from `quality.
    catalysts_engine._format_segments_summary` (which becomes a thin
    alias) so `research.business_understanding` reuses the exact same
    formatter instead of a third near-identical copy — this module is
    where `segments` itself is computed, so the formatter for it lives
    here too."""
    if not segments:
        return ""
    lines = ["Segmentos de ingresos reales (último período fiscal disponible, fuente: reportes de la empresa):"]
    for s in segments:
        pct = f"{s['pct_of_total']}%" if s.get("pct_of_total") is not None else "N/D"
        lines.append(f"- {s.get('name')}: ${s.get('revenue'):,.0f} ({pct} del total)")
    return "\n".join(lines)


def format_fundamental_analysis_for_prompt(data: dict) -> str:
    """Renders the computed dict as a compact text block for injection into
    the chat system context. Every number here is REAL and COMPUTED — the
    prompt instructs Claude to present these as-is, not re-estimate them."""
    years = data["years"]
    lines = [
        f"[ANÁLISIS FUNDAMENTAL CALCULADO — DATOS REALES, NO ESTIMACIONES DEL MODELO]",
        f"Empresa: {data['company_name']} ({data['ticker']}) — Sector: {data.get('sector') or 'N/D'}",
        f"Precio actual: ${data['current_price']}" if data.get("current_price") else "Precio actual: N/D",
        f"Años con datos reales disponibles: {data['data_years_available']} (fuente: {data.get('data_source', 'N/D')})",
        "",
    ]
    ttm = data.get("ttm")
    if ttm:
        lines.append(
            f"TTM {ttm['current_label']} vs TTM {ttm['prior_label']} (suma de los últimos 4 trimestres reales reportados "
            f"vía FMP, corte al {ttm.get('as_of_date') or 'N/D'} — esta es la comparación MÁS ACTUAL, úsala cuando "
            f"te pregunten \"cómo le va ahora\"/\"últimos resultados\", no solo la serie anual de abajo):"
        )
        lines.append(f"  - Ingresos: {_fmt_money(ttm['revenue'])} vs {_fmt_money(ttm['prior_revenue'])} ({_yoy_pct(ttm['revenue'], ttm['prior_revenue'])})")
        lines.append(f"  - Utilidad neta: {_fmt_money(ttm['net_income'])} vs {_fmt_money(ttm['prior_net_income'])} ({_yoy_pct(ttm['net_income'], ttm['prior_net_income'])})")
        if ttm.get("eps_diluted") is not None:
            lines.append(f"  - EPS diluido: ${ttm['eps_diluted']:.2f} vs ${ttm['prior_eps_diluted']:.2f}" if ttm.get("prior_eps_diluted") is not None else f"  - EPS diluido: ${ttm['eps_diluted']:.2f} vs N/D")
        if ttm.get("fcf") is not None:
            lines.append(f"  - Free Cash Flow: {_fmt_money(ttm['fcf'])} vs {_fmt_money(ttm['prior_fcf'])} ({_yoy_pct(ttm['fcf'], ttm['prior_fcf'])})")
        lines.append("")
    else:
        lines.append(
            "TTM (últimos 12 meses reales): no disponible para esta empresa (menos de 4 trimestres reales en FMP) — "
            "no lo inventes ni lo estimes, dilo explícitamente y usa la serie anual de abajo en su lugar."
        )
        lines.append("")
    liquidity_gate = data.get("liquidity_gate")
    if liquidity_gate and not liquidity_gate.get("paso"):
        lines.append(
            f"⚠️ ALERTA DE LIQUIDEZ REAL (debes abrir tu respuesta con esto, ANTES de cualquier cifra de valoración): "
            f"{liquidity_gate['detalle']} No presentes el valor intrínseco/margen de seguridad con el mismo tono de "
            f"confianza que usarías para una acción líquida — dilo explícitamente."
        )
        lines.append("")
    data_validation = data.get("data_validation")
    if data_validation and data_validation.get("requiere_revision_manual"):
        lines.append(
            f"⚠️ ALERTA DE VALIDACIÓN CONTABLE (menciónalo antes de usar cifras de esos años específicos): "
            f"{data_validation['detalle']}"
        )
        lines.append("")
    sector_model_note = data.get("sector_model_note")
    if sector_model_note:
        lines.append(f"ℹ️ NOTA DE MODELO DE VALUACIÓN (explícasela al usuario, no la omitas): {sector_model_note['detalle']}")
        lines.append("")
    segments = data.get("segments") or []
    if segments:
        lines.append("Segmentos de negocio (ingresos del último año fiscal reportado, reales — de los filings de la empresa vía FMP):")
        for s in segments:
            pct = f" ({s['pct_of_total']}% del total)" if s.get("pct_of_total") is not None else ""
            lines.append(f"  - {s['name']}: {_fmt_money(s['revenue'])}{pct}")
        lines.append("")
    else:
        lines.append("Segmentos de negocio: no disponibles para esta empresa — no los inventes, dilo explícitamente si el usuario pregunta por el desglose.")
        lines.append("")
    lines += [
        f"Ingresos por año ($): {_fmt_trend(years, [_fmt_money(v) if v is not None else None for v in data['revenue_trend']])}",
        f"Ingresos — variación % año contra año: {_fmt_yoy_trend(years, data['revenue_trend'])}",
        f"Ingresos CAGR ({data['data_years_available']}a): {data['revenue_cagr_pct']}%" if data["revenue_cagr_pct"] is not None else "Ingresos CAGR: N/D",
        f"FCF por año ($): {_fmt_trend(years, [_fmt_money(v) if v is not None else None for v in data['fcf_trend']])}",
        f"FCF — variación % año contra año (revisa si algún año destaca — puede indicar un pico/caída de capex u otro evento puntual, coméntalo si es relevante): {_fmt_yoy_trend(years, data['fcf_trend'])}",
        f"FCF CAGR: {data['fcf_cagr_pct']}%" if data["fcf_cagr_pct"] is not None else "FCF CAGR: N/D",
        f"Utilidad neta — variación % año contra año: {_fmt_yoy_trend(years, data['net_income_trend'])}",
        f"Utilidad neta CAGR: {data['net_income_cagr_pct']}%" if data["net_income_cagr_pct"] is not None else "Utilidad neta CAGR: N/D",
        f"Owner Earnings por año ($) [Beneficio Neto + D&A - CapEx - ΔCapital de Trabajo]: {_fmt_trend(years, [_fmt_money(v) if v is not None else None for v in data['owner_earnings_trend']])}",
        "",
        f"Margen bruto por año: {_fmt_trend(years, data['gross_margin_trend'], '%')}",
        f"Margen operativo por año: {_fmt_trend(years, data['operating_margin_trend'], '%')}",
        f"Margen neto por año: {_fmt_trend(years, data['net_margin_trend'], '%')}",
        "",
        f"ROIC por año: {_fmt_trend(years, data['roic_trend'], '%')}",
        f"ROE por año: {_fmt_trend(years, data['roe_trend'], '%')}",
        f"ROA por año: {_fmt_trend(years, data['roa_trend'], '%')}",
        "",
        f"Deuda total: {_fmt_money(data['total_debt'])} | Caja: {_fmt_money(data['cash'])} | Caja neta: {_fmt_money(data['net_cash'])}",
        "",
        f"P/E actual: {data['pe_ratio']}x" if data.get("pe_ratio") is not None else "P/E actual: N/D",
        f"EV/EBITDA actual: {data['ev_ebitda']}x" if data.get("ev_ebitda") is not None else "EV/EBITDA actual: N/D",
        f"PEG ratio (P/E ÷ CAGR de ingresos real): {data['peg_ratio']}" if data.get("peg_ratio") is not None else "PEG ratio: N/D",
        f"EV/FCF actual (del FCF real del último año reportado, NO del FCF normalizado del DCF): {data['ev_fcf']}x" if data.get("ev_fcf") is not None else "EV/FCF: N/D",
        f"P/FCF actual: {data['p_fcf']}x" if data.get("p_fcf") is not None else "P/FCF: N/D",
        f"Dividend Yield actual (de dividendos reales pagados): {data['dividend_yield_pct']}%" if data.get("dividend_yield_pct") is not None else "Dividend Yield: N/D (no paga dividendos o no hay dato)",
        "Fase 9 — Multiple Check: NUNCA confíes solo en el DCF. Si el DCF da un resultado muy distinto a estos múltiplos "
        "(p.ej. el DCF dice 'barata' pero el P/E y el EV/EBITDA están en máximos históricos del sector), explícalo — no lo ignores ni asumas automáticamente que el mercado está equivocado.",
        "(Nota: no tengo el P/E histórico promedio de esta empresa — solo el actual. Si el usuario pregunta cómo se compara con su propio historial, dilo explícitamente en vez de inventarlo.)",
        "",
        f"Business Quality Score legacy (financiero, no lo muestres como tabla principal — usa el Investment Thesis Scorecard de abajo): {data['quality_score_100']}/100" if data["quality_score_100"] is not None else "Business Quality Score: N/D",
    ]

    ts = data.get("thesis_scores")
    if ts:
        lines.append("")
        lines.append(
            "Investment Thesis Scorecard (6 dimensiones reales, calculadas independientemente — NUNCA las promedies "
            "en un solo número, ese es justo el punto: una empresa puede ser 92 en calidad y 58 en valuation al mismo tiempo):"
        )
        lines.append(f"  - Business Quality (rentabilidad/ROIC, proxy de moat): {ts.get('business_quality')}/100" if ts.get('business_quality') is not None else "  - Business Quality: N/D")
        lines.append(f"  - Valuation (qué tan atractivo está el precio, del margen de seguridad real): {ts.get('valuation')}/100" if ts.get('valuation') is not None else "  - Valuation: N/D")
        lines.append(f"  - Predictability (qué tan predecible es el FCF — mismo Confidence Score real): {ts.get('predictability')}/100" if ts.get('predictability') is not None else "  - Predictability: N/D")
        lines.append(f"  - Financial Strength (deuda vs. caja real): {ts.get('financial_strength')}/100" if ts.get('financial_strength') is not None else "  - Financial Strength: N/D")
        lines.append(f"  - Growth Outlook (de la tasa de crecimiento ajustada por calidad real, no CAGR crudo): {ts.get('growth_outlook')}/100" if ts.get('growth_outlook') is not None else "  - Growth Outlook: N/D")
        lines.append(f"  - Management & Capital Allocation (tasa de recompra real + disciplina de deuda real): {ts.get('management_capital_allocation')}/100" if ts.get('management_capital_allocation') is not None else "  - Management & Capital Allocation: N/D")

    dcf = data.get("dcf")
    # Diego, 2026-10-03: `dcf` can now be a MINIMAL non-None container (REIT,
    # or the pre-existing Priority-3 GQV-fallback path) that carries no
    # legacy-DCF or financial-sector `scenarios` shape at all — everything
    # below this point assumes one of those 2 full shapes and reads several
    # of their keys unconditionally (`dcf["scenarios"][name]`,
    # `dcf['base_discount_rate_pct']`, etc.), so it must never run against a
    # minimal dict. Confirmed live: this crashed `format_fundamental_
    # analysis_for_prompt` for a REIT once this function stopped leaving
    # `dcf` as `None` for them — and the exact same crash was ALREADY
    # silently happening (caught by chat.py's own try/except, see
    # `_fundamentals_context_block`) for every GQV-fallback ticker
    # (RIVN/LCID/PLUG/MSTR/BA/INTC/MRNA/TTWO/NIO/BABA...) even before
    # today's change — Arthur's chat context has been silently missing
    # their real fundamentals this whole time. The GQV branch below fixes
    # that population too, not just REITs.
    _dcf_is_reit = dcf and (dcf.get("sector_model_note") or {}).get("sector_type") == "reit"
    if dcf and ("projection_years" in dcf or dcf.get("scenarios") is not None):
        lines.append("")
        if "projection_years" in dcf:
            lines.append(
                f"DCF calculado (2 etapas, {dcf['projection_years']} años, FCF base {_fmt_money(dcf['base_fcf'])} "
                f"[margen de FCF promedio {dcf['avg_fcf_margin_pct']}% × ingresos del último año — normalizado, no el "
                f"FCF crudo del último año, que puede estar distorsionado por un año de capex inusualmente alto o bajo], "
                f"tasa de descuento (WACC) {dcf['base_discount_rate_pct']}%, "
                f"crecimiento terminal {dcf['terminal_growth_pct']}% [ajustado por sector: {dcf.get('sector') or 'N/D'}], "
                f"deuda {_fmt_money(dcf['total_debt'])}, "
                f"caja {_fmt_money(dcf['cash'])}, acciones en circulación hoy {dcf['shares_outstanding']:,.0f}):"
            )
        elif _dcf_is_reit:
            # REITs use the FFO/AFFO + P/FFO relative-multiple model (see
            # reit_ffo_engine.py), NOT a cash-flow DCF or the financial-
            # sector's Residual Income model — a third, minimal `dcf` shape
            # with no projection_years/base_fcf/book_value_per_share keys.
            _ffo = dcf.get("ffo_affo") or {}
            _pffo = _ffo.get("pffo_valuation") or {}
            lines.append(
                f"Valoración calculada con el modelo FFO/AFFO + múltiplo P/FFO para REITs "
                f"(NO es un DCF de flujo de caja libre tradicional — los REITs se valoran por FFO/AFFO, "
                f"la depreciación GAAP distorsiona sus utilidades porque los inmuebles tienden a apreciarse, no depreciarse): "
                f"FFO por acción {_fmt_money(_ffo.get('ffo_per_share'))}, AFFO por acción {_fmt_money(_ffo.get('affo_per_share'))}, "
                f"múltiplo P/FFO usado {_pffo.get('pffo_multiple_used') or 'N/D'}x "
                f"(historial propio + comparables reales del mismo sub-sector REIT), "
                f"deuda {_fmt_money(dcf.get('total_debt'))}, "
                f"caja {_fmt_money(dcf.get('cash'))}, acciones en circulación hoy {dcf['shares_outstanding']:,.0f}):"
            )
        else:
            # Financial-sector companies (banks/insurers/consumer lenders) use
            # the Residual Income / Excess Return model (financial_engine.py's
            # build_financial_fair_value), NOT the standard FCF-DCF above — a
            # completely different `dcf` dict shape with no projection_years/
            # base_fcf/avg_fcf_margin_pct keys. Reading those unconditionally
            # used to raise a raw KeyError here, silently falling back to the
            # generic "no pudimos generar el resumen" text for EVERY
            # financial-sector ticker (AXP, NU, JPM, ...) no matter how good
            # the real underlying data was — the numbers were always fine,
            # only the AI narrative was permanently broken for this sector.
            lines.append(
                f"Valoración calculada con el modelo de Residual Income / Excess Return para el sector financiero "
                f"(NO es un DCF de flujo de caja libre — bancos, aseguradoras y prestamistas se valoran distinto, "
                f"a partir del valor en libros y el ROE, no del FCF): "
                f"valor en libros por acción {_fmt_money(dcf.get('book_value_per_share'))}, "
                f"ROE promedio real ponderado por recencia {dcf.get('avg_roe_pct')}%, "
                f"costo de equity {dcf.get('cost_of_equity_pct')}%, "
                f"crecimiento sostenible (ROE × retención de utilidades) {dcf.get('sustainable_growth_pct')}%, "
                f"múltiplo Precio/Valor en Libros justificado {dcf.get('justified_pb')}x, "
                f"deuda {_fmt_money(dcf.get('total_debt'))}, "
                f"caja {_fmt_money(dcf.get('cash'))}, acciones en circulación hoy {dcf['shares_outstanding']:,.0f}):"
            )
        if _dcf_is_reit:
            # No WACC/growth-buildup/stage1-growth narrative for REITs — the
            # P/FFO multiple model has none of those inputs, and fabricating
            # placeholder growth/discount-rate language here would be a lie.
            # Scenarios only carry `intrinsic_value_per_share` (bear/bull are
            # a disclosed ±12% band around the P/FFO base value, same
            # convention as `_fallback_relative_scenarios`).
            for name, label in [("pessimistic", "Pesimista"), ("base", "Base"), ("optimistic", "Optimista")]:
                s = dcf["scenarios"][name]
                lines.append(f"  - {label}: valor intrínseco/acción ${s['intrinsic_value_per_share']}")
        else:
            wd = dcf.get("wacc_details") or {}
            if wd.get("method") == "capm":
                lines.append(
                    f"WACC calculado con CAPM real: Beta {wd['beta']}, tasa libre de riesgo (bono Tesoro 10 años) "
                    f"{wd['risk_free_rate_pct']}%, prima de riesgo de mercado {wd['equity_risk_premium_pct']}% → "
                    f"costo de equity {wd['cost_of_equity_pct']}%. Costo de deuda {wd['cost_of_debt_pct']}% "
                    f"(neto de escudo fiscal, tasa efectiva {wd['tax_rate_pct']}%). Ponderación: "
                    f"{wd['equity_weight_pct']}% equity / {wd['debt_weight_pct']}% deuda (por valor de mercado)."
                )
            else:
                lines.append(
                    f"WACC: no se pudo calcular con CAPM real (falta beta o tasa libre de riesgo en vivo) — "
                    f"se usó una tasa proxy por sector como respaldo. Dilo explícitamente si el usuario pregunta cómo se calculó."
                )
            gb = dcf.get("growth_buildup") or {}
            if gb:
                lines.append(
                    f"Cómo se construyó la tasa de crecimiento del NEGOCIO (ingresos/FCF totales) en el escenario base "
                    f"(NUNCA solo el CAGR histórico — esto es real, no una estimación): CAGR histórico de ingresos "
                    f"{gb['historical_growth_pct']}% + ajuste por moat (ROIC promedio real de {gb['avg_roic_pct']}%"
                    f"{', sostenido — evidencia real de ventaja competitiva duradera' if gb.get('avg_roic_pct') and gb['avg_roic_pct'] >= 25 else ''}): "
                    f"+{gb['moat_adjustment_pct']}pp "
                    f"= **{gb['quality_adjusted_growth_pct']}% tasa de crecimiento ajustada por calidad** (antes de aplicar "
                    f"el multiplicador de cada escenario pesimista/base/optimista). El TAM/crecimiento de la industria NO "
                    f"está en este cálculo (no hay fuente de datos limpia) — usa tu conocimiento general de la industria "
                    f"para ajustar cualitativamente hacia arriba o abajo en tu narrativa, dejando claro que esa parte es tu juicio."
                )
                if gb.get("buyback_rate_pct", 0) > 0:
                    lines.append(
                        f"Recompras reales (Fase 6 — NUNCA se asume que las acciones en circulación se mantienen constantes): "
                        f"CAGR de FCF por acción real {gb['fcf_per_share_cagr_pct']}% creciendo más rápido que el FCF total "
                        f"→ tasa de reducción anual de acciones implícita {gb['buyback_rate_pct']}%/año (capada en 5%/año). "
                        f"Esto se proyecta hacia adelante como una REDUCCIÓN GRADUAL del conteo de acciones (no como un boost al "
                        f"crecimiento del negocio, para no contar el mismo efecto dos veces): acciones hoy {dcf['shares_outstanding']:,.0f} "
                        f"→ acciones proyectadas promedio durante el horizonte de 10 años {dcf['projected_shares_outstanding']:,.0f} "
                        f"— este es el denominador real usado en el valor intrínseco por acción de abajo, no el conteo actual."
                    )
                else:
                    lines.append(
                        "Recompras: no hay evidencia real de una tasa de recompra sostenida en los datos disponibles — se usa el "
                        "conteo de acciones actual sin proyectar reducción."
                    )
            for name, label in [("pessimistic", "Pesimista"), ("base", "Base"), ("optimistic", "Optimista")]:
                s = dcf["scenarios"][name]
                lines.append(
                    f"  - {label}: crecimiento FCF año 1 {s['stage1_growth_pct']}%, tasa de descuento {s['discount_rate_pct']}% "
                    f"→ valor intrínseco/acción ${s['intrinsic_value_per_share']}"
                )
                if "revenue_year1" in s:
                    lines.append(
                        f"      Proyección de ingresos ({label.lower()}, crecimiento {s['revenue_growth_pct']}%→"
                        f"{dcf['terminal_growth_pct']}%): año 1 {_fmt_money(s['revenue_year1'])}, "
                        f"año {dcf['projection_years']} (último año proyectado) {_fmt_money(s['revenue_year5'])}"
                    )
                    lines.append(
                        f"      Proyección de FCF ({label.lower()}): año 1 {_fmt_money(s['fcf_year1'])}, "
                        f"año {dcf['projection_years']} (último año proyectado, base del valor terminal) {_fmt_money(s['fcf_year5'])}"
                    )
        conf = dcf.get("confidence_score")
        if conf is not None:
            vol = dcf.get("fcf_volatility_cv")
            pw = dcf.get("probability_weights", {})
            lines.append(
                f"Confidence Score (0-100, qué tan predecible es el FCF real de esta empresa — NO es lo mismo que "
                f"la calidad del negocio): {conf}/100 (volatilidad de FCF, coef. de variación: {vol if vol is not None else 'N/D'}). "
                f"Esto determina las probabilidades usadas abajo: pesimista {round(pw.get('pessimistic', 0)*100)}%, "
                f"base {round(pw.get('base', 0)*100)}%, optimista {round(pw.get('optimistic', 0)*100)}% "
                f"(mayor confianza → más peso al escenario base; menor confianza → rango más amplio)."
            )
            lines.append(
                f"Valor esperado ponderado por probabilidad: ${dcf['expected_value_per_share']} "
                f"(= pesimista×{round(pw.get('pessimistic', 0)*100)}% + base×{round(pw.get('base', 0)*100)}% + "
                f"optimista×{round(pw.get('optimistic', 0)*100)}% — este es el número más honesto para comparar contra "
                f"el precio actual, más que cualquier escenario individual)."
            )
        ci = dcf.get("confidence_interval")
        if ci:
            lines.append(
                f"Intervalo de confianza del valor intrínseco (aproximación real basada en el rango pesimista-optimista "
                f"ya calculado, NO una distribución estadística formal — dilo así si el usuario pregunta cómo se calculó): "
                f"90% de confianza ${ci['90'][0]}-${ci['90'][1]} | 70% de confianza ${ci['70'][0]}-${ci['70'][1]} | "
                f"50% de confianza ${ci['50'][0]}-${ci['50'][1]}."
            )
        vd = dcf.get("value_drivers")
        if vd:
            lines.append(
                "Por qué el valor intrínseco es lo que es (contrafactuales reales — cada número es el DCF recalculado "
                "cambiando SOLO ese supuesto, manteniendo todo lo demás igual; NO son estimaciones):"
            )
            lines.append(f"  - Moat (ajuste por ROIC alto sostenido): {'+' if vd['moat_impact_per_share'] >= 0 else ''}{vd['moat_impact_per_share']}$/acción vs. si no existiera ese ajuste")
            lines.append(f"  - Recompras (reducción proyectada de acciones): {'+' if vd['buyback_impact_per_share'] >= 0 else ''}{vd['buyback_impact_per_share']}$/acción vs. si el conteo de acciones no cambiara")
            lines.append(f"  - Cada 1pp MENOS de WACC: {'+' if vd['wacc_impact_per_1pp_lower_per_share'] >= 0 else ''}{vd['wacc_impact_per_1pp_lower_per_share']}$/acción (así de sensible es el valor a la tasa de descuento)")
            if vd.get("margin_normalization_impact_per_share") is not None:
                lines.append(f"  - Normalizar el margen de FCF (promedio ponderado vs. el margen crudo del último año): {'+' if vd['margin_normalization_impact_per_share'] >= 0 else ''}{vd['margin_normalization_impact_per_share']}$/acción")
            lines.append(
                "Ordénalos de mayor a menor impacto absoluto para responder 'los 3 factores que más aumentan/reducen el valor' — nunca inventes un factor que no esté en esta lista."
            )
        sm = dcf.get("sensitivity_matrix")
        if sm:
            lines.append(
                f"Heatmap de sensibilidad (WACC en filas {sm['wacc_rows_pct']}%, crecimiento de FCF año 1 en columnas "
                f"{sm['growth_cols_pct']}%, valor intrínseco/acción en cada celda, todo real):"
            )
            for row_rate, row_vals in zip(sm["wacc_rows_pct"], sm["values"]):
                lines.append(f"  - WACC {row_rate}%: " + " | ".join(f"{g}%→${v}" for g, v in zip(sm["growth_cols_pct"], row_vals)))
        op_risk = dcf.get("operational_risk_label")
        val_risk = dcf.get("valuation_risk_label")
        if op_risk or val_risk:
            lines.append(
                f"Riesgo operativo (¿puede deteriorarse el NEGOCIO? — del Confidence Score real): {op_risk or 'N/D'}. "
                f"Riesgo de valoración (¿está el PRECIO vulnerable a una re-valuación aunque el negocio funcione bien? — "
                f"del margen de seguridad real): {val_risk or 'N/D'}. NUNCA los mezcles en un solo 'riesgo' — son preguntas distintas."
            )
        lines.append(
            f"Margen de seguridad (escenario base vs. precio actual ${dcf['current_price']}): {dcf['margin_of_safety_pct']}%"
        )
        sens = dcf.get("sensitivity")
        if sens:
            lines.append(
                f"Sensibilidad del valor intrínseco a la tasa de descuento (escenario base, crecimiento fijo en "
                f"{dcf['scenarios']['base']['stage1_growth_pct']}%, terminal {dcf['terminal_growth_pct']}%) — "
                f"muestra qué tan sensible es la valoración al supuesto de tasa, independientemente del sector:"
            )
            for rate_pct, val in sens:
                lines.append(f"  - Tasa de descuento {rate_pct}%: valor intrínseco/acción ${val}")
        implied = dcf.get("implied_growth_pct")
        if implied is not None:
            _buyback_yield_pct = gb.get("buyback_rate_pct", 0) if gb else 0
            # Mandatory per-share Fair Value Engine (methodology audit round
            # 5) — this figure is now solved holding the company's REAL
            # buyback yield fixed (see _implied_growth_rate's shares_path
            # param), so it's the ORGANIC growth needed, not the total
            # return. Discloses that explicitly rather than silently
            # changing what the number means — the direct fix for
            # overstating "needed" growth for real buyback-heavy names.
            _buyback_disclosure = (
                f" (este {implied}% es solo la parte ORGÁNICA — ya excluye el yield de recompra real de "
                f"{_buyback_yield_pct}%/año, que se suma aparte gracias a la reducción real de acciones en circulación)."
                if _buyback_yield_pct and _buyback_yield_pct > 0 else "."
            )
            lines.append(
                f"DCF INVERSO — qué está pagando el mercado hoy: manteniendo el mismo WACC ({dcf['base_discount_rate_pct']}%) "
                f"y crecimiento terminal ({dcf['terminal_growth_pct']}%) fijos, el precio actual (${dcf['current_price']}) "
                f"implica un crecimiento de FCF en el año 1 de **{implied}%** para que el DCF cuadre con ese precio"
                f"{_buyback_disclosure} "
                f"Compara este {implied}% contra el CAGR de FCF/ingresos real de la empresa (arriba) para explicarle al "
                f"usuario qué tan optimista o realista es esa expectativa — esto es lo que el inversionista está comprando: "
                f"la apuesta de que la empresa va a crecer a ese ritmo, no solo un número de 'cara/barata'."
            )
            sanity = dcf.get("reverse_dcf_sanity_check")
            if sanity:
                lines.append(f"SANITY CHECK del DCF inverso (obligatorio mencionar): {sanity['detalle']}")
        else:
            lines.append(
                "DCF INVERSO: no se pudo calcular un crecimiento implícito razonable para el precio actual "
                "(el precio requeriría una tasa de crecimiento fuera de un rango realista) — dilo explícitamente si es relevante."
            )

        ei = dcf.get("expectations_investing")
        if ei:
            src_label = (
                "Owner Earnings del año más reciente real" if ei["fcf0_source"] == "owner_earnings_latest_year"
                else "FCF base normalizado del DCF (fallback — Owner Earnings del último año no estaba disponible o era negativo)"
            )
            lines.append(
                f"\nMÓDULO REVERSE DCF — EXPECTATIONS INVESTING (real, calculado — describe una apuesta implícita "
                f"verificable, NUNCA un veredicto de compra/venta): FCF base usado = {_fmt_money(ei['fcf0'])} ({src_label}). "
                f"El mercado está pagando {ei['implied_multiple_pfcf']}x ese FCF (Market Cap / FCF base)."
            )
            lines.append(
                "Tasa de crecimiento CONSTANTE de FCF (10 años, sin desvanecimiento a terminal — a diferencia del DCF "
                "INVERSO de arriba) que reconcilia el precio actual, para cada una de las 3 tasas de descuento ya usadas "
                "en los escenarios de la sección 15 (real, misma estructura EV = Σ FCF/(1+r)^t + Terminal Value):"
            )
            for row in ei["growth_by_rate"]:
                g_txt = f"{row['implied_growth_pct']}%" if row["implied_growth_pct"] is not None else "N/D (fuera de rango razonable)"
                lines.append(f"  - Tasa de descuento {row['discount_rate_pct']}% ({row['scenario']}): crecimiento de FCF implícito {g_txt}")
            if ei.get("fcf_year10_base_scenario") is not None:
                lines.append(
                    f"Sanity check (Paso 3, escenario de tasa media/base): a esa tasa de crecimiento, el FCF del año 10 "
                    f"proyectado sería {_fmt_money(ei['fcf_year10_base_scenario'])} (partiendo de {_fmt_money(ei['fcf0'])} hoy). "
                    f"Compara esta cifra contra una referencia externa reconocible (ingresos/FCF de una empresa conocida de "
                    f"tamaño similar, o el tamaño actual del TAM de la industria) para darle contexto tangible — esto es tu "
                    f"conocimiento general, dilo como tal."
                )
                lines.append(
                    "Precedentes históricos de sostener esa tasa de crecimiento de FCF constante 10 años seguidos (no "
                    "promedio): si no puedes verificarlo con precisión desde tu conocimiento, dilo explícitamente en vez "
                    "de inventar una cifra o un número de empresas."
                )
            lines.append(
                f"Evidencia real de ciclicidad: en los {ei['years_available']} años de historial disponibles, el FCF tuvo "
                f"{ei['historical_fcf_decline_years']} año(s) de caída interanual real — {'consistente con una historia de crecimiento genuinamente irregular, no hipotética' if ei['historical_fcf_decline_years'] > 0 else 'sin caídas registradas en el periodo disponible'}. "
                f"Confronta esto contra los riesgos ya identificados (sección 9: concentración, competencia, ciclicidad) al "
                f"evaluar si sostener el crecimiento implícito sin interrupción es consistente con el historial real."
            )
            if ei["years_available"] < 5:
                lines.append(
                    "Advertencia: menos de 5 años de historial disponible — la comparación contra el CAGR histórico propio "
                    "tiene menor poder predictivo aquí. Dilo explícitamente."
                )
    elif dcf and (dcf.get("gqv_fair_value") or {}).get("status") == "ok" and (
        ((dcf["gqv_fair_value"].get("scenarios") or {}).get("base") or {}).get("fair_value_per_share") is not None
    ):
        # Priority-3 GQV-fallback shape (real earnings/FCF too negative for
        # the standard DCF, or a REIT — see this function's own docstring
        # above): the ONLY real, non-fabricated numbers available here are
        # `gqv_fair_value`'s own bear/base/bull, a completely different
        # shape from the legacy-DCF/financial-sector one the block above
        # renders. Rendered plainly, never dressed up as the standard DCF.
        gqv = dcf["gqv_fair_value"]
        gs = gqv["scenarios"]
        classification = gqv.get("classification") or {}
        lines.append("")
        lines.append(
            f"Valoración calculada con el motor Growth+Quality+Value de Nuvos (NO es el DCF estándar de flujo de "
            f"caja libre de arriba — este motor se usa cuando las ganancias o el flujo de caja son negativos o poco "
            f"confiables, un estado real y común en empresas de crecimiento temprano o en un año cíclico difícil; "
            f"razón: {dcf.get('dcf_unavailable_reason') or 'N/D'}). "
            f"Clasificación real del negocio: {classification.get('reason') or 'N/D'}. "
            f"Escenarios reales — Pesimista: ${gs.get('bear', {}).get('fair_value_per_share')}, "
            f"Base: ${gs.get('base', {}).get('fair_value_per_share')}, "
            f"Optimista: ${gs.get('bull', {}).get('fair_value_per_share')}. "
            f"Precio actual: ${gs.get('current_price')}. Margen de seguridad real vs. precio actual: "
            f"{gs.get('margin_of_safety_pct')}%. No inventes un número distinto a estos 3 escenarios reales."
        )
        if dcf.get("sector_model_note"):
            lines.append(f"Nota de modelo de valuación: {dcf['sector_model_note']['detalle']}")
    else:
        lines.append("")
        lines.append(
            f"DCF: no se pudo calcular un valor intrínseco confiable para esta empresa"
            f"{' — ' + dcf['dcf_unavailable_reason'] if dcf and dcf.get('dcf_unavailable_reason') else ''}. "
            "Dilo explícitamente, no inventes un valor intrínseco ni una recomendación de compra/venta basada en un número que no existe."
        )

    at = data.get("analyst_target")
    if at and at.get("target_mean"):
        lines.append("")
        lines.append(
            f"[REFERENCIA SEPARADA — NO ES UN DCF] Precio objetivo de consenso de analistas de Wall Street: "
            f"promedio ${at['target_mean']}, rango ${at.get('target_low', 'N/D')}-${at.get('target_high', 'N/D')}. "
            f"Esto normalmente sale de aplicar un múltiplo (P/E, EV/EBITDA) a ganancias futuras estimadas, NO de un "
            f"DCF de flujo de caja — puede diverger mucho del valor intrínseco calculado arriba, especialmente en "
            f"empresas con múltiplos altos. Preséntalo como una referencia adicional, aclarando esta diferencia de "
            f"metodología — nunca lo mezcles con el valor intrínseco calculado ni promedies ambos."
        )

    return "\n".join(lines)
