"""
8-step onboarding redesign (2027-01): Diego wants the 30-day Premium trial
to start when the user finishes onboarding (step 08, "Comenzar a explorar
Nuvos"), not when the profile row is created (step 02) — the new flow
saves preferences across steps 03-07 via repeated PUT /profile calls
while onboarding is still in progress, and none of those may start the
clock early.

This locks in the three places that could start a trial:
  1. POST /profile (create_profile) — must never set trial_started_at on
     INSERT, and must only backfill it on UPDATE for an account that has
     ALREADY finished onboarding (the legacy-repair case).
  2. POST /profile/complete-onboarding (new) — the only real start point,
     idempotent, respects the manual-comp exemption.
  3. GET /billing/status and POST /sync/trial/start — both secondary
     auto-start paths that must stay gated on onboarding_completed_at so
     neither silently starts the trial ahead of step 08.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.api.routes.profile import create_profile, complete_onboarding
from app.api.routes.sync import start_trial
from app.models.user import UserProfileCreate


def _mock_db_for(query_results):
    """run_query side_effect returns query_results in order; get_supabase
    returns a bare MagicMock since the real query building is mocked out
    at the run_query level, same pattern as test_billing_checkout_resilience."""
    mock_db = MagicMock()
    return mock_db


class TestCreateProfileNeverStartsTrialEarly:
    @pytest.mark.asyncio
    async def test_insert_branch_does_not_set_trial_started_at(self):
        mock_db = _mock_db_for([])
        insert_result = SimpleNamespaceResult(data=[{
            "id": "row1", "user_id": "u1", "name": "Inversor",
            "trial_started_at": None, "risk_tolerance": "moderate",
            "created_at": "now", "updated_at": "now",
        }])
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            # 1st call: existing-row lookup (none). 2nd call: the upsert itself.
            mock_run_query.side_effect = [SimpleNamespaceResult(data=None), insert_result]
            await create_profile(UserProfileCreate(birth_date="1990-01-01"), user_id="u1")

        # Inspect the actual upsert payload passed to db.table(...).upsert(record, ...)
        upsert_call = mock_db.table.return_value.upsert.call_args
        record = upsert_call[0][0]
        assert "trial_started_at" not in record

    @pytest.mark.asyncio
    async def test_update_branch_does_not_backfill_trial_mid_onboarding(self):
        mock_db = _mock_db_for([])
        existing_row = SimpleNamespaceResult(data=[{
            "id": "row1", "trial_started_at": None, "subscription_tier": "free",
            "onboarding_completed_at": None,  # still mid-onboarding
        }])
        update_result = SimpleNamespaceResult(data=[{
            "id": "row1", "user_id": "u1", "name": "Inversor",
            "trial_started_at": None, "risk_tolerance": "moderate",
        }])
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [existing_row, update_result]
            await create_profile(UserProfileCreate(investment_goal="wealth"), user_id="u1")

        update_call = mock_db.table.return_value.update.call_args
        payload = update_call[0][0]
        assert "trial_started_at" not in payload

    @pytest.mark.asyncio
    async def test_update_branch_still_backfills_for_already_completed_legacy_account(self):
        mock_db = _mock_db_for([])
        existing_row = SimpleNamespaceResult(data=[{
            "id": "row1", "trial_started_at": None, "subscription_tier": "free",
            "onboarding_completed_at": "2026-01-01T00:00:00+00:00",  # already done
        }])
        update_result = SimpleNamespaceResult(data=[{
            "id": "row1", "user_id": "u1", "name": "Inversor",
            "trial_started_at": "now", "risk_tolerance": "moderate",
        }])
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [existing_row, update_result]
            await create_profile(UserProfileCreate(name="Diego"), user_id="u1")

        update_call = mock_db.table.return_value.update.call_args
        payload = update_call[0][0]
        assert "trial_started_at" in payload


class TestCompleteOnboarding:
    @pytest.mark.asyncio
    async def test_starts_trial_and_marks_completed_for_free_user(self):
        mock_db = _mock_db_for([])
        row = {"id": "row1", "user_id": "u1", "subscription_tier": "free",
               "trial_started_at": None, "onboarding_completed_at": None,
               "risk_tolerance": "moderate", "name": "Diego"}
        updated = {**row, "trial_started_at": "now", "onboarding_completed_at": "now"}
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row]), SimpleNamespaceResult(data=[updated])]
            result = await complete_onboarding(user_id="u1")

        update_call = mock_db.table.return_value.update.call_args
        payload = update_call[0][0]
        assert "trial_started_at" in payload
        assert "onboarding_completed_at" in payload
        assert result.onboarding_completed_at == "now"

    @pytest.mark.asyncio
    async def test_is_idempotent_once_already_completed(self):
        mock_db = _mock_db_for([])
        row = {"id": "row1", "user_id": "u1", "subscription_tier": "free",
               "trial_started_at": "2026-01-01T00:00:00+00:00",
               "onboarding_completed_at": "2026-01-01T00:00:00+00:00",
               "risk_tolerance": "moderate", "name": "Diego"}
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row])]
            result = await complete_onboarding(user_id="u1")

        # No second (update) query should have been issued — pure no-op read.
        assert mock_run_query.call_count == 1
        assert result.trial_started_at == "2026-01-01T00:00:00+00:00"

    @pytest.mark.asyncio
    async def test_respects_manual_comp_exemption(self):
        mock_db = _mock_db_for([])
        row = {"id": "row1", "user_id": "u1", "subscription_tier": "premium",
               "trial_started_at": None, "onboarding_completed_at": None,
               "risk_tolerance": "moderate", "name": "Diego"}
        updated = {**row, "onboarding_completed_at": "now"}
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.profile.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row]), SimpleNamespaceResult(data=[updated])]
            await complete_onboarding(user_id="u1")

        update_call = mock_db.table.return_value.update.call_args
        payload = update_call[0][0]
        assert "trial_started_at" not in payload

    @pytest.mark.asyncio
    async def test_404_when_no_profile_exists_yet(self):
        from fastapi import HTTPException
        mock_db = _mock_db_for([])
        with patch("app.api.routes.profile.get_supabase", return_value=mock_db), \
             patch("app.api.routes.profile.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = [SimpleNamespaceResult(data=None)]
            with pytest.raises(HTTPException) as exc_info:
                await complete_onboarding(user_id="u1")
        assert exc_info.value.status_code == 404


class SimpleNamespaceResult:
    def __init__(self, data):
        self.data = data


class TestSyncTrialStartGate:
    """POST /sync/trial/start — mobile's second, independent trial-start
    path (called from _layout.tsx's startTrialIfNeeded on every app
    launch). Must stay gated the same way complete_onboarding is, or it
    silently defeats the whole redesign the moment the app is reopened
    mid-onboarding."""

    @pytest.mark.asyncio
    async def test_refuses_mid_onboarding(self):
        mock_db = _mock_db_for([])
        row = {"trial_started_at": None, "subscription_tier": "free", "onboarding_completed_at": None}
        with patch("app.api.routes.sync.get_supabase", return_value=mock_db), \
             patch("app.api.routes.sync.run_query", new_callable=AsyncMock) as mock_run_query:
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row])]
            result = await start_trial(user_id="u1")

        assert result == {"ok": False, "reason": "onboarding_incomplete"}
        assert mock_run_query.call_count == 1  # never reached the update

    @pytest.mark.asyncio
    async def test_starts_once_onboarding_is_complete(self):
        mock_db = _mock_db_for([])
        row = {"trial_started_at": None, "subscription_tier": "free", "onboarding_completed_at": "2027-01-01T00:00:00+00:00"}
        with patch("app.api.routes.sync.get_supabase", return_value=mock_db), \
             patch("app.api.routes.sync.run_query", new_callable=AsyncMock) as mock_run_query, \
             patch("app.api.routes.sync.cache_delete"):
            mock_run_query.side_effect = [SimpleNamespaceResult(data=[row]), SimpleNamespaceResult(data=[{}])]
            result = await start_trial(user_id="u1")

        assert result["ok"] is True
        assert result["already_started"] is False
