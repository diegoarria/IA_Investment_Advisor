import { describe, expect, it } from "vitest";
import { mapQualitativeContentToEditorial } from "./mapQualitativeContentToEditorial";

describe("mapQualitativeContentToEditorial", () => {
  it("returns null when the API body is null (no published content)", () => {
    expect(mapQualitativeContentToEditorial("MCD", null)).toBeNull();
  });

  it("returns null when the API body is undefined", () => {
    expect(mapQualitativeContentToEditorial("MCD", undefined)).toBeNull();
  });

  it("maps all 7 summary fields plus moat/risks when present (the full ~80-ticker catalog shape)", () => {
    const result = mapQualitativeContentToEditorial("GOOGL", {
      business_model_summary: "Vende publicidad digital.",
      business_model_summary_en: "Sells digital advertising.",
      sells_summary: "Publicidad, nube.",
      sells_summary_en: "Advertising, cloud.",
      customers_summary: "Anunciantes.",
      customers_summary_en: "Advertisers.",
      moat_summary: "Efectos de red.",
      moat_summary_en: "Network effects.",
      moat: [{ type: "scale" }],
      risks: [{ category: "regulacion" }],
    });
    expect(result).toEqual({
      ticker: "GOOGL",
      review_status: "published",
      is_current: true,
      business_model_summary: "Vende publicidad digital.",
      business_model_summary_en: "Sells digital advertising.",
      sells_summary: "Publicidad, nube.",
      sells_summary_en: "Advertising, cloud.",
      customers_summary: "Anunciantes.",
      customers_summary_en: "Advertisers.",
      moat_summary: "Efectos de red.",
      moat_summary_en: "Network effects.",
      moat: [{ type: "scale" }],
      risks: [{ category: "regulacion" }],
    });
  });

  it("degrades to undefined for every one of the 7 summary fields when the row predates migration 128 (every real published row today)", () => {
    const result = mapQualitativeContentToEditorial("MCD", {
      business_model_summary: "Vende hamburguesas.",
      moat: [],
      risks: [],
    });
    expect(result?.business_model_summary).toBe("Vende hamburguesas.");
    expect(result?.business_model_summary_en).toBeUndefined();
    expect(result?.sells_summary).toBeUndefined();
    expect(result?.sells_summary_en).toBeUndefined();
    expect(result?.customers_summary).toBeUndefined();
    expect(result?.customers_summary_en).toBeUndefined();
    expect(result?.moat_summary).toBeUndefined();
    expect(result?.moat_summary_en).toBeUndefined();
  });

  it("defaults business_model_summary to an empty string, moat/risks to empty arrays, same as every page did before this helper existed", () => {
    const result = mapQualitativeContentToEditorial("ZZZZ", {});
    expect(result?.business_model_summary).toBe("");
    expect(result?.moat).toEqual([]);
    expect(result?.risks).toEqual([]);
  });
});
