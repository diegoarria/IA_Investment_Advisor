"""
2026-12-09 — P0 found during the LRCX pre-persistence audit (Diego): the
full diagnostic's `financialHealth.operatingCashFlow` was built from
`data["fcf_trend"]` (free cash flow) instead of `data["ocf_trend"]` (real
operating cash flow) — a mislabeling bug, confirmed live for LRCX
(showed "$4.9B", the FCF figure, under a field labeled "operating cash
flow" whose real value is "$5.9B"). `build_financial_trends` right below
the buggy line has ALWAYS mapped `operatingCashFlow` -> `ocf_trend`
correctly; `financial_health`'s own construction simply never matched it.

Pre-existing bug, not introduced by the Fase 2 selective-recovery work —
it affects every ticker's full diagnostic already in production (the
Trust pillar's "Flujo de Caja Operativo" tile), caught only because that
work happened to inspect this exact field closely before persisting it
for LRCX.
"""
from app.services.company_diagnostic_service import build_company_diagnostic, _fmt_money

from tests.test_financial_trends_persistence import _minimal_data_with_trends


def test_financial_health_operating_cash_flow_uses_ocf_trend_not_fcf_trend():
    data = _minimal_data_with_trends()
    result = build_company_diagnostic("AXON", data)

    assert result is not None
    # ocf_trend's last value (27) and fcf_trend's last value (20) are
    # deliberately different in this fixture specifically so this
    # assertion cannot pass by coincidence if the bug ever regresses.
    assert result["financialHealth"]["operatingCashFlow"] == _fmt_money(27, "es")
    assert result["financialHealth"]["operatingCashFlow"] != _fmt_money(20, "es")
    # And it must match financialTrends' own (already-correct) operatingCashFlow
    # for the same latest year — the two fields describing the same real
    # concept must never disagree.
    assert result["financialTrends"]["operatingCashFlow"][-1] == 27


def test_financial_health_operating_cash_flow_none_when_ocf_trend_empty():
    """Never silently falls back to fcf_trend when ocf_trend itself is
    genuinely empty — an honest None/'N/D', not a mislabeled substitute."""
    data = _minimal_data_with_trends(ocf_trend=[])
    result = build_company_diagnostic("AXON", data)

    assert result is not None
    assert result["financialHealth"]["operatingCashFlow"] == _fmt_money(None, "es")
