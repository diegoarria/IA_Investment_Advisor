"""
2026-11-24, edge-case verification requested by Diego before authorizing the
canary: does the `_earningsPeriodAsOf` freshness check in
`_diagnostic_only_refresh` (screener.py) ever treat a snapshot as fresh when
it genuinely isn't, specifically when either side of the comparison is
missing/None? Read-only review found the check is already written as two
chained truthiness guards (`_existing_trends.get("_earningsPeriodAsOf")` AND
`_current_period`, both required truthy before the `==` comparison ever
runs) — so `None == None` structurally can never be reached. These tests
prove that in the real end-to-end control flow, not just by inspection.
"""
import asyncio

import pytest

import app.api.routes.screener as screener
import app.services.company_valuation_service as cvs

from tests.test_company_diagnostic_reordering import _patch_common
from tests.test_financial_trends_schema_bump import _OLD_SNAPSHOT, _persisted_vigente
from tests.test_financial_trends_recomputation_skip import _fresh_trends


def _counting_get_fundamental_analysis(monkeypatch, return_value={"x": 1}):
    import app.services.fundamental_analysis_service as fas
    calls = {"n": 0}
    def _counting(ticker):
        calls["n"] += 1
        return return_value
    monkeypatch.setattr(fas, "get_fundamental_analysis", _counting)
    return calls


# ─── 8: both sides None -> never treated as fresh, full rebuild attempted ──

@pytest.mark.asyncio
async def test_8_both_sides_none_never_treated_as_fresh(monkeypatch):
    # Pre-existing financialTrends with NO _earningsPeriodAsOf stamp at all
    # (e.g. data persisted by an older code path, before this freshness
    # stamp existed) — and the live earnings-period lookup itself also
    # fails/returns None (provider down or genuinely no data).
    trends_without_stamp = {k: v for k, v in _fresh_trends("irrelevant").items() if k != "_earningsPeriodAsOf"}
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": trends_without_stamp}
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
        "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [300, 310]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1}, earnings_period=None)
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    calls = _counting_get_fundamental_analysis(monkeypatch)
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert calls["n"] == 1, "no _earningsPeriodAsOf stamp must NEVER be treated as a match against a None current period"
    assert result["financialTrends"]["revenue"] == [300, 310]


# ─── 9: stamp present, current lookup fails (None) -> still not fresh ─────

@pytest.mark.asyncio
async def test_9_stamp_present_but_current_period_lookup_fails(monkeypatch):
    # Opposite asymmetry: a real stamp exists from a prior successful write,
    # but THIS request's own earnings-period lookup fails (e.g. Finnhub
    # transiently down) — must still fall through to a real rebuild attempt
    # rather than silently reusing possibly-stale data because of a provider
    # hiccup on the freshness check itself.
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": _fresh_trends("2026-Q3")}
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
        "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [400, 410]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1}, earnings_period=None)
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    calls = _counting_get_fundamental_analysis(monkeypatch)
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert calls["n"] == 1, "an unknown CURRENT period must never be treated as matching a real stored stamp"
    assert result["financialTrends"]["revenue"] == [400, 410]


# ─── 10: empty string is never confused with a real matching period ───────

@pytest.mark.asyncio
async def test_10_empty_string_period_never_matches(monkeypatch):
    # Defends against a hypothetical future regression where
    # _latest_reported_earnings_period's cache-miss branch returns "" instead
    # of None (today's contract always normalizes "" -> None on the
    # cache-hit read path, per its own docstring) — even if that contract
    # were ever violated, "" == "" must not be treated as a real match here,
    # since neither side is a genuine fiscal period.
    trends_with_empty_stamp = {**_fresh_trends(""),}
    snapshot = {**_OLD_SNAPSHOT, "financialTrends": trends_with_empty_stamp}
    persisted = _persisted_vigente(diagnostic_snapshot=snapshot)
    fresh_diagnostic = {
        "companyName": "Amazon.com", "ticker": "AMZN", "score": 70, "scoreLabel": "Sólida",
        "valuation": {"baseFairValue": 999.0}, "financialTrends": {"revenue": [500, 510]},
    }
    _patch_common(monkeypatch, cached=None, persisted=persisted, fundamental_data={"x": 1}, earnings_period="")
    import app.services.company_diagnostic_service as cds
    monkeypatch.setattr(cds, "build_company_diagnostic", lambda ticker, data, lang: dict(fresh_diagnostic))

    calls = _counting_get_fundamental_analysis(monkeypatch)
    monkeypatch.setattr(cvs, "persist_diagnostic_snapshot_only", lambda *a, **k: _async_true())

    result = await screener._company_diagnostic_result("AMZN", "es", "user1", use_ai=True)

    assert calls["n"] == 1, "an empty-string period must never be treated as a real fresh match"
    assert result["financialTrends"]["revenue"] == [500, 510]


def _async_true():
    async def _inner(*a, **k):
        return True
    return _inner()
