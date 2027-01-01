import re
from pydantic import BaseModel, EmailStr, field_validator
from typing import Optional

_E164_RE = re.compile(r"^\+[1-9]\d{6,14}$")


class UserProfileCreate(BaseModel):
    # Stage C (onboarding 2.0, 2026-11): the new minimal /onboarding/quick
    # screen (frontend/web/src/app/onboarding/quick/page.tsx) never collects
    # name at all — it's deferred to later, optional personalization — and
    # never sent `name` in its POST /profile payload. With `name: str`
    # required here (no default), every submission through that screen
    # 422'd before create_profile's body ever ran. Made optional to match
    # that already-shipped product decision; create_profile fills in a
    # generic placeholder server-side when it's missing, the same pattern
    # already used for the welcome email's name_val fallback.
    name: Optional[str] = None
    # Shortened onboarding (2026) only collects name + birth_date up front —
    # risk_tolerance/quiz_answers used to be required (computed from a risk
    # quiz that no longer exists at signup); now optional, and the DB column
    # defaults ('moderate' / '{}') apply whenever they're omitted here.
    risk_tolerance: Optional[str] = None
    quiz_answers: Optional[dict] = None
    birth_date: Optional[str] = None
    monthly_income: Optional[str] = None
    monthly_contribution: Optional[str] = None
    mentor: Optional[str] = None
    investment_amount: Optional[str] = None
    investment_goal: Optional[str] = None
    investment_goal_amount: Optional[str] = None
    investment_horizon: Optional[str] = None
    knowledge_level: Optional[str] = None
    terms_accepted_at: Optional[str] = None
    terms_version: Optional[str] = None
    country: Optional[str] = None
    initial_capital: Optional[str] = None
    has_broker: Optional[bool] = None
    broker_name: Optional[str] = None
    has_investments: Optional[bool] = None
    phone_number: Optional[str] = None  # E.164, e.g. "+525512345678" — optional at signup
    language: Optional[str] = None  # UI language at signup ("es"/"en") — welcome email + preferred_language
    # "¿Qué has escuchado de la bolsa?" — multi-select at onboarding, keys like
    # "casino", "only_rich", "need_expert", "has_broker_invests", "other".
    market_perception: Optional[list[str]] = None
    market_perception_other: Optional[str] = None

    @field_validator("phone_number")
    @classmethod
    def _validate_phone_e164(cls, v: Optional[str]) -> Optional[str]:
        if v and not _E164_RE.match(v):
            raise ValueError("phone_number must be in E.164 format, e.g. +525512345678")
        return v


class UserProfileUpdate(BaseModel):
    name: Optional[str] = None
    birth_date: Optional[str] = None
    monthly_income: Optional[str] = None
    monthly_contribution: Optional[str] = None
    risk_tolerance: Optional[str] = None
    quiz_answers: Optional[dict] = None
    mentor: Optional[str] = None
    avatar_url: Optional[str] = None
    nav_order: Optional[list] = None
    theme: Optional[str] = None
    investment_goal: Optional[str] = None
    investment_goal_amount: Optional[str] = None
    investment_horizon: Optional[str] = None
    knowledge_level: Optional[str] = None
    country: Optional[str] = None
    initial_capital: Optional[str] = None
    has_broker: Optional[bool] = None
    broker_name: Optional[str] = None
    has_investments: Optional[bool] = None
    phone_number: Optional[str] = None
    market_perception: Optional[list[str]] = None
    market_perception_other: Optional[str] = None

    @field_validator("phone_number")
    @classmethod
    def _validate_phone_e164(cls, v: Optional[str]) -> Optional[str]:
        if v and not _E164_RE.match(v):
            raise ValueError("phone_number must be in E.164 format, e.g. +525512345678")
        return v


class UserProfile(BaseModel):
    id: str
    user_id: str
    name: str
    birth_date: Optional[str] = None
    monthly_income: Optional[str] = None
    monthly_contribution: Optional[str] = None
    risk_tolerance: str
    quiz_answers: Optional[dict] = None
    mentor: Optional[str] = None
    avatar_url: Optional[str] = None
    subscription_tier: str = "free"
    # Diego, 2026-09-08 (pre-launch audit, P3): removed stripe_customer_id
    # — it was included in the /profile response with no client-side use
    # anywhere (web or mobile), an internal billing identifier with no
    # reason to reach the browser.
    msg_count: int = 0
    msg_window_start: Optional[str] = None
    vi_search_count: int = 0
    vi_search_window_start: Optional[str] = None
    nav_order: Optional[list] = None
    theme: Optional[str] = None
    investment_goal: Optional[str] = None
    investment_goal_amount: Optional[str] = None
    investment_horizon: Optional[str] = None
    knowledge_level: Optional[str] = None
    terms_accepted_at: Optional[str] = None
    terms_version: Optional[str] = None
    country: Optional[str] = None
    initial_capital: Optional[str] = None
    has_broker: Optional[bool] = None
    broker_name: Optional[str] = None
    has_investments: Optional[bool] = None
    phone_number: Optional[str] = None
    # migration 106, 2026-09-24 — one-time phone-number prompt for existing
    # users (new users get asked during onboarding). See profile.py's
    # mark_phone_prompt_seen for the "never twice" write.
    has_seen_phone_prompt: Optional[bool] = None
    market_perception: Optional[list[str]] = None
    market_perception_other: Optional[str] = None
    net_worth_usd: Optional[float] = None
    monthly_expenses_usd: Optional[float] = None
    currency: Optional[str] = None
    preferred_language: Optional[str] = None
    investing_style: Optional[str] = None
    time_horizon_years: Optional[int] = None
    financial_freedom_target_usd: Optional[float] = None
    has_debt: Optional[bool] = None
    debt_amount_usd: Optional[float] = None
    trial_started_at: Optional[str] = None
    # migration 141, 2027-01 — single source of truth for "has this account
    # actually finished onboarding." Set once, idempotently, by
    # POST /profile/complete-onboarding (the new step 08 "Comenzar a
    # explorar Nuvos" button) — never at profile creation time, since the
    # 8-step onboarding (2027-01) creates the row at step 02, long before
    # onboarding is actually done. See profile.py's complete_onboarding.
    onboarding_completed_at: Optional[str] = None
    streak_bonus_premium_until: Optional[str] = None
    has_seen_welcome_card: bool = False
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


def coerce_profile_row(row: dict) -> dict:
    """Real production bug (Aug 16) — 'Internal server error' on the last
    step of onboarding, reported by multiple users, and the same crash
    risk existed at every other `UserProfile(**row)` call site in the
    backend (chat.py, market.py, voice_call.py, notification_service.py).
    Root cause: `risk_tolerance` is a required `str` with no default, but
    the shortened 2026 onboarding never collects it and relies on the DB
    COLUMN's own default ('moderate') to fill it in — Pydantic has no
    knowledge of that DB-level default, so any row where Supabase returns
    `risk_tolerance: None` (a column default that was never applied, an
    older row, a migration gap — the exact cause doesn't matter here)
    raised an unguarded ValidationError. Every call site should wrap its
    row dict with this before constructing `UserProfile`, instead of
    trusting a DB-level default Pydantic can't see."""
    return {**row, "risk_tolerance": row.get("risk_tolerance") or "moderate"}


# Base64 inflates size ~4/3, so this caps the actual decoded image at ~5MB —
# matches Anthropic's own hard limit for images sent to Claude (larger ones
# fail the API call outright instead of getting a clean upfront rejection),
# and Claude downsamples anything past ~1568px on the long edge internally
# anyway, so accepting more never improves what the model actually sees.
_MAX_IMAGE_B64_CHARS = 6_700_000


class AvatarUpload(BaseModel):
    image_base64: str

    @field_validator("image_base64")
    @classmethod
    def _limit_avatar_upload_size(cls, v: str) -> str:
        # Same limit as ChatImage below — this had NO limit at all before,
        # and unlike chat images (seen once), an avatar gets re-served by
        # Supabase Storage to every viewer of every comment/profile this user
        # appears on, so an uncompressed multi-MB phone photo here is a much
        # bigger repeated-egress cost than the same size limit is for chat.
        if len(v) > _MAX_IMAGE_B64_CHARS:
            raise ValueError(f"Image too large (max ~5MB, got base64 length {len(v)})")
        return v


class ChatMessage(BaseModel):
    role: str
    content: str


class ChatImage(BaseModel):
    data: str
    type: str = "image/jpeg"

    @field_validator("data")
    @classmethod
    def _limit_image_size(cls, v: str) -> str:
        if len(v) > _MAX_IMAGE_B64_CHARS:
            raise ValueError(f"Image too large (max ~5MB, got base64 length {len(v)})")
        return v

_MAX_CHAT_MESSAGE_CHARS = 8000  # generous for a real chat turn; rejects a deliberate cost/abuse payload


class ChatRequest(BaseModel):
    message: str
    conversation_history: list[ChatMessage] = []
    mentor: Optional[str] = None
    # Legacy single-image fields (kept for backward compat)
    image_data: Optional[str] = None
    image_type: Optional[str] = None
    # Multi-image support (1-8 images)
    images: list[ChatImage] = []
    # When set, the backend persists the assistant's reply to chat_history
    # itself (see chat_message's call to _persist_chat_message) instead of
    # relying on the client surviving long enough to POST /save-message
    # afterwards — a client that dies mid-request (tab closed, app killed)
    # must not cost a real LLM call and lose the answer with no trace.
    session_id: Optional[str] = None

    @field_validator("message")
    @classmethod
    def _validate_message(cls, v: str) -> str:
        # Diego, 2026-09-08 (pre-launch audit, P2): `message` had no
        # length bound at all — unlike image_data below, which does. The
        # message is enriched with market/fundamentals context and sent to
        # Claude, so an unbounded body was a real cost/abuse lever (the
        # daily spend cap only reacts to PAST spend, so the first oversized
        # message of the day always goes through before it can react). An
        # empty message also used to pass straight through, burning a real
        # message-count/cost-cap decrement for a no-op turn.
        if not v.strip():
            raise ValueError("El mensaje no puede estar vacío")
        if len(v) > _MAX_CHAT_MESSAGE_CHARS:
            raise ValueError(f"El mensaje es demasiado largo (máximo {_MAX_CHAT_MESSAGE_CHARS} caracteres)")
        return v

    @field_validator("image_data")
    @classmethod
    def _limit_legacy_image_size(cls, v: Optional[str]) -> Optional[str]:
        if v and len(v) > _MAX_IMAGE_B64_CHARS:
            raise ValueError(f"Image too large (max ~5MB, got base64 length {len(v)})")
        return v
    # Notification deep-link context (optional)
    notification_context: Optional[str] = None


class AuthRequest(BaseModel):
    email: EmailStr
    password: str
    language: Optional[str] = None  # UI language at signup ("es"/"en") — which welcome email copy to send


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user_id: str
    refresh_token: Optional[str] = None
