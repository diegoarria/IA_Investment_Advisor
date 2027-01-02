import { describe, it, expect } from "vitest";
import {
  parseQualitativeSections,
  hasQualitativeSummaryValue,
  flattenQualitativeText,
  splitQualitativeOpener,
} from "./radarParagraphFormat";

describe("parseQualitativeSections — legacy flat-string shape", () => {
  it("returns a single headless section for a plain string", () => {
    const sections = parseQualitativeSections("Una frase. Otra frase más larga para forzar un segundo párrafo si hiciera falta.");
    expect(sections.length).toBeGreaterThan(0);
    expect(sections[0].heading).toBe("");
  });

  it("returns [] for null/undefined/empty string", () => {
    expect(parseQualitativeSections(null)).toEqual([]);
    expect(parseQualitativeSections(undefined)).toEqual([]);
    expect(parseQualitativeSections("")).toEqual([]);
    expect(parseQualitativeSections("   ")).toEqual([]);
  });
});

describe("parseQualitativeSections — new structured-section shape", () => {
  it("passes through well-formed sections, trimming and filtering empties", () => {
    const sections = parseQualitativeSections([
      { heading: "  Cómo genera ingresos  ", paragraphs: ["  Primer párrafo real.  ", "", "Segundo párrafo real."] },
      { heading: "Clientes", paragraphs: ["Tercer párrafo."] },
    ]);
    expect(sections).toEqual([
      { heading: "Cómo genera ingresos", paragraphs: ["Primer párrafo real.", "Segundo párrafo real."] },
      { heading: "Clientes", paragraphs: ["Tercer párrafo."] },
    ]);
  });

  it("drops a section with no real paragraphs instead of crashing", () => {
    const sections = parseQualitativeSections([
      { heading: "Vacía", paragraphs: [] },
      { heading: "Real", paragraphs: ["Contenido real."] },
    ]);
    expect(sections).toEqual([{ heading: "Real", paragraphs: ["Contenido real."] }]);
  });

  it("drops a malformed entry (missing paragraphs / non-object) without crashing", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const malformed = [{ heading: "Sin paragraphs" }, "no es un objeto", null, { heading: "Buena", paragraphs: ["Ok."] }] as any;
    const sections = parseQualitativeSections(malformed);
    expect(sections).toEqual([{ heading: "Buena", paragraphs: ["Ok."] }]);
  });

  it("preserves optional sources", () => {
    const sections = parseQualitativeSections([
      { heading: "Con fuente", paragraphs: ["Texto."], sources: [{ source_name: "10-K 2026" }] },
    ]);
    expect(sections[0].sources).toEqual([{ source_name: "10-K 2026" }]);
  });
});

describe("hasQualitativeSummaryValue", () => {
  it("is false for null/undefined/blank string/empty array", () => {
    expect(hasQualitativeSummaryValue(null)).toBe(false);
    expect(hasQualitativeSummaryValue(undefined)).toBe(false);
    expect(hasQualitativeSummaryValue("   ")).toBe(false);
    expect(hasQualitativeSummaryValue([])).toBe(false);
  });

  it("is true for real content in either shape", () => {
    expect(hasQualitativeSummaryValue("Algo real.")).toBe(true);
    expect(hasQualitativeSummaryValue([{ heading: "", paragraphs: ["Algo real."] }])).toBe(true);
  });
});

describe("flattenQualitativeText", () => {
  it("returns the trimmed string as-is for the legacy shape", () => {
    expect(flattenQualitativeText("  Texto real.  ")).toBe("Texto real.");
  });

  it("joins every section's paragraphs, dropping headings", () => {
    const flat = flattenQualitativeText([
      { heading: "A", paragraphs: ["Uno.", "Dos."] },
      { heading: "B", paragraphs: ["Tres."] },
    ]);
    expect(flat).toBe("Uno.\n\nDos.\n\nTres.");
  });

  it("returns '' for absent content", () => {
    expect(flattenQualitativeText(null)).toBe("");
    expect(flattenQualitativeText([])).toBe("");
  });
});

describe("splitQualitativeOpener — legacy flat-string shape", () => {
  it("splits on the real marker when present", () => {
    const raw = "Opener real. Dos referencias de período: 2024 vs 2025, cifras reales.";
    const { opener, detail } = splitQualitativeOpener(raw);
    expect(opener).toBe("Opener real.");
    expect(detail).toBe("Dos referencias de período: 2024 vs 2025, cifras reales.");
  });

  it("returns the whole trimmed string as opener with no detail when the marker is absent", () => {
    const { opener, detail } = splitQualitativeOpener("Solo una frase simple.");
    expect(opener).toBe("Solo una frase simple.");
    expect(detail).toBeNull();
  });

  it("returns empty opener and null detail for absent content", () => {
    expect(splitQualitativeOpener(null)).toEqual({ opener: "", detail: null });
    expect(splitQualitativeOpener(undefined)).toEqual({ opener: "", detail: null });
  });
});

describe("splitQualitativeOpener — new structured-section shape", () => {
  it("uses the first paragraph as opener and keeps the rest (same section + later sections) as detail", () => {
    const value = [
      { heading: "Modelo de negocio", paragraphs: ["Primer párrafo (opener).", "Segundo párrafo de la misma sección."] },
      { heading: "Clientes", paragraphs: ["Tercer párrafo."] },
    ];
    const { opener, detail } = splitQualitativeOpener(value);
    expect(opener).toBe("Primer párrafo (opener).");
    expect(detail).toEqual([
      { heading: "Modelo de negocio", paragraphs: ["Segundo párrafo de la misma sección."] },
      { heading: "Clientes", paragraphs: ["Tercer párrafo."] },
    ]);
  });

  it("returns null detail when the opener is the only real paragraph anywhere", () => {
    const value = [{ heading: "Única", paragraphs: ["Solo esto."] }];
    const { opener, detail } = splitQualitativeOpener(value);
    expect(opener).toBe("Solo esto.");
    expect(detail).toBeNull();
  });
});
