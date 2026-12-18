"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { squarify } from "@/lib/treemapLayout";
import { ACCENT, fmtMoney, fmtPct } from "./shared";
import StockAvatar from "@/components/StockAvatar";

type TreemapPosition = { ticker: string; name: string | null; weight_pct: number; market_value: number; shares?: number };

const VB_W = 1000;
const VB_H = 560;

// Rediseño 2026-12-18: en vez de 4 escalones fijos sobre el % absoluto
// (que dejaba casi todo el treemap con el mismo tono plano en un
// portafolio diversificado, sin una posición >15%), 8 bandas de tono
// relativas a la posición MÁS GRANDE de este portafolio en particular —
// siempre hay variación tonal real, sin importar qué tan concentrado o
// diversificado esté. Sigue siendo un único hue (el verde de marca):
// nunca se introduce una paleta multicolor que pudiera leerse como
// rentabilidad o riesgo (brief §3).
const SHADE_BANDS = [0.3, 0.4, 0.5, 0.58, 0.66, 0.74, 0.85, 1];
function shadeForWeight(pct: number, maxPct: number): number {
  const ratio = maxPct > 0 ? pct / maxPct : 0;
  const idx = Math.min(SHADE_BANDS.length - 1, Math.floor(ratio * SHADE_BANDS.length));
  return SHADE_BANDS[idx];
}

type Tier = "xl" | "lg" | "md" | "sm" | "xs";
function tierFor(w: number, h: number): Tier {
  if (w > 230 && h > 130) return "xl";
  if (w > 140 && h > 90) return "lg";
  if (w > 80 && h > 46) return "md";
  if (w > 44 && h > 24) return "sm";
  return "xs";
}

export default function PositionsTreemap({ positions, currency, na }: { positions: TreemapPosition[]; currency: string; na: string }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);

  // QA pass (2026-12-09): squarify drops any item whose sizing `value` is
  // exactly 0 — a real, held position can round to 0.00% at 2 decimals
  // and would otherwise silently vanish from the treemap while still
  // appearing in the List view. A tiny display-only floor guarantees
  // every position gets a (sliver of a) block; the LABEL always reads
  // the real, unfloored weight_pct via `pos` below, never the floored
  // value.
  const rects = useMemo(
    () => squarify(positions.map((p) => ({ id: p.ticker, value: Math.max(p.weight_pct, 0.01) })), VB_W, VB_H),
    [positions]
  );
  const byTicker = useMemo(() => new Map(positions.map((p) => [p.ticker, p])), [positions]);
  const maxWeight = useMemo(() => Math.max(0.01, ...positions.map((p) => p.weight_pct)), [positions]);
  const selectedPos = selected ? byTicker.get(selected) ?? null : null;
  const hoveredPos = hovered ? byTicker.get(hovered) ?? null : null;
  const hoveredRect = hovered ? rects.find((r) => r.id === hovered) ?? null : null;

  if (rects.length === 0) return null;

  return (
    <div>
      <div className="relative w-full rounded-2xl overflow-hidden" style={{ height: 420 }}>
        <svg viewBox={`0 0 ${VB_W} ${VB_H}`} width="100%" height="100%" preserveAspectRatio="none">
          {rects.map((r) => {
            const pos = byTicker.get(r.id);
            if (!pos) return null;
            const isSel = selected === r.id;
            const tier = tierFor(r.w, r.h);
            const pad = 8;
            const logoSize = tier === "xl" ? 34 : tier === "lg" ? 26 : 0;
            return (
              <g
                key={r.id}
                onClick={() => setSelected(isSel ? null : r.id)}
                onMouseEnter={() => setHovered(r.id)}
                onMouseLeave={() => setHovered((h) => (h === r.id ? null : h))}
                style={{ cursor: "pointer" }}
              >
                <rect
                  x={r.x + 1.5} y={r.y + 1.5} width={Math.max(0, r.w - 3)} height={Math.max(0, r.h - 3)}
                  fill={ACCENT} opacity={shadeForWeight(pos.weight_pct, maxWeight)}
                  stroke={isSel ? "var(--text)" : "var(--bg)"} strokeWidth={isSel ? 2.5 : 2}
                  rx={7}
                />
                {logoSize > 0 && (
                  <foreignObject x={r.x + pad} y={r.y + pad} width={logoSize} height={logoSize}>
                    <div style={{ width: logoSize, height: logoSize }}>
                      <StockAvatar ticker={pos.ticker} px={logoSize} />
                    </div>
                  </foreignObject>
                )}
                {tier !== "xs" && (
                  <text
                    x={r.x + pad} y={r.y + (logoSize > 0 ? pad + logoSize + 16 : pad + 12)}
                    fontSize={tier === "xl" ? 16 : tier === "lg" ? 14 : 12} fontWeight={800} fill="#04140c"
                  >
                    {r.id}
                  </text>
                )}
                {tier === "xl" && pos.name && r.w > 260 && (
                  <text x={r.x + pad} y={r.y + (logoSize > 0 ? pad + logoSize + 34 : pad + 30)} fontSize={11.5} fontWeight={600} fill="#04140c" opacity={0.75}>
                    {pos.name.length > 28 ? `${pos.name.slice(0, 26)}…` : pos.name}
                  </text>
                )}
                {(tier === "xl" || tier === "lg" || tier === "md") && (
                  <text
                    x={r.x + pad}
                    y={r.y + r.h - 12}
                    fontSize={tier === "xl" ? 13 : 11} fontWeight={700} fill="#04140c" opacity={0.85}
                  >
                    {fmtPct(pos.weight_pct, na)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {/* Tooltip de hover — solo escritorio (puntero con mouse real);
            posicionado como % del contenedor para no depender de cómo el
            navegador reescale el viewBox (brief §3: "en móvil, adaptar la
            interacción mediante selección táctil", que ya cubre el panel
            de abajo). */}
        {hoveredPos && hoveredRect && (
          <div
            className="hidden sm:block absolute z-10 pointer-events-none rounded-xl px-3 py-2 shadow-xl"
            style={{
              left: `${((hoveredRect.x + hoveredRect.w / 2) / VB_W) * 100}%`,
              top: `${(hoveredRect.y / VB_H) * 100}%`,
              transform: "translate(-50%, -100%) translateY(-8px)",
              background: "var(--card)", border: "1px solid var(--border)", minWidth: 180,
            }}
          >
            <p className="font-bold truncate" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{hoveredPos.name || hoveredPos.ticker}</p>
            <p style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{hoveredPos.ticker}</p>
            <div className="flex items-center justify-between gap-4 mt-1">
              <span className="font-bold" style={{ color: "var(--text)", fontSize: "var(--fs-body-sm)" }}>{fmtPct(hoveredPos.weight_pct, na)}</span>
              <span style={{ color: "var(--sub)", fontSize: "var(--fs-label)" }}>{fmtMoney(hoveredPos.market_value, currency, na)}</span>
            </div>
            {typeof hoveredPos.shares === "number" && (
              <p className="mt-0.5" style={{ color: "var(--muted)", fontSize: "var(--fs-label)" }}>{hoveredPos.shares.toLocaleString()} acciones</p>
            )}
          </div>
        )}
      </div>

      {selectedPos && (
        <button
          onClick={() => router.push(`/stock/${selectedPos.ticker}`)}
          className="mt-3 flex w-full items-center gap-3 rounded-xl p-3 text-left hover:opacity-85 transition-opacity"
          style={{ background: "var(--raised)", border: "1px solid var(--border)" }}
        >
          <StockAvatar ticker={selectedPos.ticker} size="md" />
          <div className="min-w-0 flex-1">
            <p className="font-bold truncate" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>{selectedPos.name || selectedPos.ticker}</p>
            <p style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>
              {selectedPos.ticker}{typeof selectedPos.shares === "number" ? ` · ${selectedPos.shares.toLocaleString()} acciones` : ""}
            </p>
          </div>
          <div className="text-right shrink-0">
            <p className="font-bold tabular-nums" style={{ color: "var(--text)", fontSize: "var(--fs-body)" }}>{fmtPct(selectedPos.weight_pct, na)}</p>
            <p className="tabular-nums" style={{ color: "var(--sub)", fontSize: "var(--fs-body-sm)" }}>{fmtMoney(selectedPos.market_value, currency, na)}</p>
          </div>
        </button>
      )}
    </div>
  );
}
