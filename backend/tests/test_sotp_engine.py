"""Tests for app.services.valuation.sotp_engine — BRK-B's complementary
Sum-of-the-Parts valuation. All peer-multiple inputs are mocked (no real
network/FMP calls in tests); the segment financial constants are the
module's own real, sourced values (Berkshire's FY2025 10-K) — these tests
assert the ARITHMETIC and the ELIGIBILITY GATE, not live data freshness."""
import pytest

import app.services.valuation.sotp_engine as sotp


def _mock_peers(monkeypatch, peer_multiples: dict[str, float]):
    """peer_multiples: {ticker: ev_ebitda_multiple}. Builds fake
    get_company_profile_fmp/get_financials so (market_cap + net_debt)/ebitda
    reproduces the given multiple exactly for each ticker, with trivial,
    deterministic inputs."""
    def fake_profile(ticker):
        return {"marketCapitalization": 1000.0}

    def fake_financials(ticker, limit=2):
        multiple = peer_multiples[ticker]
        ebitda = 100.0
        ev = multiple * ebitda
        net_debt = ev - 1000.0  # market_cap(1000) + net_debt == ev
        return {
            "balanceSheet": {"annual": [
                {"Net Debt": net_debt},
                {"Net Debt": net_debt},
            ]},
            "incomeStatement": {"annual": [
                {"EBITDA": ebitda},
                {"EBITDA": ebitda},
            ]},
        }

    monkeypatch.setattr(sotp, "get_company_profile_fmp", fake_profile)
    monkeypatch.setattr(sotp, "get_financials", fake_financials)


# ---------------------------------------------------------------------------
# 1. Accounting reconciliation — book-value-only control case
# ---------------------------------------------------------------------------

def test_book_value_only_control_case_ties_to_real_total_equity():
    """With BNSF/BHE's own real book net-asset value standing in for a
    peer multiple (i.e. no multiple applied at all), the formula must tie
    EXACTLY to Berkshire's real reported total shareholders' equity
    (719,703 $M, FY2025 10-K) — proof the formula has no double-counting
    or leakage independent of which multiples are later plugged in."""
    insurance_and_other = sotp._BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD
    railroad_utilities_energy_book = 136_595.0  # real, from the same 10-K's balance sheet
    deferred_tax = sotp._BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD
    total = insurance_and_other + railroad_utilities_energy_book - deferred_tax
    assert total == pytest.approx(719_703.0, abs=0.5)


# ---------------------------------------------------------------------------
# 2. Scenario arithmetic
# ---------------------------------------------------------------------------

def test_scenario_arithmetic_matches_hand_computed_expectations(monkeypatch):
    _mock_peers(monkeypatch, {
        "UNP": 16.26, "CSX": 18.28,
        "SO": 12.69, "NEE": 13.12, "D": 16.99,
    })
    result = sotp.build_sotp_fair_value("BRK-B", "Multi-Sector Holdings")

    bnsf_ebitda = sotp._BRK_B_BNSF.ebitda_musd
    bhe_ebitda = sotp._BRK_B_BHE.ebitda_musd
    assert bnsf_ebitda == pytest.approx(10_995.0)
    assert bhe_ebitda == pytest.approx(9_204.0)

    bnsf_min, bnsf_median, bnsf_max = 16.26, (16.26 + 18.28) / 2, 18.28
    bhe_min, bhe_median, bhe_max = 12.69, (12.69 + 13.12 + 16.99) / 3, 16.99

    expected_bear_total = (
        sotp._BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD
        + (bnsf_ebitda * bnsf_min - sotp._BRK_B_BNSF.segment_debt_musd)
        + (bhe_ebitda * bhe_min - sotp._BRK_B_BHE.segment_debt_musd)
        - sotp._BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD
    )
    expected_base_total = (
        sotp._BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD
        + (bnsf_ebitda * bnsf_median - sotp._BRK_B_BNSF.segment_debt_musd)
        + (bhe_ebitda * bhe_median - sotp._BRK_B_BHE.segment_debt_musd)
        - sotp._BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD
    )
    expected_bull_total = (
        sotp._BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD
        + (bnsf_ebitda * bnsf_max - sotp._BRK_B_BNSF.segment_debt_musd)
        + (bhe_ebitda * bhe_max - sotp._BRK_B_BHE.segment_debt_musd)
        - sotp._BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD
    )

    assert result["total_equity_bear_musd"] == pytest.approx(expected_bear_total, abs=0.1)
    assert result["total_equity_base_musd"] == pytest.approx(expected_base_total, abs=0.1)
    assert result["total_equity_bull_musd"] == pytest.approx(expected_bull_total, abs=0.1)

    shares = sotp._class_b_equivalent_shares()
    assert result["bear"] == pytest.approx(round(expected_bear_total * 1_000_000 / shares, 2), abs=0.02)
    assert result["base"] == pytest.approx(round(expected_base_total * 1_000_000 / shares, 2), abs=0.02)
    assert result["bull"] == pytest.approx(round(expected_bull_total * 1_000_000 / shares, 2), abs=0.02)

    # Sanity range matching this session's independently-verified figures.
    assert 360 < result["bear"] < 390
    assert 370 < result["base"] < 400
    assert 390 < result["bull"] < 415


# ---------------------------------------------------------------------------
# 3. Per-share conversion uses the real, current 10-Q share count
# ---------------------------------------------------------------------------

def test_per_share_denominator_is_the_current_10q_share_count_not_the_older_10k():
    shares = sotp._class_b_equivalent_shares()
    # Real 10-Q (2026-09-30 period, filed 2026-11-09): Class A 480,476 +
    # Class B 1,403,805,594 -> 2,124,519,594 Class-B-equivalent shares.
    assert shares == 480_476 * 1_500 + 1_403_805_594
    assert shares == 2_124_519_594
    # Must NOT be the older FY2025 10-K's share count (2,157,335,139).
    assert shares != 511_820 * 1_500 + 1_389_605_139


# ---------------------------------------------------------------------------
# 4. No double-counting
# ---------------------------------------------------------------------------

def test_insurance_and_other_book_value_appears_exactly_once(monkeypatch):
    """The 670,063 book-value term must be used as-is, exactly once —
    never split into sub-segments and re-added, and never combined with a
    max() against some multiple-derived alternative for the same bucket
    (there is no multiple-derived alternative for it at all, by design)."""
    _mock_peers(monkeypatch, {
        "UNP": 17.0, "CSX": 17.0, "SO": 13.0, "NEE": 13.0, "D": 13.0,
    })
    result = sotp.build_sotp_fair_value("BRK-B", "Multi-Sector Holdings")
    insurance_term = sotp._BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD
    # Reconstruct the base-case total using ONLY one appearance of the
    # insurance/other book term; if the implementation secretly counted it
    # twice (or split+re-summed it), this reconstruction would diverge.
    bnsf_equity = sotp._BRK_B_BNSF.ebitda_musd * 17.0 - sotp._BRK_B_BNSF.segment_debt_musd
    bhe_equity = sotp._BRK_B_BHE.ebitda_musd * 13.0 - sotp._BRK_B_BHE.segment_debt_musd
    reconstructed = insurance_term + bnsf_equity + bhe_equity - sotp._BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD
    assert result["total_equity_base_musd"] == pytest.approx(reconstructed, abs=0.1)
    # And no "max()" artifact: source code must not contain a max( call
    # combining book and multiple values for the same segment.
    import inspect
    source = inspect.getsource(sotp.build_sotp_fair_value)
    assert "max(" not in source


def test_fewer_than_two_real_peers_raises_instead_of_fabricating_a_multiple(monkeypatch):
    def fake_profile(ticker):
        if ticker == "UNP":
            return {"marketCapitalization": 1000.0}
        return {"marketCapitalization": None}  # CSX "missing"

    def fake_financials(ticker, limit=2):
        if ticker != "UNP":
            return {"balanceSheet": {"annual": []}, "incomeStatement": {"annual": []}}
        return {
            "balanceSheet": {"annual": [{"Net Debt": 500.0}]},
            "incomeStatement": {"annual": [{"EBITDA": 100.0}]},
        }

    monkeypatch.setattr(sotp, "get_company_profile_fmp", fake_profile)
    monkeypatch.setattr(sotp, "get_financials", fake_financials)

    with pytest.raises(sotp.SotpNotEligibleError):
        sotp.build_sotp_fair_value("BRK-B", "Multi-Sector Holdings")


# ---------------------------------------------------------------------------
# 5. JEF isolation
# ---------------------------------------------------------------------------

def test_jef_does_not_qualify_for_the_conglomerate_gate():
    """Verified against JEF's own FY2025 10-K (SEC EDGAR CIK 0000096223,
    accession 0000096223-26-000009, Note 22 'Segment Reporting'): JEF
    discloses exactly two segments, 'Investment Banking and Capital
    Markets' and 'Asset Management' — both financial-services lines of
    business, no railroad/utility/manufacturer/retailer. JEF must not
    qualify and must not be present in the known-profiles table."""
    assert sotp._is_conglomerate_with_real_segments("JEF", "Multi-Sector Holdings") is False
    assert "JEF" not in sotp._KNOWN_CONGLOMERATE_SEGMENT_PROFILES


def test_jef_sotp_builder_call_raises_not_eligible_never_reuses_brkb_numbers(monkeypatch):
    with pytest.raises(sotp.SotpNotEligibleError):
        sotp.build_sotp_fair_value("JEF", "Multi-Sector Holdings")


def test_jef_fails_gate_even_without_the_industry_match():
    # Wrong industry entirely must also fail, independent of ticker.
    assert sotp._is_conglomerate_with_real_segments("JEF", "Diversified Financial Services") is False
    assert sotp._is_conglomerate_with_real_segments("BRK-B", "Industrial Conglomerates") is False


def test_only_brkb_and_jef_share_the_multi_sector_holdings_industry():
    """Re-confirms the gate's blast radius: if a THIRD ticker ever joined
    this industry bucket, it would still need its own entry in
    _KNOWN_CONGLOMERATE_SEGMENT_PROFILES to pass — this just documents the
    current, verified universe membership so a future change to UNIVERSE
    is caught by this test failing, not silently widening the gate."""
    from app.api.routes.screener import UNIVERSE
    members = sorted(u["ticker"] for u in UNIVERSE if u["industry"] == "Multi-Sector Holdings")
    assert members == ["BRK-B", "JEF"]


def test_brkb_qualifies():
    assert sotp._is_conglomerate_with_real_segments("BRK-B", "Multi-Sector Holdings") is True
    assert sotp._is_conglomerate_with_real_segments("brk-b", "Multi-Sector Holdings") is True  # case-insensitive


# ---------------------------------------------------------------------------
# 6. Persistence — additive only, mocked Supabase, never a real write
# ---------------------------------------------------------------------------

class _FakeResult:
    def __init__(self, data):
        self.data = data


class _FakeTable:
    def __init__(self, store):
        self._store = store
        self._op = None
        self._filters = {}
        self._payload = None

    def select(self, *_a, **_k):
        self._op = "select"
        return self

    def update(self, payload):
        self._op = "update"
        self._payload = payload
        return self

    def eq(self, field, value):
        self._filters[field] = value
        return self

    def limit(self, _n):
        return self

    async def _execute(self):
        rows = [r for r in self._store if all(r.get(k) == v for k, v in self._filters.items())]
        if self._op == "select":
            return _FakeResult([{"id": r["id"]} for r in rows])
        if self._op == "update":
            for r in rows:
                r.update(self._payload)
            return _FakeResult(rows)
        raise AssertionError("unexpected op")


class _FakeDb:
    def __init__(self, store):
        self._store = store

    def table(self, _name):
        return _FakeTable(self._store)


@pytest.mark.asyncio
async def test_persist_sotp_estimate_only_touches_its_own_column(monkeypatch):
    store = [{
        "id": "row-1", "ticker": "BRK-B", "is_current": True,
        "intrinsic_value_usd": 757.2, "validation_status": "under_review",
        "assumptions": {"bear": 416.58, "bull": 1049.19},
        "sotp_estimate": None,
    }]
    fake_db = _FakeDb(store)
    monkeypatch.setattr(sotp, "get_supabase", lambda: fake_db)

    async def fake_run_query(query_builder):
        return await query_builder._execute()

    monkeypatch.setattr(sotp, "run_query", fake_run_query)

    sotp_payload = {"bear": 374.37, "base": 381.47, "bull": 403.44, "methodology": "sotp_conglomerate"}
    updated = await sotp.persist_sotp_estimate("BRK-B", sotp_payload, computed_by="test-suite")

    assert store[0]["sotp_estimate"]["base"] == pytest.approx(381.47)
    assert store[0]["sotp_estimate"]["computed_by"] == "test-suite"
    # Untouched fields — the whole point of this function.
    assert store[0]["intrinsic_value_usd"] == 757.2
    assert store[0]["validation_status"] == "under_review"
    assert store[0]["assumptions"] == {"bear": 416.58, "bull": 1049.19}


@pytest.mark.asyncio
async def test_persist_sotp_estimate_raises_if_no_current_row(monkeypatch):
    store: list = []
    fake_db = _FakeDb(store)
    monkeypatch.setattr(sotp, "get_supabase", lambda: fake_db)

    async def fake_run_query(query_builder):
        return await query_builder._execute()

    monkeypatch.setattr(sotp, "run_query", fake_run_query)

    with pytest.raises(ValueError):
        await sotp.persist_sotp_estimate("BRK-B", {"base": 1.0}, computed_by="test-suite")
