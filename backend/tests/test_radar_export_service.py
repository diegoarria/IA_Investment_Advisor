"""
Nuvos Radar Reports — shared export data model tests (2026-12-16).

Mocks the two real data calls (`_company_diagnostic_result`,
`get_published_qualitative_content`) rather than hitting Supabase/live
diagnostics, so these run fast and offline — the shapes mocked here were
confirmed against a real local-backend call for AAPL/GOOG/GOOGL during
development (see this session's manual verification), not guessed.
"""
from unittest.mock import AsyncMock, patch

import pytest

from app.services.radar_export_service import build_radar_export_model

_DIAG_BASE = {
    "ticker": "AAPL",
    "companyName": "Apple Inc.",
    "sector": "Technology",
    "exchange": "NASDAQ",
    "score": 66,
    "scoreLabel": "Buen Negocio, Cara",
    "pillarScores": {"trust": 75, "value": 29, "quality": 84, "simplicity": 78},
    "oneLinerPitch": "Apple Inc. (AAPL) — test pitch.",
    "valuation": {"currentPrice": 327.68, "baseFairValue": 271.5, "classification": {"category": "stalwart"}},
    "financialHealth": {"roic": "53.6%"},
    "financialTrends": {"years": ["2024", "2025"], "revenue": [1, 2]},
    "badges": ["Zero Debt"],
    "competitorComparison": {},
    "sectorComparison": {},
    "revenueBreakdown": [],
    "dataAvailability": None,
    "valuationAsOf": "2026-11-10T00:00:00Z",
    "_valuation_computed_at": "2026-11-10T00:00:00Z",
    "locked": False,
    "investmentThesis": None,
    "noiseVsReality": None,
    "actionPlan": None,
}

_EDITORIAL_BASE = {
    "business_model_summary": "Apple vende hardware y servicios.",
    "sells_summary": "iPhone, Mac, servicios.",
    "customers_summary": "Consumidores globales.",
    "moat_summary": "Marca fuerte y ecosistema.",
    "moat": [{"type": "brand", "explanation": "Marca", "source_name": "10-K"}],
    "risks": [{"category": "regulatory", "explanation": "DMA en la UE", "source_name": "10-K"}],
    "leadership": {"ceo": {"name": "Tim Cook", "since": "2011"}, "decisions": [], "watch": []},
    "industry": {
        "competitors": [{"segment": "Smartphones", "rivals": ["Samsung"], "source_name": "10-K", "confidence": "alta"}],
        "market_share": [{"segment": "Smartphones", "scope": "Global", "rows": [{"name": "Apple", "percentage": 20.0}], "source_name": "Counterpoint"}],
        "market_growth": {"findings": [{"label": "iPhone growth", "finding": "+21%"}]},
    },
}


def _mock_calls(diag: dict | None = None, editorial: dict | None = None):
    diag_patch = patch(
        "app.api.routes.screener._company_diagnostic_result",
        new=AsyncMock(return_value=diag if diag is not None else dict(_DIAG_BASE)),
    )
    editorial_patch = patch(
        "app.services.qualitative_content_service.get_published_qualitative_content",
        new=AsyncMock(return_value=editorial),
    )
    return diag_patch, editorial_patch


class TestBuildRadarExportModel:
    async def test_full_model_all_sections_available(self):
        diag_p, ed_p = _mock_calls(editorial=dict(_EDITORIAL_BASE))
        with diag_p, ed_p:
            model = await build_radar_export_model("AAPL", "es", None, use_ai=False, thesis=None)
        for name in ("resumen", "negocio", "industria", "riesgos", "liderazgo", "finanzas", "valuacion", "fuentes_metodologia"):
            assert model["sections"][name]["available"] is True, name
        assert model["sections"]["tesis"]["available"] is False

    async def test_missing_editorial_never_fabricates_zero_or_empty(self):
        diag_p, ed_p = _mock_calls(editorial=None)
        with diag_p, ed_p:
            model = await build_radar_export_model("AAPL", "es", None, use_ai=False, thesis=None)
        negocio = model["sections"]["negocio"]
        assert negocio["available"] is False
        assert negocio["note"]  # honest explanation, not blank
        assert negocio.get("business_model_summary") is None  # never "" or 0
        industria = model["sections"]["industria"]
        assert industria["available"] is False
        riesgos = model["sections"]["riesgos"]
        assert riesgos["available"] is False
        liderazgo = model["sections"]["liderazgo"]
        assert liderazgo["available"] is False

    async def test_thesis_only_included_when_explicitly_passed(self):
        diag_p, ed_p = _mock_calls(editorial=dict(_EDITORIAL_BASE))
        with diag_p, ed_p:
            without = await build_radar_export_model("AAPL", "es", None, use_ai=False, thesis=None)
            with_thesis = await build_radar_export_model("AAPL", "es", None, use_ai=False, thesis={"summary": "Mi tesis"})
        assert without["sections"]["tesis"]["available"] is False
        assert with_thesis["sections"]["tesis"]["available"] is True
        assert with_thesis["sections"]["tesis"]["summary"] == "Mi tesis"

    async def test_goog_aliases_editorial_to_googl_but_keeps_own_financials(self):
        goog_diag = dict(_DIAG_BASE, ticker="GOOG", companyName="Alphabet Inc. (Class C)")
        goog_diag["valuation"] = dict(goog_diag["valuation"], currentPrice=258.92)

        async def fake_diag(ticker, lang, user_id, use_ai=False):
            return goog_diag if ticker == "GOOG" else dict(_DIAG_BASE)

        with patch("app.api.routes.screener._company_diagnostic_result", new=AsyncMock(side_effect=fake_diag)), \
             patch("app.services.qualitative_content_service.get_published_qualitative_content", new=AsyncMock(return_value=dict(_EDITORIAL_BASE))) as ed_mock:
            model = await build_radar_export_model("GOOG", "es", None, use_ai=False, thesis=None)
        # editorial fetch must have been called with GOOGL, not GOOG
        ed_mock.assert_awaited_once_with("GOOGL")
        assert model["ticker"] == "GOOG"
        assert model["sections"]["valuacion"]["current_price"] == 258.92
        assert model["sections"]["negocio"]["business_model_summary"] == _EDITORIAL_BASE["business_model_summary"]

    async def test_googl_itself_is_never_aliased(self):
        _, _ = None, None
        with patch("app.api.routes.screener._company_diagnostic_result", new=AsyncMock(return_value=dict(_DIAG_BASE, ticker="GOOGL"))), \
             patch("app.services.qualitative_content_service.get_published_qualitative_content", new=AsyncMock(return_value=dict(_EDITORIAL_BASE))) as ed_mock:
            await build_radar_export_model("GOOGL", "es", None, use_ai=False, thesis=None)
        ed_mock.assert_awaited_once_with("GOOGL")

    async def test_section_array_summary_shape_flattens_to_plain_text(self):
        """Migration 142 (2027-01) re-typed the 4 summary columns to
        JSONB so they can hold `[{heading, paragraphs}]` instead of a
        flat string — exports must keep rendering plain text either way."""
        sectioned = dict(_EDITORIAL_BASE, business_model_summary=[
            {"heading": "Hardware", "paragraphs": ["Vende iPhone y Mac.", "También Watch."]},
            {"heading": "Servicios", "paragraphs": ["App Store e iCloud."]},
        ])
        diag_p, ed_p = _mock_calls(editorial=sectioned)
        with diag_p, ed_p:
            model = await build_radar_export_model("AAPL", "es", None, use_ai=False, thesis=None)
        summary = model["sections"]["negocio"]["business_model_summary"]
        assert isinstance(summary, str)
        assert "Hardware" in summary and "Vende iPhone y Mac." in summary
        assert "Servicios" in summary and "App Store e iCloud." in summary

    async def test_legacy_string_summary_shape_is_unaffected(self):
        diag_p, ed_p = _mock_calls(editorial=dict(_EDITORIAL_BASE))
        with diag_p, ed_p:
            model = await build_radar_export_model("AAPL", "es", None, use_ai=False, thesis=None)
        assert model["sections"]["negocio"]["business_model_summary"] == _EDITORIAL_BASE["business_model_summary"]
