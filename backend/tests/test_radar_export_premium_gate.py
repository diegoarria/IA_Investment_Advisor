"""
Nuvos Radar Reports — export Premium-gate tests (2026-12-16).

Per test_watchlist_batch_scores.py's own documented convention, this
suite avoids a full FastAPI TestClient/HTTP round-trip (mocking
Supabase's fluent query builder end-to-end is avoided throughout this
codebase) and instead exercises `_require_premium` directly, mocking at
the `run_query` seam the same way test_radar_thesis_service.py mocks at
`get_fresh_supabase`.

Live-confirmed separately (via curl against the local dev backend,
2026-12-16): POST /api/radar/export/{ticker}/xlsx and
GET /api/radar/export/google/status both return 401 with zero auth
header — get_current_user_id (a FastAPI Depends on every export route)
rejects a logged-out caller before _require_premium ever runs, so
"no session" is covered by that existing, already-audited dependency,
not by anything new in this file.
"""
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from app.api.routes.radar_export import _require_premium


class _FakeResult:
    def __init__(self, data):
        self.data = data


def _mock_profile_row(row: dict | None):
    return patch(
        "app.api.routes.radar_export.run_query",
        new=AsyncMock(return_value=_FakeResult([row] if row else [])),
    )


class TestRequirePremium:
    async def test_premium_tier_passes(self):
        with _mock_profile_row({"subscription_tier": "premium", "trial_started_at": None, "streak_bonus_premium_until": None, "premium_until": None}):
            await _require_premium("user-1")  # must not raise

    async def test_pro_tier_passes(self):
        with _mock_profile_row({"subscription_tier": "pro", "trial_started_at": None, "streak_bonus_premium_until": None, "premium_until": None}):
            await _require_premium("user-1")

    async def test_free_tier_no_trial_rejected(self):
        with _mock_profile_row({"subscription_tier": "free", "trial_started_at": None, "streak_bonus_premium_until": None, "premium_until": None}):
            with pytest.raises(HTTPException) as exc:
                await _require_premium("user-1")
            assert exc.value.status_code == 403
            assert exc.value.detail["code"] == "premium_required"

    async def test_expired_trial_rejected(self):
        from datetime import datetime, timedelta, timezone
        expired = (datetime.now(timezone.utc) - timedelta(days=999)).isoformat()
        with _mock_profile_row({"subscription_tier": "free", "trial_started_at": expired, "streak_bonus_premium_until": None, "premium_until": None}):
            with pytest.raises(HTTPException) as exc:
                await _require_premium("user-1")
            assert exc.value.status_code == 403

    async def test_mid_trial_passes(self):
        from datetime import datetime, timedelta, timezone
        mid_trial = (datetime.now(timezone.utc) - timedelta(days=5)).isoformat()
        with _mock_profile_row({"subscription_tier": "free", "trial_started_at": mid_trial, "streak_bonus_premium_until": None, "premium_until": None}):
            await _require_premium("user-1")

    async def test_canceled_subscription_past_premium_until_rejected(self):
        from datetime import datetime, timedelta, timezone
        past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        # tier still says "premium" in the row (webhook hasn't flipped it
        # back to free yet) but premium_until already elapsed — must still
        # reject, the same guarantee admin.py's own premium_until check relies on.
        with _mock_profile_row({"subscription_tier": "premium", "trial_started_at": None, "streak_bonus_premium_until": None, "premium_until": past}):
            with pytest.raises(HTTPException) as exc:
                await _require_premium("user-1")
            assert exc.value.status_code == 403

    async def test_no_profile_row_rejected_fails_closed(self):
        # Unlike chat.py's _is_premium (fails OPEN on missing profile),
        # export must fail CLOSED — a user we can't positively confirm
        # as Premium never gets a paid export.
        with _mock_profile_row(None):
            with pytest.raises(HTTPException) as exc:
                await _require_premium("user-1")
            assert exc.value.status_code == 403

    async def test_db_read_error_rejected_fails_closed(self):
        with patch("app.api.routes.radar_export.run_query", new=AsyncMock(side_effect=RuntimeError("db down"))):
            with pytest.raises(HTTPException) as exc:
                await _require_premium("user-1")
            assert exc.value.status_code == 403

    async def test_streak_bonus_only_passes(self):
        from datetime import datetime, timedelta, timezone
        bonus_until = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()
        with _mock_profile_row({"subscription_tier": "free", "trial_started_at": None, "streak_bonus_premium_until": bonus_until, "premium_until": None}):
            await _require_premium("user-1")
