"""
Fase 3C follow-up (Diego, 2026-12-25): closes out the SEC CIK sandbox-
mirror finding (AVB's real-world CIK absent; EQR's real CIK 906107
mapped, in this environment's SEC mirror, to ticker "VMRK" / company
"Vivmark Residential" instead of the real "Equity Residential").

Read-only investigation, no production code changed. Covers the 4
scenarios Diego asked for around `get_annual_concept_value`
(reit_ffo_engine.py's SEC EDGAR cross-validation, Fase 3C):
  1. No CIK at all for the ticker.
  2. CIK present but the concept has no data ("no verificable").
  3. Ticker-CIK identity inconsistency — THE KEY FINDING: this suite
     confirms (does not assume) whether an incorrect identity could
     ever be silently used to validate another issuer's financial data.
  4. The correct fallback to FMP's raw value when SEC yields nothing
     (already covered end-to-end in test_reit_ffo_engine.py's
     `_no_live_sec_lookup` default + `test_historical_pffo_band_sec_
     edgar_unavailable_still_excludes`; not duplicated here).
"""
from app.services.sec_edgar_service import get_annual_concept_value


def test_no_cik_returns_none(monkeypatch):
    # Scenario 1: ticker not in SEC's own ticker file at all (the real
    # AVB case confirmed live in this sandbox's mirror).
    monkeypatch.setattr("app.services.sec_edgar_service.get_cik", lambda ticker: None)
    assert get_annual_concept_value("AVB", "Depreciation", "2021-12-31") is None


def test_cik_present_but_concept_has_no_data_returns_none(monkeypatch):
    # Scenario 2: CIK resolves, but the concept endpoint has nothing for
    # this filer (e.g. a custom/extension tag, or this specific us-gaap
    # concept was never used by this filer) — `_fetch_concept` already
    # returns [] on a non-200 (confirmed: 404 for AVB/EQR's
    # DepreciationDepletionAndAmortization/DepreciationAmortizationAnd
    # AccretionNet during the Fase 3C live check).
    monkeypatch.setattr("app.services.sec_edgar_service.get_cik", lambda ticker: "0000915912")
    monkeypatch.setattr("app.services.sec_edgar_service._fetch_concept", lambda cik, concept: [])
    assert get_annual_concept_value("AVB", "DepreciationDepletionAndAmortization", "2021-12-31") is None


def test_no_entry_matches_the_requested_period_returns_none(monkeypatch):
    # CIK resolves, concept has SOME data, but none of it is an annual
    # (10-K, fp="FY") entry ending on the exact date requested.
    monkeypatch.setattr("app.services.sec_edgar_service.get_cik", lambda ticker: "0000320193")
    monkeypatch.setattr(
        "app.services.sec_edgar_service._fetch_concept",
        lambda cik, concept: [
            {"form": "10-K", "fp": "FY", "end": "2020-12-31", "val": 100.0, "filed": "2021-02-01"},
            {"form": "10-Q", "fp": "Q2", "end": "2021-06-30", "val": 50.0, "filed": "2021-08-01"},
        ],
    )
    assert get_annual_concept_value("AAPL", "Depreciation", "2021-12-31") is None


def test_identity_is_not_verified_against_entityname(monkeypatch):
    """THE KEY FINDING, confirmed structurally (not assumed): SEC's real
    companyconcept API response includes `entityName` at the top level —
    confirmed live for CIK0000906107 ("Vivmark Residential" in this
    sandbox's mirror, where EQR's real CIK is misattributed). But
    `_fetch_concept` (sec_edgar_service.py) discards everything except
    `units.USD` — it never sees, stores, or forwards `entityName`/`cik`
    from the raw response. `get_annual_concept_value` therefore has NO
    data available to check "does this entry actually belong to the
    issuer I asked about" — it cannot verify identity even in principle
    with its current signature, let alone enforce it.

    This test proves that: it feeds `get_annual_concept_value` data that
    (by construction) could belong to ANY issuer — nothing in the
    function's inputs says otherwise — and confirms it is accepted and
    returned without question. This is not a bug being exercised; it is
    confirmation that no identity check exists to exercise. Per Diego's
    explicit instruction, this is documented as a sandbox-exposed
    limitation to verify against the real SEC API in production, NOT
    fixed here (no production code was changed for this investigation)."""
    monkeypatch.setattr("app.services.sec_edgar_service.get_cik", lambda ticker: "0000906107")
    monkeypatch.setattr(
        "app.services.sec_edgar_service._fetch_concept",
        # Deliberately has no issuer-identity information attached at
        # all — exactly the shape `_fetch_concept` actually returns
        # today (entityName/cik stripped out before this point).
        lambda cik, concept: [
            {"form": "10-K", "fp": "FY", "end": "2021-12-31", "val": 592_135_000.0, "filed": "2022-02-22"},
        ],
    )
    # Requested AS "EQR" — but nothing in the data path could have
    # confirmed this figure really came from Equity Residential's filing
    # rather than, e.g., Vivmark Residential's (the real entity SEC's
    # mirror associates with this exact CIK in this environment).
    result = get_annual_concept_value("EQR", "Depreciation", "2021-12-31")
    assert result == 592_135_000.0  # accepted and returned, unverified — the finding itself
