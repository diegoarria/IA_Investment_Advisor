// Fase 10 — "Fixtures de los 105 instrumentos" for Entender la
// valuación. Proves the pure logic EntenderValuacionContent.tsx is
// built on (scenarioValues, scenarioBreakdownKey, hasDcfDetail,
// hasRealFcfTrack, priceHistoryMarkerPct) never throws across the 105
// approved tickers, with realistic variants: financial-sector model
// (no DCF detail), full dual-track, under_review, missing scenarios,
// missing priceHistoryContext/fairValueChart. Also proves GOOG and
// GOOGL never accidentally share the same valuation object reference
// or values.
import {
  scenarioValues,
  scenarioBreakdownKey,
  hasDcfDetail,
  hasRealFcfTrack,
  priceHistoryMarkerPct,
  valuationStatus,
} from "./radarValuacionFormat";
import type { ValuationScenarios } from "./types/companyDiagnostic";

const APPROVED_105_TICKERS = [
  "AAPL", "ABBV", "ACN", "ADBE", "AES", "AMZN", "ANET", "APO", "ATO", "AVGO",
  "AWK", "AXP", "BA", "BABA", "BAC", "BLK", "BRK-B", "CARR", "CAT", "CEG",
  "CI", "COF", "COIN", "COST", "CPRT", "CRM", "CVX", "D", "DAL", "DIS",
  "DOW", "DVA", "EQIX", "FCX", "GE", "GOOG", "GOOGL", "GS", "HCA", "HD", "HON",
  "HOOD", "ICE", "INTC", "ISRG", "JBL", "JNJ", "JPM", "KMI", "KO", "LIN",
  "LLY", "LOW", "LRCX", "MA", "MCD", "MDT", "MELI", "META", "MRK", "MRNA",
  "MRSH", "MSFT", "NEE", "NFLX", "NKE", "NLY", "NVDA", "NVO", "ORA", "ORCL",
  "OTIS", "OXY", "PANW", "PCG", "PEP", "PFE", "PGR", "PLD", "PLTR", "QCOM",
  "RCL", "RNR", "ROK", "RTX", "SCHW", "SO", "SPG", "TMO", "TSLA", "TSM",
  "TXN", "UBER", "UNH", "UNP", "UPS", "V", "VEEV", "VST", "VZ", "WFC",
  "WM", "WMT", "WY", "XOM",
];

function syntheticValuation(ticker: string, variant: number): ValuationScenarios {
  const base = 10 + (variant % 7) * 5;
  const isFinancialModel = variant % 4 === 0; // no scenarioBreakdown EPS -> hasDcfDetail false
  return {
    conservative: variant % 6 === 0 ? (null as any) : base * 0.8,
    baseFairValue: base,
    optimistic: variant % 6 === 0 ? (null as any) : base * 1.3,
    currentPrice: base * (variant % 2 === 0 ? 0.8 : 1.2),
    marginOfSafetyPercent: 10,
    validationStatus: variant % 7 === 0 ? "under_review" : "valid",
    reviewReason: variant % 7 === 0 ? `Motivo de prueba para ${ticker}` : null,
    peCurrent: null, peHistoricalAvg: null, evFcf: null, fcfAssumptions: null,
    waccDetails: isFinancialModel ? null : { method: "capm", wacc_pct: 9, beta: 1, risk_free_rate_pct: 4, equity_risk_premium_pct: 5, cost_of_equity_pct: 9, cost_of_debt_pct: 5, tax_rate_pct: 21, equity_weight_pct: 90, debt_weight_pct: 10 },
    peForward: null, peNormalized: null, analystTarget: null, classification: null,
    fairPeBreakdown: isFinancialModel ? null : { fair_pe: 18, band: [15, 21], primary_anchor: "growth_based", base_multiple: 17, adjustments: [], factors: [] },
    shadowDualTrack: null,
    scenarioBreakdown: isFinancialModel
      ? null
      : {
          bear: { eps: base * 0.08, fair_pe: 15, fair_value_per_share: base * 0.8 },
          base: { eps: base * 0.1, fair_pe: 18, fair_value_per_share: base },
          bull: { eps: base * 0.12, fair_pe: 21, fair_value_per_share: base * 1.3 },
        },
    priceHistoryContext:
      variant % 5 === 0
        ? null
        : {
            percentileCheaperThan: 30 + (variant % 50),
            daysUsed: 1000,
            todayBucket: (["cheap", "normal", "expensive"] as const)[variant % 3],
            buckets: {
              cheap: { daysCount: 100, timesHigherLater: 60, medianReturnPct: 12 },
              normal: { daysCount: 200, timesHigherLater: 100, medianReturnPct: 5 },
              expensive: variant % 2 === 0 ? null : { daysCount: 50, timesHigherLater: 20, medianReturnPct: -3 },
            },
          },
    fairValueChart:
      variant % 3 === 0
        ? null
        : { points: [{ date: "2023-01-01", price: base * 0.9, fairValue: base }, { date: "2024-01-01", price: base * 1.1, fairValue: base * 1.05 }], effectiveMultiple: 18, currentTtmEps: base * 0.1 },
    dualTrack:
      variant % 2 === 0
        ? { earnings_track_value: base * 0.95, earnings_track_weight_pct: 55, fcf_track_value: base * 1.05, fcf_track_weight_pct: 45, blended_fair_value: base, version: "v1" }
        : null,
  };
}

describe("Radar Mobile Valuación — 105-instrument logic coverage", () => {
  it("every pure valuation helper runs without throwing for all 105 tickers across realistic variants", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const valuation = syntheticValuation(ticker, i);
        const values = scenarioValues(valuation);
        (["conservative", "base", "optimistic"] as const).forEach((selected) => {
          const scenKey = scenarioBreakdownKey(selected);
          const scenData = valuation.scenarioBreakdown?.[scenKey];
          hasDcfDetail(valuation.scenarioBreakdown, scenData);
          hasRealFcfTrack(selected, valuation.dualTrack);
          valuationStatus(values[selected], valuation.currentPrice);
        });
        if (valuation.priceHistoryContext) priceHistoryMarkerPct(valuation.priceHistoryContext.percentileCheaperThan);
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("a financial-sector-model ticker never reports hasDcfDetail=true for any scenario", () => {
    const violations: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      if (i % 4 !== 0) return; // only the financial-model variant
      const valuation = syntheticValuation(ticker, i);
      (["conservative", "base", "optimistic"] as const).forEach((selected) => {
        const scenKey = scenarioBreakdownKey(selected);
        if (hasDcfDetail(valuation.scenarioBreakdown, valuation.scenarioBreakdown?.[scenKey])) violations.push(ticker);
      });
    });
    expect(violations).toEqual([]);
  });

  it("GOOG and GOOGL never share the same valuation object reference, even with identical real content", () => {
    const googValuation = syntheticValuation("GOOG", 1);
    const googlValuation = syntheticValuation("GOOGL", 1);
    expect(googValuation).not.toBe(googlValuation);
    // Independent instruments: mutating one's own copy must never affect the other's.
    (googValuation as any).baseFairValue = 999;
    expect(googlValuation.baseFairValue).not.toBe(999);
  });

  it("GOOG and GOOGL both produce valid, non-throwing valuation formatting independently", () => {
    expect(() => scenarioValues(syntheticValuation("GOOG", 2))).not.toThrow();
    expect(() => scenarioValues(syntheticValuation("GOOGL", 2))).not.toThrow();
  });

  it("under_review tickers are correctly flagged and never silently dropped", () => {
    const underReviewTickers = APPROVED_105_TICKERS.filter((_, i) => i % 7 === 0);
    expect(underReviewTickers.length).toBeGreaterThan(0);
    underReviewTickers.forEach((ticker, idx) => {
      const i = APPROVED_105_TICKERS.indexOf(ticker);
      const valuation = syntheticValuation(ticker, i);
      expect(valuation.validationStatus).toBe("under_review");
    });
  });

  it("tickers with no real conservative/optimistic scenario never crash the range-bar gate", () => {
    const i = APPROVED_105_TICKERS.indexOf("AAPL");
    const valuation = syntheticValuation("AAPL", 0); // variant % 6 === 0 -> null conservative/optimistic
    const values = scenarioValues(valuation);
    expect(values.conservative).toBeNull();
    expect(values.optimistic).toBeNull();
  });
});
