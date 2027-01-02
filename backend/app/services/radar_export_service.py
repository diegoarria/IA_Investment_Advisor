"""Nuvos Radar Reports — shared export data model (2026-12-16).

Single source of truth consumed by the Excel, PowerPoint and Google Sheets
generators (radar_export_xlsx.py / radar_export_pptx.py / radar_export_google.py)
so the three formats can never drift from each other or from what Nuvos
Radar itself shows.

Deliberately NOT a new data/calculation path: every real number and every
piece of editorial text here comes from the exact same two calls the 8
Radar phase pages already make —
  - `_company_diagnostic_result` (screener.py) — the real deterministic
    financial diagnostic (score, pillars, valuation scenarios, financial
    health/trends, competitor comparison), same cache, same AI narrative
    gate (Premium-only) as the live app.
  - `get_published_qualitative_content` (qualitative_content_service.py)
    — the real published editorial content (business model, industry,
    risks, leadership), same public read path /api/qualitative-content
    uses.
No valuation formula, no financial calculation, and no editorial
rewriting/summarization happens in this file — it only reshapes already-
computed, already-published data into one normalized structure per the
8 (well, 9 with "Fuentes y metodología") Radar sections.

"Tesis de inversión" has no backend persistence (the wizard is a client-
side-only flow) — this model includes it ONLY when the caller explicitly
passes a `thesis` dict captured from the user's current session; it is
never fetched, inferred or fabricated here.

GOOG/GOOGL independence: `_company_diagnostic_result` is called with the
caller's exact ticker (financials/price are genuinely independent per
share class). For editorial content, `get_published_qualitative_content`
does NOT alias on its own — confirmed by reading the service (it filters
`.eq("ticker", ticker)` verbatim) — the GOOG->GOOGL alias that exists
today only lives in the Web frontend's fetch call
(frontend/web/src/lib/api.ts, `ticker === "GOOG" ? "GOOGL" : ticker`).
This module reproduces that exact alias server-side (see
_EDITORIAL_ALIAS below) so GOOG exports correctly show GOOGL's real
published editorial content instead of "not available", while its
financial diagnostic stays on GOOG's own, independently-priced data."""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

logger = logging.getLogger(__name__)

RADAR_EXPORT_SCHEMA_VERSION = 1

# Mirrors frontend/web/src/lib/api.ts's `ticker === "GOOG" ? "GOOGL" : ticker`
# read-alias for qualitative content — GOOG has no own editorial row.
_EDITORIAL_ALIAS = {"GOOG": "GOOGL"}


def _na(value: Any, placeholder: str = "No disponible") -> Any:
    """Never silently turns a missing value into 0/""/False — returns an
    honest placeholder string instead, so a spreadsheet/slide reader can
    never mistake "we don't have this" for "the real value is zero"."""
    if value is None or value == "":
        return placeholder
    return value


def _section(available: bool, note: str | None = None, **fields: Any) -> dict:
    return {"available": available, "note": note, **fields}


def _flatten_summary(value: Any) -> str | None:
    """`business_model_summary`/`sells_summary`/`customers_summary`/
    `moat_summary` are mid-migration (2027-01) from a flat string to
    `[{heading, paragraphs, sources?}]` (migration 142) — xlsx/pptx/Google
    Sheets only know how to render plain text, so flatten the new shape
    to a heading + paragraphs text blob here, once, rather than teaching
    every export format's own renderer about both shapes."""
    if value is None or isinstance(value, str):
        return value
    if isinstance(value, list):
        blocks = []
        for section in value:
            if not isinstance(section, dict):
                continue
            heading = section.get("heading")
            paragraphs = section.get("paragraphs") or []
            block = "\n".join([heading] if heading else []) + ("\n" if heading else "")
            block += "\n".join(p for p in paragraphs if p)
            if block.strip():
                blocks.append(block.strip())
        return "\n\n".join(blocks) or None
    return None


def _moat_rows(moat: list[dict] | None) -> list[dict]:
    rows = []
    for m in moat or []:
        rows.append({
            "type": m.get("type"),
            "explanation": m.get("explanation"),
            "evidence": m.get("evidence"),
            "weakening_factors": m.get("weakening_factors"),
            "confidence": m.get("confidence"),
            "source_name": m.get("source_name"),
            "source_document_date": m.get("source_document_date"),
        })
    return rows


def _risk_rows(risks: list[dict] | None) -> list[dict]:
    rows = []
    for r in risks or []:
        rows.append({
            "category": r.get("category"),
            "fact_type": r.get("fact_type"),
            "explanation": r.get("explanation"),
            "evidence": r.get("evidence"),
            "watch_indicator": r.get("watch_indicator"),
            "uncertainty": r.get("uncertainty"),
            "confidence": r.get("confidence"),
            "source_name": r.get("source_name"),
            "source_document_date": r.get("source_document_date"),
        })
    return rows


def _industry_section(industry: dict | None) -> dict:
    """`industry` shapes come straight from get_published_qualitative_content:
    `competitors` and `market_share` are each a LIST of per-segment entries
    (not a single dict), `market_growth` is a dict with a `findings` list,
    and `industry_shifts`/`competitive_strength` are optional extra lists
    of sourced findings — all passed through as-is, never recomputed."""
    if not industry:
        return _section(False, note="Industria todavía no tiene investigación editorial publicada para este instrumento.")
    competitors = industry.get("competitors") or []
    market_share = industry.get("market_share") or []
    growth = industry.get("market_growth") or {}
    industry_shifts = industry.get("industry_shifts") or []
    competitive_strength = industry.get("competitive_strength") or []
    return _section(
        True,
        competitors=[{
            "segment": c.get("segment"),
            "rivals": c.get("rivals") or [],
            "note": c.get("note"),
            "source_name": c.get("source_name"),
            "confidence": c.get("confidence"),
        } for c in competitors],
        market_share=[{
            "segment": m.get("segment"),
            "scope": m.get("scope"),
            "rows": m.get("rows") or [],
            "source_name": m.get("source_name"),
            "confidence": m.get("confidence"),
        } for m in market_share],
        growth_findings=growth.get("findings") or [],
        industry_shifts=[{
            "change": s.get("change"),
            "what_it_means": s.get("what_it_means"),
            "effect_on_company": s.get("effect_on_company"),
            "is_prediction": s.get("is_prediction"),
            "confidence": s.get("confidence"),
            "source_name": s.get("source_name"),
        } for s in industry_shifts],
        competitive_strength=[{
            "rival": c.get("rival"),
            "evidence": c.get("evidence"),
            "caveat": c.get("caveat"),
            "confidence": c.get("confidence"),
            "source_name": c.get("source_name"),
        } for c in competitive_strength],
    )


def _leadership_section(leadership: dict | None) -> dict:
    if not leadership:
        return _section(False, note="Liderazgo todavía no tiene investigación editorial publicada para este instrumento.")
    ceo = leadership.get("ceo") or {}
    incentive = leadership.get("incentive_alignment") or {}
    return _section(
        True,
        ceo={
            "name": ceo.get("name"),
            "role_explanation": ceo.get("role_explanation"),
            "since": ceo.get("since"),
            "source_name": ceo.get("source_name"),
            "confidence": ceo.get("confidence"),
        },
        capital_allocation=leadership.get("capital_allocation") or None,
        decisions=leadership.get("decisions") or [],
        incentive_alignment=incentive or None,
        watch=leadership.get("watch") or [],
    )


async def build_radar_export_model(
    ticker: str,
    lang: str,
    user_id: str | None,
    use_ai: bool,
    thesis: dict | None = None,
) -> dict:
    """Builds the normalized, shared export model for one ticker. Raises
    the same HTTPExceptions `_company_diagnostic_result` already raises
    (400 blank query, 404 unresolvable ticker, 422 ETF) — callers (the
    export routes) let those propagate exactly like the live diagnostic
    endpoints already do, rather than reinventing that error handling."""
    from app.api.routes.screener import _company_diagnostic_result
    from app.services.qualitative_content_service import get_published_qualitative_content

    diag = await _company_diagnostic_result(ticker, lang, user_id, use_ai=use_ai)
    editorial_ticker = _EDITORIAL_ALIAS.get(ticker.upper(), ticker)
    editorial = await get_published_qualitative_content(editorial_ticker)

    resolved_ticker = diag.get("ticker") or ticker.upper()
    valuation = diag.get("valuation") or {}
    data_availability = diag.get("dataAvailability")
    is_full = bool(diag.get("score") is not None and diag.get("pillarScores") and valuation)

    negocio = _section(
        bool(editorial and editorial.get("business_model_summary")),
        note=None if (editorial and editorial.get("business_model_summary")) else "Modelo de negocio todavía no tiene resumen editorial publicado para este instrumento.",
        business_model_summary=_flatten_summary((editorial or {}).get("business_model_summary")),
        sells_summary=_flatten_summary((editorial or {}).get("sells_summary")),
        customers_summary=_flatten_summary((editorial or {}).get("customers_summary")),
        moat_summary=_flatten_summary((editorial or {}).get("moat_summary")),
        moat=_moat_rows((editorial or {}).get("moat")),
        revenue_breakdown=diag.get("revenueBreakdown") or [],
    )

    industria = _industry_section((editorial or {}).get("industry"))
    riesgos = _section(
        bool(editorial and editorial.get("risks")),
        note=None if (editorial and editorial.get("risks")) else "Riesgos todavía no tiene investigación editorial publicada para este instrumento.",
        rows=_risk_rows((editorial or {}).get("risks")),
    )
    liderazgo = _leadership_section((editorial or {}).get("leadership"))

    tesis = _section(
        bool(thesis),
        note=None if thesis else "La tesis de inversión no se incluye: usa el wizard de \"Construir mi tesis\" en tu sesión actual antes de exportar.",
        **(thesis or {}),
    )

    finanzas = _section(
        is_full,
        note=None if is_full else "No hay un diagnóstico financiero completo disponible para este instrumento en este momento.",
        score=diag.get("score"),
        score_label=diag.get("scoreLabel"),
        pillar_scores=diag.get("pillarScores") or {},
        financial_health=diag.get("financialHealth") or {},
        financial_trends=diag.get("financialTrends") or {},
        badges=diag.get("badges") or [],
        competitor_comparison=diag.get("competitorComparison") or {},
        sector_comparison=diag.get("sectorComparison") or {},
    )

    valuacion = _section(
        bool(valuation),
        note=None if valuation else "No hay una valoración calculada todavía para este instrumento.",
        current_price=valuation.get("currentPrice"),
        base_fair_value=valuation.get("baseFairValue"),
        conservative=valuation.get("conservative"),
        optimistic=valuation.get("optimistic"),
        margin_of_safety_pct=valuation.get("marginOfSafetyPercent"),
        upside_potential_pct=valuation.get("upsidePotentialPercent"),
        classification=valuation.get("classification") or {},
        analyst_target=valuation.get("analystTarget") or {},
        pe_current=valuation.get("peCurrent"),
        pe_forward=valuation.get("peForward"),
        pe_historical_avg=valuation.get("peHistoricalAvg"),
        pe_normalized=valuation.get("peNormalized"),
        ev_fcf=valuation.get("evFcf"),
        validation_status=valuation.get("validationStatus"),
        review_reason=valuation.get("reviewReason"),
    )

    resumen = _section(
        True,
        one_liner_pitch=diag.get("oneLinerPitch"),
        score=diag.get("score"),
        score_label=diag.get("scoreLabel"),
        sector=diag.get("sector"),
        exchange=diag.get("exchange"),
        locked=bool(diag.get("locked")),
        investment_thesis=diag.get("investmentThesis"),
        noise_vs_reality=diag.get("noiseVsReality"),
        action_plan=diag.get("actionPlan"),
    )

    fuentes = _section(
        True,
        valuation_as_of=diag.get("valuationAsOf") or diag.get("_valuation_computed_at"),
        validation_status=valuation.get("validationStatus"),
        review_reason=valuation.get("reviewReason"),
        data_availability=data_availability,
        editorial_sources=sorted({
            row.get("source_name") for row in (
                ((editorial or {}).get("moat") or []) + ((editorial or {}).get("risks") or [])
            ) if row.get("source_name")
        }),
        methodology_note=(
            "Valoración financiera: Nuvos AI Fair Value Engine (un motor, tres escenarios: "
            "conservador, base, optimista), calculado a partir de datos fundamentales reales "
            "reportados por la empresa — nunca estimado ni inventado por IA. Contenido "
            "editorial (modelo de negocio, industria, riesgos, liderazgo): investigación "
            "humana/verificada publicada por el equipo de Nuvos, con fuente y fecha por cada "
            "afirmación que las tiene."
        ),
    )

    return {
        "schema_version": RADAR_EXPORT_SCHEMA_VERSION,
        "ticker": resolved_ticker,
        "company_name": diag.get("companyName"),
        "sector": diag.get("sector"),
        "exchange": diag.get("exchange"),
        "lang": lang,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "sections": {
            "resumen": resumen,
            "negocio": negocio,
            "industria": industria,
            "riesgos": riesgos,
            "liderazgo": liderazgo,
            "tesis": tesis,
            "finanzas": finanzas,
            "valuacion": valuacion,
            "fuentes_metodologia": fuentes,
        },
    }
