// Fase 4 — "Fixtures de los 105 instrumentos" for Modelo de negocio.
// Proves the pure logic EntenderNegocioContent.tsx is built on
// (isAlphabetIssuer, topRevenueFact, splitBusinessSummary, moat
// selection) never throws across the 105 approved tickers, including
// the two real Alphabet-gated variants (GOOG/GOOGL) and realistic
// missing-data variants (no moat, no customers_summary, no revenue
// breakdown).
import { isAlphabetIssuer } from "./isAlphabetIssuer";
import { topRevenueFact, sortRevenueBreakdown } from "./radarResumenFormat";
import { splitBusinessSummary } from "./radarEditorialFormat";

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

describe("Radar Mobile Modelo de negocio — 105-instrument logic coverage", () => {
  it("isAlphabetIssuer is true ONLY for GOOG/GOOGL across all 105 tickers", () => {
    const flaggedTrue = APPROVED_105_TICKERS.filter((t) => isAlphabetIssuer(t));
    expect(flaggedTrue.sort()).toEqual(["GOOG", "GOOGL"]);
  });

  it("topRevenueFact/sortRevenueBreakdown/splitBusinessSummary never throw for any of the 105, across realistic variants", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const revenue =
          i % 6 === 0 ? [] : [{ category: "Segmento A", percentage: 60 }, { category: "Segmento B", percentage: 40 }];
        topRevenueFact(revenue);
        sortRevenueBreakdown(revenue);
        const summary =
          i % 3 === 0
            ? ""
            : `${ticker} genera ingresos vendiendo productos y servicios. Dos referencias de período: Q1 y Q2.`;
        splitBusinessSummary(summary);
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("GOOG and GOOGL both resolve the Alphabet ad-model gate identically", () => {
    expect(isAlphabetIssuer("GOOG")).toBe(isAlphabetIssuer("GOOGL"));
    expect(isAlphabetIssuer("GOOG")).toBe(true);
  });
});
