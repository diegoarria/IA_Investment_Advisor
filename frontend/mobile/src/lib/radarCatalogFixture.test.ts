// Integration-level coverage test: every one of the 105 tickers Fase 1
// confirmed live against production (exact match, zero discrepancies —
// see the Fase 1 checkpoint report) must resolve by its own ticker
// symbol against resolveRadarInstrument, and the app's new navigation
// shell must be able to build a route for each one.
//
// This fixture is TEST-ONLY — it exists to validate coverage, not as a
// second copy of the catalog for the app to run against. Production
// code always calls fetchRadarCatalog() (radarCatalog.ts), which hits
// the live GET /api/radar/published-instruments endpoint; nothing here
// is imported by any app/runtime file. This is the one deliberate,
// explicitly-scoped exception to "no duplicar el catálogo estático de
// Web" — it's a fixture for test coverage, never a second source of
// truth Mobile reads from at runtime.
import { resolveRadarInstrument } from "./resolveRadarInstrument";
import type { RadarCatalogEntry } from "./radarCatalogParse";
import { radarPhaseRoutes } from "./radarPhaseRoutes";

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

function buildFixtureCatalog(): RadarCatalogEntry[] {
  return APPROVED_105_TICKERS.map((ticker) => ({
    ticker,
    officialName: ticker, // name content is irrelevant to this coverage test
    aliases: [],
    issuerKey: ticker === "GOOG" || ticker === "GOOGL" ? "ALPHABET" : null,
  }));
}

describe("Radar Mobile — 105-instrument coverage", () => {
  it("has exactly 105 approved tickers in this fixture", () => {
    expect(new Set(APPROVED_105_TICKERS).size).toBe(105);
  });

  it("resolves every one of the 105 approved tickers by its own symbol", () => {
    const catalog = buildFixtureCatalog();
    const unresolved: string[] = [];
    for (const ticker of APPROVED_105_TICKERS) {
      const result = resolveRadarInstrument(ticker, catalog);
      if (result.status !== "resolved" || result.ticker !== ticker) unresolved.push(ticker);
    }
    expect(unresolved).toEqual([]);
  });

  it("GOOG and GOOGL resolve to two independent tickers, never the same route target", () => {
    const catalog = buildFixtureCatalog();
    const goog = resolveRadarInstrument("GOOG", catalog);
    const googl = resolveRadarInstrument("GOOGL", catalog);
    expect(goog).toEqual({ status: "resolved", ticker: "GOOG" });
    expect(googl).toEqual({ status: "resolved", ticker: "GOOGL" });
  });

  it("every resolved ticker can build all 8 Radar routes without losing ticker identity", () => {
    const catalog = buildFixtureCatalog();
    for (const ticker of APPROVED_105_TICKERS) {
      const result = resolveRadarInstrument(ticker, catalog);
      expect(result.status).toBe("resolved");
      if (result.status !== "resolved") continue;
      const routes = radarPhaseRoutes(result.ticker);
      expect(routes).toHaveLength(8);
      for (const route of routes) {
        expect(route).toContain(`/${result.ticker}`); // ticker identity present in every phase path
      }
    }
  });
});
