"""Nuvos Radar Reports — export endpoints (2026-12-16).

Premium-only. Every endpoint re-verifies entitlement itself with a real
DB read of the user's profile (via `_require_premium`) — the frontend
hiding the export button is never the only gate, exactly per the
original brief ("nunca solo ocultar un botón"). No guest/public export
endpoint exists: `get_current_user_id` requires a real authenticated
session, so a logged-out visitor gets a 401 before the Premium check
ever runs.

Unlike chat.py's `_is_premium` (which fails OPEN — assumes premium —
when the profile can't be read, because the cost of a real Premium user
occasionally hitting the chat wall during a transient error is worse
than a free user getting one extra chat reply), export fails CLOSED:
a user we can't positively confirm as Premium does not get a paid
export. Chat's failure mode is "annoy a real subscriber"; export's
failure mode would be "give away a paid feature to an unknown".
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.api.deps import get_current_user_id
from app.core.config import settings
from app.core.database import get_supabase, run_query

logger = logging.getLogger("uvicorn.error")

router = APIRouter(prefix="/radar/export", tags=["radar-export"])


async def _require_premium(user_id: str) -> None:
    """Raises 403 for free/expired/unreadable-profile users. Re-fetches
    the profile fresh (raw dict, not the UserProfile model — which has
    no `premium_until` field) on every call, so a mid-session downgrade
    (cancellation, trial expiry) is caught on the very next export
    request, not just the next login. Fails CLOSED on any read error —
    see this module's docstring for why export's default differs from
    chat.py's fail-OPEN `_is_premium`."""
    try:
        db = get_supabase()
        result = await run_query(
            db.table("user_profiles")
            .select("subscription_tier, trial_started_at, streak_bonus_premium_until, premium_until")
            .eq("user_id", user_id)
        )
        row = result.data[0] if result.data else None
    except Exception as exc:
        logger.error("radar_export._require_premium(%s): profile read failed: %s", user_id, exc)
        row = None
    if row is None:
        raise HTTPException(status_code=403, detail={
            "code": "premium_required",
            "message": "Esta función es exclusiva para usuarios Premium.",
        })
    from app.core.subscription import is_premium_active
    premium = is_premium_active(
        row.get("subscription_tier"),
        row.get("trial_started_at"),
        row.get("streak_bonus_premium_until"),
        row.get("premium_until"),
    )
    if not premium:
        raise HTTPException(status_code=403, detail={
            "code": "premium_required",
            "message": "Esta función es exclusiva para usuarios Premium.",
        })


# 2026-12-15, P1 remediation: the investment thesis used to travel as a
# JSON query parameter on a GET (expo-file-system's downloadAsync/
# File.downloadFileAsync — the only way Mobile can hand a binary response
# straight to the native share/save sheet — issues a plain GET with no
# method/body override available, confirmed by reading both its legacy
# and current TypeScript defs). Query params land in access logs, proxy
# logs and browser history, so that's no longer where the thesis goes.
# Flow: POST /{ticker}/prepare takes the thesis in the body, builds the
# file immediately, and returns an opaque single-use download token.
#
# 2026-12-16, follow-up audit: GET /download/{token} still put the
# token itself (not the thesis) in the URL path — and a real repro with
# gunicorn's/uvicorn's own default access-log format proved that path
# segment lands in plaintext in every access log line (what Railway
# captures as this service's logs), on every single download, no
# exceptions. Query string vs path makes no difference to an access
# logger — both are part of the logged request line. The token is now
# carried in a custom header (`X-Radar-Download-Token`) instead,
# never in the URL at all, and the route itself is static
# (/download, no path/query parameter to log). Access loggers log the
# request line (method + path + protocol), never arbitrary request
# headers, so this closes the vector for good rather than just moving
# it — confirmed by re-running the same local repro against the new
# route shape (see the delivery report for the exact command/output).
_THESIS_MAX_CHARS = 4000
RADAR_DOWNLOAD_TOKEN_HEADER = "X-Radar-Download-Token"

# Applied to every response that hands over a user's private export —
# 2026-12-16 audit finding: nothing in this app set explicit no-cache
# headers on these responses, relying only on "the request is
# authenticated" to keep a shared/intermediate cache from storing a
# Premium user's financial file. HTTP allows (doesn't require) a
# compliant shared cache to skip caching an authenticated response by
# default — an explicit directive doesn't depend on every cache in the
# path being spec-compliant.
_NO_STORE_HEADERS = {
    "Cache-Control": "private, no-store",
    "Pragma": "no-cache",
    "Expires": "0",
}


class _PrepareExportBody(BaseModel):
    format: str = Field(pattern="^(xlsx|pptx)$")
    lang: str = "es"
    thesis: dict | None = None


def _validate_thesis_body(thesis: dict | None) -> dict | None:
    if thesis is None:
        return None
    import json
    if len(json.dumps(thesis)) > _THESIS_MAX_CHARS:
        logger.warning("radar_export: thesis body exceeded %d chars, dropping it (export proceeds without it)", _THESIS_MAX_CHARS)
        return None
    return thesis


async def _build_model(ticker: str, lang: str, user_id: str, thesis: dict | None):
    from app.services.radar_export_service import build_radar_export_model
    return await build_radar_export_model(ticker, lang, user_id, use_ai=True, thesis=thesis)


_MEDIA_TYPES = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


@router.post("/{ticker}/prepare")
async def prepare_export(
    ticker: str,
    body: _PrepareExportBody = Body(...),
    user_id: str = Depends(get_current_user_id),
):
    """Generates the requested export now (thesis, if any, arrives only in
    this POST body) and stores it under a short-lived, single-use, opaque
    token for the client to fetch via GET /download (token in the
    `X-Radar-Download-Token` header). Never returns the file bytes
    directly — only the token.

    2026-12-16 audit: `store_prepared_export` is Redis-only now — it
    raises `RadarExportStorageUnavailable` rather than ever returning a
    token backed only by this one process's memory, which is what a
    503 below means."""
    await _require_premium(user_id)
    thesis = _validate_thesis_body(body.thesis)
    model = await _build_model(ticker, body.lang, user_id, thesis)
    if body.format == "xlsx":
        from app.services.radar_export_xlsx import build_radar_export_xlsx
        data = build_radar_export_xlsx(model)
    else:
        from app.services.radar_export_pptx import build_radar_export_pptx
        data = build_radar_export_pptx(model)
    filename = f"nuvos-radar-{model['ticker']}.{body.format}"
    from app.services.radar_export_download_tokens import (
        RadarExportStorageUnavailable,
        store_prepared_export,
    )
    try:
        token = store_prepared_export(user_id, filename, _MEDIA_TYPES[body.format], data)
    except RadarExportStorageUnavailable:
        # Never a raw Redis error/hostname back to the client — just "try
        # again shortly".
        raise HTTPException(status_code=503, detail={
            "code": "export_storage_unavailable",
            "message": "No se pudo preparar la descarga en este momento. Intenta de nuevo en unos segundos.",
        })
    return {"download_token": token, "filename": filename, "expires_in": 120}


@router.get("/download")
async def download_prepared_export(
    user_id: str = Depends(get_current_user_id),
    x_radar_download_token: str | None = Header(default=None, alias=RADAR_DOWNLOAD_TOKEN_HEADER),
):
    """Redeems a token minted by POST /{ticker}/prepare. The token travels
    in the `X-Radar-Download-Token` header, never in the URL — a 2026-
    12-16 audit proved that a path/query segment still ends up in
    plaintext in gunicorn's/uvicorn's own default access log on every
    request (confirmed with a live repro against this exact ASGI stack),
    which a path segment instead of a query string does nothing to
    prevent; access loggers log the request line, never request headers.
    This route is static (no path/query parameter at all) so there is
    nothing sensitive for any access logger, proxy, or `request.url.path`-
    logging code (e.g. this app's own global exception handler) to ever
    capture here.

    Revalidates Premium again here (a prepare-time check does not prove
    this GET, which can arrive moments or minutes later, is still
    entitled) — fails closed exactly like every other export endpoint.
    The token is single-use regardless of outcome: once read, it's gone,
    even for a rejected request, so a wrong-owner guess can't be retried
    against the same token. Raises 503 (never 404) if Redis itself is
    unavailable — a real storage outage is a different situation from an
    expired/consumed/unknown token and the client should treat them
    differently (503 → retry later; 404 → the export needs to be
    re-prepared)."""
    await _require_premium(user_id)
    if not x_radar_download_token:
        raise HTTPException(status_code=400, detail={
            "code": "download_token_missing",
            "message": "Falta el token de descarga.",
        })
    from app.services.radar_export_download_tokens import (
        RadarExportStorageUnavailable,
        redeem_prepared_export,
    )
    try:
        payload = redeem_prepared_export(x_radar_download_token)
    except RadarExportStorageUnavailable:
        raise HTTPException(status_code=503, detail={
            "code": "export_storage_unavailable",
            "message": "No se pudo completar la descarga en este momento. Intenta de nuevo en unos segundos.",
        })
    if payload is None:
        raise HTTPException(status_code=404, detail={
            "code": "download_token_not_found",
            "message": "Este enlace de descarga ya expiró o ya fue utilizado. Genera el archivo de nuevo.",
        })
    if payload["user_id"] != user_id:
        # Deliberately never logs the token itself — only the mismatch,
        # by requester id, which is already-known, non-sensitive data.
        logger.warning("radar_export.download_prepared_export: token user_id mismatch for requester %s", user_id)
        raise HTTPException(status_code=403, detail={
            "code": "download_token_forbidden",
            "message": "Este enlace de descarga no pertenece a tu cuenta.",
        })
    import base64
    content = base64.b64decode(payload["content_b64"])
    return Response(
        content=content,
        media_type=payload["media_type"],
        headers={
            "Content-Disposition": f'attachment; filename="{payload["filename"]}"',
            **_NO_STORE_HEADERS,
        },
    )


@router.get("/google/status")
async def google_export_status(user_id: str = Depends(get_current_user_id)):
    """Lets the frontend show "Conectar Google" vs "No disponible
    todavía" for the Sheets option honestly, without guessing — never
    returns configured=True unless real OAuth client credentials exist
    in this environment."""
    await _require_premium(user_id)
    return {"configured": settings.google_sheets_export_configured}


@router.get("/google/oauth/start")
async def google_oauth_start(
    ticker: str = Query(...),
    lang: str = Query(default="es"),
    user_id: str = Depends(get_current_user_id),
):
    await _require_premium(user_id)
    if not settings.google_sheets_export_configured:
        raise HTTPException(status_code=503, detail={
            "code": "google_oauth_not_configured",
            "message": "La exportación a Google Sheets todavía no está configurada en este entorno.",
        })
    from app.services.radar_export_google import build_oauth_authorization_url
    url = build_oauth_authorization_url(user_id=user_id, ticker=ticker, lang=lang)
    return {"authorization_url": url}


@router.get("/google/oauth/callback")
async def google_oauth_callback(code: str = Query(...), state: str = Query(...)):
    """Public by necessity (Google redirects the browser here directly,
    with no way to attach our own Authorization header) — but every
    real action happens inside `handle_oauth_callback`, which decodes
    `state` (itself only ever minted by `/google/oauth/start` for an
    already-Premium-verified user, HMAC-signed with settings.secret_key,
    and expiring after 10 minutes) and re-resolves the acting user and
    requested ticker/lang from it, never from a client-supplied value.
    The exchanged Google access token is used once, in-memory, to
    create the sheet and is never persisted anywhere — satisfying "never
    store OAuth tokens insecurely" by not storing them at all. Redirects
    the browser back to the Web app with the result (sheet URL or an
    error code) as a query param rather than returning JSON, since this
    request IS the browser's top-level navigation back from Google."""
    from fastapi.responses import RedirectResponse

    web_base = (settings.frontend_url or "").rstrip("/")

    def _redirect(ticker: str | None, **params: str) -> RedirectResponse:
        from urllib.parse import urlencode
        path = f"/subvaluadas/radar/{ticker}" if ticker else "/subvaluadas"
        return RedirectResponse(url=f"{web_base}{path}?{urlencode(params)}")

    if not settings.google_sheets_export_configured:
        return _redirect(None, radar_export_google="not_configured")
    from app.services.radar_export_google import handle_oauth_callback
    try:
        result = await handle_oauth_callback(code=code, state=state)
    except HTTPException as exc:
        logger.warning("google_oauth_callback failed: %s", exc.detail)
        return _redirect(None, radar_export_google="error")
    return _redirect(result["ticker"], radar_export_google="success", sheet_url=result["spreadsheet_url"])
