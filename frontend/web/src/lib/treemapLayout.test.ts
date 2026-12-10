import { describe, it, expect } from "vitest";
import { squarify } from "./treemapLayout";

describe("squarify", () => {
  it("returns a rect for every positive-value item — none dropped for being small", () => {
    const items = [
      { id: "A", value: 1000 }, { id: "B", value: 500 }, { id: "C", value: 10 }, { id: "D", value: 1 },
    ];
    const rects = squarify(items, 800, 400);
    expect(rects.map((r) => r.id).sort()).toEqual(["A", "B", "C", "D"]);
  });

  it("total rectangle area equals width*height (within floating-point tolerance)", () => {
    const items = [{ id: "A", value: 40 }, { id: "B", value: 30 }, { id: "C", value: 30 }];
    const rects = squarify(items, 600, 300);
    const totalArea = rects.reduce((a, r) => a + r.w * r.h, 0);
    expect(totalArea).toBeCloseTo(600 * 300, -1);
  });

  it("each item's area is proportional to its value", () => {
    const items = [{ id: "A", value: 60 }, { id: "B", value: 20 }, { id: "C", value: 20 }];
    const rects = squarify(items, 500, 500);
    const areaOf = (id: string) => rects.find((r) => r.id === id)!.w * rects.find((r) => r.id === id)!.h;
    expect(areaOf("A") / areaOf("B")).toBeCloseTo(3, 1);
  });

  it("zero-value items are excluded (nothing to render, not an error)", () => {
    const rects = squarify([{ id: "A", value: 100 }, { id: "B", value: 0 }], 400, 200);
    expect(rects.map((r) => r.id)).toEqual(["A"]);
  });

  it("empty input returns an empty layout", () => {
    expect(squarify([], 400, 200)).toEqual([]);
  });

  it("a single item fills the entire area", () => {
    const rects = squarify([{ id: "A", value: 42 }], 400, 200);
    expect(rects).toHaveLength(1);
    expect(rects[0].w * rects[0].h).toBeCloseTo(400 * 200, -1);
  });

  it("no two rectangles overlap (sampled grid check)", () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ id: `T${i}`, value: 100 - i * 7 }));
    const rects = squarify(items, 900, 500);
    const grid: (string | null)[][] = Array.from({ length: 50 }, () => Array(90).fill(null));
    for (const r of rects) {
      const x0 = Math.ceil(r.x / 10), x1 = Math.floor((r.x + r.w) / 10);
      const y0 = Math.ceil(r.y / 10), y1 = Math.floor((r.y + r.h) / 10);
      for (let gx = x0; gx < x1; gx++) {
        for (let gy = y0; gy < y1; gy++) {
          if (gx < 0 || gx >= 90 || gy < 0 || gy >= 50) continue;
          expect(grid[gy][gx]).toBeNull();
          grid[gy][gx] = r.id;
        }
      }
    }
  });
});
