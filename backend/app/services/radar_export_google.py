"""Nuvos Radar Reports — Google Sheets export via real Google OAuth
(2026-12-16).

Everything here is gated behind `settings.google_sheets_export_configured`
(checked by every caller in app/api/routes/radar_export.py before these
functions are ever invoked) — there is no Google Cloud project, OAuth
consent screen, or Web-application OAuth 2.0 Client ID/Secret yet, so
until that external setup exists in this environment these functions
simply never run; nothing here fakes success.

Token handling: the user's Google access token is obtained once (code
exchange), used in-memory to create exactly one spreadsheet, and
discarded — never written to Supabase, a cache, a log line, or any
other store. "state" carries the only data this flow needs across the
redirect to Google and back (which user, which ticker/lang) as an
HMAC-signed, time-limited token keyed off `settings.secret_key` — not a
JWT library dependency this codebase doesn't already have.

Single-use state (2026-12-15, P1 remediation): the signed payload also
carries a random `nonce`. Redeeming a callback atomically marks that
nonce consumed in Redis (`SET NX EX`, the same primitive behind
`app.core.cache.acquire_lock`) before the authorization code is ever
exchanged — a second callback for the same state, whether a genuine
replay or two concurrent requests racing each other, sees the nonce
already taken and is rejected. This requires a REAL, reachable Redis —
`acquire_lock`'s own in-memory fallback only dedupes within one worker
process, which would silently fail to stop a replay sent to a different
gunicorn worker, so this module deliberately does not use that
fallback: if Redis isn't configured or isn't reachable right now, the
callback is rejected outright rather than ever granting "unprotected"
single-use access. The raw nonce is never written to a log line (only
generic outcomes — "ok" / "already used" / "redis unavailable" — are
logged).
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import time
import uuid
from typing import Any

import requests
from fastapi import HTTPException

from app.core.config import settings

logger = logging.getLogger("uvicorn.error")

# 2026-12-15, P1 remediation (scope review): only `drive.file` is
# requested. Confirmed against Google's own official reference — both
# spreadsheets.create and spreadsheets.values.batchUpdate (the only two
# Sheets API calls this module makes) list `drive`, `drive.file`, and
# `spreadsheets` as alternative, individually-sufficient OAuth scopes;
# `drive.file` is Google's narrowest option (restricted to files this
# app itself creates/opens) and is classified "Recommended, Non-
# sensitive", whereas the `spreadsheets` scope this used to also request
# is classified "Sensitive" and grants access to ALL of the user's
# existing Sheets — strictly more than this feature ever needs. Removing
# it is a real reduction of Google consent-screen access, not just
# fewer words in a string — still not yet exercised against a live
# Google Cloud OAuth client in this environment (one doesn't exist here
# yet), so this is backed by Google's documented API contract rather
# than an end-to-end call; retest once real OAuth credentials exist.
_SCOPES = "https://www.googleapis.com/auth/drive.file"
_STATE_TTL_SECONDS = 600  # 10 minutes — just long enough for a real consent flow
_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
_SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets"


def _sign_state(payload: dict[str, Any]) -> str:
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    sig = hmac.new(settings.secret_key.encode("utf-8"), body, hashlib.sha256).digest()
    return base64.urlsafe_b64encode(body).decode("ascii") + "." + base64.urlsafe_b64encode(sig).decode("ascii")


def _verify_state(token: str) -> dict[str, Any]:
    try:
        body_b64, sig_b64 = token.split(".", 1)
        body = base64.urlsafe_b64decode(body_b64.encode("ascii"))
        sig = base64.urlsafe_b64decode(sig_b64.encode("ascii"))
    except Exception:
        raise HTTPException(status_code=400, detail={"code": "invalid_state", "message": "Solicitud de Google Sheets inválida."})
    expected = hmac.new(settings.secret_key.encode("utf-8"), body, hashlib.sha256).digest()
    if not hmac.compare_digest(sig, expected):
        raise HTTPException(status_code=400, detail={"code": "invalid_state", "message": "Solicitud de Google Sheets inválida."})
    payload = json.loads(body)
    if time.time() - payload.get("ts", 0) > _STATE_TTL_SECONDS:
        raise HTTPException(status_code=400, detail={"code": "state_expired", "message": "La sesión de Google Sheets expiró, intenta de nuevo."})
    if not payload.get("nonce"):
        # Only ever happens for a state minted before this nonce field
        # existed — treat as invalid rather than skip replay protection.
        raise HTTPException(status_code=400, detail={"code": "invalid_state", "message": "Solicitud de Google Sheets inválida."})
    return payload


def _consume_state_nonce_once(nonce: str) -> bool:
    """Atomically marks `nonce` as spent. True the first (and only) time;
    False on any replay AND whenever Redis isn't configured/reachable —
    deliberately not using `acquire_lock`'s in-memory fallback, since that
    would silently grant "single-use" guarantees that don't actually hold
    across multiple backend workers. Never logs the nonce value itself."""
    from app.core.cache import _get_redis
    r = _get_redis()
    if r is None:
        logger.error("radar_export OAuth callback rejected: Redis unavailable, cannot guarantee single-use state")
        return False
    try:
        ok = bool(r.set(f"radar_export_oauth_nonce:{nonce}", "1", nx=True, ex=_STATE_TTL_SECONDS))
    except Exception as exc:
        logger.error("radar_export OAuth callback rejected: Redis error while consuming state nonce: %s", exc)
        return False
    if not ok:
        logger.warning("radar_export OAuth callback rejected: state nonce already used (replay or concurrent retry)")
    return ok


def build_oauth_authorization_url(user_id: str, ticker: str, lang: str) -> str:
    state = _sign_state({"user_id": user_id, "ticker": ticker, "lang": lang, "ts": time.time(), "nonce": uuid.uuid4().hex})
    params = {
        "client_id": settings.google_oauth_client_id,
        "redirect_uri": settings.google_oauth_redirect_uri,
        "response_type": "code",
        "scope": _SCOPES,
        "access_type": "online",
        "prompt": "consent",
        "state": state,
    }
    from urllib.parse import urlencode
    return f"{_AUTH_ENDPOINT}?{urlencode(params)}"


def _exchange_code_for_token(code: str) -> str:
    resp = requests.post(_TOKEN_ENDPOINT, data={
        "code": code,
        "client_id": settings.google_oauth_client_id,
        "client_secret": settings.google_oauth_client_secret,
        "redirect_uri": settings.google_oauth_redirect_uri,
        "grant_type": "authorization_code",
    }, timeout=15)
    if resp.status_code != 200:
        logger.error("Google OAuth token exchange failed: %s %s", resp.status_code, resp.text[:300])
        raise HTTPException(status_code=502, detail={"code": "google_oauth_exchange_failed", "message": "No se pudo completar la conexión con Google."})
    access_token = resp.json().get("access_token")
    if not access_token:
        raise HTTPException(status_code=502, detail={"code": "google_oauth_exchange_failed", "message": "No se pudo completar la conexión con Google."})
    return access_token


def _na(value, placeholder="No disponible"):
    return value if value not in (None, "") else placeholder


def _model_to_sheet_values(model: dict) -> list[dict]:
    """One grid per Radar section, mirroring the xlsx layout but as plain
    row/value lists — the Sheets API batchUpdate payload format."""
    sections = model["sections"]
    sheets: list[dict] = []

    def add(title: str, rows: list[list]):
        sheets.append({"title": title[:99], "rows": rows})

    resumen = sections["resumen"]
    add("Resumen ejecutivo", [
        [f"{model.get('company_name') or model['ticker']} ({model['ticker']})"],
        [],
        ["Pitch", _na(resumen.get("one_liner_pitch"))],
        ["Puntaje Nuvos", _na(resumen.get("score"))],
        ["Clasificación", _na(resumen.get("score_label"))],
        ["Sector", _na(resumen.get("sector"))],
        ["Bolsa", _na(resumen.get("exchange"))],
    ] if resumen.get("available") else [["Resumen ejecutivo"], [_na(resumen.get("note"))]])

    negocio = sections["negocio"]
    add("Modelo de negocio", [
        ["Resumen del modelo de negocio"],
        [_na(negocio.get("business_model_summary"))],
        [],
        ["Qué vende"],
        [_na(negocio.get("sells_summary"))],
    ] if negocio.get("available") else [["Modelo de negocio"], [_na(negocio.get("note"))]])

    industria = sections["industria"]
    if industria.get("available"):
        rows = [["Competidores por segmento"], ["Segmento", "Rivales"]]
        for c in industria.get("competitors") or []:
            rows.append([_na(c.get("segment")), ", ".join(c.get("rivals") or []) or "No disponible"])
        add("Industria", rows)
    else:
        add("Industria", [["Industria"], [_na(industria.get("note"))]])

    riesgos = sections["riesgos"]
    if riesgos.get("available"):
        rows = [["Categoría", "Explicación"]]
        for r in riesgos.get("rows") or []:
            rows.append([_na(r.get("category")), _na(r.get("explanation"))])
        add("Riesgos", rows)
    else:
        add("Riesgos", [["Riesgos"], [_na(riesgos.get("note"))]])

    liderazgo = sections["liderazgo"]
    if liderazgo.get("available"):
        ceo = liderazgo.get("ceo") or {}
        add("Liderazgo", [
            ["CEO", _na(ceo.get("name"))],
            ["Desde", _na(ceo.get("since"))],
            ["Rol", _na(ceo.get("role_explanation"))],
        ])
    else:
        add("Liderazgo", [["Liderazgo"], [_na(liderazgo.get("note"))]])

    tesis = sections["tesis"]
    if tesis.get("available"):
        rows = [[k, str(v)] for k, v in tesis.items() if k not in ("available", "note")]
        add("Tesis de inversión", rows)
    else:
        add("Tesis de inversión", [["Tesis de inversión"], [_na(tesis.get("note"))]])

    finanzas = sections["finanzas"]
    if finanzas.get("available"):
        rows = [["Puntaje Nuvos", _na(finanzas.get("score"))], ["Clasificación", _na(finanzas.get("score_label"))]]
        for k, v in (finanzas.get("financial_health") or {}).items():
            rows.append([k, v])
        add("Finanzas", rows)
    else:
        add("Finanzas", [["Finanzas"], [_na(finanzas.get("note"))]])

    valuacion = sections["valuacion"]
    if valuacion.get("available"):
        add("Valuación", [
            ["Precio actual", valuacion.get("current_price")],
            ["Valor justo base", valuacion.get("base_fair_value")],
            ["Conservador", valuacion.get("conservative")],
            ["Optimista", valuacion.get("optimistic")],
            ["Margen de seguridad %", valuacion.get("margin_of_safety_pct")],
        ])
    else:
        add("Valuación", [["Valuación"], [_na(valuacion.get("note"))]])

    fuentes = sections["fuentes_metodologia"]
    add("Fuentes y metodología", [
        ["Metodología"],
        [_na(fuentes.get("methodology_note"))],
        ["Generado", _na(model.get("generated_at"))],
    ])

    return sheets


async def handle_oauth_callback(code: str, state: str) -> dict:
    """Exchanges `code`, builds this one export's real data model
    (same shared model the xlsx/pptx generators use), creates a new
    Google Sheet in the user's own Drive, writes it, and returns the
    live spreadsheet URL. Raises HTTPException on any failure — callers
    translate that into an honest error redirect, never a fake success."""
    payload = _verify_state(state)
    user_id, ticker, lang = payload["user_id"], payload["ticker"], payload["lang"]

    if not _consume_state_nonce_once(payload["nonce"]):
        raise HTTPException(status_code=400, detail={
            "code": "state_already_used",
            "message": "Esta solicitud de Google Sheets ya fue utilizada o no se pudo verificar. Intenta de nuevo.",
        })

    # Re-validate Premium NOW, with live data — the check at
    # /google/oauth/start only proves the user was Premium when the OAuth
    # flow began; a cancellation/expiry during the Google consent screen
    # must not still result in a document being created. Fails closed
    # (raises 403) on any Supabase read error — same contract as the
    # xlsx/pptx export routes.
    from app.api.routes.radar_export import _require_premium
    await _require_premium(user_id)

    access_token = _exchange_code_for_token(code)
    headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}

    from app.services.radar_export_service import build_radar_export_model
    model = await build_radar_export_model(ticker, lang, user_id, use_ai=True, thesis=None)
    sheets = _model_to_sheet_values(model)

    title = f"Nuvos Radar — {model.get('company_name') or model['ticker']} ({model['ticker']})"
    create_resp = requests.post(_SHEETS_API, headers=headers, json={
        "properties": {"title": title},
        "sheets": [{"properties": {"title": s["title"]}} for s in sheets],
    }, timeout=20)
    if create_resp.status_code != 200:
        logger.error("Google Sheets create failed: %s %s", create_resp.status_code, create_resp.text[:300])
        raise HTTPException(status_code=502, detail={"code": "google_sheets_create_failed", "message": "No se pudo crear la hoja de cálculo en Google Drive."})
    spreadsheet = create_resp.json()
    spreadsheet_id = spreadsheet["spreadsheetId"]

    data_payload = [
        {"range": f"'{s['title']}'!A1", "values": [[str(c) if c is not None else "" for c in row] or [""] for row in s["rows"]] or [[""]]}
        for s in sheets
    ]
    update_resp = requests.post(
        f"{_SHEETS_API}/{spreadsheet_id}/values:batchUpdate",
        headers=headers,
        json={"valueInputOption": "USER_ENTERED", "data": data_payload},
        timeout=20,
    )
    if update_resp.status_code != 200:
        logger.error("Google Sheets batchUpdate failed: %s %s", update_resp.status_code, update_resp.text[:300])
        raise HTTPException(status_code=502, detail={"code": "google_sheets_write_failed", "message": "La hoja se creó pero no se pudo completar con los datos."})

    return {
        "ticker": model["ticker"],
        "spreadsheet_url": spreadsheet.get("spreadsheetUrl") or f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit",
    }
