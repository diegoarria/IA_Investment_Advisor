"""
Priority 7 QA pass on the 8-step onboarding redesign (2027-01) — Diego's
numbered scenario matrix. This file covers the scenarios that are real
backend-logic questions, testable with mocks (no live DB/network): trial
timing, idempotency, and the "profile exists but isn't done" gate. See the
QA report delivered in chat for the full matrix including the scenarios
that need a live environment instead (marked BLOCKED there, never PASS).

Scenario numbering matches Diego's message verbatim:
  4.  Usuario con trial Premium activo
  5.  Usuario que ya pagó Premium
  6.  Usuario que intenta repetir el onboarding
  8.  Usuario que selecciona Gratis (documented as "by design", not a bug)
  14. Usuario con perfil existente y onboarding_completed_at vacío
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from fastapi import HTTPException

from app.api.routes.admin import ResetOnboardingRequest, admin_reset_onboarding
from app.api.routes.billing import _get_status
from app.api.routes.profile import complete_onboarding, create_profile, get_profile, update_profile
from app.api.routes.sync import start_trial
from app.models.user import UserProfileCreate, UserProfileUpdate


class SimpleNamespaceResult:
    def __init__(self, data):
        self.data = data


class TestScenario4ActiveTrialPreserved:
    """An account already mid-trial must keep showing its real trial_started_at
    and premium access through /billing/status — the new onboarding_completed_at
    gate only blocks a NEW auto-start, it must never hide an existing one."""

    @pytest.mark.asyncio
    async def test_status_reports_active_trial_unaffected_by_onboarding_gate(self):
        mock_db = MagicMock()
        row = {
            "subscription_tier": "free", "msg_count": 3, "msg_window_start": None,
            "trial_started_at": "2027-01-01T00:00:00+00:00",  # started 0 days ago
            "stripe_customer_id": None, "broker_offer_seen_at": None,
            "duo_plan_purchased_at": None, "duo_secondary_email": None,
            "duo_invite_status": None, "streak_bonus_premium_until": None,
            "claimed_streak_milestones": None, "has_seen_welcome_card": True,
            "premium_until": None, "subscription_source": None,
            "onboarding_completed_at": "2027-01-01T00:00:00+00:00",
        }
        with patch("app.api.routes.billing.get_fresh_supabase", return_value=mock_db), \
             patch("app.api.routes.billing.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.return_value = SimpleNamespaceResult(data=row)
            result = await _get_status("u1")

        assert result["tier"] == "premium"
        assert result["is_trial"] is True
        assert result["trial_started_at"] == "2027-01-01T00:00:00+00:00"
        # Only ONE query (the read) — no auto-start write fired for an
        # account that already has a real trial_started_at.
        assert mock_run_query.call_count == 1


class TestScenario5AlreadyPaidPremiumPreserved:
    """A real paying subscriber must never be touched by any onboarding-
    related trial logic — subscription_tier == 'premium' short-circuits
    every trial-start check in create_profile/complete_onboarding/
    sync.start_trial/billing.get_status alike."""

    @pytest.mark.asyncio
    async def test_status_reports_paid_premium_without_touching_trial_fields(self):
        mock_db = MagicMock()
        row = {
            "subscription_tier": "premium", "msg_count": 0, "msg_window_start": None,
            "trial_started_at": None, "stripe_customer_id": "cus_real123",
            "broker_offer_seen_at": None, "duo_plan_purchased_at": None,
            "duo_secondary_email": None, "duo_invite_status": None,
            "streak_bonus_premium_until": None, "claimed_streak_milestones": None,
            "has_seen_welcome_card": True, "premium_until": None,
            "subscription_source": "stripe", "onboarding_completed_at": "2026-06-01T00:00:00+00:00",
        }
        with patch("app.api.routes.billing.get_fresh_supabase", return_value=mock_db), \
             patch("app.api.routes.billing.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.return_value = SimpleNamespaceResult(data=row)
            result = await _get_status("u1")

        assert result["tier"] == "premium"
        assert result["is_trial"] is False
        assert result["trial_started_at"] is None
        assert mock_run_query.call_count == 1

    @pytest.mark.asyncio
    async def test_complete_onboarding_never_grants_a_trial_to_a_paid_account(self):
        mock_db = MagicMock()
        row = {
            "id": "row1", "user_id": "u1", "subscription_tier": "premium",
            "trial_started_at": None, "onboarding_completed_at": None,
            "risk_tolerance": "moderate", "name": "Diego",
        }
        updated = {**row, "onboarding_completed_at": "now"}
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row]), SimpleNamespaceResult(data=[updated])]
            result = await complete_onboarding(user_id="u1")

        assert result.trial_started_at is None
        assert result.onboarding_completed_at == "now"


class TestScenario6RepeatOnboardingAttempt:
    """A completed account that somehow calls complete-onboarding again
    (replayed request, user manually hitting the route) must be a pure
    no-op — never a second trial, never a moved timestamp."""

    @pytest.mark.asyncio
    async def test_second_call_does_not_move_the_original_trial_start(self):
        mock_db = MagicMock()
        original_trial_start = "2027-01-01T08:00:00+00:00"
        row = {
            "id": "row1", "user_id": "u1", "subscription_tier": "free",
            "trial_started_at": original_trial_start,
            "onboarding_completed_at": "2027-01-01T08:00:05+00:00",
            "risk_tolerance": "moderate", "name": "Diego",
        }
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row])]
            result = await complete_onboarding(user_id="u1")

        assert result.trial_started_at == original_trial_start
        assert mock_run_query.call_count == 1  # read-only no-op, no update issued


class TestScenario14ExistingProfileEmptyOnboardingCompletedAt:
    """A profile row that exists but has onboarding_completed_at = NULL
    (either a brand-new step-02 row, or — hypothetically — a pre-migration
    row the backfill missed) must be treated as NOT done everywhere: no
    auto-started trial, and (at the frontend resume layer, covered in
    onboardingProgress.test.ts) sent back into the flow, never to Home."""

    @pytest.mark.asyncio
    async def test_billing_status_never_auto_starts_trial_for_null_onboarding_completed_at(self):
        mock_db = MagicMock()
        row = {
            "subscription_tier": "free", "msg_count": 0, "msg_window_start": None,
            "trial_started_at": None, "stripe_customer_id": None,
            "broker_offer_seen_at": None, "duo_plan_purchased_at": None,
            "duo_secondary_email": None, "duo_invite_status": None,
            "streak_bonus_premium_until": None, "claimed_streak_milestones": None,
            "has_seen_welcome_card": False, "premium_until": None,
            "subscription_source": None, "onboarding_completed_at": None,
        }
        with patch("app.api.routes.billing.get_fresh_supabase", return_value=mock_db), \
             patch("app.api.routes.billing.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.return_value = SimpleNamespaceResult(data=row)
            result = await _get_status("u1")

        assert result["tier"] == "free"
        assert result["is_trial"] is False
        assert result["trial_started_at"] is None
        # Exactly one read — the auto-start branch must never fire a write here.
        assert mock_run_query.call_count == 1

class FakeAuthUser:
    def __init__(self, id, email):
        self.id = id
        self.email = email


class TestAdminResetOnboarding:
    """The new /admin/reset-onboarding endpoint (2027-01) — lets Diego
    replay the 8-step flow on his own test account instead of creating a
    new account every time. Admin-gated, requires explicit confirm=true,
    and refuses to touch an account with a real stripe_customer_id unless
    force=true is also passed."""

    @pytest.mark.asyncio
    async def test_rejects_non_admin_caller(self):
        payload = ResetOnboardingRequest(email="someone@example.com", confirm=True)
        with pytest.raises(HTTPException) as exc_info:
            await admin_reset_onboarding(payload, user={"email": "not-admin@example.com"})
        assert exc_info.value.status_code == 403

    @pytest.mark.asyncio
    async def test_requires_explicit_confirm(self):
        payload = ResetOnboardingRequest(email="diego.arria19@gmail.com", confirm=False)
        with pytest.raises(HTTPException) as exc_info:
            await admin_reset_onboarding(payload, user={"email": "diego.arria19@gmail.com"})
        assert exc_info.value.status_code == 400

    @pytest.mark.asyncio
    async def test_clears_exactly_the_onboarding_gating_fields(self):
        mock_db = MagicMock()
        row = {
            "quiz_answers": {"onboarding_steps_done": ["welcome", "personal"], "onboarding_goal": "learn_analyze", "q1": "yes"},
            "stripe_customer_id": None,
        }
        payload = ResetOnboardingRequest(email="test@nuvosai.com", confirm=True)
        with patch("app.api.routes.admin.get_supabase", return_value=mock_db), \
             patch("app.core.database.find_auth_user", new_callable=AsyncMock, return_value=FakeAuthUser("u-test", "test@nuvosai.com")), \
             patch("app.api.routes.admin.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.core.cache.cache_delete") as mock_cache_delete:
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row]), SimpleNamespaceResult(data=[])]
            result = await admin_reset_onboarding(payload, user={"email": "diego.arria19@gmail.com"})

        update_call_kwargs = mock_db.table.return_value.update.call_args[0][0]
        assert update_call_kwargs["onboarding_completed_at"] is None
        assert update_call_kwargs["trial_started_at"] is None
        assert update_call_kwargs["birth_date"] is None
        assert update_call_kwargs["quiz_answers"] == {"q1": "yes"}  # markers gone, unrelated key kept
        assert result["ok"] is True
        assert mock_cache_delete.call_count == 2

    @pytest.mark.asyncio
    async def test_refuses_real_stripe_customer_without_force(self):
        mock_db = MagicMock()
        row = {"quiz_answers": {}, "stripe_customer_id": "cus_real123"}
        payload = ResetOnboardingRequest(email="test@nuvosai.com", confirm=True, force=False)
        with patch("app.api.routes.admin.get_supabase", return_value=mock_db), \
             patch("app.core.database.find_auth_user", new_callable=AsyncMock, return_value=FakeAuthUser("u-test", "test@nuvosai.com")), \
             patch("app.api.routes.admin.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.return_value = SimpleNamespaceResult(data=[row])
            with pytest.raises(HTTPException) as exc_info:
                await admin_reset_onboarding(payload, user={"email": "diego.arria19@gmail.com"})
        assert exc_info.value.status_code == 400

    @pytest.mark.asyncio
    async def test_allows_real_stripe_customer_with_force(self):
        mock_db = MagicMock()
        row = {"quiz_answers": {}, "stripe_customer_id": "cus_real123"}
        payload = ResetOnboardingRequest(email="test@nuvosai.com", confirm=True, force=True)
        with patch("app.api.routes.admin.get_supabase", return_value=mock_db), \
             patch("app.core.database.find_auth_user", new_callable=AsyncMock, return_value=FakeAuthUser("u-test", "test@nuvosai.com")), \
             patch("app.api.routes.admin.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.core.cache.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row]), SimpleNamespaceResult(data=[])]
            result = await admin_reset_onboarding(payload, user={"email": "diego.arria19@gmail.com"})
        assert result["ok"] is True

class MissingColumnError(Exception):
    """Mirrors the real Postgrest shape of the 2027-01-01 production
    incident: `create_profile` selected onboarding_completed_at before
    migration 141 had actually been applied to the live DB, and Postgrest
    rejected the query outright."""
    def __init__(self):
        super().__init__({"code": "42703", "message": "column user_profiles.onboarding_completed_at does not exist"})


class TestStep02ProductionIncidentReproduction:
    """Reproduces the exact live failure Diego reported 2027-01-01: a new
    user on step 02 ("Información personal") tapped Continuar and got a
    raw 'Internal server error'. Root cause: create_profile's
    existing-row lookup (the `select(..., onboarding_completed_at)` call)
    was the one query in this handler with no try/except around it, so a
    real Postgrest error (the missing column) propagated straight past
    FastAPI's default handler as an undiagnosable bare 500 instead of the
    same graceful, translated 503 every other DB call in this file
    already degrades to. Fixed by wrapping that one call the same way."""

    @pytest.mark.asyncio
    async def test_create_profile_degrades_gracefully_instead_of_raw_500(self):
        mock_db = MagicMock()
        payload = UserProfileCreate(birth_date="2005-04-19", country="mx")
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = MissingColumnError()
            with pytest.raises(HTTPException) as exc_info:
                await create_profile(data=payload, user_id="u1")

        # The whole point: a real DB error must come back as a clean,
        # translated, retryable 503 — never an unhandled exception that
        # FastAPI would otherwise turn into a bare "Internal Server Error".
        assert exc_info.value.status_code == 503
        assert "Internal Server Error" not in exc_info.value.detail
        assert exc_info.value.detail  # non-empty, user-facing Spanish copy

    @pytest.mark.asyncio
    async def test_start_trial_degrades_gracefully_instead_of_raw_500(self):
        mock_db = MagicMock()
        with patch("app.api.routes.sync.get_supabase", return_value=mock_db), \
             patch("app.api.routes.sync.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = MissingColumnError()
            with pytest.raises(HTTPException) as exc_info:
                await start_trial(user_id="u1")

        assert exc_info.value.status_code == 503
        assert "Internal Server Error" not in exc_info.value.detail
        assert exc_info.value.detail


class TestFase5CompletionAndReadPathsDegradeGracefully:
    """Fase 5 audit (2027-01-01): a systematic pass over every DB call the
    8-step onboarding flow actually hits, looking for the same unguarded-
    query gap that caused the step-02 incident. Found and fixed three more:
    complete_onboarding's existing-row lookup (the only place the trial
    starts), get_profile's lookup (called on every step's mount), and
    update_profile's (backing savePatch, called on almost every step's
    marker write)."""

    @pytest.mark.asyncio
    async def test_complete_onboarding_degrades_gracefully_instead_of_raw_500(self):
        mock_db = MagicMock()
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = MissingColumnError()
            with pytest.raises(HTTPException) as exc_info:
                await complete_onboarding(user_id="u1")

        assert exc_info.value.status_code == 503
        assert "Internal Server Error" not in exc_info.value.detail
        assert exc_info.value.detail

    @pytest.mark.asyncio
    async def test_get_profile_degrades_gracefully_instead_of_raw_500(self):
        mock_db = MagicMock()
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.cache_get", return_value=None), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = MissingColumnError()
            with pytest.raises(HTTPException) as exc_info:
                await get_profile(current_user={"id": "u1", "email": "u1@example.com"})

        assert exc_info.value.status_code == 503
        assert "Internal Server Error" not in exc_info.value.detail
        assert exc_info.value.detail

    @pytest.mark.asyncio
    async def test_update_profile_lookup_degrades_gracefully_instead_of_raw_500(self):
        mock_db = MagicMock()
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = MissingColumnError()
            with pytest.raises(HTTPException) as exc_info:
                await update_profile(data=UserProfileUpdate(), user_id="u1")

        assert exc_info.value.status_code == 503
        assert "Internal Server Error" not in exc_info.value.detail
        assert exc_info.value.detail
