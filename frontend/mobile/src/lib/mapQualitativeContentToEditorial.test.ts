import { mapQualitativeContentToEditorial } from "./mapQualitativeContentToEditorial";

describe("mapQualitativeContentToEditorial", () => {
  it("maps a full real response", () => {
    const result = mapQualitativeContentToEditorial("AAPL", {
      business_model_summary: "Resumen real.",
      moat: [{ type: "scale" }],
      risks: [{ category: "competencia" }],
    });
    expect(result).toEqual({
      ticker: "AAPL",
      review_status: "published",
      is_current: true,
      business_model_summary: "Resumen real.",
      business_model_summary_en: undefined,
      sells_summary: undefined,
      sells_summary_en: undefined,
      customers_summary: undefined,
      customers_summary_en: undefined,
      moat_summary: undefined,
      moat_summary_en: undefined,
      moat: [{ type: "scale" }],
      risks: [{ category: "competencia" }],
    });
  });

  it("returns null for a null/undefined body — never fabricates a draft", () => {
    expect(mapQualitativeContentToEditorial("AAPL", null)).toBeNull();
    expect(mapQualitativeContentToEditorial("AAPL", undefined)).toBeNull();
  });

  it("defaults moat/risks to empty arrays, business_model_summary to '', when absent", () => {
    const result = mapQualitativeContentToEditorial("AAPL", {});
    expect(result?.business_model_summary).toBe("");
    expect(result?.moat).toEqual([]);
    expect(result?.risks).toEqual([]);
  });

  it("carries through the 7 summary fields when present (migration 128)", () => {
    const result = mapQualitativeContentToEditorial("AAPL", {
      business_model_summary: "x",
      sells_summary: "y",
      customers_summary: "z",
      moat_summary: "w",
      business_model_summary_en: "x-en",
      sells_summary_en: "y-en",
      customers_summary_en: "z-en",
      moat_summary_en: "w-en",
      moat: [],
      risks: [],
    });
    expect(result).toMatchObject({
      sells_summary: "y", customers_summary: "z", moat_summary: "w",
      business_model_summary_en: "x-en", sells_summary_en: "y-en", customers_summary_en: "z-en", moat_summary_en: "w-en",
    });
  });
});
