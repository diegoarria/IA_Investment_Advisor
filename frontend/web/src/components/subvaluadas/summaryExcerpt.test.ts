import { describe, expect, it } from "vitest";
import { summaryExcerpt } from "./ResumenPreview";

// Diego, 2026-12-03: real production bug — DVA and CPRT's "Ventaja
// competitiva" rendered as just "UU." (a fragment of "EE.UU.") in
// Resumen's "Entender el negocio" teaser. Root cause: the original
// sentence-splitting regex assumed every period is followed by
// whitespace, which a no-space abbreviation like "EE.UU." violates. A
// second case (DOW's opener collapsing to just "Dow Inc.") surfaced in
// the same fix pass — "Inc." IS followed by whitespace, so it was
// mistaken for a real sentence end. Both are covered here so neither
// regresses silently.
describe("summaryExcerpt", () => {
  it("returns short text unchanged", () => {
    expect(summaryExcerpt("Una oración corta.")).toBe("Una oración corta.");
  });

  it("never drops the text before a no-space abbreviation like 'EE.UU.'", () => {
    const text =
      "DaVita es uno de los dos operadores dominantes de diálisis en EE.UU. (junto con Fresenius Medical Care, identificado por la propia empresa como su mayor competidor), con una red de miles de centros que le da escala en compras de insumos médicos, sistemas administrativos de facturación a Medicare/aseguradoras, y relaciones con nefrólogos que refieren pacientes.";
    const out = summaryExcerpt(text);
    expect(out).toContain("DaVita es uno de los dos operadores dominantes");
    expect(out).not.toBe("UU.");
    expect(out.length).toBeGreaterThan(20);
  });

  it("never stops at a short abbreviation like 'Inc.' that happens to be followed by whitespace", () => {
    const text =
      "Dow Inc. es una empresa de 'materiales científicos' (materials science): no vende un producto final al consumidor, sino que compra materias primas derivadas del petróleo y el gas natural (sobre todo etano, propano, nafta y otros 'líquidos de gas natural') y las transforma mediante procesos químicos industriales en bloques de construcción básicos como el etileno y el propileno. Una segunda oración que no debería incluirse si la primera ya basta para el límite de caracteres de este resumen corto y legible.";
    const out = summaryExcerpt(text);
    expect(out).not.toBe("Dow Inc.");
    expect(out.startsWith("Dow Inc. es una empresa")).toBe(true);
  });

  it("never cuts mid-sentence or appends an ellipsis", () => {
    const text =
      "Primera oración real y corta. " + "Segunda oración bastante más larga que agrega bastante más detalle del necesario para este resumen y debería quedar fuera del límite establecido.";
    const out = summaryExcerpt(text, 40);
    expect(out.endsWith("…")).toBe(false);
    expect(out).toBe("Primera oración real y corta.");
  });

  it("shows the whole first sentence when it alone exceeds the soft max, rather than cutting it", () => {
    const longSentence =
      "Coinbase es una plataforma donde la gente compra, vende e intercambia criptomonedas, similar en concepto a una casa de cambio digital, pero el negocio no funciona como una bolsa de valores tradicional, sin algunas de las protecciones que sí existen en los mercados de acciones.";
    const out = summaryExcerpt(longSentence, 250);
    expect(out).toBe(longSentence);
  });
});
