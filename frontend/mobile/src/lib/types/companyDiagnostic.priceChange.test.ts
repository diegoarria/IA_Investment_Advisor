import { fmtChange, fmtPct, changeColor, fmtPrice } from "./companyDiagnostic";

describe("fmtChange", () => {
  it("prefixes a positive change with +", () => {
    expect(fmtChange(3.1)).toBe("+$3.10");
  });

  it("prefixes a negative change with -, never silently dropping the sign", () => {
    expect(fmtChange(-2.25)).toBe("-$2.25");
  });

  it("renders zero with a + prefix (0 is >= 0)", () => {
    expect(fmtChange(0)).toBe("+$0.00");
  });

  it("returns an em dash for null/undefined, never a fabricated 0", () => {
    expect(fmtChange(null)).toBe("—");
    expect(fmtChange(undefined)).toBe("—");
  });
});

describe("fmtPct", () => {
  it("prefixes a positive percent with +", () => {
    expect(fmtPct(1.2)).toBe("+1.20%");
  });

  it("does not add an extra + for a negative percent (toFixed already prints -)", () => {
    expect(fmtPct(-0.39)).toBe("-0.39%");
  });

  it("returns an em dash for null/undefined", () => {
    expect(fmtPct(null)).toBe("—");
    expect(fmtPct(undefined)).toBe("—");
  });
});

describe("changeColor", () => {
  it("green for positive, red for negative, neutral for zero/null", () => {
    expect(changeColor(1)).toBe("#22c55e");
    expect(changeColor(-1)).toBe("#ef4444");
    expect(changeColor(0)).toBe("#8C97AD");
    expect(changeColor(null)).toBe("#8C97AD");
  });
});

describe("fmtPrice (regression — already existed, used by the new price-change line)", () => {
  it("formats with 2 decimals and a $ sign by default", () => {
    expect(fmtPrice(29)).toBe("$29.00");
  });

  it("returns an em dash for null/undefined", () => {
    expect(fmtPrice(null)).toBe("—");
  });
});
