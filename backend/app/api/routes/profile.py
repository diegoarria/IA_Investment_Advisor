import re
import json
import asyncio
import base64
import logging
import anthropic
from fastapi import APIRouter, Depends, HTTPException
from app.api.deps import get_current_user_id, get_current_user
from app.core.database import get_supabase, run_query
from app.models.user import UserProfile, UserProfileCreate, UserProfileUpdate, AvatarUpload, coerce_profile_row
from app.services import ai_service
from app.core.cache import cache_get, cache_set, cache_delete
from app.core.config import settings
from app.core.feature_flags import require_ai_enabled
from datetime import datetime, timezone

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/profile", tags=["profile"])

# Stage F: prepared, OFF by default (settings.enforce_onboarding_eligibility) —
# see create_profile's new-profile branch for where this is actually used.
# Not a migration, not a schema change: purely request-time validation.
#
# _CURRENT_TERMS_VERSION is deliberately NOT any of the 3 strings already
# live in the wild today ("2026-06" from the old web/mobile wizards,
# "2026-11-quick"/"2026-11-quick-mobile" from the new minimal onboarding
# screens) — turning this flag on starts strict from a version none of the
# current clients have ever sent, forcing an explicit client update before
# any real signup could pass, rather than silently grandfathering in
# whatever string happened to already be hardcoded somewhere.
_CURRENT_TERMS_VERSION = "2026-11-eligibility-v1"
_MIN_AGE_YEARS = 18
_MAX_AGE_YEARS = 120


def _is_valid_adult_birth_date(birth_date: str | None) -> bool:
    if not birth_date:
        return False
    try:
        dt = datetime.strptime(birth_date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return False
    age_days = (datetime.now(timezone.utc) - dt).days
    return (_MIN_AGE_YEARS * 365.25) <= age_days <= (_MAX_AGE_YEARS * 365.25)


def _to_user_profile(row: dict) -> UserProfile:
    """Builds the response `UserProfile`, coercing known DB/model gaps
    (see `coerce_profile_row`) and degrading to a clean, retryable 503
    instead of a raw crash if construction still fails for any other
    reason — every route in this file should return through this rather
    than calling `UserProfile(**row)` directly."""
    try:
        return UserProfile(**coerce_profile_row(row))
    except Exception as exc:
        logger.error("_to_user_profile: failed to build UserProfile from row (user_id=%s): %s", row.get("user_id"), exc)
        raise HTTPException(status_code=503, detail="No se pudo cargar tu perfil. Intenta de nuevo en unos segundos.")

_AVATAR_MAX_SIDE = 512  # px — avatars are only ever shown small (comment threads, sidebar)


def _resize_avatar(image_bytes: bytes) -> bytes:
    """Downscale + recompress an avatar before it ever reaches Supabase
    Storage. Uploads were previously stored at whatever resolution the
    client sent — often multi-MB straight off a phone camera — and
    Storage re-serves that same file to every viewer of every comment or
    profile this user appears on, with no CDN cache shared across
    different users' browsers. That repeated full-resolution egress was
    the single biggest driver behind blowing past the Supabase Free
    Plan's Cached Egress quota with only a couple dozen users."""
    from PIL import Image
    import io

    img = Image.open(io.BytesIO(image_bytes))
    img = img.convert("RGB")  # normalize PNG-with-alpha/CMYK/etc. to plain JPEG-safe RGB
    if max(img.size) > _AVATAR_MAX_SIDE:
        img.thumbnail((_AVATAR_MAX_SIDE, _AVATAR_MAX_SIDE), Image.LANCZOS)
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=85, optimize=True)
    return out.getvalue()


async def _get_profile_or_404(user_id: str) -> dict:
    db = get_supabase()
    try:
        result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
    except Exception as exc:
        # Found during the 2027-01-01 Fase 5 audit — this helper backs
        # update_profile, called on almost every onboarding step (savePatch)
        # for the "goals"/"tools"/"demo"/"broker"/"plan" markers, so a raw
        # Postgrest error here must degrade the same way as every other DB
        # call in this file, not surface as an unguarded 500.
        logger.error("_get_profile_or_404: lookup failed for user_id=%s: %s", user_id, exc)
        raise HTTPException(status_code=503, detail="No se pudo verificar tu perfil. Intenta de nuevo en unos segundos.")
    if not result.data:
        raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.")
    return result.data[0]


_TABLES_WITH_USER_ID = [
    "user_profiles", "watchlist", "user_portfolio",
    "investment_decisions", "notification_preferences", "chat_history", "user_sync",
]


async def _migrate_profile_by_email(db, new_user_id: str, email: str) -> dict | None:
    """
    Google OAuth creates a new user_id even when the email already exists.
    Find the original account's profile and migrate all user data to the new id.
    """
    try:
        # Was find_auth_user(db, email=email) — that returns only the FIRST
        # match by page order, whereas Auth accounts sharing an email is a
        # real (if rare — Supabase normally enforces uniqueness for
        # confirmed users) edge case the original code explicitly defended
        # against by collecting every match and letting the `user_profiles`
        # existence check below pick the one that's actually a real
        # account. Restored via fetch_all_auth_users after a 2026-09-16
        # review flagged the narrowed single-match version as a silent
        # regression for that edge case.
        from app.core.database import fetch_all_auth_users
        all_users = await fetch_all_auth_users(db)
        email_norm = email.lower()
        old_ids = [u.id for u in all_users if (u.email or "").lower() == email_norm and u.id != new_user_id]
        if not old_ids:
            return None
        existing = await run_query(
            db.table("user_profiles").select("*").in_("user_id", old_ids)
        )
        if not existing.data:
            return None
        old_id = existing.data[0]["user_id"]
        for table in _TABLES_WITH_USER_ID:
            try:
                await run_query(
                    db.table(table).update({"user_id": new_user_id}).eq("user_id", old_id)
                )
            except Exception as exc:
                # No atomic guarantee here (unlike the account-deletion
                # RPC, which was rewritten specifically to avoid this
                # exact "per-table loop, one failure orphans that table's
                # rows forever" shape) — logging is the least we can do
                # until this gets the same atomic treatment, so a failed
                # migration leaves a trace instead of a user's watchlist/
                # portfolio/decisions silently vanishing into the old,
                # now-orphaned user_id (2026-08-26 full-sweep audit).
                logger.error("_migrate_profile_by_email: failed to migrate table %s from %s to %s: %s", table, old_id, new_user_id, exc)
        # Re-fetch after migration
        migrated = await run_query(
            db.table("user_profiles").select("*").eq("user_id", new_user_id)
        )
        return migrated.data[0] if migrated.data else None
    except Exception as exc:
        logger.error("_migrate_profile_by_email(%s, %s) failed: %s", new_user_id, email, exc)
        return None


_DB_PROFILE_FIELDS = {
    "name", "birth_date", "monthly_income", "monthly_contribution",
    "risk_tolerance", "quiz_answers", "mentor",
    "investment_goal", "investment_goal_amount", "investment_horizon", "knowledge_level",
    "country", "initial_capital", "has_broker", "broker_name", "has_investments", "phone_number",
    "terms_accepted_at", "terms_version", "market_perception", "market_perception_other",
}

@router.post("", response_model=UserProfile)
async def create_profile(
    data: UserProfileCreate,
    user_id: str = Depends(get_current_user_id),
):
    db = get_supabase()
    db_data = {k: v for k, v in data.model_dump().items() if k in _DB_PROFILE_FIELDS and v is not None}
    if data.language:
        # "language" isn't in _DB_PROFILE_FIELDS because the payload's field
        # name doesn't match the DB column (preferred_language) — set it
        # directly instead of adding it to that whitelist.
        db_data["preferred_language"] = data.language

    try:
        existing = await run_query(
            db.table("user_profiles").select("id, trial_started_at, subscription_tier, onboarding_completed_at").eq("user_id", user_id)
        )
    except Exception as exc:
        # Found live 2027-01-01: this query was the one genuinely unguarded
        # call in this handler — a real Postgrest error here (e.g. a
        # migration that hadn't actually been applied to this DB yet, so a
        # selected column didn't exist) propagated straight past FastAPI's
        # default handler as a bare, undiagnosable "Internal Server Error"
        # for every single new signup. Same log-and-degrade pattern as
        # every other DB call in this handler.
        logger.error("create_profile: existing-row lookup failed for user_id=%s: %s", user_id, exc)
        raise HTTPException(status_code=503, detail="No se pudo verificar tu perfil. Intenta de nuevo en unos segundos.")
    now = datetime.now(timezone.utc).isoformat()
    if existing.data:
        # Diego, 2027-01 (8-step onboarding redesign): this used to
        # unconditionally backfill a missing trial_started_at on ANY update
        # to an existing row. That's no longer safe — the new onboarding
        # creates the profile row at step 02 and then calls PUT /profile
        # repeatedly through steps 03-07 while onboarding is still in
        # progress, and the trial must NOT start until the user explicitly
        # finishes (step 08 -> POST /profile/complete-onboarding). Only
        # backfill here for the true legacy-repair case: an account that
        # has ALREADY finished onboarding (onboarding_completed_at set) but
        # somehow never got a trial — never for one still mid-onboarding.
        existing_row = existing.data[0]
        if (
            existing_row.get("subscription_tier") != "premium"
            and not existing_row.get("trial_started_at")
            and existing_row.get("onboarding_completed_at")
        ):
            db_data["trial_started_at"] = now
        try:
            result = await run_query(
                db.table("user_profiles").update({**db_data, "updated_at": now}).eq("user_id", user_id)
            )
        except Exception as exc:
            # run_query only retries transient network drops (see database.py) —
            # a real Postgrest/Postgres error (bad value, constraint violation)
            # propagates straight out of the route and hits FastAPI's default
            # handler, surfacing as a bare, un-actionable "Internal Server
            # Error" to the user with no detail and nothing useful in our own
            # logs either. Log the real error and degrade to the same
            # retryable 503 every other failure path in this handler already
            # returns.
            logger.error("create_profile: update failed for user_id=%s: %s", user_id, exc)
            raise HTTPException(status_code=503, detail="No se pudo guardar tu perfil. Intenta de nuevo en unos segundos.")
        if not result.data:
            # Same class of bug the insert branch below is already hardened
            # against: an update() that actually succeeds but returns no
            # rows back (transient network hiccup, replica lag on the
            # RETURNING clause) must never crash with an unguarded
            # IndexError on result.data[0] a few lines down — that raw
            # exception is exactly the "Internal Server Error" the user
            # hits tapping "Avanzar" a second time (their first tap DID
            # save; this retry lands here, in the update branch, not the
            # insert branch, which is why the earlier fix there didn't
            # cover it). Re-fetch before giving up.
            for _ in range(3):
                result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
                if result.data:
                    break
                await asyncio.sleep(0.3)
            if not result.data:
                raise HTTPException(status_code=503, detail="No se pudo guardar tu perfil. Intenta de nuevo en unos segundos.")
    else:
        # Stage F: age/consent enforcement for brand-new profiles only —
        # OFF by default (settings.enforce_onboarding_eligibility), never
        # applied to the update branch above, so an existing account can
        # never be retroactively blocked. When on: the client's birth_date
        # must parse to a real 18-120 age (client-side JS validation is
        # not trusted as the only gate), and terms_version must match
        # _CURRENT_TERMS_VERSION exactly — not just be non-empty — because
        # accepting any version string as proof of accepting the CURRENT
        # terms has no explicit policy behind it. terms_accepted_at is
        # always set to the SERVER's own clock below, never trusted from
        # the client — a client-sent timestamp is not sufficient evidence
        # of when consent actually happened.
        if settings.enforce_onboarding_eligibility:
            if not _is_valid_adult_birth_date(db_data.get("birth_date")):
                raise HTTPException(status_code=400, detail="Se requiere una fecha de nacimiento válida (18+ años) para crear tu cuenta.")
            if db_data.get("terms_version") != _CURRENT_TERMS_VERSION:
                raise HTTPException(status_code=400, detail="Debes aceptar la versión vigente de los Términos y el Aviso de Privacidad.")
            db_data["terms_accepted_at"] = now
        # name is now optional (UserProfileCreate) — the new minimal
        # /onboarding/quick screen never sends it. A NULL name would still
        # break the UserProfile response model (name: str, required) and
        # the welcome-email build below already guards against a missing
        # name the same way — make the fallback explicit here, once, for
        # the actual DB row, instead of relying on two separate `.get(...,
        # "Inversor")` call sites to happen to agree.
        if not db_data.get("name"):
            db_data["name"] = "Investor" if data.language == "en" else "Inversor"
        # Diego, 2027-01 (8-step onboarding redesign): this used to start
        # the Premium trial the instant the profile row was created, back
        # when profile creation WAS onboarding completion. It no longer is
        # — the new onboarding creates this row at step 02 (personal info)
        # and only actually finishes several steps later at step 08. The
        # trial now starts exactly once, idempotently, from
        # POST /profile/complete-onboarding — never here. (The old
        # lazy-start-on-GET-/billing/status fallback this comment used to
        # reference is superseded by that same endpoint's guarantee.)
        record = {"user_id": user_id, **db_data, "created_at": now, "updated_at": now}
        # upsert + ignore_duplicates instead of a plain insert: a double-tap
        # on a slow connection (button wasn't debounced client-side either)
        # or run_query's own transient-error retry (see database.py) could
        # both re-issue this exact insert. A plain insert 500s on the
        # duplicate-key violation even though the profile — and the trial —
        # were created successfully by the first request. With
        # ignore_duplicates, the losing request just gets an empty result
        # here and re-fetches the row the winner already created below,
        # instead of surfacing a scary error for a signup that actually worked.
        try:
            result = await run_query(
                db.table("user_profiles").upsert(record, on_conflict="user_id", ignore_duplicates=True)
            )
        except Exception as exc:
            # Same gap as the update branch above: run_query only retries
            # transient network drops, so a real constraint/value error on
            # this INSERT (which every brand-new signup hits, unlike the
            # update branch Diego's own long-lived account always takes)
            # propagated as a raw, undiagnosable "Internal Server Error" —
            # exactly the onboarding failure reported for fresh accounts.
            # Log the real Postgrest error and degrade gracefully instead.
            logger.error("create_profile: insert failed for user_id=%s: %s", user_id, exc)
            raise HTTPException(status_code=503, detail="No se pudo crear tu perfil. Intenta de nuevo en unos segundos.")
        if not result.data:
            # The losing side of a concurrent double-submit (or a request that
            # raced a not-yet-committed insert from the winner) lands here —
            # the row exists but isn't visible to this re-fetch yet. Without
            # retrying, `result.data[0]` below throws an unhandled IndexError,
            # which is exactly the "Internal server error, works on the
            # second try" onboarding failure: the row IS there by the time
            # the user retries, just not at this exact instant.
            for _ in range(3):
                result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
                if result.data:
                    break
                await asyncio.sleep(0.3)
            if not result.data:
                raise HTTPException(status_code=503, detail="No se pudo crear tu perfil. Intenta de nuevo en unos segundos.")
        # Send welcome email to new users (fire-and-forget) — logged either
        # way, unlike before: a bare except:pass around a
        # create_task(send_email(...)) that's never awaited swallowed BOTH
        # the setup steps (get_user_by_id, template build) AND, since
        # send_email itself returns False rather than raising on failure
        # (see email_service.py), the actual send outcome never reached any
        # log at all — a failed welcome email left zero trace anywhere.
        try:
            from app.services.email_service import build_welcome_html, send_email
            auth_res = await asyncio.to_thread(lambda: db.auth.admin.get_user_by_id(user_id))
            email_addr = getattr(getattr(auth_res, "user", None), "email", None)
            if email_addr:
                name_val = db_data.get("name", "Inversor")
                html = build_welcome_html(name_val, data.language)
                subject = (
                    "🚀 Welcome to Nuvos AI! With Nuvos, invest without fear."
                    if data.language == "en"
                    else "🚀 ¡Bienvenido a Nuvos AI! Con Nuvos, invierte sin miedo."
                )

                async def _send_and_log(addr: str, subj: str, body: str) -> None:
                    try:
                        ok = await send_email(addr, subj, body)
                        if not ok:
                            logger.error("onboarding welcome email: send_email returned False for %s", addr)
                    except Exception:
                        logger.exception("onboarding welcome email: send_email raised for %s", addr)

                asyncio.create_task(_send_and_log(email_addr, subject, html))
            else:
                logger.warning("onboarding welcome email: no email found for user_id=%s, skipped", user_id)
        except Exception:
            logger.exception("onboarding welcome email: setup failed for user_id=%s", user_id)
        # Create default notification preferences for new users. Guarded the
        # same way as the welcome email above — this used to be unguarded,
        # so a transient failure here (RLS hiccup, timeout) 500'd the whole
        # request AFTER the profile row (and trial) had already committed,
        # showing the user a scary error for a signup that had actually
        # succeeded.
        try:
            existing_prefs = await run_query(
                db.table("notification_preferences").select("user_id").eq("user_id", user_id)
            )
            if not existing_prefs.data:
                await run_query(db.table("notification_preferences").insert({
                    "user_id": user_id,
                    "push_market_open": True, "push_market_close": True,
                    "push_news_general": True, "push_portfolio_alerts": True,
                    "push_watchlist_alerts": True, "push_ai_recommendations": True,
                    "push_milestones": True, "push_volatility": True,
                    "email_daily_summary": True, "email_weekly_summary": True,
                    "max_push_per_day": 5, "max_push_per_week": 20,
                    "quiet_hours_start": 22, "quiet_hours_end": 8,
                    "consecutive_ignores": 0,
                }))
        except Exception:
            pass
    cache_delete(f"profile:{user_id}")
    return _to_user_profile(result.data[0])


@router.post("/complete-onboarding", response_model=UserProfile)
async def complete_onboarding(user_id: str = Depends(get_current_user_id)):
    """Diego, 2027-01 (8-step onboarding redesign): the new single place
    that (a) marks onboarding_completed_at — the one source of truth for
    "has this account actually finished onboarding," since profile
    creation now happens at step 02, long before onboarding is done — and
    (b) starts the 30-day Premium trial, exactly once. Called from the
    new step 08 "Comenzar a explorar Nuvos" button on web and mobile,
    never earlier.

    Idempotent by design, same upsert-races-are-normal posture as
    create_profile above: a double-tap or a client retry after a dropped
    response must never grant a second trial or stomp an
    already-completed timestamp. If onboarding_completed_at is already
    set, this is a pure no-op that just returns the current profile —
    the trial (if any) keeps whatever start time it already had.

    Respects the manual-comp exemption (subscription_tier == "premium"
    accounts — e.g. Diego's own — never get an auto trial, same guard
    create_profile's old trial-start logic always used)."""
    db = get_supabase()
    try:
        existing = await run_query(
            db.table("user_profiles").select("*").eq("user_id", user_id)
        )
    except Exception as exc:
        # Found during the 2027-01-01 step-02 incident's Fase 5 audit —
        # this is the trial-starting endpoint, so it must degrade the same
        # way as every other DB call here, never leak a raw 500.
        logger.error("complete_onboarding: existing-row lookup failed for user_id=%s: %s", user_id, exc)
        raise HTTPException(status_code=503, detail="No se pudo activar tu cuenta. Intenta de nuevo en unos segundos.")
    if not existing.data:
        raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.", headers={"X-User-Id": user_id})
    row = existing.data[0]
    if row.get("onboarding_completed_at"):
        # Already completed — never restart the trial or move the timestamp.
        return _to_user_profile(row)

    now = datetime.now(timezone.utc).isoformat()
    update_data = {"onboarding_completed_at": now, "updated_at": now}
    if row.get("subscription_tier") != "premium" and not row.get("trial_started_at"):
        update_data["trial_started_at"] = now

    try:
        result = await run_query(
            db.table("user_profiles").update(update_data).eq("user_id", user_id)
        )
    except Exception as exc:
        logger.error("complete_onboarding: update failed for user_id=%s: %s", user_id, exc)
        raise HTTPException(status_code=503, detail="No se pudo activar tu cuenta. Intenta de nuevo en unos segundos.")
    if not result.data:
        for _ in range(3):
            result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
            if result.data:
                break
            await asyncio.sleep(0.3)
        if not result.data:
            raise HTTPException(status_code=503, detail="No se pudo activar tu cuenta. Intenta de nuevo en unos segundos.")
    cache_delete(f"profile:{user_id}")
    cache_delete(f"sync:all:{user_id}")
    return _to_user_profile(result.data[0])


@router.get("", response_model=UserProfile)
async def get_profile(current_user: dict = Depends(get_current_user)):
    user_id = current_user["id"]
    email = current_user.get("email")
    cache_key = f"profile:{user_id}"
    cached = cache_get(cache_key)
    if cached is not None:
        # Subscription status must never be served stale — see
        # fetch_fresh_subscription_fields's docstring for why the cached
        # blob's tier/trial fields alone can't be trusted (multi-process
        # cache, up to 120s old). Everything else in `cached` is fine to
        # reuse; only these 3 fields get overwritten with a fresh read.
        from app.core.subscription import fetch_fresh_subscription_fields
        fresh = await fetch_fresh_subscription_fields(user_id)
        if fresh:
            cached = {**cached, **fresh}
        return _to_user_profile(cached)

    db = get_supabase()
    try:
        result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
    except Exception as exc:
        # Found during the 2027-01-01 Fase 5 audit — get_profile is called on
        # every onboarding step's mount, so a raw Postgrest error here must
        # degrade the same way as every other DB call in this file.
        logger.error("get_profile: lookup failed for user_id=%s: %s", user_id, exc)
        raise HTTPException(status_code=503, detail="No se pudo cargar tu perfil. Intenta de nuevo en unos segundos.")
    if result.data:
        data = result.data[0]
    elif email:
        # Google OAuth created a new user_id — try to find and migrate existing profile
        data = await _migrate_profile_by_email(db, user_id, email)
        if data is None:
            # x-user-id lets the frontend tell "valid session, no profile yet
            # (mid-onboarding)" apart from "invalid session" without another
            # round-trip — a 404 here must never be treated as a reason to
            # sign the user out (see ThemeProvider.tsx's restoreSession).
            raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.", headers={"X-User-Id": user_id})
    else:
        raise HTTPException(status_code=404, detail="Profile not found. Complete onboarding first.", headers={"X-User-Id": user_id})

    if not data.get("avatar_url"):
        try:
            path = f"{user_id}.jpg"
            url = await asyncio.to_thread(lambda: db.storage.from_("avatars").get_public_url(path))
            if url:
                data["avatar_url"] = url
        except Exception:
            pass
    cache_set(cache_key, data, ttl=120)
    return _to_user_profile(data)


@router.post("/welcome-card-seen")
async def mark_welcome_card_seen(user_id: str = Depends(get_current_user_id)):
    """Diego, 2026-09-16: the once-ever welcome/trial card must never show
    twice — not on a refresh, not on another device or browser, not after
    a reinstall. Persisted server-side (has_seen_welcome_card, migration
    098) rather than localStorage/AsyncStorage, which is exactly what
    would fail that requirement. Idempotent and fire-and-forget-safe: the
    client calls this once when "Continuar" is tapped and never needs to
    check the result to proceed — see web/mobile's WelcomeCard for the
    "never let this block entering the app" handling on the other end."""
    db = get_supabase()
    try:
        await run_query(
            db.table("user_profiles").update({"has_seen_welcome_card": True}).eq("user_id", user_id)
        )
    except Exception as e:
        # A failure here must never be visible to the user or block them
        # from entering the app — worst case the card shows once more on
        # their next session, never a hard failure of "Continuar" itself.
        logger.error("mark_welcome_card_seen failed for user %s: %s", user_id, e)
        return {"ok": False}
    cache_delete(f"profile:{user_id}")
    cache_delete(f"sync:all:{user_id}")
    return {"ok": True}


@router.post("/phone-prompt-seen")
async def mark_phone_prompt_seen(user_id: str = Depends(get_current_user_id)):
    """Diego, 2026-09-24: one-time phone-number prompt for EXISTING users
    (new users already get asked during onboarding's phone step) — phone_
    number feeds app/core/pricing_region.py's is_mexico() check, which
    decides whether to show the MXN Stripe price instead of USD (many
    Mexican debit cards decline USD charges). "SOLO 1 VEZ EN TODA LA
    HISTORIA" — same persisted-server-side, never-twice pattern as
    has_seen_welcome_card (migration 098), and called regardless of
    whether the user actually submitted a number or dismissed the card:
    a declined prompt must never come back and ask again either."""
    db = get_supabase()
    try:
        await run_query(
            db.table("user_profiles").update({"has_seen_phone_prompt": True}).eq("user_id", user_id)
        )
    except Exception as e:
        # Same "never block the user" discipline as mark_welcome_card_seen
        # above — worst case the card shows once more next session.
        logger.error("mark_phone_prompt_seen failed for user %s: %s", user_id, e)
        return {"ok": False}
    cache_delete(f"profile:{user_id}")
    cache_delete(f"sync:all:{user_id}")
    return {"ok": True}


@router.get("/insights")
async def get_ai_insights(lang: str | None = None, user_id: str = Depends(get_current_user_id), _ai_gate: None = Depends(require_ai_enabled)):
    """Analyze chat history to detect behavioral patterns and suggest profile updates.

    Cost fix, Sep 2026: this used to have zero caching and fired a fresh
    Claude call on EVERY mount of the Profile screen (avatar, referrals,
    subscription, and settings all live there too, so it's a
    high-traffic tab) — a user bouncing in and out repeatedly triggered
    repeated paid calls for no new signal, since chat history rarely
    changes meaningfully within a day. Global daily spend cap
    (ai_service._claude) already made this safe from a runaway bill, but
    at scale it could still eat the whole shared daily budget and starve
    other AI features for everyone. Cached once per user per calendar day
    now, same "generate once, reuse on every view" pattern as
    /mentor-letter just above (monthly instead of daily there since a
    letter is meant to feel like a monthly ritual)."""
    try:
        db = get_supabase()
        # Nuvos CARE, 2026-09-15: is_premium must be resolved BEFORE the
        # cache key is built and checked — the cache key used to be
        # tier-agnostic (just user_id/lang/date), so a free-tier result
        # cached in the morning kept being served for the rest of the
        # calendar day even after a mid-day trial start / purchase /
        # manual comp. This one extra indexed read on every call (even a
        # cache hit) is the same tradeoff fetch_fresh_subscription_fields
        # already makes elsewhere — cheap next to the Claude call this
        # cache exists to avoid repeating.
        profile_row_res = await run_query(
            db.table("user_profiles").select("risk_tolerance,mentor,subscription_tier,preferred_language,trial_started_at,streak_bonus_premium_until").eq("user_id", user_id)
        )
        profile_data = profile_row_res.data[0] if profile_row_res.data else {}
        declared_risk = profile_data.get("risk_tolerance", "moderate")
        from app.core.subscription import is_premium_active
        is_premium = is_premium_active(profile_data.get("subscription_tier"), profile_data.get("trial_started_at"), profile_data.get("streak_bonus_premium_until"))
        if lang not in ("es", "en"):
            lang = profile_data.get("preferred_language") or "es"

        cache_key = f"profile_insights:{user_id}:{lang or 'auto'}:{'premium' if is_premium else 'free'}:{datetime.now(timezone.utc).strftime('%Y-%m-%d')}"
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

        result = await run_query(
            db.table("chat_history")
            .select("content")
            .eq("user_id", user_id)
            .eq("role", "user")
            .order("created_at", desc=True)
            .limit(40)
        )
        msgs = result.data

        # Premium: 50 msgs, deeper analysis; Free: 20 msgs, basic analysis
        min_msgs = 5 if is_premium else 8
        msgs = msgs[:50] if is_premium else msgs[:20]
        if len(msgs) < min_msgs:
            result = {"ready": False, "reason": "few_messages"}
            cache_set(cache_key, result, ttl=86400)
            return result

        combined = "\n".join(f"- {m['content'][:200]}" for m in msgs)
        lang_directive = (
            "IMPORTANT: Write every text value in this JSON entirely in English, regardless of the language of the instructions below.\n\n"
            if lang == "en" else ""
        )

        if is_premium:
            if lang == "en":
                prompt = f"""{lang_directive}Deeply analyze an investor's messages and produce a complete psychological-financial profile.
Declared profile: {declared_risk}

MESSAGES:
{combined}

Reply ONLY with this JSON:
{{
  "topics": ["up to 6 most frequent topics"],
  "risk_behavior": "conservative|moderate|aggressive",
  "risk_match": true/false,
  "risk_note": "if it doesn't match {declared_risk}, explain what behavior this reveals",
  "interests": ["up to 5 sectors or assets mentioned most"],
  "suggestion": "personalized, specific recommendation of what they should study or do",
  "maturity_signal": "beginner|intermediate|advanced",
  "behavioral_biases": ["up to 3 detected biases (e.g. FOMO, loss aversion, overconfidence)"],
  "evolution_note": "1 sentence on how their investor thinking has evolved",
  "next_level_tip": "concrete advice to take their thinking to the next level"
}}"""
            else:
                prompt = f"""Analiza en profundidad los mensajes de un inversor y genera un perfil psicológico-financiero completo.
Perfil declarado: {declared_risk}

MENSAJES:
{combined}

Responde SOLO con este JSON:
{{
  "topics": ["max 6 temas más frecuentes"],
  "risk_behavior": "conservative|moderate|aggressive",
  "risk_match": true/false,
  "risk_note": "si no coincide con {declared_risk}, explica qué comportamiento revela",
  "interests": ["max 5 sectores o activos que más menciona"],
  "suggestion": "recomendación personalizada y específica de qué debería estudiar o hacer",
  "maturity_signal": "beginner|intermediate|advanced",
  "behavioral_biases": ["max 3 sesgos detectados (ej: FOMO, aversión pérdida, sobreconfianza)"],
  "evolution_note": "1 oración sobre cómo ha evolucionado su pensamiento inversor",
  "next_level_tip": "consejo concreto para llevar su pensamiento al siguiente nivel"
}}"""
        else:
            if lang == "en":
                prompt = f"""{lang_directive}Analyze an investing app user's messages and detect basic patterns.
Declared profile: {declared_risk}

MESSAGES:
{combined}

Reply ONLY with this JSON:
{{
  "topics": ["up to 4 most frequent topics they ask about"],
  "risk_behavior": "conservative|moderate|aggressive",
  "risk_match": true/false,
  "risk_note": "if it doesn't match {declared_risk}, explain in 1 sentence what behavior this reveals",
  "interests": ["up to 3 sectors or assets mentioned most"],
  "suggestion": "1-sentence personalized recommendation of what they should explore or learn",
  "maturity_signal": "beginner|intermediate|advanced"
}}"""
            else:
                prompt = f"""Analiza los mensajes de un usuario de una app de inversión y detecta patrones básicos.
Perfil declarado: {declared_risk}

MENSAJES:
{combined}

Responde SOLO con este JSON:
{{
  "topics": ["max 4 temas más frecuentes que pregunta"],
  "risk_behavior": "conservative|moderate|aggressive",
  "risk_match": true/false,
  "risk_note": "si no coincide con {declared_risk}, explica en 1 oración qué comportamiento revela",
  "interests": ["max 3 sectores o activos que más menciona"],
  "suggestion": "recomendación personalizada de 1 oración sobre qué debería explorar o aprender",
  "maturity_signal": "beginner|intermediate|advanced"
}}"""

        response = await ai_service.generate_simple_completion(
            prompt, max_tokens=500, system=ai_service.SECURITY_GUARDRAILS_CORE
        )

        match = re.search(r'\{.*\}', response, re.DOTALL)
        if match:
            data = json.loads(match.group())
            result = {"ready": True, "declared_risk": declared_risk, **data}
            cache_set(cache_key, result, ttl=86400)
            return result
    except Exception:
        pass
    return {"ready": False, "reason": "error"}


@router.put("", response_model=UserProfile)
async def update_profile(
    data: UserProfileUpdate,
    user_id: str = Depends(get_current_user_id),
):
    await _get_profile_or_404(user_id)
    db = get_supabase()
    updates = {k: v for k, v in data.model_dump(exclude_none=True).items()}
    updates["updated_at"] = datetime.now(timezone.utc).isoformat()
    try:
        result = await run_query(
            db.table("user_profiles").update(updates).eq("user_id", user_id)
        )
    except Exception as exc:
        logger.error("update_profile: update failed for user_id=%s: %s", user_id, exc)
        raise HTTPException(status_code=503, detail="No se pudieron guardar los cambios. Intenta de nuevo en unos segundos.")
    if not result.data:
        # Same class of bug create_profile's update branch was hardened
        # against (see that function's own comment): an update() that
        # actually commits but returns no rows on the RETURNING clause
        # (transient hiccup, replica lag) must never crash with an
        # unguarded IndexError on result.data[0] below — that's a raw
        # "Internal Server Error" on every "save changes" tap from any
        # profile-edit screen (name, risk tolerance, goals, etc.). This
        # exact guard existed in create_profile but was never mirrored
        # here, so this parallel path kept the bug alive. Re-fetch before
        # giving up.
        for _ in range(3):
            result = await run_query(db.table("user_profiles").select("*").eq("user_id", user_id))
            if result.data:
                break
            await asyncio.sleep(0.3)
        if not result.data:
            raise HTTPException(status_code=503, detail="No se pudieron guardar los cambios. Intenta de nuevo en unos segundos.")
    cache_delete(f"profile:{user_id}")
    return _to_user_profile(result.data[0])


# ─── Avatar ───────────────────────────────────────────────────────────────────

@router.post("/avatar")
async def upload_avatar(
    data: AvatarUpload,
    user_id: str = Depends(get_current_user_id),
):
    try:
        image_bytes = base64.b64decode(data.image_base64)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 image data")

    try:
        image_bytes = await asyncio.to_thread(_resize_avatar, image_bytes)
    except Exception:
        raise HTTPException(status_code=400, detail="No se pudo procesar la imagen")

    db = get_supabase()
    path = f"{user_id}.jpg"

    try:
        await asyncio.to_thread(
            lambda: db.storage.from_("avatars").upload(
                path=path,
                file=image_bytes,
                file_options={"content-type": "image/jpeg", "upsert": "true"},
            )
        )
    except Exception:
        # Try update if file already exists (some supabase-py versions raise on upsert)
        try:
            await asyncio.to_thread(
                lambda: db.storage.from_("avatars").update(
                    path=path,
                    file=image_bytes,
                    file_options={"content-type": "image/jpeg"},
                )
            )
        except Exception as e:
            raise HTTPException(status_code=500, detail="Failed to upload avatar")

    avatar_url = await asyncio.to_thread(lambda: db.storage.from_("avatars").get_public_url(path))

    await run_query(
        db.table("user_profiles").update({
            "avatar_url": avatar_url,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("user_id", user_id)
    )

    return {"avatar_url": avatar_url}


@router.delete("/avatar")
async def delete_avatar(user_id: str = Depends(get_current_user_id)):
    db = get_supabase()
    path = f"{user_id}.jpg"
    try:
        await asyncio.to_thread(lambda: db.storage.from_("avatars").remove([path]))
    except Exception:
        pass  # File may not exist, continue to clear DB field

    await run_query(
        db.table("user_profiles").update({
            "avatar_url": None,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("user_id", user_id)
    )

    return {"ok": True}


# ─── Mentor Letter ────────────────────────────────────────────────────────────

MENTOR_VOICES = {
    "Warren Buffett": {
        "title": "El Oráculo de Omaha",
        "style": "Cálido, directo, usa analogías simples del mundo real, menciona el largo plazo y el margen de seguridad. Firma como 'Warren'.",
    },
    "Ray Dalio": {
        "title": "Fundador de Bridgewater",
        "style": "Analítico, habla de 'principios', ciclos económicos, diversificación y mecanismos de mercado. Firma como 'Ray'.",
    },
    "Bill Ackman": {
        "title": "CEO de Pershing Square",
        "style": "Directo, confiado, activista, habla de convicción en las posiciones y de entender profundamente cada empresa. Firma como 'Bill'.",
    },
}

@router.get("/mentor-letter")
async def get_mentor_letter(user_id: str = Depends(get_current_user_id)):
    """
    Generates a personalized monthly letter from the user's mentor.
    Cached per user per calendar month — only calls Claude once/month per user.
    """
    profile = await _get_profile_or_404(user_id)
    mentor_name = profile.get("mentor")
    if not mentor_name or mentor_name not in MENTOR_VOICES:
        raise HTTPException(status_code=400, detail="No tienes un mentor configurado.")

    month_key = datetime.now(timezone.utc).strftime("%Y-%m")
    cache_key = f"mentor_letter:{user_id}:{month_key}"

    cached = cache_get(cache_key)
    if cached:
        return cached

    mentor = MENTOR_VOICES[mentor_name]
    name = profile.get("name", "Inversor").split()[0]
    risk = profile.get("risk_tolerance", "moderate")
    maturity = profile.get("maturity_score", 0)
    history = profile.get("maturity_history", [])

    # Build behavioral summary from history
    recent_signals = []
    for ev in (history or [])[-10:]:
        for sig in (ev.get("signals") or []):
            recent_signals.append(sig.replace("_", " "))

    signals_text = ", ".join(recent_signals[-6:]) if recent_signals else "aún sin señales registradas"
    maturity_label = (
        "Aprendiz" if maturity < 30 else
        "Principiante" if maturity < 50 else
        "En Desarrollo" if maturity < 65 else
        "Maduro" if maturity < 80 else "Experto"
    )
    month_name = datetime.now(timezone.utc).strftime("%B %Y").capitalize()

    prompt = f"""Eres {mentor_name}, {mentor['title']}.
Escribe una carta personal de 180-220 palabras en español a {name}, tu estudiante de inversiones.

Datos del estudiante este mes ({month_name}):
- Perfil de riesgo: {risk}
- Nivel de madurez inversora: {maturity}/100 ({maturity_label})
- Señales de comportamiento recientes: {signals_text}

Estilo: {mentor['style']}

La carta debe:
1. Comenzar con "Estimado {name},"
2. Comentar 1-2 comportamientos específicos observados (usa las señales reales)
3. Dar 1 consejo concreto y accionable para el próximo mes
4. Terminar con una frase motivadora y la firma

Escribe SOLO la carta, sin título ni encabezado adicional."""

    try:
        # Haiku, not settings.claude_model (Sonnet) — a short, templated,
        # once-per-user-per-month letter (this whole route is monthly-
        # cached above), not deep reasoning; no meaningful quality loss.
        from app.services.ai_service import check_daily_spend_cap
        from app.services.llm_usage import log_llm_usage
        check_daily_spend_cap()
        client = anthropic.AsyncAnthropic(api_key=settings.anthropic_api_key)
        response = await client.messages.create(
            model="claude-haiku-4-5-20251001",
            max_tokens=400,
            messages=[{"role": "user", "content": prompt}],
        )
        asyncio.create_task(log_llm_usage(None, "mentor_letter", "claude-haiku-4-5-20251001", response.usage))
        letter = response.content[0].text.strip()
        result = {
            "letter": letter,
            "mentor": mentor_name,
            "month": month_name,
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }
        cache_set(cache_key, result, ttl=28 * 24 * 3600)  # 28 days
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"No se pudo generar la carta: {str(e)}")
