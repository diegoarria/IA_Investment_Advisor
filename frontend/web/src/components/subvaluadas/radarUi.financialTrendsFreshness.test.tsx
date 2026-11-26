import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { financialTrendsFreshnessLabel, FinancialTrendsFreshnessNote } from "./radarUi";

afterEach(() => cleanup());

// 2026-11-25 (financialTrends freshness indicator, shared by
// EntenderFinanzasPreview and ResumenPreview). Both consumers render the
// SAME exported component with the SAME label function — these tests cover
// the shared logic directly, which is what actually guarantees both
// consumers show identical wording for identical data (requirement 5):
// there is only one place this text is ever produced.

describe("financialTrendsFreshnessLabel", () => {
  it("1. a valid canonical date shows the confirmed reported period, formatted in Spanish", () => {
    const label = financialTrendsFreshnessLabel("2026-09-30");
    expect(label).toBe("Último periodo de resultados reportado: 30 de septiembre de 2026");
  });

  it("2. null shows the not-verified notice", () => {
    expect(financialTrendsFreshnessLabel(null)).toBe(
      "No se ha podido verificar si estas tendencias incluyen el último periodo de resultados reportado.",
    );
  });

  it("3. an absent key (undefined) shows the exact same not-verified notice as null", () => {
    expect(financialTrendsFreshnessLabel(undefined)).toBe(financialTrendsFreshnessLabel(null));
  });

  it("4a. a malformed date string (impossible calendar date) is never shown as confirmed", () => {
    const label = financialTrendsFreshnessLabel("2026-99-99");
    expect(label).not.toContain("Último periodo");
    expect(label).toBe(financialTrendsFreshnessLabel(null));
  });

  it("4b. a non-canonical format that JS Date would otherwise accept (basic, no dashes) is rejected", () => {
    expect(financialTrendsFreshnessLabel("20260930")).toBe(financialTrendsFreshnessLabel(null));
  });

  it("4c. a completely invalid string is rejected", () => {
    expect(financialTrendsFreshnessLabel("not-a-date")).toBe(financialTrendsFreshnessLabel(null));
  });

  it("4d. a date with an out-of-range day for its month is rejected (no silent rollover)", () => {
    expect(financialTrendsFreshnessLabel("2026-02-30")).toBe(financialTrendsFreshnessLabel(null));
  });

  it("4e. a valid, canonically-formatted ISO date that is still in the future is never shown as confirmed", () => {
    const futureYear = new Date().getUTCFullYear() + 5;
    const label = financialTrendsFreshnessLabel(`${futureYear}-01-01`);
    expect(label).not.toContain("Último periodo");
    expect(label).toBe(financialTrendsFreshnessLabel(null));
  });
});

describe("FinancialTrendsFreshnessNote (rendered)", () => {
  it("renders the confirmed-period text for a valid date", () => {
    render(<FinancialTrendsFreshnessNote period="2026-09-30" />);
    expect(screen.getByText(/Último periodo de resultados reportado: 30 de septiembre de 2026/)).toBeTruthy();
  });

  it("renders the not-verified text for null", () => {
    render(<FinancialTrendsFreshnessNote period={null} />);
    expect(screen.getByText(/No se ha podido verificar/)).toBeTruthy();
  });

  it("renders the same not-verified text when period is undefined", () => {
    render(<FinancialTrendsFreshnessNote period={undefined} />);
    expect(screen.getByText(/No se ha podido verificar/)).toBeTruthy();
  });
});
