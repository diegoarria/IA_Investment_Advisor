"""
Nuvos Radar Reports — xlsx/pptx generator file-integrity tests
(2026-12-16). Pure formatting layer tests: feed a synthetic model (both
a "fully available" and a "mostly unavailable" variant) directly, never
touching Supabase/live diagnostics, and assert the output is a real,
re-openable workbook/deck with the expected structure.
"""
import io

from openpyxl import load_workbook
from pptx import Presentation

from app.services.radar_export_pptx import build_radar_export_pptx
from app.services.radar_export_xlsx import build_radar_export_xlsx

_FULL_MODEL = {
    "schema_version": 1,
    "ticker": "AAPL",
    "company_name": "Apple Inc.",
    "sector": "Technology",
    "exchange": "NASDAQ",
    "lang": "es",
    "generated_at": "2026-12-16T00:00:00Z",
    "sections": {
        "resumen": {"available": True, "note": None, "one_liner_pitch": "Pitch.", "score": 66, "score_label": "Buena", "sector": "Technology", "exchange": "NASDAQ", "locked": False, "investment_thesis": None, "noise_vs_reality": None, "action_plan": None},
        "negocio": {"available": True, "note": None, "business_model_summary": "Vende hardware.", "sells_summary": "iPhone.", "customers_summary": "Consumidores.", "moat_summary": "Marca.", "moat": [{"type": "brand", "explanation": "Marca fuerte", "evidence": "Evidencia", "weakening_factors": None, "confidence": "alta", "source_name": "10-K"}], "revenue_breakdown": []},
        "industria": {"available": True, "note": None, "competitors": [{"segment": "Smartphones", "rivals": ["Samsung"], "note": None, "source_name": "10-K", "confidence": "alta"}], "market_share": [{"segment": "Smartphones", "scope": "Global", "rows": [{"name": "Apple", "percentage": 20.0}], "source_name": "Counterpoint", "confidence": "alta"}], "growth_findings": [{"label": "iPhone", "finding": "+21%"}], "industry_shifts": [], "competitive_strength": []},
        "riesgos": {"available": True, "note": None, "rows": [{"category": "regulatory", "explanation": "DMA", "evidence": "Multa", "watch_indicator": "Apelaciones", "uncertainty": "Incierto", "confidence": "media", "source_name": "MacRumors"}]},
        "liderazgo": {"available": True, "note": None, "ceo": {"name": "Tim Cook", "role_explanation": "CEO", "since": "2011", "source_name": "10-K", "confidence": "alta"}, "capital_allocation": None, "decisions": [{"decision": "Buyback", "outcome": "Liquidez alta", "uncertainty": None, "source_name": "10-K"}], "incentive_alignment": None, "watch": ["Próxima circular de poder"]},
        "tesis": {"available": False, "note": "Usa el wizard antes de exportar."},
        "finanzas": {"available": True, "note": None, "score": 66, "score_label": "Buena", "pillar_scores": {"trust": 75}, "financial_health": {"roic": "53.6%"}, "financial_trends": {"years": ["2024", "2025"], "revenue": [1, 2], "netIncome": [1, 2], "netMargin": [1, 2], "operatingMargin": [1, 2], "operatingCashFlow": [1, 2], "fcfReported": [1, 2], "capex": [1, 2]}, "badges": ["Zero Debt"], "competitor_comparison": {}, "sector_comparison": {}},
        "valuacion": {"available": True, "note": None, "current_price": 327.68, "base_fair_value": 271.5, "conservative": 103.49, "optimistic": 334.45, "margin_of_safety_pct": -20.7, "upside_potential_pct": -22.2, "classification": {"category": "stalwart", "reason": "Reason"}, "analyst_target": {"target_mean": 341.94}, "pe_current": 36.5, "pe_forward": 33.1, "pe_historical_avg": None, "pe_normalized": 50.8, "ev_fcf": 37.0, "validation_status": "valid", "review_reason": None},
        "fuentes_metodologia": {"available": True, "note": None, "valuation_as_of": "2026-11-10T00:00:00Z", "validation_status": "valid", "review_reason": None, "data_availability": None, "editorial_sources": ["10-K"], "methodology_note": "Metodología de prueba."},
    },
}

_EMPTY_MODEL = {
    "schema_version": 1, "ticker": "ZZZZ", "company_name": None, "sector": None, "exchange": None,
    "lang": "es", "generated_at": "2026-12-16T00:00:00Z",
    "sections": {
        name: {"available": False, "note": f"{name} no disponible."}
        for name in ("resumen", "negocio", "industria", "riesgos", "liderazgo", "tesis", "finanzas", "valuacion")
    } | {"fuentes_metodologia": {"available": True, "note": None, "valuation_as_of": None, "validation_status": None, "review_reason": None, "data_availability": None, "editorial_sources": [], "methodology_note": "Metodología de prueba."}},
}

_EXPECTED_SHEETS = [
    "Resumen ejecutivo", "Modelo de negocio", "Industria", "Riesgos", "Liderazgo",
    "Tesis de inversión", "Finanzas", "Valuación", "Fuentes y metodología",
]


class TestXlsxGenerator:
    def test_produces_valid_openable_workbook_with_9_sheets(self):
        data = build_radar_export_xlsx(_FULL_MODEL)
        wb = load_workbook(io.BytesIO(data))
        assert wb.sheetnames == _EXPECTED_SHEETS

    def test_real_values_present_not_fabricated(self):
        data = build_radar_export_xlsx(_FULL_MODEL)
        wb = load_workbook(io.BytesIO(data))
        ws = wb["Valuación"]
        rows = {row[0]: row[1] for row in ws.iter_rows(values_only=True) if row[0] and row[1] is not None}
        assert rows.get("Precio actual") == 327.68
        assert rows.get("Valor justo base") == 271.5

    def test_unavailable_sections_show_honest_note_not_blank_or_zero(self):
        data = build_radar_export_xlsx(_EMPTY_MODEL)
        wb = load_workbook(io.BytesIO(data))
        ws = wb["Modelo de negocio"]
        note_cell = ws["A3"].value
        assert note_cell == "negocio no disponible."
        # never a stray 0 in place of a missing section
        for row in ws.iter_rows(values_only=True):
            for cell in row:
                assert cell != 0


class TestPptxGenerator:
    def test_produces_valid_openable_deck_with_10_to_12_slides(self):
        data = build_radar_export_pptx(_FULL_MODEL)
        prs = Presentation(io.BytesIO(data))
        assert 10 <= len(prs.slides) <= 12

    def test_title_slide_uses_real_company_data(self):
        data = build_radar_export_pptx(_FULL_MODEL)
        prs = Presentation(io.BytesIO(data))
        first_slide_text = " ".join(
            shape.text_frame.text for shape in prs.slides[0].shapes if shape.has_text_frame
        )
        assert "Apple Inc." in first_slide_text
        assert "AAPL" in first_slide_text

    def test_unavailable_sections_render_note_not_crash(self):
        data = build_radar_export_pptx(_EMPTY_MODEL)
        prs = Presentation(io.BytesIO(data))
        assert len(prs.slides) >= 10
