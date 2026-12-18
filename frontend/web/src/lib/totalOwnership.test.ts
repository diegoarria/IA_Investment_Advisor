import { describe, expect, test } from "vitest";
import { addTicker, clampAnnualReturnPct, isReadyToSimulate, MAX_OWNERSHIP_TICKERS, removeTicker } from "./totalOwnership";

describe("totalOwnership", () => {
  test("addTicker uppercases and dedupes", () => {
    let t = addTicker([], "voo");
    expect(t).toEqual(["VOO"]);
    t = addTicker(t, "voo");
    expect(t).toEqual(["VOO"]);
    t = addTicker(t, "qqq");
    expect(t).toEqual(["VOO", "QQQ"]);
  });

  test("addTicker refuses past MAX_OWNERSHIP_TICKERS", () => {
    let t: string[] = [];
    for (let i = 0; i < MAX_OWNERSHIP_TICKERS; i++) t = addTicker(t, `T${i}`);
    expect(t.length).toBe(MAX_OWNERSHIP_TICKERS);
    expect(addTicker(t, "ONEMORE").length).toBe(MAX_OWNERSHIP_TICKERS);
  });

  test("removeTicker removes exactly one ticker", () => {
    const t = removeTicker(["VOO", "QQQ"], "VOO");
    expect(t).toEqual(["QQQ"]);
  });

  test("isReadyToSimulate requires at least one ticker and a positive amount", () => {
    expect(isReadyToSimulate([], 1000, 0)).toBe(false);
    expect(isReadyToSimulate(["VOO"], 0, 0)).toBe(false);
    expect(isReadyToSimulate(["VOO"], 1000, 0)).toBe(true);
    expect(isReadyToSimulate(["VOO"], 0, 100)).toBe(true);
  });

  test("clampAnnualReturnPct clamps to the backend's own accepted range", () => {
    expect(clampAnnualReturnPct(55)).toBe(30);
    expect(clampAnnualReturnPct(-55)).toBe(-20);
    expect(clampAnnualReturnPct(7)).toBe(7);
  });
});
