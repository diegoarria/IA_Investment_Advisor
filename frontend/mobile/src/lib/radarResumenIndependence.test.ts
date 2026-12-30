// Fase 3B — explicit required test matrix: "los dos endpoints deben
// funcionar independientemente." Combines classifyRadarDiagnostic
// (financial) and classifyRadarEditorial (qualitative) in the same
// test to prove neither one's failure/success affects the other's
// classification — the actual guarantee ResumenContent.tsx depends on
// (two separate hooks, two separate pieces of state).
import { classifyRadarDiagnostic } from "./radarDiagnosticState";
import { classifyRadarEditorial } from "./radarEditorialState";
import { qualitativeContentTickerForFetch } from "./qualitativeContentPath";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

const FULL_DIAGNOSTIC: CompanyDiagnosticData = {
  ticker: "AAPL", companyName: "Apple", sector: "Technology", exchange: "NASDAQ",
  score: 80, scoreLabel: "x", pillarScores: { quality: 1, trust: 1, value: 1, simplicity: 1 },
  badges: [], oneLinerPitch: "x", investmentThesis: null, revenueBreakdown: [], moatPoints: [],
  competitorComparison: null, sectorComparison: null,
  financialHealth: { longTermDebt: "x", netCash: "x", roic: "x", operatingMargin: "x", netMargin: "x", operatingCashFlow: "x" },
  roicAdjustedForBuybacks: false,
  valuation: {
    conservative: 10, baseFairValue: 15, optimistic: 20, currentPrice: 12, marginOfSafetyPercent: 20,
    peCurrent: null, peHistoricalAvg: null, evFcf: null, fcfAssumptions: null, waccDetails: null,
    peForward: null, peNormalized: null, analystTarget: null, classification: null, fairPeBreakdown: null,
    shadowDualTrack: null, scenarioBreakdown: null, priceHistoryContext: null, fairValueChart: null,
  },
  sectorModelNote: null, noiseVsReality: null, actionPlan: null,
};

const FULL_EDITORIAL_BODY = {
  business_model_summary: "Resumen real.",
  moat: [{ type: "scale" }],
  risks: [{ category: "competencia" }],
  leadership: { ceo: { name: "Tim Cook", since: "2011" } },
  industry: { competitors: [{ segment: "Hardware", rivals: ["Samsung"] }] },
};

describe("Resumen — independencia real entre company-diagnostic y qualitative-content", () => {
  it("diagnóstico completo + contenido cualitativo completo — ambos 'full'/'ready'", () => {
    const diag = classifyRadarDiagnostic({ loading: false, data: FULL_DIAGNOSTIC, error: null });
    const editorial = classifyRadarEditorial({ loading: false, ticker: "AAPL", data: FULL_EDITORIAL_BODY, error: null });
    expect(diag.kind).toBe("full");
    expect(editorial.kind).toBe("ready");
    if (editorial.kind === "ready") {
      expect(editorial.editorial?.business_model_summary).toBe("Resumen real.");
      expect(editorial.leadership?.ceo?.name).toBe("Tim Cook");
    }
  });

  it("diagnóstico completo + endpoint cualitativo SIN RESPUESTA (error) — el financiero no se ve afectado", () => {
    const diag = classifyRadarDiagnostic({ loading: false, data: FULL_DIAGNOSTIC, error: null });
    const editorial = classifyRadarEditorial({ loading: false, ticker: "AAPL", data: null, error: new Error("timeout") });
    expect(diag.kind).toBe("full");
    expect(editorial.kind).toBe("unavailable");
  });

  it("diagnóstico completo + contenido cualitativo PARCIAL (sin liderazgo/industria)", () => {
    const diag = classifyRadarDiagnostic({ loading: false, data: FULL_DIAGNOSTIC, error: null });
    const editorial = classifyRadarEditorial({
      loading: false, ticker: "AAPL", error: null,
      data: { business_model_summary: "Resumen real.", moat: [], risks: [] },
    });
    expect(diag.kind).toBe("full");
    expect(editorial.kind).toBe("ready");
    if (editorial.kind === "ready") {
      expect(editorial.editorial?.business_model_summary).toBe("Resumen real.");
      expect(editorial.leadership).toBeNull();
      expect(editorial.industry).toBeNull();
    }
  });

  it("diagnóstico financiero disponible + contenido cualitativo NO disponible (ticker sin investigación aún)", () => {
    const diag = classifyRadarDiagnostic({ loading: false, data: FULL_DIAGNOSTIC, error: null });
    const editorial = classifyRadarEditorial({ loading: false, ticker: "AAPL", data: null, error: null });
    expect(diag.kind).toBe("full");
    expect(editorial).toEqual({ kind: "ready", editorial: null, leadership: null, industry: null });
  });

  it("diagnóstico financiero con ERROR DE RED + contenido cualitativo disponible — el editorial no se ve afectado", () => {
    const diag = classifyRadarDiagnostic({ loading: false, data: null, error: { status: 500 } });
    const editorial = classifyRadarEditorial({ loading: false, ticker: "AAPL", data: FULL_EDITORIAL_BODY, error: null });
    expect(diag).toEqual({ kind: "network_error", retryable: true });
    expect(editorial.kind).toBe("ready");
  });

  it("sesión expirada en el diagnóstico financiero no bloquea el contenido cualitativo", () => {
    const diag = classifyRadarDiagnostic({ loading: false, data: null, error: { status: 401 } });
    const editorial = classifyRadarEditorial({ loading: false, ticker: "AAPL", data: FULL_EDITORIAL_BODY, error: null });
    expect(diag).toEqual({ kind: "session_expired" });
    expect(editorial.kind).toBe("ready");
  });

  it("GOOG y GOOGL — el diagnóstico financiero es independiente por instrumento; el cualitativo lee el alias documentado", () => {
    const googDiag = classifyRadarDiagnostic({ loading: false, data: { ...FULL_DIAGNOSTIC, ticker: "GOOG" }, error: null });
    const googlDiag = classifyRadarDiagnostic({ loading: false, data: { ...FULL_DIAGNOSTIC, ticker: "GOOGL" }, error: null });
    expect(googDiag.kind).toBe("full");
    expect(googlDiag.kind).toBe("full");
    if (googDiag.kind === "full" && googlDiag.kind === "full") {
      expect(googDiag.data.ticker).toBe("GOOG");
      expect(googlDiag.data.ticker).toBe("GOOGL");
    }
    // The qualitative read itself is what aliases to GOOGL's real row —
    // verified at the fetch-path level (api.ts's client never reached
    // here), not re-derived.
    expect(qualitativeContentTickerForFetch("GOOG")).toBe("GOOGL");
    expect(qualitativeContentTickerForFetch("GOOGL")).toBe("GOOGL");
  });
});
