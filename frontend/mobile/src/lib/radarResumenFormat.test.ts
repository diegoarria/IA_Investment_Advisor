import {
  isFinancialSector,
  yoyDelta,
  lastRealValue,
  fmtMoneyShort,
  sortRevenueBreakdown,
  topRevenueFact,
  financialInterpretation,
  hasUsableFinancialTrends,
} from "./radarResumenFormat";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

describe("isFinancialSector", () => {
  it("true only for sector_type === 'financial'", () => {
    expect(isFinancialSector({ sector_type: "financial", detalle: "" })).toBe(true);
    expect(isFinancialSector({ sector_type: "industrial", detalle: "" })).toBe(false);
    expect(isFinancialSector(null)).toBe(false);
  });
});

describe("yoyDelta", () => {
  it("computes % change between the last two real values", () => {
    expect(yoyDelta([100, 110], "pct")).toBeCloseTo(10);
  });

  it("computes percentage-point change for an already-% metric", () => {
    expect(yoyDelta([10, 12], "pp")).toBeCloseTo(2);
  });

  it("skips nulls and uses the last two REAL points", () => {
    expect(yoyDelta([100, null, 120], "pct")).toBeCloseTo(20);
  });

  it("returns null with fewer than 2 real points — never fabricated", () => {
    expect(yoyDelta([100], "pct")).toBeNull();
    expect(yoyDelta([null, null], "pct")).toBeNull();
    expect(yoyDelta(undefined, "pct")).toBeNull();
  });

  it("returns null rather than dividing by zero for pct", () => {
    expect(yoyDelta([0, 50], "pct")).toBeNull();
  });
});

describe("lastRealValue", () => {
  it("finds the last non-null value and its index", () => {
    expect(lastRealValue([1, null, 3, null])).toEqual({ value: 3, index: 2 });
  });

  it("returns null for an all-null or empty array", () => {
    expect(lastRealValue([null, null])).toBeNull();
    expect(lastRealValue([])).toBeNull();
    expect(lastRealValue(undefined)).toBeNull();
  });
});

describe("fmtMoneyShort", () => {
  it("abbreviates billions and millions", () => {
    expect(fmtMoneyShort(3_400_000_000)).toBe("$3.4B");
    expect(fmtMoneyShort(850_000_000)).toBe("$850M");
  });

  it("returns empty string for null/undefined, never $0", () => {
    expect(fmtMoneyShort(null)).toBe("");
    expect(fmtMoneyShort(undefined)).toBe("");
  });
});

describe("sortRevenueBreakdown", () => {
  it("sorts descending by percentage", () => {
    const rows = [
      { category: "B", percentage: 10 },
      { category: "A", percentage: 85 },
    ];
    expect(sortRevenueBreakdown(rows).map((r) => r.category)).toEqual(["A", "B"]);
  });

  it("returns [] for undefined input", () => {
    expect(sortRevenueBreakdown(undefined)).toEqual([]);
  });
});

function ft(overrides: Partial<NonNullable<CompanyDiagnosticData["financialTrends"]>> = {}): NonNullable<CompanyDiagnosticData["financialTrends"]> {
  return {
    years: ["2023", "2024"],
    revenue: [100, 120],
    netIncome: [10, 12],
    operatingMargin: [10, 11],
    netMargin: [10, 11],
    operatingCashFlow: [20, 22],
    capex: [5, 5],
    fcfReported: [15, 17],
    fcfNormalized: [15, 17],
    totalDebt: null,
    netCash: null,
    ...overrides,
  };
}

describe("financialInterpretation", () => {
  it("describes growing revenue, improving margin, positive FCF", () => {
    const result = financialInterpretation(ft(), false);
    expect(result).toBe("En resumen: ingresos en crecimiento, margen neto mejorando, flujo de caja libre positivo.");
  });

  it("omits FCF entirely for a bank/financial-sector ticker", () => {
    const result = financialInterpretation(ft(), true);
    expect(result).not.toContain("flujo de caja");
  });

  it("describes contraction/pressure/negative when the trend reverses", () => {
    const result = financialInterpretation(ft({ revenue: [120, 100], netMargin: [11, 9], fcfReported: [17, -5] }), false);
    expect(result).toBe("En resumen: ingresos en contracción, margen neto bajo presión, flujo de caja libre negativo.");
  });

  it("returns null when there's not enough real history for any signal", () => {
    const result = financialInterpretation(
      ft({ revenue: [null, null], netMargin: [null, null], fcfReported: [null, null] }),
      false,
    );
    expect(result).toBeNull();
  });
});

describe("topRevenueFact", () => {
  it("returns the top row and the other real segment names, sorted", () => {
    const rows = [{ category: "B", percentage: 10 }, { category: "A", percentage: 85 }, { category: "C", percentage: 5 }];
    const result = topRevenueFact(rows);
    expect(result?.top).toEqual({ category: "A", percentage: 85 });
    expect(result?.others.map((r) => r.category)).toEqual(["B", "C"]);
  });

  it("returns null for undefined/empty — never fabricates a top segment", () => {
    expect(topRevenueFact(undefined)).toBeNull();
    expect(topRevenueFact([])).toBeNull();
  });
});

describe("hasUsableFinancialTrends", () => {
  it("true when a real revenue trend exists", () => {
    expect(hasUsableFinancialTrends(ft())).toBe(true);
  });

  it("false for null/undefined financialTrends", () => {
    expect(hasUsableFinancialTrends(null)).toBe(false);
    expect(hasUsableFinancialTrends(undefined)).toBe(false);
  });

  it("false when there is no real year-over-year signal at all", () => {
    expect(
      hasUsableFinancialTrends(
        ft({ years: ["2024"], revenue: [100], netMargin: [null], fcfReported: [null] }),
      ),
    ).toBe(false);
  });
});
