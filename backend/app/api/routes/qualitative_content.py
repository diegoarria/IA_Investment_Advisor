"""Admin-gated editorial flow for company_qualitative_content (same
`admin_emails` mechanism etf.py/portfolio_exposure.py/admin.py already
use — reused here rather than inventing a new auth scheme). No public
write path exists anywhere: creating a draft, marking it reviewed, and
publishing it all require an authenticated session whose email is on
the admin allowlist. Knowing these routes exist is not authorization —
every one of them re-checks the allowlist itself."""
import asyncio
import base64
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.api.deps import get_current_user, get_optional_user_id
from app.core.config import settings
from app.core.database import get_supabase, run_query
from app.services import qualitative_content_service as qcs
from app.services.radar_access_service import check_radar_access, locked_teaser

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

    The 8 summary fields (business_model_summary from migration 123; the
    other 7 from migration 128 — business_model_summary_en,
    sells_summary[_en], customers_summary[_en], moat_summary[_en]) are
    `str | list[dict] | None = None`: either the legacy flat-prose TEXT
    every row has used until now, or the new structured-section array
    (Radar editorial standard v1.0, 2027-01-01 — each entry shaped like
    `{"heading": str, "paragraphs": [str, ...], "sources": [...]}`, see
    qualitative_content_service.py's _validate_summary_section). No real
    row uses the new shape yet (migration 142, which would let the
    column actually hold one, is prepared but not applied) — this only
    makes the OTHER shape representable in the API contract, same
    honest-absence discipline (`None`) as before for anything not yet
    researched."""
    ticker: str
    business_model_summary: str | list[dict] | None
    business_model_summary_en: str | list[dict] | None = None
    sells_summary: str | list[dict] | None = None
    sells_summary_en: str | list[dict] | None = None
    customers_summary: str | list[dict] | None = None
    customers_summary_en: str | list[dict] | None = None
    moat_summary: str | list[dict] | None = None
    moat_summary_en: str | list[dict] | None = None
    moat: list[dict]
    risks: list[dict]
    leadership: dict | None = None
    industry: dict | None = None
    last_updated_at: str | None


class DraftRequest(BaseModel):
    ticker: str
    # Either the legacy flat-prose TEXT shape or the new structured-
    # section array shape — see QualitativeContentResponse's own doc
    # comment. Both accepted during the transition window; validated
    # structurally either way by qcs.validate_qualitative_entries.
    business_model_summary: str | list[dict] | None
    moat: list[dict]
    risks: list[dict]
    updated_by: str  # human email, or "ai_draft:<model-id>" for an AI-generated draft
    leadership: dict | None = None
    industry: dict | None = None
    business_model_summary_en: str | list[dict] | None = None
    sells_summary: str | list[dict] | None = None
    sells_summary_en: str | list[dict] | None = None
    customers_summary: str | list[dict] | None = None
    customers_summary_en: str | list[dict] | None = None
    moat_summary: str | list[dict] | None = None
    moat_summary_en: str | list[dict] | None = None


class VersionActionRequest(BaseModel):
    ticker: str
    version: int


class CeoPhotoUpload(BaseModel):
    ticker: str
    image_base64: str
    source_url: str | None = None  # where the admin found/sourced the photo, for attribution
    notes: str | None = None


@router.get("/{ticker}")
async def get_qualitative_content(ticker: str, user_id: str | None = Depends(get_optional_user_id)):
    """Public read — published+current only. Never 500s: a missing or
    malformed row returns null, same as "no editorial content yet".

    Nuvos Radar Freemium gate (Fase 2, Diego 2026-12-29) — runs BEFORE
    `get_published_qualitative_content` is ever called, so a locked
    ticker's editorial content (business model, moat, risks, leadership,
    industry) is never fetched, let alone returned. `user_id` comes only
    from `get_optional_user_id` (None for a genuine guest, a verified
    Supabase user id otherwise) — never from anything client-supplied.

    Deliberately no `response_model` here anymore: a locked response is a
    DIFFERENT, smaller shape (ticker/name/sector/locked/remaining) than
    `QualitativeContentResponse`, and forcing both shapes through one
    Pydantic model would mean either validation errors on the locked path
    or a model loosened enough to leak fields it shouldn't. The unlocked
    path still returns the exact same dict `get_published_qualitative_
    content` always returned — unchanged shape, unchanged behavior."""
    from app.services.company_valuation_service import normalize_ticker_symbol
    normalized = normalize_ticker_symbol(ticker)
    access = await check_radar_access(normalized, user_id)
    if access.locked:
        return locked_teaser(normalized, access)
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


# ─── Fotos de CEO (subida manual, verificada por un humano) ──────────────────
# Diego, 2026-12-29: en vez de un pipeline automatizado de scraping (riesgo de
# licencias dudosas, fotos de la persona equivocada, fotos grupales/de evento),
# el propio admin busca y sube la foto. Esta ruta es la única escritura: el
# admin ya verificó la foto con sus propios ojos antes de subirla, así que
# draft -> reviewed -> published ocurre en una sola llamada (él mismo cumple
# los 3 roles humanos que ese flujo exige).
_CEO_PHOTO_MAX_SIDE = 480  # px — mostrada a 44px (w-11/h-11) en el frontend; de sobra para pantallas retina


def _resize_ceo_photo(image_bytes: bytes) -> bytes:
    from PIL import Image
    import io

    img = Image.open(io.BytesIO(image_bytes))
    img = img.convert("RGB")
    if max(img.size) > _CEO_PHOTO_MAX_SIDE:
        img.thumbnail((_CEO_PHOTO_MAX_SIDE, _CEO_PHOTO_MAX_SIDE), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=85, optimize=True)
    return out.getvalue()


@router.get("/ceo-photos/missing")
async def list_missing_ceo_photos(user: dict = Depends(get_current_user)):
    """Admin-only: every published+current ticker with a confirmed CEO name
    but no photo yet — exactly the ones this tool is for. Tickers with an
    existing photo are deliberately excluded here (not just in the upload
    guard below) so the admin UI never even offers them as a target."""
    _require_admin(user)
    db = get_supabase()
    result = await run_query(
        db.table("company_qualitative_content")
        .select("ticker,leadership")
        .eq("review_status", "published")
        .eq("is_current", True)
    )
    from app.api.routes.screener import UNIVERSE
    name_by_ticker = {row["ticker"]: row["name"] for row in UNIVERSE}

    missing = []
    for row in result.data or []:
        ticker = row.get("ticker")
        leadership = row.get("leadership") or {}
        ceo = leadership.get("ceo") if isinstance(leadership, dict) else None
        if not isinstance(ceo, dict) or not (ceo.get("name") or "").strip():
            continue
        if (ceo.get("photo_url") or "").strip():
            continue
        missing.append({
            "ticker": ticker,
            "company_name": name_by_ticker.get(ticker, ticker),
            "ceo_name": ceo.get("name"),
        })
    missing.sort(key=lambda r: r["ticker"])
    return {"count": len(missing), "results": missing}


@router.post("/ceo-photos")
async def upload_ceo_photo(payload: CeoPhotoUpload, user: dict = Depends(get_current_user)):
    """The single write this tool performs. Hard guard against ever
    overwriting an existing photo — independent of the UI only listing
    tickers without one, since this endpoint can be called directly."""
    admin_email = _require_admin(user)

    content = await qcs.get_published_qualitative_content(payload.ticker)
    if content is None:
        raise HTTPException(status_code=404, detail="No hay contenido editorial publicado para este ticker")

    leadership = content.get("leadership") or {}
    ceo = leadership.get("ceo") if isinstance(leadership, dict) else None
    if not isinstance(ceo, dict) or not (ceo.get("name") or "").strip():
        raise HTTPException(status_code=400, detail="Este ticker no tiene un CEO confirmado en leadership.ceo.name")
    if (ceo.get("photo_url") or "").strip():
        raise HTTPException(status_code=409, detail="Este ticker ya tiene una foto — esta herramienta nunca sobrescribe una foto existente")

    try:
        image_bytes = base64.b64decode(payload.image_base64)
    except Exception:
        raise HTTPException(status_code=400, detail="Imagen base64 inválida")
    try:
        image_bytes = await asyncio.to_thread(_resize_ceo_photo, image_bytes)
    except Exception:
        raise HTTPException(status_code=400, detail="No se pudo procesar la imagen")

    ticker = content["ticker"]
    db = get_supabase()
    path = f"{ticker}.jpg"
    try:
        await asyncio.to_thread(
            lambda: db.storage.from_("ceo-photos").upload(
                path=path, file=image_bytes,
                file_options={"content-type": "image/jpeg", "upsert": "true"},
            )
        )
    except Exception:
        try:
            await asyncio.to_thread(
                lambda: db.storage.from_("ceo-photos").update(path=path, file=image_bytes, file_options={"content-type": "image/jpeg"})
            )
        except Exception:
            raise HTTPException(status_code=500, detail="No se pudo subir la imagen a Storage")

    photo_url = await asyncio.to_thread(lambda: db.storage.from_("ceo-photos").get_public_url(path))

    new_ceo = {**ceo, "photo_url": photo_url, "photo_verified_at": datetime.now(timezone.utc).date().isoformat(),
               "photo_pipeline_version": "manual_admin_v1", "photo_author": admin_email}
    if payload.source_url:
        new_ceo["photo_source_url"] = payload.source_url
    if payload.notes:
        new_ceo["photo_notes"] = payload.notes
    new_leadership = {**leadership, "ceo": new_ceo}

    try:
        draft = await qcs.create_draft(
            ticker, content.get("business_model_summary") or "", content.get("moat") or [], content.get("risks") or [],
            admin_email, new_leadership, content.get("industry"),
            content.get("business_model_summary_en"), content.get("sells_summary"), content.get("sells_summary_en"),
            content.get("customers_summary"), content.get("customers_summary_en"),
            content.get("moat_summary"), content.get("moat_summary_en"),
        )
        version = draft["version"]
        await qcs.mark_reviewed(ticker, version, admin_email)
        await qcs.publish_version(ticker, version, admin_email)
    except qcs.QualitativeContentError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    return {"ticker": ticker, "version": version, "photo_url": photo_url}
