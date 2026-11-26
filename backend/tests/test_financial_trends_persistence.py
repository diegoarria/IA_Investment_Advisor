"""
2026-11-24 — financialTrends persistence/reuse (Diego: "el problema
estructural... es que financialTrends se calcula en vivo en cada visita y
no se persiste"). The persistence/retrieval architecture for this already
existed (see test_financial_trends_schema_bump.py: _DIAGNOSTIC_ONLY_FIELDS,
_diagnostic_only_refresh, persist_diagnostic_snapshot_only, the
_usable_snapshot v3 short-circuit). This file covers what that one didn't:

1. The v3 "usable snapshot" read path genuinely skips get_fundamental_
   analysis entirely (not just a claim in a comment).
2. The one new field added here, financial_trends["computedAt"] (company_
   diagnostic_service.py), lets a caller judge THIS field's own freshness
   independent of the persisted row's computed_at (which tracks the
   valuation, not this diagnostic-only field) — present and ISO-parseable
   whenever financialTrends is real, absent when it's None (never a
   fabricated timestamp on missing data).
3. A failed live rebuild never substitutes a stale/missing financialTrends
   with None/empty — last-known-good, explicitly re-asserted here with its
   own test (schema_bump's test_G already covers validationStatus, not
   financialTrends specifically).
4. persist_diagnostic_snapshot_only's concurrency guard, proven directly
   (schema_bump's test_H proves it at the route level; this proves the
   function itself returns False and leaves the row alone).
5. financialTrends availability is never confused with validation_status —
   a non-'valid' status can still carry real trends, and 'valid' can
   legitimately have none (too few fiscal years).
"""
import asyncio
from datetime import datetime

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs
from app.services.company_diagnostic_service import build_company_diagnostic

from tests.test_company_diagnostic_reordering import _patch_common
from tests.test_financial_trends_schema_bump import _OLD_SNAPSHOT, _persisted_vigente, _async_true


def _run(coro):
    return asyncio.run(coro)


def _minimal_data_with_trends(**overrides):
    """A believable, minimal get_fundamental_analysis()-shaped dict with
    real trend arrays — same minimal-fixture convention as
    test_company_diagnostic_under_review.py's _minimal_data, extended with
    the *_trend fields financial_trends (company_diagnostic_service.py)
    reads."""
    base = {
        "company_name": "Axon Enterprise", "sector": None, "exchange": "NASDAQ",
        "business_quality_score": 80, "financial_strength_score": 75,
        "pe_ratio": 90.0, "total_debt": 100_000_000, "net_cash": 500_000_000,
        "segments": [],
        "years": [2021, 2022, 2023, 2024, 2025],
        "revenue_trend": [100, 110, 125, 140, 160],
        "net_income_trend": [10, 12, 15, 18, 22],
        "operating_margin_trend": [0.10, 0.11, 0.12, 0.13, 0.14],
        "net_margin_trend": [0.10, 0.11, 0.12, 0.13, 0.14],
        "ocf_trend": [15, 17, 20, 23, 27],
        "capex_trend": [5, 5, 6, 6, 7],
        "fcf_trend": [10, 12, 14, 17, 20],
        "fcf_normalized_trend": [10, 12, 14, 17, 20],
        "dcf": {
            "current_price": 425.87,
            "operating_margin_anchor_reliable": True,
            "gqv_fair_value": {
                "status": "ok",
                "scenarios": {
                    "bear": {"fair_value_per_share": 29.0}, "base": {"fair_value_per_share": 36.3},
                    "bull": {"fair_value_per_share": 43.6}, "current_price": 425.87,
                    "margin_of_safety_pct": -91.5,
                },
                "uncertainty_profile": {"data_confidence": {"score": 70}},
                "reality_gate": {"pass_rate": 80.0}, "classification": "Compounder", "fair_pe": None,
            },
            "scenarios": None, "growth_buildup": {"avg_roic_pct": 15.0},
        },
    }
    base.update(overrides)
    return base


# ─── 1. v3 snapshot short-circuits the live rebuild entirely ─────────────

@pytest.mark.asyncio
async def test_v3_snapshot_skips_recomputation_entirely(monkeypatch):
    snapshot_with_trends = {
        **_OLD_SNAPSHOT,
        "financialTrends": {"years": [2023, 2024, 2025], "revenue": [1, 2, 3], "computedAt": "2026-11-20T00:00:00+00:00"},
    }
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot_with_trends, snapshot_schema_version=3)
    monkeypatch.setattr(screener, "_resolve_quick_ticker", lambda q: "AMZN")
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 215.0})

    import app.services.fundamental_analysis_service as fas

    def _must_not_be_called(ticker):
        raise AssertionError("get_fundamental_analysis must not be called when a v3 snapshot is already usable")
    monkeypatch.setattr(fas, "get_fundamental_analysis", _must_not_be_called)

    import app.services.company_valuation_service as cvs_mod
    async def _get_persisted(ticker, force_fresh=False):
        return persisted
    monkeypatch.setattr(cvs_mod, "get_persisted_valuation", _get_persisted)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["financialTrends"]["revenue"] == [1, 2, 3]
    assert result["financialTrends"]["computedAt"] == "2026-11-20T00:00:00+00:00"


# ─── 2. computedAt is added when financial_trends is real, absent when None ──

def test_computed_at_present_and_iso_parseable_when_trends_real():
    data = _minimal_data_with_trends()
    result = build_company_diagnostic("AXON", data)
    assert result is not None
    assert result["financialTrends"] is not None
    computed_at = result["financialTrends"]["computedAt"]
    assert isinstance(computed_at, str)
    datetime.fromisoformat(computed_at)  # raises if not a real ISO timestamp


def test_computed_at_absent_when_no_revenue_trend():
    data = _minimal_data_with_trends(revenue_trend=[])
    result = build_company_diagnostic("AXON", data)
    assert result is not None
    assert result["financialTrends"] is None  # never a fabricated timestamp on missing data


# ─── 3. a failed live rebuild never wipes an existing financialTrends ───

@pytest.mark.asyncio
async def test_failed_rebuild_preserves_old_financial_trends_unchanged(monkeypatch):
    old_trends = {"years": [2022, 2023, 2024], "revenue": [50, 60, 70], "computedAt": "2026-11-10T00:00:00+00:00"}
    persisted = _persisted_vigente(diagnostic_snapshot={**_OLD_SNAPSHOT, "financialTrends": old_trends})
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data="FAIL")  # live rebuild fails

    persist_calls = {"n": 0}
    async def _spy(*a, **k):
        persist_calls["n"] += 1
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _spy)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["financialTrends"] == old_trends, "last-known-good, never replaced with None/empty on failure"
    assert persist_calls["n"] == 0, "nothing gets persisted when the rebuild produced nothing real to merge"


@pytest.mark.asyncio
async def test_failed_rebuild_with_no_prior_trends_stays_none_not_fabricated(monkeypatch):
    persisted = _persisted_vigente(diagnostic_snapshot=dict(_OLD_SNAPSHOT))  # no financialTrends ever
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data="FAIL")

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result.get("financialTrends") is None, "never fabricated when genuinely never computed"


# ─── 4. persist_diagnostic_snapshot_only's concurrency guard, direct ─────

class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, db):
        self.db = db
        self._filters: dict = {}

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def update(self, data):
        self._update_data = dict(data)
        return self

    def execute(self):
        rows = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
        if hasattr(self, "_update_data"):
            for r in rows:
                r.update(self._update_data)
            return _FakeResult(rows)
        return _FakeResult(rows)


class _FakeDB:
    def __init__(self, rows):
        self.rows = rows

    def table(self, name):
        assert name == "company_valuations"
        return _FakeTable(self)


def test_concurrent_write_with_stale_row_id_returns_false_and_leaves_row_untouched(monkeypatch):
    current_row = {
        "id": "row-NEW-WINS", "ticker": "AMZN", "is_current": True,
        "diagnostic_snapshot": {**_OLD_SNAPSHOT, "financialTrends": {"revenue": [999]}},
        "snapshot_schema_version": 3,
    }
    before = dict(current_row)
    db = _FakeDB([current_row])
    monkeypatch.setattr(cvs, "get_supabase", lambda: db)
    monkeypatch.setattr(cvs, "_invalidate_read_cache", lambda ticker: _async_true())
    monkeypatch.setattr(cvs, "_invalidate_public_diagnostic_cache", lambda ticker: None)

    # This caller read the row back when its id was still "row-OLD-LOST" —
    # a concurrent real valuation republish has since replaced it.
    stale_merge = {**_OLD_SNAPSHOT, "financialTrends": {"revenue": [1, 2, 3]}}
    updated = _run(cvs.persist_diagnostic_snapshot_only("AMZN", stale_merge, 3, expected_row_id="row-OLD-LOST"))

    assert updated is False
    assert db.rows[0] == before, "zero rows matched the stale id — the newer row must be left byte-identical"


def test_concurrent_write_with_matching_row_id_succeeds():
    current_row = {
        "id": "row-1", "ticker": "AMZN", "is_current": True,
        "diagnostic_snapshot": dict(_OLD_SNAPSHOT), "snapshot_schema_version": 2,
    }
    db = _FakeDB([current_row])
    import app.services.company_valuation_service as cvs_mod

    class _Patch:
        def __enter__(self2):
            self2.old_db = cvs_mod.get_supabase
            cvs_mod.get_supabase = lambda: db
            self2.old_inv1 = cvs_mod._invalidate_read_cache
            cvs_mod._invalidate_read_cache = lambda ticker: _async_true()
            self2.old_inv2 = cvs_mod._invalidate_public_diagnostic_cache
            cvs_mod._invalidate_public_diagnostic_cache = lambda ticker: None
            return self2

        def __exit__(self2, *a):
            cvs_mod.get_supabase = self2.old_db
            cvs_mod._invalidate_read_cache = self2.old_inv1
            cvs_mod._invalidate_public_diagnostic_cache = self2.old_inv2

    with _Patch():
        new_snapshot = {**_OLD_SNAPSHOT, "financialTrends": {"revenue": [5, 6, 7], "computedAt": "2026-11-24T00:00:00+00:00"}}
        updated = _run(cvs.persist_diagnostic_snapshot_only("AMZN", new_snapshot, 3, expected_row_id="row-1"))

    assert updated is True
    assert db.rows[0]["diagnostic_snapshot"]["financialTrends"]["revenue"] == [5, 6, 7]
    assert db.rows[0]["snapshot_schema_version"] == 3


# ─── 5. financialTrends availability is independent of validation_status ──

def test_under_review_status_still_computes_real_financial_trends():
    data = _minimal_data_with_trends()
    data["dcf"]["operating_margin_anchor_reliable"] = False
    data["dcf"]["operating_margin_anchor_warning"] = "thin mixed-regime margin anchor"
    result = build_company_diagnostic("AXON", data)
    assert result is not None
    assert result["valuation"]["validationStatus"] == "under_review"
    assert result["financialTrends"]["revenue"] == [100, 110, 125, 140, 160]
    assert result["financialTrends"]["computedAt"] is not None


def test_valid_status_with_no_fiscal_history_has_none_financial_trends():
    # base/current_price kept close (no extreme gap, reliable anchor) so
    # this isolates "no fiscal history -> no financialTrends" from the
    # unrelated anomaly-review-reason gate (see test_company_diagnostic_
    # under_review.py's own extreme-gap case) — this test wants a genuine
    # 'valid' status.
    dcf = {
        "current_price": 200.0, "operating_margin_anchor_reliable": True,
        "gqv_fair_value": {
            "status": "ok",
            "scenarios": {
                "bear": {"fair_value_per_share": 144.0}, "base": {"fair_value_per_share": 180.0},
                "bull": {"fair_value_per_share": 216.0}, "current_price": 200.0,
                "margin_of_safety_pct": -11.0,
            },
            "uncertainty_profile": {"data_confidence": {"score": 70}},
            "reality_gate": {"pass_rate": 80.0}, "classification": "Compounder", "fair_pe": None,
        },
        "scenarios": None, "growth_buildup": {"avg_roic_pct": 15.0},
    }
    data = _minimal_data_with_trends(revenue_trend=[], years=[], dcf=dcf)
    result = build_company_diagnostic("AXON", data)
    assert result is not None
    assert result["valuation"]["validationStatus"] == "valid"
    assert result["financialTrends"] is None
