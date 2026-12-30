import {
  fmtMoney,
  hasCapexFlow,
  capexGrowthPct,
  buybacksDirection,
  capitalAllocationNote,
  resolveCompensation,
  ownershipTotalShares,
} from "./radarLiderazgoFormat";

describe("fmtMoney", () => {
  it("formats billions and millions", () => {
    expect(fmtMoney(3_400_000_000)).toBe("$3.4B");
    expect(fmtMoney(850_000_000)).toBe("$850M");
  });

  it("returns 'N/D' for null/undefined, never a fabricated $0", () => {
    expect(fmtMoney(null)).toBe("N/D");
    expect(fmtMoney(undefined)).toBe("N/D");
  });

  it("preserves a negative sign", () => {
    expect(fmtMoney(-2_500_000_000)).toBe("-$2.5B");
  });
});

describe("hasCapexFlow", () => {
  it("true only when capex, buybacks AND dividends_paid are all real", () => {
    expect(hasCapexFlow({ capex: 1, buybacks: 1, dividends_paid: 1 })).toBe(true);
  });

  it("false when any one of the three is missing — never a partially-fabricated flow", () => {
    expect(hasCapexFlow({ capex: 1, buybacks: 1 })).toBe(false);
    expect(hasCapexFlow({ buybacks: 1, dividends_paid: 1 })).toBe(false);
    expect(hasCapexFlow({ capex: 1, dividends_paid: 1 })).toBe(false);
    expect(hasCapexFlow({})).toBe(false);
  });
});

describe("capexGrowthPct", () => {
  it("computes real YoY growth", () => {
    expect(capexGrowthPct({ capex: 110, capex_prior_year: 100 })).toBeCloseTo(10);
  });

  it("returns null without a real prior-year figure", () => {
    expect(capexGrowthPct({ capex: 110 })).toBeNull();
    expect(capexGrowthPct({ capex_prior_year: 100 })).toBeNull();
  });
});

describe("buybacksDirection", () => {
  it("returns 'subieron' when buybacks increased YoY", () => {
    expect(buybacksDirection({ buybacks: 120, buybacks_prior_year: 100 })).toBe("subieron");
  });

  it("returns 'bajaron' when buybacks decreased YoY", () => {
    expect(buybacksDirection({ buybacks: 80, buybacks_prior_year: 100 })).toBe("bajaron");
  });

  it("returns null without both real figures", () => {
    expect(buybacksDirection({ buybacks: 120 })).toBeNull();
  });
});

describe("capitalAllocationNote", () => {
  it("prefers 'note' (Cohorte-1 field name)", () => {
    expect(capitalAllocationNote({ note: "Nota real", summary: "Resumen real" })).toBe("Nota real");
  });

  it("falls back to 'summary' (Cohorte-2 field name) when note is absent", () => {
    expect(capitalAllocationNote({ summary: "Resumen real" })).toBe("Resumen real");
  });

  it("returns null when neither exists — never fabricated prose", () => {
    expect(capitalAllocationNote({})).toBeNull();
  });
});

describe("resolveCompensation", () => {
  it("prefers the deep Cohorte-1 structured shape when present", () => {
    const result = resolveCompensation({
      last_confirmed_total_compensation: { fiscal_year: "2025", amount_usd: 50_000_000, base_salary_usd: 1_000_000, note: "x", source_name: "10-K" },
    });
    expect(result).toEqual({ amount: 50_000_000, period: "2025", baseSalary: 1_000_000, sourceName: "10-K", note: "x", verified: null });
  });

  it("falls back to the flat Cohorte-2 shape, with baseSalary staying null (no equivalent field)", () => {
    const result = resolveCompensation({
      compensation_amount_usd: 20_000_000, compensation_period: "2025", source_name: "Proxy", note: "y", compensation_verified: true,
    });
    expect(result).toEqual({ amount: 20_000_000, period: "2025", baseSalary: null, sourceName: "Proxy", note: "y", verified: true });
  });

  it("every field is null when there is no real compensation data at all — never a fabricated figure", () => {
    expect(resolveCompensation({})).toEqual({ amount: null, period: null, baseSalary: null, sourceName: null, note: null, verified: null });
  });
});

describe("ownershipTotalShares", () => {
  it("sums class A + class C shares", () => {
    expect(ownershipTotalShares({ shares_class_c: 100, shares_class_a: 50, ownership_pct_approx: 1.2 })).toBe(150);
  });

  it("returns null for null/undefined ownership — never a fabricated share count", () => {
    expect(ownershipTotalShares(null)).toBeNull();
    expect(ownershipTotalShares(undefined)).toBeNull();
  });
});
