"""
_company_diagnostic_result (screener.py) — 2026-10-21 reordering, Nuvos
Radar structural audit: a valid, current persisted valuation (company_
valuations) must be checked BEFORE the live build, so it can short-
circuit the retry+2.5s-backoff instead of only being consulted after
both live attempts already failed. Confirmed live this is what made
AMZN's total request latency exceed what a client/proxy would wait for,
hiding a perfectly good persisted valuation behind a timeout.

A stale-but-full cached diagnostic still outranks a valuation_only
fallback (real narrative/scores beat just a number), so it's checked
first when both exist.
"""
import asyncio

import pytest

import app.api.routes.screener as screener


def _run(coro):
    return asyncio.run(coro)


async def _drain_background_tasks(tasks_before):
    """2026-11-25 (Fase 1, activación de las 53 empresas): when `persisted`
    carries an old_snapshot, `_diagnostic_only_refresh` now serves it
    immediately and runs its rebuild+merge+persist in the background
    (asyncio.create_task) instead of blocking the request on it — see
    screener.py's _diagnostic_only_refresh docstring. Tests that want to
    assert on that background work's side effects (a persist call, a
    provider fetch count) must let it finish first; this awaits whatever
    task(s) got created during the call, which `tasks_before` (an
    `asyncio.all_tasks()` snapshot taken right before the call) excludes."""
    pending = asyncio.all_tasks() - tasks_before - {asyncio.current_task()}
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)


def _patch_common(monkeypatch, *, cached=None, persisted=None, fundamental_data="FAIL", earnings_period="2026-Q3"):
    """fundamental_data="FAIL" means get_fundamental_analysis returns None
    (the live build fails); any other value is returned as-is and
    build_company_diagnostic succeeds with it."""
    monkeypatch.setattr(screener, "_resolve_quick_ticker", lambda q: "AMZN")
    # Key-aware, not a blanket "any key returns `cached`" stub: real Redis
    # obviously distinguishes keys, and the 2026-11-25 reconciliation-
    # marker fix (see _RECONCILE_MARKER_TTL in screener.py) added a SECOND
    # cache_get call per request (the marker key) that must come back
    # empty here — these tests exist specifically to exercise the
    # reconciliation path on every call, never to have it skipped because
    # a marker "happened to" look present.
    monkeypatch.setattr(screener, "cache_get", lambda key: None if key.startswith("company_diagnostic_reconciled:") else cached)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 215.0})
    monkeypatch.setattr(screener, "_latest_reported_earnings_period", lambda ticker: earnings_period)

    import app.services.company_valuation_service as cvs
    async def _get_persisted(ticker, force_fresh=False):
        return persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    import app.services.fundamental_analysis_service as fas
    def _get_fundamental(ticker):
        return None if fundamental_data == "FAIL" else fundamental_data
    monkeypatch.setattr(fas, "get_fundamental_analysis", _get_fundamental)

    import app.services.company_diagnostic_service as cds
    def _build(ticker, data, lang):
        return None  # live build always fails in these tests — we're testing the FALLBACK ordering
    monkeypatch.setattr(cds, "build_company_diagnostic", _build)

    import app.services.ai_service as ai_service
    async def _narrative(**kwargs):
        return None
    monkeypatch.setattr(ai_service, "generate_company_diagnostic_narrative", _narrative)


@pytest.mark.asyncio
async def test_fresh_persisted_valuation_skips_the_retry_entirely(monkeypatch):
    persisted = {
        "intrinsic_value_usd": 215.90, "computed_at": "2026-10-21T05:24:44+00:00",
        "validation_status": "valid", "assumptions": {"bear": 180.0, "bull": 260.0},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted)

    attempts = {"n": 0}
    sleeps = {"n": 0}
    orig_attempt = None

    async def _counting_sleep(seconds):
        sleeps["n"] += 1

    monkeypatch.setattr(asyncio, "sleep", _counting_sleep)

    import app.services.fundamental_analysis_service as fas
    def _counting_fundamental(ticker):
        attempts["n"] += 1
        return None
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting_fundamental)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["dataAvailability"] == "valuation_only"
    assert result["valuation"]["baseFairValue"] == 215.90
    assert attempts["n"] == 1, "must not retry the live build when a fresh persisted valuation is already in hand"
    assert sleeps["n"] == 0, "must not wait out the 2.5s backoff when it's skipping the retry"


@pytest.mark.asyncio
async def test_no_persisted_valuation_still_retries_once(monkeypatch):
    _patch_common(monkeypatch, cached=None, persisted=None)

    attempts = {"n": 0}
    sleeps = {"n": 0}

    async def _counting_sleep(seconds):
        sleeps["n"] += 1

    monkeypatch.setattr(asyncio, "sleep", _counting_sleep)

    import app.services.fundamental_analysis_service as fas
    def _counting_fundamental(ticker):
        attempts["n"] += 1
        return None
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting_fundamental)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["dataAvailability"] == "unavailable"
    assert attempts["n"] == 2, "with nothing to fall back to, the existing retry-once behavior must be preserved"
    assert sleeps["n"] == 1


@pytest.mark.asyncio
async def test_cache_hit_with_stale_earnings_period_is_served_immediately_not_rebuilt(monkeypatch):
    """2026-11-10 P0 latency fix: `_latest_reported_earnings_period` used to
    run on every cache hit and, on a mismatch, forced an immediate rebuild
    attempt (the old version of this test exercised exactly that, expecting
    a `stale=True` result once the forced rebuild failed). That inline
    check is gone — new-earnings-report detection moved to a scheduled
    sweep (job_refresh_company_diagnostic_earnings_freshness in worker.py),
    so a cache hit now returns immediately regardless of `_earnings_period`,
    with no rebuild attempt and no `stale` flag. The `_latest_reported_
    earnings_period` mock below is set to a DIFFERENT value than the
    cached entry's own field specifically to prove it's no longer even
    consulted on this path."""
    cached = {
        "ticker": "AMZN", "companyName": "Amazon", "score": 82, "scoreLabel": "Sólida",
        "_earnings_period": "2026-Q2",  # deliberately mismatched vs earnings_period="2026-Q3" below
        "_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
    }
    persisted = {
        "id": "amzn-vigente-1",  # a real persisted row always has one — required since the
        # 2026-11-24 follow-up fix blanks any reconciliation result missing an `id`
        "intrinsic_value_usd": 215.90, "computed_at": "2026-10-21T05:24:44+00:00",
        "validation_status": "valid", "assumptions": {},
    }
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    async def _fail_sleep(seconds):
        raise AssertionError("must not sleep/retry on a plain cache hit")
    monkeypatch.setattr(asyncio, "sleep", _fail_sleep)

    import app.services.fundamental_analysis_service as fas
    attempts = {"n": 0}
    def _counting_fundamental(ticker):
        attempts["n"] += 1
        return None
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting_fundamental)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert attempts["n"] == 0, "a cache hit must never trigger a live rebuild attempt just because _earnings_period differs"
    assert result.get("stale") is not True
    assert result["score"] == 82  # served straight from cache, untouched


@pytest.mark.asyncio
async def test_identity_reconciliation_overlays_authoritative_valuation_on_cache_hit(monkeypatch):
    """REPLACES the retired 2026-10-30 `_valuation_computed_at` timestamp
    backstop test. 2026-11-24 (Redis/Supabase divergence incident, AAPL):
    that mechanism compared WRITE ORDER, so a Redis entry whose own
    Supabase write-through silently failed could still out-rank a real,
    older-but-confirmed persisted row — and any entry with no stamp at
    all (exactly AAPL's real 4 stale keys) was trusted unconditionally.
    This is its replacement, `_apply_authoritative_valuation_diagnostic`:
    IDENTITY-based (`_source_valuation_id` vs. the persisted row's own
    `id`), fires on EVERY cache hit, including — deliberately — one with
    no `_source_valuation_id` at all. Reconciles the rich cached shape IN
    PLACE (keeps the narrative/competitor data) rather than discarding it
    for a cut-down `valuation_only` fallback, and recomputes every
    mos-derived field from the corrected number (Diego's requirement 5)."""
    cached = {
        "ticker": "AMZN", "companyName": "Amazon", "score": 60, "scoreLabel": "Mixta",
        "pillarScores": {"value": 40, "growth": 70}, "badges": [],
        "valuation": {
            "baseFairValue": 264.60, "conservative": 197.78, "optimistic": 296.52,
            "currentPrice": 215.0,
        },
        "_earnings_period": "2026-Q3", "_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
        # deliberately NO _source_valuation_id — this is AAPL's real incident shape
    }
    persisted = {
        "id": "vigente-row-99", "intrinsic_value_usd": 271.50,
        "computed_at": "2026-11-10T20:40:25+00:00", "validation_status": "valid",
        "assumptions": {"bear": 103.49, "bull": 334.45},
    }
    _patch_common(monkeypatch, cached=cached, persisted=persisted, earnings_period="2026-Q3")

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] == 271.50
    assert result["valuation"]["conservative"] == 103.49
    assert result["valuation"]["optimistic"] == 334.45
    assert result["_source_valuation_id"] == "vigente-row-99"

    from app.services.valuation.numeric_helpers import calc_margin_of_safety
    expected_mos = calc_margin_of_safety(271.50, 215.0)
    assert result["valuation"]["marginOfSafetyPercent"] == expected_mos
    expected_value_pillar = round(min(100, max(0, 50 + expected_mos)))
    assert result["pillarScores"]["value"] == expected_value_pillar
    expected_overall = round((expected_value_pillar + 70) / 2)
    assert result["score"] == expected_overall


@pytest.mark.asyncio
async def test_cold_redis_with_persisted_snapshot_serves_fast_without_dcf(monkeypatch):
    """PASO 5: 'snapshot persistido y Redis vacío' — a cold public cache
    (Redis miss, e.g. after a restart or a genuine expiry) must not force a
    live DCF rebuild when a complete diagnostic_snapshot already exists in
    Supabase.

    2026-11-10 P0 structural latency fix (CHTR/KO ~9s-forever incident):
    previously the live build was attempted FIRST regardless, and only
    fell through to this snapshot AFTER it failed/timed out — confirmed
    live that under Yahoo's rate-limiting episode, CHTR and KO each paid
    the full ~8s `_LIVE_BUILD_TIMEOUT_S` on EVERY single request, forever,
    because a timed-out attempt never populates the cache either. Now a
    usable snapshot is served directly, with ZERO live-build attempt —
    asserted explicitly below via the call counter."""
    persisted = {
        "intrinsic_value_usd": 70.0, "computed_at": "2026-10-29T00:00:00+00:00",
        "validation_status": "valid", "assumptions": {},
        "diagnostic_snapshot": {
            "companyName": "Omnicom", "ticker": "AMZN", "score": 70,
            "valuation": {"currentPrice": 65.0, "baseFairValue": 70.0},
        },
        "snapshot_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")

    import app.services.fundamental_analysis_service as fas
    attempts = {"n": 0}
    def _counting_fundamental(ticker):
        attempts["n"] += 1
        return None
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting_fundamental)

    async def _fail_sleep(seconds):
        raise AssertionError("must not sleep/retry when a usable snapshot short-circuits the live build")
    monkeypatch.setattr(asyncio, "sleep", _fail_sleep)

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["companyName"] == "Omnicom"
    assert result["score"] == 70
    assert result.get("dataAvailability") != "unavailable"
    assert attempts["n"] == 0, "a usable full snapshot must skip the live rebuild entirely, not just fall back after it fails"


@pytest.mark.asyncio
async def test_old_schema_snapshot_still_attempts_live_build(monkeypatch):
    """The fast short-circuit (serving `diagnostic_snapshot` with ZERO live
    attempt) only applies to a CURRENT-shape snapshot — a row whose
    snapshot predates _DIAGNOSTIC_SHAPE_VERSION must still attempt a live
    rebuild once (to fetch any purely-diagnostic field the new shape adds).

    2026-11-24 (Nuvos Radar P1 D.1 critical follow-up): this no longer
    falls all the way to the numeric-only `valuation_only` reconstruction
    — a presentable persisted valuation already on file (`validation_
    status="valid"` here) routes through `_diagnostic_only_refresh`
    instead, which serves the OLD rich snapshot (merged with any fresh
    diagnostic-only field) rather than discarding it. The vigente
    valuation itself is never touched regardless of which of these two
    paths is taken — see test_financial_trends_schema_bump.py for the
    dedicated isolation tests."""
    persisted = {
        "intrinsic_value_usd": 70.0, "computed_at": "2026-01-01T00:00:00+00:00",
        "validation_status": "valid", "assumptions": {},
        # `valuation` included: a real persisted full-build snapshot ALWAYS
        # has this key regardless of schema_version (2026-12-09,
        # _is_presentable_diagnostic_snapshot widened to check for it
        # specifically — see that function's own comment); a stub missing
        # it would misrepresent what a genuinely stale-but-real snapshot
        # looks like in production.
        "diagnostic_snapshot": {"companyName": "Old Co", "ticker": "AMZN", "score": 40, "valuation": {"baseFairValue": 70.0}},
        "snapshot_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION - 1,  # stale shape
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, earnings_period="2026-Q3")

    import app.services.fundamental_analysis_service as fas
    attempts = {"n": 0}
    def _counting_fundamental(ticker):
        attempts["n"] += 1
        return None
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting_fundamental)

    # 2026-11-25 (Fase 1, activación de las 53 empresas): the old_snapshot
    # is now served IMMEDIATELY (never blocked on the live attempt) — the
    # live attempt this test counts moved to a background task. Whether it
    # has already progressed by the time control returns here is a race
    # (not asserted on); `result`'s content is deterministic regardless —
    # it's built from `old_snapshot`, captured before the background task
    # was even created.
    tasks_before = asyncio.all_tasks()
    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert result["companyName"] == "Old Co"
    assert result["stale"] is True
    assert "dataAvailability" not in result

    await _drain_background_tasks(tasks_before)
    assert attempts["n"] == 1, "an old-shape snapshot is not usable as a zero-attempt short-circuit — it still triggers one background attempt"


@pytest.mark.asyncio
async def test_usable_snapshot_short_circuit_still_respects_fresh_republish(monkeypatch):
    """The short-circuit must not undermine the existing publish-time
    invalidation discipline: `get_persisted_valuation` is always read
    fresh for the CURRENT row on every miss, so a ticker just republished
    (new WACC fix, new recompute) gets its NEW snapshot/number immediately
    — there is no separate, independently-stale copy of 'persisted' that
    this short-circuit could be reading instead."""
    persisted = {
        "intrinsic_value_usd": 1156.84, "computed_at": "2026-11-10T12:00:00+00:00",
        "validation_status": "under_review", "assumptions": {},
        "diagnostic_snapshot": {
            "companyName": "Charter Communications", "ticker": "CHTR", "score": 55,
            "valuation": {"currentPrice": 300.0, "baseFairValue": 1156.84},
        },
        "snapshot_schema_version": screener._DIAGNOSTIC_SHAPE_VERSION,
    }
    monkeypatch.setattr(screener, "_resolve_quick_ticker", lambda q: "CHTR")
    monkeypatch.setattr(screener, "cache_get", lambda key: None)
    monkeypatch.setattr(screener, "cache_set", lambda *a, **k: None)
    monkeypatch.setattr(screener, "fh_quote", lambda ticker: {"price": 305.0})

    import app.services.company_valuation_service as cvs
    async def _get_persisted(ticker, force_fresh=False):
        return persisted
    monkeypatch.setattr(cvs, "get_persisted_valuation", _get_persisted)

    import app.services.fundamental_analysis_service as fas
    def _fail(ticker):
        raise AssertionError("must not attempt a live build when the just-republished snapshot is usable")
    monkeypatch.setattr(fas, "get_fundamental_analysis", _fail)

    result = await screener._company_diagnostic_result("CHTR", "es", "user1", use_ai=True)

    assert result["valuation"]["baseFairValue"] == 1156.84
    assert result["validationStatus"] == "under_review"
