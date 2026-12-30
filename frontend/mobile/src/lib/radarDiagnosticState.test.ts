import { classifyRadarDiagnostic } from "./radarDiagnosticState";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

const FULL: CompanyDiagnosticData = {
  ticker: "AAPL",
  companyName: "Apple",
  sector: "Technology",
  exchange: "NASDAQ",
  score: 80,
  scoreLabel: "Buen negocio",
  pillarScores: { quality: 90, trust: 90, value: 70, simplicity: 80 },
  badges: [],
  oneLinerPitch: "x",
  investmentThesis: null,
  revenueBreakdown: [],
  moatPoints: [],
  competitorComparison: null,
  sectorComparison: null,
  financialHealth: {
    longTermDebt: "$0", netCash: "$0", roic: "0%", operatingMargin: "0%", netMargin: "0%", operatingCashFlow: "$0",
  },
  roicAdjustedForBuybacks: false,
  valuation: {
    conservative: 10, baseFairValue: 15, optimistic: 20, currentPrice: 12, marginOfSafetyPercent: 20,
    peCurrent: null, peHistoricalAvg: null, evFcf: null, fcfAssumptions: null, waccDetails: null,
    peForward: null, peNormalized: null, analystTarget: null, classification: null, fairPeBreakdown: null,
    shadowDualTrack: null, scenarioBreakdown: null, priceHistoryContext: null, fairValueChart: null,
  },
  sectorModelNote: null,
  noiseVsReality: null,
  actionPlan: null,
};

describe("classifyRadarDiagnostic", () => {
  it("returns loading while a request is in flight, regardless of stale data/error", () => {
    expect(classifyRadarDiagnostic({ loading: true, data: FULL, error: null })).toEqual({ kind: "loading" });
    expect(classifyRadarDiagnostic({ loading: true, data: null, error: { status: 500 } })).toEqual({ kind: "loading" });
  });

  it("classifies a true full diagnostic", () => {
    const result = classifyRadarDiagnostic({ loading: false, data: FULL, error: null });
    expect(result.kind).toBe("full");
  });

  it("classifies the backend's valuation_only degraded shape honestly", () => {
    const data = { ...FULL, dataAvailability: "valuation_only" as const };
    const result = classifyRadarDiagnostic({ loading: false, data, error: null });
    expect(result).toEqual({ kind: "degraded", data, reason: "valuation_only" });
  });

  it("classifies the backend's unavailable degraded shape honestly", () => {
    const data = { ...FULL, dataAvailability: "unavailable" as const };
    const result = classifyRadarDiagnostic({ loading: false, data, error: null });
    expect(result).toEqual({ kind: "degraded", data, reason: "unavailable" });
  });

  it("classifies a usable-but-incomplete response as degraded/partial, never as full (the exact crash class isFullDiagnostic exists to prevent)", () => {
    const data = { ticker: "AAPL", companyName: "Apple", sector: "x", exchange: "x" } as CompanyDiagnosticData;
    const result = classifyRadarDiagnostic({ loading: false, data, error: null });
    expect(result).toEqual({ kind: "degraded", data, reason: "partial" });
  });

  it("classifies a malformed/empty response (no real ticker) as insufficient_data, not a crash or infinite loading", () => {
    expect(classifyRadarDiagnostic({ loading: false, data: null, error: null })).toEqual({ kind: "insufficient_data" });
    expect(classifyRadarDiagnostic({ loading: false, data: {}, error: null })).toEqual({ kind: "insufficient_data" });
    expect(classifyRadarDiagnostic({ loading: false, data: "not an object", error: null })).toEqual({ kind: "insufficient_data" });
  });

  it("classifies a 401 as session_expired, distinct from a generic network error", () => {
    expect(classifyRadarDiagnostic({ loading: false, data: null, error: { status: 401 } })).toEqual({ kind: "session_expired" });
  });

  it("classifies a 403 as auth_error, distinct from session_expired", () => {
    expect(classifyRadarDiagnostic({ loading: false, data: null, error: { status: 403 } })).toEqual({ kind: "auth_error" });
  });

  it("classifies any other error (5xx, timeout/no status) as a retryable network_error", () => {
    expect(classifyRadarDiagnostic({ loading: false, data: null, error: { status: 500 } })).toEqual({ kind: "network_error", retryable: true });
    expect(classifyRadarDiagnostic({ loading: false, data: null, error: {} })).toEqual({ kind: "network_error", retryable: true });
  });

  it("an error always wins over stale leftover data — never silently shows old data as if it were a fresh success", () => {
    expect(classifyRadarDiagnostic({ loading: false, data: FULL, error: { status: 500 } })).toEqual({ kind: "network_error", retryable: true });
  });

  it("classifies the Radar Freemium weekly-gate teaser (locked:true, no score) as locked, carrying name/sector/remaining", () => {
    const teaser = { ticker: "KO", name: "Coca-Cola", sector: "Consumer Defensive", locked: true, remaining: 0 };
    const result = classifyRadarDiagnostic({ loading: false, data: teaser, error: null });
    expect(result).toEqual({ kind: "locked", ticker: "KO", name: "Coca-Cola", sector: "Consumer Defensive", remaining: 0 });
  });

  it("defaults remaining to 0 and name/sector to null when the teaser omits them", () => {
    const teaser = { ticker: "KO", locked: true };
    const result = classifyRadarDiagnostic({ loading: false, data: teaser, error: null });
    expect(result).toEqual({ kind: "locked", ticker: "KO", name: null, sector: null, remaining: 0 });
  });

  it("still classifies a FULL diagnostic with the older VI-search-limit `locked:true` flag as locked — same unconditional check Web's page.tsx uses, so both platforms behave identically on this pre-existing edge case", () => {
    const data = { ...FULL, locked: true };
    const result = classifyRadarDiagnostic({ loading: false, data, error: null });
    expect(result.kind).toBe("locked");
  });
});
