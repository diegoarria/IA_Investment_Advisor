import { describe, expect, it } from "vitest";
import { fmtChange } from "./stock";

// 2026-12-09 — `fmtChange` used `Math.abs(v)` while only conditionally
// prefixing "+" for a positive value, silently dropping the "-" for a
// negative one ("$2.25" instead of "-$2.25" for v=-2.25). Had no real
// caller before the Radar daily-price-change feature (ResumenPreview.tsx)
// started using it, so the bug was latent rather than already visible
// somewhere in production.
describe("fmtChange sign handling", () => {
  it("prefixes a positive change with +", () => {
    expect(fmtChange(3.1)).toBe("+$3.10");
  });

  it("prefixes a negative change with - (not silently dropped)", () => {
    expect(fmtChange(-2.25)).toBe("-$2.25");
  });

  it("renders zero with a + prefix (0 is >= 0)", () => {
    expect(fmtChange(0)).toBe("+$0.00");
  });

  it("returns an em dash for null/undefined, never a fabricated 0", () => {
    expect(fmtChange(null)).toBe("—");
    expect(fmtChange(undefined)).toBe("—");
  });

  it("respects the currency symbol for EUR/GBP", () => {
    expect(fmtChange(-1.5, "EUR")).toBe("-€1.50");
    expect(fmtChange(1.5, "GBP")).toBe("+£1.50");
  });
});
