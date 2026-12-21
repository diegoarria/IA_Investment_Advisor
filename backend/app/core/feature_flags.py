"""AI kill switch — lets Diego pause every AI feature (Arthur chat, support,
paper-trading analysis, learn debates, screen
explanations, profile insights) from /admin/ai-toggle without a deploy: a
suspected attack, planned maintenance, or any other reason. Durable in
Supabase (migration 090) so it survives a restart;
cached briefly (SHORT_TTL) so a chat message doesn't pay a DB round-trip on
every single request.

Fails OPEN (AI stays enabled) on any read error — a Supabase hiccup should
never silently take Arthur down; that's the opposite of what this switch is
for. Toggling it off is a deliberate, visible action from the panel, not
something that should ever happen by accident.
"""
import logging
from datetime import datetime, timezone

from fastapi import HTTPException

from app.core.cache import cache_get, cache_set
from app.core.database import get_supabase, run_query

logger = logging.getLogger(__name__)

_CACHE_KEY = "system_settings:ai_enabled"
_SHORT_TTL = 10  # seconds — bounds how long a toggle takes to propagate across gunicorn workers

_MAINTENANCE_MESSAGE = {
    "es": "Arthur está en pausa temporalmente por mantenimiento o revisión de seguridad. Vuelve a intentarlo en unos minutos.",
    "en": "Arthur is temporarily paused for maintenance or a security review. Please try again in a few minutes.",
}


async def is_ai_enabled() -> bool:
    cached = cache_get(_CACHE_KEY)
    if cached is not None:
        return bool(cached["enabled"])
    try:
        db = get_supabase()
        result = await run_query(db.table("system_settings").select("value").eq("key", "ai_enabled").limit(1))
        rows = result.data or []
        enabled = bool(rows[0]["value"]) if rows else True
        cache_set(_CACHE_KEY, {"enabled": enabled}, ttl=_SHORT_TTL)
        return enabled
    except Exception as e:
        logger.warning("is_ai_enabled: read failed, defaulting to enabled: %s", e)
        return True


async def get_ai_status() -> dict:
    try:
        db = get_supabase()
        result = await run_query(
            db.table("system_settings").select("value, reason, updated_at, updated_by").eq("key", "ai_enabled").limit(1)
        )
        rows = result.data or []
        if not rows:
            return {"enabled": True, "reason": None, "updated_at": None, "updated_by": None}
        row = rows[0]
        return {"enabled": bool(row["value"]), "reason": row.get("reason"), "updated_at": row.get("updated_at"), "updated_by": row.get("updated_by")}
    except Exception as e:
        logger.warning("get_ai_status failed: %s", e)
        return {"enabled": True, "reason": None, "updated_at": None, "updated_by": None, "error": str(e)}


async def set_ai_enabled(enabled: bool, reason: str | None = None, actor: str | None = None) -> None:
    db = get_supabase()
    await run_query(
        db.table("system_settings").upsert({
            "key": "ai_enabled",
            "value": enabled,
            "reason": reason,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "updated_by": actor,
        })
    )
    # Update immediately rather than waiting out the TTL — a deliberate
    # pause/resume from the panel should take effect right away, not up to
    # _SHORT_TTL seconds later.
    cache_set(_CACHE_KEY, {"enabled": enabled}, ttl=_SHORT_TTL)

    from app.core.security import log_security_event
    log_security_event("ai_toggled", detail=f"enabled={enabled} reason={reason} actor={actor}")


async def require_ai_enabled(lang: str = "es") -> None:
    """FastAPI dependency — add to any route that talks to an LLM with
    free-form user text. Raises 503 with a user-facing pause message when
    the switch is off, instead of letting the request reach the model."""
    if not await is_ai_enabled():
        raise HTTPException(status_code=503, detail=_MAINTENANCE_MESSAGE.get(lang, _MAINTENANCE_MESSAGE["es"]))


# ── Contextual Retrieval rollout flag — Fase 4C (Arthur Contextual ─────────
# Intelligence, Financial Intelligence Graph). Same table, same cache
# pattern, same key-value shape as the AI kill switch above — NOT a new
# parallel flag system. One extra row in `system_settings`
# (key="contextual_retrieval"), value = {"enabled": bool, "allowlist":
# [user_id, ...]}.
#
# Deliberately the OPPOSITE fail-safe direction of is_ai_enabled(): that one
# fails OPEN (never silently take Arthur down over a monitoring hiccup).
# This one fails CLOSED (never silently turn ON a personalization rollout
# for users who were never explicitly added) — a transient read error here
# must never look like a global enable. `enabled=True` with an EMPTY
# allowlist also means "on for nobody yet" by design: flipping `enabled`
# alone, without naming anyone, can never widen the rollout by accident.
_CR_CACHE_KEY = "system_settings:contextual_retrieval"
_CR_SETTINGS_KEY = "contextual_retrieval"


async def is_contextual_retrieval_enabled_for(user_id: str) -> bool:
    cached = cache_get(_CR_CACHE_KEY)
    if cached is None:
        try:
            db = get_supabase()
            result = await run_query(
                db.table("system_settings").select("value").eq("key", _CR_SETTINGS_KEY).limit(1)
            )
            rows = result.data or []
            value = rows[0]["value"] if rows else {}
            if not isinstance(value, dict):
                value = {}
            cached = {"enabled": bool(value.get("enabled")), "allowlist": list(value.get("allowlist") or [])}
            cache_set(_CR_CACHE_KEY, cached, ttl=_SHORT_TTL)
        except Exception as e:
            logger.warning("is_contextual_retrieval_enabled_for: read failed, defaulting to DISABLED: %s", e)
            return False
    if not cached.get("enabled"):
        return False
    return user_id in (cached.get("allowlist") or [])


async def get_contextual_retrieval_status() -> dict:
    try:
        db = get_supabase()
        result = await run_query(
            db.table("system_settings")
            .select("value, reason, updated_at, updated_by")
            .eq("key", _CR_SETTINGS_KEY).limit(1)
        )
        rows = result.data or []
        if not rows:
            return {"enabled": False, "allowlist": [], "reason": None, "updated_at": None, "updated_by": None}
        row = rows[0]
        value = row["value"] if isinstance(row["value"], dict) else {}
        return {
            "enabled": bool(value.get("enabled")),
            "allowlist": list(value.get("allowlist") or []),
            "reason": row.get("reason"), "updated_at": row.get("updated_at"), "updated_by": row.get("updated_by"),
        }
    except Exception as e:
        logger.warning("get_contextual_retrieval_status failed: %s", e)
        return {"enabled": False, "allowlist": [], "reason": None, "updated_at": None, "updated_by": None, "error": str(e)}


async def set_contextual_retrieval_flag(
    enabled: bool, allowlist: list[str] | None = None, reason: str | None = None, actor: str | None = None,
) -> None:
    """Local/manual toggle for the Fase 4C pilot — no admin route built for
    this in 4C (out of scope, no admin UI was requested); call this
    directly (a local script/shell) to flip it. See FASE4C.md for the
    exact local activation steps."""
    db = get_supabase()
    value = {"enabled": enabled, "allowlist": list(allowlist or [])}
    await run_query(
        db.table("system_settings").upsert({
            "key": _CR_SETTINGS_KEY,
            "value": value,
            "reason": reason,
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "updated_by": actor,
        })
    )
    cache_set(_CR_CACHE_KEY, value, ttl=_SHORT_TTL)

    from app.core.security import log_security_event
    log_security_event("contextual_retrieval_toggled", detail=f"enabled={enabled} allowlist_size={len(value['allowlist'])} reason={reason} actor={actor}")
