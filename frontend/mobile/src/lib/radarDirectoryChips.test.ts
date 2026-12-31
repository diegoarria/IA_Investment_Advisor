import { pickRadarSpotlightEntries, RADAR_SPOTLIGHT_MIN_RESULTS } from "./radarDirectoryChips";
import type { RadarDirectoryEntry } from "./radarDirectoryChips";

function entry(overrides: Partial<RadarDirectoryEntry>): RadarDirectoryEntry {
  return {
    ticker: "AAA",
    name: "Example Co",
    sector: "Technology",
    price: 100,
    intrinsic_value_base: 150,
    valuation_verdict: "undervalued",
    mos_pct: 30,
    score_nuvos: 85,
    ...overrides,
  };
}

describe("pickRadarSpotlightEntries", () => {
  it("picks eligible entries ordered by mos_pct descending", () => {
    const entries = [
      entry({ ticker: "A", mos_pct: 20 }),
      entry({ ticker: "B", mos_pct: 60 }),
      entry({ ticker: "C", mos_pct: 40 }),
    ];
    expect(pickRadarSpotlightEntries(entries).map((e) => e.ticker)).toEqual(["B", "C", "A"]);
  });

  it("excludes entries that are not undervalued", () => {
    const entries = [
      entry({ ticker: "A", mos_pct: 60, valuation_verdict: "undervalued" }),
      entry({ ticker: "B", mos_pct: 90, valuation_verdict: "overvalued" }),
      entry({ ticker: "C", mos_pct: 70, valuation_verdict: "fair" }),
      entry({ ticker: "D", mos_pct: 50, valuation_verdict: "undervalued" }),
      entry({ ticker: "E", mos_pct: 45, valuation_verdict: "undervalued" }),
    ];
    expect(pickRadarSpotlightEntries(entries).map((e) => e.ticker)).toEqual(["A", "D", "E"]);
  });

  it("excludes entries with no confirmed score, even if undervalued", () => {
    const entries = [
      entry({ ticker: "A", mos_pct: 60, score_nuvos: null }),
      entry({ ticker: "B", mos_pct: 50, score_nuvos: 85 }),
      entry({ ticker: "C", mos_pct: 40, score_nuvos: 90 }),
      entry({ ticker: "D", mos_pct: 35, score_nuvos: 80 }),
    ];
    expect(pickRadarSpotlightEntries(entries).map((e) => e.ticker)).toEqual(["B", "C", "D"]);
  });

  it("excludes entries with no mos_pct", () => {
    const entries = [
      entry({ ticker: "A", mos_pct: null }),
      entry({ ticker: "B", mos_pct: 50 }),
      entry({ ticker: "C", mos_pct: 45 }),
      entry({ ticker: "D", mos_pct: 40 }),
    ];
    expect(pickRadarSpotlightEntries(entries).map((e) => e.ticker)).toEqual(["B", "C", "D"]);
  });

  it("returns an empty array rather than padding when below the minimum", () => {
    expect(RADAR_SPOTLIGHT_MIN_RESULTS).toBeGreaterThan(1);
    const entries = [entry({ ticker: "A", mos_pct: 60 })];
    expect(pickRadarSpotlightEntries(entries)).toEqual([]);
  });

  it("caps the result at the requested count", () => {
    const entries = Array.from({ length: 10 }, (_, i) => entry({ ticker: `T${i}`, mos_pct: i }));
    expect(pickRadarSpotlightEntries(entries, 4)).toHaveLength(4);
  });

  it("returns empty for an empty directory", () => {
    expect(pickRadarSpotlightEntries([])).toEqual([]);
  });
});
