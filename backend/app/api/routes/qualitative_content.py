"""Admin-gated editorial flow for company_qualitative_content (same
`admin_emails` mechanism etf.py/portfolio_exposure.py/admin.py already
use — reused here rather than inventing a new auth scheme). No public
write path exists anywhere: creating a draft, marking it reviewed, and
publishing it all require an authenticated session whose email is on
the admin allowlist. Knowing these routes exist is not authorization —
every one of them re-checks the allowlist itself."""
import logging

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.deps import get_current_user
from app.core.config import settings
from app.services import qualitative_content_service as qcs

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/qualitative-content", tags=["qualitative-content"])


def _admin_emails() -> set[str]:
    return {e.strip().lower() for e in settings.admin_emails.split(",") if e.strip()}


def _require_admin(user: dict) -> str:
    email = (user.get("email") or "").lower()
    if email not in _admin_emails():
        raise HTTPException(status_code=403, detail="No autorizado")
    return email


class QualitativeContentResponse(BaseModel):
    """Stable, public response contract — published+current content only.
    Deliberately omits review_status/is_current: by construction, any
    instance of this model already represents published+current content
    (or the endpoint returned null), so those fields would only ever
    carry one constant value and add nothing a reader needs.

    `leadership`/`industry` (migration 126, both nullable) are `None`
    for any ticker without that research yet — honest absence, never an
    empty object standing in for "researched but empty".

    The 7 summary fields (migration 128) — business_model_summary_en,
    sells_summary[_en], customers_summary[_en], moat_summary[_en]) — are
    all `str | None = None` for the same reason: every row published
    before migration 128 simply has none of them, and FastAPI's own
    response_model would otherwise silently strip them from the JSON even
    once the underlying row carries real values (that silent-drop was the
    actual bug this field addition fixes)."""
    ticker: str
    business_model_summary: str | None
    business_model_summary_en: str | None = None
    sells_summary: str | None = None
    sells_summary_en: str | None = None
    customers_summary: str | None = None
    customers_summary_en: str | None = None
    moat_summary: str | None = None
    moat_summary_en: str | None = None
    moat: list[dict]
    risks: list[dict]
    leadership: dict | None = None
    industry: dict | None = None
    last_updated_at: str | None


class DraftRequest(BaseModel):
    ticker: str
    business_model_summary: str
    moat: list[dict]
    risks: list[dict]
    updated_by: str  # human email, or "ai_draft:<model-id>" for an AI-generated draft
    leadership: dict | None = None
    industry: dict | None = None
    business_model_summary_en: str | None = None
    sells_summary: str | None = None
    sells_summary_en: str | None = None
    customers_summary: str | None = None
    customers_summary_en: str | None = None
    moat_summary: str | None = None
    moat_summary_en: str | None = None


class VersionActionRequest(BaseModel):
    ticker: str
    version: int


@router.get("/{ticker}", response_model=QualitativeContentResponse | None)
async def get_qualitative_content(ticker: str):
    """Public read — published+current only. Never 500s: a missing or
    malformed row returns null, same as "no editorial content yet"."""
    content = await qcs.get_published_qualitative_content(ticker)
    return content


@router.get("/{ticker}/admin-latest")
async def get_latest_for_admin(ticker: str, user: dict = Depends(get_current_user)):
    """Admin-only read of the latest version (draft/reviewed/published,
    whatever it is) for one ticker — lets an admin actually see the
    content they're about to approve in /admin/qualitative-review before
    clicking. Unlike the public GET above, this is never cached and never
    filtered to published+current."""
    _require_admin(user)
    row = await qcs.get_latest_version_for_admin(ticker)
    if row is None:
        return None
    return {
        "ticker": row.get("ticker"),
        "version": row.get("version"),
        "review_status": row.get("review_status"),
        "is_current": row.get("is_current"),
        "business_model_summary": row.get("business_model_summary"),
        "business_model_summary_en": row.get("business_model_summary_en"),
        "sells_summary": row.get("sells_summary"),
        "sells_summary_en": row.get("sells_summary_en"),
        "customers_summary": row.get("customers_summary"),
        "customers_summary_en": row.get("customers_summary_en"),
        "moat_summary": row.get("moat_summary"),
        "moat_summary_en": row.get("moat_summary_en"),
        "moat": row.get("moat") or [],
        "risks": row.get("risks") or [],
        "leadership": row.get("leadership"),
        "industry": row.get("industry"),
        "last_updated_at": row.get("last_updated_at"),
        "updated_by": row.get("updated_by"),
    }


@router.post("/draft")
async def create_draft(payload: DraftRequest, user: dict = Depends(get_current_user)):
    _require_admin(user)
    try:
        row = await qcs.create_draft(
            payload.ticker, payload.business_model_summary, payload.moat, payload.risks, payload.updated_by,
            payload.leadership, payload.industry,
            payload.business_model_summary_en, payload.sells_summary, payload.sells_summary_en,
            payload.customers_summary, payload.customers_summary_en,
            payload.moat_summary, payload.moat_summary_en,
        )
    except qcs.QualitativeContentError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ticker": row["ticker"], "version": row["version"], "review_status": row["review_status"]}


@router.post("/review")
async def mark_reviewed(payload: VersionActionRequest, user: dict = Depends(get_current_user)):
    admin_email = _require_admin(user)
    try:
        row = await qcs.mark_reviewed(payload.ticker, payload.version, admin_email)
    except qcs.QualitativeContentError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ticker": row["ticker"], "version": row["version"], "review_status": row["review_status"]}


@router.post("/publish")
async def publish(payload: VersionActionRequest, user: dict = Depends(get_current_user)):
    admin_email = _require_admin(user)
    try:
        row = await qcs.publish_version(payload.ticker, payload.version, admin_email)
    except qcs.QualitativeContentError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ticker": row["ticker"], "version": row["version"], "review_status": row["review_status"]}
