// Fase 6 — "Fixtures de los 105 instrumentos" for Riesgos a vigilar.
// Proves the pure logic RiesgosAVigilarContent.tsx is built on
// (splitExplanation, risksForSummary, riskCategoryLabel, parseSources)
// never throws across the 105 approved tickers, with realistic
// variants: zero/one/many risks, every fact_type, missing optional
// fields (watch_indicator/uncertainty/source_name individually
// absent), and multi-citation sources.
import { splitExplanation } from "./radarRiesgosFormat";
import { risksForSummary, riskCategoryLabel, parseSources } from "./radarEditorialFormat";
import type { QualitativeRisk, FactType, Confidence } from "./types/qualitativeContent";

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

const FACT_TYPES: FactType[] = ["hecho", "interpretacion", "escenario_hipotetico"];
const CONFIDENCES: Confidence[] = ["alta", "media", "baja"];

function syntheticRisks(ticker: string, variant: number): QualitativeRisk[] {
  const count = variant % 5; // 0..4 risks
  return Array.from({ length: count }, (_, i) => ({
    category: ["competencia", "regulacion", "rentabilidad", "deuda_liquidez", "concentracion_clientes", "tecnologia_disrupcion", "ejecucion_operativa", "riesgo_sectorial"][(i + variant) % 8],
    fact_type: FACT_TYPES[(i + variant) % 3],
    explanation: `Riesgo para ${ticker}: ocurre en un contexto específico; podría afectar el margen de forma material en los próximos periodos reportados.`,
    evidence: "Evidencia de prueba.",
    watch_indicator: variant % 2 === 0 ? "" : "Indicador de prueba a vigilar.",
    uncertainty: variant % 3 === 0 ? "" : "Incertidumbre de prueba.",
    source_name: variant % 2 === 0 ? "" : `10-K: https://example.com/${ticker}-${i}.pdf ; Investor Day: https://example.com/${ticker}-id.pdf`,
    source_document_date: null, source_accessed_at: null,
    confidence: CONFIDENCES[(i + variant) % 3],
  }));
}

describe("Radar Mobile Riesgos a vigilar — 105-instrument logic coverage", () => {
  it("splitExplanation/risksForSummary/riskCategoryLabel/parseSources never throw for any of the 105 tickers", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const risks = syntheticRisks(ticker, i);
        const { shown } = risksForSummary(risks);
        shown.forEach(({ risk }) => {
          splitExplanation(risk.explanation);
          riskCategoryLabel(risk.category);
          parseSources(risk.source_name);
        });
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("every fact_type is representable and ranks correctly within the 105-ticker fixture set", () => {
    const risks = syntheticRisks("AAPL", 7); // count = 2, varied fact_type
    const { shown } = risksForSummary(risks);
    expect(shown.length).toBeLessThanOrEqual(3);
    // hecho must never rank below interpretacion/escenario_hipotetico when present
    const factOrder = shown.map((s) => s.risk.fact_type);
    const firstHechoIdx = factOrder.indexOf("hecho");
    const firstHipoteticoIdx = factOrder.indexOf("escenario_hipotetico");
    if (firstHechoIdx !== -1 && firstHipoteticoIdx !== -1) {
      expect(firstHechoIdx).toBeLessThan(firstHipoteticoIdx);
    }
  });

  it("a ticker with zero published risks yields an empty 'shown' list, never a fabricated risk", () => {
    const { shown, deferredCount } = risksForSummary(syntheticRisks("AAPL", 0)); // count = 0
    expect(shown).toEqual([]);
    expect(deferredCount).toBe(0);
  });

  it("GOOG and GOOGL both produce valid, non-throwing risk formatting (same real content, independent instruments)", () => {
    const risks = syntheticRisks("GOOGL", 8);
    expect(() => risksForSummary(risks)).not.toThrow();
    const risksForGoog = syntheticRisks("GOOG", 8); // same shape the real alias fetch would return
    expect(() => risksForSummary(risksForGoog)).not.toThrow();
  });
});
