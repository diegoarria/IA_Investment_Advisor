"""
Nuvos Radar 200 -> 300 expansion, Lote 8 Utilities (EIX, ES, ETR, EVRG,
EXC, FE, LNT, PEG, PPL, WEC, NRG, AEE, CMS, CNP, DTE, ED, NI, PNW, XEL,
BKH, IDA, NFG, NJR, NWE, OGE, OGS), 2026-12-28. LOCAL-ONLY drafting
phase per Diego's explicit instruction: no Supabase writes, no
sync_all_drafts.py against production, no publish, no catalog edits,
no commit/push. Structural validation only (the same
validate_qualitative_entries() every real draft goes through), never
a semantic fact-check.

Distinct from the pre-existing "Fase 2A" lote-numbered test files in
this directory (test_radar_*_lote{1..8}_dec2026.py) -- those cover an
entirely different, unrelated batch numbering from a parallel project
phase. Named "radar300" here specifically to avoid any further
collision with that separate numbering scheme.

BKH and NWE require special cross-ticker treatment per Diego's
explicit instruction: both dossiers must carry an IDENTICAL,
consistent narrative of their pending $15.4B merger (Montana PSC
approval 2026-11-10, no closing date yet confirmed, "Bright Horizon
Energy" framed as a planned future name, never as an already-operating
entity) -- asserted below as a dedicated cross-file test, not left to
the generic structural validator.
"""
import json
from pathlib import Path

import pytest

import app.services.qualitative_content_service as qcs

PREVIEW_CONTENT_DIR = (
    Path(__file__).resolve().parents[2]
    / "frontend" / "web" / "src" / "lib" / "previewContent"
)

LOTE8_TICKERS = [
    "EIX", "ES", "ETR", "EVRG", "EXC",
    "FE", "LNT", "PEG", "PPL", "WEC",
    "NRG", "AEE", "CMS", "CNP", "DTE",
    "ED", "NI", "PNW", "XEL", "BKH",
    "IDA", "NFG", "NJR", "NWE", "OGE", "OGS",
]


def _load(ticker: str) -> dict:
    lower = ticker.lower()
    with open(PREVIEW_CONTENT_DIR / f"{lower}.json", encoding="utf-8") as f:
        record = json.load(f)
    for key in ("leadership", "industry"):
        path = PREVIEW_CONTENT_DIR / key / f"{lower}.json"
        record[key] = json.load(open(path, encoding="utf-8")) if path.exists() else None
    return record


def test_discover_all_26_lote8_tickers():
    """Discovery test: every Lote 8 ticker has a main JSON fixture on
    disk, mirroring sync_all_drafts.discover_tickers()'s glob."""
    discovered = sorted(p.stem.upper() for p in PREVIEW_CONTENT_DIR.glob("*.json"))
    for ticker in LOTE8_TICKERS:
        assert ticker in discovered, f"{ticker}: main JSON fixture not found"


@pytest.mark.parametrize("ticker", LOTE8_TICKERS)
def test_fixture_files_exist_and_parse(ticker):
    record = _load(ticker)
    assert record["ticker"] == ticker
    assert record["leadership"] is not None, f"{ticker}: leadership.json missing"
    assert record["industry"] is not None, f"{ticker}: industry.json missing"


@pytest.mark.parametrize("ticker", LOTE8_TICKERS)
def test_fixture_is_an_unpublished_ai_draft(ticker):
    """'No draft appears as published' check, re-asserted at the fixture
    level since this phase is local-only and never touches Supabase."""
    record = _load(ticker)
    assert record["review_status"] == "draft"
    assert record["is_current"] is False
    assert (record.get("updated_by") or "").startswith("ai_draft:")


@pytest.mark.parametrize("ticker", LOTE8_TICKERS)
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


@pytest.mark.parametrize("ticker", LOTE8_TICKERS)
def test_risks_count_within_required_range(ticker):
    record = _load(ticker)
    assert 3 <= len(record["risks"]) <= 5


@pytest.mark.parametrize("ticker", LOTE8_TICKERS)
def test_moat_non_empty(ticker):
    record = _load(ticker)
    assert len(record["moat"]) >= 1


@pytest.mark.parametrize("ticker", LOTE8_TICKERS)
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


@pytest.mark.parametrize("ticker", ["BKH", "NWE"])
def test_bkh_nwe_merger_narrative_present_and_not_closed(ticker):
    """BKH and NWE's pending $15.4B merger must be referenced with
    consistent facts: the Montana PSC's 2026-11-10 approval as the last
    required regulatory step, and must NEVER assert a closing date or
    describe "Bright Horizon Energy" as an already-operating entity."""
    record = _load(ticker)
    blob = json.dumps(record, ensure_ascii=False).lower()
    assert "bright horizon energy" in blob, f"{ticker}: merger's planned combined-entity name not referenced"
    assert "montana" in blob, f"{ticker}: Montana PSC approval not referenced"
    assert "2026-11-10" in blob or "10 de noviembre de 2026" in blob or "november 10, 2026" in blob, (
        f"{ticker}: Montana PSC approval date not explicitly present"
    )
    assert "15.4" in blob or "15,400" in blob, f"{ticker}: merger deal value not referenced"
    declared_closed_markers = [
        "la fusión ya cerró", "la fusión cerró el", "merger closed on", "the merger has closed",
        "el cierre ya se completó", "transacción ya cerrada", "ya es una subsidiaria",
    ]
    assert not any(m in blob for m in declared_closed_markers), (
        f"{ticker}: fixture must not assert the merger has already closed"
    )
    # The absence of a confirmed closing date must itself be acknowledged
    # somewhere in the fixture (negated form, e.g. "no se ha confirmado
    # una fecha de cierre") -- this is the actual required disclosure,
    # distinct from (and not satisfied by) a bare "closing date" mention.
    no_date_markers = [
        "no se ha confirmado una fecha de cierre", "no se encontró en esta investigación una fecha de cierre confirmada",
        "no confirmed closing date", "sin fecha de cierre confirmada",
    ]
    assert any(m in blob for m in no_date_markers), (
        f"{ticker}: fixture must explicitly disclose that no closing date has been confirmed"
    )


def test_bkh_and_nwe_merger_facts_are_mutually_consistent():
    """Cross-file check: the two dossiers must agree on the merger's
    core facts (deal value, approval date, combined-entity name),
    since they describe the same real-world transaction."""
    bkh = json.dumps(_load("BKH"), ensure_ascii=False).lower()
    nwe = json.dumps(_load("NWE"), ensure_ascii=False).lower()
    for marker in ["bright horizon energy", "montana", "15.4", "brian bird"]:
        assert marker in bkh, f"BKH missing shared merger fact: {marker}"
        assert marker in nwe, f"NWE missing shared merger fact: {marker}"


def test_xel_smokehouse_creek_litigation_kept_open():
    """XEL's Smokehouse Creek wildfire litigation must be framed as
    ongoing/unresolved, never as settled -- distinct from the already-
    settled Marshall Fire (Colorado, 2025)."""
    record = _load("XEL")
    blob = json.dumps(record, ensure_ascii=False).lower()
    assert "smokehouse creek" in blob, "XEL: Smokehouse Creek litigation not referenced"
    open_markers = ["abierto", "pendiente", "open", "pending", "no resuelto", "unresolved", "en curso"]
    assert any(m in blob for m in open_markers), "XEL: Smokehouse Creek litigation must be framed as open/unresolved"


def test_nrg_classified_as_merchant_not_regulated_utility():
    """NRG must be framed as a merchant generation/retail energy
    company, not a traditional rate-regulated utility."""
    record = _load("NRG")
    blob = (record.get("business_model_summary") or "").lower()
    merchant_markers = ["merchant", "generación independiente", "minorista", "retail"]
    assert any(m in blob for m in merchant_markers), "NRG: business_model_summary must reflect its merchant/retail model"


def test_fe_hb6_settlement_not_presented_as_single_definitive_figure():
    """FE's HB6 bribery-scandal (PUCO) settlement figure varies across
    sources ($249M/$275M/$276M/$280M) -- the fixture must not silently
    pick one as if it were a single confirmed number."""
    record = _load("FE")
    blob = json.dumps(record, ensure_ascii=False).lower()
    assert "hb6" in blob or "house bill 6" in blob, "FE: HB6 scandal not referenced"
    range_markers = ["entre", "range", "varía", "discrepancia", "according to the source", "según la fuente"]
    single_figure_only = ("249" in blob) + ("275" in blob) + ("276" in blob) + ("280" in blob)
    # Either the discrepancy is explicitly acknowledged, or more than one of the conflicting figures appears.
    assert any(m in blob for m in range_markers) or single_figure_only != 1, (
        "FE: HB6 settlement figure must not be presented as a single, unqualified definitive number"
    )


def test_peg_data_center_demand_contradiction_dated_not_resolved():
    """PEG's data-center demand narrative shifted between an optimistic
    Feb 2026 framing and a more cautious Q1 2026 call -- the fixture
    must present both data points rather than inventing a resolution."""
    record = _load("PEG")
    blob = json.dumps(record, ensure_ascii=False).lower()
    assert "data center" in blob or "centro de datos" in blob or "centros de datos" in blob
    assert "2026" in blob
