"""
Nuvos Radar P1 fix (2026-11-24) + critical follow-up.

Part 1 (original fix): _DIAGNOSTIC_SHAPE_VERSION (screener.py, renamed from
_DIAGNOSTIC_SCHEMA_VERSION) was bumped 2->3 because `financialTrends`
(company_diagnostic_service.py, added 2026-11-15/16) was introduced
without bumping it, so pre-11-16 snapshots were served as "fresh" despite
genuinely lacking the field.

Part 2 (this file, critical follow-up — Diego: "no quiero desplegar ese
comportamiento"): the naive fix for Part 1 made EVERY shape-version
mismatch fall through to a full live rebuild (get_fundamental_analysis +
build_company_diagnostic, with live market inputs) followed by a
fire-and-forget persist_from_fetched_data -> persist_valuation ->
set_current_company_valuation, which silently REPLACES the ticker's
vigente intrinsic_value_usd/assumptions/methodology/model_version/
financial_report_period/validation_status — with zero formula change,
purely from fresher market inputs. These tests prove the real fix:
_diagnostic_only_refresh (screener.py) + persist_diagnostic_snapshot_only
(company_valuation_service.py) refresh ONLY _DIAGNOSTIC_ONLY_FIELDS
(financialTrends) when a presentable valuation already exists, and NEVER
call persist_valuation/the RPC, NEVER let the freshly (and discarded)
computed DCF numbers reach the user, and resolve correctly under
concurrency and under non-'valid' statuses.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs

from tests.test_company_diagnostic_reordering import _patch_common


def _run(coro):
    return asyncio.run(coro)


def test_bump_is_exactly_what_was_authorized():
    assert screener._DIAGNOSTIC_SHAPE_VERSION == 3


def test_shape_and_valuation_versions_are_genuinely_independent_entities():
    """I: the two versions are compared and persisted independently — not
    one column pretending to be two things. _DIAGNOSTIC_SHAPE_VERSION (an
    int, governs ONLY snapshot_schema_version/diagnostic_snapshot) and
    MODEL_VERSION (a free-text label, governs ONLY model_version/
    intrinsic_value_usd/assumptions/methodology/validation_status) are
    different types, different columns, different constants — bumping one
    has zero representation in the other."""
    assert isinstance(screener._DIAGNOSTIC_SHAPE_VERSION, int)
    assert isinstance(cvs.MODEL_VERSION, str)
    assert screener._DIAGNOSTIC_SHAPE_VERSION == cvs._DIAGNOSTIC_SHAPE_VERSION_FOR_BACKFILL


# ─── A, D, E: diagnostic-only refresh updates financialTrends WITHOUT
# letting the freshly (and discarded) computed DCF contradict the vigente
# valuation ──────────────────────────────────────────────────────────────

_OLD_SNAPSHOT = {
    "companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
    "pillarScores": {"value": 60}, "badges": ["Calidad"],
    "competitorComparison": {"rows": ["real peer data"]},
    "valuation": {"baseFairValue": 70.0, "conservative": 50.0, "optimistic": 90.0, "currentPrice": 65.0},
    # deliberately absent: financialTrends
}


def _persisted_vigente(**overrides):
    base = {
        "id": "row-vigente-1",
        "intrinsic_value_usd": 70.0, "computed_at": "2026-01-01T00:00:00+00:00",
        "validation_status": "valid", "assumptions": {"bear": 50.0, "bull": 90.0},
        "methodology": "gqv", "model_version": cvs.MODEL_VERSION, "financial_report_period": "2026-Q3",
        "diagnostic_snapshot": dict(_OLD_SNAPSHOT),
        "snapshot_schema_version": 2,  # pre-bump — stale shape
    }
    base.update(overrides)
    return base


@pytest.mark.asyncio
async def test_A_shape_mismatch_updates_financial_trends(monkeypatch):
    persisted = _persisted_vigente()
    fake_fundamental_data = {"company_name": "Amazon.com"}
    # A DELIBERATELY different, bogus valuation — proves it gets discarded.
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 999, "scoreLabel": "BOGUS",
        "valuation": {"baseFairValue": 999999.0},
        "financialTrends": {"revenue": [100, 110, 125]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data=fake_fundamental_data)

    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    persisted_calls = {"n": 0}
    async def _spy_persist_diag(ticker, snapshot, shape_version, expected_row_id):
        persisted_calls["n"] += 1
        assert expected_row_id == "row-vigente-1"
        assert shape_version == screener._DIAGNOSTIC_SHAPE_VERSION
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _spy_persist_diag)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    # _earningsPeriodAsOf: stamped by the recomputation-skip follow-up
    # (2026-11-24) — the same freshness signal `_patch_common`'s mocked
    # `_latest_reported_earnings_period` returns, reused here instead of a
    # second Finnhub call in the same request.
    assert result["financialTrends"] == {"revenue": [100, 110, 125], "_earningsPeriodAsOf": "2026-Q3"}  # A
    assert persisted_calls["n"] == 1


@pytest.mark.asyncio
async def test_D_fresh_dcf_never_substitutes_the_vigente_valuation(monkeypatch):
    persisted = _persisted_vigente()
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 1, "scoreLabel": "Cara",
        "valuation": {"baseFairValue": 1234.0, "conservative": 1000.0, "optimistic": 1500.0, "currentPrice": 65.0},
        "financialTrends": {"revenue": [1, 2, 3]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] == 70.0, "the vigente value, never the discarded fresh DCF"
    assert result["valuation"]["conservative"] == 50.0
    assert result["valuation"]["optimistic"] == 90.0


async def _async_true():
    return True


@pytest.mark.asyncio
async def test_E_derived_fields_not_contradictory(monkeypatch):
    """score/pillarScores/badges/competitorComparison are ALSO derived
    from/aligned with the vigente margin-of-safety — a diagnostic-only
    refresh must carry those from the OLD snapshot too, not just
    valuation.*, or the card would show a bogus score next to a real
    fair-value number."""
    persisted = _persisted_vigente()
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 1, "scoreLabel": "Cara",
        "pillarScores": {"value": 1}, "badges": ["BOGUS"],
        "competitorComparison": {"rows": ["bogus peer data"]},
        "valuation": {"baseFairValue": 1234.0},
        "financialTrends": {"revenue": [1, 2, 3]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())
    # Same price the old snapshot's own valuation.currentPrice already had —
    # isolates this test to "did the BOGUS fresh diagnostic leak in", not the
    # separate (legitimate, pre-existing) mos-consistency price overlay.
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 65.0})

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    from app.services.valuation.numeric_helpers import calc_margin_of_safety
    expected_mos = calc_margin_of_safety(70.0, 65.0)  # derived from the PROTECTED base_fv, never the bogus 1234
    expected_score = round(min(100, max(0, 50 + expected_mos)))
    assert result["score"] == expected_score != 1
    assert result["pillarScores"] == {"value": expected_score}
    assert result["badges"] == ["Calidad"], "never the bogus ['BOGUS'] badge"
    assert result["competitorComparison"] == {"rows": ["real peer data"]}, "never the bogus peer data"
    assert result["financialTrends"] == {"revenue": [1, 2, 3], "_earningsPeriodAsOf": "2026-Q3"}  # the one field that DOES refresh


# ─── C: persist_valuation / set_current_company_valuation never invoked ──

@pytest.mark.asyncio
async def test_C_persist_valuation_never_invoked_on_diagnostic_only_refresh(monkeypatch):
    persisted = _persisted_vigente()
    fresh_diagnostic = {"companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
                         "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [1]}}
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    async def _fail(*a, **k):
        raise AssertionError("persist_valuation must never be called during a diagnostic-only refresh")
    monkeypatch.setattr(cvs, "persist_valuation", _fail)

    def _fail_sync(*a, **k):
        raise AssertionError("persist_from_fetched_data must never be called during a diagnostic-only refresh")
    monkeypatch.setattr(cvs, "persist_from_fetched_data", _fail_sync)

    await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)
    # No exception raised above is the assertion — persist_valuation/persist_from_fetched_data
    # were never reached.


# ─── B: exact columns stay byte-identical, proven against the real
# persistence layer (not just the route's own copy of `persisted`) ───────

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


def test_B_valuation_columns_byte_identical_after_diagnostic_only_write(monkeypatch):
    protected = {
        "id": "row-1", "ticker": "AMZN", "is_current": True,
        "intrinsic_value_usd": 70.0, "assumptions": {"bear": 50.0, "bull": 90.0},
        "methodology": "gqv", "model_version": "v1", "financial_report_period": "2026-Q3",
        "validation_status": "valid",
        "diagnostic_snapshot": dict(_OLD_SNAPSHOT), "snapshot_schema_version": 2,
    }
    before = dict(protected)
    db = _FakeDB([protected])
    monkeypatch.setattr(cvs, "get_supabase", lambda: db)
    monkeypatch.setattr(cvs, "_invalidate_read_cache", lambda ticker: _async_true())
    monkeypatch.setattr(cvs, "_invalidate_public_diagnostic_cache", lambda ticker: None)

    new_snapshot = {**_OLD_SNAPSHOT, "financialTrends": {"revenue": [1, 2, 3]}}
    updated = _run(cvs.persist_diagnostic_snapshot_only("AMZN", new_snapshot, 3, expected_row_id="row-1"))

    assert updated is True
    row = db.rows[0]
    for field in ("intrinsic_value_usd", "assumptions", "methodology", "model_version",
                  "financial_report_period", "validation_status"):
        assert row[field] == before[field], f"{field} must stay byte-identical"
    assert row["diagnostic_snapshot"]["financialTrends"] == {"revenue": [1, 2, 3]}
    assert row["snapshot_schema_version"] == 3


# ─── F: a ticker with NO vigente row still follows the real initial
# valuation flow, unaffected by the guard ─────────────────────────────────

@pytest.mark.asyncio
async def test_F_no_persisted_row_follows_initial_valuation_flow(monkeypatch):
    fresh_diagnostic = {
        "companyName": "Brand New Co", "ticker": "AMZN", "score": 55, "scoreLabel": "Mixta",
        "valuation": {"baseFairValue": 42.0}, "financialTrends": {"revenue": [1]},
    }
    _patch_common(monkeypatch, cached=None, persisted=None, fundamental_data={"x": 1})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    diag_only_calls = {"n": 0}
    async def _should_not_be_called(*a, **k):
        diag_only_calls["n"] += 1
        return True
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _should_not_be_called)

    # 2026-11-24 Redis/Supabase divergence fix: the route now AWAITS this
    # write-through and only serves the fresh numbers once it confirms —
    # this test is about the D.1 guard (above), not persistence itself, so
    # fake a successful confirmation with the same id/numbers the fresh
    # diagnostic already has, same as a real first-ever computation would.
    async def _confirmed(ticker, data, diagnostic=None, snapshot_schema_version=None):
        return {"id": "new-row-1", "intrinsic_value_usd": 42.0, "assumptions": {}}
    monkeypatch.setattr(cvs, "persist_from_fetched_data", _confirmed)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert diag_only_calls["n"] == 0, "no vigente row to protect — the guard must not engage"
    assert result["valuation"]["baseFairValue"] == 42.0, "the real, first-ever computed value is used"
    assert result["_source_valuation_id"] == "new-row-1", "confirmed persistence's own id becomes the source of truth"


# ─── G: under_review / insufficient_data are preserved, never upgraded ───

@pytest.mark.asyncio
async def test_G_under_review_status_preserved_not_upgraded(monkeypatch):
    persisted = _persisted_vigente(
        validation_status="under_review", error_detail="thin mixed-regime margin anchor",
    )
    fresh_diagnostic = {"companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
                         "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [1]}}
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["validationStatus"] == "under_review"
    assert result["reviewReason"] == "thin mixed-regime margin anchor"
    assert result["financialTrends"] == {"revenue": [1], "_earningsPeriodAsOf": "2026-Q3"}


@pytest.mark.asyncio
async def test_G_insufficient_data_status_preserved_not_upgraded(monkeypatch):
    persisted = _persisted_vigente(validation_status="insufficient_data", error_detail="no dcf block")
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data="FAIL")  # provider fails too

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["validationStatus"] == "insufficient_data"


# ─── H: a concurrent valuation republish during the refresh is never
# clobbered by the stale diagnostic-only merge ────────────────────────────

@pytest.mark.asyncio
async def test_H_concurrent_republish_during_refresh_is_never_overwritten(monkeypatch):
    stale_persisted = _persisted_vigente(id="row-OLD")
    newer_persisted = _persisted_vigente(
        id="row-NEW", intrinsic_value_usd=250.0, computed_at="2026-11-24T12:00:00+00:00",
        assumptions={"bear": 200.0, "bull": 300.0},
        diagnostic_snapshot={**_OLD_SNAPSHOT, "valuation": {"baseFairValue": 250.0}},
        snapshot_schema_version=3,  # the republish already carries the current shape
    )
    fresh_diagnostic = {"companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
                         "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [1]}}

    monkeypatch.setattr(screener, "_resolve_quick_ticker", lambda q: "AMZN")
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 215.0})
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: "2026-Q3")

    calls = {"n": 0}
    async def _get_persisted(ticker, force_fresh=False):
        calls["n"] += 1
        return stale_persisted if calls["n"] == 1 else newer_persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    import app.services.fundamental_analysis_service as fas
    monkeypatch.setattr(fas, "get_fundamental_analysis", lambda ticker: {"x": 1})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))
    import app.services.ai_service as ai_service
    async def _narrative(**kwargs):
        return None
    monkeypatch.setattr(ai_service, "generate_company_diagnostic_narrative", _narrative)

    # Simulates the UPDATE matching 0 rows because row-OLD is no longer current.
    async def _lost_race(ticker, snapshot, shape_version, expected_row_id):
        assert expected_row_id == "row-OLD"
        return False
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", _lost_race)

    async def _fail_persist_valuation(*a, **k):
        raise AssertionError("must not call persist_valuation even after losing the race")
    monkeypatch.setattr(cvs, "persist_valuation", _fail_persist_valuation)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] == 250.0, "serves the NEWER republished value, never the stale merge"
    assert calls["n"] == 2, "re-read the persisted row after losing the race"


# ─── J: the backfill job's own classification respects the same
# shape/valuation separation (pre-existing design, confirmed not broken) ──

class _FakeBackfillTable:
    def __init__(self, db):
        self.db = db
        self._filters: dict = {}
        self._in_filters: dict = {}

    def select(self, *_a, **_k):
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def in_(self, field, values):
        self._in_filters[field] = set(values)
        return self

    def execute(self):
        rows = [r for r in self.db.rows if all(r.get(k) == v for k, v in self._filters.items())]
        for field, values in self._in_filters.items():
            rows = [r for r in rows if r.get(field) in values]
        return _FakeResult(rows)


class _FakeBackfillDB:
    def __init__(self, rows):
        self.rows = rows

    def table(self, name):
        return _FakeBackfillTable(self)


def test_J_backfill_classification_treats_shape_and_valuation_independently(monkeypatch):
    rows = [
        {  # current MODEL_VERSION, STALE shape -> missing_snapshot, not "stale"
            "ticker": "AAA", "is_current": True, "validation_status": "valid", "model_version": cvs.MODEL_VERSION,
            "next_retry_at": None, "diagnostic_snapshot": {"x": 1}, "snapshot_schema_version": 2,
        },
        {  # STALE MODEL_VERSION, current shape -> "stale", regardless of shape being current
            "ticker": "BBB", "is_current": True, "validation_status": "valid", "model_version": "v0-ancient",
            "next_retry_at": None, "diagnostic_snapshot": {"x": 1},
            "snapshot_schema_version": cvs._DIAGNOSTIC_SHAPE_VERSION_FOR_BACKFILL,
        },
    ]
    db = _FakeBackfillDB(rows)
    monkeypatch.setattr(cvs, "get_supabase", lambda: db)

    buckets = _run(cvs.get_pending_tickers(["AAA", "BBB"], full_snapshot=True))

    assert "AAA" in buckets["missing_snapshot"]
    assert "AAA" not in buckets["stale"]
    assert "BBB" in buckets["stale"]
    assert "BBB" not in buckets["missing_snapshot"]
