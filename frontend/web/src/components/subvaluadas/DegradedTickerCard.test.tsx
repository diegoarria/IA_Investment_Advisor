import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { DegradedTickerCard } from "./DegradedTickerCard";
import type { CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";

// 2026-12-06 (Nuvos Radar cross-browser resilience P0 re-validation):
// entender-finanzas/entender-valuacion render ONLY this card when their
// own diagnostic is degraded — no editorial-only fallback exists for
// them by design (see radarFinancialPhases.test.tsx) — so without a nav
// here those 2 phases had no way back to the other 6.
afterEach(cleanup);

const ALL_7_LABELS = ["Negocio", "Finanzas", "Líderes", "Industria", "Valuación", "Riesgos", "Mi tesis"];

const BASE_DATA = { companyName: "Boeing", sector: "Industrials", dataAvailability: "unavailable" } as unknown as CompanyDiagnosticData;

describe("DegradedTickerCard — TabNav availability", () => {
  it("renders all 7 phase links when active/basePath are given", () => {
    const { getByText } = render(
      <DegradedTickerCard data={BASE_DATA} ticker="BA" active="finanzas" basePath="/subvaluadas/radar" />
    );
    for (const label of ALL_7_LABELS) {
      expect(getByText(label)).toBeTruthy();
    }
  });

  it("still shows the honest 'sin valoración disponible' message alongside the nav", () => {
    const { getByText } = render(
      <DegradedTickerCard data={BASE_DATA} ticker="BA" active="valuacion" basePath="/subvaluadas/radar" />
    );
    expect(getByText(/Sin valoración disponible/)).toBeTruthy();
  });

  it("omits TabNav when active is not given (back-compat)", () => {
    const { queryByText } = render(<DegradedTickerCard data={BASE_DATA} ticker="BA" />);
    expect(queryByText("Finanzas")).toBeNull();
  });
});
