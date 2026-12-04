"""
INTC Radar coverage gap (2026-12-04): `compute_peer_dependent_data` lets a
deliberate, small, named backfill batch get the real relative-valuation/
historical-valuation/industry-benchmarks enrichment that negative/non-
positive-FCF-margin tickers (INTC, and the same population
`_fallback_relative_scenarios` in company_diagnostic_service.py already
names) could never reach before, since that enrichment used to live only
inside the `elif avg_fcf_margin > 0...` branch of get_fundamental_
analysis. OFF by default everywhere — these tests are about the guards
that keep it that way for every ordinary/mass call, not about the
enrichment's own correctness (covered by relative_valuation_service's
own tests).
"""
import asyncio

import pytest

import app.services.company_valuation_service as cvs


def _run(coro):
    return asyncio.run(coro)


async def _always_has_capacity(min_margin=5, max_wait_s=90.0, cancel_check=None):
    return True


def test_backfill_universe_refuses_peer_dependent_data_over_the_cap():
    """The hard enforcement point — not just a docstring promise. Must
    raise BEFORE any real work (no DB/network mocking needed here: if this
    test ever needed to mock Supabase to pass, the guard wouldn't really
    be first)."""
    too_many = [f"FAKE{i}" for i in range(cvs._MAX_PEER_DEPENDENT_BACKFILL_TICKERS + 1)]
    with pytest.raises(ValueError, match="refusing to run"):
        _run(cvs.backfill_universe(too_many, compute_peer_dependent_data=True))


def test_backfill_universe_allows_peer_dependent_data_at_the_cap(monkeypatch):
    """Exactly at the cap is allowed — the guard is `>`, not `>=`."""
    monkeypatch.setattr(cvs, "_wait_for_fmp_background_capacity", _always_has_capacity)

    async def _fake_refresh(ticker, force=False, full_snapshot=False, compute_peer_dependent_data=False):
        assert compute_peer_dependent_data is True, "the flag must reach refresh_if_needed unchanged"
        return {"ticker": ticker, "validation_status": "valid", "_backfill_attempted": True}

    monkeypatch.setattr(cvs, "refresh_if_needed", _fake_refresh)
    exactly_at_cap = [f"FAKE{i}" for i in range(cvs._MAX_PEER_DEPENDENT_BACKFILL_TICKERS)]
    result = _run(cvs.backfill_universe(exactly_at_cap, compute_peer_dependent_data=True))
    assert result["valid"] == cvs._MAX_PEER_DEPENDENT_BACKFILL_TICKERS


def test_backfill_universe_default_is_off(monkeypatch):
    """Never opted into by omission — every pre-existing call site (the
    927-ticker scheduled backfill included) keeps the old, safe behavior
    with zero code changes on their end."""
    monkeypatch.setattr(cvs, "_wait_for_fmp_background_capacity", _always_has_capacity)

    async def _fake_refresh(ticker, force=False, full_snapshot=False, compute_peer_dependent_data=False):
        assert compute_peer_dependent_data is False
        return {"ticker": ticker, "validation_status": "valid", "_backfill_attempted": True}

    monkeypatch.setattr(cvs, "refresh_if_needed", _fake_refresh)
    # Deliberately a list WELL over the cap — must not raise, because the
    # default (False) never triggers the guard at all.
    many = [f"FAKE{i}" for i in range(cvs._MAX_PEER_DEPENDENT_BACKFILL_TICKERS * 5)]
    result = _run(cvs.backfill_universe(many))
    assert result["valid"] == len(many)


def test_refresh_if_needed_only_passes_peer_flag_on_full_snapshot_path(monkeypatch):
    """compute_numeric_valuation never builds a diagnostic_snapshot at all
    — the flag must be silently irrelevant (never passed, never raise)
    when full_snapshot=False, not an error a caller has to avoid."""
    calls = {}

    def fake_numeric(ticker):
        calls["numeric"] = True
        return {"validation_status": "valid", "intrinsic_value_usd": 1.0, "currency": "USD",
                "methodology": "x", "model_version": cvs.MODEL_VERSION, "financial_report_period": "2026-Q3",
                "assumptions": {}}

    def fake_full(ticker, compute_peer_dependent_data=False):
        calls["full"] = compute_peer_dependent_data
        return {"validation_status": "valid", "intrinsic_value_usd": 1.0, "currency": "USD",
                "methodology": "x", "model_version": cvs.MODEL_VERSION, "financial_report_period": "2026-Q3",
                "assumptions": {}, "diagnostic_snapshot": None, "snapshot_schema_version": None}

    from tests.test_company_valuation_service import _FakeDB

    monkeypatch.setattr(cvs, "compute_numeric_valuation", fake_numeric)
    monkeypatch.setattr(cvs, "compute_full_diagnostic_valuation", fake_full)
    monkeypatch.setattr(cvs, "get_supabase", lambda: _FakeDB())
    monkeypatch.setattr(cvs, "get_fresh_supabase", lambda: _FakeDB())
    import app.core.cache as cache_mod
    cache_mod._mem.clear()

    _run(cvs.refresh_if_needed("FAKE", full_snapshot=False, compute_peer_dependent_data=True))
    assert calls.get("numeric") is True
    assert "full" not in calls

    cache_mod._mem.clear()
    _run(cvs.refresh_if_needed("FAKE2", full_snapshot=True, compute_peer_dependent_data=True))
    assert calls.get("full") is True
