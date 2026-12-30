import { qualitativeContentTickerForFetch } from "./qualitativeContentPath";

describe("qualitativeContentTickerForFetch", () => {
  it("rewrites GOOG to GOOGL (the one documented read-alias)", () => {
    expect(qualitativeContentTickerForFetch("GOOG")).toBe("GOOGL");
  });

  it("leaves GOOGL itself unchanged", () => {
    expect(qualitativeContentTickerForFetch("GOOGL")).toBe("GOOGL");
  });

  it("leaves every other ticker unchanged — scoped to this ONE pair only", () => {
    expect(qualitativeContentTickerForFetch("AAPL")).toBe("AAPL");
    expect(qualitativeContentTickerForFetch("BRK-B")).toBe("BRK-B");
    expect(qualitativeContentTickerForFetch("META")).toBe("META");
  });
});
