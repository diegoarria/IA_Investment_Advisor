import { describe, expect, it } from "vitest";
import { filterRadarDirectoryByChips } from "./radarDirectoryChips";

function entry(overrides: Partial<Parameters<typeof filterRadarDirectoryByChips>[0][number]> = {}) {
  return {
    ticker: "XOM",
    name: "Exxon Mobil",
    sector: "Energy",
    price: 100,
    intrinsic_value_base: 110,
    valuation_verdict: null,
    mos_pct: null,
    score_nuvos: null,
    ...overrides,
  };
}

describe("filterRadarDirectoryByChips", () => {
  it("shows nothing when no sector chip is selected", () => {
    const entries = [entry({ ticker: "XOM" }), entry({ ticker: "CVX" })];
    expect(filterRadarDirectoryByChips(entries, null, new Set())).toEqual([]);
  });

  it("shows every entry in the sector when no criteria are selected", () => {
    const entries = [
      entry({ ticker: "XOM", sector: "Energy" }),
      entry({ ticker: "MSFT", sector: "Technology" }),
    ];
    const result = filterRadarDirectoryByChips(entries, "Energy", new Set());
    expect(result.map((r) => r.ticker)).toEqual(["XOM"]);
  });

  it("single chip: undervalued only keeps undervalued verdicts", () => {
    const entries = [
      entry({ ticker: "A", sector: "Energy", valuation_verdict: "undervalued" }),
      entry({ ticker: "B", sector: "Energy", valuation_verdict: "fair" }),
      entry({ ticker: "C", sector: "Energy", valuation_verdict: "overvalued" }),
    ];
    const result = filterRadarDirectoryByChips(entries, "Energy", new Set(["undervalued"]));
    expect(result.map((r) => r.ticker)).toEqual(["A"]);
  });

  it("single chip: high quality only keeps score >= 80", () => {
    const entries = [
      entry({ ticker: "A", sector: "Energy", score_nuvos: 80 }),
      entry({ ticker: "B", sector: "Energy", score_nuvos: 79 }),
      entry({ ticker: "C", sector: "Energy", score_nuvos: null }),
    ];
    const result = filterRadarDirectoryByChips(entries, "Energy", new Set(["highQuality"]));
    expect(result.map((r) => r.ticker)).toEqual(["A"]);
  });

  it("combining both criteria is a union, not an intersection", () => {
    const entries = [
      entry({ ticker: "UNDERVALUED_ONLY", sector: "Energy", valuation_verdict: "undervalued", score_nuvos: 10 }),
      entry({ ticker: "QUALITY_ONLY", sector: "Energy", valuation_verdict: "fair", score_nuvos: 90 }),
      entry({ ticker: "NEITHER", sector: "Energy", valuation_verdict: "fair", score_nuvos: 10 }),
    ];
    const result = filterRadarDirectoryByChips(entries, "Energy", new Set(["undervalued", "highQuality"]));
    expect(result.map((r) => r.ticker).sort()).toEqual(["QUALITY_ONLY", "UNDERVALUED_ONLY"]);
  });

  it("deselecting one criterion independently narrows back without losing the other filter", () => {
    const entries = [
      entry({ ticker: "A", sector: "Energy", valuation_verdict: "undervalued", score_nuvos: 10 }),
      entry({ ticker: "B", sector: "Energy", valuation_verdict: "fair", score_nuvos: 90 }),
    ];
    const both = filterRadarDirectoryByChips(entries, "Energy", new Set(["undervalued", "highQuality"]));
    expect(both.map((r) => r.ticker).sort()).toEqual(["A", "B"]);

    const onlyQuality = filterRadarDirectoryByChips(entries, "Energy", new Set(["highQuality"]));
    expect(onlyQuality.map((r) => r.ticker)).toEqual(["B"]);
  });

  it("a null valuation_verdict or null score never matches either criterion", () => {
    const entries = [entry({ ticker: "INSUFFICIENT_DATA", sector: "Energy", valuation_verdict: null, score_nuvos: null })];
    const result = filterRadarDirectoryByChips(entries, "Energy", new Set(["undervalued", "highQuality"]));
    expect(result).toEqual([]);
  });

  it("clearing filters (null sector, no criteria) returns to the empty/prompt state", () => {
    const entries = [entry({ ticker: "A", sector: "Energy", valuation_verdict: "undervalued" })];
    expect(filterRadarDirectoryByChips(entries, null, new Set())).toEqual([]);
  });

  it("Fase 5: no sector but a criterion active searches across every sector", () => {
    const entries = [
      entry({ ticker: "ENERGY_CO", sector: "Energy", valuation_verdict: "undervalued" }),
      entry({ ticker: "TECH_CO", sector: "Technology", valuation_verdict: "undervalued" }),
      entry({ ticker: "FAIR_CO", sector: "Materials", valuation_verdict: "fair" }),
    ];
    const result = filterRadarDirectoryByChips(entries, null, new Set(["undervalued"]));
    expect(result.map((r) => r.ticker).sort()).toEqual(["ENERGY_CO", "TECH_CO"]);
  });

  it("Fase 5: no sector + highQuality crosses sectors the same way", () => {
    const entries = [
      entry({ ticker: "A", sector: "Energy", score_nuvos: 85 }),
      entry({ ticker: "B", sector: "Healthcare", score_nuvos: 60 }),
    ];
    const result = filterRadarDirectoryByChips(entries, null, new Set(["highQuality"]));
    expect(result.map((r) => r.ticker)).toEqual(["A"]);
  });

  it("returns an explicit empty array (not a falsy value) when a real sector has zero qualifying tickers", () => {
    const entries = [entry({ ticker: "A", sector: "Materials", valuation_verdict: "overvalued" })];
    const result = filterRadarDirectoryByChips(entries, "Materials", new Set(["undervalued"]));
    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(0);
  });

  it("never leaks a ticker from another sector into the filtered result", () => {
    const entries = [
      entry({ ticker: "ENERGY_CO", sector: "Energy", valuation_verdict: "undervalued" }),
      entry({ ticker: "TECH_CO", sector: "Technology", valuation_verdict: "undervalued" }),
    ];
    const result = filterRadarDirectoryByChips(entries, "Energy", new Set(["undervalued"]));
    expect(result.map((r) => r.ticker)).toEqual(["ENERGY_CO"]);
  });
});
