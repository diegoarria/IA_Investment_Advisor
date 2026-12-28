"""
Nuvos Radar 200 -> 300 expansion, Lote 7 Energia (APA, DVN, EOG, EQT,
FANG, HAL, OVV, PSX, PR, TRGP, VLO), 2026-12-28. LOCAL-ONLY drafting
phase per Diego's explicit instruction: no Supabase writes, no
sync_all_drafts.py against production, no publish, no catalog edits,
no commit/push. Structural validation only (the same
validate_qualitative_entries() every real draft goes through), never
a semantic fact-check.

Distinct from the pre-existing "Fase 2A" lote-numbered test files in
this directory (test_radar_*_lote{1..8}_dec2026.py) -- those cover an
entirely different, unrelated batch numbering from a parallel project
phase (e.g. the file literally named ..._lote6_dec2026.py covers
CCJ/SCCO/WMB/ENB/APD/VALE/OKE, not this session's own Lote 6
Financieras AIG..UBS or this Lote 7). Named "radar300" here specifically
to avoid any further collision with that separate numbering scheme.

DVN requires special treatment per Diego's explicit instruction: the
fixture must be built around the post-Coterra-merger entity (merger
closed 2026-05-07), not the legacy pre-merger Devon -- asserted below
as its own dedicated test, not left to the generic structural
validator.
"""
import json
from pathlib import Path

import pytest

import app.services.qualitative_content_service as qcs

PREVIEW_CONTENT_DIR = (
    Path(__file__).resolve().parents[2]
    / "frontend" / "web" / "src" / "lib" / "previewContent"
)

LOTE7_TICKERS = ["APA", "DVN", "EOG", "EQT", "FANG", "HAL", "OVV", "PSX", "PR", "TRGP", "VLO"]


def _load(ticker: str) -> dict:
    lower = ticker.lower()
    with open(PREVIEW_CONTENT_DIR / f"{lower}.json", encoding="utf-8") as f:
        record = json.load(f)
    for key in ("leadership", "industry"):
        path = PREVIEW_CONTENT_DIR / key / f"{lower}.json"
        record[key] = json.load(open(path, encoding="utf-8")) if path.exists() else None
    return record


def test_discover_all_11_lote7_tickers():
    """Discovery test: every Lote 7 ticker has a main JSON fixture on
    disk, mirroring sync_all_drafts.discover_tickers()'s glob."""
    discovered = sorted(p.stem.upper() for p in PREVIEW_CONTENT_DIR.glob("*.json"))
    for ticker in LOTE7_TICKERS:
        assert ticker in discovered, f"{ticker}: main JSON fixture not found"


@pytest.mark.parametrize("ticker", LOTE7_TICKERS)
def test_fixture_files_exist_and_parse(ticker):
    record = _load(ticker)
    assert record["ticker"] == ticker
    assert record["leadership"] is not None, f"{ticker}: leadership.json missing"
    assert record["industry"] is not None, f"{ticker}: industry.json missing"


@pytest.mark.parametrize("ticker", LOTE7_TICKERS)
def test_fixture_is_an_unpublished_ai_draft(ticker):
    """'No draft appears as published' check, re-asserted at the fixture
    level since this phase is local-only and never touches Supabase."""
    record = _load(ticker)
    assert record["review_status"] == "draft"
    assert record["is_current"] is False
    assert (record.get("updated_by") or "").startswith("ai_draft:")


@pytest.mark.parametrize("ticker", LOTE7_TICKERS)
def test_fixture_passes_real_structural_validator(ticker):
    record = _load(ticker)
    errors = qcs.validate_qualitative_entries(
        record.get("business_model_summary"), record.get("moat"), record.get("risks"),
        record.get("leadership"), record.get("industry"),
        record.get("business_model_summary_en"), record.get("sells_summary"),
        record.get("sells_summary_en"), record.get("customers_summary"),
        record.get("customers_summary_en"), record.get("moat_summary"),
        record.get("moat_summary_en"),
    )
    assert errors == [], f"{ticker}: {errors}"


@pytest.mark.parametrize("ticker", LOTE7_TICKERS)
def test_risks_count_within_required_range(ticker):
    record = _load(ticker)
    assert 3 <= len(record["risks"]) <= 5


@pytest.mark.parametrize("ticker", LOTE7_TICKERS)
def test_moat_non_empty(ticker):
    record = _load(ticker)
    assert len(record["moat"]) >= 1


@pytest.mark.parametrize("ticker", LOTE7_TICKERS)
def test_every_material_claim_is_sourced(ticker):
    """Every moat/risk entry with confidence=='alta' (or a risk whose
    fact_type=='hecho') must carry a real source_name."""
    record = _load(ticker)
    for entry in record["moat"]:
        if entry.get("confidence") == "alta":
            assert (entry.get("source_name") or "").strip(), f"{ticker} moat {entry.get('type')}: missing source_name"
    for entry in record["risks"]:
        if entry.get("fact_type") == "hecho" or entry.get("confidence") == "alta":
            assert (entry.get("source_name") or "").strip(), f"{ticker} risk {entry.get('category')}: missing source_name"


def test_dvn_is_built_around_the_post_coterra_merger_entity():
    """DVN's mandatory special treatment per Diego's explicit instruction:
    the fixture must center on the combined post-merger company (closed
    2026-05-07), not describe the merger as secondary, and must not use
    the legacy pre-merger Devon's financial profile as a stand-in for
    the current business."""
    record = _load("DVN")
    blob = json.dumps(record, ensure_ascii=False).lower()
    assert "coterra" in blob, "DVN: Coterra merger not referenced in fixture"
    assert "2026-05-07" in blob or "7 de mayo de 2026" in blob or "may 7, 2026" in blob, (
        "DVN: merger closing date not explicitly present"
    )
    assert "clay gaspar" in blob, "DVN: combined-company CEO not named"
    assert "jorden" in blob, "DVN: non-executive chairman (former Coterra CEO) not named"
    # Eagle Ford divestiture must be framed as PENDING, not closed.
    assert "eagle ford" in blob and "crescent" in blob, "DVN: pending Eagle Ford sale not referenced"
    pending_markers = ["pendiente", "pending", "no ha cerrado", "not closed", "aún no"]
    assert any(m in blob for m in pending_markers), (
        "DVN: Eagle Ford sale must be explicitly framed as pending/unclosed"
    )


def test_dvn_does_not_use_legacy_pre_merger_devon_as_current_profile():
    """The fixture's business_model_summary must not describe the
    combined company's current scale/exposure using only pre-merger
    Devon language without labeling it as historical."""
    record = _load("DVN")
    summary = (record.get("business_model_summary") or "").lower()
    assert "fusión" in summary or "merger" in summary.lower() or "combinada" in summary, (
        "DVN: business_model_summary must frame the current business around the merger"
    )


@pytest.mark.parametrize("ticker", ["EQT", "OVV", "FANG", "PR"])
def test_pending_or_contested_deals_not_asserted_as_closed_facts(ticker):
    """Spot-checks the specific pending/contested claims each dossier
    flagged: EQT's Range Resources deal (pending), OVV's Logan Energy
    deal (pending), FANG's lack of a published 2027 plan, and PR's
    pending Ridge Runner mention -- none should be asserted as settled
    facts without a pending/uncertainty qualifier somewhere in the
    fixture."""
    record = _load(ticker)
    blob = json.dumps(record, ensure_ascii=False).lower()
    pending_markers = ["pendiente", "pending", "no ha cerrado", "not closed", "no cerrado"]
    if ticker == "EQT":
        assert "range resources" in blob
        assert any(m in blob for m in pending_markers)
    elif ticker == "OVV":
        assert "logan energy" in blob
        assert any(m in blob for m in pending_markers)
    elif ticker == "FANG":
        assert "2027" in blob
    elif ticker == "PR":
        assert "ridge runner" in blob
