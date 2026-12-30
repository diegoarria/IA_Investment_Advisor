import { shareClassInfoFor } from "./shareClassInfo";

describe("shareClassInfoFor", () => {
  it("returns distinct, correct info for GOOGL (Class A)", () => {
    const info = shareClassInfoFor("GOOGL");
    expect(info?.label).toBe("Alphabet Clase A — GOOGL");
    expect(info?.body).toContain("Clase A");
  });

  it("returns distinct, correct info for GOOG (Class C), never the same object as GOOGL's", () => {
    const googl = shareClassInfoFor("GOOGL");
    const goog = shareClassInfoFor("GOOG");
    expect(goog?.label).toBe("Alphabet Clase C — GOOG");
    expect(goog?.body).toContain("Clase C");
    expect(goog).not.toBe(googl);
    expect(goog?.label).not.toBe(googl?.label);
  });

  it("is case-insensitive on the ticker", () => {
    expect(shareClassInfoFor("goog")?.label).toBe("Alphabet Clase C — GOOG");
  });

  it("returns null for any ticker without a real, reviewed explanation — never fabricates one", () => {
    expect(shareClassInfoFor("AAPL")).toBeNull();
    expect(shareClassInfoFor("BRK-B")).toBeNull();
  });
});
