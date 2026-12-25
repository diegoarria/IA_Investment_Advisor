"""
REIT FFO/AFFO Engine — Fase 1 of the standalone REIT valuation initiative
(see docs/NUVOS_RADAR_FFO_AFFO_REIT_ENGINE_PLAN.md). NOT YET WIRED into
`company_valuation_service.py` or `dcf_engine.py`'s `is_reit_sector`
branch — that integration is Fase 2 of the plan, a separate, explicitly
authorized step. This module stands alone and touches nothing else.

Why this exists: `dcf_engine.is_reit_sector` deliberately routes every
real REIT to `insufficient_data` instead of a standard FCF-DCF, because
GAAP depreciation on real property is a known economic distortion for
this asset class (buildings typically appreciate, not depreciate, over
a REIT's holding period) — see that function's docstring. FFO (Nareit-
standard: Net Income + D&A on real estate − gain/loss on property sales)
and AFFO (FFO − recurring maintenance capex − straight-line rent
adjustment) are the real, industry-standard substitutes.

Fase 0 (2026-12-25) confirmed via live FMP calls against 5 pilot REITs
(O, PLD, EQIX, AVB, VICI) across distinct GICS REIT sub-industries that:
  - FMP's "clean" endpoints (income-statement, cash-flow-statement,
    ratios, key-metrics) expose NONE of FFO/AFFO's components.
  - FMP's `*-as-reported` endpoints (raw XBRL tags, one JSON blob per
    filer) DO carry gain/loss-on-sale, capex, and (sometimes) straight-
    line-rent data — but each filer tags the SAME economic concept with
    a DIFFERENT XBRL tag name (confirmed: O/AVB use
    `gainlossonsaleofproperties`, PLD splits the concept across two tags,
    EQIX uses `gainlossondispositionofassets1`). There is no single
    universal tag name — hence the explicit candidate-tag lists below
    instead of one hardcoded field name.
  - The straight-line-rent adjustment was explicitly tagged in only 1 of
    5 pilots (PLD). For the rest, this module omits it with an explicit,
    disclosed note rather than silently treating it as zero or blocking
    AFFO entirely — same honest-disclosure discipline this project
    already applies to MSCI's negative equity and VALE's Brumadinho
    litigation (never hide a real limitation, never fabricate a number).
  - VICI had no gain/loss-on-sale tag at all in the period checked — a
    real, structural fact (its portfolio is mostly financing-lease
    triple-net lease arrangements with infrequent property dispositions
    and tenant-borne maintenance capex), not a missing-data gap. This
    module treats an unmatched tag as "not present this period" (value
    0, flagged `under_review`-worthy if it's the ONLY issue) rather than
    as a hard failure — the alternative (assuming every REIT must have
    every tag) would wrongly block VICI and similar triple-net REITs
    forever.
"""
from __future__ import annotations

import logging
from typing import Optional

import requests

from app.core.cache import cache_get, cache_set
from app.services.valuation.dcf_engine import recency_weighted_average
from app.services.valuation.numeric_helpers import _num

logger = logging.getLogger(__name__)

FMP_BASE = "https://financialmodelingprep.com/stable"
_REQ_TIMEOUT_S = 14

# Candidate XBRL tag names for each FFO/AFFO component, built from the
# real tags observed across the 5 Fase 0 pilot REITs. A ticker's filing
# may match zero, one, or several of these per component (PLD genuinely
# splits "gain on sale" across two separate tags that both count toward
# the same adjustment) — every matched tag's value is SUMMED, never just
# the first hit, so a split disclosure doesn't silently lose half the
# adjustment.
GAIN_LOSS_ON_SALE_TAGS = (
    "gainlossonsaleofproperties",
    "gainlossondispositionofassets1",
    "gainlossondispositionofassets",
    "gainsondispositionsofdevelopmentpropertiesandlandnet",
    "gainsonotherdispositionsofinvestmentsinrealestatenet",
    "gainslossesonsalesofinvestmentrealestate",
    # Found during Fase 4 (2026-12-25) auditing ARE — a 5th real variant
    # of the same concept, not caught by any of the 6 Fase 0 pilots.
    "gainlossondispositionofrealestatediscontinuedoperations",
)

# Nareit's official FFO definition adds back impairment write-downs of
# DEPRECIABLE REAL ESTATE (alongside D&A and excluding gain/loss on sale)
# — this project's own Fase 1 build missed that third component entirely
# until Fase 4's full-universe pilot (2026-12-25) caught it on ARE
# (Alexandria Real Estate Equities): a real $2.2B impairment charge in
# FY2025 drove a GAAP net loss of -$8.44/share, but ARE's own reported
# "FFO per share, as adjusted" was still a POSITIVE $9.01 — confirmed via
# ARE's own Q4/FY2025 earnings release. Without this add-back, `compute_
# ffo` turned ARE's FFO negative (a sign flip, not just an approximation
# error) purely because of this missing component — the kind of error
# this project's own "never fabricate, never silently ship a known-wrong
# number" discipline exists to catch before anything gets published.
IMPAIRMENT_OF_REAL_ESTATE_TAGS = (
    "impairmentofrealestate",
)

MAINTENANCE_CAPEX_TAGS = (
    "paymentsforcapitalimprovements",
    "paymentsforcapitalimprovementsnonrealestate",
    "paymentforpropertyimprovements",
    "paymentsforleasingcostscommissionsandtenantimprovements",
)

GROWTH_CAPEX_TAGS = (
    "paymentstoacquirerealestate",
    "paymentstoacquirecommercialrealestate",
    "paymentstodeveloprealestateassets",
    "paymentstoacquireotherrealestate",
    "paymentstoacquireotherpropertyplantandequipment",
)

STRAIGHT_LINE_RENT_TAGS = (
    "straightlinerentsandamortizationofaboveandbelowmarketleases",
)

# D&A tag names observed directly on the cash-flow-statement-as-reported
# blob — used only as a fallback when the caller doesn't already have a
# clean D&A figure from the standard income-statement fetch (which every
# existing call site in this codebase already has via
# financial_data_service.get_income_statement_annual).
DEPRECIATION_AMORTIZATION_TAGS = (
    "depreciationdepletionandamortization",
    "depreciationandamortization",
    "depreciationamortizationandaccretionnet",
    "depreciation",
    # Found during Fase 4b's full-universe P/FFO rollout (2026-12-25)
    # auditing Health Care REITs: VTR/WELL report their ENTIRE D&A under
    # this single "other" tag (no separate base D&A tag at all in their
    # as-reported cash-flow blob), and CTRE uses its own one-off,
    # fully-descriptive tag name for the same concept.
    "otherdepreciationandamortization",
    "depreciationandamortizationincludingbelowmarketgroundleasesexcludingamortizationofdeferredfinancingcosts",
    # Found during the same Fase 4b rollout auditing Retail REITs: FRT's
    # as-reported cash-flow blob only ever has this one D&A-concept tag.
    "adjustmentdepreciationandamortization",
    # SPG's own one-off D&A tag name, same rollout.
    "depreciationandamortizationcashflows",
    # EPR used this tag 2020-2022, then switched to the standard
    # "depreciationandamortization" from 2023 on — both needed to cover
    # its full historical series.
    "depreciationandamortcontanddiscops",
    # ELS's own tag name across its whole available series.
    "depreciationamortizationandaccretionincludingcorporateassetsnet",
    # AMT switched to this tag in its 2024/2025 filings (previously
    # "depreciationamortizationandaccretionnet", already listed above).
    "depreciationamortizationandaccretionincludingdiscontinuedoperations",
    # RYN's own tag name (2020-2024); it split into continuing/discontinued
    # variants in its 2025 filing — both summed, never just the first.
    "depreciationdepletionandamortizationexcludinglargedispositions",
    "depreciationdepletionandamortizationexcludinglargedispositionscontinuingoperations",
    "depreciationdepletionandamortizationexcludinglargedispositionsdiscontinuedoperations",
)

# Maps an internal (lowercased) D&A tag to the STANDARD us-gaap XBRL
# concept name SEC EDGAR's companyconcept API expects — only tags
# confirmed to be real, filer-agnostic us-gaap taxonomy elements, never
# a one-off custom/extension tag (SPG/FRT/EPR/etc. above), which SEC's
# API simply has no data for (see `get_annual_concept_value`'s own
# graceful None return in that case).
_DA_TAG_TO_SEC_CONCEPT = {
    "depreciation": "Depreciation",
    "depreciationandamortization": "DepreciationAndAmortization",
    "depreciationdepletionandamortization": "DepreciationDepletionAndAmortization",
    "depreciationamortizationandaccretionnet": "DepreciationAmortizationAndAccretionNet",
}

# Net-income-attributable-to-common tag names, observed on
# `income-statement-as-reported` across the 5 Fase 0 pilots (2026-12-25,
# Fase 4b historical-band build) — ordered by preference, NOT summed like
# the REIT-specific tags above: these are different definitions of the
# SAME concept (total profit vs. profit attributable to common after
# non-controlling interests), and summing them would double-count. First
# match wins. `netincomelossavailabletocommonstockholdersbasic` is
# preferred because it's the figure EPS is actually based on (confirmed:
# PLD's `profitloss` $1.248B vs `netincomeloss` $3.409B diverge hugely —
# PLD has large joint-venture noncontrolling interests — while AVB's own
# `netincomeloss` tag is simply absent that period, falling through to
# the next candidate). Must stay consistent with the net income figure
# `fundamental_analysis_service.py`'s live REIT branch already feeds into
# `compute_ffo` (`ni_valid[-1]`, the clean endpoint's "Net Income" — which
# itself is net of noncontrolling interests) so the historical band's own
# multiples are computed the same way the live, current-period FFO is.
NET_INCOME_ATTRIBUTABLE_TAGS = (
    "netincomelossavailabletocommonstockholdersbasic",
    "netincomeloss",
    "profitloss",
)

EPS_DILUTED_TAGS = (
    "earningspersharediluted",
    "earningspersharebasic",
    # KIM's as-reported income statement has no `earningspersharediluted`/
    # `earningspersharebasic` tag at all — it reports EPS only under its
    # "income from continuing operations" variants (found during Fase 4b's
    # full-universe rollout, 2026-12-25).
    "incomelossfromcontinuingoperationsperdilutedshare",
    "incomelossfromcontinuingoperationsperbasicshare",
)


def _sum_matched_tags(data: dict, tags: tuple[str, ...]) -> tuple[Optional[float], list[str]]:
    """Sums every tag in `tags` that's present with a numeric value in
    `data`. Returns (None, []) — not (0.0, []) — when nothing matched, so
    callers can distinguish "confirmed zero this period" (future: a
    matched tag worth 0) from "no matching tag found at all" (current
    behavior of every real filer checked in Fase 0 for most components)."""
    matched = [t for t in tags if t in data and _num(data[t]) is not None]
    if not matched:
        return None, []
    return sum(_num(data[t]) for t in matched), matched


def _as_reported_cache_key(ticker: str, statement: str) -> str:
    return f"reit_ffo:as_reported:{statement}:{ticker.upper()}"


def _fetch_as_reported_raw(ticker: str, statement: str, limit: int) -> list[dict]:
    """Shared HTTP/cache/budget plumbing for both the single-period
    (`fetch_as_reported_statement`) and multi-period
    (`fetch_as_reported_statement_series`, Fase 4b) fetchers — one cache
    key per (ticker, statement, limit) combination so a 1-period and a
    6-period fetch for the same ticker never collide or shadow each
    other. Returns the raw list of `{"date", "fiscalYear", "data"}`
    period dicts FMP returns (newest-first), or `[]` on any failure."""
    from app.core.config import settings
    from app.core.fmp_budget import fmp_call_allowed
    import os

    cache_key = f"{_as_reported_cache_key(ticker, statement)}:limit{limit}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached

    fmp_key = settings.fmp_api_key or os.getenv("FMP_API_KEY", "")
    if not fmp_key:
        return []
    if not fmp_call_allowed():
        logger.warning("reit_ffo_engine: FMP budget exhausted, skipping %s for %s", statement, ticker)
        return []

    try:
        r = requests.get(
            f"{FMP_BASE}/{statement}",
            params={"symbol": ticker.upper(), "limit": limit, "apikey": fmp_key},
            timeout=_REQ_TIMEOUT_S,
        )
        payload = r.json()
    except Exception as exc:
        logger.debug("reit_ffo_engine: %s fetch failed for %s: %s", statement, ticker, exc)
        return []

    if not isinstance(payload, list):
        payload = []
    cache_set(cache_key, payload, ttl=24 * 3600)
    return payload


def fetch_as_reported_statement(ticker: str, statement: str) -> Optional[dict]:
    """statement is "income-statement-as-reported" or
    "cash-flow-statement-as-reported". Returns the raw `data` dict (the
    XBRL tag -> value mapping for the latest annual period) or None on
    any failure — callers treat None as "component unavailable", never
    as a crash."""
    payload = _fetch_as_reported_raw(ticker, statement, limit=1)
    if not payload:
        return None
    data = payload[0].get("data")
    return data if isinstance(data, dict) else None


def fetch_as_reported_statement_series(ticker: str, statement: str, limit: int = 6) -> list[dict]:
    """Like `fetch_as_reported_statement` but returns up to `limit` real
    annual periods (each `{"date": "YYYY-MM-DD", "data": {...}}`),
    oldest-first — powers `compute_historical_pffo_band`'s own-history
    multiple reconstruction. Confirmed in Fase 4b (2026-12-25) that FMP's
    `*-as-reported` endpoints return up to 10 real annual periods for a
    REIT (tested against O) — some filers have real gaps (O's own series
    jumps straight from FY2017 to FY2015, skipping FY2016 entirely; this
    is the filer's own real data, not a bug to paper over), so callers
    must key off each period's own `date`, never assume contiguous years
    or a fixed-length list."""
    payload = _fetch_as_reported_raw(ticker, statement, limit=limit)
    periods = []
    for row in payload:
        data = row.get("data")
        date = row.get("date")
        if isinstance(data, dict) and date:
            periods.append({"date": date, "data": data})
    return list(reversed(periods))  # oldest -> newest, matching recency_weighted_average's convention


def compute_ffo(
    ticker: str,
    net_income: Optional[float],
    depreciation_and_amortization: Optional[float],
    *,
    as_reported_cashflow: Optional[dict] = None,
) -> dict:
    """Nareit-standard FFO = Net Income + D&A (real estate) − gain on
    property sales (+ loss) + impairment write-downs of depreciable real
    estate. `net_income`/`depreciation_and_amortization`
    are expected from the caller's existing clean income-statement fetch
    (financial_data_service.get_income_statement_annual) — this function
    does not re-fetch them, only the REIT-specific adjustment, which has
    no equivalent in the clean endpoints at all (confirmed in Fase 0).

    `as_reported_cashflow` is the `data` dict from
    `fetch_as_reported_statement(ticker, "cash-flow-statement-as-reported")`
    — callers that already have it (e.g. batch jobs fetching once per
    ticker) should pass it in; omitted, this function fetches it itself.

    Returns a dict with the computed value, every component used, which
    tags matched, a confidence tier, and plain-language disclosure notes
    — never just a bare number, matching this project's standing rule
    that every valuation carries its own traceability."""
    notes: list[str] = []

    if net_income is None or depreciation_and_amortization is None:
        return {
            "ffo": None,
            "confidence": "insufficient_data",
            "components": {
                "net_income": net_income,
                "depreciation_and_amortization": depreciation_and_amortization,
                "gain_loss_on_sale_of_properties": None,
                "impairment_of_real_estate": None,
            },
            "tags_matched": {"gain_loss_on_sale": [], "impairment_of_real_estate": []},
            "notes": ["Falta net income o depreciación/amortización — no se puede calcular FFO."],
        }

    if as_reported_cashflow is None:
        as_reported_cashflow = fetch_as_reported_statement(ticker, "cash-flow-statement-as-reported")

    gain_loss, gain_loss_tags = (None, [])
    impairment, impairment_tags = (None, [])
    if as_reported_cashflow:
        gain_loss, gain_loss_tags = _sum_matched_tags(as_reported_cashflow, GAIN_LOSS_ON_SALE_TAGS)
        impairment, impairment_tags = _sum_matched_tags(as_reported_cashflow, IMPAIRMENT_OF_REAL_ESTATE_TAGS)

    confidence = "valid"
    if gain_loss is None:
        gain_loss = 0.0
        confidence = "under_review"
        notes.append(
            "No se encontró una etiqueta XBRL de ganancia/pérdida en venta de propiedades este período — "
            "puede ser que no hubo ventas de propiedades (caso real, ej. REITs triple-net-lease con pocas "
            "disposiciones), o que el dato no está disponible en el feed. FFO calculado sin este ajuste."
        )
    else:
        notes.append(f"Ganancia/pérdida en venta de propiedades detectada vía: {', '.join(gain_loss_tags)}.")

    if impairment is None:
        impairment = 0.0
    else:
        notes.append(
            f"Impairment de bienes raíces detectado y sumado de vuelta (estándar Nareit) vía: "
            f"{', '.join(impairment_tags)} (${impairment:,.0f})."
        )

    ffo = net_income + depreciation_and_amortization - gain_loss + impairment

    return {
        "ffo": round(ffo, 2),
        "confidence": confidence,
        "components": {
            "net_income": net_income,
            "depreciation_and_amortization": depreciation_and_amortization,
            "gain_loss_on_sale_of_properties": gain_loss,
            "impairment_of_real_estate": impairment,
        },
        "tags_matched": {"gain_loss_on_sale": gain_loss_tags, "impairment_of_real_estate": impairment_tags},
        "notes": notes,
    }


def compute_affo(ffo_result: dict, *, as_reported_cashflow: Optional[dict] = None, ticker: Optional[str] = None) -> dict:
    """AFFO = FFO − capex de mantenimiento recurrente − ajuste por
    alquiler lineal (straight-line rent). Builds on an already-computed
    `ffo_result` (from `compute_ffo`) — never recomputes FFO itself, so
    the two can never silently disagree.

    Fase 0 found the straight-line-rent tag explicitly present in only 1
    of 5 pilots — when absent, this omits that specific adjustment with
    a disclosed note instead of treating it as zero silently or refusing
    to compute AFFO at all. Maintenance capex absent entirely (e.g. a
    true triple-net-lease REIT where the tenant bears capex) is treated
    as a real zero, not a data gap — same reasoning as VICI in Fase 0."""
    if ffo_result.get("ffo") is None:
        return {
            "affo": None,
            "confidence": "insufficient_data",
            "components": {},
            "tags_matched": {},
            "notes": ["FFO no disponible — AFFO requiere un FFO válido como base."],
        }

    if as_reported_cashflow is None and ticker:
        as_reported_cashflow = fetch_as_reported_statement(ticker, "cash-flow-statement-as-reported")

    maintenance_capex, maintenance_tags = (0.0, [])
    straight_line_rent, sl_tags = (None, [])
    if as_reported_cashflow:
        matched_capex, maintenance_tags = _sum_matched_tags(as_reported_cashflow, MAINTENANCE_CAPEX_TAGS)
        maintenance_capex = matched_capex if matched_capex is not None else 0.0
        straight_line_rent, sl_tags = _sum_matched_tags(as_reported_cashflow, STRAIGHT_LINE_RENT_TAGS)

    notes = list(ffo_result.get("notes", []))
    confidence = ffo_result.get("confidence", "valid")

    if not maintenance_tags:
        notes.append(
            "No se encontró capex de mantenimiento recurrente en el feed — puede ser una característica real "
            "del modelo de negocio (ej. REIT triple-net-lease donde el inquilino paga el capex), tratado aquí "
            "como $0, no como dato faltante."
        )
    else:
        notes.append(f"Capex de mantenimiento recurrente detectado vía: {', '.join(maintenance_tags)}.")

    if straight_line_rent is None:
        straight_line_rent = 0.0
        notes.append(
            "Ajuste por alquiler lineal (straight-line rent) NO disponible en el feed para este ticker — "
            "omitido del cálculo de AFFO (aproximación declarada, no un valor inventado). AFFO puede diferir "
            "del AFFO que la propia empresa reporta en su earnings release, que usa su propia definición "
            "no estandarizada."
        )
    else:
        notes.append(f"Ajuste por alquiler lineal detectado vía: {', '.join(sl_tags)}.")

    affo = ffo_result["ffo"] - maintenance_capex - straight_line_rent

    return {
        "affo": round(affo, 2),
        "confidence": confidence,
        "components": {
            "ffo": ffo_result["ffo"],
            "maintenance_capex": maintenance_capex,
            "straight_line_rent_adjustment": straight_line_rent,
        },
        "tags_matched": {"maintenance_capex": maintenance_tags, "straight_line_rent": sl_tags},
        "notes": notes,
    }


# GICS REIT sub-industry -> real tickers, extracted verbatim from
# screener.py's curated UNIVERSE (2026-12-25) — same grouping that
# already disambiguates REITs at the coarse-sector level (see
# fundamental_analysis_service.py's `_fin_industry` comment on why the
# granular GICS sub-industry, not the bare "Real Estate" sector, is what
# correctly separates e.g. Retail REITs from Data Center REITs for
# comparable-multiple purposes). Mortgage REITs (NLY, STWD) excluded on
# purpose — different business model (interest-rate spread on a levered
# MBS/mortgage book, not FFO/AFFO), explicitly out of scope per the plan
# doc's Fase 5 section. Kept here (not in fundamental_analysis_service.py)
# so this module stays the single source of truth for REIT peer grouping.
REIT_SUBINDUSTRY_PEERS: dict[str, list[str]] = {
    "Data Center REITs": ["DLR", "EQIX"],
    "Health Care REITs": ["DOC", "VTR", "WELL", "AHR", "CTRE", "HR", "OHI", "SBRA"],
    "Hotel & Resort REITs": ["HST", "VICI", "PK"],
    "Industrial REITs": ["PLD", "CUBE", "EGP", "FR", "REXR", "STAG"],
    "Multi-Family Residential REITs": ["AVB", "CPT", "EQR", "ESS", "MAA", "UDR", "IRT"],
    "Office REITs": ["ARE", "BXP", "CDP", "CUZ", "KRC", "VNO"],
    "Other Specialized REITs": ["IRM", "EPR", "GLPI", "LAMR"],
    "Retail REITs": ["FRT", "KIM", "O", "REG", "SPG", "ADC", "BRX", "KRG", "NNN"],
    "Self-Storage REITs": ["EXR", "PSA"],
    "Single-Family Residential REITs": ["INVH", "AMH", "ELS"],
    "Telecom Tower REITs": ["AMT", "CCI", "SBAC"],
    "Timber REITs": ["WY", "RYN"],
}

_MIN_HISTORICAL_PFFO_YEARS = 5  # same gate historical_valuation_service.py uses — never build a "history" claim off fewer real data points


def compute_historical_pffo_band(ticker: str, years: int = 6) -> dict:
    """Own-history P/FFO reconstruction — the REIT-specific counterpart
    to `historical_valuation_service.compute_historical_valuation`, same
    real-price-at-real-fiscal-year-end technique
    (`financial_data_service.get_historical_prices_near_dates`, one real
    FMP call for the whole date range, never an estimated price), applied
    to FFO instead of EPS/EBITDA/FCF.

    Each period's own FFO is computed by calling `compute_ffo` with THAT
    period's own net income, D&A, and REIT-specific adjustments — never
    today's figures scaled backward. Implied per-period shares outstanding
    are backed out the same way `historical_valuation_service.py` already
    does it (net income ÷ diluted EPS) since no separate historical-
    shares-outstanding series exists on any provider here.

    Returns `{"historical_pffo_multiples": [(i, multiple), ...], "periods_used": int, "notes": [...]}`.
    `historical_pffo_multiples` is `[]` (never fabricated) when fewer
    than `_MIN_HISTORICAL_PFFO_YEARS` real (price, FFO) pairs exist — a
    recent IPO, a REIT not yet covered that far back, or a real gap year
    (confirmed on O: FY2016 is simply absent from FMP's own filing
    series) thinning the usable count below the floor."""
    from app.services.financial_data_service import get_historical_prices_near_dates
    from app.services.sec_edgar_service import get_annual_concept_value

    income_periods = fetch_as_reported_statement_series(ticker, "income-statement-as-reported", limit=years)
    cashflow_periods = fetch_as_reported_statement_series(ticker, "cash-flow-statement-as-reported", limit=years)
    cashflow_by_date = {p["date"]: p["data"] for p in cashflow_periods}

    dates = [p["date"] for p in income_periods if p["date"] in cashflow_by_date]
    if len(dates) < _MIN_HISTORICAL_PFFO_YEARS:
        return {
            "historical_pffo_multiples": [],
            "periods_used": len(dates),
            "notes": [
                f"Solo {len(dates)} período(s) real(es) con datos de ingreso Y flujo de caja disponibles — "
                f"se requieren al menos {_MIN_HISTORICAL_PFFO_YEARS} para construir una banda histórica de P/FFO."
            ],
        }

    prices_by_date = get_historical_prices_near_dates(ticker, dates)

    multiples: list[tuple[int, float]] = []
    skipped = []
    excluded_negative_da = []
    sec_corrections = []
    idx = 0
    for p in income_periods:
        date = p["date"]
        if date not in cashflow_by_date:
            continue
        hist_price = prices_by_date.get(date)
        income_data = p["data"]
        cashflow_data = cashflow_by_date[date]

        net_income = None
        for tag in NET_INCOME_ATTRIBUTABLE_TAGS:
            if tag in income_data and _num(income_data[tag]) is not None:
                net_income = _num(income_data[tag])
                break
        eps = None
        for tag in EPS_DILUTED_TAGS:
            if tag in income_data and _num(income_data[tag]):
                eps = _num(income_data[tag])
                break
        da, da_tags = _sum_matched_tags(cashflow_data, DEPRECIATION_AMORTIZATION_TAGS)

        if hist_price is None or net_income is None or not eps or da is None:
            skipped.append(date)
            idx += 1
            continue

        # SEC EDGAR cross-validation (Fase 3C): FMP's as-reported feed is
        # confirmed (PLD FY2019/FY2022 sign-flipped; INVH FY2017/2021/
        # 2022/2024 wrong magnitude entirely) to intermittently misreport
        # this exact figure for some REITs/years. When exactly one
        # STANDARD (non-custom) us-gaap D&A tag matched above, SEC's own
        # companyconcept API — the real filed number, not a third-party
        # re-extraction — is checked and, if available, REPLACES FMP's
        # value here (never just flagged/excluded) since it's ground
        # truth, not a heuristic. Returns None (left as FMP reported it)
        # whenever the ticker has no SEC CIK mapping, the concept is a
        # one-off custom tag with no SEC data, or no matching period
        # exists — never fabricated, never a silent no-op either (logged
        # below in `sec_corrections`).
        if len(da_tags) == 1 and da_tags[0] in _DA_TAG_TO_SEC_CONCEPT:
            sec_da = get_annual_concept_value(ticker, _DA_TAG_TO_SEC_CONCEPT[da_tags[0]], date)
            if sec_da is not None and sec_da != da:
                sec_corrections.append((date, da, sec_da))
                da = sec_da

        # Historical-integrity guard: D&A is a GAAP add-back and cannot be
        # negative. A handful of REIT as-reported filings (confirmed on PLD
        # FY2019/FY2022, both post-acquisition restatement periods) report a
        # negative D&A figure that — left in — produces an economically
        # impossible P/FFO multiple for that single period and, because the
        # historical band uses recency-weighting, disproportionately distorts
        # the blended anchor. This period is excluded from the HISTORICAL
        # anchor only; it never touches `compute_ffo`'s current-period result
        # for any ticker, and periods with valid (>= 0) D&A are never altered.
        if da < 0:
            excluded_negative_da.append(date)
            idx += 1
            continue

        implied_shares = net_income / eps
        if not implied_shares or implied_shares <= 0:
            skipped.append(date)
            idx += 1
            continue

        period_ffo = compute_ffo(ticker, net_income, da, as_reported_cashflow=cashflow_data)
        ffo_per_share = (period_ffo.get("ffo") or 0) / implied_shares if period_ffo.get("ffo") is not None else None
        if ffo_per_share and ffo_per_share > 0:
            multiples.append((idx, hist_price / ffo_per_share))
        else:
            skipped.append(date)
        idx += 1

    notes = [f"{len(multiples)} de {len(dates)} períodos reales usados para la banda histórica de P/FFO."]
    if skipped:
        notes.append(f"Períodos omitidos (datos insuficientes ese año): {', '.join(skipped)}.")
    if sec_corrections:
        notes.append(
            "D&A corregido con SEC EDGAR (fuente primaria, no FMP): "
            + "; ".join(f"{d} ({fmp_val:,.0f} → {sec_val:,.0f})" for d, fmp_val, sec_val in sec_corrections)
            + "."
        )
    if excluded_negative_da:
        notes.append(
            f"Períodos excluidos del ancla histórica por D&A negativo (valor contablemente imposible, "
            f"no sustituido por cero, sin corrección SEC disponible): {', '.join(excluded_negative_da)}."
        )

    result = {
        "historical_pffo_multiples": multiples,
        "periods_used": len(multiples),
        "periods_excluded_negative_da": excluded_negative_da,
        "periods_corrected_sec_edgar": [d for d, _, _ in sec_corrections],
        "notes": notes,
    }
    if len(multiples) < _MIN_HISTORICAL_PFFO_YEARS:
        result["historical_pffo_multiples"] = []
    return result


def compute_peer_pffo_multiples(ticker: str, peer_tickers: list[str], max_peers: int = 6) -> dict:
    """Current P/FFO for up to `max_peers` real comparables (same GICS
    REIT sub-industry — caller supplies the peer list, e.g. from
    `screener.py`'s curated UNIVERSE grouped by `industry`, same
    convention `relative_valuation_service._find_peers` already uses
    elsewhere in this codebase). Calls the ALREADY-INTEGRATED
    `get_fundamental_analysis` for each peer with
    `_compute_peer_dependent_data=False` (the same recursion-guard
    convention every other peer-fetching call site in this codebase
    uses — see that function's own docstring) so this can never recurse
    into a peer's own peer lookups.

    Returns `{"peer_pffo_multiples": [...], "peers_used": [...], "notes": [...]}`
    — only real, positive multiples from peers whose own FFO/AFFO
    engine run produced a usable `current_pffo_multiple`; a peer that
    fails or has no usable FFO is silently skipped (never substituted
    with an estimate), consistent with this whole engine's discipline."""
    from app.services.fundamental_analysis_service import get_fundamental_analysis

    multiples = []
    peers_used = []
    for peer in peer_tickers[:max_peers]:
        if peer.upper() == ticker.upper():
            continue
        try:
            peer_data = get_fundamental_analysis(peer, _compute_peer_dependent_data=False)
        except Exception as e:
            logger.info("compute_peer_pffo_multiples(%s): peer %s fetch failed: %s", ticker, peer, e)
            continue
        if not peer_data:
            continue
        peer_dcf = peer_data.get("dcf") or {}
        peer_multiple = (peer_dcf.get("ffo_affo") or {}).get("current_pffo_multiple")
        if peer_multiple and peer_multiple > 0:
            multiples.append(peer_multiple)
            peers_used.append(peer)

    notes = [f"{len(multiples)} de {min(len(peer_tickers), max_peers)} comparables con P/FFO real usable: {', '.join(peers_used) or 'ninguno'}."]
    return {"peer_pffo_multiples": multiples, "peers_used": peers_used, "notes": notes}


def compute_relative_pffo_valuation(
    historical_pffo_multiples: list[tuple[int, float]],
    current_ffo_per_share: Optional[float],
    *,
    peer_pffo_multiples: Optional[list[float]] = None,
) -> dict:
    """Relative valuation via P/FFO — the REIT-standard analogue of P/E.
    `historical_pffo_multiples` is the REIT's own trailing (period_index,
    price/FFO-per-share) pairs, oldest first; reuses
    `dcf_engine.recency_weighted_average` (the exact same weighting this
    project already uses for operating margin and reinvestment-rate
    anchors) so a genuinely improving/deteriorating multiple trend isn't
    diluted by a flat average over stale years.

    `peer_pffo_multiples` (optional) is a plain list of comparable REITs'
    current P/FFO, same GICS sub-industry — simple-averaged in alongside
    the own-history anchor when provided, since full peer-fetching
    infrastructure is Fase 2/3 scope, not this module's."""
    if current_ffo_per_share is None or current_ffo_per_share <= 0:
        return {
            "fair_value_per_share": None,
            "confidence": "insufficient_data",
            "notes": ["FFO por acción no disponible o no positivo — no se puede aplicar un múltiplo P/FFO."],
        }

    own_history_anchor = recency_weighted_average(historical_pffo_multiples)
    notes = []

    if own_history_anchor is None and not peer_pffo_multiples:
        return {
            "fair_value_per_share": None,
            "confidence": "insufficient_data",
            "notes": ["Sin historial propio de P/FFO ni comparables — no hay ancla para un múltiplo relativo."],
        }

    anchors = []
    if own_history_anchor is not None:
        anchors.append(own_history_anchor)
        notes.append(f"Ancla propia (P/FFO histórico, ponderado por recencia): {round(own_history_anchor, 2)}x.")
    if peer_pffo_multiples:
        peer_avg = sum(peer_pffo_multiples) / len(peer_pffo_multiples)
        anchors.append(peer_avg)
        notes.append(f"Ancla de comparables (misma sub-industria GICS, {len(peer_pffo_multiples)} pares): {round(peer_avg, 2)}x.")

    blended_multiple = sum(anchors) / len(anchors)
    fair_value = blended_multiple * current_ffo_per_share

    return {
        "fair_value_per_share": round(fair_value, 2),
        "pffo_multiple_used": round(blended_multiple, 2),
        "confidence": "valid",
        "notes": notes,
    }


def check_structural_rerating(
    current_pffo_multiple: Optional[float],
    historical_pffo_multiples: list[tuple[int, float]],
) -> Optional[str]:
    """Fase 3C, Part D (Fase 3A audit — VTR/WELL). Never ticker-specific:
    fires for ANY REIT whose LIVE P/FFO multiple exceeds the ENTIRE
    historical band used to build its own-history anchor. Never changes
    the calculation or the MOS (no clipping, no engine change) — this is
    purely a disclosed caveat, since a pure reversion-to-own-history
    model can't tell "overvalued" apart from "the market structurally
    re-rated this stock." Confirmed on VTR (30.24x live vs. a 13.02x-
    22.09x historical band) and WELL (63.68x live vs. 20.13x-41.40x),
    both real, clean data with no bug behind either case.

    Returns the disclosure string, or None when the live multiple is
    within (or below) its own historical band, or when either input is
    missing (never fabricated off partial data)."""
    hist_vals = [m for _, m in historical_pffo_multiples]
    if not hist_vals or not current_pffo_multiple or current_pffo_multiple <= max(hist_vals):
        return None
    return (
        f"⚠️ El múltiplo P/FFO actual ({current_pffo_multiple}x) supera todo el rango histórico propio "
        f"usado por este modelo ({min(hist_vals):.2f}x–{max(hist_vals):.2f}x, {len(hist_vals)} "
        "períodos reales). Esto puede reflejar una revalorización estructural real del sector "
        "(por ejemplo, una recuperación o un cambio de ciclo) que un modelo de reversión al "
        "propio pasado no está capturando. El resultado de Fair Value/MOS mostrado NO debe "
        "leerse como una certeza de sobrevaloración."
    )
