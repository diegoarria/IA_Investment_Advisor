"""Nuvos Radar Reports — PowerPoint (.pptx) generator (2026-12-16).

Pure presentation layer over the shared export model from
radar_export_service.build_radar_export_model — same rule as the Excel
generator: no calculation, no editorial rewriting, no fetching here.
Produces an editable (native text/table shapes, not images) deck in
Nuvos's brand colors. Missing sections render their honest note instead
of being skipped silently or filled with placeholder numbers.
"""
from __future__ import annotations

import io

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN
from pptx.util import Inches, Pt

_GREEN = RGBColor(0x16, 0xA3, 0x4A)
_DARK = RGBColor(0x02, 0x0C, 0x06)
_WHITE = RGBColor(0xFF, 0xFF, 0xFF)
_GRAY = RGBColor(0x55, 0x55, 0x55)
_NA = "No disponible"

_SLIDE_W = Inches(13.333)
_SLIDE_H = Inches(7.5)


def _blank_slide(prs: Presentation, bg: RGBColor = _WHITE):
    slide = prs.slides.add_slide(prs.slide_layouts[6])
    fill = slide.background.fill
    fill.solid()
    fill.fore_color.rgb = bg
    return slide


def _textbox(slide, left, top, width, height):
    tb = slide.shapes.add_textbox(left, top, width, height)
    tb.text_frame.word_wrap = True
    return tb


def _add_heading(slide, text: str, dark_bg: bool = False) -> None:
    tb = _textbox(slide, Inches(0.6), Inches(0.35), Inches(12.1), Inches(0.9))
    p = tb.text_frame.paragraphs[0]
    p.text = text
    p.font.size = Pt(30)
    p.font.bold = True
    p.font.color.rgb = _WHITE if dark_bg else _DARK
    bar = slide.shapes.add_shape(1, Inches(0.6), Inches(1.15), Inches(1.2), Pt(4))
    bar.fill.solid()
    bar.fill.fore_color.rgb = _GREEN
    bar.line.fill.background()


def _add_body(slide, text: str, top=1.4, size=16, color=_DARK, width=12.1, left=0.6, height=5.6) -> None:
    tb = _textbox(slide, Inches(left), Inches(top), Inches(width), Inches(height))
    p = tb.text_frame.paragraphs[0]
    p.text = text or _NA
    p.font.size = Pt(size)
    p.font.color.rgb = color


def _add_bullets(slide, items: list[str], top=1.4, size=15) -> None:
    tb = _textbox(slide, Inches(0.6), Inches(top), Inches(12.1), Inches(5.6))
    tf = tb.text_frame
    for i, item in enumerate(items or [_NA]):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.text = f"•  {item}"
        p.font.size = Pt(size)
        p.font.color.rgb = _DARK
        p.space_after = Pt(10)


def _add_table(slide, headers: list[str], rows: list[list], top=1.5, col_widths=None) -> None:
    n_rows = len(rows) + 1
    n_cols = len(headers)
    width = Inches(12.1)
    height = Inches(min(5.5, 0.4 * n_rows))
    shape = slide.shapes.add_table(n_rows, n_cols, Inches(0.6), Inches(top), width, height)
    table = shape.table
    if col_widths:
        for i, w in enumerate(col_widths):
            table.columns[i].width = Inches(w)
    for i, h in enumerate(headers):
        cell = table.cell(0, i)
        cell.text = h
        cell.text_frame.paragraphs[0].font.bold = True
        cell.text_frame.paragraphs[0].font.size = Pt(12)
        cell.text_frame.paragraphs[0].font.color.rgb = _WHITE
        cell.fill.solid()
        cell.fill.fore_color.rgb = _GREEN
    for r, row in enumerate(rows, start=1):
        for c, val in enumerate(row):
            cell = table.cell(r, c)
            cell.text = str(val) if val not in (None, "") else _NA
            cell.text_frame.paragraphs[0].font.size = Pt(11)


def _unavailable_slide(prs, title: str, note: str | None) -> None:
    slide = _blank_slide(prs)
    _add_heading(slide, title)
    _add_body(slide, note or "Esta sección aún no está disponible para este instrumento.", color=_GRAY, size=18)


def _slide_title(prs, model: dict) -> None:
    slide = _blank_slide(prs, bg=_DARK)
    sec = model["sections"]["resumen"]
    tb = _textbox(slide, Inches(0.8), Inches(2.4), Inches(11.7), Inches(1.2))
    p = tb.text_frame.paragraphs[0]
    p.text = f"{model.get('company_name') or model['ticker']} ({model['ticker']})"
    p.font.size = Pt(40)
    p.font.bold = True
    p.font.color.rgb = _WHITE

    tb2 = _textbox(slide, Inches(0.8), Inches(3.5), Inches(11.7), Inches(0.8))
    p2 = tb2.text_frame.paragraphs[0]
    p2.text = sec.get("one_liner_pitch") or _NA
    p2.font.size = Pt(20)
    p2.font.color.rgb = _GREEN

    bar = slide.shapes.add_shape(1, Inches(0.8), Inches(3.1), Inches(1.6), Pt(5))
    bar.fill.solid()
    bar.fill.fore_color.rgb = _GREEN
    bar.line.fill.background()

    tb3 = _textbox(slide, Inches(0.8), Inches(4.6), Inches(11.7), Inches(0.6))
    p3 = tb3.text_frame.paragraphs[0]
    p3.text = f"Nuvos Radar — Informe generado: {model.get('generated_at', '')[:10]}"
    p3.font.size = Pt(13)
    p3.font.color.rgb = _WHITE


def _slide_resumen(prs, model: dict) -> None:
    sec = model["sections"]["resumen"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Resumen ejecutivo")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    _add_bullets(slide, [
        f"Puntaje Nuvos: {sec.get('score') if sec.get('score') is not None else _NA} — {sec.get('score_label') or _NA}",
        f"Sector: {sec.get('sector') or _NA}",
        f"Bolsa: {sec.get('exchange') or _NA}",
    ])


def _slide_negocio(prs, model: dict) -> None:
    sec = model["sections"]["negocio"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Modelo de negocio")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    _add_body(slide, sec.get("business_model_summary"), size=14, height=5.6)


def _slide_moat(prs, model: dict) -> None:
    sec = model["sections"]["negocio"]
    if not sec.get("available") or not sec.get("moat"):
        return
    slide = _blank_slide(prs)
    _add_heading(slide, "Ventaja competitiva (moat)")
    rows = [[m.get("type") or _NA, m.get("explanation") or _NA, m.get("confidence") or _NA] for m in sec["moat"]]
    _add_table(slide, ["Tipo", "Explicación", "Confianza"], rows, col_widths=[2.5, 8.1, 1.5])


def _slide_industria(prs, model: dict) -> None:
    sec = model["sections"]["industria"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Industria")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    competitors = sec.get("competitors") or []
    if competitors:
        rows = [[c.get("segment") or _NA, ", ".join(c.get("rivals") or []) or _NA] for c in competitors]
        _add_table(slide, ["Segmento", "Rivales"], rows, col_widths=[3.5, 8.6])
    else:
        _add_body(slide, _NA, color=_GRAY)


def _slide_riesgos(prs, model: dict) -> None:
    sec = model["sections"]["riesgos"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Riesgos a vigilar")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    rows = sec.get("rows") or []
    if rows:
        table_rows = [[r.get("category") or _NA, r.get("explanation") or _NA] for r in rows[:6]]
        _add_table(slide, ["Categoría", "Explicación"], table_rows, col_widths=[3.0, 9.1])
    else:
        _add_body(slide, _NA, color=_GRAY)


def _slide_liderazgo(prs, model: dict) -> None:
    sec = model["sections"]["liderazgo"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Liderazgo")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    ceo = sec.get("ceo") or {}
    _add_bullets(slide, [
        f"CEO: {ceo.get('name') or _NA} (desde {ceo.get('since') or _NA})",
        ceo.get("role_explanation") or _NA,
    ])


def _slide_tesis(prs, model: dict) -> None:
    sec = model["sections"]["tesis"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Tesis de inversión")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    items = [f"{k}: {v}" for k, v in sec.items() if k not in ("available", "note")]
    _add_bullets(slide, items)


def _slide_finanzas(prs, model: dict) -> None:
    sec = model["sections"]["finanzas"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Finanzas")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    health = sec.get("financial_health") or {}
    items = [f"{k}: {v}" for k, v in health.items()]
    if sec.get("badges"):
        items.append("Badges: " + ", ".join(sec["badges"]))
    _add_bullets(slide, items)


def _slide_valuacion(prs, model: dict) -> None:
    sec = model["sections"]["valuacion"]
    slide = _blank_slide(prs)
    _add_heading(slide, "Valuación")
    if not sec.get("available"):
        _add_body(slide, sec.get("note"), color=_GRAY)
        return
    rows = [
        ["Precio actual", sec.get("current_price")],
        ["Valor justo base", sec.get("base_fair_value")],
        ["Conservador", sec.get("conservative")],
        ["Optimista", sec.get("optimistic")],
        ["Margen de seguridad %", sec.get("margin_of_safety_pct")],
        ["Clasificación", (sec.get("classification") or {}).get("category")],
    ]
    _add_table(slide, ["Métrica", "Valor"], rows, col_widths=[5.0, 7.1])


def _slide_fuentes(prs, model: dict) -> None:
    sec = model["sections"]["fuentes_metodologia"]
    slide = _blank_slide(prs, bg=_DARK)
    _add_heading(slide, "Fuentes y metodología", dark_bg=True)
    _add_body(slide, sec.get("methodology_note"), color=_WHITE, size=14, height=3.5)
    sources = sec.get("editorial_sources") or []
    if sources:
        tb = _textbox(slide, Inches(0.6), Inches(5.1), Inches(12.1), Inches(2.0))
        tf = tb.text_frame
        for i, s in enumerate(sources[:4]):
            p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
            p.text = f"• {s}"
            p.font.size = Pt(10)
            p.font.color.rgb = _GREEN


def build_radar_export_pptx(model: dict) -> bytes:
    """Renders the shared export model into an editable Nuvos-branded
    .pptx deck (~10-12 slides depending on which sections have real
    published/computed content)."""
    prs = Presentation()
    prs.slide_width = _SLIDE_W
    prs.slide_height = _SLIDE_H

    _slide_title(prs, model)
    _slide_resumen(prs, model)
    _slide_negocio(prs, model)
    _slide_moat(prs, model)
    _slide_industria(prs, model)
    _slide_riesgos(prs, model)
    _slide_liderazgo(prs, model)
    _slide_tesis(prs, model)
    _slide_finanzas(prs, model)
    _slide_valuacion(prs, model)
    _slide_fuentes(prs, model)

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()
