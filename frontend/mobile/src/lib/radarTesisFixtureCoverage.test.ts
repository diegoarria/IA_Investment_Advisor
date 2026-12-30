// Fase 8 — "Fixtures de los 105 instrumentos" for Mi tesis / Tesis de
// inversión. Proves the pure logic ConstruirTesisContent.tsx is built
// on (headlineOf, buildRiskOptions, buildMoatConcerns, buildQ5Options,
// isConcernedAboutCompetition) never throws across the 105 approved
// tickers, with realistic variants: zero/some risks, zero/some moat
// entries, overlapping risk/moat headlines.
import {
  headlineOf,
  buildRiskOptions,
  buildMoatConcerns,
  buildQ5Options,
  isConcernedAboutCompetition,
} from "./radarTesisFormat";
import type { QualitativeMoat, QualitativeRisk } from "./types/qualitativeContent";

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

function syntheticRisks(ticker: string, variant: number): QualitativeRisk[] {
  const count = variant % 4;
  return Array.from({ length: count }, (_, i) => ({
    category: ["competencia", "regulacion", "tecnologia_disrupcion", "rentabilidad"][(i + variant) % 4],
    fact_type: "interpretacion" as const,
    explanation: `Riesgo para ${ticker}: detalle completo sobre el riesgo número ${i}.`,
    evidence: "x", watch_indicator: "x", uncertainty: "x", source_name: "", source_document_date: null, source_accessed_at: null,
    confidence: "media" as const,
  }));
}
function syntheticMoat(ticker: string, variant: number): QualitativeMoat[] {
  const count = variant % 3;
  return Array.from({ length: count }, (_, i) => ({
    type: "scale", explanation: "x",
    weakening_factors: `Factor de ${ticker}: por qué podría debilitarse el moat número ${i}.`,
    evidence: "x", source_name: "", source_document_date: null, source_accessed_at: null, confidence: "media" as const,
  }));
}

describe("Radar Mobile Mi tesis — 105-instrument logic coverage", () => {
  it("every pure wizard-option helper runs without throwing for all 105 tickers across realistic variants", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const risks = syntheticRisks(ticker, i);
        const moat = syntheticMoat(ticker, i);
        const riskOptions = buildRiskOptions(risks);
        const moatConcerns = buildMoatConcerns(moat);
        const q5 = buildQ5Options(riskOptions, moatConcerns);
        expect(q5.length).toBeLessThanOrEqual(6);
        isConcernedAboutCompetition(riskOptions.map((r) => r.headline), riskOptions);
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("a ticker with zero risks and zero moat entries yields empty, never fabricated, Q3/Q5 options", () => {
    const riskOptions = buildRiskOptions(syntheticRisks("AAPL", 0)); // count = 0
    const moatConcerns = buildMoatConcerns(syntheticMoat("AAPL", 0)); // count = 0
    expect(riskOptions).toEqual([]);
    expect(buildQ5Options(riskOptions, moatConcerns)).toEqual([]);
  });

  it("GOOG and GOOGL both produce valid, non-throwing wizard options (same real editorial content, independent instruments)", () => {
    const risksGoogl = syntheticRisks("GOOGL", 5);
    const risksGoog = syntheticRisks("GOOG", 5); // same shape the real alias fetch would return
    expect(() => buildRiskOptions(risksGoogl)).not.toThrow();
    expect(() => buildRiskOptions(risksGoog)).not.toThrow();
  });

  it("headlineOf never throws on any of the 105 synthetic risk explanations", () => {
    for (const ticker of APPROVED_105_TICKERS) {
      expect(() => headlineOf(`Riesgo para ${ticker}: detalle.`)).not.toThrow();
    }
  });
});
