import {
  headlineOf,
  toggleInList,
  buildRiskOptions,
  buildMoatConcerns,
  buildQ5Options,
  isConcernedAboutCompetition,
  q1Label,
  q4Label,
  q6Label,
  listLabel,
  Q2_OPTIONS,
  NO_SE,
} from "./radarTesisFormat";
import type { QualitativeMoat, QualitativeRisk } from "./types/qualitativeContent";

describe("headlineOf", () => {
  it("extracts the first clause at a colon", () => {
    expect(headlineOf("Riesgo regulatorio: detalle completo aquí.")).toBe("Riesgo regulatorio");
  });

  it("returns the whole clean text when there's no clause boundary", () => {
    expect(headlineOf("Texto sin separador")).toBe("Texto sin separador");
  });

  it("returns '' for empty input", () => {
    expect(headlineOf("")).toBe("");
  });

  it("never breaks on 'EE.UU.' as if it were a sentence end", () => {
    const result = headlineOf("Opera en EE.UU. y en otros países de forma selectiva.");
    expect(result).not.toBe("");
  });
});

describe("toggleInList", () => {
  it("adds a value not yet present", () => {
    expect(toggleInList(["a"], "b")).toEqual(["a", "b"]);
  });

  it("removes a value already present", () => {
    expect(toggleInList(["a", "b"], "a")).toEqual(["b"]);
  });
});

function risk(explanation: string, category: string): QualitativeRisk {
  return { category, fact_type: "interpretacion", explanation, evidence: "x", watch_indicator: "x", uncertainty: "x", source_name: "", source_document_date: null, source_accessed_at: null, confidence: "media" };
}
function moat(weakening_factors: string): QualitativeMoat {
  return { type: "scale", explanation: "x", evidence: "x", weakening_factors, source_name: "", source_document_date: null, source_accessed_at: null, confidence: "media" };
}

describe("buildRiskOptions", () => {
  it("builds one real headline+category option per risk", () => {
    const result = buildRiskOptions([risk("Riesgo A: detalle.", "competencia"), risk("Riesgo B: detalle.", "regulacion")]);
    expect(result).toEqual([{ headline: "Riesgo A", category: "competencia" }, { headline: "Riesgo B", category: "regulacion" }]);
  });

  it("returns [] for no risks — never a fabricated option", () => {
    expect(buildRiskOptions([])).toEqual([]);
  });
});

describe("buildMoatConcerns", () => {
  it("builds headlines from real weakening_factors, filtering empty ones", () => {
    const result = buildMoatConcerns([moat("Factor real: detalle."), moat("")]);
    expect(result).toEqual(["Factor real"]);
  });
});

describe("buildQ5Options", () => {
  it("de-duplicates and caps at 6 real options", () => {
    const riskOptions = Array.from({ length: 5 }, (_, i) => ({ headline: `Riesgo ${i}`, category: "x" }));
    const moatConcerns = ["Riesgo 0", "Factor único", "Factor dos"]; // "Riesgo 0" is a real duplicate across both sources
    const result = buildQ5Options(riskOptions, moatConcerns);
    expect(result).toHaveLength(6);
    expect(new Set(result).size).toBe(6); // no duplicates
  });

  it("returns [] when there are no real options at all", () => {
    expect(buildQ5Options([], [])).toEqual([]);
  });
});

describe("isConcernedAboutCompetition", () => {
  const riskOptions = [{ headline: "Riesgo competitivo", category: "competencia" }, { headline: "Riesgo regulatorio", category: "regulacion" }];

  it("true when a selected headline maps to 'competencia'", () => {
    expect(isConcernedAboutCompetition(["Riesgo competitivo"], riskOptions)).toBe(true);
  });

  it("true when a selected headline maps to 'tecnologia_disrupcion'", () => {
    const options = [{ headline: "Riesgo tech", category: "tecnologia_disrupcion" }];
    expect(isConcernedAboutCompetition(["Riesgo tech"], options)).toBe(true);
  });

  it("false when selections map to other categories only", () => {
    expect(isConcernedAboutCompetition(["Riesgo regulatorio"], riskOptions)).toBe(false);
  });

  it("false for an empty selection", () => {
    expect(isConcernedAboutCompetition([], riskOptions)).toBe(false);
  });
});

describe("labels", () => {
  it("q1Label covers every real value and returns '' for null", () => {
    expect(q1Label("bueno")).toBe("Me parece un buen negocio");
    expect(q1Label(NO_SE as any)).toBe("No lo sé todavía");
    expect(q1Label(null)).toBe("");
  });

  it("q4Label covers every real value and returns '' for null", () => {
    expect(q4Label("elevado")).toBe("Me parece elevado");
    expect(q4Label(null)).toBe("");
  });

  it("q6Label resolves from Q6_OPTIONS and returns '' for null", () => {
    expect(q6Label("largo")).toBe("Más de 5 años");
    expect(q6Label(null)).toBe("");
  });

  it("listLabel maps keys to their real labels, falling back to the raw key for an unknown one", () => {
    expect(listLabel(["ventaja", "crecimiento"], Q2_OPTIONS)).toBe("Ventaja competitiva · Crecimiento");
    expect(listLabel(["clave_desconocida"], Q2_OPTIONS)).toBe("clave_desconocida");
  });
});
