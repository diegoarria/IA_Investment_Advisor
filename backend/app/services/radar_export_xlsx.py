"""Nuvos Radar Reports — Excel (.xlsx) generator (2026-12-16).

Pure presentation layer: consumes the shared, already-built export model
from radar_export_service.build_radar_export_model and lays it out across
9 sheets. No financial calculation, no editorial rewriting, no data
fetching happens here — only formatting of a dict this module did not
build. Any section the model marks `available: False` renders its honest
Spanish `note` instead of blank cells or zeros.
"""
from __future__ import annotations

import io
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

_GREEN = "16A34A"
_DARK = "020C06"
_NA = "No disponible"


def _header_fill() -> PatternFill:
    return PatternFill(start_color=_GREEN, end_color=_GREEN, fill_type="solid")


def _title(ws: Worksheet, text: str) -> None:
    ws["A1"] = text
    ws["A1"].font = Font(bold=True, size=16, color=_DARK)
    ws.row_dimensions[1].height = 28


def _unavailable_note(ws: Worksheet, row: int, note: str | None) -> None:
    ws.cell(row=row, column=1, value=note or "Esta sección aún no está disponible para este instrumento.")
    ws.cell(row=row, column=1).font = Font(italic=True, color="666666")
    ws.column_dimensions["A"].width = 100


def _kv_rows(ws: Worksheet, start_row: int, pairs: list[tuple[str, Any]]) -> int:
    row = start_row
    for label, value in pairs:
        ws.cell(row=row, column=1, value=label).font = Font(bold=True)
        ws.cell(row=row, column=2, value=value if value not in (None, "") else _NA)
        row += 1
    return row


def _table_header(ws: Worksheet, row: int, headers: list[str]) -> None:
    for i, h in enumerate(headers, start=1):
        c = ws.cell(row=row, column=i, value=h)
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = _header_fill()


def _autosize(ws: Worksheet, widths: dict[str, int]) -> None:
    for col, width in widths.items():
        ws.column_dimensions[col].width = width


def _sheet_resumen(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["resumen"]
    _title(ws, f"{model.get('company_name') or model['ticker']} ({model['ticker']}) — Resumen ejecutivo")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = _kv_rows(ws, 3, [
        ("Pitch de una línea", sec.get("one_liner_pitch")),
        ("Puntaje Nuvos", sec.get("score")),
        ("Clasificación", sec.get("score_label")),
        ("Sector", sec.get("sector")),
        ("Bolsa", sec.get("exchange")),
        ("Generado", model.get("generated_at")),
    ])
    if sec.get("investment_thesis"):
        ws.cell(row=row + 1, column=1, value="Tesis de inversión (IA, Premium)").font = Font(bold=True)
        ws.cell(row=row + 2, column=1, value=str(sec.get("investment_thesis")))
    _autosize(ws, {"A": 30, "B": 90})


def _sheet_negocio(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["negocio"]
    _title(ws, "Modelo de negocio")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = 3
    for label, key in [
        ("Resumen del modelo de negocio", "business_model_summary"),
        ("Qué vende", "sells_summary"),
        ("Quiénes son sus clientes", "customers_summary"),
        ("Resumen del moat (ventaja competitiva)", "moat_summary"),
    ]:
        ws.cell(row=row, column=1, value=label).font = Font(bold=True)
        ws.cell(row=row + 1, column=1, value=sec.get(key) or _NA).alignment = Alignment(wrap_text=True, vertical="top")
        row += 3

    moat = sec.get("moat") or []
    if moat:
        row += 1
        ws.cell(row=row, column=1, value="Detalle del moat").font = Font(bold=True, size=13)
        row += 1
        _table_header(ws, row, ["Tipo", "Explicación", "Evidencia", "Qué lo debilitaría", "Confianza", "Fuente"])
        row += 1
        for m in moat:
            ws.cell(row=row, column=1, value=m.get("type") or _NA)
            ws.cell(row=row, column=2, value=m.get("explanation") or _NA)
            ws.cell(row=row, column=3, value=m.get("evidence") or _NA)
            ws.cell(row=row, column=4, value=m.get("weakening_factors") or _NA)
            ws.cell(row=row, column=5, value=m.get("confidence") or _NA)
            ws.cell(row=row, column=6, value=m.get("source_name") or _NA)
            row += 1
    _autosize(ws, {"A": 35, "B": 60, "C": 50, "D": 45, "E": 12, "F": 45})


def _sheet_industria(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["industria"]
    _title(ws, "Industria")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = 3
    competitors = sec.get("competitors") or []
    if competitors:
        ws.cell(row=row, column=1, value="Competidores por segmento").font = Font(bold=True, size=13)
        row += 1
        _table_header(ws, row, ["Segmento", "Rivales", "Nota", "Confianza", "Fuente"])
        row += 1
        for c in competitors:
            ws.cell(row=row, column=1, value=c.get("segment") or _NA)
            ws.cell(row=row, column=2, value=", ".join(c.get("rivals") or []) or _NA)
            ws.cell(row=row, column=3, value=c.get("note") or _NA)
            ws.cell(row=row, column=4, value=c.get("confidence") or _NA)
            ws.cell(row=row, column=5, value=c.get("source_name") or _NA)
            row += 1
        row += 1

    market_share = sec.get("market_share") or []
    if market_share:
        ws.cell(row=row, column=1, value="Participación de mercado").font = Font(bold=True, size=13)
        row += 1
        for m in market_share:
            ws.cell(row=row, column=1, value=f"{m.get('segment') or _NA} ({m.get('scope') or _NA})").font = Font(bold=True)
            row += 1
            _table_header(ws, row, ["Empresa", "Participación %"])
            row += 1
            for r in m.get("rows") or []:
                ws.cell(row=row, column=1, value=r.get("name") or _NA)
                ws.cell(row=row, column=2, value=r.get("percentage"))
                row += 1
            ws.cell(row=row, column=1, value=f"Fuente: {m.get('source_name') or _NA}").font = Font(italic=True, size=9)
            row += 2

    growth = sec.get("growth_findings") or []
    if growth:
        ws.cell(row=row, column=1, value="Crecimiento del mercado").font = Font(bold=True, size=13)
        row += 1
        for g in growth:
            ws.cell(row=row, column=1, value=g.get("label") or _NA).font = Font(bold=True)
            row += 1
            ws.cell(row=row, column=1, value=g.get("finding") or _NA).alignment = Alignment(wrap_text=True)
            row += 2
    _autosize(ws, {"A": 35, "B": 45, "C": 55, "D": 12, "E": 45})


def _sheet_riesgos(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["riesgos"]
    _title(ws, "Riesgos a vigilar")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = 3
    _table_header(ws, row, ["Categoría", "Explicación", "Evidencia", "Indicador a vigilar", "Incertidumbre", "Confianza", "Fuente"])
    row += 1
    for r in sec.get("rows") or []:
        ws.cell(row=row, column=1, value=r.get("category") or _NA)
        ws.cell(row=row, column=2, value=r.get("explanation") or _NA)
        ws.cell(row=row, column=3, value=r.get("evidence") or _NA)
        ws.cell(row=row, column=4, value=r.get("watch_indicator") or _NA)
        ws.cell(row=row, column=5, value=r.get("uncertainty") or _NA)
        ws.cell(row=row, column=6, value=r.get("confidence") or _NA)
        ws.cell(row=row, column=7, value=r.get("source_name") or _NA)
        row += 1
    _autosize(ws, {"A": 25, "B": 55, "C": 50, "D": 40, "E": 40, "F": 12, "G": 45})


def _sheet_liderazgo(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["liderazgo"]
    _title(ws, "Liderazgo")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    ceo = sec.get("ceo") or {}
    row = _kv_rows(ws, 3, [
        ("CEO", ceo.get("name")),
        ("Desde", ceo.get("since")),
        ("Rol", ceo.get("role_explanation")),
        ("Fuente", ceo.get("source_name")),
    ])
    row += 1
    decisions = sec.get("decisions") or []
    if decisions:
        ws.cell(row=row, column=1, value="Decisiones de capital/estrategia").font = Font(bold=True, size=13)
        row += 1
        _table_header(ws, row, ["Decisión", "Resultado", "Incertidumbre", "Fuente"])
        row += 1
        for d in decisions:
            ws.cell(row=row, column=1, value=d.get("decision") or _NA)
            ws.cell(row=row, column=2, value=d.get("outcome") or _NA)
            ws.cell(row=row, column=3, value=d.get("uncertainty") or _NA)
            ws.cell(row=row, column=4, value=d.get("source_name") or _NA)
            row += 1
        row += 1
    watch = sec.get("watch") or []
    if watch:
        ws.cell(row=row, column=1, value="Qué vigilar").font = Font(bold=True, size=13)
        row += 1
        for w in watch:
            ws.cell(row=row, column=1, value=f"• {w}")
            row += 1
    _autosize(ws, {"A": 55, "B": 55, "C": 45, "D": 45})


def _sheet_tesis(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["tesis"]
    _title(ws, "Tesis de inversión")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = 3
    for k, v in sec.items():
        if k in ("available", "note"):
            continue
        ws.cell(row=row, column=1, value=str(k)).font = Font(bold=True)
        ws.cell(row=row, column=2, value=str(v) if v not in (None, "") else _NA)
        row += 1
    _autosize(ws, {"A": 25, "B": 90})


def _sheet_finanzas(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["finanzas"]
    _title(ws, "Finanzas")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = _kv_rows(ws, 3, [
        ("Puntaje Nuvos", sec.get("score")),
        ("Clasificación", sec.get("score_label")),
    ])
    row += 1
    pillars = sec.get("pillar_scores") or {}
    if pillars:
        ws.cell(row=row, column=1, value="Pilares").font = Font(bold=True, size=13)
        row += 1
        for k, v in pillars.items():
            ws.cell(row=row, column=1, value=k)
            ws.cell(row=row, column=2, value=v)
            row += 1
        row += 1
    health = sec.get("financial_health") or {}
    if health:
        ws.cell(row=row, column=1, value="Salud financiera").font = Font(bold=True, size=13)
        row += 1
        for k, v in health.items():
            ws.cell(row=row, column=1, value=k)
            ws.cell(row=row, column=2, value=v)
            row += 1
        row += 1
    trends = sec.get("financial_trends") or {}
    years = trends.get("years") or []
    if years:
        ws.cell(row=row, column=1, value="Tendencias financieras (histórico anual)").font = Font(bold=True, size=13)
        row += 1
        _table_header(ws, row, ["Métrica"] + years)
        row += 1
        for metric in ("revenue", "netIncome", "netMargin", "operatingMargin", "operatingCashFlow", "fcfReported", "capex"):
            series = trends.get(metric) or []
            ws.cell(row=row, column=1, value=metric)
            for i, val in enumerate(series, start=2):
                ws.cell(row=row, column=i, value=val)
            row += 1
        row += 1
    badges = sec.get("badges") or []
    if badges:
        ws.cell(row=row, column=1, value="Badges: " + ", ".join(badges))
        row += 1
    _autosize(ws, {"A": 30, "B": 18, "C": 18, "D": 18, "E": 18, "F": 18})


def _sheet_valuacion(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["valuacion"]
    _title(ws, "Valuación")
    if not sec.get("available"):
        _unavailable_note(ws, 3, sec.get("note"))
        return
    row = _kv_rows(ws, 3, [
        ("Precio actual", sec.get("current_price")),
        ("Valor justo base", sec.get("base_fair_value")),
        ("Escenario conservador", sec.get("conservative")),
        ("Escenario optimista", sec.get("optimistic")),
        ("Margen de seguridad %", sec.get("margin_of_safety_pct")),
        ("Potencial de alza %", sec.get("upside_potential_pct")),
        ("P/E actual", sec.get("pe_current")),
        ("P/E forward", sec.get("pe_forward")),
        ("P/E normalizado", sec.get("pe_normalized")),
        ("EV/FCF", sec.get("ev_fcf")),
        ("Estado de validación", sec.get("validation_status")),
    ])
    classification = sec.get("classification") or {}
    if classification:
        row += 1
        ws.cell(row=row, column=1, value="Clasificación: " + str(classification.get("category") or _NA)).font = Font(bold=True)
        row += 1
        ws.cell(row=row, column=1, value=classification.get("reason") or _NA)
        row += 1
    target = sec.get("analyst_target") or {}
    if target:
        row += 1
        ws.cell(row=row, column=1, value="Objetivo de analistas").font = Font(bold=True, size=13)
        row += 1
        for k, v in target.items():
            ws.cell(row=row, column=1, value=k)
            ws.cell(row=row, column=2, value=v)
            row += 1
    _autosize(ws, {"A": 30, "B": 70})


def _sheet_fuentes(ws: Worksheet, model: dict) -> None:
    sec = model["sections"]["fuentes_metodologia"]
    _title(ws, "Fuentes y metodología")
    row = 3
    ws.cell(row=row, column=1, value="Metodología").font = Font(bold=True)
    row += 1
    ws.cell(row=row, column=1, value=sec.get("methodology_note") or _NA).alignment = Alignment(wrap_text=True)
    row += 2
    ws.cell(row=row, column=1, value="Valoración al").font = Font(bold=True)
    ws.cell(row=row, column=2, value=sec.get("valuation_as_of") or _NA)
    row += 1
    ws.cell(row=row, column=1, value="Generado").font = Font(bold=True)
    ws.cell(row=row, column=2, value=model.get("generated_at") or _NA)
    row += 2
    sources = sec.get("editorial_sources") or []
    if sources:
        ws.cell(row=row, column=1, value="Fuentes editoriales citadas").font = Font(bold=True, size=13)
        row += 1
        for s in sources:
            ws.cell(row=row, column=1, value=s)
            row += 1
    _autosize(ws, {"A": 100, "B": 40})


_SHEETS: list[tuple[str, Any]] = [
    ("Resumen ejecutivo", _sheet_resumen),
    ("Modelo de negocio", _sheet_negocio),
    ("Industria", _sheet_industria),
    ("Riesgos", _sheet_riesgos),
    ("Liderazgo", _sheet_liderazgo),
    ("Tesis de inversión", _sheet_tesis),
    ("Finanzas", _sheet_finanzas),
    ("Valuación", _sheet_valuacion),
    ("Fuentes y metodología", _sheet_fuentes),
]


def build_radar_export_xlsx(model: dict) -> bytes:
    """Renders the shared export model into a 9-sheet .xlsx workbook.
    Pure formatting — raises nothing the model itself didn't already
    represent (missing sections render their own honest note)."""
    wb = Workbook()
    wb.remove(wb.active)
    for name, builder in _SHEETS:
        ws = wb.create_sheet(title=name[:31])
        builder(ws, model)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
