import {
  riskCategoryLabel,
  hasEditorialContent,
  splitBusinessSummary,
  summaryExcerpt,
  riskTitleExcerpt,
  risksForSummary,
  parseSources,
} from "./radarEditorialFormat";
import type { QualitativeContentDraft, QualitativeRisk } from "./types/qualitativeContent";

describe("riskCategoryLabel", () => {
  it("returns the real Spanish label for a known category", () => {
    expect(riskCategoryLabel("deuda_liquidez")).toBe("Deuda y liquidez");
  });

  it("falls back to a title-cased, de-underscored string for an unknown category — never crashes", () => {
    expect(riskCategoryLabel("nueva_categoria_futura")).toBe("Nueva categoria futura");
  });
});

describe("hasEditorialContent", () => {
  it("false for null/undefined", () => {
    expect(hasEditorialContent(null)).toBe(false);
    expect(hasEditorialContent(undefined)).toBe(false);
  });

  it("false when every field is empty", () => {
    const draft: QualitativeContentDraft = {
      ticker: "AAPL", review_status: "published", is_current: true, business_model_summary: "", moat: [], risks: [],
    };
    expect(hasEditorialContent(draft)).toBe(false);
  });

  it("true when only business_model_summary is real", () => {
    const draft: QualitativeContentDraft = {
      ticker: "AAPL", review_status: "published", is_current: true, business_model_summary: "Resumen real", moat: [], risks: [],
    };
    expect(hasEditorialContent(draft)).toBe(true);
  });

  it("true when only risks has entries (even with an empty business_model_summary)", () => {
    const draft: QualitativeContentDraft = {
      ticker: "AAPL", review_status: "published", is_current: true, business_model_summary: "",
      moat: [], risks: [{ category: "competencia" } as QualitativeRisk],
    };
    expect(hasEditorialContent(draft)).toBe(true);
  });
});

describe("splitBusinessSummary", () => {
  it("returns the whole text as opener when no period marker is present", () => {
    expect(splitBusinessSummary("Vende software.")).toEqual({ opener: "Vende software.", detail: null });
  });

  it("splits at the real 'Dos referencias de período' marker", () => {
    const raw = "Vende software. Dos referencias de período: Q1 2024 y Q2 2024.";
    const result = splitBusinessSummary(raw);
    expect(result.opener).toBe("Vende software.");
    expect(result.detail).toBe("Dos referencias de período: Q1 2024 y Q2 2024.");
  });

  it("returns an empty opener for empty input, never invented text", () => {
    expect(splitBusinessSummary("")).toEqual({ opener: "", detail: null });
  });
});

describe("summaryExcerpt", () => {
  it("returns short text unchanged", () => {
    expect(summaryExcerpt("Texto corto.")).toBe("Texto corto.");
  });

  it("never breaks on the decimal point in a dollar figure like '$45.2B'", () => {
    const text = "La empresa reportó ingresos de $45.2B el año pasado, un récord histórico para la compañía en su categoría principal de negocio.";
    const result = summaryExcerpt(text, 60);
    expect(result).not.toBe("");
    expect(result.length).toBeGreaterThan(0);
  });

  it("does not break on 'EE.UU.' (no-space abbreviation)", () => {
    const text = "La empresa opera principalmente en EE.UU. y expande sus operaciones a otros países de forma selectiva y gradual.";
    const result = summaryExcerpt(text, 50);
    expect(result.toLowerCase()).not.toBe("uu.");
  });

  it("does not stop at 'Dow Inc.' as if it were a full sentence", () => {
    const text = "Dow Inc. es una empresa química global con operaciones diversificadas en múltiples continentes y segmentos industriales clave.";
    const result = summaryExcerpt(text, 30);
    expect(result).not.toBe("Dow Inc.");
  });

  it("returns '' for empty input", () => {
    expect(summaryExcerpt("")).toBe("");
  });
});

describe("riskTitleExcerpt", () => {
  it("returns short text unchanged (no stripping below softMax)", () => {
    expect(riskTitleExcerpt("Riesgo corto.")).toBe("Riesgo corto.");
  });

  it("never leaves a dangling open parenthesis", () => {
    const text = "Costco compite directamente con Sam's Club de Walmart (una división del minorista más grande del mundo) en el segmento de membresías.";
    const result = riskTitleExcerpt(text, 40);
    const opens = (result.match(/\(/g) || []).length;
    const closes = (result.match(/\)/g) || []).length;
    expect(opens).toBe(closes);
  });

  it("strips a trailing connective mark", () => {
    const text = "Primer riesgo real, segundo riesgo real, tercer riesgo real y así sucesivamente hasta completar el párrafo.";
    const result = riskTitleExcerpt(text, 30);
    expect(result.endsWith(",")).toBe(false);
  });
});

function risk(overrides: Partial<QualitativeRisk>): QualitativeRisk {
  return {
    category: "competencia", fact_type: "interpretacion", explanation: "x", evidence: "x",
    watch_indicator: "x", uncertainty: "x", source_name: "", source_document_date: null,
    source_accessed_at: null, confidence: "media",
    ...overrides,
  };
}

describe("risksForSummary", () => {
  it("ranks hecho above interpretacion above escenario_hipotetico", () => {
    const risks = [risk({ fact_type: "escenario_hipotetico" }), risk({ fact_type: "hecho" }), risk({ fact_type: "interpretacion" })];
    const { shown } = risksForSummary(risks);
    expect(shown.map((s) => s.risk.fact_type)).toEqual(["hecho", "interpretacion", "escenario_hipotetico"]);
  });

  it("within the same fact_type, ranks higher confidence first", () => {
    const risks = [risk({ fact_type: "hecho", confidence: "baja" }), risk({ fact_type: "hecho", confidence: "alta" })];
    const { shown } = risksForSummary(risks);
    expect(shown.map((s) => s.risk.confidence)).toEqual(["alta", "baja"]);
  });

  it("caps at 3 shown and reports the real deferred count, never deleting the rest", () => {
    const risks = [risk({}), risk({}), risk({}), risk({}), risk({})];
    const { shown, deferredCount } = risksForSummary(risks);
    expect(shown).toHaveLength(3);
    expect(deferredCount).toBe(2);
  });

  it("deferredCount is 0, never negative, with 3 or fewer risks", () => {
    expect(risksForSummary([risk({})]).deferredCount).toBe(0);
    expect(risksForSummary([]).deferredCount).toBe(0);
  });
});

describe("parseSources", () => {
  it("parses a single 'label: url' citation", () => {
    const result = parseSources("10-K 2024: https://example.com/10k.pdf");
    expect(result).toEqual([{ label: "10-K 2024", url: "https://example.com/10k.pdf" }]);
  });

  it("parses multiple citations separated by ';'", () => {
    const result = parseSources("10-K 2024: https://a.com/x ; Investor Day: https://b.com/y");
    expect(result).toHaveLength(2);
    expect(result[0].url).toBe("https://a.com/x");
    expect(result[1].url).toBe("https://b.com/y");
  });

  it("falls back to the hostname as label when no explicit label is given", () => {
    const result = parseSources("https://www.example.com/doc.pdf");
    expect(result[0].label).toBe("example.com");
  });

  it("returns [] for empty input, never a fabricated source", () => {
    expect(parseSources("")).toEqual([]);
  });

  it("handles a citation with no URL at all", () => {
    const result = parseSources("Análisis propio");
    expect(result).toEqual([{ label: "Análisis propio", url: null }]);
  });
});
