// Fase 11 — pruebas de integración obligatorias para el punto de
// entrada de Radar. Combina decideRadarEntry (la lógica real que
// `app/subvaluadas/index.tsx` usa) con el catálogo real de los 105
// tickers aprobados y con radarPhaseRoutes, para demostrar en conjunto
// lo que el punto de control pide explícitamente: que CADA uno de los
// 105 resuelve al nuevo Radar (nunca al antiguo), que GOOG/GOOGL son
// independientes, y que un fallo real del catálogo nunca abre la
// experiencia antigua.
import { decideRadarEntry } from "./radarEntryRouting";
import { radarPhaseRoutes, RADAR_PHASES } from "./radarPhaseRoutes";
import type { RadarCatalogEntry } from "./radarCatalogParse";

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

function buildCatalog(): RadarCatalogEntry[] {
  return APPROVED_105_TICKERS.map((ticker) => ({
    ticker,
    officialName: ticker,
    aliases: [],
    issuerKey: ticker === "GOOG" || ticker === "GOOGL" ? "ALPHABET" : null,
  }));
}

describe("Fase 11 — integración del punto de entrada: cobertura real de los 105", () => {
  const catalog = buildCatalog();
  const readyState = { status: "ready" as const, instruments: catalog };

  it("CADA uno de los 105 tickers publicados redirige al nuevo Radar — nunca a la experiencia antigua", () => {
    const notRedirected: string[] = [];
    for (const ticker of APPROVED_105_TICKERS) {
      const decision = decideRadarEntry({ tickerParam: ticker, catalogState: readyState });
      if (decision.kind !== "redirect" || decision.ticker !== ticker) notRedirected.push(ticker);
    }
    expect(notRedirected).toEqual([]);
  });

  it("cada instrumento redirigido puede construir sus propias 8 rutas reales, con su propio ticker en cada una", () => {
    for (const ticker of APPROVED_105_TICKERS) {
      const decision = decideRadarEntry({ tickerParam: ticker, catalogState: readyState });
      expect(decision.kind).toBe("redirect");
      if (decision.kind !== "redirect") continue;
      const routes = radarPhaseRoutes(decision.ticker);
      expect(routes).toHaveLength(8);
      for (const route of routes) expect(route).toContain(`/${decision.ticker}`);
    }
  });

  it("los 8 destinos reales (Resumen + 7 fases) son exactamente los definidos, para cualquier instrumento", () => {
    expect(RADAR_PHASES).toEqual([
      "resumen", "entender-negocio", "entender-industria", "riesgos-a-vigilar",
      "conocer-liderazgo", "construir-tesis", "entender-finanzas", "entender-valuacion",
    ]);
  });

  it("GOOG y GOOGL redirigen a rutas independientes, nunca a la misma ni mezcladas entre sí", () => {
    const goog = decideRadarEntry({ tickerParam: "GOOG", catalogState: readyState });
    const googl = decideRadarEntry({ tickerParam: "GOOGL", catalogState: readyState });
    expect(goog).toEqual({ kind: "redirect", ticker: "GOOG" });
    expect(googl).toEqual({ kind: "redirect", ticker: "GOOGL" });
    const googRoutes = radarPhaseRoutes("GOOG");
    const googlRoutes = radarPhaseRoutes("GOOGL");
    expect(googRoutes).not.toEqual(googlRoutes);
    googRoutes.forEach((r) => expect(r).not.toContain("/GOOGL"));
  });

  it("un ticker real que NO está en el catálogo (fuera del universo de Radar) cae honestamente en la pantalla antigua, no en un error", () => {
    const decision = decideRadarEntry({ tickerParam: "NOTREAL_TICKER", catalogState: readyState });
    expect(decision).toEqual({ kind: "legacy", ticker: "NOTREAL_TICKER" });
  });

  it("un fallo REAL del catálogo nunca produce 'legacy' para ninguno de los 105 — siempre catalog_error", () => {
    const errorState = { status: "error" as const, message: "fallo de red simulado" };
    for (const ticker of APPROVED_105_TICKERS) {
      const decision = decideRadarEntry({ tickerParam: ticker, catalogState: errorState });
      expect(decision.kind).toBe("catalog_error");
    }
  });

  it("sin ticker (acceso normal/plano) siempre entrega el catálogo completo de los 105, nunca un default fijo tipo AAPL", () => {
    const decision = decideRadarEntry({ tickerParam: null, catalogState: readyState });
    expect(decision.kind).toBe("catalog");
    if (decision.kind === "catalog") {
      expect(decision.instruments).toHaveLength(105);
      expect(decision.instruments.map((i) => i.ticker)).toEqual(expect.arrayContaining(["AAPL", "GOOG", "GOOGL", "TSLA"]));
    }
  });

  it("fail-closed (2026-12-10): una respuesta de catálogo vacía nunca produce 'legacy' para NINGUNO de los 105 — siempre catalog_unavailable", () => {
    const emptyState = { status: "empty" as const };
    const violations: string[] = [];
    for (const ticker of APPROVED_105_TICKERS) {
      const decision = decideRadarEntry({ tickerParam: ticker, catalogState: emptyState });
      if (decision.kind !== "catalog_unavailable") violations.push(`${ticker}: ${decision.kind}`);
    }
    expect(violations).toEqual([]);
  });

  it("fail-closed: GOOG y GOOGL específicamente también caen en catalog_unavailable (nunca legacy, nunca redirect) ante un catálogo vacío", () => {
    const emptyState = { status: "empty" as const };
    expect(decideRadarEntry({ tickerParam: "GOOG", catalogState: emptyState })).toEqual({ kind: "catalog_unavailable" });
    expect(decideRadarEntry({ tickerParam: "GOOGL", catalogState: emptyState })).toEqual({ kind: "catalog_unavailable" });
  });
});
