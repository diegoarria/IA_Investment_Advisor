import { describe, expect, test } from "vitest";
import { addPosition, createEmptyPortfolio, isReadyToAnalyze, removePosition, setWeight, toAnalyzeRequest, weightSum } from "./portfolioLab";

describe("portfolioLab", () => {
  test("addPosition splits weight evenly and sums to 100", () => {
    let p = createEmptyPortfolio("Test");
    p = addPosition(p, "voo");
    expect(p.positions).toEqual([{ ticker: "VOO", weightPct: 100 }]);
    p = addPosition(p, "qqq");
    expect(weightSum(p)).toBe(100);
    expect(p.positions.map((x) => x.ticker)).toEqual(["VOO", "QQQ"]);
    p = addPosition(p, "vxus");
    expect(weightSum(p)).toBe(100);
    expect(p.positions.length).toBe(3);
  });

  test("addPosition ignores a duplicate ticker", () => {
    let p = createEmptyPortfolio("Test");
    p = addPosition(p, "VOO");
    const again = addPosition(p, "voo");
    expect(again.positions.length).toBe(1);
  });

  test("addPosition refuses past MAX_LAB_POSITIONS", () => {
    let p = createEmptyPortfolio("Test");
    for (let i = 0; i < 10; i++) p = addPosition(p, `T${i}`);
    expect(p.positions.length).toBe(10);
    const unchanged = addPosition(p, "ONEMORE");
    expect(unchanged.positions.length).toBe(10);
  });

  test("removePosition rescales remaining weights to still sum to 100", () => {
    let p = createEmptyPortfolio("Test");
    p = addPosition(p, "VOO");
    p = addPosition(p, "QQQ");
    p = addPosition(p, "VXUS");
    p = removePosition(p, "QQQ");
    expect(p.positions.map((x) => x.ticker)).toEqual(["VOO", "VXUS"]);
    expect(weightSum(p)).toBe(100);
  });

  test("setWeight rescales every other position proportionally and keeps sum at 100", () => {
    let p = createEmptyPortfolio("Test");
    p = addPosition(p, "VOO");
    p = addPosition(p, "QQQ");
    p = addPosition(p, "VXUS"); // 33.3/33.3/33.4
    p = setWeight(p, "VOO", 70);
    expect(weightSum(p)).toBe(100);
    const voo = p.positions.find((x) => x.ticker === "VOO")!;
    expect(voo.weightPct).toBe(70);
    const others = p.positions.filter((x) => x.ticker !== "VOO");
    // The two others split the remaining 30 proportionally to their old ratio (roughly even here).
    expect(others.reduce((s, x) => s + x.weightPct, 0)).toBe(30);
  });

  test("setWeight to 100 zeroes out every other position", () => {
    let p = createEmptyPortfolio("Test");
    p = addPosition(p, "VOO");
    p = addPosition(p, "QQQ");
    p = setWeight(p, "VOO", 100);
    expect(weightSum(p)).toBe(100);
    expect(p.positions.find((x) => x.ticker === "QQQ")!.weightPct).toBe(0);
  });

  test("isReadyToAnalyze requires at least one position and weights summing to ~100", () => {
    const empty = createEmptyPortfolio("Test");
    expect(isReadyToAnalyze(empty)).toBe(false);
    const one = addPosition(empty, "VOO");
    expect(isReadyToAnalyze(one)).toBe(true);
  });

  test("toAnalyzeRequest maps to the backend's snake_case contract", () => {
    let p = createEmptyPortfolio("Test");
    p = addPosition(p, "VOO");
    expect(toAnalyzeRequest(p)).toEqual([{ ticker: "VOO", weight_pct: 100 }]);
  });
});
