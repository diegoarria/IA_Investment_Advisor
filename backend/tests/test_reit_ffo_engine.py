"""
REIT FFO/AFFO engine — Fase 1 of the standalone REIT valuation initiative
(docs/NUVOS_RADAR_FFO_AFFO_REIT_ENGINE_PLAN.md). Fixtures below are
minimal, hand-reduced excerpts of the REAL `cash-flow-statement-as-
reported` XBRL data fetched live from FMP during Fase 0 (2026-12-25) for
5 pilot REITs (O, PLD, EQIX, AVB, VICI) — only the keys relevant to the
gain/loss-on-sale, maintenance-capex, and straight-line-rent matching are
kept; irrelevant tags from the real ~40-60-key blobs are omitted, but
every value kept here is a real reported number, not invented.

This module is NOT wired into company_valuation_service.py or
dcf_engine.py yet — these tests only exercise reit_ffo_engine.py in
isolation, no production data path is touched.
"""
import pytest

from app.services.valuation.reit_ffo_engine import (
    compute_ffo,
    compute_affo,
    compute_relative_pffo_valuation,
    compute_historical_pffo_band,
    compute_peer_pffo_multiples,
    check_structural_rerating,
    _sum_matched_tags,
    GAIN_LOSS_ON_SALE_TAGS,
    MAINTENANCE_CAPEX_TAGS,
    STRAIGHT_LINE_RENT_TAGS,
    IMPAIRMENT_OF_REAL_ESTATE_TAGS,
)

# Real XBRL fragments, FY2025 10-K, captured live 2026-12-25.
O_CASHFLOW = {
    "depreciationdepletionandamortization": 2524200000,
    "gainlossonsaleofproperties": 177640000,
    "paymentstoacquirecommercialrealestate": 4647873000,
    "paymentsforcapitalimprovements": 131800000,
}
PLD_CASHFLOW = {
    "straightlinerentsandamortizationofaboveandbelowmarketleases": 691090000,
    "depreciationandamortization": 2626028000,
    "gainsondispositionsofdevelopmentpropertiesandlandnet": 120000000,
    "gainsonotherdispositionsofinvestmentsinrealestatenet": 45000000,
    "paymentsforleasingcostscommissionsandtenantimprovements": 300000000,
    "paymentstodeveloprealestateassets": 900000000,
}
EQIX_CASHFLOW = {
    "depreciationamortizationandaccretionnet": 2066000000,
    "gainlossondispositionofassets1": -12000000,
    "paymentstoacquireotherpropertyplantandequipment": 4311000000,
}
AVB_CASHFLOW = {
    "depreciation": 913376000,
    "gainlossonsaleofproperties": 42000000,
    "paymentsforcapitalimprovements": 90000000,
    "paymentsforcapitalimprovementsnonrealestate": 5000000,
    "paymentstodeveloprealestateassets": 400000000,
}
VICI_CASHFLOW = {
    # Confirmed in Fase 0: VICI had NO gain/loss-on-sale tag and NO
    # maintenance-capex tag this period — real, structural (triple-net
    # lease, tenant bears capex), not a data gap.
    "depreciation": 3637000,
}

# Real XBRL fragment, FY2025 10-K, captured live during Fase 4
# (2026-12-25) — Alexandria Real Estate Equities (ARE) took a real
# $2.2B impairment charge in FY2025 (confirmed against ARE's own
# earnings release: GAAP net loss -$8.44/share, but FFO per share "as
# adjusted" was still +$9.01 — impairment is added back under Nareit's
# official FFO definition). This fixture is what first caught Fase 1's
# engine missing that add-back entirely.
ARE_CASHFLOW = {
    "depreciationandamortization": 1350478000,
    "impairmentofrealestate": 2202818000,
    "gainlossondispositionofrealestatediscontinuedoperations": 642445000,
}


def test_ffo_o_uses_real_gain_loss_tag():
    r = compute_ffo("O", net_income=1069783000, depreciation_and_amortization=2524200000, as_reported_cashflow=O_CASHFLOW)
    assert r["confidence"] == "valid"
    assert r["tags_matched"]["gain_loss_on_sale"] == ["gainlossonsaleofproperties"]
    assert r["ffo"] == pytest.approx(1069783000 + 2524200000 - 177640000, abs=1)


def test_ffo_pld_sums_both_disposition_tags_not_just_first():
    r = compute_ffo("PLD", net_income=1500000000, depreciation_and_amortization=2626028000, as_reported_cashflow=PLD_CASHFLOW)
    assert r["confidence"] == "valid"
    assert set(r["tags_matched"]["gain_loss_on_sale"]) == {
        "gainsondispositionsofdevelopmentpropertiesandlandnet",
        "gainsonotherdispositionsofinvestmentsinrealestatenet",
    }
    assert r["components"]["gain_loss_on_sale_of_properties"] == 165000000
    assert r["ffo"] == pytest.approx(1500000000 + 2626028000 - 165000000, abs=1)


def test_ffo_eqix_handles_negative_gain_loss_tag():
    """EQIX's real tag value was negative (a net loss on disposition, not
    a gain) — FFO must ADD it back correctly (subtracting a negative =
    adding), not misinterpret the sign."""
    r = compute_ffo("EQIX", net_income=900000000, depreciation_and_amortization=2066000000, as_reported_cashflow=EQIX_CASHFLOW)
    assert r["confidence"] == "valid"
    assert r["components"]["gain_loss_on_sale_of_properties"] == -12000000
    assert r["ffo"] == pytest.approx(900000000 + 2066000000 - (-12000000), abs=1)


def test_ffo_vici_missing_gain_loss_tag_is_under_review_not_insufficient_data():
    """Confirmed in Fase 0: VICI had no gain/loss-on-sale tag this period
    — a real structural fact (triple-net lease, infrequent dispositions),
    not missing data. FFO must still compute (treating the adjustment as
    0), but flagged under_review, not blocked as insufficient_data."""
    r = compute_ffo("VICI", net_income=800000000, depreciation_and_amortization=3637000, as_reported_cashflow=VICI_CASHFLOW)
    assert r["confidence"] == "under_review"
    assert r["tags_matched"]["gain_loss_on_sale"] == []
    assert r["components"]["gain_loss_on_sale_of_properties"] == 0.0
    assert r["ffo"] == pytest.approx(800000000 + 3637000, abs=1)
    assert any("no hubo ventas de propiedades" in n or "caso real" in n for n in r["notes"])


def test_ffo_are_adds_back_real_estate_impairment_nareit_standard():
    """The exact case that caught this gap: without adding back the
    $2.2B impairment, ARE's FFO goes negative (a sign flip) despite the
    company's own real FFO being positive ($9.01/share FY2025, per its
    own earnings release) — confirmed live during Fase 4."""
    r = compute_ffo("ARE", net_income=-1216726000, depreciation_and_amortization=1350478000, as_reported_cashflow=ARE_CASHFLOW)
    assert r["tags_matched"]["impairment_of_real_estate"] == ["impairmentofrealestate"]
    assert r["components"]["impairment_of_real_estate"] == 2202818000
    assert r["components"]["gain_loss_on_sale_of_properties"] == 642445000
    expected = -1216726000 + 1350478000 - 642445000 + 2202818000
    assert r["ffo"] == pytest.approx(expected, abs=1)
    assert r["ffo"] > 0, "FFO must come out positive once impairment is added back, matching ARE's real reported FFO sign"
    assert any("impairment" in n.lower() for n in r["notes"])


def test_ffo_without_impairment_tag_impairment_is_zero_not_none():
    """When the fixture's cashflow data has no impairment tag, FFO must
    show impairment as a confirmed $0, not block FFO or add spurious
    notes. (O's trimmed fixture here omits its real impairment tag on
    purpose, to isolate this no-impairment case — see O_CASHFLOW's real,
    untrimmed value in Fase 4's own live run for the real figure.)"""
    r = compute_ffo("O", net_income=1069783000, depreciation_and_amortization=2524200000, as_reported_cashflow=O_CASHFLOW)
    assert r["components"]["impairment_of_real_estate"] == 0.0
    assert r["tags_matched"]["impairment_of_real_estate"] == []
    assert not any("impairment" in n.lower() for n in r["notes"])


def test_ffo_insufficient_data_when_net_income_missing():
    r = compute_ffo("XYZ", net_income=None, depreciation_and_amortization=1000, as_reported_cashflow=O_CASHFLOW)
    assert r["ffo"] is None
    assert r["confidence"] == "insufficient_data"


def test_ffo_insufficient_data_when_da_missing():
    r = compute_ffo("XYZ", net_income=1000, depreciation_and_amortization=None, as_reported_cashflow=O_CASHFLOW)
    assert r["ffo"] is None
    assert r["confidence"] == "insufficient_data"


def test_affo_pld_applies_real_straight_line_rent_tag():
    """PLD is the one pilot with an explicit straight-line-rent tag —
    AFFO must actually subtract it, not just note its absence."""
    ffo_result = compute_ffo("PLD", net_income=1500000000, depreciation_and_amortization=2626028000, as_reported_cashflow=PLD_CASHFLOW)
    r = compute_affo(ffo_result, as_reported_cashflow=PLD_CASHFLOW)
    assert r["tags_matched"]["straight_line_rent"] == ["straightlinerentsandamortizationofaboveandbelowmarketleases"]
    assert r["components"]["straight_line_rent_adjustment"] == 691090000
    assert r["components"]["maintenance_capex"] == 300000000
    assert r["affo"] == pytest.approx(ffo_result["ffo"] - 300000000 - 691090000, abs=1)


def test_affo_o_omits_straight_line_rent_with_disclosure_not_silently_zero():
    """O has no straight-line-rent tag in Fase 0's data — AFFO must
    still compute (treating that one adjustment as omitted) but with an
    explicit disclosure note naming the limitation."""
    ffo_result = compute_ffo("O", net_income=1069783000, depreciation_and_amortization=2524200000, as_reported_cashflow=O_CASHFLOW)
    r = compute_affo(ffo_result, as_reported_cashflow=O_CASHFLOW)
    assert r["tags_matched"]["straight_line_rent"] == []
    assert r["components"]["straight_line_rent_adjustment"] == 0.0
    assert any("alquiler lineal" in n and ("NO disponible" in n or "no disponible" in n) for n in r["notes"])
    assert r["components"]["maintenance_capex"] == 131800000


def test_affo_vici_zero_maintenance_capex_treated_as_structural_not_missing():
    """VICI: no maintenance-capex tag at all — real triple-net-lease
    structural fact (tenant bears capex), must be treated as a real $0,
    with a disclosure distinguishing it from a data gap."""
    ffo_result = compute_ffo("VICI", net_income=800000000, depreciation_and_amortization=3637000, as_reported_cashflow=VICI_CASHFLOW)
    r = compute_affo(ffo_result, as_reported_cashflow=VICI_CASHFLOW)
    assert r["components"]["maintenance_capex"] == 0.0
    assert r["tags_matched"]["maintenance_capex"] == []
    assert any("característica real del modelo de negocio" in n for n in r["notes"])


def test_affo_insufficient_data_propagates_from_ffo():
    ffo_result = compute_ffo("XYZ", net_income=None, depreciation_and_amortization=None)
    r = compute_affo(ffo_result)
    assert r["affo"] is None
    assert r["confidence"] == "insufficient_data"


def test_sum_matched_tags_distinguishes_none_from_confirmed_zero():
    """A tag present with value 0 must NOT be conflated with no tag
    matching at all — the caller needs that distinction to know whether
    a real $0 was reported or the data simply isn't there."""
    no_match, tags = _sum_matched_tags({"unrelatedtag": 500}, GAIN_LOSS_ON_SALE_TAGS)
    assert no_match is None
    assert tags == []

    confirmed_zero, tags2 = _sum_matched_tags({"gainlossonsaleofproperties": 0}, GAIN_LOSS_ON_SALE_TAGS)
    assert confirmed_zero == 0
    assert tags2 == ["gainlossonsaleofproperties"]


def test_relative_pffo_valuation_uses_recency_weighted_history():
    # 4 trailing periods, P/FFO trending up — recency weighting should
    # pull the anchor above a flat average of (10, 12, 14, 16) = 13.
    history = [(0, 10.0), (1, 12.0), (2, 14.0), (3, 16.0)]
    r = compute_relative_pffo_valuation(history, current_ffo_per_share=5.0)
    assert r["confidence"] == "valid"
    flat_avg = sum(v for _, v in history) / len(history)
    assert r["pffo_multiple_used"] > flat_avg
    assert r["fair_value_per_share"] == pytest.approx(r["pffo_multiple_used"] * 5.0, abs=0.01)


def test_relative_pffo_valuation_blends_peer_comparables_when_given():
    history = [(0, 10.0), (1, 10.0)]
    without_peers = compute_relative_pffo_valuation(history, current_ffo_per_share=5.0)
    with_peers = compute_relative_pffo_valuation(history, current_ffo_per_share=5.0, peer_pffo_multiples=[20.0, 22.0])
    assert with_peers["pffo_multiple_used"] > without_peers["pffo_multiple_used"]


def test_relative_pffo_valuation_insufficient_data_with_no_anchor_at_all():
    r = compute_relative_pffo_valuation([], current_ffo_per_share=5.0)
    assert r["fair_value_per_share"] is None
    assert r["confidence"] == "insufficient_data"


def test_relative_pffo_valuation_insufficient_data_with_no_ffo_per_share():
    r = compute_relative_pffo_valuation([(0, 15.0)], current_ffo_per_share=None)
    assert r["fair_value_per_share"] is None
    assert r["confidence"] == "insufficient_data"


def test_maintenance_and_growth_capex_tag_lists_are_disjoint():
    """A sanity guard on the module's own constants: a tag must never
    appear in both the maintenance and growth capex candidate lists, or
    the same dollar could get double-counted/misclassified depending on
    which function runs first."""
    assert set(MAINTENANCE_CAPEX_TAGS).isdisjoint(set(__import__(
        "app.services.valuation.reit_ffo_engine", fromlist=["GROWTH_CAPEX_TAGS"]
    ).GROWTH_CAPEX_TAGS))


def test_straight_line_rent_tags_disjoint_from_gain_loss_tags():
    assert set(STRAIGHT_LINE_RENT_TAGS).isdisjoint(set(GAIN_LOSS_ON_SALE_TAGS))


# ── Fase 4b: compute_historical_pffo_band / compute_peer_pffo_multiples ──
# Both functions hit live data (FMP as-reported series, historical prices,
# and — for peers — a full get_fundamental_analysis call per peer), so
# these tests mock those boundaries rather than hitting the network.

def _fake_period(date, net_income, eps, da, gain_loss=0):
    return {
        "date": date,
        "data": {
            "netincomelossavailabletocommonstockholdersbasic": net_income,
            "earningspersharediluted": eps,
            "depreciationandamortization": da,
            "gainlossonsaleofproperties": gain_loss,
        },
    }


@pytest.fixture(autouse=True)
def _no_live_sec_lookup(monkeypatch):
    # Fase 3C's SEC EDGAR cross-validation makes a real network call by
    # default — every test in this module gets a safe no-op stand-in
    # (None = "no correction available") unless it explicitly overrides
    # this to exercise the real correction path.
    monkeypatch.setattr(
        "app.services.sec_edgar_service.get_annual_concept_value",
        lambda ticker, concept, period_end: None,
    )


def test_historical_pffo_band_builds_real_multiples_from_5_periods(monkeypatch):
    # 5 periods, flat $2/share FFO-ish inputs so the per-period math is
    # easy to hand-check; prices step up each year so the resulting
    # multiples are distinguishable (not all identical).
    dates = ["2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    prices = {d: 20.0 + i * 2 for i, d in enumerate(dates)}

    def fake_series(ticker, statement, limit=6):
        return periods

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series", fake_series
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=5)
    assert r["periods_used"] == 5
    assert len(r["historical_pffo_multiples"]) == 5
    # implied_shares = net_income / eps = 200/2 = 100; ffo = 200 + 50 - 0 = 250; ffo_per_share = 2.5
    idx0, multiple0 = r["historical_pffo_multiples"][0]
    assert multiple0 == pytest.approx(20.0 / 2.5, abs=0.01)


def test_historical_pffo_band_insufficient_data_below_5_real_periods(monkeypatch):
    dates = ["2023-12-31", "2024-12-31", "2025-12-31"]  # only 3 — below the 5-year floor
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    prices = {d: 20.0 for d in dates}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=3)
    assert r["historical_pffo_multiples"] == []
    assert r["periods_used"] == 3


def test_historical_pffo_band_skips_periods_missing_price_or_eps(monkeypatch):
    dates = ["2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    # One period has no real historical price available (a real, honest gap).
    prices = {d: 20.0 for d in dates[:-1]}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=5)
    # 4 usable periods is still below the 5-year floor, so the band stays
    # empty rather than fabricating a "history" claim off 4 real points —
    # same discipline as historical_valuation_service.py's own gate.
    assert r["periods_used"] == 4
    assert r["historical_pffo_multiples"] == []
    assert any("omitidos" in n for n in r["notes"])


def test_historical_pffo_band_excludes_negative_da_period(monkeypatch):
    # Reproduces the PLD case: 6 periods, one (2022, a real post-acquisition
    # restatement year) reports a mathematically impossible negative D&A.
    # That single period must be excluded from the historical anchor —
    # not zeroed, not left in — while the other 5 valid periods are
    # untouched and the exclusion is reported in `notes`.
    dates = ["2020-12-31", "2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    bad_idx = dates.index("2022-12-31")
    periods[bad_idx] = _fake_period("2022-12-31", net_income=200.0, eps=2.0, da=-1_800_000.0)
    prices = {d: 20.0 for d in dates}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=6)
    assert r["periods_used"] == 5
    assert len(r["historical_pffo_multiples"]) == 5
    assert r["periods_excluded_negative_da"] == ["2022-12-31"]
    assert any("D&A negativo" in n for n in r["notes"])
    # No period's multiple was derived from the negative-D&A figure.
    assert all(m > 0 for _, m in r["historical_pffo_multiples"])


def test_historical_pffo_band_all_positive_da_unaffected(monkeypatch):
    # Regression: a ticker with no negative-D&A periods must produce the
    # exact same result as before the guard existed — no exclusions at all.
    dates = ["2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    prices = {d: 20.0 + i * 2 for i, d in enumerate(dates)}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=5)
    assert r["periods_used"] == 5
    assert r["periods_excluded_negative_da"] == []
    assert not any("D&A negativo" in n for n in r["notes"])


def test_historical_pffo_band_all_negative_da_yields_no_observations(monkeypatch):
    # If every period has a negative D&A, the band must stay empty
    # (never fabricated, never zero-substituted) — same discipline as the
    # existing insufficient-real-periods gate.
    dates = ["2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=-50.0) for d in dates]
    prices = {d: 20.0 for d in dates}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=5)
    assert r["historical_pffo_multiples"] == []
    assert r["periods_used"] == 0
    assert len(r["periods_excluded_negative_da"]) == 5


def test_historical_pffo_band_sec_edgar_corrects_negative_da(monkeypatch):
    # Reproduces the REAL PLD finding (Fase 3C): SEC EDGAR's own filed
    # figure for FY2022 is +1,812,777,000 — the exact same magnitude as
    # FMP's reported -1,812,777,000, just sign-flipped. When SEC data is
    # available, the period must be CORRECTED and INCLUDED (never just
    # excluded) — recovering real history instead of discarding it.
    dates = ["2020-12-31", "2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    periods[dates.index("2022-12-31")] = _fake_period("2022-12-31", net_income=200.0, eps=2.0, da=-1_812_777_000.0)
    prices = {d: 20.0 for d in dates}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )
    monkeypatch.setattr(
        "app.services.sec_edgar_service.get_annual_concept_value",
        lambda ticker, concept, period_end: 1_812_777_000.0 if period_end == "2022-12-31" else None,
    )

    r = compute_historical_pffo_band("FAKE", years=6)
    assert r["periods_used"] == 6  # all 6 — the bad period was fixed, not dropped
    assert r["periods_excluded_negative_da"] == []
    assert r["periods_corrected_sec_edgar"] == ["2022-12-31"]
    assert any("SEC EDGAR" in n for n in r["notes"])
    assert all(m > 0 for _, m in r["historical_pffo_multiples"])


def test_historical_pffo_band_sec_edgar_unavailable_still_excludes(monkeypatch):
    # When SEC has no CIK/concept data for this ticker (the default
    # autouse stub), the existing negative-D&A exclusion guard is the
    # fallback — confirmed unaffected by the new SEC-correction code path.
    dates = ["2020-12-31", "2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = [_fake_period(d, net_income=200.0, eps=2.0, da=50.0) for d in dates]
    periods[dates.index("2022-12-31")] = _fake_period("2022-12-31", net_income=200.0, eps=2.0, da=-1_800_000.0)
    prices = {d: 20.0 for d in dates}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )

    r = compute_historical_pffo_band("FAKE", years=6)
    assert r["periods_used"] == 5
    assert r["periods_excluded_negative_da"] == ["2022-12-31"]
    assert r["periods_corrected_sec_edgar"] == []


def test_historical_pffo_band_custom_tag_skips_sec_lookup(monkeypatch):
    # A one-off filer-specific extension tag (e.g. SPG's own D&A tag name)
    # has no real us-gaap concept SEC can resolve — the cross-validation
    # must never attempt (or fabricate) a lookup for it.
    sec_calls = []
    dates = ["2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31"]
    periods = []
    for d in dates:
        p = _fake_period(d, net_income=200.0, eps=2.0, da=50.0)
        del p["data"]["depreciationandamortization"]
        p["data"]["depreciationandamortizationcashflows"] = 50.0  # SPG's one-off tag
        periods.append(p)
    prices = {d: 20.0 for d in dates}

    monkeypatch.setattr(
        "app.services.valuation.reit_ffo_engine.fetch_as_reported_statement_series",
        lambda ticker, statement, limit=6: periods,
    )
    monkeypatch.setattr(
        "app.services.financial_data_service.get_historical_prices_near_dates",
        lambda ticker, ds: prices,
    )
    monkeypatch.setattr(
        "app.services.sec_edgar_service.get_annual_concept_value",
        lambda ticker, concept, period_end: sec_calls.append((ticker, concept, period_end)),
    )

    r = compute_historical_pffo_band("FAKE", years=5)
    assert r["periods_used"] == 5
    assert sec_calls == []  # never looked up — not a standard us-gaap concept


def test_check_structural_rerating_fires_above_full_historical_band():
    # Reproduces the real VTR case: live multiple above every historical
    # observation used to build the own-history anchor.
    hist = [(0, 13.02), (1, 15.5), (2, 18.0), (3, 22.09)]
    notice = check_structural_rerating(30.24, hist)
    assert notice is not None
    assert "30.24x" in notice
    assert "13.02x" in notice and "22.09x" in notice


def test_check_structural_rerating_silent_within_band():
    hist = [(0, 13.02), (1, 15.5), (2, 18.0), (3, 22.09)]
    assert check_structural_rerating(18.0, hist) is None  # inside the band
    assert check_structural_rerating(22.09, hist) is None  # exactly at the max — not ABOVE it


def test_check_structural_rerating_none_on_missing_inputs():
    assert check_structural_rerating(None, [(0, 13.02)]) is None
    assert check_structural_rerating(30.0, []) is None
    assert check_structural_rerating(0.0, [(0, 13.02)]) is None  # falsy multiple, never fabricated


def test_peer_pffo_multiples_skips_failures_and_self_ticker(monkeypatch):
    calls = []

    def fake_get_fundamental_analysis(peer, _compute_peer_dependent_data=True):
        calls.append((peer, _compute_peer_dependent_data))
        if peer == "BADPEER":
            raise RuntimeError("live fetch failed")
        if peer == "NOFFO":
            return {"dcf": {"ffo_affo": {}}}
        return {"dcf": {"ffo_affo": {"current_pffo_multiple": 15.0 if peer == "GOODPEER" else 18.0}}}

    monkeypatch.setattr(
        "app.services.fundamental_analysis_service.get_fundamental_analysis",
        fake_get_fundamental_analysis,
    )

    r = compute_peer_pffo_multiples("SELF", ["SELF", "GOODPEER", "BADPEER", "NOFFO", "OTHERPEER"])

    assert "SELF" not in [c[0] for c in calls]  # never calls itself
    assert sorted(r["peers_used"]) == ["GOODPEER", "OTHERPEER"]
    assert sorted(r["peer_pffo_multiples"]) == [15.0, 18.0]
    # Regression guard for the Fase 4b mutual-peer-group recursion bug:
    # every peer fetch here MUST be made with _compute_peer_dependent_data
    # False, or REIT sub-industry peer groups (which are mutual — e.g. O's
    # own Retail-REIT peers include FRT, whose own peers include O right
    # back) recurse without bound.
    assert all(dep is False for _, dep in calls)


def test_peer_pffo_multiples_respects_max_peers(monkeypatch):
    calls = []
    monkeypatch.setattr(
        "app.services.fundamental_analysis_service.get_fundamental_analysis",
        lambda peer, _compute_peer_dependent_data=True: (calls.append(peer), {"dcf": {"ffo_affo": {"current_pffo_multiple": 10.0}}})[1],
    )
    r = compute_peer_pffo_multiples("SELF", ["P1", "P2", "P3", "P4"], max_peers=2)
    assert len(calls) == 2
    assert len(r["peer_pffo_multiples"]) == 2
