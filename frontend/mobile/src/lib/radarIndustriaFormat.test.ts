import {
  resolveRivalName,
  normalizeMarketGrowthFindings,
  findMarketShareForSegment,
  pickMainAndSecondRival,
} from "./radarIndustriaFormat";
import type { IndustryCompetitiveStrength, IndustryMarketGrowth, IndustryMarketShare } from "./types/qualitativeContent";

describe("resolveRivalName", () => {
  it("prefers the Cohorte-1 'rival' field", () => {
    expect(resolveRivalName({ rival: "Microsoft", evidence: "x", caveat: "x" })).toBe("Microsoft");
  });

  it("falls back to the Cohorte-2 'vs' field when 'rival' is absent", () => {
    expect(resolveRivalName({ vs: "Visa", evidence: "x", caveat: "x" })).toBe("Visa");
  });

  it("returns '' (never 'undefined' as text) when neither is present", () => {
    expect(resolveRivalName({ evidence: "x", caveat: "x" })).toBe("");
  });
});

describe("normalizeMarketGrowthFindings", () => {
  it("returns [] for null/undefined", () => {
    expect(normalizeMarketGrowthFindings(null)).toEqual([]);
    expect(normalizeMarketGrowthFindings(undefined)).toEqual([]);
  });

  it("uses the generic findings[] array when present", () => {
    const mg: IndustryMarketGrowth = { findings: [{ label: "Nube", finding: "Crece 20%", figure_note: "x" }] };
    const result = normalizeMarketGrowthFindings(mg);
    expect(result).toEqual([{ label: "Nube", finding: "Crece 20%", figure_note: "x" }]);
  });

  it("falls back to the legacy cloud/advertising shape when findings is absent", () => {
    const mg: IndustryMarketGrowth = {
      cloud: { finding: "Nube crece", figure_note: "x" },
      advertising: { finding: "Ads crece", figure_note: "y" },
    };
    const result = normalizeMarketGrowthFindings(mg);
    expect(result.map((f) => f.label)).toEqual(["Mercado de nube", "Mercado publicitario"]);
  });

  it("normalizes a Cohorte-2 single ticker-specific category key generically", () => {
    const mg: IndustryMarketGrowth = { payments: { finding: "Pagos digitales crecen", figure_note: "x" } };
    const result = normalizeMarketGrowthFindings(mg);
    expect(result).toEqual([{ label: "payments", finding: "Pagos digitales crecen", figure_note: "x" }]);
  });

  it("replaces underscores with spaces in a generic category label", () => {
    const mg: IndustryMarketGrowth = { latam_ecommerce: { finding: "x", figure_note: "y" } };
    const result = normalizeMarketGrowthFindings(mg);
    expect(result[0].label).toBe("latam ecommerce");
  });

  it("never treats note/distinction_note as a finding category", () => {
    const mg: IndustryMarketGrowth = { note: "nota", distinction_note: "importante", cloud: { finding: "x", figure_note: "y" } };
    const result = normalizeMarketGrowthFindings(mg);
    expect(result).toHaveLength(1);
    expect(result[0].label).toBe("Mercado de nube");
  });

  it("findings[] with real entries takes priority over a legacy cloud/advertising pair, never merging both", () => {
    const mg: IndustryMarketGrowth = {
      findings: [{ label: "Real", finding: "x", figure_note: "y" }],
      cloud: { finding: "legacy", figure_note: "z" },
    };
    const result = normalizeMarketGrowthFindings(mg);
    expect(result).toEqual([{ label: "Real", finding: "x", figure_note: "y" }]);
  });
});

describe("findMarketShareForSegment", () => {
  const marketShare: IndustryMarketShare[] = [
    { segment: "Cloud", rows: [{ name: "AWS", percentage: 30 }] },
    { segment: "Search", rows: [{ name: "Google", percentage: 90 }] },
  ];

  it("finds the real match for a given segment", () => {
    expect(findMarketShareForSegment(marketShare, "Search")?.rows?.[0].name).toBe("Google");
  });

  it("returns undefined when no segment matches — never cross-matches a different one", () => {
    expect(findMarketShareForSegment(marketShare, "Retail")).toBeUndefined();
  });

  it("returns undefined for undefined input", () => {
    expect(findMarketShareForSegment(undefined, "Cloud")).toBeUndefined();
  });
});

describe("pickMainAndSecondRival", () => {
  it("picks the first two entries with rival names resolved", () => {
    const entries: IndustryCompetitiveStrength[] = [
      { rival: "AWS", evidence: "x", caveat: "y" },
      { vs: "Azure", evidence: "a", caveat: "b" },
    ];
    const { main, second } = pickMainAndSecondRival(entries);
    expect(main?.rival).toBe("AWS");
    expect(second?.rival).toBe("Azure");
  });

  it("returns null for main/second when there are no entries — never fabricates a rival", () => {
    const { main, second } = pickMainAndSecondRival([]);
    expect(main).toBeNull();
    expect(second).toBeNull();
  });

  it("second is null when only one entry exists", () => {
    const { main, second } = pickMainAndSecondRival([{ rival: "AWS", evidence: "x", caveat: "y" }]);
    expect(main).not.toBeNull();
    expect(second).toBeNull();
  });

  it("handles undefined input without throwing", () => {
    const { main, second } = pickMainAndSecondRival(undefined);
    expect(main).toBeNull();
    expect(second).toBeNull();
  });
});
