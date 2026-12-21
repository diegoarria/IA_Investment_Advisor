"""
Thesis vs. Reality — Fase 3 (Financial Intelligence Graph, see
docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3.md).

Two genuinely new, deterministic diffs (quantitative valuation, risks),
plus one piece of integration — the qualitative band already exists and
is live (`thesis_tracker.compute_thesis_review`, wired to
`POST /thesis/review`, Premium). This module never recomputes a valuation
or re-runs the qualitative AI review's own logic; it only reads two
tables that already exist (`company_valuations`, `company_qualitative_
content`) and presents three bands SEPARATELY — never fused into one
score, per the explicit presentation rule carried over from Fase 0 §5.

`compute_thesis_vs_reality` calls `thesis_tracker.compute_thesis_review`
directly (the pure computer), never `compute_and_save_thesis_review` —
opening this view must never create a new thesis version as a side
effect. Journal's "Revisar" button (POST /thesis/review) remains the one
explicit action that versions the thesis.
"""

from __future__ import annotations

from typing import Optional


def _risk_key(entry: dict) -> tuple:
    return (entry.get("category"), entry.get("explanation"))


async def compute_quantitative_diff(ticker: str, thesis_created_at: str) -> dict:
    """Historical (closest valid `company_valuations` row at/before the
    thesis's creation date) vs. current (`is_current=true`) — by real
    assumption fields (`discount_rate_pct`, `bear`, `bull`, `dual_track`),
    never a fabricated/interpolated number when no historical row exists."""
    from app.core.database import get_supabase, run_query

    db = get_supabase()
    ticker = ticker.upper()

    hist_res = await run_query(
        db.table("company_valuations")
        .select("intrinsic_value_usd, currency, methodology, model_version, assumptions, computed_at, validation_status")
        .eq("ticker", ticker).eq("validation_status", "valid")
        .lte("computed_at", thesis_created_at)
        .order("computed_at", desc=True).limit(1)
    )
    if not hist_res.data:
        return {"available": False, "reason": "no_historical_valuation"}
    historical = hist_res.data[0]

    cur_res = await run_query(
        db.table("company_valuations")
        .select("intrinsic_value_usd, currency, methodology, model_version, assumptions, computed_at, validation_status")
        .eq("ticker", ticker).eq("is_current", True)
        .limit(1)
    )
    if not cur_res.data:
        return {"available": False, "reason": "no_current_valuation"}
    current = cur_res.data[0]

    def _summary(row: dict) -> dict:
        assumptions = row.get("assumptions") or {}
        return {
            "intrinsic_value_usd": row.get("intrinsic_value_usd"),
            "currency": row.get("currency"),
            "methodology": row.get("methodology"),
            "model_version": row.get("model_version"),
            "computed_at": row.get("computed_at"),
            "discount_rate_pct": assumptions.get("discount_rate_pct"),
            "bear": assumptions.get("bear"),
            "bull": assumptions.get("bull"),
            "dual_track": assumptions.get("dual_track"),
        }

    return {
        "available": True,
        "model_version_matches": historical.get("model_version") == current.get("model_version"),
        "historical": _summary(historical),
        "current": _summary(current),
    }


async def compute_risks_diff(ticker: str, thesis_created_at: str) -> dict:
    """Historical (closest PUBLISHED `company_qualitative_content` row at/
    before the thesis's creation date, by `published_at`) vs. current
    (latest published row) — deterministic diff by (category, explanation),
    no AI. Reads with service_role (bypasses RLS), but still only ever
    reads `review_status='published'` rows — the same content a real user
    would have seen, never a draft."""
    from app.core.database import get_supabase, run_query

    db = get_supabase()
    ticker = ticker.upper()

    cur_res = await run_query(
        db.table("company_qualitative_content")
        .select("version, risks, published_at")
        .eq("ticker", ticker).eq("review_status", "published")
        .order("version", desc=True).limit(1)
    )
    if not cur_res.data:
        return {"available": False, "reason": "no_published_content"}
    current = cur_res.data[0]

    hist_res = await run_query(
        db.table("company_qualitative_content")
        .select("version, risks, published_at")
        .eq("ticker", ticker).eq("review_status", "published")
        .lte("published_at", thesis_created_at)
        .order("version", desc=True).limit(1)
    )
    if not hist_res.data:
        return {"available": False, "reason": "no_historical_published_content"}
    historical = hist_res.data[0]

    hist_risks = {_risk_key(r): r for r in (historical.get("risks") or [])}
    cur_risks = {_risk_key(r): r for r in (current.get("risks") or [])}

    added = [cur_risks[k] for k in cur_risks if k not in hist_risks]
    removed = [hist_risks[k] for k in hist_risks if k not in cur_risks]

    return {
        "available": True,
        "as_of_version": historical.get("version"),
        "current_version": current.get("version"),
        "added": added,
        "removed": removed,
    }


async def compute_thesis_vs_reality(
    user_id: str, ticker: str, company_name: str, lang: str = "es",
) -> Optional[dict]:
    """The single entry point: None when there is no current personal
    thesis for this (user_id, ticker) — never a fabricated comparison."""
    from app.services.research.thesis_engine import get_user_current_thesis
    from app.services.research.thesis_tracker import compute_thesis_review

    thesis = await get_user_current_thesis(user_id, ticker)
    if not thesis:
        return None

    thesis_created_at = thesis.get("created_at")
    quantitative = await compute_quantitative_diff(ticker, thesis_created_at)
    risks = await compute_risks_diff(ticker, thesis_created_at)
    review = await compute_thesis_review(user_id, ticker, company_name, lang)

    qualitative: dict
    if review.has_any_signal:
        qualitative = {
            "available": True,
            "what_changed": review.what_changed,
            "thesis_change_explanation": review.thesis_change_explanation,
            "confirmed_variables": [c.to_dict() for c in review.confirmed_variables],
            "broken_variables": [c.to_dict() for c in review.broken_variables],
            "still_valid_risks": [c.to_dict() for c in review.still_valid_risks],
            "invalidated_risks": [c.to_dict() for c in review.invalidated_risks],
            "new_risks": [c.to_dict() for c in review.new_risks],
        }
    else:
        qualitative = {"available": False, "reason": "no_signal"}

    return {
        "ticker": ticker.upper(),
        "thesis_created_at": thesis_created_at,
        "quantitative": quantitative,
        "risks": risks,
        "qualitative": qualitative,
    }
