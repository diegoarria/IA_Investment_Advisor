import { describe, expect, it, vi, afterEach } from "vitest";
import { getCachedQualitativeContent, setCachedQualitativeContent, clearCachedQualitativeContent } from "./radarEditorialCache";

describe("radarEditorialCache", () => {
  afterEach(() => {
    clearCachedQualitativeContent("AAPL");
    clearCachedQualitativeContent("MSFT");
  });

  it("returns null for a ticker never cached", () => {
    expect(getCachedQualitativeContent("AAPL")).toBeNull();
  });

  it("returns what was set for the same ticker", () => {
    const data = { leadership: { ceo: { name: "Tim Cook" } } };
    setCachedQualitativeContent("AAPL", data);
    expect(getCachedQualitativeContent("AAPL")).toEqual(data);
  });

  it("keys by ticker case-insensitively", () => {
    setCachedQualitativeContent("AAPL", { foo: "bar" });
    expect(getCachedQualitativeContent("aapl")).not.toBeNull();
  });

  it("keeps different tickers independent", () => {
    setCachedQualitativeContent("AAPL", { foo: "bar" });
    expect(getCachedQualitativeContent("MSFT")).toBeNull();
  });

  it("clearCachedQualitativeContent removes the cached entry", () => {
    setCachedQualitativeContent("AAPL", { foo: "bar" });
    clearCachedQualitativeContent("AAPL");
    expect(getCachedQualitativeContent("AAPL")).toBeNull();
  });

  it("expires after the TTL window", () => {
    const spy = vi.spyOn(Date, "now");
    try {
      let now = 1_000_000;
      spy.mockImplementation(() => now);
      setCachedQualitativeContent("AAPL", { foo: "bar" });
      now += 3 * 60 * 1000 + 1;
      expect(getCachedQualitativeContent("AAPL")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});
