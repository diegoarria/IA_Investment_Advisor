"use client";

import { useMemo, useState } from "react";
import { squarify } from "@/lib/treemapLayout";
import { ACCENT, fmtMoney, fmtPct } from "./shared";
import StockAvatar from "@/components/StockAvatar";

type TreemapPosition = { ticker: string; name: string | null; weight_pct: number; market_value: number };

const VB_W = 1000;
const VB_H = 560;

// Same block for every ticker — sized by squarify, shaded by weight so
// the largest positions read as visually "heavier" without introducing
// decorative colors (brief's "evitar... colores decorativos"): every
// block is the same brand green, only its opacity varies with weight.
function shadeForWeight(pct: number): number {
  if (pct >= 15) return 1;
  if (pct >= 8) return 0.82;
  if (pct >= 3) return 0.64;
  return 0.46;
}

export default function PositionsTreemap({ positions, currency, na }: { positions: TreemapPosition[]; currency: string; na: string }) {
  const [selected, setSelected] = useState<string | null>(null);

  // QA pass (2026-12-09): squarify drops any item whose sizing `value` is
  // exactly 0 — a real, held position can round to 0.00% at 2 decimals
  // (e.g. a true weight of 0.001% in a large, many-position portfolio)
  // and would otherwise silently vanish from the treemap while still
  // appearing in the List view, breaking Fase 3B's "exactly the same
  // data" requirement. A tiny display-only floor guarantees every
  // position gets a (sliver of a) block; the LABEL always reads the
  // real, unfloored weight_pct via `pos` below, never the floored value.
  const rects = useMemo(
    () => squarify(positions.map((p) => ({ id: p.ticker, value: Math.max(p.weight_pct, 0.01) })), VB_W, VB_H),
    [positions]
  );
  const byTicker = useMemo(() => new Map(positions.map((p) => [p.ticker, p])), [positions]);
  const selectedPos = selected ? byTicker.get(selected) ?? null : null;

  if (rects.length === 0) return null;

  return (
    <div>
      <div className="w-full rounded-xl overflow-hidden" style={{ height: 420 }}>
      <svg viewBox={`0 0 ${VB_W} ${VB_H}`} width="100%" height="100%" preserveAspectRatio="none">
        {rects.map((r) => {
          const pos = byTicker.get(r.id);
          if (!pos) return null;
          const isSel = selected === r.id;
          // Only label a block when there's real room — never a label
          // crammed/overflowing a tiny rectangle (brief's own rule for
          // this exact case).
          const canShowTicker = r.w > 46 && r.h > 26;
          const canShowPct = r.w > 60 && r.h > 42;
          return (
            <g key={r.id} onClick={() => setSelected(isSel ? null : r.id)} style={{ cursor: "pointer" }}>
              <rect
                x={r.x + 1} y={r.y + 1} width={Math.max(0, r.w - 2)} height={Math.max(0, r.h - 2)}
                fill={ACCENT} opacity={shadeForWeight(pos.weight_pct)}
                stroke={isSel ? "var(--text)" : "var(--bg)"} strokeWidth={isSel ? 2 : 1.5}
                rx={3}
              />
              {canShowTicker && (
                <text x={r.x + 8} y={r.y + 18} fontSize={13} fontWeight={800} fill="#04140c">
                  {r.id}
                </text>
              )}
              {canShowPct && (
                <text x={r.x + 8} y={r.y + 34} fontSize={11} fontWeight={600} fill="#04140c" opacity={0.85}>
                  {fmtPct(pos.weight_pct, na)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      </div>

      {selectedPos && (
        <div className="mt-3 flex items-center gap-3 rounded-xl p-3" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
          <StockAvatar ticker={selectedPos.ticker} size="md" />
          <div className="min-w-0 flex-1">
            <p className="font-bold truncate" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>{selectedPos.name || selectedPos.ticker}</p>
            <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{selectedPos.ticker}</p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-bold tabular-nums" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>{fmtPct(selectedPos.weight_pct, na)}</p>
            <p className="tabular-nums" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{fmtMoney(selectedPos.market_value, currency, na)}</p>
          </div>
        </div>
      )}
    </div>
  );
}
