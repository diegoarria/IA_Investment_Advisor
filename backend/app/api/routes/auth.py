import asyncio
import logging
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, HTTPException, Depends, Request, Response, Header, Cookie
from app.core.config import settings
from app.core.database import get_supabase, get_auth_session_client, run_query, run_auth
from app.models.user import AuthRequest, TokenResponse
from app.api.deps import get_current_user_id, is_definitive_auth_rejection
from app.core.cache import cache_get, cache_set, cache_delete
from app.core.limiter import limiter
from app.core.security import (
    check_login_lockout, record_login_failure, record_login_success,
    check_reset_code_lockout, record_reset_code_failure, record_reset_code_success,
    log_security_event, client_ip,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])


def _ua_lang(request: Request) -> dict:
    """Shorthand for the two headers every log_security_event call here
    passes through, for device/client attribution (see security.py's
    log_security_event docstring)."""
    return {
        "user_agent": request.headers.get("user-agent"),
        "accept_language": request.headers.get("accept-language"),
    }

# Web reads auth from these httpOnly cookies instead of localStorage (never
# JS-readable, so an XSS bug can't exfiltrate the token). Mobile is untouched —
# it keeps sending `Authorization: Bearer <token>` from SecureStore, and the
# response body below still carries both tokens for it. `secure`/`samesite`
# differ locally (plain http://localhost) vs production (cross-site https
# between the web app's domain and this API's domain needs SameSite=None).
_IS_PROD = settings.environment == "production"
_COOKIE_KW = {
    "httponly": True,
    "secure": _IS_PROD,
    "samesite": "none" if _IS_PROD else "lax",
    "path": "/",
    # Without an explicit Domain, a cookie is "host-only" — valid on the
    # EXACT host that set it, not its subdomains. next.config.ts's rewrite
    # proxy (see apiBase.ts) treats both nuvosai.com and www.nuvosai.com as
    # equally valid first-party origins, but Vercel 307-redirects the apex
    # to www site-wide — and Safari is well known for dropping/not-storing
    # Set-Cookie headers that arrive on a redirected fetch/XHR response. A
    # user whose session cookie ended up host-only on one of these two
    # hosts (e.g. a request that happened to resolve against the apex
    # before/without following that redirect) would silently 401 on every
    # API call made from the other — looking exactly like "I'm Premium but
    # navigating flips me to Free" (fetchStatus's 401 path leaves `tier`
    # stuck at its cold-start default instead of ever refreshing it).
    # Confirmed 2026-09-16 via a live redirect-chain check against
    # production. Domain=.nuvosai.com makes the cookie valid on the apex
    # AND every subdomain, so it no longer matters which one any given
    # request/redirect actually lands on.
    **({"domain": ".nuvosai.com"} if _IS_PROD else {}),
}


# Diego, 2026-10-02: "deja la sesión iniciada siempre" — 400 days is the
# longest any browser keeps a cookie (Chrome caps Max-Age at 400 days), and
# it's a sliding window renewed on every refresh, so anyone who opens Nuvos
# at least once a year never sees the login screen again.
_REFRESH_COOKIE_MAX_AGE = 60 * 60 * 24 * 400  # 400 days


def _set_auth_cookies(response: Response, access_token: str, refresh_token: str | None) -> None:
    # This is a SLIDING window, not a fixed one: every successful call to
    # /api/auth/refresh re-sets this cookie with a fresh 400-day clock (see the
    # `refresh_token` route below, which calls this on every refresh). So a
    # user who opens the app at least once a year never sees a login
    # screen — only real inactivity beyond that, or an explicit logout /
    # password change, actually ends the session. Not made infinite on
    # purpose: an unlimited refresh_token is effectively a permanent
    # credential, and if one were ever leaked it would grant indefinite
    # account access with no natural expiry to cut it off.
    response.set_cookie("access_token", access_token, max_age=60 * 60, **_COOKIE_KW)
    if refresh_token:
        response.set_cookie("refresh_token", refresh_token, max_age=_REFRESH_COOKIE_MAX_AGE, **_COOKIE_KW)


def _clear_auth_cookies(response: Response) -> None:
    # Must match set_cookie's domain exactly, or the browser treats this as
    # a delete for a DIFFERENT (host-only) cookie and leaves the real,
    # domain-scoped session cookie (set with Domain=.nuvosai.com in prod)
    # in place — logout would look successful while the old session
    # remained valid.
    domain_kw = {"domain": ".nuvosai.com"} if _IS_PROD else {}
    response.delete_cookie("access_token", path="/", **domain_kw)
    response.delete_cookie("refresh_token", path="/", **domain_kw)

# Holds strong references to fire-and-forget tasks so the GC can't collect them
# before they finish. Tasks remove themselves when done.
_bg_tasks: set[asyncio.Task] = set()


def _fire(coro) -> None:
    """Schedule a coroutine as a background task with GC protection."""
    task = asyncio.create_task(coro)
    _bg_tasks.add(task)
    task.add_done_callback(_bg_tasks.discard)

_RESET_TTL = 900  # 15 minutes

def _set_reset_code(key: str, value: dict) -> None:
    cache_set(key, value, ttl=_RESET_TTL)

def _get_reset_code(key: str) -> dict | None:
    return cache_get(key)

def _del_reset_code(key: str) -> None:
    cache_delete(key)


_WELCOME_COPY = {
    "es": {
        "subject": "Ya eres parte de Nuvos AI 🎉",
        "header_tagline": "Tu cuenta ya está lista",
        "heading": "Ya eres parte de Nuvos AI",
        "intro": "Tu cuenta está lista. Ya puedes hablar con tu mentor financiero personal, "
                 "entender tu portafolio y tomar mejores decisiones con tu dinero — en español, sin jerga.",
        "features": [
            ("💬", "Pregúntale al mentor", "Cualquier duda sobre inversiones, sin importar qué tan básica sea. Sin juicios."),
            ("📊", "Analiza tu portafolio", "Descubre qué tan arriesgado está tu dinero y qué pasaría en una crisis como 2008."),
            ("🎯", "Practica sin arriesgar", "Usa el paper trading para aprender a invertir con dinero virtual antes de usar el real."),
        ],
        "trial_html": 'Tienes <strong style="color:#00d47e">30 días de Premium gratis</strong> incluidos en tu cuenta nueva. Úsalos para explorar todo sin límites.',
        "cta": "Empezar ahora →",
        "footer": "Nuvos AI · Tu mentor financiero personal · nuvosai.com",
        "html_lang": "es",
    },
    "en": {
        "subject": "You're in — welcome to Nuvos AI 🎉",
        "header_tagline": "Your account is ready",
        "heading": "You're part of Nuvos AI now",
        "intro": "Your account is ready. You can now talk to your personal financial mentor, "
                 "understand your portfolio, and make better decisions with your money — no jargon, ever.",
        "features": [
            ("💬", "Ask your mentor anything", "Any question about investing, no matter how basic. No judgment."),
            ("📊", "Analyze your portfolio", "See how risky your money really is and what a crash like 2008 would do to it."),
            ("🎯", "Practice risk-free", "Use paper trading to learn before you invest a single real dollar."),
        ],
        "trial_html": 'You have <strong style="color:#00d47e">30 days of Premium free</strong> included in your new account. Use them to explore everything with no limits.',
        "cta": "Get started →",
        "footer": "Nuvos AI · Your personal financial mentor · nuvosai.com",
        "html_lang": "en",
    },
}


async def _send_welcome_email(email: str, language: str | None = None, attempt: int = 1) -> None:
    """
    Send the welcome email in the user's UI language at signup. Retries up to
    3 times with exponential backoff. Logs success and every failure — never
    swallows errors silently.
    """
    from app.services.email_service import send_email, _nuvos_email_header, _feature_rows
    copy = _WELCOME_COPY.get(language or "es", _WELCOME_COPY["es"])
    header = _nuvos_email_header(copy["header_tagline"])
    features_html = _feature_rows(copy["features"])
    html = f"""<!DOCTYPE html>
<html lang="{copy['html_lang']}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#0a0c12;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,sans-serif">
<div style="max-width:600px;margin:0 auto;padding:32px 16px">
  <div style="border-radius:20px;overflow:hidden;border:1px solid #2a2d3a">
    {header}
    <div style="background:#1a1d27;padding:36px 32px">
      <div style="text-align:center;margin-bottom:22px">
        <div style="font-size:44px;line-height:1;margin-bottom:12px">🎉</div>
        <h1 style="margin:0;color:#f4f5f7;font-size:25px;font-weight:900;letter-spacing:-0.4px">
          {copy['heading']}
        </h1>
      </div>
      <p style="margin:0 0 26px;color:#9aa0ac;font-size:14.5px;line-height:1.7;text-align:center">
        {copy['intro']}
      </p>

      <div style="background:#111318;border:1px solid #2a2d3a;border-radius:16px;padding:20px 20px 6px;margin-bottom:22px">
        {features_html}
      </div>

      <div style="background:rgba(0,212,126,0.08);border:1px solid rgba(0,212,126,0.25);border-radius:14px;padding:16px 18px;margin-bottom:26px;text-align:center">
        <p style="margin:0;color:#e5e7eb;font-size:13.5px;line-height:1.6">
          {copy['trial_html']}
        </p>
      </div>

      <a href="https://nuvosai.com/home"
         style="display:block;text-align:center;background:linear-gradient(135deg,#00a85e,#00d47e);color:#04140b;font-size:15.5px;font-weight:900;text-decoration:none;padding:15px 24px;border-radius:14px;box-shadow:0 8px 24px rgba(0,168,94,0.25)">
        {copy['cta']}
      </a>

      <div style="border-top:1px solid #2a2d3a;margin-top:26px;padding-top:18px;text-align:center">
        <p style="margin:0;color:#5b6270;font-size:11px;line-height:1.6">{copy['footer']}</p>
      </div>
    </div>
  </div>
</div>
</body>
</html>"""

    try:
        ok = await send_email(email, copy["subject"], html)
        if ok:
            logger.info("Welcome email sent → %s (lang=%s)", email, language or "es")
            return
        # send_email returned False (API error / missing key)
        raise RuntimeError("send_email returned False")
    except Exception as exc:
        if attempt < 3:
            delay = 10 * attempt  # 10s, 20s
            logger.warning(
                "Welcome email attempt %d/3 failed for %s (%s) — retrying in %ds",
                attempt, email, exc, delay,
            )
            await asyncio.sleep(delay)
            await _send_welcome_email(email, language, attempt + 1)
        else:
            logger.error(
                "Welcome email FAILED after 3 attempts for %s: %s", email, exc
            )


@router.post("/register", response_model=TokenResponse)
@limiter.limit("5/hour")
async def register(request: Request, response: Response, body: AuthRequest):
    # Not on the shared AuthRequest model itself — that model is also used
    # by /login, where an existing account's password (created before this
    # minimum existed, or under whatever Supabase's own default was) must
    # still be accepted. Kept in sync with reset_password's own minimum below.
    if len(body.password) < 10:
        raise HTTPException(status_code=400, detail="La contraseña debe tener al menos 10 caracteres.")
    try:
        db = get_auth_session_client()
        result = db.auth.sign_up({
            "email": body.email,
            "password": body.password,
        })
        if result.user is None:
            raise HTTPException(status_code=400, detail="No se pudo crear la cuenta")
        if result.session is None:
            raise HTTPException(status_code=400, detail="Cuenta creada. Revisa tu correo para confirmar.")

        _fire(_send_welcome_email(body.email, body.language))

        _set_auth_cookies(response, result.session.access_token, result.session.refresh_token)
        return TokenResponse(
            access_token=result.session.access_token,
            refresh_token=result.session.refresh_token,
            user_id=result.user.id,
        )
    except HTTPException:
        raise
    except Exception as e:
        msg = str(e)
        if "already registered" in msg or "already been registered" in msg or "User already registered" in msg:
            log_security_event("register_duplicate_email", email=body.email, ip=client_ip(request), **_ua_lang(request))
            raise HTTPException(status_code=400, detail="Este email ya tiene una cuenta. Inicia sesión.")
        raise HTTPException(status_code=400, detail=f"Error al crear cuenta: {msg}")


@router.post("/login", response_model=TokenResponse)
@limiter.limit("15/minute")
async def login(request: Request, response: Response, body: AuthRequest):
    email = body.email.strip().lower()
    ip = client_ip(request)
    # Reject before ever touching Supabase if this email or IP is already
    # locked out from prior failures — this is what actually stops
    # brute-force/credential-stuffing, not just the per-minute rate limit
    # above (which alone would still allow ~15 guesses/min indefinitely).
    check_login_lockout(email, ip)
    try:
        db = get_auth_session_client()
        result = db.auth.sign_in_with_password({
            "email": email,
            "password": body.password,
        })
        if result.user is None:
            record_login_failure(email, ip, **_ua_lang(request))
            raise HTTPException(status_code=401, detail="Credenciales inválidas")
        record_login_success(email, ip)
        _set_auth_cookies(response, result.session.access_token, result.session.refresh_token)
        return TokenResponse(
            access_token=result.session.access_token,
            refresh_token=result.session.refresh_token,
            user_id=result.user.id,
        )
    except HTTPException:
        raise
    except Exception as e:
        record_login_failure(email, ip, **_ua_lang(request))
        raise HTTPException(status_code=401, detail="Credenciales inválidas")


@router.post("/refresh")
@limiter.limit("30/minute")
async def refresh_token(request: Request, response: Response, body: dict):
    try:
        # Mobile sends refresh_token in the JSON body (from SecureStore). Web
        # can't do that anymore post-cookie-migration — it never has JS access
        # to the refresh token — so it relies on the httpOnly cookie instead.
        token = body.get("refresh_token") or request.cookies.get("refresh_token") or ""
        if not token:
            raise HTTPException(status_code=401, detail="refresh_token requerido")
        db = get_auth_session_client()
        result = None
        last_exc: Exception | None = None
        # One quick retry on a transient failure, inside the same request —
        # the refresh token is only consumed when Supabase answers, so a
        # retry after a network error is safe.
        for attempt in range(2):
            try:
                result = await run_auth(db.auth.refresh_session, token)
                break
            except Exception as e:
                last_exc = e
                if is_definitive_auth_rejection(e) or attempt == 1:
                    raise
                await asyncio.sleep(0.5)
        if result is None or result.session is None:
            raise HTTPException(status_code=401, detail="Sesión inválida o expirada")
        _set_auth_cookies(response, result.session.access_token, result.session.refresh_token)
        return {
            "access_token": result.session.access_token,
            "refresh_token": result.session.refresh_token,
        }
    except HTTPException:
        raise
    except Exception as e:
        # Diego, 2026-10-02: "deja la sesión iniciada siempre". This used to
        # answer 401 for ANY failure — a Supabase timeout or network blip
        # made both clients treat a valid session as expired and log the
        # user out. Only a real rejection is 401 now; anything transient is
        # 503 so the client keeps its tokens and simply retries later.
        if is_definitive_auth_rejection(e):
            raise HTTPException(status_code=401, detail="Sesión inválida o expirada")
        logger.warning("auth/refresh transient failure (session kept): %s", e)
        raise HTTPException(status_code=503, detail="No se pudo renovar la sesión ahora; reintenta")


@router.post("/set-session")
@limiter.limit("30/minute")
async def set_session(request: Request, response: Response, body: dict):
    """Web-only edge case: another tab refreshed via the Supabase JS SDK
    directly (not through our /refresh), so our httpOnly cookie is stale but
    the Supabase client-side session is still valid. The frontend reads that
    session (access_token is transiently in JS memory for this one call, never
    persisted) and hands it here just to re-mint our cookie — validated first
    so a client can't set an arbitrary user's cookie."""
    access_token = body.get("access_token", "")
    refresh_token = body.get("refresh_token")
    if not access_token:
        raise HTTPException(status_code=400, detail="access_token requerido")
    from app.api.deps import _resolve_user_token
    await _resolve_user_token(access_token)  # raises 401 if invalid — don't trust blindly
    _set_auth_cookies(response, access_token, refresh_token)
    return {"ok": True}


@router.post("/forgot-password")
@limiter.limit("3/hour")
async def forgot_password(request: Request, body: dict):
    email = body.get("email", "").strip().lower()
    if not email:
        raise HTTPException(status_code=400, detail="Email requerido")
    log_security_event("password_reset_requested", email=email, ip=client_ip(request), **_ua_lang(request))
    db = get_supabase()
    try:
        from app.core.database import find_auth_user
        user = await find_auth_user(db, email=email)
        if user:
            code = f"{secrets.randbelow(1000000):06d}"
            _set_reset_code(f"reset_code:email:{email}", {"code": code})
            from app.services.email_service import send_email
            from app.core.database import run_query
            lang_res = await run_query(
                db.table("user_profiles").select("preferred_language").eq("user_id", user.id).limit(1)
            )
            is_en = ((lang_res.data or [{}])[0].get("preferred_language") or "es") == "en"
            if is_en:
                html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#0f1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <div style="max-width:480px;margin:0 auto;padding:40px 20px">
    <div style="background:#1a1d27;border-radius:20px;padding:32px;border:1px solid #2a2d3a">
      <div style="color:#fff;font-size:20px;font-weight:800;margin-bottom:8px">Verification code</div>
      <p style="color:#9ca3af;font-size:14px;margin:0 0 28px">Use this code to reset your Nuvos AI password. It expires in 15 minutes.</p>
      <div style="background:#0f1117;border-radius:14px;padding:28px;text-align:center;border:1px solid #2a2d3a;letter-spacing:10px;font-size:36px;font-weight:900;color:#22c55e;margin-bottom:24px">{code}</div>
      <p style="color:#6b7280;font-size:12px;margin:0;text-align:center">If you didn't request this, ignore this email.</p>
    </div>
  </div>
</body></html>"""
                subject = "Your verification code — Nuvos AI"
            else:
                html = f"""<!DOCTYPE html>
<html><head><meta charset="utf-8"></head>
<body style="margin:0;padding:0;background:#0f1117;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif">
  <div style="max-width:480px;margin:0 auto;padding:40px 20px">
    <div style="background:#1a1d27;border-radius:20px;padding:32px;border:1px solid #2a2d3a">
      <div style="color:#fff;font-size:20px;font-weight:800;margin-bottom:8px">Código de verificación</div>
      <p style="color:#9ca3af;font-size:14px;margin:0 0 28px">Usa este código para restablecer tu contraseña en Nuvos AI. Expira en 15 minutos.</p>
      <div style="background:#0f1117;border-radius:14px;padding:28px;text-align:center;border:1px solid #2a2d3a;letter-spacing:10px;font-size:36px;font-weight:900;color:#22c55e;margin-bottom:24px">{code}</div>
      <p style="color:#6b7280;font-size:12px;margin:0;text-align:center">Si no solicitaste esto, ignora este correo.</p>
    </div>
  </div>
</body></html>"""
                subject = "Tu código de verificación — Nuvos AI"
            sent = await send_email(email, subject, html)
            if not sent:
                logger.error("forgot_password: send_email returned False for %s", email)
    except Exception:
        # Logged, but the client-facing response never changes on failure —
        # deliberately not leaking whether the email exists (enumeration
        # protection). Before this, a real send failure here left zero
        # trace anywhere, identical to a user who just mistyped their email.
        logger.exception("forgot_password: failed for %s", email)
    return {"message": "Si el email existe recibirás un código en tu correo"}


@router.post("/forgot-password-sms")
@limiter.limit("3/hour")
async def forgot_password_sms(request: Request, body: dict):
    email = body.get("email", "").strip().lower()
    phone = body.get("phone", "").strip()
    if not email or not phone:
        raise HTTPException(status_code=400, detail="Email y teléfono requeridos")
    log_security_event("password_reset_sms_requested", email=email, ip=client_ip(request), detail=phone, **_ua_lang(request))
    db = get_supabase()
    try:
        from app.core.database import find_auth_user
        user = await find_auth_user(db, email=email)
        if user:
            code = f"{secrets.randbelow(1000000):06d}"
            _set_reset_code(f"reset_code:phone:{phone}", {"code": code, "email": email})
            from app.services.sms_service import send_sms
            await send_sms(phone, f"Tu código Nuvos AI: {code}. Expira en 15 min. No lo compartas.")
    except Exception as exc:
        # The generic response is deliberate (anti-enumeration), but that
        # also made a real SMS-provider failure completely invisible — a
        # legitimate user requesting a reset got "you'll receive a code"
        # and then never received anything, with zero trace to diagnose
        # why (2026-08-26 full-sweep audit). Logging server-side doesn't
        # change the client-facing response.
        logger.error("password_reset_sms: failed for email=%s: %s", email, exc)
    return {"message": "Si los datos son correctos, recibirás un SMS con el código"}


@router.post("/reset-password")
@limiter.limit("10/hour")
async def reset_password(request: Request, body: dict):
    phone = body.get("phone", "").strip()
    email = body.get("email", "").strip().lower()
    code  = body.get("code", "").strip()
    new_password = body.get("new_password", "")

    if not code or not new_password:
        raise HTTPException(status_code=400, detail="Todos los campos son requeridos")
    if len(new_password) < 10:
        raise HTTPException(status_code=400, detail="La contraseña debe tener al menos 10 caracteres")

    # The identity used for lockout tracking must match whichever key the
    # code itself is stored under (phone for the SMS flow, email otherwise)
    # — this is what actually closes the brute-force gap: the 6-digit code
    # has a 1-in-1,000,000 chance per guess, but with no attempt limit an
    # attacker had the entire 15-minute TTL window to try all of them.
    identity = phone if phone else email
    check_reset_code_lockout(identity)

    if phone:
        # SMS flow: look up code by phone
        entry = _get_reset_code(f"reset_code:phone:{phone}")
        if not entry:
            raise HTTPException(status_code=400, detail="Código inválido o expirado")
        if entry["code"] != code:
            record_reset_code_failure(identity, **_ua_lang(request))
            raise HTTPException(status_code=400, detail="Código incorrecto")
        email = entry["email"]
        _del_reset_code(f"reset_code:phone:{phone}")
    else:
        # Email flow
        if not email:
            raise HTTPException(status_code=400, detail="Email requerido")
        entry = _get_reset_code(f"reset_code:email:{email}")
        if not entry:
            raise HTTPException(status_code=400, detail="Código inválido o expirado")
        if entry["code"] != code:
            record_reset_code_failure(identity, **_ua_lang(request))
            raise HTTPException(status_code=400, detail="Código incorrecto")
        _del_reset_code(f"reset_code:email:{email}")

    record_reset_code_success(identity)
    log_security_event("password_reset_completed", email=email, ip=client_ip(request), **_ua_lang(request))

    db = get_supabase()
    from app.core.database import find_auth_user
    user = await find_auth_user(db, email=email)
    if not user:
        raise HTTPException(status_code=400, detail="Usuario no encontrado")
    # Diego, 2026-09-08 (pre-launch audit, P1): a password reset used to
    # leave any existing session (stolen token, shared device) valid for
    # the rest of its 90-day refresh window — exactly the access a reset is
    # supposed to shut off. `admin.sign_out` (used by /logout) needs a JWT
    # to sign out, which we don't have here (the caller isn't logged in,
    # they're proving identity via the emailed code) — there's no GoTrue
    # admin API to revoke sessions by user id directly. `ban_duration`
    # self-expires in 1s (so the user can log back in immediately with
    # their new password) but forces every existing session invalid in the
    # meantime: get_current_user_id (app/api/deps.py) re-verifies via a
    # real db.auth.get_user() call, cached only 60s by token hash, so any
    # session already in flight is rejected within at most that window
    # instead of surviving up to 90 more days.
    await asyncio.to_thread(lambda: db.auth.admin.update_user_by_id(
        user.id, {"password": new_password, "ban_duration": "1s"},
    ))
    return {"message": "Contraseña actualizada correctamente"}


@router.post("/logout")
async def logout(
    response: Response,
    authorization: str = Header(default=""),
    access_token: str | None = Cookie(default=None),
):
    # Explicitly pass the CALLER's own token to admin.sign_out — the
    # stateful db.auth.sign_out() reads whatever session gotrue last cached
    # on this shared client (potentially a different, unrelated user's), see
    # the note on get_supabase() in database.py. Using the admin API with an
    # explicit token never depends on that shared state.
    # Diego, 2026-10-02: "deja la sesión iniciada siempre". Scope "local":
    # logging out on one device ends ONLY that device's session. This used
    # to be "global", so signing out on a laptop (or the web's own forced-
    # logout path) silently signed the same person out of their phone and
    # every other browser too. Password reset still ends every session (see
    # reset_password above), which is the one case that should.
    from app.api.deps import _extract_token
    token = _extract_token(authorization, access_token)
    if token:
        try:
            db = get_supabase()
            await run_auth(db.auth.admin.sign_out, token, "local")
        except Exception as exc:
            # Security-relevant: if this sign-out actually failed, this
            # session's refresh token remains valid — log it instead of
            # failing silently (2026-08-26 full-sweep audit). This device's
            # own cookies are still cleared below either way.
            logger.error("logout: sign_out failed: %s", exc)
    _clear_auth_cookies(response)
    return {"message": "Logged out"}


# Every table that stores rows keyed by user_id. Kept for reference/visibility
# — the actual deletion now runs atomically inside the delete_user_data()
# Postgres function (migrations/035_atomic_account_deletion.sql), which MUST
# be kept in sync with this list. Previously this list drove a per-table
# Python loop with its own try/except per table and no rollback: a failure
# partway through left the auth user deleted (email freed for reuse) while
# some tables still held orphaned rows keyed to a user_id with no matching
# account — exactly what caused re-registering with a deleted account's
# email to skip onboarding once before. Running the deletes inside a single
# Postgres function body means Postgres itself guarantees all-or-nothing.
_USER_DATA_TABLES = [
    "user_profiles", "user_portfolio", "portfolio_positions", "user_paper_trading",
    "user_daily_usage", "web_push_subscriptions", "chat_history", "chat_deleted_sessions",
    "notifications", "watchlist", "notification_preferences",
    "notification_log", "notification_analytics", "investment_decisions",
    "support_tickets", "user_feedback", "price_alerts", "pending_actions",
    "upsell_dismissals", "upsell_events", "brokerage_connections",
    "voice_call_transcripts", "user_financial_goals", "user_sector_preferences",
    "library_items", "vault_links", "habit_engagement",
    "fmg_memories", "fmg_behavioral_patterns", "fmg_events",
    "fmg_portfolio_snapshots", "fmg_annual_reports",
    "valuation_alert_state", "thesis_drift_state",
    "clip_likes", "clip_saves", "clip_views", "clip_comments",
    "security_events",
    "investment_graph_events", "user_investment_theses",
    "user_checklist_items", "checklist_completions", "investable_marks",
    "smart_alert_state", "weekly_range_snapshots", "weekly_opportunities_history",
    "feature_notify_optins",
    "usage_overage", "arthur_proactive_threads", "inbound_email_aliases",
    "inbound_imports", "pending_financial_actions", "dividend_income", "cash_holdings",
]


@router.delete("/account")
async def delete_account(user_id: str = Depends(get_current_user_id)):
    db = get_supabase()

    # Crash marker (migration 126) — written before any destructive work
    # starts. If this request dies between the RPC below and the final
    # admin.delete_user() call (process crash, deploy restart, network
    # drop), job_reconcile_pending_account_deletions (worker.py) finds this
    # row after a grace window and finishes the deletion on its own — the
    # user never has to notice their first attempt only half-completed. A
    # fully successful run never needs to delete this row explicitly: it
    # dies for free via ON DELETE CASCADE the instant admin.delete_user
    # succeeds below. Best-effort: if even THIS insert fails, fall through
    # to the old behavior (manual retry) rather than blocking deletion on
    # the safety net itself.
    try:
        await run_query(db.table("pending_account_deletions").upsert({"user_id": user_id}))
    except Exception as e:
        logger.warning("delete_account: failed to write crash marker for %s (continuing without it): %s", user_id, e)

    # Revoke every Plaid Item at Plaid first (docs/SECURITY_POLICY.md §10) —
    # otherwise the access token stays valid at Plaid and Plaid keeps
    # billing the connected account monthly after the user is gone.
    try:
        conns = await run_query(
            db.table("brokerage_connections").select("id, access_token").eq("user_id", user_id).eq("provider", "plaid")
        )
        if conns.data:
            from app.api.routes.brokerage import _get_plaid_client
            from plaid.model.item_remove_request import ItemRemoveRequest
            client = _get_plaid_client()
            for c in conns.data:
                try:
                    await asyncio.to_thread(lambda tok=c["access_token"]: client.item_remove(ItemRemoveRequest(access_token=tok)))
                except Exception as e:
                    logger.warning("delete_account: Plaid item_remove failed for %s: %s", c["id"], e)
    except Exception as e:
        logger.warning("delete_account: Plaid revocation step failed for %s: %s", user_id, e)

    # Atomic: either every table listed above is cleared, or (on any single
    # failure) NONE of them are — Postgres rolls the whole function body
    # back. No more "deleted from 20 of 35 tables" partial state.
    try:
        await run_query(db.rpc("delete_user_data", {"p_user_id": user_id}))
    except Exception as e:
        logger.error("delete_account: atomic data deletion failed for %s (fully rolled back): %s", user_id, e)
        raise HTTPException(status_code=500, detail="No se pudo eliminar los datos de la cuenta. Intenta de nuevo.")

    # Delete the auth user itself (requires service key) — this is the step
    # that actually frees up the email for reuse. If THIS fails, the account
    # still exists but now has zero associated data — the user (or a retry
    # of this same endpoint) can safely call delete again, since re-running
    # delete_user_data against already-empty tables is a harmless no-op.
    #
    # 2026-10-20, confirmed live (real production Supabase, real account):
    # this call failed every time with gotrue's "User not allowed" via the
    # shared `db` singleton — every authenticated request's own auth check
    # (deps.py's _resolve_user_token, via db.auth.get_user(token) on this
    # SAME shared client) leaves the client's internal gotrue session
    # pointed at the end user's own session, not the service role, even
    # though get_supabase()'s own self-check (which only inspects the
    # postgrest-level Authorization header) reports it clean — a real,
    # currently-live account-deletion outage. A completely fresh client
    # (get_fresh_supabase(), bypassing the singleton and its contamination
    # entirely) was confirmed, live, to delete the same user successfully
    # on the first try.
    from app.core.database import get_fresh_supabase
    try:
        fresh_db = get_fresh_supabase()
        await asyncio.to_thread(lambda: fresh_db.auth.admin.delete_user(user_id))
    except Exception as e:
        # Audit 2026-11-14 (point 2, concurrency): confirmed live against
        # local Supabase that a second delete on an already-gone user
        # raises gotrue.errors.AuthApiError with code="user_not_found" —
        # this happens for real whenever this request races
        # reconcile_pending_account_deletions (worker.py, every 15 min) or
        # a duplicate request from the same user (two devices, a retried
        # tap). In that exact race, the account genuinely IS deleted — by
        # the other caller — so returning an error here would be a false
        # negative: the data is gone (the RPC above already ran) and the
        # auth identity is gone too, just not by THIS request. Never make
        # the user think deletion failed when it actually succeeded.
        if getattr(e, "code", None) == "user_not_found":
            logger.info("delete_account: auth user %s was already deleted by a concurrent call — treating as success", user_id)
        else:
            logger.error("delete_account: failed to delete auth user %s (data already fully cleared): %s", user_id, e)
            raise HTTPException(status_code=500, detail="No se pudo eliminar la cuenta.")

    return {"message": "Cuenta eliminada"}


async def reconcile_pending_account_deletions(grace_minutes: int = 15) -> dict:
    """Finishes any account deletion that died between delete_account's
    atomic data-wipe RPC and its final admin.delete_user() call — see
    migration 126's docstring and the crash marker written at the top of
    delete_account above. Called periodically by worker.py so a user whose
    first attempt only half-completed never has to notice or manually
    retry.

    Safe to call repeatedly or concurrently: delete_user_data is a no-op
    on a user with zero remaining rows (proven in
    tests/test_delete_account_integration.py), and a marker whose auth
    user is already gone (a fully successful run that just hasn't hit its
    CASCADE yet, or a race with another reconciliation pass) simply logs
    and moves on to the next row — never raises out of the loop over one
    already-done row.

    `grace_minutes` exists so a deletion that's still genuinely in-flight
    (the request hasn't failed, it's just not finished yet) is never
    double-run by this job while the original request is still working."""
    db = get_supabase()
    cutoff = (datetime.now(timezone.utc) - timedelta(minutes=grace_minutes)).isoformat()
    try:
        stale = await run_query(
            db.table("pending_account_deletions").select("user_id, requested_at").lt("requested_at", cutoff)
        )
    except Exception as e:
        logger.error("reconcile_pending_account_deletions: failed to list stale markers: %s", e)
        return {"reconciled": 0, "failed": 0}

    from app.core.database import get_fresh_supabase
    reconciled = 0
    failed = 0
    for row in stale.data or []:
        uid = row["user_id"]
        try:
            await run_query(db.rpc("delete_user_data", {"p_user_id": uid}))
        except Exception as e:
            failed += 1
            logger.error("reconcile_pending_account_deletions: data wipe still failing for %s: %s", uid, e)
            continue
        try:
            fresh_db = get_fresh_supabase()
            await asyncio.to_thread(lambda u=uid: fresh_db.auth.admin.delete_user(u))
        except Exception as e:
            # Same race as delete_account's own admin.delete_user call: a
            # concurrent delete_account request (the user retrying from
            # the app right as this job runs) may have already finished
            # deleting this exact user — not a real failure, the end
            # state is identical to this job having done it itself.
            if getattr(e, "code", None) != "user_not_found":
                failed += 1
                logger.error("reconcile_pending_account_deletions: still stuck for %s: %s", uid, e)
                continue
            logger.info("reconcile_pending_account_deletions: %s was already deleted by a concurrent call", uid)
        reconciled += 1
        logger.warning(
            "reconcile_pending_account_deletions: completed a stuck deletion for %s (requested_at=%s)",
            uid, row.get("requested_at"),
        )
    return {"reconciled": reconciled, "failed": failed}


@router.get("/export-data")
@limiter.limit("2/day")
async def export_user_data(request: Request, user_id: str = Depends(get_current_user_id)):
    """Diego, 2026-09-08 (pre-launch audit, P2): the Privacy Policy (section
    6, "Portabilidad: Solicitar tus datos en formato legible") promised this
    as a user right, but the only way to actually get it was emailing
    legal@nuvosai.com — no self-serve path existed. Reads every table
    _USER_DATA_TABLES lists (the same list delete_user_data's atomic
    deletion covers) filtered to this user, one JSON blob, downloadable
    from Settings. Rate-limited hard (2/day) since it's ~45 real table
    reads — reasonable for an occasional self-serve export, not something
    to let run unbounded.

    Each table is fetched independently and wrapped in its own try/except
    so one failing/renamed table can't take down the whole export — a
    partial export the user can see is far better than a 500 with no
    explanation for a right the Privacy Policy promises."""
    db = get_supabase()
    data: dict[str, list[dict]] = {}
    errors: list[str] = []
    for table in _USER_DATA_TABLES:
        try:
            res = await run_query(db.table(table).select("*").eq("user_id", user_id))
            if res.data:
                data[table] = res.data
        except Exception as e:
            logger.warning("export_user_data: table %s failed for %s: %s", table, user_id, e)
            errors.append(table)
    return {
        "exported_at": datetime.now(timezone.utc).isoformat(),
        "user_id": user_id,
        "data": data,
        "incomplete_tables": errors or None,
    }
