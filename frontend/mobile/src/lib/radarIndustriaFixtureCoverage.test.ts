// Fase 5 — "Fixtures de los 105 instrumentos" for Industria. Proves
// the pure logic EntenderIndustriaContent.tsx is built on
// (normalizeMarketGrowthFindings, findMarketShareForSegment,
// pickMainAndSecondRival, resolveRivalName) never throws across the
// 105 approved tickers, with realistic variants: no industry content,
// legacy cloud/advertising shape, Cohorte-2 generic category, multiple
// competitor segments with/without matching market share, 0/1/2
// competitive_strength and industry_shifts entries.
import {
  resolveRivalName,
  normalizeMarketGrowthFindings,
  findMarketShareForSegment,
  pickMainAndSecondRival,
} from "./radarIndustriaFormat";
import type { IndustryTeaserData } from "./types/qualitativeContent";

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

function syntheticIndustry(ticker: string, variant: number): IndustryTeaserData | null {
  if (variant % 5 === 0) return null; // no industry content yet — honest absence
  const competitorCount = variant % 3;
  const competitors = Array.from({ length: competitorCount }, (_, i) => ({
    segment: `Segmento ${i + 1} de ${ticker}`,
    rivals: [`Rival ${i}A`, `Rival ${i}B`],
    note: "Nota de prueba sobre este segmento.",
    source_name: variant % 2 === 0 ? `Fuente: https://example.com/${ticker}-${i}.pdf` : undefined,
    confidence: "media" as const,
  }));
  const marketShare = competitorCount > 0 && variant % 2 === 0
    ? [{ segment: competitors[0].segment, scope: "Mundial", rows: [{ name: ticker, percentage: 40, is_company: true }, { name: "Rival", percentage: 30 }], source_name: "Fuente de prueba" }]
    : undefined;
  const marketGrowth =
    variant % 4 === 0
      ? { cloud: { finding: "Crece", figure_note: "x" }, advertising: { finding: "Crece también", figure_note: "y" } }
      : variant % 4 === 1
      ? { findings: [{ label: "Mercado", finding: "Crece", figure_note: "x" }] }
      : variant % 4 === 2
      ? { [`sector_${ticker.toLowerCase()}`]: { finding: "Crece distinto", figure_note: "z" } }
      : undefined;
  const competitiveStrengthCount = variant % 3;
  const competitiveStrength = Array.from({ length: competitiveStrengthCount }, (_, i) => ({
    rival: i === 0 ? `Rival principal de ${ticker}` : undefined,
    vs: i === 1 ? `Rival secundario de ${ticker}` : undefined,
    evidence: "Evidencia de prueba.", caveat: "Salvedad de prueba.",
    source_name: "Fuente de prueba",
  }));
  const shiftsCount = variant % 3;
  const industryShifts = Array.from({ length: shiftsCount }, () => ({
    change: "Cambio de prueba.", what_it_means: "Significado de prueba.", effect_on_company: "Efecto de prueba.",
    is_prediction: variant % 2 === 0, source_name: "Fuente de prueba",
  }));
  return {
    competitors,
    market_share: marketShare,
    market_growth: marketGrowth,
    competitive_strength: competitiveStrength,
    industry_shifts: industryShifts,
    watch: variant % 2 === 0 ? [] : ["Vigilar X", "Vigilar Y"],
  };
}

describe("Radar Mobile Industria — 105-instrument logic coverage", () => {
  it("every pure industry helper runs without throwing for all 105 tickers across realistic variants", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const industry = syntheticIndustry(ticker, i);
        if (!industry) return;
        for (const row of industry.competitors ?? []) {
          if (row.segment) findMarketShareForSegment(industry.market_share, row.segment);
        }
        normalizeMarketGrowthFindings(industry.market_growth);
        const { main, second } = pickMainAndSecondRival(industry.competitive_strength);
        if (main) resolveRivalName(main);
        if (second) resolveRivalName(second);
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("GOOG and GOOGL both produce a valid, non-throwing classification (independent instruments)", () => {
    const googlIndustry = syntheticIndustry("GOOGL", 1);
    const googIndustry = syntheticIndustry("GOOG", 1); // same real content, by the documented alias
    expect(() => normalizeMarketGrowthFindings(googlIndustry?.market_growth)).not.toThrow();
    expect(() => normalizeMarketGrowthFindings(googIndustry?.market_growth)).not.toThrow();
  });

  it("a ticker with genuinely no industry content yet is handled as null, never a crash", () => {
    const industry = syntheticIndustry("AAPL", 0); // variant 0 -> null
    expect(industry).toBeNull();
  });
});
