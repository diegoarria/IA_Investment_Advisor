"""
Tests — app.services.research.thesis_vs_reality_service (Fase 3,
Financial Intelligence Graph). See docs/NUVOS_FINANCIAL_INTELLIGENCE_
GRAPH_FASE3.md.

Same mocking convention as test_research_thesis_tracker.py (this module's
own direct neighbor — both use local `from app.core.database import ...`
inside each function): `unittest.mock.patch` on the fully-qualified
attribute, `pytest.mark.asyncio`, never a hand-rolled fake query builder
for the parts that only ever need `run_query` to return a fixed result.
"""
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.services.research.thesis_vs_reality_service import (
    compute_quantitative_diff,
    compute_risks_diff,
    compute_thesis_vs_reality,
)

_HISTORICAL_VALUATION = {
    "intrinsic_value_usd": 180.0, "currency": "USD", "methodology": "gqv_dual_track",
    "model_version": "v10", "computed_at": "2026-08-01T00:00:00Z", "validation_status": "valid",
    "assumptions": {"discount_rate_pct": 8.2, "bear": 150.0, "bull": 210.0, "dual_track": {"blended_fair_value": 180.0}},
}
_CURRENT_VALUATION = {
    "intrinsic_value_usd": 195.0, "currency": "USD", "methodology": "gqv_dual_track",
    "model_version": "v10", "computed_at": "2026-12-10T00:00:00Z", "validation_status": "valid",
    "assumptions": {"discount_rate_pct": 7.9, "bear": 160.0, "bull": 225.0, "dual_track": {"blended_fair_value": 195.0}},
}


class TestComputeQuantitativeDiff:
    @pytest.mark.asyncio
    async def test_no_historical_row_is_explicit_not_available(self):
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.return_value = SimpleNamespace(data=[])
            result = await compute_quantitative_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result == {"available": False, "reason": "no_historical_valuation"}

    @pytest.mark.asyncio
    async def test_no_current_row_is_explicit_not_available(self):
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.side_effect = [
                SimpleNamespace(data=[_HISTORICAL_VALUATION]),
                SimpleNamespace(data=[]),
            ]
            result = await compute_quantitative_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result == {"available": False, "reason": "no_current_valuation"}

    @pytest.mark.asyncio
    async def test_real_diff_with_both_rows_present(self):
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.side_effect = [
                SimpleNamespace(data=[_HISTORICAL_VALUATION]),
                SimpleNamespace(data=[_CURRENT_VALUATION]),
            ]
            result = await compute_quantitative_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result["available"] is True
        assert result["model_version_matches"] is True
        assert result["historical"]["intrinsic_value_usd"] == 180.0
        assert result["current"]["intrinsic_value_usd"] == 195.0
        assert result["historical"]["discount_rate_pct"] == 8.2
        assert result["current"]["bull"] == 225.0

    @pytest.mark.asyncio
    async def test_flags_model_version_mismatch_instead_of_hiding_it(self):
        historical = {**_HISTORICAL_VALUATION, "model_version": "v9"}
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.side_effect = [
                SimpleNamespace(data=[historical]),
                SimpleNamespace(data=[_CURRENT_VALUATION]),
            ]
            result = await compute_quantitative_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result["available"] is True
        assert result["model_version_matches"] is False


_RISK_REGULATION = {"category": "regulacion", "explanation": "Litigios antimonopolio activos."}
_RISK_COMPETITION = {"category": "competencia", "explanation": "Nuevo entrante regional."}
_RISK_TECH = {"category": "tecnologia_disrupcion", "explanation": "IA conversacional podría desplazar búsqueda."}


class TestComputeRisksDiff:
    @pytest.mark.asyncio
    async def test_no_published_content_at_all_is_not_available(self):
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.return_value = SimpleNamespace(data=[])
            result = await compute_risks_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result == {"available": False, "reason": "no_published_content"}

    @pytest.mark.asyncio
    async def test_no_historical_published_content_is_not_available(self):
        current = {"version": 3, "risks": [_RISK_REGULATION], "published_at": "2026-12-01T00:00:00Z"}
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.side_effect = [
                SimpleNamespace(data=[current]),
                SimpleNamespace(data=[]),
            ]
            result = await compute_risks_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result == {"available": False, "reason": "no_historical_published_content"}

    @pytest.mark.asyncio
    async def test_real_diff_added_and_removed_risks(self):
        historical = {"version": 1, "risks": [_RISK_REGULATION, _RISK_TECH], "published_at": "2026-07-01T00:00:00Z"}
        current = {"version": 3, "risks": [_RISK_REGULATION, _RISK_COMPETITION], "published_at": "2026-12-01T00:00:00Z"}
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.side_effect = [
                SimpleNamespace(data=[current]),
                SimpleNamespace(data=[historical]),
            ]
            result = await compute_risks_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result["available"] is True
        assert result["as_of_version"] == 1
        assert result["current_version"] == 3
        assert result["added"] == [_RISK_COMPETITION]
        assert result["removed"] == [_RISK_TECH]

    @pytest.mark.asyncio
    async def test_identical_risks_produce_empty_diff(self):
        row = {"version": 2, "risks": [_RISK_REGULATION], "published_at": "2026-09-01T00:00:00Z"}
        with patch("app.core.database.get_supabase", return_value=MagicMock()), \
             patch("app.core.database.run_query", new_callable=AsyncMock) as mock_run:
            mock_run.side_effect = [SimpleNamespace(data=[row]), SimpleNamespace(data=[row])]
            result = await compute_risks_diff("AAPL", "2026-08-01T00:00:00Z")
        assert result["added"] == []
        assert result["removed"] == []


class TestComputeThesisVsReality:
    @pytest.mark.asyncio
    async def test_no_current_thesis_returns_none(self):
        with patch("app.services.research.thesis_engine.get_user_current_thesis", new_callable=AsyncMock) as mock_prior:
            mock_prior.return_value = None
            result = await compute_thesis_vs_reality("user1", "AAPL", "Apple")
        assert result is None

    @pytest.mark.asyncio
    async def test_combines_three_bands_without_fusing_them(self):
        no_signal_review = SimpleNamespace(has_any_signal=False)
        with patch("app.services.research.thesis_engine.get_user_current_thesis", new_callable=AsyncMock) as mock_prior, \
             patch("app.services.research.thesis_vs_reality_service.compute_quantitative_diff", new_callable=AsyncMock) as mock_quant, \
             patch("app.services.research.thesis_vs_reality_service.compute_risks_diff", new_callable=AsyncMock) as mock_risks, \
             patch("app.services.research.thesis_tracker.compute_thesis_review", new_callable=AsyncMock) as mock_review:
            mock_prior.return_value = {"created_at": "2026-08-01T00:00:00Z"}
            mock_quant.return_value = {"available": True, "historical": {}, "current": {}}
            mock_risks.return_value = {"available": False, "reason": "no_published_content"}
            mock_review.return_value = no_signal_review

            result = await compute_thesis_vs_reality("user1", "AAPL", "Apple")

        assert result["ticker"] == "AAPL"
        assert result["thesis_created_at"] == "2026-08-01T00:00:00Z"
        # Three separate top-level keys — never a single merged score.
        assert set(result.keys()) == {"ticker", "thesis_created_at", "quantitative", "risks", "qualitative"}
        assert result["quantitative"]["available"] is True
        assert result["risks"]["available"] is False
        assert result["qualitative"] == {"available": False, "reason": "no_signal"}

    @pytest.mark.asyncio
    async def test_qualitative_band_never_versions_the_thesis(self):
        """compute_thesis_vs_reality must call the PURE compute_thesis_review,
        never compute_and_save_thesis_review — opening this view must never
        create a new thesis version as a side effect."""
        with patch("app.services.research.thesis_engine.get_user_current_thesis", new_callable=AsyncMock) as mock_prior, \
             patch("app.services.research.thesis_vs_reality_service.compute_quantitative_diff", new_callable=AsyncMock) as mock_quant, \
             patch("app.services.research.thesis_vs_reality_service.compute_risks_diff", new_callable=AsyncMock) as mock_risks, \
             patch("app.services.research.thesis_engine.create_thesis_version", new_callable=AsyncMock) as mock_create, \
             patch("app.services.research.thesis_tracker.compute_thesis_review", new_callable=AsyncMock) as mock_review:
            mock_prior.return_value = {"created_at": "2026-08-01T00:00:00Z"}
            mock_quant.return_value = {"available": False, "reason": "no_historical_valuation"}
            mock_risks.return_value = {"available": False, "reason": "no_published_content"}
            mock_review.return_value = SimpleNamespace(has_any_signal=False)

            await compute_thesis_vs_reality("user1", "AAPL", "Apple")

        mock_review.assert_called_once()
        mock_create.assert_not_called()

    @pytest.mark.asyncio
    async def test_qualitative_band_present_when_review_has_signal(self):
        from app.services.research.claim_schema import EvidenceTaggedClaim

        review = SimpleNamespace(
            has_any_signal=True,
            what_changed="El margen cayó.",
            thesis_change_explanation="Presión competitiva real.",
            confirmed_variables=[EvidenceTaggedClaim(text="x", kind="inference", source="s", confidence="medium")],
            broken_variables=[], still_valid_risks=[], invalidated_risks=[], new_risks=[],
        )
        with patch("app.services.research.thesis_engine.get_user_current_thesis", new_callable=AsyncMock) as mock_prior, \
             patch("app.services.research.thesis_vs_reality_service.compute_quantitative_diff", new_callable=AsyncMock) as mock_quant, \
             patch("app.services.research.thesis_vs_reality_service.compute_risks_diff", new_callable=AsyncMock) as mock_risks, \
             patch("app.services.research.thesis_tracker.compute_thesis_review", new_callable=AsyncMock) as mock_review:
            mock_prior.return_value = {"created_at": "2026-08-01T00:00:00Z"}
            mock_quant.return_value = {"available": False, "reason": "no_historical_valuation"}
            mock_risks.return_value = {"available": False, "reason": "no_published_content"}
            mock_review.return_value = review

            result = await compute_thesis_vs_reality("user1", "AAPL", "Apple")

        assert result["qualitative"]["available"] is True
        assert result["qualitative"]["what_changed"] == "El margen cayó."
        assert len(result["qualitative"]["confirmed_variables"]) == 1
