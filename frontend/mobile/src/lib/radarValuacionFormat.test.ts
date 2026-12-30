import {
  valuationStatus,
  scenarioValues,
  scenarioBreakdownKey,
  hasDcfDetail,
  hasRealFcfTrack,
  priceHistoryMarkerPct,
} from "./radarValuacionFormat";
import type { ValuationScenarios } from "./types/companyDiagnostic";

function baseValuation(overrides: Partial<ValuationScenarios> = {}): ValuationScenarios {
  return {
    conservative: 80, baseFairValue: 100, optimistic: 120, currentPrice: 90, marginOfSafetyPercent: 10,
    peCurrent: null, peHistoricalAvg: null, evFcf: null, fcfAssumptions: null, waccDetails: null,
    peForward: null, peNormalized: null, analystTarget: null, classification: null, fairPeBreakdown: null,
    shadowDualTrack: null, scenarioBreakdown: null, priceHistoryContext: null, fairValueChart: null,
    dualTrack: null,
    ...overrides,
  };
}

describe("valuationStatus (re-exported, not re-derived)", () => {
  it("undervalued when price is well below fair value", () => {
    expect(valuationStatus(100, 80)?.verdict).toBe("undervalued");
  });

  it("overvalued when price is well above fair value", () => {
    expect(valuationStatus(100, 120)?.verdict).toBe("overvalued");
  });

  it("returns null without real price/fair-value inputs — never a fabricated verdict", () => {
    expect(valuationStatus(null, 100)).toBeNull();
    expect(valuationStatus(100, null)).toBeNull();
  });
});

describe("scenarioValues", () => {
  it("maps the 3 real scenario fields directly, never swapped", () => {
    const v = baseValuation();
    expect(scenarioValues(v)).toEqual({ conservative: 80, base: 100, optimistic: 120 });
  });
});

describe("scenarioBreakdownKey", () => {
  it("maps conservative->bear, base->base, optimistic->bull — exact Web mapping, never crossed", () => {
    expect(scenarioBreakdownKey("conservative")).toBe("bear");
    expect(scenarioBreakdownKey("base")).toBe("base");
    expect(scenarioBreakdownKey("optimistic")).toBe("bull");
  });
});

describe("hasDcfDetail", () => {
  it("true only when BOTH breakdown exists AND the scenario's own EPS is real", () => {
    expect(hasDcfDetail({ bear: { eps: 1, fair_pe: 10, fair_value_per_share: 10 }, base: { eps: 2, fair_pe: 10, fair_value_per_share: 20 }, bull: { eps: 3, fair_pe: 10, fair_value_per_share: 30 } }, { eps: 2, fair_pe: 10 })).toBe(true);
  });

  it("false when breakdown is null — never fabricates a DCF detail", () => {
    expect(hasDcfDetail(null, { eps: 2, fair_pe: 10 })).toBe(false);
  });

  it("false when the selected scenario's own EPS is null (financial-sector model)", () => {
    expect(hasDcfDetail({ bear: { eps: null, fair_pe: 10, fair_value_per_share: null }, base: { eps: null, fair_pe: 10, fair_value_per_share: null }, bull: { eps: null, fair_pe: 10, fair_value_per_share: null } }, { eps: null, fair_pe: 10 })).toBe(false);
  });
});

describe("hasRealFcfTrack", () => {
  const fullDualTrack: ValuationScenarios["dualTrack"] = {
    earnings_track_value: 100, earnings_track_weight_pct: 55, fcf_track_value: 110, fcf_track_weight_pct: 45, blended_fair_value: 105, version: "v1",
  };

  it("true only for the BASE scenario with all 3 real dualTrack fields", () => {
    expect(hasRealFcfTrack("base", fullDualTrack)).toBe(true);
  });

  it("false for conservative/optimistic even with a full real dualTrack — base-only by design", () => {
    expect(hasRealFcfTrack("conservative", fullDualTrack)).toBe(false);
    expect(hasRealFcfTrack("optimistic", fullDualTrack)).toBe(false);
  });

  it("false when dualTrack is null", () => {
    expect(hasRealFcfTrack("base", null)).toBe(false);
  });

  it("false when any one of the 3 real fields is missing", () => {
    expect(hasRealFcfTrack("base", { ...fullDualTrack, fcf_track_value: null })).toBe(false);
    expect(hasRealFcfTrack("base", { ...fullDualTrack, earnings_track_weight_pct: null })).toBe(false);
    expect(hasRealFcfTrack("base", { ...fullDualTrack, fcf_track_weight_pct: null })).toBe(false);
  });
});

describe("priceHistoryMarkerPct", () => {
  it("places the marker at (100 - pct) along the cheap->expensive bar", () => {
    expect(priceHistoryMarkerPct(70)).toBe(30);
  });

  it("clamps to a minimum of 4 — never flush against the left edge", () => {
    expect(priceHistoryMarkerPct(99)).toBe(4);
  });

  it("clamps to a maximum of 96 — never flush against the right edge", () => {
    expect(priceHistoryMarkerPct(1)).toBe(96);
  });
});
