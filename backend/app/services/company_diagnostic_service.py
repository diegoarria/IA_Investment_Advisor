"""
Company Diagnostic Service — real-data backing for the web
`CompanyDiagnosticCard` component (frontend/web/src/components/subvaluadas/
CompanyDiagnosticCard.tsx). See /Users/diegoarria/.claude/plans/
cosmic-munching-crown.md for the full design rationale.

Everything in this module is deterministic — zero AI, zero new network
calls beyond the two `get_fundamental_analysis()` calls (target company +
one competitor) this module itself makes. The one genuinely new AI call
this feature needs (`investmentThesis`/`noiseVsReality`/`actionPlan`) lives
in `ai_service.generate_company_diagnostic_narrative()` and is invoked by
the caller (the API route), not here — this module's own output is a
complete, valid `CompanyDiagnosticData` shape MINUS those 3 narrative
fields, which the caller fills in afterward.

Every templated string here has an English variant selected by `lang`
(default "es") — this is the one deterministic-reasoning module in the
codebase whose output renders directly in the UI's own language toggle
(`CompanyDiagnosticCard.tsx`), unlike `outlier_detection_engine.py`'s
`detail` strings etc., which stay Spanish-only because nothing downstream
of them is locale-aware.
"""

from __future__ import annotations

import logging
import statistics
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Optional

from app.services.fundamental_analysis_service import get_fundamental_analysis
from app.services.relative_valuation_service import _find_peers
from app.services.quality.moat_engine import compute_moat_score
from app.services.valuation.numeric_helpers import calc_upside_potential_pct

# Diego, 2026-09-09 (perf audit): price-history/chart, competitor
# comparison, and sector comparison are three genuinely independent real
# network-bound computations — none of their inputs depend on another's
# output — that build_company_diagnostic used to run one after another.
# Confirmed live: an uncached ticker's company-diagnostic call took 15-51s
# (sometimes a Railway gateway timeout/502) with these stacked serially.
# Same bounded-thread-pool pattern already used elsewhere in this codebase
# (market.py's _MARKET_POOL) — submitted early, awaited only where each
# result is actually needed, so they run concurrently with whatever
# CPU-only formatting work happens on the main thread in between.
#
# Sized for the worst case, not just the 3 top-level tasks: _sector_
# comparison (one of the 3) itself fans out to up to 10 more peer fetches
# on THIS SAME pool (see below) while its own task-thread blocks waiting
# on them — so real concurrent demand can hit ~13 (1 price-history + 1
# competitor + 1 sector-task-itself-blocked + 10 sector peers). A pool
# too small for that wouldn't deadlock (ThreadPoolExecutor just queues
# the rest), but it would silently throttle the exact fan-out this exists
# to speed up.
_DIAG_ENRICHMENT_POOL = ThreadPoolExecutor(max_workers=16, thread_name_prefix="diag-enrich")

# Diego, 2026-10-19: "Nuvos Radar JAMÁS debe fallar al abrir" — confirmed
# live for AAPL (!): fundamental_analysis_service.py got a 12s time budget
# on ITS OWN peer-dependent enrichment on 2026-10-17, but this file runs a
# SECOND, independent peer-fetching pass (_competitor_comparison,
# _sector_comparison below) that had no budget of its own — each real peer
# fetch here can still fall through to the same rate-limited Yahoo
# fallback. Worst case: two full _attempt_build() retries in screener.py,
# each now bounded mainly by THIS file's unprotected peer fan-out, pushed
# the total close enough to the frontend's 75s timeout that AAPL — the
# most liquid, most-prewarmed ticker there is — still 404'd. Same fix as
# before: a hard wall-clock budget per enrichment block, degrading to
# "this card omitted" (already a legitimate, existing outcome below
# _MIN_SECTOR_PEERS) instead of ever holding up the whole diagnostic.
_DIAG_TIME_BUDGET_POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix="diag-budget")


def _with_diag_time_budget(fn, seconds: float):
    """Runs `fn()` with a hard deadline — returns `fn`'s result, or raises
    concurrent.futures.TimeoutError (a normal Exception) if it overruns.

    2026-11-10: submits via `submit_with_context`, not a bare
    `_DIAG_TIME_BUDGET_POOL.submit(fn)` — see app.core.fmp_budget for why a
    plain submit loses the FMP-budget "background" tag the 927-ticker
    backfill relies on to stay within its reserved share."""
    from app.core.fmp_budget import submit_with_context
    future = submit_with_context(_DIAG_TIME_BUDGET_POOL, fn)
    return future.result(timeout=seconds)

logger = logging.getLogger(__name__)

_COMPETITOR_METRICS_ES = [
    ("Deuda Financiera", "total_debt"),
    ("Margen Operativo", "operating_margin_pct"),
    ("Margen Neto", "net_margin_pct"),
    ("ROIC", "roic_pct"),
    ("Crecimiento de Ingresos", "revenue_cagr_pct"),
]
_COMPETITOR_METRICS_EN = [
    ("Financial Debt", "total_debt"),
    ("Operating Margin", "operating_margin_pct"),
    ("Net Margin", "net_margin_pct"),
    ("ROIC", "roic_pct"),
    ("Revenue Growth", "revenue_cagr_pct"),
]


def _competitor_metrics(lang: str) -> list[tuple[str, str]]:
    return _COMPETITOR_METRICS_EN if lang == "en" else _COMPETITOR_METRICS_ES


def _na(lang: str) -> str:
    return "N/A" if lang == "en" else "N/D"


def _fmt_money(v: Optional[float], lang: str = "es") -> str:
    if v is None:
        return _na(lang)
    if abs(v) >= 1e9:
        return f"${v / 1e9:.1f}B"
    if abs(v) >= 1e6:
        return f"${v / 1e6:.0f}M"
    return f"${v:,.0f}"


def _fmt_pct(v: Optional[float], lang: str = "es") -> str:
    return f"{v:.1f}%" if v is not None else _na(lang)


def _primary_scenarios(dcf: dict) -> Optional[dict]:
    """Same GQV-first/DCF-fallback priority as `undervalued_screener_
    service._primary_valuation` — extended here to also carry bear/bull
    (that function only returns the base case) since the diagnostic card's
    thermometer needs all 3. Never re-derives the priority rule itself,
    just applies the identical one."""
    gqv = dcf.get("gqv_fair_value")
    if gqv and gqv.get("status") == "ok" and gqv.get("scenarios"):
        s = gqv["scenarios"]
        bear, base, bull = s.get("bear") or {}, s.get("base") or {}, s.get("bull") or {}
        if base.get("fair_value_per_share") is None:
            return None
        return {
            "bear": bear.get("fair_value_per_share"),
            "base": base.get("fair_value_per_share"),
            "bull": bull.get("fair_value_per_share"),
            "current_price": s.get("current_price"),
            "margin_of_safety_pct": s.get("margin_of_safety_pct"),
            "uncertainty_profile": gqv.get("uncertainty_profile"),
            "reality_gate_pass_rate": (gqv.get("reality_gate") or {}).get("pass_rate"),
            "source": "gqv",
            # Methodology-audit transparency (see /Users/diegoarria/.claude/
            # plans/cosmic-munching-crown.md, point 4) — only real on the
            # GQV path (the legacy DCF branch below has no equivalent).
            "fcf_assumptions": gqv.get("fcf_assumptions"),
            "wacc_details": gqv.get("wacc_details"),
            "pe_on_normalized_eps": gqv.get("pe_on_normalized_eps"),
            "pe_gaap": gqv.get("pe_gaap"),
            # Dual-track transparency (2026-11-12 audit): `shadow_dual_track`
            # is the same dict fundamental_analysis_service.py already used
            # to overwrite this row's base/bear/bull fair_value_per_share
            # above — carried through here so the persistence layer
            # (company_valuation_service.py) can save its components
            # (earnings/FCF track values + weights) instead of discarding
            # them once the blend is applied. Absent (None) whenever the
            # dual-track computation itself didn't run or returned no
            # usable blend (e.g. REIT sector, no real WACC) — never
            # fabricated.
            "shadow_dual_track": gqv.get("shadow_dual_track"),
        }
    legacy = dcf.get("scenarios")
    if legacy and (legacy.get("base") or {}).get("intrinsic_value_per_share") is not None:
        return {
            "bear": (legacy.get("pessimistic") or {}).get("intrinsic_value_per_share"),
            "base": legacy["base"].get("intrinsic_value_per_share"),
            "bull": (legacy.get("optimistic") or {}).get("intrinsic_value_per_share"),
            "current_price": dcf.get("current_price"),
            "margin_of_safety_pct": dcf.get("margin_of_safety_pct"),
            "uncertainty_profile": dcf.get("uncertainty_profile"),
            "reality_gate_pass_rate": None,
            "source": "dcf",
            # Real for the financial-sector Residual Income path (financial_
            # engine.py's own book-value×ROE projection) — was previously
            # never carried here, unlike the GQV branch above, which could
            # 404 the whole card whenever peCurrent/peForward were also both
            # unavailable (confirmed live for BRK.B).
            "pe_on_normalized_eps": dcf.get("pe_on_normalized_eps"),
        }
    return None


def _fallback_relative_scenarios(dcf: dict, data: dict) -> Optional[dict]:
    """Diego, 2026-10-03: "los valores intrínsecos se muestran siempre
    siempre siempre" — confirmed live that the primary GQV/legacy-DCF
    engine alone (`_primary_scenarios` above) leaves a real, meaningful
    chunk of ordinary tickers with `status="insufficient_data"` and no
    scenarios at all: early-stage/negative-earnings growth names and
    cyclicals in a deep down year (RIVN, LCID, PLUG, MSTR, BA, INTC, MRNA,
    TTWO all 404'd this way), where EPS/EBITDA/FCF are negative so the
    earnings-based engine has nothing to anchor on.

    `dcf["relative_valuation"]` — a REAL peer-multiple valuation
    (relative_valuation_service.py, already computed inside
    get_fundamental_analysis whenever ≥5 real same-sector/industry peers
    exist, now extended with EV/Sales so it still works when earnings are
    negative but revenue isn't) — is a strictly lower-confidence second
    opinion, never silently presented as equivalent to the primary engine
    (see `source`, surfaced in sectorModelNote by the caller). Still a
    REAL, peer-derived number, never fabricated: returns None (never an
    invented fallback) when relative_valuation itself came back empty."""
    rv = dcf.get("relative_valuation")
    current_price = dcf.get("current_price") or data.get("current_price")
    if not rv or rv.get("intrinsic_value_per_share") is None or not current_price:
        return None
    base = rv["intrinsic_value_per_share"]
    implied = [v for v in (rv.get("implied_values_by_multiple") or {}).values() if v is not None]
    if len(implied) >= 2:
        bear, bull = min(implied), max(implied)
    else:
        # Single real multiple produced a value — no real spread to draw
        # bear/bull from, so a disclosed, fixed ±12% band stands in
        # (narrower than this screen's usual bear/bull spread on purpose:
        # this method is already lower-confidence, the band shouldn't
        # compound that by looking falsely precise OR falsely wide).
        bear, bull = base * 0.88, base * 1.12
    # `rv["margin_of_safety_pct"]` is already computed by compute_relative_
    # valuation itself via the shared numeric_helpers.calc_margin_of_safety
    # (denominator = intrinsic value, the Graham/Buffett convention — "I
    # paid X% below what it's really worth" — not price; see that helper's
    # own docstring on why this isn't reinvented inline here).
    margin_of_safety_pct = rv.get("margin_of_safety_pct")
    upside_potential_pct = calc_upside_potential_pct(base, current_price)
    return {
        "bear": round(min(bear, bull), 2),
        "base": round(base, 2),
        "bull": round(max(bear, bull), 2),
        "current_price": current_price,
        "margin_of_safety_pct": margin_of_safety_pct,
        "upside_potential_pct": upside_potential_pct,
        "uncertainty_profile": None,
        "reality_gate_pass_rate": None,
        "source": "relative_valuation",
        "fcf_assumptions": None,
        "wacc_details": None,
        "pe_on_normalized_eps": None,
        "pe_gaap": None,
        "_peer_count": rv.get("peer_count"),
    }


def _reit_simplicity_score(ffo_affo: dict) -> Optional[int]:
    """Fase 3C: the diagnostic card's `simplicity` pillar was `None` for
    EVERY REIT (confirmed live for INVH/O/AVB during the Fase 3A audit)
    because its only two inputs — `uncertainty_profile`/`reality_gate_
    pass_rate` — are exclusive to the DCF/GQV path and never populated
    for REITs (deliberately: forcing REIT confidence through those
    fields was explicitly ruled out, Fase 3B Section C). This is a THIRD,
    REIT-specific path, same "disclosed new heuristic" discipline as the
    peer-count-based `fallback_simplicity` already used for the
    relative-valuation fallback above — anchored in confidence signals
    `reit_ffo_engine.py` itself already computes (ffo_confidence, the
    P/FFO anchor's own confidence, and how many real historical periods
    backed it vs. how many had to be data-integrity-excluded), never in
    a number invented for this function alone.

    Returns None (never fabricated) when `pffo_valuation` itself isn't
    valid — that's the actual signal for "is there a real FFO/AFFO Fair
    Value behind this card at all" (confirmed live: VTR/WELL have
    `ffo_confidence == "under_review"` — a real, disclosed FFO caveat —
    but a fully `valid` `pffo_valuation` already feeding `scenarios`;
    gating on `ffo_confidence` instead would wrongly return None for
    REITs whose Fair Value the rest of this function already shows)."""
    pffo = ffo_affo.get("pffo_valuation") or {}
    if pffo.get("confidence") != "valid":
        return None
    periods_used = ffo_affo.get("historical_band_periods_used") or 0
    excluded = len(ffo_affo.get("historical_band_periods_excluded_negative_da") or [])
    # Lower disclosed baseline when the underlying FFO itself needed
    # review (VTR/WELL today) vs. a clean "valid" FFO — never silently
    # treated as equally confident.
    base = 35 if ffo_affo.get("ffo_confidence") == "valid" else 25
    # More real, clean historical periods behind the anchor -> higher
    # confidence; each data-integrity exclusion (Fase 3B's negative-D&A
    # guard — SEC-corrected periods are NOT excluded, so they don't
    # penalize this) lowers it. Capped below the primary DCF/GQV engine's
    # own typical range, same convention as the relative-valuation
    # fallback's cap at 72.
    return round(min(75, base + periods_used * 5 - excluded * 8))


def _pillar_scores(data: dict, scenarios: dict, fallback_simplicity: Optional[int] = None) -> Optional[dict]:
    # Read from the unconditional top-level keys (real, always computed),
    # not `thesis_scores` — that dict is only built when the LEGACY DCF
    # produced its own `scenarios` (see fundamental_analysis_service.py's
    # own comment at that gate), which silently excluded every ticker on
    # the GQV-without-DCF fallback path (capital-intensive names like
    # utilities, whose average FCF margin is often negative, plus MU/
    # Micron-style single-bad-year cyclicals) — confirmed live for
    # NEE/SO/DUK during this feature's broader rollout testing.
    quality = data.get("business_quality_score")
    trust = data.get("financial_strength_score")
    if quality is None or trust is None:
        return None

    mos = scenarios.get("margin_of_safety_pct")
    # v2 heuristic — requires empirical validation. 0% margin -> neutral 50;
    # +/-50pp margin -> the 0/100 ends. Same "disclose new heuristics"
    # convention as outlier_detection_engine.py's thresholds.
    value = round(min(100, max(0, 50 + mos))) if mos is not None else None
    if value is None:
        return None

    up = scenarios.get("uncertainty_profile") or {}
    data_conf = (up.get("data_confidence") or {}).get("score")
    rg_pass = scenarios.get("reality_gate_pass_rate")
    simplicity_components = [v for v in (data_conf, rg_pass) if v is not None]
    simplicity = round(sum(simplicity_components) / len(simplicity_components)) if simplicity_components else None
    if simplicity is None:
        simplicity = fallback_simplicity
    if simplicity is None:
        return None

    return {"quality": quality, "trust": trust, "value": value, "simplicity": simplicity}


_SCORE_TIER_LABEL_ES = [
    (80, "Calidad Máxima"),
    (60, "Buen Negocio"),
    (40, "Calidad Moderada"),
    (0, "Calidad Débil"),
]
_SCORE_TIER_LABEL_EN = [
    (80, "Top Quality"),
    (60, "Good Business"),
    (40, "Moderate Quality"),
    (0, "Weak Quality"),
]


def _score_label(overall_score: int, mos: Optional[float], lang: str = "es") -> str:
    en = lang == "en"
    tiers = _SCORE_TIER_LABEL_EN if en else _SCORE_TIER_LABEL_ES
    tier = next(label for floor, label in tiers if overall_score >= floor)
    if mos is None:
        return tier
    if mos >= 5:
        return f"{tier} + Discount" if en else f"{tier} + Descuento"
    if mos <= -5:
        return f"{tier}, Expensive" if en else f"{tier}, Cara"
    return f"{tier}, Fair Price" if en else f"{tier}, Precio Justo"


_BADGE_CATALOG_ES = {
    "no_debt": "Cero Deuda", "net_cash": "Caja Neta Fuerte", "roic": "ROIC Excepcional",
    "moat": "Moat Duradero", "margins": "Márgenes Líderes", "discount": "Descuento Significativo",
    "recovery": "Recuperación en Curso", "cyclical": "Ajuste Cíclico Temporal",
}
_BADGE_CATALOG_EN = {
    "no_debt": "Zero Debt", "net_cash": "Strong Net Cash", "roic": "Exceptional ROIC",
    "moat": "Durable Moat", "margins": "Leading Margins", "discount": "Significant Discount",
    "recovery": "Recovery Underway", "cyclical": "Temporary Cyclical Adjustment",
}


def _badges(*, data: dict, scenarios: dict, dcf: dict, lang: str = "es") -> list[str]:
    """Fixed catalog, real numeric triggers, top 3 by priority order — same
    'never ticker-specific' discipline as every engine built this session
    (no `if ticker == X` anywhere)."""
    labels = _BADGE_CATALOG_EN if lang == "en" else _BADGE_CATALOG_ES
    total_debt = data.get("total_debt") or 0.0
    net_cash = data.get("net_cash") or 0.0
    shares_out = (dcf.get("shares_outstanding") or 0.0)
    price = scenarios.get("current_price") or 0.0
    market_cap = shares_out * price if shares_out and price else None
    avg_roic = (dcf.get("growth_buildup") or {}).get("avg_roic_pct")
    mos = scenarios.get("margin_of_safety_pct")
    # `dcf["nuvos_fair_value"]` is a dict on the DCF/GQV path but a plain
    # float (the REIT's own FFO/AFFO fair value per share, see
    # fundamental_analysis_service.py's REIT branch) on the REIT path —
    # newly reachable now that Fase 3C lets REITs past the pillar-score
    # gate above, so this guard is required, not optional.
    _nuvos_fv = dcf.get("nuvos_fair_value")
    moat_duration_bucket = ((_nuvos_fv or {}).get("moat_duration") or {}).get("bucket") if isinstance(_nuvos_fv, dict) else None
    earnings_state = ((dcf.get("gqv_fair_value") or {}).get("earnings_state") or {}).get("state")
    industry_benchmarks = dcf.get("industry_benchmarks") or {}
    latest_om = (data.get("operating_margin_trend") or [None])[-1] if data.get("operating_margin_trend") else None
    industry_om = industry_benchmarks.get("median_operating_margin_pct")

    candidates: list[tuple[bool, str]] = [
        (market_cap is not None and total_debt < 0.02 * market_cap, labels["no_debt"]),
        (market_cap is not None and net_cash > 0.10 * market_cap, labels["net_cash"]),
        (avg_roic is not None and avg_roic > 20, labels["roic"]),
        (moat_duration_bucket in ("10_15", "15_plus"), labels["moat"]),
        (latest_om is not None and industry_om is not None and latest_om - industry_om > 10, labels["margins"]),
        (mos is not None and mos >= 25, labels["discount"]),
        (earnings_state in ("recovery",), labels["recovery"]),
        (earnings_state in ("depressed", "cyclical_trough", "structurally_depressed"), labels["cyclical"]),
    ]
    return [name for fires, name in candidates if fires][:3]


def _moat_points(data: dict, dcf: dict, lang: str = "es") -> list[str]:
    industry_benchmarks = dcf.get("industry_benchmarks") or {}
    roic_trend = data.get("roic_trend") or []
    operating_margin_trend = data.get("operating_margin_trend") or []
    gross_margin_trend = data.get("gross_margin_trend") or []
    avg_roic = (dcf.get("growth_buildup") or {}).get("avg_roic_pct")
    om_valid = [v for v in operating_margin_trend if v is not None]
    avg_om = statistics.mean(om_valid) if om_valid else None
    gm_valid = [v for v in gross_margin_trend if v is not None]
    latest_gm = gm_valid[-1] if gm_valid else None

    result = compute_moat_score(
        avg_roic_pct=avg_roic, roic_trend=roic_trend,
        avg_operating_margin_pct=avg_om, operating_margin_trend=operating_margin_trend,
        gross_margin_latest_pct=latest_gm,
        industry_median_roic_pct=industry_benchmarks.get("median_roic_pct"),
        industry_median_operating_margin_pct=industry_benchmarks.get("median_operating_margin_pct"),
        lang=lang,
    )
    return [f.reason for f in result.factors if f.reason][:3]


def _competitor_metric_values(data: dict, dcf: dict, scenarios: Optional[dict]) -> dict:
    thesis_scores = data.get("thesis_scores") or {}
    return {
        "total_debt": data.get("total_debt"),
        "operating_margin_pct": (data.get("operating_margin_trend") or [None])[-1] if data.get("operating_margin_trend") else None,
        "net_margin_pct": (data.get("net_margin_trend") or [None])[-1] if data.get("net_margin_trend") else None,
        "roic_pct": (dcf.get("growth_buildup") or {}).get("avg_roic_pct"),
        "revenue_cagr_pct": data.get("revenue_cagr_pct"),
    }


def _competitor_comparison(ticker: str, data: dict, dcf: dict, scenarios: Optional[dict], sector: Optional[str], industry: Optional[str], lang: str = "es") -> Optional[dict]:
    """Picks the first same-industry peer from `_find_peers()` (not a
    market-cap-nearest search across the whole peer group — that would mean
    fetching every peer's real financials just to rank them, real extra
    cost for a UI nicety). Every row value and narrative note is a
    templated sentence off REAL numbers from both companies — zero AI."""
    peers = _find_peers(ticker, sector, industry, limit=3)
    competitor_ticker = next((p for p in peers if p != ticker.upper()), None)
    if not competitor_ticker:
        return None
    try:
        # Diego, 2026-09-09 (perf audit): this was missing
        # _compute_peer_dependent_data=False — the exact same "unguarded
        # second peer pass" pattern that fundamental_analysis_service.py's
        # own comment documents once produced a real 94s response (a single
        # competitor fetch was triggering ITS OWN full relative-valuation +
        # industry-benchmarks peer waterfall, ~10 more sequential fetches,
        # just to render a simple side-by-side comparison table that only
        # needs the competitor's own numbers, never its peer-relative ones).
        competitor_data = _with_diag_time_budget(
            lambda: get_fundamental_analysis(competitor_ticker, _compute_peer_dependent_data=False), 10,
        )
    except Exception as e:
        logger.warning("company_diagnostic(%s): competitor fetch failed for %s: %s", ticker, competitor_ticker, e)
        competitor_data = None
    if not competitor_data:
        return None
    competitor_dcf = competitor_data.get("dcf") or {}

    target_vals = _competitor_metric_values(data, dcf, scenarios)
    competitor_vals = _competitor_metric_values(competitor_data, competitor_dcf, None)

    en = lang == "en"
    rows = []
    target_wins = 0
    total_compared = 0
    for label, key in _competitor_metrics(lang):
        t_val, c_val = target_vals.get(key), competitor_vals.get(key)
        if key == "total_debt":
            t_str, c_str = _fmt_money(t_val, lang), _fmt_money(c_val, lang)
            higher_is_better = False
        else:
            t_str, c_str = _fmt_pct(t_val, lang), _fmt_pct(c_val, lang)
            higher_is_better = True
        note = "Not enough data to compare this row." if en else "Datos insuficientes para comparar este renglón."
        if t_val is not None and c_val is not None:
            total_compared += 1
            target_better = (t_val < c_val) if not higher_is_better else (t_val > c_val)
            if target_better:
                target_wins += 1
            delta = abs(t_val - c_val)
            winner = ticker.upper() if target_better else competitor_ticker
            pct_suffix = "%" if higher_is_better else ""
            note = (
                f"{winner} has the edge in {label.lower()} — a real difference of {delta:,.1f}{pct_suffix}." if en else
                f"{winner} tiene ventaja en {label.lower()} — diferencia real de {delta:,.1f}{pct_suffix}."
            )
        rows.append({
            "metricName": label, "targetCompanyValue": t_str, "competitorValue": c_str,
            "competitorName": competitor_ticker, "nuvosAdvantageNote": note,
        })

    if total_compared:
        conclusion = (
            f"{ticker.upper()} beats {competitor_ticker} on {target_wins} of {total_compared} real metrics compared." if en else
            f"{ticker.upper()} supera a {competitor_ticker} en {target_wins} de {total_compared} métricas reales comparadas."
        )
    else:
        conclusion = (
            f"Not enough real data to compare {ticker.upper()} against {competitor_ticker} right now." if en else
            f"No hay suficientes datos reales para comparar {ticker.upper()} contra {competitor_ticker} en este momento."
        )
    return {"competitorName": competitor_ticker, "rows": rows, "conclusion": conclusion}


# ── Sector comparison ("Vs. tu sector") ────────────────────────────────────
# Diego's request (2026-08-21): "no solo poner información de las empresas
# sino lo esperado en el mercado en ese sector... y hacer la comparación."
# Same real-peer discipline as _competitor_comparison above, but against
# the MEDIAN of several real peers instead of a single named one — the
# same _find_peers() universe relative_valuation_service already uses for
# valuation multiples, extended here to quality metrics (ROIC, margins,
# revenue growth). Never a fabricated "sector average": below _MIN_PEERS
# real peers with a usable value for a given metric, that row (or the
# whole card, if nothing clears the bar) is omitted rather than guessed.

_MIN_SECTOR_PEERS = 5  # same floor relative_valuation_service._MIN_PEERS uses

_SECTOR_METRICS_ES = [
    ("ROIC", "roic_pct", True),
    ("Margen Operativo", "operating_margin_pct", True),
    ("Crecimiento de Ingresos", "revenue_cagr_pct", True),
    ("P/E", "pe_ratio", None),
]
_SECTOR_METRICS_EN = [
    ("ROIC", "roic_pct", True),
    ("Operating Margin", "operating_margin_pct", True),
    ("Revenue Growth", "revenue_cagr_pct", True),
    ("P/E", "pe_ratio", None),
]


def _sector_metric_values(data: dict, dcf: dict) -> dict:
    return {
        "roic_pct": (dcf.get("growth_buildup") or {}).get("avg_roic_pct"),
        "operating_margin_pct": (data.get("operating_margin_trend") or [None])[-1] if data.get("operating_margin_trend") else None,
        "revenue_cagr_pct": data.get("revenue_cagr_pct"),
        "pe_ratio": data.get("pe_ratio"),
    }


def _sector_delta(company_val: Optional[float], sector_median: Optional[float], higher_is_better: Optional[bool]) -> tuple[Optional[str], str]:
    """(direction, label) — direction is "up"/"down"/"flat"/None (None only
    when there's nothing real to compare). `higher_is_better=None` (e.g.
    P/E) always renders as an informational "flat" badge — a lower or
    higher multiple isn't unambiguously "better," so this never implies a
    verdict on it, just shows the two numbers side by side."""
    if company_val is None or sector_median is None or sector_median == 0:
        return None, "—"
    ratio = company_val / sector_median
    if higher_is_better is None:
        return "flat", "≈"
    if not higher_is_better:
        ratio = (1 / ratio) if ratio else None
        if ratio is None:
            return None, "—"
    if ratio >= 1.08:
        direction = "up"
    elif ratio <= 0.92:
        direction = "down"
    else:
        direction = "flat"
    if direction == "flat":
        return "flat", "≈"
    arrow = "▲" if direction == "up" else "▼"
    if ratio >= 1.5 or ratio <= 0.67:
        label = f"{arrow} {ratio:.1f}x"
    else:
        pct = (ratio - 1) * 100
        label = f"{arrow} {pct:+.0f}%"
    return direction, label


def _fmt_sector_val(v: Optional[float], key: str, lang: str) -> str:
    if v is None:
        return _na(lang)
    if key == "pe_ratio":
        return f"{v:.1f}x"
    return _fmt_pct(v, lang)


def _sector_comparison(ticker: str, data: dict, dcf: dict, sector: Optional[str], industry: Optional[str], lang: str = "es") -> Optional[dict]:
    peers = _find_peers(ticker, sector, industry, limit=10)
    peers = [p for p in peers if p != ticker.upper()]
    if len(peers) < _MIN_SECTOR_PEERS:
        return None

    _sector_budget_s = 14
    _sector_deadline = time.monotonic() + _sector_budget_s

    def _fetch_one_peer(peer_ticker: str) -> Optional[dict]:
        # 2026-10-20 cost audit: confirmed live that once _with_diag_time_
        # budget's 14s wait gives up below, ThreadPoolExecutor.map() had
        # already submitted every one of these 10 peer fetches up front —
        # whichever hadn't started running yet still ran to completion in
        # the background, each one a full get_fundamental_analysis call
        # (quote/profile/shares/target/segments/statements), burning real
        # FMP quota for a result nothing was still waiting on. This check
        # runs at the top of each worker's actual execution (not at
        # submit time), so it also protects against the realistic
        # multi-user case: two people opening same-sector tickers at once
        # share this pool, so a peer fetch queued behind someone else's
        # work can still see an expired deadline by the time its turn
        # comes up. Never cancels a fetch already past this point.
        if time.monotonic() > _sector_deadline:
            return None
        try:
            return get_fundamental_analysis(peer_ticker, _compute_peer_dependent_data=False)
        except Exception as e:
            logger.warning("sector_comparison(%s): peer fetch failed for %s: %s", ticker, peer_ticker, e)
            return None

    # Diego, 2026-09-09 (perf audit): up to 10 real peer fetches used to run
    # one at a time in a plain for-loop — the single biggest contributor to
    # company-diagnostic's 15-51s worst-case load time. Same bounded-pool
    # pattern as market.py's _MARKET_POOL; .map() preserves input order, so
    # peer_values still lines up positionally with `peers` the way the
    # sequential loop's append order used to.
    #
    # Diego, 2026-10-19: parallel across peers still has no ceiling on how
    # long the SLOWEST one can take — confirmed live, this fan-out (plus
    # _competitor_comparison's own peer fetch) was the real reason AAPL
    # still 404'd after the 2026-10-17 fix (that one only covered the
    # SEPARATE peer pass inside get_fundamental_analysis itself). A hard
    # wall-clock budget here too — timing out just means this card is
    # omitted, same outcome as not clearing _MIN_SECTOR_PEERS below.
    def _collect_peer_values() -> list[dict]:
        from app.core.fmp_budget import map_with_context
        collected: list[dict] = []
        for peer_data in map_with_context(_DIAG_ENRICHMENT_POOL, _fetch_one_peer, peers):
            if not peer_data:
                continue
            collected.append(_sector_metric_values(peer_data, peer_data.get("dcf") or {}))
        return collected

    try:
        peer_values = _with_diag_time_budget(_collect_peer_values, _sector_budget_s)
    except Exception as e:
        logger.warning("sector_comparison(%s): peer fan-out exceeded time budget or failed: %s", ticker, e)
        return None

    if len(peer_values) < _MIN_SECTOR_PEERS:
        return None

    target_vals = _sector_metric_values(data, dcf)
    en = lang == "en"
    metrics = _SECTOR_METRICS_EN if en else _SECTOR_METRICS_ES

    rows = []
    for label, key, higher_is_better in metrics:
        peer_pool = [v[key] for v in peer_values if v.get(key) is not None]
        if len(peer_pool) < _MIN_SECTOR_PEERS:
            continue  # not enough real peers with this specific field — never guess a median off too few
        sector_median = statistics.median(peer_pool)
        company_val = target_vals.get(key)
        direction, delta_label = _sector_delta(company_val, sector_median, higher_is_better)
        rows.append({
            "metricName": label,
            "companyValue": _fmt_sector_val(company_val, key, lang),
            "sectorValue": _fmt_sector_val(sector_median, key, lang),
            "delta": direction,
            "deltaLabel": delta_label,
        })

    if not rows:
        return None

    # One templated sentence off the real, best (highest-ratio) "up" row —
    # zero AI, same discipline as _competitor_comparison's note.
    roic_row = next((r for r in rows if r["metricName"] in ("ROIC",) and r["delta"] == "up"), None)
    if roic_row and target_vals.get("roic_pct") and any(v.get("roic_pct") for v in peer_values):
        roic_peer_pool = [v["roic_pct"] for v in peer_values if v.get("roic_pct") is not None]
        roic_median = statistics.median(roic_peer_pool) if roic_peer_pool else None
        if roic_median:
            multiple = target_vals["roic_pct"] / roic_median if roic_median else None
            insight = (
                f"El ROIC de {ticker.upper()} ({target_vals['roic_pct']:.1f}%) es "
                f"{multiple:.1f} veces el de un competidor típico del sector ({roic_median:.1f}%) — genera muchas más "
                f"ganancias por cada dólar invertido en el negocio, señal de una ventaja competitiva real, no solo tamaño."
                if not en else
                f"{ticker.upper()}'s ROIC ({target_vals['roic_pct']:.1f}%) is "
                f"{multiple:.1f}x a typical sector peer's ({roic_median:.1f}%) — it earns far more profit per dollar "
                f"invested in the business, a sign of a real competitive edge, not just size."
            )
        else:
            insight = None
    else:
        insight = None
    if not insight:
        # Generic fallback covering whichever real row stands out most, when ROIC itself didn't qualify above.
        best = max(rows, key=lambda r: {"up": 2, "flat": 1, "down": 0, None: -1}[r["delta"]])
        insight = (
            f"{ticker.upper()} — {best['metricName']}: {best['companyValue']} vs. {best['sectorValue']} del sector."
            if not en else
            f"{ticker.upper()} — {best['metricName']}: {best['companyValue']} vs. sector's {best['sectorValue']}."
        )

    return {
        "sector": sector or "",
        "peerCount": len(peer_values),
        "peerTickers": peers[:len(peer_values)],
        "rows": rows,
        "insight": insight,
    }


def build_financial_trends(data: dict) -> Optional[dict]:
    """Radar 2.0 Fase 2 ("Entender las finanzas"), 2026-11-15: real per-year
    arrays (oldest->newest, same index convention as every *_trend field on
    `data`) — additive, new field, nothing existing reads it. Reuses trends
    already computed by get_fundamental_analysis for its own DCF math; no
    new provider call, no financial-engine change. `None` (never a
    fabricated/padded series) when the underlying trend is genuinely empty
    for this ticker (e.g. too few years of real statements).

    Extracted as its own module-level function (2026-11-24) so company_
    valuation_service.py's diagnostic-only persistence path can reuse this
    EXACT logic without duplicating it."""
    if not data.get("revenue_trend"):
        return None
    return {
        "years": data.get("years") or [],
        "revenue": data.get("revenue_trend") or [],
        "netIncome": data.get("net_income_trend") or [],
        "operatingMargin": data.get("operating_margin_trend") or [],
        "netMargin": data.get("net_margin_trend") or [],
        "operatingCashFlow": data.get("ocf_trend") or [],
        "capex": data.get("capex_trend") or [],
        "fcfReported": data.get("fcf_trend") or [],
        "fcfNormalized": data.get("fcf_normalized_trend") or [],
        "totalDebt": data.get("total_debt"),
        "netCash": data.get("net_cash"),
        # Lets a caller judge THIS field's own freshness independent of
        # the persisted row's `computed_at` (which tracks the valuation,
        # not this diagnostic-only field) — see persist_diagnostic_
        # snapshot_only's docstring in company_valuation_service.py.
        "computedAt": datetime.now(timezone.utc).isoformat(),
    }


def build_company_diagnostic(ticker: str, data: dict, lang: str = "es", skip_comparables: bool = False) -> Optional[dict]:
    """Single entry point. `data` is an already-fetched `get_fundamental_
    analysis(ticker)` result — the CALLER fetches it once (the route also
    needs the same `data` for `generate_company_diagnostic_narrative`'s
    prompt, so fetching here too would silently double the real external
    API cost of every request). Returns a dict matching
    `CompanyDiagnosticData` (frontend/web/src/lib/types/companyDiagnostic.ts)
    MINUS `investmentThesis`/`noiseVsReality`/`actionPlan` — the caller
    attaches those after calling `ai_service.generate_company_diagnostic_
    narrative()`. Returns None (never a fabricated partial card) when the
    underlying data can't support a real diagnosis (no fair value
    scenarios, missing pillar inputs, etc.).

    `skip_comparables` (2026-12-09, Fase 2 selective-recovery cost audit —
    Diego: "no realizar llamadas innecesarias a Yahoo, FMP ni otros
    proveedores para comparables"): OFF by default, so every existing
    caller (the live `/company-diagnostic` route, Arthur, the thesis
    engine) is completely unaffected and keeps getting the full card,
    competitor/sector comparison included. The ONLY intended caller of
    `True` is `rebuild_diagnostic_snapshot_fields_only` (company_
    valuation_service.py), which only ever persists SELECTIVE_RECOVERY_
    SAFE_FIELDS (financialTrends/revenueBreakdown/financialHealth/
    roicAdjustedForBuybacks) — none of those depend on competitorComparison,
    sectorComparison, priceHistoryContext, or fairValueChart, all four of
    which were being computed in full (real peer fetches against Yahoo/
    FMP) and then silently discarded before persistence. When True, those
    four fields are skipped entirely (set to None here, same as the
    existing "no real peer found" honest-omission case already handles)
    instead of computed-then-thrown-away; everything else below (scenario/
    pillar-score gating, financialTrends/revenueBreakdown/financialHealth/
    roicAdjustedForBuybacks, the `valuation` dict's own fields) is
    unchanged — those are exactly the fields this flag exists to let
    callers get WITHOUT paying for the comparables work."""
    # Every early return below logs WHY before bailing — this endpoint's
    # only failure signal used to be a generic 404 ("no hay suficientes
    # datos"), identical whether the real cause was missing DCF, no GQV/
    # legacy scenarios, a missing pillar score, or the P/E gate below.
    # Confirmed live (2026-08) that some tickers users report failing
    # (e.g. HD) build fine when tested directly with fresh data — these
    # logs are what makes a future report like that actually diagnosable
    # from Railway logs instead of needing a local repro every time.
    dcf = data.get("dcf")
    if not dcf:
        logger.warning("company_diagnostic(%s): no dcf on fundamental_analysis result", ticker)
        return None

    scenarios = _primary_scenarios(dcf)
    fallback_simplicity = None
    if not scenarios or scenarios.get("current_price") is None:
        logger.info(
            "company_diagnostic(%s): no primary scenarios (gqv_status=%s, legacy_dcf_present=%s) — trying "
            "relative-valuation fallback",
            ticker, (dcf.get("gqv_fair_value") or {}).get("status"), bool(dcf.get("scenarios")),
        )
        scenarios = _fallback_relative_scenarios(dcf, data)
        if scenarios:
            # Real, disclosed heuristic (never fabricated): more real peers
            # behind the median multiple -> higher confidence in that
            # median. Capped below the GQV/legacy engine's own typical
            # range so this method never LOOKS as confident as the primary
            # one even on a wide peer set.
            fallback_simplicity = round(min(72, 28 + (scenarios.get("_peer_count") or 0) * 5))
    if not scenarios or scenarios.get("current_price") is None:
        logger.warning(
            "company_diagnostic(%s): no primary OR relative-valuation scenarios (gqv_status=%s, "
            "legacy_dcf_present=%s, relative_valuation_present=%s)",
            ticker, (dcf.get("gqv_fair_value") or {}).get("status"), bool(dcf.get("scenarios")),
            bool(dcf.get("relative_valuation")),
        )
        return None

    # Fase 3C: REITs reach here via the legacy-DCF branch of
    # `_primary_scenarios` (scenarios IS truthy, current_price IS set —
    # the block above is skipped entirely), so `fallback_simplicity`
    # would otherwise stay None forever for every REIT. Never overrides
    # a fallback the relative-valuation path above already set.
    if fallback_simplicity is None and (dcf.get("sector_model_note") or {}).get("sector_type") == "reit":
        fallback_simplicity = _reit_simplicity_score((dcf.get("sector_model_note") or {}).get("ffo_affo") or {})

    rv_peer_count = scenarios.get("_peer_count") or 0
    pillar_scores = _pillar_scores(data, scenarios, fallback_simplicity=fallback_simplicity)
    if not pillar_scores:
        logger.warning(
            "company_diagnostic(%s): no pillar scores (quality=%s, trust=%s, mos=%s)",
            ticker, data.get("business_quality_score"), data.get("financial_strength_score"),
            scenarios.get("margin_of_safety_pct"),
        )
        return None

    overall_score = round(sum(pillar_scores.values()) / 4)
    mos = scenarios.get("margin_of_safety_pct")

    segments = data.get("segments") or []
    revenue_breakdown = [
        {"category": s["name"], "percentage": s["pct_of_total"]}
        for s in segments if s.get("pct_of_total") is not None
    ]

    financial_health = {
        "longTermDebt": _fmt_money(data.get("total_debt"), lang),
        "netCash": _fmt_money(data.get("net_cash"), lang),
        "roic": _fmt_pct((dcf.get("growth_buildup") or {}).get("avg_roic_pct"), lang),
        "operatingMargin": _fmt_pct((data.get("operating_margin_trend") or [None])[-1] if data.get("operating_margin_trend") else None, lang),
        "netMargin": _fmt_pct((data.get("net_margin_trend") or [None])[-1] if data.get("net_margin_trend") else None, lang),
        # 2026-12-09 fix (LRCX pre-persistence audit, Diego): this read
        # `fcf_trend` (free cash flow) under a field LABELED "operating
        # cash flow" — a real mislabeling bug, not a legitimate period/
        # currency/methodology difference. `build_financial_trends` right
        # below (its own `"operatingCashFlow": data.get("ocf_trend")`) has
        # always used the correct source field; this one just never
        # matched it. Confirmed live for LRCX: the old line produced
        # "$4.9B" (== financialTrends.fcfReported's last value,
        # $4,891,252,000) instead of the real operating cash flow
        # ($5,857,657,000 == financialTrends.operatingCashFlow's last
        # value, "$5.9B" formatted). This is a PRE-EXISTING bug affecting
        # the Trust pillar's "Flujo de Caja Operativo" tile for EVERY
        # ticker's full diagnostic already in production, not something
        # introduced by the Fase 2 selective-recovery work — caught only
        # because this work happened to inspect this exact field closely.
        "operatingCashFlow": _fmt_money((data.get("ocf_trend") or [None])[-1] if data.get("ocf_trend") else None, lang),
    }
    financial_trends = build_financial_trends(data)
    # Methodology audit round 3 (see /Users/diegoarria/.claude/plans/
    # cosmic-munching-crown.md) — True when at least one year's ROIC used
    # the operating-invested-capital fallback (buyback-compressed equity
    # made the standard denominator explode). Disclosed, never silent.
    roic_adjusted_for_buybacks = bool(data.get("roic_adjusted_for_buybacks"))

    historical_median_pe = (dcf.get("historical_valuation") or {}).get("historical_median_pe")
    _gqv = dcf.get("gqv_fair_value") or {}
    _gqv_classification = _gqv.get("classification")
    _gqv_fair_pe = _gqv.get("fair_pe")
    _gqv_scenarios = _gqv.get("scenarios")
    fair_pe_breakdown = None
    if _gqv_fair_pe:
        from app.services.valuation.fair_value_engine import sector_base_multiple
        fair_pe_breakdown = {
            "fair_pe": _gqv_fair_pe.get("fair_pe"),
            "band": list(_gqv_fair_pe["band"]) if _gqv_fair_pe.get("band") else None,
            "primary_anchor": _gqv_fair_pe.get("primary_anchor"),
            # `base_multiple` isn't a tracked field on the live FairPEResult
            # (unlike the shadow/exploration variant referenced in old
            # comments) — recomputed here from the same real sector table
            # rather than left permanently null, since the frontend always
            # renders it as its own "Base P/E (sector)" row.
            "base_multiple": round(sector_base_multiple(data.get("sector")), 2) if data.get("sector") else None,
            "adjustments": _gqv_fair_pe.get("adjustments") or [],
            "factors": _gqv_fair_pe.get("factors") or [],
        }
    scenario_breakdown = (
        {
            "bear": _gqv_scenarios.get("bear"),
            "base": _gqv_scenarios.get("base"),
            "bull": _gqv_scenarios.get("bull"),
        }
        if _gqv_scenarios else None
    )
    # sector/industry only need `data`/`dcf`, both already available — moved
    # up from where they used to sit (right before the competitor/sector
    # calls) so all 3 independent enrichment tasks below can be submitted
    # together and run concurrently instead of one after another.
    sector = data.get("sector")
    industry = (dcf.get("industry_benchmarks") or {}).get("industry")

    def _price_history_task() -> tuple[Optional[dict], Optional[dict]]:
        _phc_out, _fvc_out = None, None
        _ttm_records_local = None
        try:
            from app.services.price_history_context_service import build_daily_ttm_records, compute_daily_price_history_context
            _ttm_records_local = build_daily_ttm_records(ticker)
            _phc = compute_daily_price_history_context(_ttm_records_local, scenarios.get("current_price"))
            if _phc:
                _phc_out = {
                    "percentileCheaperThan": _phc["percentile_cheaper_than"],
                    "daysUsed": _phc["days_used"],
                    "todayBucket": _phc["today_bucket"],
                    "buckets": {
                        bucket_key: (
                            {
                                "daysCount": b["days_count"],
                                "timesHigherLater": b["times_price_higher_1y_later"],
                                "medianReturnPct": b["median_forward_return_pct"],
                            } if b else None
                        )
                        for bucket_key, b in (_phc.get("buckets") or {}).items()
                    },
                }
        except Exception as e:
            logger.warning("company_diagnostic(%s): price_history_context not computable: %s", ticker, e)

        try:
            from app.services.price_history_context_service import compute_fair_value_chart_series
            _shadow = _gqv.get("shadow_dual_track") or {}
            _blend = _shadow.get("blend") or {}
            _fvc = compute_fair_value_chart_series(
                _ttm_records_local, scenarios.get("base"),
                earnings_track_multiple=_shadow.get("earnings_track_multiple"),
                earnings_track_weight_pct=_blend.get("earnings_track_weight_pct"),
                fcf_track_value=_shadow.get("fcf_track_value"),
                fcf_track_weight_pct=_blend.get("fcf_track_weight_pct"),
            )
            if _fvc:
                _fvc_out = {
                    "points": _fvc["points"],
                    "effectiveMultiple": _fvc["effective_multiple"],
                    "currentTtmEps": _fvc["current_ttm_eps"],
                }
        except Exception as e:
            logger.warning("company_diagnostic(%s): fair_value_chart not computable: %s", ticker, e)
        return _phc_out, _fvc_out

    _price_history_future = _competitor_future = _sector_future = None
    if skip_comparables:
        # Never submitted to the pool at all — not just discarded after
        # computing — so no real network call (Yahoo price history, FMP/
        # Yahoo peer fetches) is ever issued for these 4 fields.
        price_history_context, fair_value_chart = None, None
    else:
        from app.core.fmp_budget import submit_with_context
        _price_history_future = submit_with_context(_DIAG_ENRICHMENT_POOL, _price_history_task)
        _competitor_future = submit_with_context(_DIAG_ENRICHMENT_POOL, _competitor_comparison, ticker, data, dcf, scenarios, sector, industry, lang)
        _sector_future = submit_with_context(_DIAG_ENRICHMENT_POOL, _sector_comparison, ticker, data, dcf, sector, industry, lang)

        price_history_context, fair_value_chart = _price_history_future.result()
    # Same reliability guard the backfill write path applies before
    # persisting to `company_valuations` (company_valuation_service.py's
    # _anomaly_review_reason) — a gap closed 2026-10-27: AXON's live-built
    # card was presenting an unreliable operating_margin_anchor-derived
    # value as `valid` even though the persisted/backfill path already
    # knew to flag it `under_review`. One shared rule, never two.
    from app.services.company_valuation_service import _anomaly_review_reason, _dual_track_assumptions
    _review_reason = _anomaly_review_reason(scenarios, dcf, ticker=ticker)
    valuation = {
        "conservative": scenarios["bear"],
        "baseFairValue": scenarios["base"],
        "optimistic": scenarios["bull"],
        "currentPrice": scenarios["current_price"],
        # 2026-12-09 (Diego: "quiero que los precios... muestren su
        # movimiento constante del día") — `data["change"]`/`data[
        # "change_pct"]` come from the SAME live quote already fetched for
        # `current_price` (get_fundamental_analysis, fundamental_analysis_
        # service.py) — never a second provider call. None whenever that
        # quote genuinely lacked a prior close (new listing) or the quote
        # call itself failed — never fabricated as 0/"flat".
        "currentPriceChange": data.get("change"),
        "currentPriceChangePercent": data.get("change_pct"),
        "marginOfSafetyPercent": mos,
        "upsidePotentialPercent": calc_upside_potential_pct(scenarios.get("base"), scenarios.get("current_price")),
        "validationStatus": "under_review" if _review_reason else "valid",
        "reviewReason": _review_reason,
        "peCurrent": data.get("pe_ratio"),
        "peHistoricalAvg": historical_median_pe,
        "evFcf": data.get("ev_fcf"),
        "fcfAssumptions": scenarios.get("fcf_assumptions"),
        "waccDetails": scenarios.get("wacc_details"),
        # Dual-track transparency (2026-11-12 audit, same additive-only
        # wiring already used by scenarios_from_fetched_data's persisted
        # `assumptions.dual_track` — reused here, not reimplemented, so both
        # paths describe the exact same real computation the same way).
        # None whenever the dual-track blend itself didn't produce a usable
        # result (REIT sector, legacy/financial-engine ticker like a bank,
        # no real WACC) — never fabricated, never a stale/mismatched value.
        "dualTrack": _dual_track_assumptions(scenarios.get("shadow_dual_track")),
        # Methodology audit round 2 (see /Users/diegoarria/.claude/plans/
        # cosmic-munching-crown.md) — real forward P/E (Yahoo, when the live
        # fetch succeeded) and P/E on earnings-state-normalized EPS, shown
        # alongside the raw GAAP peCurrent above rather than replacing it.
        "peForward": data.get("pe_ratio_forward"),
        "peNormalized": scenarios.get("pe_on_normalized_eps"),
        "fairPeBreakdown": fair_pe_breakdown,
        "classification": _gqv_classification,
        "scenarioBreakdown": scenario_breakdown,
        "priceHistoryContext": price_history_context,
        "fairValueChart": fair_value_chart,
        # Real Wall Street consensus (Finnhub /stock/price-target, already
        # snake_case-normalized by fh_price_target) — powers the hero's
        # scenario-aware "Wall Street" bar. Lost in the same revert that
        # dropped classification/fairPeBreakdown/etc.; restored the same way.
        "analystTarget": data.get("analyst_target"),
        # Internal (not part of the public CompanyDiagnosticData TS type,
        # never rendered directly) — lets the read-time live-price overlay
        # (screener.py's `_with_live_price_diagnostic`, methodology audit
        # round 3) cheaply recompute peCurrent/peNormalized/marginOfSafety
        # from a fresh quote without a second get_fundamental_analysis call.
        "_epsGaap": data.get("latest_eps"),
        "_epsNormalized": (
            (dcf.get("gqv_fair_value") or {}).get("earnings_state") or {}
        ).get("normalized_eps"),
    }
    # None-safe: the core scenario/price numbers must always be real before
    # this card is shown. evFcf is deliberately NOT required here — it's
    # structurally inapplicable to banks/financials (they don't report a
    # traditional operating-company "free cash flow"), so requiring it was
    # silently excluding every financial-sector ticker (confirmed live for
    # GS/WFC) even when everything else about the diagnostic was real and
    # complete; peHistoricalAvg is optional for the same "genuinely often
    # missing, not a data-quality problem" reason (see its own type comment).
    #
    # peCurrent specifically used to be hard-required too, but it's
    # `data.get("pe_ratio")` — None whenever trailing GAAP EPS is <= 0
    # (fundamental_analysis_service.py), which is an ordinary state for a
    # large, normal population of tickers (recent IPOs, names with a
    # one-off GAAP loss/gain, cyclicals in a down year — UBER hit this
    # live: real bear/base/bull fair-value scenarios, but a None peCurrent
    # silently killed the whole card). peForward/peNormalized are real,
    # EPS-sign-independent alternatives already computed above — accept
    # any ONE of the three P/E fields rather than requiring peCurrent by
    # name, same "optional, not gating" treatment evFcf/peHistoricalAvg
    # already get.
    if any(valuation[k] is None for k in ("conservative", "baseFairValue", "optimistic")):
        logger.warning(
            "company_diagnostic(%s): missing scenario value (conservative=%s, base=%s, optimistic=%s)",
            ticker, valuation["conservative"], valuation["baseFairValue"], valuation["optimistic"],
        )
        return None
    # Not required on the relative-valuation fallback path (2026-10-03):
    # that method's whole reason for existing is companies where EPS is
    # negative, which is exactly when all 3 of these are also None —
    # requiring one here would re-404 the very tickers the fallback was
    # built to rescue (RIVN/LCID/PLUG/MSTR confirmed live).
    if (
        scenarios.get("source") != "relative_valuation"
        and valuation["peCurrent"] is None and valuation["peForward"] is None and valuation["peNormalized"] is None
    ):
        logger.warning("company_diagnostic(%s): all 3 P/E fields are None (peCurrent/peForward/peNormalized)", ticker)
        return None

    # Optional, not gating: `_find_peers` matches on UNIVERSE's broad GICS
    # `sector` field, while `sector` here is Finnhub's much more granular
    # `finnhubIndustry` string ("Commercial Services & Supplies" vs.
    # "Industrials") — a pre-existing mismatch that already leaves
    # `relative_valuation`/`industry_benchmarks` None for plenty of real
    # tickers (confirmed live for CPRT itself). Rather than block the whole
    # card on that unrelated gap, the competitor section is simply omitted
    # when no real peer is found — same "insufficient_data per-field, never
    # block everything for one missing enrichment" discipline the rest of
    # this pipeline already uses for relative/historical valuation.
    #
    # Both futures were submitted way up above (right by sector/industry's
    # first computation) so they've been running concurrently with
    # price_history_context/fair_value_chart and all the CPU-only dict
    # formatting in between — .result() here usually just collects an
    # already-finished (or nearly finished) computation instead of waiting
    # for it to start. `skip_comparables=True` never submitted either
    # future (both stayed None) — same honest omission as "no real peer
    # found", just decided up front instead of discovered after a real
    # fetch.
    competitor_comparison = _competitor_future.result() if _competitor_future else None
    sector_comparison = _sector_future.result() if _sector_future else None

    return {
        "ticker": ticker.upper(),
        "companyName": data.get("company_name") or ticker.upper(),
        "sector": sector or _na(lang),
        "exchange": data.get("exchange") or _na(lang),
        "score": overall_score,
        "scoreLabel": _score_label(overall_score, mos, lang),
        "pillarScores": pillar_scores,
        "badges": _badges(data=data, scenarios=scenarios, dcf=dcf, lang=lang),
        "revenueBreakdown": revenue_breakdown,
        "moatPoints": _moat_points(data, dcf, lang),
        "competitorComparison": competitor_comparison,
        "sectorComparison": sector_comparison,
        "financialHealth": financial_health,
        "financialTrends": financial_trends,
        "roicAdjustedForBuybacks": roic_adjusted_for_buybacks,
        "valuation": valuation,
        # Real, computed caution note — e.g. the REIT FFO/AFFO gap, or the
        # financial-sector `valuation_sanity_warning` (implied P/B too far
        # from real/peer multiples, confirmed live for BRK.B 2026-08-19).
        # Was already computed by fundamental_analysis_service.py but only
        # ever reached the RETIRED legacy GQV panel (shared.tsx) — this is
        # the only path that reaches the current, only-active diagnostic UI.
        # When the relative-valuation fallback (2026-10-03) is what
        # produced the scenarios above, that takes priority over any
        # pre-existing note (e.g. the REIT one) — it's the more specific,
        # more immediately relevant explanation for what the user is
        # looking at on THIS particular card.
        "sectorModelNote": (
            {
                "sector_type": "relative_valuation",
                "detalle": (
                    f"El motor principal de Nuvos no pudo construir un Fair Value para {ticker.upper()} "
                    "(ganancias o flujo de caja negativos, un estado común en empresas en etapa de crecimiento "
                    "o en un año cíclico difícil). Este valor viene de un método alternativo real: comparar "
                    f"sus múltiplos (precio/ingresos u otros) contra los de {rv_peer_count} empresas "
                    "comparables reales del mismo sector — no de un modelo de flujo de caja descontado. "
                    "Es una referencia honesta, pero con menos certeza que el motor principal."
                    if lang == "es" else
                    f"Nuvos' primary engine couldn't build a Fair Value for {ticker.upper()} (negative "
                    "earnings or cash flow, common for early-growth companies or a tough cyclical year). This "
                    f"value comes from a real alternative method instead: comparing its multiples (price/sales "
                    f"or others) against {rv_peer_count} real comparable companies in the same sector — not a "
                    "discounted cash flow model. It's an honest reference, but less certain than the primary engine."
                ),
            }
            if scenarios.get("source") == "relative_valuation"
            else dcf.get("sector_model_note")
        ),
        # investmentThesis / noiseVsReality / actionPlan attached by the caller.
    }
