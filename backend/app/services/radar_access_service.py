"""Nuvos Radar Freemium access gate — Fase 2 (Diego, 2026-12-29).

Single chokepoint both protected ficha-content endpoints — GET
/screener/company-diagnostic[/public] and GET /qualitative-content/{ticker}
— call BEFORE building or fetching any real payload. Neither endpoint
should compute a diagnostic or read editorial content for a locked
ticker; `check_radar_access` is the one place that decides locked/
unlocked, so the two endpoints can never drift from each other.

Business rules (confirmed by Diego, Fase 1 audit + Fase 2 authorization,
do not change without explicit sign-off):
  - Free (authenticated): 3 DISTINCT tickers unlocked per calendar week.
  - AAPL, AMZN, MSFT: permanently exempt, never consume a slot, always
    unlocked for everyone including guests.
  - Premium (is_premium_active()): unlimited, no counter touched at all.
  - Guests (no account): ONLY the 3 exempt tickers. No guest-scoped
    weekly allowance exists — a counter keyed by anything client-held
    (a cookie, localStorage, a generated guest_id) is trivially reset by
    clearing it or switching browser/device, which would defeat "no se
    pueda reiniciar cambiando de navegador o dispositivo." Any other
    ticker requires creating an account.
  - Re-opening an already-unlocked ticker this week never consumes a
    second slot (handled by migration 139's UNIQUE constraint + the
    idempotent radar_unlock_ticker RPC, not reimplemented here).
  - Week = Monday 00:00 to Sunday 23:59, America/New_York — computed
    HERE in Python, never in SQL (migration 139's RPC only ever compares
    the week_start date it's given).

Fails CLOSED, always: any unexpected error (profile fetch exception —
though fetch_fresh_subscription_fields already swallows and returns {},
RPC error, malformed RPC response, DB unavailable) returns a LOCKED
result. This function must never grant access as a side effect of not
knowing a user's real state — per Diego's explicit 2026-12-29
instruction, the opposite default from `chat.py`'s `_is_premium` (which
intentionally fails OPEN for cost/UX reasons specific to chat). Do not
reuse `_is_premium` here.

`user_id` must always be exactly what `get_current_user_id()` /
`get_optional_user_id()` resolved from a verified Supabase JWT — never
accepted from any client-supplied field (query param, body, header other
than the real Authorization/cookie). Nothing in this module reads a
user_id from anywhere else, by construction.
"""
import logging
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from app.core.database import get_supabase, run_query
from app.core.subscription import fetch_fresh_subscription_fields, is_premium_active

logger = logging.getLogger(__name__)

RADAR_FREE_WEEKLY_LIMIT = 3
RADAR_EXEMPT_TICKERS = frozenset({"AAPL", "AMZN", "MSFT"})
_ET = ZoneInfo("America/New_York")


@dataclass(frozen=True)
class RadarAccess:
    unlocked: bool
    remaining: int | None  # None when the concept doesn't apply (exempt/premium) — never fabricated as 0 or unlimited
    reason: str  # for logging/debugging only — never surfaced to the client as-is

    @property
    def locked(self) -> bool:
        return not self.unlocked


def current_radar_week_start(now: datetime | None = None) -> date:
    """Monday's date of the current America/New_York week. Pure function
    of wall-clock time (or an injected `now` for tests) — never reads
    anything client-supplied, so a user cannot influence their own week
    boundary by sending a different timezone/date from the frontend."""
    now_et = (now or datetime.now(_ET)).astimezone(_ET)
    return now_et.date() - timedelta(days=now_et.weekday())


def lookup_ticker_meta(ticker: str) -> tuple[str | None, str | None]:
    """Best-effort (name, sector) for a ticker, for the minimal teaser
    payload a locked response returns — sourced from the same UNIVERSE
    catalog screener.py itself uses, never fabricated. Returns (None,
    None) for a ticker outside the known universe rather than raising;
    the teaser is still valid without them."""
    from app.api.routes.screener import UNIVERSE
    for entry in UNIVERSE:
        if entry.get("ticker") == ticker:
            return entry.get("name"), entry.get("sector")
    return None, None


async def check_radar_access(ticker: str, user_id: str | None) -> RadarAccess:
    """The ONLY function either protected endpoint should call to decide
    whether to build/return real Radar ficha data for `ticker`.

    `ticker` must already be the normalized/resolved ticker symbol (not a
    free-text search query) — callers resolve that themselves first, the
    same way `_company_diagnostic_result` already does, so a failed
    resolution raises its own normal 404 rather than being swallowed
    here.
    """
    ticker = (ticker or "").strip().upper()
    if ticker in RADAR_EXEMPT_TICKERS:
        return RadarAccess(True, None, "exempt_ticker")

    if user_id is None:
        return RadarAccess(False, 0, "guest_requires_account")

    fields = await fetch_fresh_subscription_fields(user_id)
    if is_premium_active(
        fields.get("subscription_tier"),
        fields.get("trial_started_at"),
        fields.get("streak_bonus_premium_until"),
    ):
        return RadarAccess(True, None, "premium")

    week_start = current_radar_week_start()
    try:
        db = get_supabase()
        result = await run_query(
            db.rpc("radar_unlock_ticker", {
                "p_user_id": user_id,
                "p_ticker": ticker,
                "p_week_start": week_start.isoformat(),
                "p_limit": RADAR_FREE_WEEKLY_LIMIT,
            })
        )
        rows = result.data or []
        if not rows:
            logger.error("check_radar_access(%s, %s): radar_unlock_ticker RPC returned no rows — locking", ticker, user_id)
            return RadarAccess(False, 0, "rpc_empty_response")
        row = rows[0]
        allowed = bool(row.get("allowed"))
        unlocked_count = row.get("unlocked_count")
        remaining = (
            max(RADAR_FREE_WEEKLY_LIMIT - unlocked_count, 0)
            if isinstance(unlocked_count, int)
            else 0
        )
        reason = "already_unlocked" if row.get("already_unlocked") else ("new_unlock" if allowed else "weekly_limit_reached")
        return RadarAccess(allowed, remaining, reason)
    except Exception:
        logger.exception("check_radar_access(%s, %s): radar_unlock_ticker RPC call failed — locking, never granting access by default", ticker, user_id)
        return RadarAccess(False, 0, "rpc_call_failed")


def locked_teaser(ticker: str, access: RadarAccess) -> dict:
    """The ONLY shape a locked response is allowed to carry — ticker,
    best-effort name/sector, locked flag, remaining slots. No score, no
    valuation figure, no financial field, no editorial text, ever."""
    name, sector = lookup_ticker_meta(ticker)
    return {
        "ticker": ticker,
        "name": name,
        "sector": sector,
        "locked": True,
        "remaining": access.remaining if access.remaining is not None else 0,
    }
