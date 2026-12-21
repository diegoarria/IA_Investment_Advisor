"""
Investment Research Engine — Fase 3, Incremento 10 (see
/Users/diegoarria/.claude/plans/stateful-painting-flurry.md).

Routes for the NEW Investment Research Engine (Business/Competitive/
Industry/Management Intelligence, Thesis Engine, Investment Memo, company
Timeline).

Every route follows `investment_graph.py`'s simpler style (auth-gated via
`get_current_user_id`, no free-text ticker resolution) rather than
`screener.py`'s heavier `/nif-dashboard` pattern. Most routes here are
free (research browsing, Nuvos's shared thesis draft, the user's own
thesis read/write) — only `POST .../thesis/review` (Thesis Tracker) is
Premium-gated, added Aug 16 per Diego's Free/Premium spec §8.

The Dossier route composes everything at once
(`research_orchestrator.compose_research_dossier`); every other route
refreshes ONE section independently, fetching only the real data that
section actually needs — so the frontend never re-pays the cost of the
whole dossier to refresh a single card.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import get_current_user_id
from app.core.limiter import limiter

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/research-engine", tags=["research-engine"])

# Real cost-control fix (Aug 15 audit) — these routes had ZERO caching, no
# rate limit, and no Premium gate: every GET recomputed 1-5 real Claude
# calls from scratch, so simply re-requesting the same company (page
# refresh, a frontend bug re-mounting the component, a scripted loop)
# paid for fresh AI calls every single time with no ceiling. A company's
# competitive position/industry/management strategy genuinely doesn't
# change hour to hour, so a real recompute is only worth paying for once
# per day per (ticker, section) — the rate limit below is the backstop
# for genuine abuse within that window.
_MIN_REFRESH_HOURS = 24
_RATE_LIMIT = "10/minute"


async def _get_fundamental_data_or_404(ticker: str) -> dict:
    from app.services.fundamental_analysis_service import get_fundamental_analysis
    import asyncio

    data = await asyncio.to_thread(get_fundamental_analysis, ticker)
    if data and data.get("is_etf"):
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": data["message"]})
    if not data or not data.get("dcf"):
        raise HTTPException(status_code=404, detail=f"No hay suficientes datos financieros reales para investigar {ticker}")
    return data


async def _fresh_section_content(ticker: str, section: str) -> dict | None:
    from app.services.research.knowledge_store import get_latest_snapshot, is_snapshot_fresh

    snapshot = await get_latest_snapshot(ticker, section)
    if is_snapshot_fresh(snapshot, _MIN_REFRESH_HOURS):
        return snapshot["content"]
    return None


@router.get("/company/{ticker}/dossier")
@limiter.limit(_RATE_LIMIT)
async def get_research_dossier(request: Request, ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    """The full Company Research Dossier — Business/Competitive/Industry/
    Management Intelligence + real Quality/Moat/Conviction scores + the
    current Nuvos thesis draft, all in one call.

    Cost control: if ALL FOUR knowledge sections already have a snapshot
    younger than `_MIN_REFRESH_HOURS`, this assembles the response from
    those cached snapshots (plus the cheap, non-AI quality/moat/conviction
    scores, recomputed fresh every time — real math, not cached) instead
    of calling `compose_research_dossier`, which would otherwise re-pay
    for 4-5 real Claude calls. The thesis draft itself is NOT cached here
    (different persistence table, `research_thesis_drafts`, one row per
    ticker) — it still recomputes on every dossier call, but that's 1 real
    Claude call instead of 5, and both paths are now rate-limited."""
    from app.services.fundamental_analysis_service import get_fundamental_analysis
    from app.services.quality.quality_engine import build_quality_score_from_analysis
    from app.services.quality.industry_engine import compute_industry_benchmarks
    from app.services.quality.moat_engine import compute_moat_score
    from app.services.quality.conviction_engine import compute_conviction_score
    from app.services.research.knowledge_store import get_latest_snapshot, is_snapshot_fresh
    from app.services.research.thesis_engine import compute_and_save_thesis_draft
    from app.services.research.research_orchestrator import compose_research_dossier
    import asyncio

    business_snap, competitive_snap, industry_snap, management_snap = await asyncio.gather(
        get_latest_snapshot(ticker, "business_understanding"),
        get_latest_snapshot(ticker, "competitive"),
        get_latest_snapshot(ticker, "industry"),
        get_latest_snapshot(ticker, "management"),
    )
    all_fresh = all(
        is_snapshot_fresh(s, _MIN_REFRESH_HOURS) for s in (business_snap, competitive_snap, industry_snap, management_snap)
    )
    if not all_fresh:
        result = await compose_research_dossier(ticker, lang)
        if not result:
            raise HTTPException(status_code=404, detail=f"No hay suficientes datos financieros reales para investigar {ticker}")
        return result

    data = await asyncio.to_thread(get_fundamental_analysis, ticker)
    if data and data.get("is_etf"):
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": data["message"]})
    if not data or not data.get("dcf"):
        raise HTTPException(status_code=404, detail=f"No hay suficientes datos financieros reales para investigar {ticker}")

    company_name = data.get("company_name") or ticker
    sector = data.get("sector")
    dcf = data.get("dcf") or {}

    quality_result = build_quality_score_from_analysis(data)
    quality_score = quality_result.quality_score if quality_result.has_any_signal else None
    industry_benchmarks = await asyncio.to_thread(compute_industry_benchmarks, ticker, sector, None)
    growth_buildup = dcf.get("growth_buildup") or {}
    op_margin_trend = data.get("operating_margin_trend") or []
    op_margin_valid = [v for v in op_margin_trend if v is not None]
    avg_operating_margin_pct = round(sum(op_margin_valid) / len(op_margin_valid), 1) if op_margin_valid else None
    gross_margin_trend = data.get("gross_margin_trend") or []
    gross_margin_latest_pct = next((v for v in reversed(gross_margin_trend) if v is not None), None)
    moat_result = compute_moat_score(
        avg_roic_pct=growth_buildup.get("avg_roic_pct"), roic_trend=data.get("roic_trend") or [],
        avg_operating_margin_pct=avg_operating_margin_pct, operating_margin_trend=op_margin_trend,
        gross_margin_latest_pct=gross_margin_latest_pct,
        industry_median_roic_pct=(industry_benchmarks.median_roic_pct if industry_benchmarks else None),
        industry_median_operating_margin_pct=(industry_benchmarks.median_operating_margin_pct if industry_benchmarks else None),
    )
    moat_score = moat_result.moat_score if moat_result.has_any_signal else None
    conviction_result = compute_conviction_score(
        quality_score=quality_score, moat_score=moat_score, stability_score=moat_result.stability_score,
        beta=(dcf.get("wacc_details") or {}).get("beta"),
    )
    conviction_score = conviction_result.conviction_score if conviction_result.has_any_signal else None
    margin_of_safety_pct = dcf.get("margin_of_safety_pct")
    fair_value_range = dcf.get("fair_value_range")

    from app.services.safe_call import safe_call
    thesis_draft = await safe_call(
        compute_and_save_thesis_draft(
            ticker, company_name, quality_score, moat_score, conviction_score, margin_of_safety_pct, fair_value_range, lang,
        ),
        None, "thesis_draft", context=ticker,
    )

    return {
        "ticker": data["ticker"], "company_name": company_name, "sector": sector,
        "quality_score": quality_score, "moat_score": moat_score, "conviction_score": conviction_score,
        "business_understanding": business_snap["content"],
        "competitive_intelligence": competitive_snap["content"],
        "industry_intelligence": industry_snap["content"],
        "management_intelligence": management_snap["content"],
        "thesis_draft": thesis_draft.to_row() if thesis_draft and thesis_draft.has_any_signal else None,
    }


@router.get("/company/{ticker}/business-understanding")
@limiter.limit(_RATE_LIMIT)
async def get_business_understanding(request: Request, ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    from app.services.research.business_understanding import compute_and_save_business_understanding

    cached = await _fresh_section_content(ticker, "business_understanding")
    if cached is not None:
        return cached

    data = await _get_fundamental_data_or_404(ticker)
    result = await compute_and_save_business_understanding(
        ticker, data.get("company_name") or ticker, data.get("segments") or [], lang,
    )
    return result.to_snapshot_content()


@router.get("/company/{ticker}/competitive-intelligence")
@limiter.limit(_RATE_LIMIT)
async def get_competitive_intelligence(request: Request, ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    from app.services.research.competitive_intelligence import compute_and_save_competitive_intelligence
    from app.services.quality.quality_engine import build_quality_score_from_analysis

    cached = await _fresh_section_content(ticker, "competitive")
    if cached is not None:
        return cached

    data = await _get_fundamental_data_or_404(ticker)
    quality_result = build_quality_score_from_analysis(data)
    quality_score = quality_result.quality_score if quality_result.has_any_signal else None
    result = await compute_and_save_competitive_intelligence(
        ticker, data.get("company_name") or ticker, data.get("sector"), None, quality_score, lang,
    )
    return result.to_snapshot_content()


@router.get("/company/{ticker}/industry-intelligence")
@limiter.limit(_RATE_LIMIT)
async def get_industry_intelligence(request: Request, ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    from app.services.research.industry_intelligence import compute_and_save_industry_intelligence

    cached = await _fresh_section_content(ticker, "industry")
    if cached is not None:
        return cached

    data = await _get_fundamental_data_or_404(ticker)
    result = await compute_and_save_industry_intelligence(ticker, data.get("company_name") or ticker, data.get("sector"), None, lang)
    return result.to_snapshot_content()


@router.get("/company/{ticker}/management-intelligence")
@limiter.limit(_RATE_LIMIT)
async def get_management_intelligence(request: Request, ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    from app.services.research.management_intelligence import compute_and_save_management_intelligence
    from app.services.fundamental_analysis_service import get_fundamental_analysis
    import asyncio

    cached = await _fresh_section_content(ticker, "management")
    if cached is not None:
        return cached

    # Only the company name is needed here — a lighter fetch than the
    # other section routes, but still real (never guessed).
    data = await asyncio.to_thread(get_fundamental_analysis, ticker)
    if data and data.get("is_etf"):
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": data["message"]})
    company_name = (data or {}).get("company_name") or ticker
    result = await compute_and_save_management_intelligence(ticker, company_name, lang)
    return result.to_snapshot_content()


@router.get("/company/{ticker}/timeline")
async def get_company_research_timeline(ticker: str, limit: int = 100, user_id: str = Depends(get_current_user_id)):
    """The company's own OBJECTIVE event history (populated by Change
    Detection) — NOT `investment_graph.router`'s `/graph/company/{ticker}`,
    which is this user's personal activity log for the same ticker."""
    from app.services.research.timeline_engine import get_company_timeline

    timeline = await get_company_timeline(ticker, limit=limit)
    return {"ticker": ticker.upper(), "timeline": timeline}


@router.get("/company/{ticker}/thesis/draft")
async def get_thesis_draft_route(ticker: str, user_id: str = Depends(get_current_user_id)):
    """Nuvos's own shared research draft — regenerate it via `POST
    /company/{ticker}/thesis/draft/refresh`."""
    from app.services.research.thesis_engine import get_thesis_draft

    draft = await get_thesis_draft(ticker)
    if not draft:
        raise HTTPException(status_code=404, detail=f"Todavía no hay una tesis de investigación para {ticker}")
    return draft


@router.post("/company/{ticker}/thesis/draft/refresh")
async def refresh_thesis_draft_route(ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    from app.services.research.thesis_engine import compute_and_save_thesis_draft
    from app.services.quality.quality_engine import build_quality_score_from_analysis
    from app.services.quality.industry_engine import compute_industry_benchmarks
    from app.services.quality.moat_engine import compute_moat_score
    from app.services.quality.conviction_engine import compute_conviction_score
    import asyncio

    data = await _get_fundamental_data_or_404(ticker)
    dcf = data.get("dcf") or {}
    quality_result = build_quality_score_from_analysis(data)
    quality_score = quality_result.quality_score if quality_result.has_any_signal else None

    industry_benchmarks = await asyncio.to_thread(compute_industry_benchmarks, ticker, data.get("sector"), None)
    growth_buildup = dcf.get("growth_buildup") or {}
    op_margin_trend = data.get("operating_margin_trend") or []
    op_margin_valid = [v for v in op_margin_trend if v is not None]
    avg_operating_margin_pct = round(sum(op_margin_valid) / len(op_margin_valid), 1) if op_margin_valid else None
    gross_margin_trend = data.get("gross_margin_trend") or []
    gross_margin_latest_pct = next((v for v in reversed(gross_margin_trend) if v is not None), None)
    moat_result = compute_moat_score(
        avg_roic_pct=growth_buildup.get("avg_roic_pct"), roic_trend=data.get("roic_trend") or [],
        avg_operating_margin_pct=avg_operating_margin_pct, operating_margin_trend=op_margin_trend,
        gross_margin_latest_pct=gross_margin_latest_pct,
        industry_median_roic_pct=(industry_benchmarks.median_roic_pct if industry_benchmarks else None),
        industry_median_operating_margin_pct=(industry_benchmarks.median_operating_margin_pct if industry_benchmarks else None),
    )
    moat_score = moat_result.moat_score if moat_result.has_any_signal else None
    conviction_result = compute_conviction_score(
        quality_score=quality_score, moat_score=moat_score, stability_score=moat_result.stability_score,
        beta=(dcf.get("wacc_details") or {}).get("beta"),
    )
    conviction_score = conviction_result.conviction_score if conviction_result.has_any_signal else None

    result = await compute_and_save_thesis_draft(
        ticker, data.get("company_name") or ticker, quality_score, moat_score, conviction_score,
        dcf.get("margin_of_safety_pct"), dcf.get("fair_value_range"), lang,
    )
    if not result.has_any_signal:
        raise HTTPException(status_code=503, detail=f"No pudimos generar una tesis para {ticker} en este momento.")
    return result.to_row()


@router.post("/company/{ticker}/thesis/fork")
async def fork_thesis_route(ticker: str, user_id: str = Depends(get_current_user_id)):
    """Explicit user action: copies Nuvos's current research draft as the
    starting point for this user's own editable thesis."""
    from app.services.research.thesis_engine import fork_thesis_from_draft

    result = await fork_thesis_from_draft(user_id, ticker)
    if not result:
        raise HTTPException(status_code=404, detail=f"Todavía no hay una tesis de investigación de Nuvos para {ticker} — no hay nada que adoptar.")
    return result


@router.get("/company/{ticker}/thesis/mine")
async def get_my_thesis_route(ticker: str, user_id: str = Depends(get_current_user_id)):
    from app.services.research.thesis_engine import get_user_current_thesis

    thesis = await get_user_current_thesis(user_id, ticker)
    if not thesis:
        raise HTTPException(status_code=404, detail="No tienes una tesis propia para esta empresa todavía.")
    return thesis


@router.post("/company/{ticker}/thesis/mine")
async def save_my_thesis_route(ticker: str, body: dict, user_id: str = Depends(get_current_user_id)):
    """Fase 4, Incremento 11 (Investment Journal, Parte K) — manual
    edit/save of the user's own thesis. Same "never overwrite, always
    chain a new version" rule as fork/review (create_thesis_version is the
    one place that's implemented) — this route is just the missing door
    into it for a hand-written or hand-edited thesis, not a new persistence
    mechanism. User-authored text is tagged kind="inference" (a personal
    judgment, not a sourced fact or an AI opinion) — the existing claim
    schema, unchanged."""
    from app.services.research.claim_schema import EvidenceTaggedClaim
    from app.services.research.thesis_engine import create_thesis_version

    def _claims(texts: list) -> list[dict]:
        return [
            EvidenceTaggedClaim(text=str(t).strip(), kind="inference", confidence="medium").to_dict()
            for t in (texts or []) if t and str(t).strip()
        ]

    thesis_summary = (body.get("thesis_summary") or "").strip()
    if not thesis_summary:
        raise HTTPException(status_code=400, detail="La tesis necesita un resumen.")

    result = await create_thesis_version(
        user_id, ticker, thesis_summary,
        _claims(body.get("strengths")), _claims(body.get("critical_variables")),
        _claims(body.get("key_risks")), _claims(body.get("invalidation_events")),
    )
    return result


@router.get("/theses/mine")
async def get_all_my_theses_route(user_id: str = Depends(get_current_user_id)):
    """Fase 4, Incremento 11 — every ticker the user has a current personal
    thesis for, most recently created first. The one list-across-all-
    tickers view (every other thesis route is `{ticker}`-scoped) — powers
    the Investment Journal page without forcing the user to already know
    which ticker to ask about."""
    from app.services.research.thesis_engine import get_all_user_current_theses

    theses = await get_all_user_current_theses(user_id)
    return {"theses": theses}


@router.get("/company/{ticker}/thesis/history")
async def get_thesis_history_route(ticker: str, user_id: str = Depends(get_current_user_id)):
    """Fase 4, Incremento 6 (Historial de valuaciones, Parte E) — every real
    version of the user's own thesis for this ticker, most recent first.
    Empty list (never a 404) when the user has never created one — an
    empty history is a normal, honest state for the frontend to render."""
    from app.services.research.thesis_engine import get_user_thesis_history

    history = await get_user_thesis_history(user_id, ticker)
    return {"ticker": ticker.upper(), "versions": history}


@router.post("/company/{ticker}/thesis/review")
async def review_thesis_route(ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    """Thesis Tracker: compares the user's current thesis against real
    events since it was created, creates a NEW version (never overwrites
    the prior one), and records hypothesis outcomes.

    100% Premium (Diego's Aug 16 Free/Premium spec, §8 — "Seguimiento de
    Tesis"). This is the one route in this file that gets gated: the rest
    (dossier, business/competitive/industry/management intelligence,
    Nuvos's shared thesis draft, the user's own hand-authored thesis
    read/write) are the free chat/journal/research-browsing experience —
    only the automatic comparison-against-real-events tracking is
    Premium. Previously ungated entirely — this file's own docstring said
    so explicitly ("premium gating... left for later, not invented here")."""
    from app.api.routes.chat import _get_user_profile, _is_premium
    from fastapi import HTTPException as _HTTPException

    profile = await _get_user_profile(user_id)
    if not _is_premium(profile):
        raise _HTTPException(status_code=402, detail={"code": "premium_required", "feature": "thesis_tracking"})

    from app.services.research.thesis_tracker import compute_and_save_thesis_review
    from app.services.fundamental_analysis_service import get_fundamental_analysis
    from app.api.routes.screener import UNIVERSE
    import asyncio

    data = await asyncio.to_thread(get_fundamental_analysis, ticker)
    if data and data.get("is_etf"):
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": data["message"]})
    company_name = (data or {}).get("company_name") or ticker
    sector = (data or {}).get("sector")
    industry = next((u["industry"] for u in UNIVERSE if u["ticker"] == ticker.upper()), None)
    result = await compute_and_save_thesis_review(user_id, ticker, company_name, lang, sector=sector, industry=industry)
    if not result.has_any_signal:
        raise HTTPException(status_code=404, detail="No hay una tesis propia previa para revisar en esta empresa.")
    return {
        "what_changed": result.what_changed, "thesis_change_explanation": result.thesis_change_explanation,
        "new_thesis_version": result.new_thesis_version,
    }


@router.get("/company/{ticker}/thesis-vs-reality")
async def thesis_vs_reality_route(ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    """Fase 3 (Financial Intelligence Graph, see
    docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3.md) — three separate
    bands (quantitative valuation diff, risks diff, qualitative AI
    review), never fused into one score. Same Premium gate as
    `/thesis/review` (this is also "Seguimiento de Tesis", Diego's Aug 16
    spec §8) — but unlike that route, this one is read-only: it calls the
    pure `compute_thesis_review` computer, never `compute_and_save_
    thesis_review`, so viewing this never creates a new thesis version as
    a side effect."""
    from app.api.routes.chat import _get_user_profile, _is_premium
    from fastapi import HTTPException as _HTTPException

    profile = await _get_user_profile(user_id)
    if not _is_premium(profile):
        raise _HTTPException(status_code=402, detail={"code": "premium_required", "feature": "thesis_tracking"})

    from app.services.research.thesis_vs_reality_service import compute_thesis_vs_reality
    from app.services.fundamental_analysis_service import get_fundamental_analysis
    import asyncio

    data = await asyncio.to_thread(get_fundamental_analysis, ticker)
    if data and data.get("is_etf"):
        raise HTTPException(status_code=422, detail={"is_etf": True, "ticker": ticker, "message": data["message"]})
    company_name = (data or {}).get("company_name") or ticker

    result = await compute_thesis_vs_reality(user_id, ticker, company_name, lang)
    if result is None:
        raise HTTPException(status_code=404, detail="No hay una tesis propia para comparar en esta empresa.")
    return result


@router.get("/company/{ticker}/memo")
async def get_investment_memo_route(ticker: str, lang: str = "es", user_id: str = Depends(get_current_user_id)):
    """Investment Memo — a frozen, on-demand document assembled from
    everything already computed/stored, never a new AI call."""
    from app.services.research.memo_engine import compute_investment_memo
    from app.services.quality.quality_engine import build_quality_score_from_analysis
    from app.services.quality.industry_engine import compute_industry_benchmarks
    from app.services.quality.moat_engine import compute_moat_score
    from app.services.quality.conviction_engine import compute_conviction_score
    from app.services.quality.capital_allocation_engine import compute_capital_allocation_score
    from app.services.quality.earnings_quality_engine import compute_earnings_quality
    from app.services.quality.catalysts_engine import compute_catalysts
    import asyncio

    data = await _get_fundamental_data_or_404(ticker)
    dcf = data.get("dcf") or {}
    company_name = data.get("company_name") or ticker
    segments = data.get("segments") or []

    quality_result = build_quality_score_from_analysis(data)
    quality_score = quality_result.quality_score if quality_result.has_any_signal else None

    industry_benchmarks = await asyncio.to_thread(compute_industry_benchmarks, ticker, data.get("sector"), None)
    growth_buildup = dcf.get("growth_buildup") or {}
    op_margin_trend = data.get("operating_margin_trend") or []
    op_margin_valid = [v for v in op_margin_trend if v is not None]
    avg_operating_margin_pct = round(sum(op_margin_valid) / len(op_margin_valid), 1) if op_margin_valid else None
    gross_margin_trend = data.get("gross_margin_trend") or []
    gross_margin_latest_pct = next((v for v in reversed(gross_margin_trend) if v is not None), None)
    moat_result = compute_moat_score(
        avg_roic_pct=growth_buildup.get("avg_roic_pct"), roic_trend=data.get("roic_trend") or [],
        avg_operating_margin_pct=avg_operating_margin_pct, operating_margin_trend=op_margin_trend,
        gross_margin_latest_pct=gross_margin_latest_pct,
        industry_median_roic_pct=(industry_benchmarks.median_roic_pct if industry_benchmarks else None),
        industry_median_operating_margin_pct=(industry_benchmarks.median_operating_margin_pct if industry_benchmarks else None),
    )
    moat_score = moat_result.moat_score if moat_result.has_any_signal else None
    conviction_result = compute_conviction_score(
        quality_score=quality_score, moat_score=moat_score, stability_score=moat_result.stability_score,
        beta=(dcf.get("wacc_details") or {}).get("beta"),
    )
    conviction_score = conviction_result.conviction_score if conviction_result.has_any_signal else None

    mgmt_evidence = (data.get("checklist_evidence") or {}).get("management_capital_allocation") or {}
    payout_ratio_pct = mgmt_evidence.get("payout_ratio_pct")
    capital_allocation_result_obj = await asyncio.to_thread(
        compute_capital_allocation_score,
        ticker=ticker, current_price=data.get("current_price"),
        implied_shares_trend=data.get("implied_shares_trend") or [],
        fiscal_period_dates=data.get("fiscal_period_dates") or [],
        dividends_paid_trend=data.get("dividends_paid_trend") or [],
        reinvestment_rate_trend=data.get("reinvestment_rate_trend") or [],
        buyback_rate_pct=mgmt_evidence.get("buyback_rate_pct"),
        payout_ratio=(payout_ratio_pct / 100) if payout_ratio_pct is not None else None,
    )
    capital_allocation_result = {
        "capital_allocation_score": capital_allocation_result_obj.capital_allocation_score,
        "factors": [{"name": f.name, "value": f.value, "score": f.score, "reason": f.reason} for f in capital_allocation_result_obj.factors],
    }

    fcf_trend = data.get("fcf_trend") or []
    revenue_trend = data.get("revenue_trend") or []
    earnings_quality_result_obj = compute_earnings_quality(
        sbc_latest=data.get("sbc_latest"),
        revenue_latest=(revenue_trend[-1] if revenue_trend else None),
        fcf_latest=(fcf_trend[-1] if fcf_trend else None),
        data_validation=data.get("data_validation"),
        gross_margin_trend=data.get("gross_margin_trend") or [], operating_margin_trend=op_margin_trend,
        net_margin_trend=data.get("net_margin_trend") or [],
        fcf_trend=fcf_trend, net_income_trend=data.get("net_income_trend") or [],
        years=data.get("years") or [],
        revenue_cagr_pct=data.get("revenue_cagr_pct"), fcf_cagr_pct=data.get("fcf_cagr_pct"),
    )
    earnings_quality_result = {
        "alerts": [{"key": a.key, "severity": a.severity, "description": a.description} for a in earnings_quality_result_obj.alerts],
    }

    catalysts = await compute_catalysts(ticker, company_name, segments, lang)

    memo = await compute_investment_memo(
        ticker, company_name,
        quality_score=quality_score, moat_score=moat_score,
        management_score=None, conviction_score=conviction_score,
        intrinsic_value_per_share=dcf.get("expected_value_per_share"), fair_value_range=dcf.get("fair_value_range"),
        reverse_dcf=dcf.get("reverse_dcf_sanity_check"), scenarios=dcf.get("scenarios"),
        capital_allocation_result=capital_allocation_result, earnings_quality_result=earnings_quality_result,
        catalysts=catalysts, segments=segments, user_id=user_id,
    )
    return memo.to_dict()


@router.get("/benchmark")
async def get_benchmark_report_route(user_id: str = Depends(get_current_user_id)):
    """Benchmark Engine (Parte N) — how accurate has Nuvos's own research
    been, overall and broken down by industry/sector/claim type. Only
    has_any_signal=True once the Thesis Tracker has evaluated at least
    one real hypothesis (see `research_hypothesis_outcomes`) — early on,
    this legitimately returns "not enough history yet" rather than a
    fabricated stat."""
    from app.services.research.benchmark_engine import compute_benchmark_report
    from dataclasses import asdict

    report = await compute_benchmark_report()
    return asdict(report)
