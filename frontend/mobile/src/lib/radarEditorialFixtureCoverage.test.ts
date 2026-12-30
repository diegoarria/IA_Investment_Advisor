// Fase 3B — "Los 105 instrumentos con fixtures" extended to the
// qualitative-content side: proves the pure editorial logic
// (classifyRadarEditorial, splitBusinessSummary, summaryExcerpt,
// risksForSummary, riskCategoryLabel, parseSources, hasEditorialContent)
// never throws for any of the 105 approved tickers, across realistic
// variants (full editorial, empty editorial, missing leadership/
// industry, multi-source citations).
import { classifyRadarEditorial } from "./radarEditorialState";
import {
  splitBusinessSummary,
  summaryExcerpt,
  riskTitleExcerpt,
  risksForSummary,
  riskCategoryLabel,
  parseSources,
  hasEditorialContent,
} from "./radarEditorialFormat";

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

function syntheticQualitativeBody(ticker: string, variant: number) {
  if (variant % 5 === 0) return null; // no editorial content yet for this ticker — honest absence
  const riskCount = variant % 4;
  const risks = Array.from({ length: riskCount }, (_, i) => ({
    category: ["competencia", "regulacion", "rentabilidad", "deuda_liquidez"][i % 4],
    fact_type: ["hecho", "interpretacion", "escenario_hipotetico"][i % 3],
    explanation: `Explicación de riesgo de prueba para ${ticker}, suficientemente larga para ejercer el truncado por cláusulas y comas internas.`,
    evidence: "x", watch_indicator: "x", uncertainty: "x",
    source_name: variant % 2 === 0 ? `10-K: https://example.com/${ticker}.pdf ; Investor Day: https://example.com/${ticker}-id.pdf` : "",
    source_document_date: null, source_accessed_at: null,
    confidence: ["alta", "media", "baja"][i % 3],
  }));
  return {
    business_model_summary: variant % 3 === 0 ? "" : `${ticker} genera ingresos vendiendo productos y servicios. Dos referencias de período: Q1 y Q2.`,
    moat: variant % 2 === 0 ? [] : [{ type: "scale", explanation: "Explicación de moat de prueba.", evidence: "x", weakening_factors: "x", source_name: `Fuente: https://example.com/${ticker}-moat.pdf`, source_document_date: null, source_accessed_at: null, confidence: "alta" }],
    risks,
    leadership: variant % 3 === 0 ? null : { ceo: { name: `CEO de ${ticker}`, since: "2020" } },
    industry: variant % 4 === 0 ? null : { competitors: [{ segment: "Segmento de prueba", rivals: ["Rival A", "Rival B"] }] },
  };
}

describe("Radar Mobile editorial (qualitative-content) — 105-instrument logic coverage", () => {
  it("classifyRadarEditorial and every pure editorial helper run without throwing for all 105 tickers", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const body = syntheticQualitativeBody(ticker, i);
        const result = classifyRadarEditorial({ loading: false, ticker, data: body, error: null });
        if (result.kind === "ready") {
          hasEditorialContent(result.editorial);
          if (result.editorial) {
            const { opener } = splitBusinessSummary(result.editorial.business_model_summary);
            summaryExcerpt(opener);
            const { shown } = risksForSummary(result.editorial.risks);
            shown.forEach(({ risk }) => {
              riskCategoryLabel(risk.category);
              riskTitleExcerpt(risk.explanation);
              parseSources(risk.source_name);
            });
            result.editorial.moat.forEach((m) => parseSources(m.source_name));
          }
        }
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("GOOG and GOOGL both produce a valid classification (independent instruments, same editorial content by design)", () => {
    const body = syntheticQualitativeBody("GOOGL", 1);
    const googl = classifyRadarEditorial({ loading: false, ticker: "GOOGL", data: body, error: null });
    const goog = classifyRadarEditorial({ loading: false, ticker: "GOOG", data: body, error: null }); // same body, as the real alias fetch would return
    expect(googl.kind).toBe("ready");
    expect(goog.kind).toBe("ready");
  });

  it("a ticker with genuinely no editorial content yet classifies as ready-but-empty, never as an error", () => {
    const result = classifyRadarEditorial({ loading: false, ticker: "AAPL", data: null, error: null });
    expect(result).toEqual({ kind: "ready", editorial: null, leadership: null, industry: null });
  });
});
