"""
Nuvos Radar — undécimo lote de expansión (Real Estate: CBRE), 2026-12-22.
Guards the new previewContent JSON fixture against regressing once it's
edited by a future draft/review pass — structural validation only (the
same validate_qualitative_entries() every real draft goes through),
never a semantic fact-check.

CBRE is a single-company batch: it's grouped under the app's "Real
Estate" sector taxonomy but is explicitly NOT a REIT — it's a
fee-based commercial real estate services/investment-management
C-corporation. That distinction is a content concern, not something
this structural test enforces.

This ticker was inserted as a `draft`/`is_current=False` row via
editorial_content/sync_all_drafts.py (confirmed live against real
Supabase: zero prior rows). It is NOT published —
get_published_qualitative_content() must keep returning None until a
human reviewer explicitly publishes it.
"""
import json
from pathlib import Path

import pytest

import app.services.qualitative_content_service as qcs

PREVIEW_CONTENT_DIR = (
    Path(__file__).resolve().parents[2]
    / "frontend" / "web" / "src" / "lib" / "previewContent"
)

BATCH_TICKERS = ["CBRE"]


def _load(ticker: str) -> dict:
    lower = ticker.lower()
    with open(PREVIEW_CONTENT_DIR / f"{lower}.json", encoding="utf-8") as f:
        record = json.load(f)
    for key in ("leadership", "industry"):
        path = PREVIEW_CONTENT_DIR / key / f"{lower}.json"
        record[key] = json.load(open(path, encoding="utf-8")) if path.exists() else None
    return record


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
def test_fixture_files_exist_and_parse(ticker):
    record = _load(ticker)
    assert record["ticker"] == ticker
    assert record["leadership"] is not None, f"{ticker}: leadership.json missing"
    assert record["industry"] is not None, f"{ticker}: industry.json missing"


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
def test_fixture_is_an_unpublished_ai_draft(ticker):
    record = _load(ticker)
    assert record["review_status"] == "draft"
    assert record["is_current"] is False
    assert (record.get("updated_by") or "").startswith("ai_draft:")


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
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


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
def test_risks_count_within_required_range(ticker):
    record = _load(ticker)
    assert 3 <= len(record["risks"]) <= 5


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
def test_moat_non_empty(ticker):
    record = _load(ticker)
    assert len(record["moat"]) >= 1


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
def test_every_material_claim_is_sourced(ticker):
    """Every moat/risk entry with confidence=='alta' (or a risk whose
    fact_type=='hecho') must carry a real source_name — the same rule
    validate_qualitative_entries() enforces, re-asserted explicitly here
    so a future refactor of that function can't silently loosen this
    specific guarantee without a visible test failure in THIS file too."""
    record = _load(ticker)
    for entry in record["moat"]:
        if entry.get("confidence") == "alta":
            assert (entry.get("source_name") or "").strip(), f"{ticker} moat {entry.get('type')}: missing source_name"
    for entry in record["risks"]:
        if entry.get("fact_type") == "hecho" or entry.get("confidence") == "alta":
            assert (entry.get("source_name") or "").strip(), f"{ticker} risk {entry.get('category')}: missing source_name"


@pytest.mark.parametrize("ticker", BATCH_TICKERS)
def test_business_model_summary_clarifies_not_a_reit(ticker):
    """CBRE is filed under the app's 'Real Estate' sector taxonomy but
    is NOT a REIT — a fee-based services/investment-management
    C-corporation. This is the single most important content fact for
    this batch; guard against a future edit silently dropping it."""
    record = _load(ticker)
    summary = (record.get("business_model_summary") or "").lower()
    summary_en = (record.get("business_model_summary_en") or "").lower()
    assert "reit" in summary, f"{ticker}: business_model_summary must clarify REIT status"
    assert "reit" in summary_en, f"{ticker}: business_model_summary_en must clarify REIT status"


def test_sync_script_discovers_exactly_this_batch_as_new():
    """discover_tickers() must see the main fixture; this doesn't
    re-run the Supabase existence check (that's covered live, not by
    this offline test) but locks in that the file itself is
    discoverable by the same glob the real sync script uses."""
    import editorial_content.sync_all_drafts as sync_mod
    discovered = set(sync_mod.discover_tickers())
    assert set(BATCH_TICKERS).issubset(discovered)


class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    """Mirrors the real draft row (review_status='draft', is_current=
    False) this batch was actually inserted as — exercising the real
    .eq() filter chain so this test fails if get_published_qualitative_
    content() ever stops filtering on review_status/is_current, not just
    if the row happened to be absent."""
    def __init__(self, rows):
        self.rows = rows
        self._filters: dict = {}

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def limit(self, _n):
        return self

    def execute(self):
        rows = [r for r in self.rows if all(r.get(k) == v for k, v in self._filters.items())]
        return _FakeResult(rows)


class _FakeDB:
    def __init__(self, rows):
        self.rows = rows

    def table(self, _name):
        return _FakeTable(self.rows)


@pytest.mark.asyncio
async def test_batch_tickers_not_yet_published(monkeypatch):
    """CBRE was inserted as draft/is_current=False only — the public
    read path must keep returning None until a human reviewer explicitly
    publishes it. Mocked Supabase (this repo's test suite refuses to
    run at all against the real production project — see conftest.py's
    pytest_configure — so this exercises the exact same .eq() filter
    chain against fake rows shaped like the real ones instead of hitting
    production directly, matching test_radar_published_instruments_
    catalog.py's existing pattern)."""
    import app.core.cache as cache_mod
    cache_mod._mem.clear()
    rows = [
        {"ticker": t, "review_status": "draft", "is_current": False, "business_model_summary": "x"}
        for t in BATCH_TICKERS
    ]
    db = _FakeDB(rows)
    monkeypatch.setattr(qcs, "get_supabase", lambda: db)
    for ticker in BATCH_TICKERS:
        result = await qcs.get_published_qualitative_content(ticker)
        assert result is None, f"{ticker} is unexpectedly published — this batch must stay draft-only"
