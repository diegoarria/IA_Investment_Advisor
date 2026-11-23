"""Daily sweep that actually ENFORCES `premium_until`, app-wide.

Why this exists (Diego, 2026-11-23): two related complaints.

1. "Si le doy premium manual por 30 días, que dure EXACTAMENTE 30 días" —
   /admin/set-premium already stores the right expiration in
   `premium_until` (see admin.py), but nothing ever reads that column and
   flips `subscription_tier` back to 'free' once it passes. Only a
   handful of call sites (GET /billing/status, /admin/users-list) pass
   `premium_until` into is_premium_active() at all — every other gate in
   the app (chat, watchlist, price alerts, learn, voice calls, worker.py's
   ~20 notification jobs...) only ever checks the raw `subscription_tier`
   column, which stayed 'premium' forever. So a manual grant never
   actually expired anywhere except the one screen that shows the badge.

2. "Si está pagando, que JAMÁS vuelva a estar en Free" — GET
   /billing/status's self-heal (app/services/subscription_sync.py) only
   re-asks Stripe once a row is ALREADY 'free', or (as of this same
   change) once it notices premium_until lapsed on that one request. A
   user who simply doesn't open the app in that window stays on a stale,
   expired premium_until with no automatic re-check.

This job closes both gaps once a day for every row where `premium_until`
has passed, regardless of whether anyone requested their status:
  - subscription_source == 'manual_comp': the expiration IS the ground
    truth — downgrade to free. This is what makes "30 días" mean exactly
    30 days everywhere, not just on the one screen that happens to check.
  - anything else (a real Stripe subscriber whose premium_until is a
    `current_period_end` that never got refreshed by a renewal webhook):
    ask Stripe directly via sync_subscription() before downgrading — if
    Stripe confirms an active/trialing subscription, this repairs
    premium_until and nothing is lost. Only downgrades to free if Stripe
    agrees there's genuinely no active subscription.
"""
import logging
from datetime import datetime, timezone

logger = logging.getLogger(__name__)


async def expire_stale_premium() -> None:
    from app.core.database import get_supabase, run_query
    from app.core.cache import cache_delete
    from app.services.subscription_sync import sync_subscription
    from app.services.subscription_audit import log_subscription_change

    db = get_supabase()
    now_iso = datetime.now(timezone.utc).isoformat()

    try:
        res = await run_query(
            db.table("user_profiles")
            .select("user_id, subscription_tier, subscription_source, premium_until")
            .in_("subscription_tier", ["premium", "pro"])
            .not_.is_("premium_until", "null")
            .lt("premium_until", now_iso)
        )
        rows = res.data or []
    except Exception as e:
        logger.error("expire_stale_premium: fetch failed: %s", e)
        return

    if not rows:
        return

    # Bulk auth lookup for email (needed by sync_subscription's
    # by-email Stripe customer search) — same ~20-user-safe pattern as
    # /admin/users-list, never per-row.
    email_by_id: dict[str, str] = {}
    try:
        import asyncio
        auth_users = await asyncio.to_thread(db.auth.admin.list_users)
        email_by_id = {u.id: u.email for u in auth_users}
    except Exception as e:
        logger.warning("expire_stale_premium: bulk auth lookup failed: %s", e)

    manual_downgraded = 0
    stripe_healed = 0
    stripe_downgraded = 0

    manual_ids = [r["user_id"] for r in rows if r.get("subscription_source") == "manual_comp"]
    if manual_ids:
        try:
            await run_query(
                db.table("user_profiles")
                .update({"subscription_tier": "free", "subscription_source": None})
                .in_("user_id", manual_ids)
            )
            for uid in manual_ids:
                cache_delete(f"profile:{uid}")
                cache_delete(f"sync:all:{uid}")
                log_subscription_change(
                    uid, "subscription_expiry_sweep", tier="free",
                    reason="Premium manual venció (duración cumplida)",
                )
            manual_downgraded = len(manual_ids)
        except Exception as e:
            logger.error("expire_stale_premium: manual_comp downgrade batch failed: %s", e)

    for r in rows:
        if r.get("subscription_source") == "manual_comp":
            continue
        uid = r["user_id"]
        try:
            healed = await sync_subscription(db, uid, email_by_id.get(uid), actor="subscription_expiry_sweep")
            if healed.get("premium"):
                stripe_healed += 1
                continue
            await run_query(db.table("user_profiles").update({"subscription_tier": "free"}).eq("user_id", uid))
            cache_delete(f"profile:{uid}")
            cache_delete(f"sync:all:{uid}")
            log_subscription_change(
                uid, "subscription_expiry_sweep", tier="free",
                reason="premium_until vencido y Stripe confirma sin suscripción activa",
            )
            stripe_downgraded += 1
        except Exception as e:
            logger.warning("expire_stale_premium: row %s failed: %s", uid, e)

    logger.warning(
        "expire_stale_premium: %d manual_comp expired, %d Stripe rows healed, %d Stripe rows genuinely downgraded",
        manual_downgraded, stripe_healed, stripe_downgraded,
    )
