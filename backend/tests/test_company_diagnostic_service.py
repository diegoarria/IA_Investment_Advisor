from app.services.company_diagnostic_service import (
    _primary_scenarios, _pillar_scores, _score_label, _badges, _fmt_money, _fmt_pct,
    _reit_simplicity_score, build_company_diagnostic,
)


class TestFmtHelpers:
    def test_fmt_money_billions(self):
        assert _fmt_money(3_400_000_000) == "$3.4B"

    def test_fmt_money_millions(self):
        assert _fmt_money(150_000_000) == "$150M"

    def test_fmt_money_small(self):
        assert _fmt_money(5000) == "$5,000"

    def test_fmt_money_none(self):
        assert _fmt_money(None) == "N/D"

    def test_fmt_pct(self):
        assert _fmt_pct(9.73) == "9.7%"

    def test_fmt_pct_none(self):
        assert _fmt_pct(None) == "N/D"


class TestPrimaryScenarios:
    def test_prefers_gqv_when_ok_and_scenarios_present(self):
        dcf = {
            "gqv_fair_value": {
                "status": "ok",
                "scenarios": {
                    "bear": {"fair_value_per_share": 30.0}, "base": {"fair_value_per_share": 40.0}, "bull": {"fair_value_per_share": 50.0},
                    "current_price": 29.0, "margin_of_safety_pct": 27.5,
                },
                "uncertainty_profile": {"data_confidence": {"score": 90}},
                "reality_gate": {"pass_rate": 91.7},
            },
            "scenarios": {"pessimistic": {"intrinsic_value_per_share": 10.0}, "base": {"intrinsic_value_per_share": 20.0}, "optimistic": {"intrinsic_value_per_share": 30.0}},
            "current_price": 29.0, "margin_of_safety_pct": 5.0,
        }
        result = _primary_scenarios(dcf)
        assert result["source"] == "gqv"
        assert result["base"] == 40.0
        assert result["reality_gate_pass_rate"] == 91.7

    def test_falls_back_to_legacy_dcf_when_gqv_missing(self):
        dcf = {
            "gqv_fair_value": None,
            "scenarios": {"pessimistic": {"intrinsic_value_per_share": 10.0}, "base": {"intrinsic_value_per_share": 20.0}, "optimistic": {"intrinsic_value_per_share": 30.0}},
            "current_price": 15.0, "margin_of_safety_pct": 25.0,
            "uncertainty_profile": {"data_confidence": {"score": 70}},
        }
        result = _primary_scenarios(dcf)
        assert result["source"] == "dcf"
        assert result["base"] == 20.0
        assert result["reality_gate_pass_rate"] is None

    def test_falls_back_when_gqv_status_not_ok(self):
        dcf = {
            "gqv_fair_value": {"status": "insufficient_data", "scenarios": None},
            "scenarios": {"pessimistic": {"intrinsic_value_per_share": 10.0}, "base": {"intrinsic_value_per_share": 20.0}, "optimistic": {"intrinsic_value_per_share": 30.0}},
            "current_price": 15.0, "margin_of_safety_pct": 25.0,
        }
        result = _primary_scenarios(dcf)
        assert result["source"] == "dcf"

    def test_returns_none_when_neither_has_a_real_base_value(self):
        dcf = {"gqv_fair_value": None, "scenarios": None}
        assert _primary_scenarios(dcf) is None

    def test_returns_none_for_empty_dcf(self):
        assert _primary_scenarios({}) is None


class TestPillarScores:
    def _scenarios(self, **overrides):
        base = {
            "margin_of_safety_pct": 20.0,
            "uncertainty_profile": {"data_confidence": {"score": 80}},
            "reality_gate_pass_rate": 90.0,
        }
        base.update(overrides)
        return base

    def test_computes_all_four_pillars(self):
        data = {"business_quality_score": 85, "financial_strength_score": 90}
        result = _pillar_scores(data, self._scenarios())
        assert result["quality"] == 85
        assert result["trust"] == 90
        assert result["value"] == 70  # 50 + 20
        assert result["simplicity"] == 85  # mean(80, 90)

    def test_value_clamped_at_0_and_100(self):
        data = {"business_quality_score": 50, "financial_strength_score": 50}
        high = _pillar_scores(data, self._scenarios(margin_of_safety_pct=200))
        low = _pillar_scores(data, self._scenarios(margin_of_safety_pct=-200))
        assert high["value"] == 100
        assert low["value"] == 0

    def test_simplicity_falls_back_to_single_signal(self):
        data = {"business_quality_score": 50, "financial_strength_score": 50}
        result = _pillar_scores(data, self._scenarios(reality_gate_pass_rate=None))
        assert result["simplicity"] == 80  # data_confidence only

    def test_none_when_quality_missing(self):
        data = {"business_quality_score": None, "financial_strength_score": 90}
        assert _pillar_scores(data, self._scenarios()) is None

    def test_none_when_margin_of_safety_missing(self):
        data = {"business_quality_score": 85, "financial_strength_score": 90}
        assert _pillar_scores(data, self._scenarios(margin_of_safety_pct=None)) is None

    def test_none_when_no_simplicity_signal_at_all(self):
        data = {"business_quality_score": 85, "financial_strength_score": 90}
        result = _pillar_scores(data, self._scenarios(uncertainty_profile={}, reality_gate_pass_rate=None))
        assert result is None


class TestScoreLabel:
    def test_high_score_undervalued(self):
        assert _score_label(88, 25.0) == "Calidad Máxima + Descuento"

    def test_high_score_overvalued(self):
        assert _score_label(88, -20.0) == "Calidad Máxima, Cara"

    def test_high_score_fair(self):
        assert _score_label(88, 1.0) == "Calidad Máxima, Precio Justo"

    def test_mid_tier(self):
        assert _score_label(65, 10.0) == "Buen Negocio + Descuento"

    def test_low_tier(self):
        assert _score_label(20, 10.0) == "Calidad Débil + Descuento"

    def test_no_margin_of_safety_data(self):
        assert _score_label(88, None) == "Calidad Máxima"


class TestBadges:
    def test_zero_debt_badge_fires(self):
        data = {"total_debt": 0.0, "net_cash": 3_400_000_000, "operating_margin_trend": [36.5]}
        scenarios = {"current_price": 29.0, "margin_of_safety_pct": 31.7}
        dcf = {"shares_outstanding": 100_000_000, "growth_buildup": {"avg_roic_pct": 22.0}, "industry_benchmarks": {}}
        badges = _badges(data=data, scenarios=scenarios, dcf=dcf)
        assert "Cero Deuda" in badges

    def test_high_roic_badge_fires(self):
        data = {"total_debt": 500_000_000, "net_cash": 0, "operating_margin_trend": [15.0]}
        scenarios = {"current_price": 29.0, "margin_of_safety_pct": 0.0}
        dcf = {"shares_outstanding": 100_000_000, "growth_buildup": {"avg_roic_pct": 25.0}, "industry_benchmarks": {}}
        badges = _badges(data=data, scenarios=scenarios, dcf=dcf)
        assert "ROIC Excepcional" in badges

    def test_never_more_than_3_badges(self):
        data = {"total_debt": 0.0, "net_cash": 3_400_000_000, "operating_margin_trend": [50.0]}
        scenarios = {"current_price": 10.0, "margin_of_safety_pct": 60.0}
        dcf = {
            "shares_outstanding": 100_000_000, "growth_buildup": {"avg_roic_pct": 30.0},
            "industry_benchmarks": {"median_operating_margin_pct": 10.0},
            "nuvos_fair_value": {"moat_duration": {"bucket": "15_plus"}},
        }
        badges = _badges(data=data, scenarios=scenarios, dcf=dcf)
        assert len(badges) <= 3

    def test_no_badges_when_nothing_fires(self):
        data = {"total_debt": 500_000_000, "net_cash": 0, "operating_margin_trend": [10.0]}
        scenarios = {"current_price": 100.0, "margin_of_safety_pct": 0.0}
        dcf = {"shares_outstanding": 100_000_000, "growth_buildup": {"avg_roic_pct": 5.0}, "industry_benchmarks": {}}
        badges = _badges(data=data, scenarios=scenarios, dcf=dcf)
        assert badges == []

    def test_never_raises_on_missing_market_cap_inputs(self):
        badges = _badges(data={}, scenarios={}, dcf={})
        assert badges == []

    def test_never_raises_when_nuvos_fair_value_is_a_float_not_a_dict(self):
        # Fase 3C regression: `dcf["nuvos_fair_value"]` is a plain float
        # (the REIT's own FFO/AFFO fair value per share) on the REIT path,
        # not the DCF/GQV dict shape (`{"moat_duration": {...}}`) this
        # function otherwise expects — confirmed live, crashed with
        # AttributeError before the isinstance guard was added.
        data = {"total_debt": 500_000_000, "net_cash": 0, "operating_margin_trend": [10.0]}
        scenarios = {"current_price": 100.0, "margin_of_safety_pct": 0.0}
        dcf = {
            "shares_outstanding": 100_000_000, "growth_buildup": {"avg_roic_pct": 5.0},
            "industry_benchmarks": {}, "nuvos_fair_value": 97.97,
        }
        badges = _badges(data=data, scenarios=scenarios, dcf=dcf)
        assert badges == []


class TestReitSimplicityScore:
    def test_none_when_pffo_valuation_not_valid(self):
        # No real FFO/AFFO Fair Value behind the card at all — nothing to score.
        assert _reit_simplicity_score({"ffo_confidence": "valid", "pffo_valuation": {"confidence": "insufficient_data"}}) is None
        assert _reit_simplicity_score({}) is None

    def test_scores_valid_pffo_with_valid_ffo_higher_than_under_review(self):
        # VTR/WELL confirmed live: ffo_confidence="under_review" but
        # pffo_valuation.confidence="valid" still feeds a real Fair Value —
        # must score lower than a ticker with a clean "valid" FFO, never
        # treated as equally confident, but never None either.
        clean = _reit_simplicity_score({
            "ffo_confidence": "valid",
            "pffo_valuation": {"confidence": "valid"},
            "historical_band_periods_used": 7,
            "historical_band_periods_excluded_negative_da": [],
        })
        under_review = _reit_simplicity_score({
            "ffo_confidence": "under_review",
            "pffo_valuation": {"confidence": "valid"},
            "historical_band_periods_used": 7,
            "historical_band_periods_excluded_negative_da": [],
        })
        assert clean is not None and under_review is not None
        assert clean > under_review

    def test_excluded_periods_lower_the_score(self):
        no_exclusions = _reit_simplicity_score({
            "ffo_confidence": "valid", "pffo_valuation": {"confidence": "valid"},
            "historical_band_periods_used": 7, "historical_band_periods_excluded_negative_da": [],
        })
        with_exclusions = _reit_simplicity_score({
            "ffo_confidence": "valid", "pffo_valuation": {"confidence": "valid"},
            "historical_band_periods_used": 7,
            "historical_band_periods_excluded_negative_da": ["2022-12-31", "2019-12-31"],
        })
        assert with_exclusions < no_exclusions

    def test_capped_below_primary_engine_range(self):
        score = _reit_simplicity_score({
            "ffo_confidence": "valid", "pffo_valuation": {"confidence": "valid"},
            "historical_band_periods_used": 50, "historical_band_periods_excluded_negative_da": [],
        })
        assert score <= 75


def _minimal_reit_data(**overrides):
    """Minimal get_fundamental_analysis()-shaped dict for a REIT on the
    legacy-DCF `scenarios` branch (the shape Fase 4b populates for a real
    P/FFO Fair Value) — same convention as
    test_financial_trends_persistence._minimal_data_with_trends."""
    base = {
        "company_name": "Test REIT", "sector": "Real Estate", "exchange": "NYSE",
        "business_quality_score": 73, "financial_strength_score": 35,
        # REITs still carry a real (if economically distorted by non-cash
        # depreciation) GAAP P/E from the generic data source — real
        # REITs confirmed live to have this populated, so the unrelated
        # "all 3 P/E fields None" gate elsewhere in this function doesn't
        # fire for them in practice; this fixture matches that.
        "pe_ratio": 45.2, "total_debt": 5_000_000_000, "net_cash": 0,
        "segments": [],
        "dcf": {
            "current_price": 28.29,
            "gqv_fair_value": None,
            "scenarios": {
                "pessimistic": {"intrinsic_value_per_share": 34.6},
                "base": {"intrinsic_value_per_share": 39.33},
                "optimistic": {"intrinsic_value_per_share": 44.1},
            },
            "current_price_top": None, "margin_of_safety_pct": 39.0,
            "nuvos_fair_value": 39.33,  # REIT shape: a float, not a dict
            "growth_buildup": {"avg_roic_pct": None},
            "sector_model_note": {
                "sector_type": "reit",
                "detalle": "Este es un REIT — su flujo de caja real se mide con FFO/AFFO.",
                "ffo_affo": {
                    "ffo_confidence": "valid",
                    "pffo_valuation": {"confidence": "valid", "fair_value_per_share": 39.33},
                    "historical_band_periods_used": 7,
                    "historical_band_periods_excluded_negative_da": [],
                },
            },
        },
    }
    base.update(overrides)
    return base


class TestBuildCompanyDiagnosticReit:
    def test_reit_diagnostic_no_longer_returns_none(self):
        # Fase 3A confirmed this returned None for every REIT (INVH/O/AVB)
        # before Fase 3C — the simplicity pillar had no REIT-specific
        # fallback. This locks in the fix end-to-end, not just the helper.
        data = _minimal_reit_data()
        result = build_company_diagnostic("TESTREIT", data, skip_comparables=True)
        assert result is not None
        assert result["sectorModelNote"]["sector_type"] == "reit"

    def test_reit_diagnostic_still_none_without_valid_pffo_valuation(self):
        # Genuine insufficient_data REIT (e.g. a real data gap) must still
        # return None — the fallback must never fabricate a score.
        data = _minimal_reit_data()
        data["dcf"]["sector_model_note"]["ffo_affo"]["pffo_valuation"] = {"confidence": "insufficient_data"}
        result = build_company_diagnostic("TESTREIT", data, skip_comparables=True)
        assert result is None


class TestFallbackRelativeScenarios:
    def test_returns_none_without_relative_valuation(self):
        from app.services.company_diagnostic_service import _fallback_relative_scenarios
        assert _fallback_relative_scenarios({"current_price": 10.0}, {}) is None

    def test_returns_none_without_price(self):
        from app.services.company_diagnostic_service import _fallback_relative_scenarios
        dcf = {"relative_valuation": {"intrinsic_value_per_share": 20.0, "implied_values_by_multiple": {"ev_sales": 20.0}, "peer_count": 8}}
        assert _fallback_relative_scenarios(dcf, {}) is None

    def test_builds_band_from_two_real_multiples(self):
        from app.services.company_diagnostic_service import _fallback_relative_scenarios
        dcf = {
            "current_price": 14.3,
            "relative_valuation": {
                "intrinsic_value_per_share": 18.0,
                "implied_values_by_multiple": {"ev_sales": 16.0, "p_fcf": 20.0},
                "peer_count": 9,
                # Real output of numeric_helpers.calc_margin_of_safety(18.0, 14.3)
                # — denominator is intrinsic value, not price (see that
                # helper's own docstring). Asserted below as a straight
                # pass-through, not re-derived.
                "margin_of_safety_pct": 20.6,
            },
        }
        s = _fallback_relative_scenarios(dcf, {})
        assert s["source"] == "relative_valuation"
        assert s["bear"] == 16.0 and s["bull"] == 20.0 and s["base"] == 18.0
        assert s["current_price"] == 14.3
        assert s["_peer_count"] == 9
        assert s["margin_of_safety_pct"] == 20.6

    def test_single_multiple_gets_disclosed_fixed_band(self):
        from app.services.company_diagnostic_service import _fallback_relative_scenarios
        dcf = {
            "current_price": 10.0,
            "relative_valuation": {
                "intrinsic_value_per_share": 12.0,
                "implied_values_by_multiple": {"ev_sales": 12.0},
                "peer_count": 6,
            },
        }
        s = _fallback_relative_scenarios(dcf, {})
        assert s["bear"] == round(12.0 * 0.88, 2)
        assert s["bull"] == round(12.0 * 1.12, 2)

    def test_falls_back_to_data_current_price_when_dcf_lacks_one(self):
        from app.services.company_diagnostic_service import _fallback_relative_scenarios
        dcf = {"relative_valuation": {"intrinsic_value_per_share": 5.0, "implied_values_by_multiple": {"ev_sales": 5.0}, "peer_count": 5}}
        s = _fallback_relative_scenarios(dcf, {"current_price": 4.0})
        assert s["current_price"] == 4.0


class TestPillarScoresFallbackSimplicity:
    def test_uses_fallback_simplicity_when_no_real_uncertainty_profile(self):
        from app.services.company_diagnostic_service import _pillar_scores
        scenarios = {"margin_of_safety_pct": 10.0, "uncertainty_profile": None, "reality_gate_pass_rate": None}
        data = {"business_quality_score": 50, "financial_strength_score": 60}
        result = _pillar_scores(data, scenarios, fallback_simplicity=42)
        assert result is not None
        assert result["simplicity"] == 42

    def test_still_none_without_fallback_and_without_real_signals(self):
        from app.services.company_diagnostic_service import _pillar_scores
        scenarios = {"margin_of_safety_pct": 10.0, "uncertainty_profile": None, "reality_gate_pass_rate": None}
        data = {"business_quality_score": 50, "financial_strength_score": 60}
        assert _pillar_scores(data, scenarios) is None
