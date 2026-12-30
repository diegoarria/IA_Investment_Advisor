import { nextClause, splitExplanation } from "./radarRiesgosFormat";

describe("nextClause", () => {
  it("splits at a colon", () => {
    expect(nextClause("Riesgo principal: detalle adicional.")).toEqual({ clause: "Riesgo principal", rest: "detalle adicional." });
  });

  it("splits at a semicolon", () => {
    expect(nextClause("Primera parte; segunda parte.")).toEqual({ clause: "Primera parte", rest: "segunda parte." });
  });

  it("splits at an em dash", () => {
    expect(nextClause("Cambio regulatorio — afecta márgenes.")).toEqual({ clause: "Cambio regulatorio", rest: "afecta márgenes." });
  });

  it("splits at a period that really closes a sentence (followed by a capital letter)", () => {
    expect(nextClause("Primera oración. Segunda oración.")).toEqual({ clause: "Primera oración", rest: "Segunda oración." });
  });

  it("never splits at a period inside an abbreviation like 'EE.UU.'", () => {
    const result = nextClause("Opera en EE.UU. de forma extensa.");
    // The first real clause boundary is the final period (end of text),
    // not the one inside "EE.UU." (not followed by whitespace+uppercase).
    expect(result?.clause).toBe("Opera en EE.UU. de forma extensa");
  });

  it("returns null when there is no real clause boundary at all", () => {
    expect(nextClause("Texto sin ningún separador real")).toBeNull();
  });

  it("returns null for an empty clause (boundary at position 0)", () => {
    expect(nextClause(": empieza con el separador")).toBeNull();
  });
});

describe("splitExplanation", () => {
  it("returns empty headline/null summary/null detail for empty input", () => {
    expect(splitExplanation("")).toEqual({ headline: "", summary: null, detail: null });
  });

  it("returns the whole clean text as headline when there's no real boundary", () => {
    expect(splitExplanation("Un riesgo sin separadores")).toEqual({ headline: "Un riesgo sin separadores", summary: null, detail: null });
  });

  it("splits into headline + short summary + remaining detail when the second clause is short", () => {
    const text = "Riesgo regulatorio: podría afectar márgenes; el resto es el detalle completo que sigue después.";
    const result = splitExplanation(text);
    expect(result.headline).toBe("Riesgo regulatorio");
    expect(result.summary).toBe("podría afectar márgenes");
    expect(result.detail).toBe("el resto es el detalle completo que sigue después.");
  });

  it("falls back to headline + detail (no summary) when the second clause is too long (> 170 chars)", () => {
    const longClause = "a".repeat(180);
    const text = `Riesgo principal: ${longClause}; más texto después.`;
    const result = splitExplanation(text);
    expect(result.headline).toBe("Riesgo principal");
    expect(result.summary).toBeNull();
    expect(result.detail).toContain(longClause);
  });

  it("never hides a risk that doesn't split cleanly — the whole text becomes the headline", () => {
    const text = "Un riesgo real sin ningún punto, coma, o separador reconocible en absoluto";
    const result = splitExplanation(text);
    expect(result.headline).toBe(text);
  });
});
