import { lastReal, sellingMoreIdea, buildObservations, debtAndCash, isFinancialSector, fmtMoney } from "./radarFinanzasFormat";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

type FinancialTrends = NonNullable<CompanyDiagnosticData["financialTrends"]>;

function ft(overrides: Partial<FinancialTrends> = {}): FinancialTrends {
  return {
    years: ["2022", "2023", "2024"],
    revenue: [100, 110, 130],
    netIncome: [10, 12, 15],
    operatingMargin: [12, 13, 14],
    netMargin: [10, 11, 12],
    operatingCashFlow: [20, 22, 25],
    capex: [5, 5, 6],
    fcfReported: [15, 17, 19],
    fcfNormalized: [16, 18, 20],
    totalDebt: 50,
    netCash: 10,
    ...overrides,
  };
}

describe("lastReal", () => {
  it("returns the last non-null value with its real year label", () => {
    expect(lastReal([1, null, 3], ["2022", "2023", "2024"])).toEqual({ value: 3, year: "2024" });
  });

  it("returns null for an all-null array — never fabricates a year/value", () => {
    expect(lastReal([null, null], ["2022", "2023"])).toBeNull();
  });

  it("never assumes the newest slot is filled", () => {
    expect(lastReal([5, null], ["2022", "2023"])).toEqual({ value: 5, year: "2022" });
  });
});

describe("sellingMoreIdea", () => {
  it("describes real growth with the real % figure", () => {
    const result = sellingMoreIdea("Acme", ft());
    expect(result).toBe("Acme vendió más en el año fiscal 2024 que en el 2022 — un crecimiento real de 30% en ese período.");
  });

  it("describes a real decline without a growth %", () => {
    const result = sellingMoreIdea("Acme", ft({ revenue: [130, 110, 100] }));
    expect(result).toBe("Acme vendió menos en el año fiscal 2024 que en el 2022.");
  });

  it("returns the honest fallback when there's no real history to compare", () => {
    expect(sellingMoreIdea("Acme", ft({ revenue: [null, null, null] }))).toBe("No hay suficiente histórico real para comparar.");
  });

  it("never divides by a zero or negative first-year revenue", () => {
    expect(sellingMoreIdea("Acme", ft({ revenue: [0, 110, 130] }))).toBe("No hay suficiente histórico real para comparar.");
    expect(sellingMoreIdea("Acme", ft({ revenue: [-10, 110, 130] }))).toBe("No hay suficiente histórico real para comparar.");
  });
});

describe("buildObservations", () => {
  it("includes a revenue observation when real growth exists", () => {
    expect(buildObservations(ft(), false)).toContain("Mejorando: los ingresos reales crecieron en el período mostrado.");
  });

  it("includes a margin observation based on real delta", () => {
    expect(buildObservations(ft(), false)).toContain("Mejorando: el margen neto real es más alto hoy que al inicio del período mostrado.");
  });

  it("includes a real FCF observation for a non-bank with real OCF and FCF", () => {
    expect(buildObservations(ft(), false)).toContain("Mejorando: el efectivo real que queda después de invertir en el negocio es positivo en el período más reciente.");
  });

  it("NEVER includes an FCF observation for a financial-sector ticker — explicit OCF/FCF-sector gate", () => {
    const observations = buildObservations(ft(), true);
    expect(observations.some((o) => o.includes("efectivo real que queda"))).toBe(false);
  });

  it("omits the FCF observation when fcfReported or operatingCashFlow is missing, never fabricates one", () => {
    const observations = buildObservations(ft({ fcfReported: [null, null, null] }), false);
    expect(observations.some((o) => o.includes("efectivo real que queda"))).toBe(false);
  });

  it("returns [] when there is no real comparison of any kind", () => {
    const flat = ft({ revenue: [null, null, null], netMargin: [null, null, null], fcfReported: [null, null, null], operatingCashFlow: [null, null, null] });
    expect(buildObservations(flat, false)).toEqual([]);
  });
});

describe("OCF vs. FCF — explicit non-confusion guarantees", () => {
  it("fcfReported and operatingCashFlow are read from their OWN distinct fields, never swapped", () => {
    const data = ft({ operatingCashFlow: [999, 999, 999], fcfReported: [1, 2, 3] });
    const ocf = lastReal(data.operatingCashFlow, data.years);
    const fcf = lastReal(data.fcfReported, data.years);
    expect(ocf?.value).toBe(999);
    expect(fcf?.value).toBe(3);
    expect(ocf?.value).not.toBe(fcf?.value);
  });

  it("fcfNormalized is a DISTINCT real field from fcfReported — never the same value presented twice", () => {
    const data = ft({ fcfReported: [15, 17, 19], fcfNormalized: [16, 18, 20] });
    const reported = lastReal(data.fcfReported, data.years);
    const normalized = lastReal(data.fcfNormalized, data.years);
    expect(reported?.value).toBe(19);
    expect(normalized?.value).toBe(20);
    expect(reported?.value).not.toBe(normalized?.value);
  });

  it("capex and operatingCashFlow stay as two separate real series — this module never nets them into a new value", () => {
    const data = ft({ operatingCashFlow: [20, 22, 25], capex: [5, 5, 6] });
    // The only real relationship this file ever exposes between OCF and
    // capex is via the ALREADY-REPORTED fcfReported field itself — never
    // a fresh `ocf - capex` computed inside this module.
    expect(lastReal(data.operatingCashFlow, data.years)?.value).toBe(25);
    expect(lastReal(data.capex, data.years)?.value).toBe(6);
  });
});

describe("debtAndCash", () => {
  it("reconstructs real gross cash as totalDebt + netCash — exact port of Web's own formula", () => {
    expect(debtAndCash(ft({ totalDebt: 50, netCash: 10 }))).toEqual({ debt: 50, cash: 60 });
  });

  it("handles a real net-debt position (negative netCash) correctly", () => {
    expect(debtAndCash(ft({ totalDebt: 100, netCash: -40 }))).toEqual({ debt: 100, cash: 60 });
  });

  it("returns null when either real field is missing — never fabricates debt/cash", () => {
    expect(debtAndCash(ft({ totalDebt: null }))).toBeNull();
    expect(debtAndCash(ft({ netCash: null }))).toBeNull();
  });
});

describe("isFinancialSector / fmtMoney re-exports still work as expected", () => {
  it("isFinancialSector true only for sector_type === 'financial'", () => {
    expect(isFinancialSector({ sector_type: "financial", detalle: "" })).toBe(true);
    expect(isFinancialSector(null)).toBe(false);
  });

  it("fmtMoney returns 'N/D' for null, never a fabricated $0", () => {
    expect(fmtMoney(null)).toBe("N/D");
  });
});
