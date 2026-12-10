// Portafolio → Distribución rediseño (2026-12-09): squarified treemap
// layout — a pure geometry function, no rendering, no data fetching.
// Takes items already sorted by value (desc recommended, not required)
// and a target width/height, returns each item's rectangle. Every input
// item appears in the output — nothing is dropped for being small, per
// the redesign brief's "no ocultar posiciones pequeñas."
//
// Standard squarified algorithm (Bruls, Huizing, van Wijk, 2000):
// greedily lays out rows/columns that keep rectangle aspect ratios as
// close to square as possible, which is what makes a treemap readable.
export type TreemapItem = { id: string; value: number };
export type TreemapRect = { id: string; value: number; x: number; y: number; w: number; h: number };

function worstAspectRatio(row: number[], length: number, totalArea: number): number {
  const rowSum = row.reduce((a, b) => a + b, 0);
  if (rowSum === 0) return Infinity;
  const rowMax = Math.max(...row);
  const rowMin = Math.min(...row);
  const areaSq = (rowSum / totalArea) ** 2 * (totalArea / length) ** 2;
  return Math.max(
    (length ** 2 * rowMax) / areaSq,
    areaSq / (length ** 2 * rowMin)
  );
}

export function squarify(items: TreemapItem[], width: number, height: number): TreemapRect[] {
  const positive = items.filter((i) => i.value > 0);
  if (positive.length === 0 || width <= 0 || height <= 0) return [];
  const total = positive.reduce((a, b) => a + b.value, 0);
  if (total <= 0) return [];

  const scaled = [...positive]
    .sort((a, b) => b.value - a.value)
    .map((i) => ({ ...i, area: (i.value / total) * width * height }));

  const rects: TreemapRect[] = [];
  let x = 0, y = 0, w = width, h = height;
  let row: typeof scaled = [];
  let remaining = [...scaled];

  const layoutRow = (rowItems: typeof scaled, horizontal: boolean) => {
    const rowArea = rowItems.reduce((a, b) => a + b.area, 0);
    if (horizontal) {
      const rowHeight = w > 0 ? rowArea / w : 0;
      let cx = x;
      for (const it of rowItems) {
        const itemWidth = rowHeight > 0 ? it.area / rowHeight : 0;
        rects.push({ id: it.id, value: it.value, x: cx, y, w: itemWidth, h: rowHeight });
        cx += itemWidth;
      }
      y += rowHeight;
      h -= rowHeight;
    } else {
      const rowWidth = h > 0 ? rowArea / h : 0;
      let cy = y;
      for (const it of rowItems) {
        const itemHeight = rowWidth > 0 ? it.area / rowWidth : 0;
        rects.push({ id: it.id, value: it.value, x, y: cy, w: rowWidth, h: itemHeight });
        cy += itemHeight;
      }
      x += rowWidth;
      w -= rowWidth;
    }
  };

  while (remaining.length > 0) {
    const horizontal = w >= h;
    const length = horizontal ? h : w;
    row = [remaining[0]];
    let rest = remaining.slice(1);
    let currentWorst = worstAspectRatio(row.map((r) => r.area), length, row.reduce((a, b) => a + b.area, 0) || 1);

    while (rest.length > 0) {
      const candidateRow = [...row, rest[0]];
      const candidateWorst = worstAspectRatio(candidateRow.map((r) => r.area), length, candidateRow.reduce((a, b) => a + b.area, 0));
      if (candidateWorst <= currentWorst) {
        row = candidateRow;
        rest = rest.slice(1);
        currentWorst = candidateWorst;
      } else {
        break;
      }
    }

    layoutRow(row, horizontal);
    remaining = rest;
  }

  return rects;
}
