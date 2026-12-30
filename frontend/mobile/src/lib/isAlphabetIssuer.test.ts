import { isAlphabetIssuer } from "./isAlphabetIssuer";

describe("isAlphabetIssuer", () => {
  it("true for both GOOGL and GOOG — recognizes the whole issuer, not one class", () => {
    expect(isAlphabetIssuer("GOOGL")).toBe(true);
    expect(isAlphabetIssuer("GOOG")).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(isAlphabetIssuer("googl")).toBe(true);
  });

  it("false for every other ticker — never extended beyond the documented pair", () => {
    expect(isAlphabetIssuer("AAPL")).toBe(false);
    expect(isAlphabetIssuer("META")).toBe(false);
    expect(isAlphabetIssuer("BRK-B")).toBe(false);
  });
});
