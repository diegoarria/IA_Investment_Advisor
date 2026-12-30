// Fase 3 — "El Resumen debe funcionar con los 105 instrumentos
// publicados." Since there's no RN component-rendering harness in this
// repo (jest.config.js is node-env, pure-functions-only), this proves
// the PURE logic ResumenContent.tsx is built on (radarResumenFormat.ts,
// shareClassInfo.ts, valuationStatus/fmtChange/fmtPct/changeColor from
// companyDiagnostic.ts) never throws for any of the 105 approved
// tickers, across realistic full/degraded/financial-sector/missing-
// field variations — the same classes of input ResumenContent branches
// on. This is NOT a visual/render proof (that needs a device/
// simulator, unavailable in this environment) — it's an automated
// guarantee that the data-shape coverage is real, not assumed.
import {
  isFinancialSector,
  yoyDelta,
  lastRealValue,
  fmtMoneyShort,
  sortRevenueBreakdown,
  financialInterpretation,
  hasUsableFinancialTrends,
} from "./radarResumenFormat";
import { shareClassInfoFor } from "./shareClassInfo";
import { valuationStatus, fmtChange, fmtPct, changeColor, fmtPrice } from "./types/companyDiagnostic";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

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

function syntheticFullDiagnostic(ticker: string, variant: number): CompanyDiagnosticData {
  const isBank = variant % 4 === 0; // exercise the financial-sector FCF gate for a quarter of tickers
  const missingFinancials = variant % 5 === 0; // exercise "no financialTrends" for a fifth of tickers
  const base = 10 + (variant % 7) * 3;
  return {
    ticker,
    companyName: `${ticker} Fixture Co.`,
    sector: isBank ? "Financials" : "Industrials",
    exchange: "NYSE",
    score: 40 + (variant % 60),
    scoreLabel: "Fixture label",
    pillarScores: { quality: 50, trust: 50, value: 50, simplicity: 50 },
    badges: variant % 3 === 0 ? [] : ["Fixture badge"],
    oneLinerPitch: variant % 2 === 0 ? "" : "Pitch de prueba.",
    investmentThesis: variant % 2 === 0 ? null : "Tesis de prueba suficientemente larga para probar el truncado.",
    revenueBreakdown: variant % 6 === 0 ? [] : [{ category: "Segmento A", percentage: 60 }, { category: "Segmento B", percentage: 40 }],
    moatPoints: variant % 3 === 0 ? [] : ["Punto de moat de prueba."],
    competitorComparison: null,
    sectorComparison: null,
    financialHealth: { longTermDebt: "$0", netCash: "$0", roic: "0%", operatingMargin: "0%", netMargin: "0%", operatingCashFlow: "$0" },
    financialTrends: missingFinancials ? null : {
      years: ["2023", "2024"],
      revenue: [base * 1_000_000_000, base * 1.1 * 1_000_000_000],
      netIncome: [base * 1e8, base * 1.2e8],
      operatingMargin: [10, 11],
      netMargin: [8, variant % 2 === 0 ? 7 : 9],
      operatingCashFlow: [base * 1e8, base * 1.1e8],
      capex: [base * 1e7, base * 1e7],
      fcfReported: [base * 1e8, variant % 2 === 0 ? -base * 1e7 : base * 1.3e8],
      fcfNormalized: [base * 1e8, base * 1.1e8],
      totalDebt: null,
      netCash: null,
      _earningsPeriodAsOf: variant % 2 === 0 ? null : "2024-12-31",
    },
    roicAdjustedForBuybacks: false,
    valuation: {
      conservative: base * 0.8,
      baseFairValue: base,
      optimistic: base * 1.3,
      currentPrice: base * (variant % 2 === 0 ? 0.7 : 1.2),
      currentPriceChange: variant % 2 === 0 ? 1.5 : -1.2,
      currentPriceChangePercent: variant % 2 === 0 ? 1.1 : -0.9,
      marginOfSafetyPercent: 10,
      validationStatus: variant % 7 === 0 ? "under_review" : "valid",
      reviewReason: variant % 7 === 0 ? "Motivo de prueba" : null,
      peCurrent: null, peHistoricalAvg: null, evFcf: null, fcfAssumptions: null, waccDetails: null,
      peForward: null, peNormalized: null, analystTarget: null, classification: null, fairPeBreakdown: null,
      shadowDualTrack: null, scenarioBreakdown: null, priceHistoryContext: null, fairValueChart: null,
    },
    sectorModelNote: isBank ? { sector_type: "financial", detalle: "fixture" } : null,
    noiseVsReality: null,
    actionPlan: null,
  };
}

describe("Radar Mobile Resumen — 105-instrument logic coverage", () => {
  it("has exactly 105 approved tickers in this fixture", () => {
    expect(new Set(APPROVED_105_TICKERS).size).toBe(105);
  });

  it("every pure Resumen helper runs without throwing for all 105 tickers across realistic variants", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const data = syntheticFullDiagnostic(ticker, i);
        isFinancialSector(data.sectorModelNote);
        sortRevenueBreakdown(data.revenueBreakdown);
        if (data.financialTrends) {
          yoyDelta(data.financialTrends.revenue, "pct");
          yoyDelta(data.financialTrends.netMargin, "pp");
          lastRealValue(data.financialTrends.fcfReported);
          fmtMoneyShort(lastRealValue(data.financialTrends.revenue)?.value);
          financialInterpretation(data.financialTrends, isFinancialSector(data.sectorModelNote));
          hasUsableFinancialTrends(data.financialTrends);
        } else {
          hasUsableFinancialTrends(data.financialTrends);
        }
        if (data.valuation) {
          valuationStatus(data.valuation.baseFairValue, data.valuation.currentPrice);
          fmtPrice(data.valuation.currentPrice);
          fmtChange(data.valuation.currentPriceChange);
          fmtPct(data.valuation.currentPriceChangePercent);
          changeColor(data.valuation.currentPriceChange);
        }
        shareClassInfoFor(ticker);
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("GOOG and GOOGL both resolve real share-class info, and it differs between them", () => {
    const goog = shareClassInfoFor("GOOG");
    const googl = shareClassInfoFor("GOOGL");
    expect(goog).not.toBeNull();
    expect(googl).not.toBeNull();
    expect(goog?.label).not.toBe(googl?.label);
  });

  it("every other ticker (non-Alphabet) has no fabricated share-class info", () => {
    const withoutAlphabet = APPROVED_105_TICKERS.filter((t) => t !== "GOOG" && t !== "GOOGL");
    for (const ticker of withoutAlphabet) {
      expect(shareClassInfoFor(ticker)).toBeNull();
    }
  });
});
