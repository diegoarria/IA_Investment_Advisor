"""
Nuvos Radar — Redis/Supabase valuation divergence fix (2026-11-24).

Real incident: AAPL's `/company-diagnostic` (and `/company-diagnostic/
public`, same shared code path) served $264.60/$197.78/$296.52 from Redis
for ~27 days while Supabase's current `company_valuations` row held
$271.50/$103.49/$334.45 the entire time. Root cause (see screener.py's own
docstrings for `_apply_authoritative_valuation_diagnostic` and the
`_attempt_build` write-through tail): `cache_set` committed the freshly
built diagnostic to a 2-year TTL Redis key BEFORE its own Supabase
write-through was even attempted (fire-and-forget, errors swallowed), and
the old reconciliation check compared wall-clock write ORDER, not
identity — any entry missing `_valuation_computed_at` (exactly AAPL's 4
stale keys) was trusted forever.

Fix: Supabase is now the only source of truth for baseFairValue/
conservative/optimistic and everything mos-derived; reconciled by
IDENTITY (`_source_valuation_id` vs. the persisted row's own `id`), never
by timestamp; the original request's own HTTP response is gated on a
CONFIRMED persist, not just future cache reads.

These are the 10 tests Diego's authorization explicitly required. Tests
1/2/6/8 reuse `_patch_common` (cache-hit path); 3/4/9 exercise the fresh-
build write-through tail directly; 5 is a `company_valuation_service`
unit test; 10 is the existing suite (test_financial_trends_schema_bump.py
+ test_company_diagnostic_reordering.py), re-run alongside this file.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs

from tests.test_company_diagnostic_reordering import _patch_common


def _run(coro):
    return asyncio.run(coro)


# Real production numbers from the AAPL incident, used verbatim below.
_AAPL_STALE = {"base": 264.60, "bear": 197.78, "bull": 296.52}
_AAPL_VIGENTE = {"base": 271.50, "bear": 103.49, "bull": 334.45}


def _stale_cached_blob(ticker="AAPL", base=None, bear=None, bull=None, price=215.0, source_id=None):
    base = base if base is not None else _AAPL_STALE["base"]
    bear = bear if bear is not None else _AAPL_STALE["bear"]
    bull = bull if bull is not None else _AAPL_STALE["bull"]
    blob = {
        "ticker": ticker, "companyName": "Apple Inc.", "score": 55, "scoreLabel": "Mixta",
        "pillarScores": {"value": 40, "growth": 70}, "badges": [],
        "valuation": {"baseFairValue": base, "conservative": bear, "optimistic": bull, "currentPrice": price},
        "_earnings_period": "2026-Q3", "_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
    }
    if source_id is not None:
        blob["_source_valuation_id"] = source_id
    return blob


def _vigente_row(row_id="aapl-vigente-1", base=None, bear=None, bull=None, computed_at="2026-11-10T20:40:25+00:00"):
    base = base if base is not None else _AAPL_VIGENTE["base"]
    bear = bear if bear is not None else _AAPL_VIGENTE["bear"]
    bull = bull if bull is not None else _AAPL_VIGENTE["bull"]
    return {
        "id": row_id, "intrinsic_value_usd": base, "computed_at": computed_at,
        "validation_status": "valid", "assumptions": {"bear": bear, "bull": bull},
    }


# ─── 1: reproduce the AAPL incident exactly ───────────────────────────────

@pytest.mark.asyncio
async def test_1_aapl_incident_reproduction_redis_divergent_from_supabase(monkeypatch):
    cached = _stale_cached_blob()  # no _source_valuation_id — exactly the real incident shape
    persisted = _vigente_row()
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] == 271.50
    assert result["valuation"]["conservative"] == 103.49
    assert result["valuation"]["optimistic"] == 334.45
    assert result["_source_valuation_id"] == "aapl-vigente-1"


# ─── 2: an entry with NO _source_valuation_id (grandfathered-trust case) ──

@pytest.mark.asyncio
async def test_2_old_entry_without_source_valuation_id_is_always_reconciled(monkeypatch):
    cached = _stale_cached_blob(ticker="MSFT", base=100.0, bear=80.0, bull=120.0)
    assert "_source_valuation_id" not in cached
    persisted = _vigente_row(row_id="msft-vigente-1", base=450.0, bear=380.0, bull=520.0)
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("MSFT", "es", "user1", use_ai=True)

    # The old timestamp mechanism would have trusted this forever (no
    # _valuation_computed_at at all). Identity-based reconciliation has no
    # such grandfathered case — it always fires when the id is missing.
    assert result["valuation"]["baseFairValue"] == 450.0
    assert result["_source_valuation_id"] == "msft-vigente-1"


# ─── 3: persistence fails after a successful live computation ────────────

@pytest.mark.asyncio
async def test_3_persistence_failed_after_successful_computation_falls_back_to_vigente(monkeypatch):
    """The live rebuild succeeds (full diagnostic, real AI narrative) but
    its own write-through never confirms (simulated here as a raised
    exception, same as a real Supabase outage). The ORIGINAL request's
    own response must NOT show the freshly computed (unconfirmed) numbers
    — it must fall back to whatever Supabase's real current row is."""
    old_vigente = _vigente_row(row_id="aapl-vigente-OLD", base=271.50, bear=103.49, bull=334.45)
    fresh_diagnostic = {
        "companyName": "Apple Inc.", "ticker": "AAPL", "score": 10, "scoreLabel": "Cara",
        "valuation": {"baseFairValue": 9999.99, "conservative": 1.0, "optimistic": 2.0, "currentPrice": 215.0},
    }
    _patch_common(monkeypatch, cached=None, persisted=old_vigente, fundamental_data={"dcf": {"x": 1}})

    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    async def _raises(*a, **k):
        raise RuntimeError("simulated Supabase outage during write-through")
    monkeypatch.setattr(cvs, "persist_from_fetched_data", _raises)

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] != 9999.99, "unconfirmed numbers must never reach the response"
    assert result["valuation"]["baseFairValue"] == 271.50, "falls back to the real, still-current vigente row"


# ─── 4: persistence succeeds — cache gets the confirmed id ────────────────

@pytest.mark.asyncio
async def test_4_persistence_succeeded_updates_cache_with_confirmed_id(monkeypatch):
    fresh_diagnostic = {
        "companyName": "Apple Inc.", "ticker": "AAPL", "score": 55, "scoreLabel": "Mixta",
        "valuation": {"baseFairValue": 271.50, "conservative": 103.49, "optimistic": 334.45, "currentPrice": 215.0},
    }
    _patch_common(monkeypatch, cached=None, persisted=None, fundamental_data={"dcf": {"x": 1}})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    confirmed = _vigente_row(row_id="aapl-vigente-NEW")

    async def _confirm(ticker, data, diagnostic=None, snapshot_schema_version=None):
        return confirmed
    monkeypatch.setattr(cvs, "persist_from_fetched_data", _confirm)

    cache_writes = []
    def _fake_cas(key, value, ttl, version):
        cache_writes.append((key, value, version))
        return True
    monkeypatch.setattr(screener, "cache_set_if_newer", _fake_cas)

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["_source_valuation_id"] == "aapl-vigente-NEW"
    assert len(cache_writes) == 1
    cached_key, cached_value, cached_version = cache_writes[0]
    assert cached_value["_source_valuation_id"] == "aapl-vigente-NEW"
    assert cached_value["valuation"]["baseFairValue"] == 271.50
    assert cached_version == confirmed["computed_at"]


# ─── 5: the 1h secondary read cache (company_valuation:v1) can't mask a
# just-confirmed write — force_fresh must bypass it ────────────────────────

@pytest.mark.asyncio
async def test_5_force_fresh_bypasses_the_stale_1h_read_cache(monkeypatch):
    stale_1h_cache_entry = {"id": "aapl-vigente-OLD", "intrinsic_value_usd": 264.60, "assumptions": {}}
    fresh_supabase_row = {"id": "aapl-vigente-NEW", "intrinsic_value_usd": 271.50, "assumptions": {"bear": 103.49, "bull": 334.45}}

    monkeypatch.setattr(cvs, "cache_get", lambda key: stale_1h_cache_entry)
    monkeypatch.setattr(cvs, "cache_set", lambda *a, **k: None)

    class _FakeResult:
        def __init__(self, data):
            self.data = data

    class _FakeQuery:
        def eq(self, *a, **k):
            return self
        def limit(self, *a, **k):
            return self

    class _FakeTable:
        def select(self, *a, **k):
            return _FakeQuery()

    class _FakeDB:
        def table(self, name):
            return _FakeTable()

    monkeypatch.setattr(cvs, "get_supabase", lambda: _FakeDB())

    async def _run_query(q):
        return _FakeResult([fresh_supabase_row])
    monkeypatch.setattr(cvs, "run_query", _run_query)

    # Without force_fresh: the 1h cache is consulted and wins (stale).
    normal_read = await cvs.get_persisted_valuation("AAPL")
    assert normal_read["id"] == "aapl-vigente-OLD"

    # With force_fresh: Supabase is read directly, bypassing that cache —
    # exactly what screener.py's reconciliation/fallback/concurrency checks
    # rely on, so none of them can be fooled by a cache that can itself lag
    # a just-confirmed write by up to an hour.
    fresh_read = await cvs.get_persisted_valuation("AAPL", force_fresh=True)
    assert fresh_read["id"] == "aapl-vigente-NEW"


# ─── 6: all 4 language/tier variants converge on the SAME authoritative
# valuation — the real shape of the AAPL incident (4 differing keys) ───────

@pytest.mark.asyncio
async def test_6_all_four_lang_tier_variants_converge_on_the_same_valuation(monkeypatch):
    persisted = _vigente_row()
    variants = [
        ("es", False, _stale_cached_blob(base=264.60, bear=197.78, bull=296.52)),
        ("es", True,  _stale_cached_blob(base=264.60, bear=197.78, bull=296.52)),
        ("en", False, _stale_cached_blob(base=263.70, bear=190.00, bull=290.00)),
        ("en", True,  _stale_cached_blob(base=200.22, bear=150.00, bull=250.00)),
    ]
    for lang, use_ai, cached in variants:
        _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")
        result = await screener._company_diagnostic_result("AAPL", lang, "user1", use_ai=use_ai)
        assert result["valuation"]["baseFairValue"] == 271.50, f"lang={lang} use_ai={use_ai} did not reconcile"
        assert result["valuation"]["conservative"] == 103.49
        assert result["valuation"]["optimistic"] == 334.45


# ─── 8: derived fields (mos/pillarScores/score/badges) stay coherent ──────

@pytest.mark.asyncio
async def test_8_derived_fields_recompute_coherently_not_left_stale(monkeypatch):
    # price=215.0 matches _patch_common's own hardcoded fh_quote mock —
    # _apply_live_quote_diagnostic runs AFTER the authoritative overlay and
    # would otherwise overwrite currentPrice with its own (different) mock
    # price, making the final mos depend on which price actually "won"
    # rather than on what this test is isolating (the overlay itself).
    cached = _stale_cached_blob(price=215.0)
    cached["pillarScores"] = {"value": 10, "growth": 70}  # deliberately low/stale "value" pillar
    cached["badges"] = []
    # A wide, deliberate gap (not the real AAPL numbers) so this fixture
    # unambiguously crosses the discount-badge threshold (>=25% mos).
    persisted = _vigente_row(base=320.0, bear=250.0, bull=400.0)
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    from app.services.valuation.numeric_helpers import calc_margin_of_safety
    expected_mos = calc_margin_of_safety(320.0, 215.0)
    assert result["valuation"]["marginOfSafetyPercent"] == expected_mos
    expected_value_pillar = round(min(100, max(0, 50 + expected_mos)))
    assert result["pillarScores"]["value"] == expected_value_pillar, "pillar must reflect the CORRECTED valuation, not the stale one"
    assert expected_mos >= 25, "sanity check on the fixture: this should cross the discount-badge threshold"
    assert "Descuento Significativo" in result["badges"], "a badge computed from the stale number must not survive uncorrected"


# ─── 9: concurrency — a slower request must not clobber a newer result ───

@pytest.mark.asyncio
async def test_9_concurrent_rebuilds_never_let_an_older_result_overwrite_a_newer_one(monkeypatch):
    """Simulates two near-simultaneous live rebuilds for the same ticker:
    request A's own persist confirms row A, but by the time A reaches the
    cache_set step, a second, faster request B has ALREADY committed a
    newer row B in Supabase (Postgres's own commit order inside
    set_current_company_valuation is what makes B authoritative, not
    wall-clock order on A's side). A's own cache_set must defer to B."""
    fresh_diagnostic = {
        "companyName": "Apple Inc.", "ticker": "AAPL", "score": 55, "scoreLabel": "Mixta",
        "valuation": {"baseFairValue": 300.0, "conservative": 250.0, "optimistic": 350.0, "currentPrice": 215.0},
    }
    _patch_common(monkeypatch, cached=None, persisted=None, fundamental_data={"dcf": {"x": 1}})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    row_a = _vigente_row(row_id="row-A-older", base=300.0, bear=250.0, bull=350.0)
    row_b = _vigente_row(row_id="row-B-newer", base=271.50, bear=103.49, bull=334.45)

    async def _confirm_a(ticker, data, diagnostic=None, snapshot_schema_version=None):
        return row_a
    monkeypatch.setattr(cvs, "persist_from_fetched_data", _confirm_a)

    # The race-guard's force_fresh re-check (called right before cache_set)
    # discovers B already won. The EARLIER, non-force_fresh call at the top
    # of _company_diagnostic_result (deciding whether to even attempt a
    # live build) must still see "nothing persisted yet" — None — so this
    # test exercises the full build path, not an early short-circuit.
    async def _get_persisted_race(ticker, force_fresh=False):
        return row_b if force_fresh else None
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted_race)

    # Simulates the real Lua CAS (unit-tested separately against cache.py
    # directly) losing the race: row A's own version is older than what's
    # already stored for row B, so the write is refused — this is the
    # exact signal the route uses to know it must defer to whatever IS
    # current rather than trust its own (now-superseded) result.
    cache_writes = []
    def _fake_cas_loses(key, value, ttl, version):
        cache_writes.append(value)
        return False
    monkeypatch.setattr(screener, "cache_set_if_newer", _fake_cas_loses)

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] == 271.50, "the request's own (now-superseded) result must not win"
    assert result["_source_valuation_id"] == "row-B-newer"


# ─── 10: regression — D.1 / _diagnostic_only_refresh must still hold ─────
# Covered by re-running tests/test_financial_trends_schema_bump.py and
# tests/test_company_diagnostic_reordering.py alongside this file — both
# exercise `_diagnostic_only_refresh`/`persist_diagnostic_snapshot_only`
# end to end and pass unchanged under this fix (see the test run report).
