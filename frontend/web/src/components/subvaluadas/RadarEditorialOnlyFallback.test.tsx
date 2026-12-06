import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { RadarEditorialOnlyFallback } from "./RadarEditorialOnlyFallback";

// 2026-12-06 (Nuvos Radar cross-browser resilience P0 re-validation):
// a direct component test, not an e2e screenshot — proves the real bug
// found by the 104-ticker matrix ("ninguna fase debe depender de que
// otra haya cargado correctamente", but the degraded fallback rendered
// with NO way to reach the other 6 phases) is actually fixed, without
// depending on any live network/backend timing at all.
afterEach(cleanup);

const ALL_7_LABELS = ["Negocio", "Finanzas", "Líderes", "Industria", "Valuación", "Riesgos", "Mi tesis"];

describe("RadarEditorialOnlyFallback — TabNav availability", () => {
  it("renders all 7 phase links when active/basePath are given (the real production call shape after the fix)", () => {
    const { getByText } = render(
      <RadarEditorialOnlyFallback
        ticker="BA"
        diagnosticErrorNote="No se pudo cargar el diagnóstico financiero real de BA."
        editorial={{
          ticker: "BA",
          review_status: "published",
          is_current: true,
          business_model_summary: "Boeing fabrica aviones.",
          business_model_summary_en: undefined,
          sells_summary: undefined,
          sells_summary_en: undefined,
          customers_summary: undefined,
          customers_summary_en: undefined,
          moat_summary: undefined,
          moat_summary_en: undefined,
          moat: [],
          risks: [],
        }}
        active="resumen"
        basePath="/subvaluadas/radar"
      />
    );
    for (const label of ALL_7_LABELS) {
      expect(getByText(label)).toBeTruthy();
    }
  });

  it("still renders the editorial content itself alongside the nav (the nav is additive, not a replacement)", () => {
    const { getByText } = render(
      <RadarEditorialOnlyFallback
        ticker="BA"
        diagnosticErrorNote="No se pudo cargar el diagnóstico financiero real de BA."
        editorial={{
          ticker: "BA",
          review_status: "published",
          is_current: true,
          business_model_summary: "Boeing fabrica aviones comerciales y militares.",
          business_model_summary_en: undefined,
          sells_summary: undefined,
          sells_summary_en: undefined,
          customers_summary: undefined,
          customers_summary_en: undefined,
          moat_summary: undefined,
          moat_summary_en: undefined,
          moat: [],
          risks: [],
        }}
        active="resumen"
        basePath="/subvaluadas/radar"
      />
    );
    expect(getByText("Boeing fabrica aviones comerciales y militares.")).toBeTruthy();
  });

  it("omits TabNav when active is not given (back-compat for any caller that hasn't been updated)", () => {
    const { queryByText } = render(
      <RadarEditorialOnlyFallback
        ticker="BA"
        diagnosticErrorNote="No se pudo cargar el diagnóstico financiero real de BA."
        editorial={null}
      />
    );
    expect(queryByText("Finanzas")).toBeNull();
  });
});
