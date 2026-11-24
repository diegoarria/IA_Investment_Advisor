"""
Nuvos Radar — second hardening pass (2026-11-24) on top of the Redis/
Supabase divergence fix (test_redis_supabase_valuation_consistency.py).

The first pass's own final review found 2 residual risks and 2 non-
critical gaps: (1) a Supabase outage during cache-hit reconciliation fell
through to serving Redis's cached numbers unverified, indistinguishable
from a normal success; (2) nothing wrote the reconciled value back to
Redis, so every future hit re-paid the same Supabase round trip forever;
(3) the concurrency guard only narrowed a cross-process race window
(one extra read before cache_set), never closed it — a scheduling delay
between that read and the write could still let an older result win; (4)
only base/bear/bull/mos/score/badges were reconciled — scenarioBreakdown/
fairValueChart/fairPeBreakdown/etc. (sourced from `diagnostic_snapshot.
valuation`) were left behind unexamined.

This file tests the fixes: `_blank_unverified_valuation_diagnostic`
(screener.py), the widened `_VALUATION_DEPENDENT_SUBFIELDS` overlay in
`_apply_authoritative_valuation_diagnostic`, `cache_set_if_newer`
(app/core/cache.py, atomic Redis compare-and-swap keyed on the
authoritative row's own `computed_at`), and the self-heal write-back on
a successful cache-hit reconciliation.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs
from app.core import cache as cache_module

from tests.test_company_diagnostic_reordering import _patch_common
from tests.test_redis_supabase_valuation_consistency import _stale_cached_blob, _vigente_row


def _run(coro):
    return asyncio.run(coro)


# ─── 1 & 2: Supabase outage during cache-hit — never serve an unverified
# number as if it were current ──────────────────────────────────────────

@pytest.mark.asyncio
async def test_1_and_2_supabase_unavailable_during_cache_hit_blanks_unverified_fields(monkeypatch):
    cached = _stale_cached_blob()  # real incident shape — no _source_valuation_id
    _patch_common(monkeypatch, cached=cached, persisted=None, earnings_period="2026-Q3")

    async def _raises(ticker, force_fresh=False):
        raise RuntimeError("simulated Supabase outage")
    monkeypatch.setattr(cvs, "get_persisted_valuation", _raises)

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuationVerified"] is False
    assert result["valuationUnavailableReason"] == "supabase_unreachable"
    for field in ("baseFairValue", "conservative", "optimistic", "marginOfSafetyPercent"):
        assert result["valuation"][field] is None, f"{field} must never present an unverified number as current"
    assert result["score"] is None
    assert result["scoreLabel"] is None
    # Non-numeric/educational content stays available — the outage only
    # makes the FINANCIAL numbers unverifiable, nothing else.
    assert result["companyName"] == "Apple Inc."


# ─── 1b (follow-up fix, adversarial-audit critical finding): Supabase
# answers normally with "no vigente row" (None, no exception) — this is
# NOT the same as a Supabase outage and was NOT caught by the fix above.
# Every `company_diagnostic:v10:*` entry already in production Redis
# today falls into exactly this shape (cached by the pre-this-fix code,
# which never confirmed persistence before caching), so this is the
# single most realistic path to a user actually receiving an unverified
# number today — not the rarer "Supabase is down" case. ────────────────

@pytest.mark.asyncio
async def test_1b_supabase_answers_none_without_exception_blanks_unverified_fields(monkeypatch):
    cached = _stale_cached_blob()  # real incident shape — no _source_valuation_id
    # persisted=None here means _patch_common's own default mock for
    # get_persisted_valuation returns None WITHOUT raising — exactly
    # "Supabase responde None, sin excepción", not an outage.
    _patch_common(monkeypatch, cached=cached, persisted=None, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuationVerified"] is False
    assert result["valuationUnavailableReason"] == "no_persisted_valuation"
    for field in ("baseFairValue", "conservative", "optimistic", "marginOfSafetyPercent"):
        assert result["valuation"][field] is None, f"{field} must never present an unverified number as current"
    assert result["score"] is None
    assert result["scoreLabel"] is None
    # Non-numeric/educational content stays available.
    assert result["companyName"] == "Apple Inc."


@pytest.mark.asyncio
async def test_1c_a_row_whose_id_no_longer_matches_also_fails_safely(monkeypatch):
    """Diego: 'si existe un _source_valuation_id anterior y ahora no se
    encuentra una fila vigente, también debe fallar de forma segura' —
    same assertion as 1b, but starting from an entry that WAS previously
    verified (carries a real _source_valuation_id) and has since lost its
    vigente row entirely — not just a never-verified legacy entry."""
    cached = _stale_cached_blob(source_id="aapl-vigente-OLD")
    _patch_common(monkeypatch, cached=cached, persisted=None, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuationVerified"] is False
    assert result["valuationUnavailableReason"] == "no_persisted_valuation"
    assert result["valuation"]["baseFairValue"] is None


# ─── 3: scenarioBreakdown / fairValueChart coherent after reconciliation ──

@pytest.mark.asyncio
async def test_3_scenario_breakdown_and_fair_value_chart_reconciled_from_snapshot(monkeypatch):
    cached = _stale_cached_blob()
    cached["valuation"]["scenarioBreakdown"] = {"base": {"eps": 1.0, "fair_pe": 264.60}}  # stale, mismatched
    cached["valuation"]["fairValueChart"] = {"bands": ["old-band-data"]}
    persisted = _vigente_row()
    persisted["diagnostic_snapshot"] = {
        "valuation": {
            "scenarioBreakdown": {"base": {"eps": 10.0, "fair_pe": 27.15}},
            "fairValueChart": {"bands": ["new-correct-band-data"]},
            "fairPeBreakdown": {"fairPe": 27.15},
        },
    }
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuation"]["scenarioBreakdown"] == {"base": {"eps": 10.0, "fair_pe": 27.15}}
    assert result["valuation"]["fairValueChart"] == {"bands": ["new-correct-band-data"]}
    assert result["valuation"]["fairPeBreakdown"] == {"fairPe": 27.15}


@pytest.mark.asyncio
async def test_3b_scenario_breakdown_blanked_not_left_stale_when_no_snapshot_exists(monkeypatch):
    """If the authoritative row has no diagnostic_snapshot at all (a pure
    numeric backfill row, for example), there is nothing trustworthy to
    show for these fields — they must be blanked, never left as the old,
    now-mismatched values from a DIFFERENT row."""
    cached = _stale_cached_blob()
    cached["valuation"]["scenarioBreakdown"] = {"base": {"eps": 1.0, "fair_pe": 264.60}}
    persisted = _vigente_row()  # no diagnostic_snapshot key at all
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert result["valuation"]["scenarioBreakdown"] is None
    assert result["valuation"]["baseFairValue"] == 271.50  # the number itself still reconciles correctly


# ─── 5: Redis self-heals after a successful reconciliation ───────────────

@pytest.mark.asyncio
async def test_5_redis_self_heals_after_successful_reconciliation(monkeypatch):
    cached = _stale_cached_blob()
    persisted = _vigente_row()
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    writes = []
    def _fake_cas(key, value, ttl, version):
        writes.append((key, value, version))
        return True
    monkeypatch.setattr(screener, "cache_set_if_newer", _fake_cas)

    await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert len(writes) == 1, "a mismatch found on a cache-hit must write the correction back, exactly once"
    key, value, version = writes[0]
    assert value["_source_valuation_id"] == "aapl-vigente-1"
    assert value["valuation"]["baseFairValue"] == 271.50
    assert version == persisted["computed_at"]


@pytest.mark.asyncio
async def test_5b_no_self_heal_write_when_already_authoritative(monkeypatch):
    """A cache hit that's ALREADY correctly reconciled (matching
    _source_valuation_id) must not pay a redundant Redis write every time
    it's visited — only an actual correction triggers the self-heal."""
    persisted = _vigente_row()
    cached = _stale_cached_blob(source_id="aapl-vigente-1", base=271.50, bear=103.49, bull=334.45)
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    writes = []
    monkeypatch.setattr(screener, "cache_set_if_newer", lambda *a, **k: writes.append(1) or True)

    await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)

    assert len(writes) == 0


# ─── 6: two workers publishing simultaneously — CAS primitive itself ──────

def test_6_cache_set_if_newer_never_lets_an_older_version_overwrite_a_newer_one():
    """Direct test of app/core/cache.py's real compare-and-swap primitive
    (in-memory fallback branch — no REDIS_URL is configured in this local
    dev environment, confirmed earlier in this investigation, so this
    exercises the exact same comparison semantics the Lua script uses,
    just without a live Redis round trip). Simulates worker B publishing
    first (newer version), then worker A's slower publish (older version)
    arriving after — A's write must be refused."""
    key = "test:cas:AAPL"
    cache_module._mem.pop(key, None)
    cache_module._mem_versions.pop(key, None)

    wrote_b = cache_module.cache_set_if_newer(key, {"base": 271.50}, ttl=60, version="2026-11-10T20:40:25+00:00")
    assert wrote_b is True

    wrote_a_late = cache_module.cache_set_if_newer(key, {"base": 300.0}, ttl=60, version="2026-11-05T00:00:00+00:00")
    assert wrote_a_late is False, "an OLDER version must never overwrite a NEWER one already stored"

    stored_value, _ = cache_module._mem[key]
    assert stored_value == {"base": 271.50}, "Redis (or its in-memory fallback) must still hold the NEWER value"

    # The reverse order (truly newer arrives after) must still succeed.
    wrote_newer_still = cache_module.cache_set_if_newer(key, {"base": 280.0}, ttl=60, version="2026-11-15T00:00:00+00:00")
    assert wrote_newer_still is True
    stored_value, _ = cache_module._mem[key]
    assert stored_value == {"base": 280.0}

    cache_module._mem.pop(key, None)
    cache_module._mem_versions.pop(key, None)


# ─── 7: recovery after a failure during publish ──────────────────────────

@pytest.mark.asyncio
async def test_7_recovery_after_a_publish_failure_on_a_later_request(monkeypatch):
    """A first request's persist fails (simulated outage); a SECOND,
    independent request for the same ticker right after must recover
    normally — the failure must not leave the system stuck."""
    fresh_diagnostic = {
        "companyName": "Apple Inc.", "ticker": "AAPL", "score": 55, "scoreLabel": "Mixta",
        "valuation": {"baseFairValue": 271.50, "conservative": 103.49, "optimistic": 334.45, "currentPrice": 215.0},
    }
    # persisted=None throughout (not an existing vigente row): a presentable
    # existing valuation would route through the D.1 `_diagnostic_only_
    # refresh` guard instead of the fresh-build path this test targets —
    # this fixture is deliberately a true first-ever-computation scenario.
    _patch_common(monkeypatch, cached=None, persisted=None, fundamental_data={"dcf": {"x": 1}})
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    attempts = {"n": 0}
    confirmed_new = _vigente_row(row_id="aapl-vigente-NEW")

    async def _fails_once_then_succeeds(ticker, data, diagnostic=None, snapshot_schema_version=None):
        # The real persist_from_fetched_data always catches its own
        # exceptions internally and returns None on failure (see its own
        # docstring) — never raises past its boundary. This mock matches
        # that real contract rather than a raise, which the route has no
        # reason to guard against separately.
        attempts["n"] += 1
        if attempts["n"] == 1:
            return None
        return confirmed_new
    monkeypatch.setattr(cvs, "persist_from_fetched_data", _fails_once_then_succeeds)
    monkeypatch.setattr(screener, "cache_set_if_newer", lambda *a, **k: True)

    first = await screener._company_diagnostic_result("AAPL", "es", "user1", use_ai=True)
    first_valuation = first.get("valuation") or {}
    assert first_valuation.get("baseFairValue") is None, "nothing confirmed yet, nothing to fall back to — never the unconfirmed 271.50"

    second = await screener._company_diagnostic_result("AAPL", "es", "user2", use_ai=True)
    assert second["_source_valuation_id"] == "aapl-vigente-NEW"
    assert second["valuation"]["baseFairValue"] == 271.50
    assert attempts["n"] == 2


# ─── 8: the four AAPL variants still converge, now also verified ────────

@pytest.mark.asyncio
async def test_8_four_variants_still_converge_and_are_marked_verified(monkeypatch):
    persisted = _vigente_row()
    persisted["diagnostic_snapshot"] = {"valuation": {"scenarioBreakdown": {"base": {"eps": 10.0}}}}
    variants = [
        ("es", False, _stale_cached_blob(base=264.60, bear=197.78, bull=296.52)),
        ("es", True,  _stale_cached_blob(base=264.60, bear=197.78, bull=296.52)),
        ("en", False, _stale_cached_blob(base=263.70, bear=190.00, bull=290.00)),
        ("en", True,  _stale_cached_blob(base=200.22, bear=150.00, bull=250.00)),
    ]
    for lang, use_ai, cached in variants:
        _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")
        monkeypatch.setattr(screener, "cache_set_if_newer", lambda *a, **k: True)
        result = await screener._company_diagnostic_result("AAPL", lang, "user1", use_ai=use_ai)
        assert result["valuation"]["baseFairValue"] == 271.50, f"lang={lang} use_ai={use_ai}"
        assert result["valuationVerified"] is True
        assert result["valuation"]["scenarioBreakdown"] == {"base": {"eps": 10.0}}
