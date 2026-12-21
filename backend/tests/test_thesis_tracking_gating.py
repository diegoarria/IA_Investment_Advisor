"""
Regression test — Diego's Aug 16 Free/Premium spec, §8: Thesis Tracker
(`POST /research-engine/company/{ticker}/thesis/review`) is 100% Premium.
Previously ungated entirely (the file's own docstring said gating was
"left for later, not invented here").
"""
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from app.api.routes.research_engine import review_thesis_route, thesis_vs_reality_route


class TestThesisReviewGating:
    @pytest.mark.asyncio
    async def test_free_user_gets_402_never_reaches_the_real_compute(self):
        with patch("app.api.routes.chat._get_user_profile", new_callable=AsyncMock, return_value=object()), \
             patch("app.api.routes.chat._is_premium", return_value=False), \
             patch("app.services.research.thesis_tracker.compute_and_save_thesis_review", new_callable=AsyncMock) as mock_compute:
            with pytest.raises(HTTPException) as exc_info:
                await review_thesis_route(ticker="AAPL", user_id="free_user")

        assert exc_info.value.status_code == 402
        mock_compute.assert_not_called()

    @pytest.mark.asyncio
    async def test_premium_user_reaches_the_real_compute(self):
        from types import SimpleNamespace

        fake_data = {"company_name": "Apple", "sector": "Technology", "dcf": {}}
        fake_result = SimpleNamespace(
            has_any_signal=True, what_changed=["x"], thesis_change_explanation="y", new_thesis_version={"id": "v2"},
        )
        with patch("app.api.routes.chat._get_user_profile", new_callable=AsyncMock, return_value=object()), \
             patch("app.api.routes.chat._is_premium", return_value=True), \
             patch("app.services.fundamental_analysis_service.get_fundamental_analysis", return_value=fake_data), \
             patch("app.api.routes.screener.UNIVERSE", [{"ticker": "AAPL", "industry": "Consumer Electronics"}]), \
             patch("app.services.research.thesis_tracker.compute_and_save_thesis_review", new_callable=AsyncMock, return_value=fake_result) as mock_compute:
            result = await review_thesis_route(ticker="AAPL", user_id="premium_user")

        mock_compute.assert_called_once()
        assert result["new_thesis_version"] == {"id": "v2"}


class TestThesisVsRealityGating:
    """Fase 3's new read-only view reuses the same Premium gate (Diego's
    spec §8 treats all of "Seguimiento de Tesis" as one Premium feature,
    not just the versioning action)."""

    @pytest.mark.asyncio
    async def test_free_user_gets_402_never_reaches_the_real_compute(self):
        with patch("app.api.routes.chat._get_user_profile", new_callable=AsyncMock, return_value=object()), \
             patch("app.api.routes.chat._is_premium", return_value=False), \
             patch("app.services.research.thesis_vs_reality_service.compute_thesis_vs_reality", new_callable=AsyncMock) as mock_compute:
            with pytest.raises(HTTPException) as exc_info:
                await thesis_vs_reality_route(ticker="AAPL", user_id="free_user")

        assert exc_info.value.status_code == 402
        mock_compute.assert_not_called()

    @pytest.mark.asyncio
    async def test_premium_user_with_no_thesis_gets_404(self):
        fake_data = {"company_name": "Apple"}
        with patch("app.api.routes.chat._get_user_profile", new_callable=AsyncMock, return_value=object()), \
             patch("app.api.routes.chat._is_premium", return_value=True), \
             patch("app.services.fundamental_analysis_service.get_fundamental_analysis", return_value=fake_data), \
             patch("app.services.research.thesis_vs_reality_service.compute_thesis_vs_reality", new_callable=AsyncMock, return_value=None):
            with pytest.raises(HTTPException) as exc_info:
                await thesis_vs_reality_route(ticker="AAPL", user_id="premium_user")

        assert exc_info.value.status_code == 404

    @pytest.mark.asyncio
    async def test_premium_user_reaches_the_real_compute(self):
        fake_data = {"company_name": "Apple"}
        fake_result = {
            "ticker": "AAPL", "thesis_created_at": "2026-08-01T00:00:00Z",
            "quantitative": {"available": False, "reason": "no_historical_valuation"},
            "risks": {"available": False, "reason": "no_published_content"},
            "qualitative": {"available": False, "reason": "no_signal"},
        }
        with patch("app.api.routes.chat._get_user_profile", new_callable=AsyncMock, return_value=object()), \
             patch("app.api.routes.chat._is_premium", return_value=True), \
             patch("app.services.fundamental_analysis_service.get_fundamental_analysis", return_value=fake_data), \
             patch("app.services.research.thesis_vs_reality_service.compute_thesis_vs_reality", new_callable=AsyncMock, return_value=fake_result) as mock_compute:
            result = await thesis_vs_reality_route(ticker="AAPL", user_id="premium_user")

        mock_compute.assert_called_once()
        assert result == fake_result
        # Three bands, never fused into one score.
        assert set(result.keys()) == {"ticker", "thesis_created_at", "quantitative", "risks", "qualitative"}
