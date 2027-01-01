"use client";

// Nuvos Plus — matriz de correlación (Portfolio X-Ray). Heatmap NxN,
// encoding secuencial de una sola gama (verde institucional), con tooltip
// por celda mostrando el par exacto + valor — nunca solo color (dataviz:
// "identity never by color alone"). Ver docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md para la definición de cada
// métrica que esta matriz visualiza. Celdas `null` (diagonal, o un par sin
// suficientes meses en común) se muestran como "s/d", nunca como 0 — cero
// sería una afirmación falsa de "sin relación".
import { useState } from "react";
import { PLUS_SEQUENTIAL_GREEN } from "@/lib/plusTheme";

export function colorFor(value: number): string {
  // value in [-1, 1] → mapeado a los 7 pasos de la rampa secuencial.
  const clamped = Math.max(-1, Math.min(1, value));
  const idx = Math.round(((clamped + 1) / 2) * (PLUS_SEQUENTIAL_GREEN.length - 1));
  return PLUS_SEQUENTIAL_GREEN[idx];
}

export function CorrelationLegend() {
  return (
    <div className="flex items-center gap-2 mb-3">
      <span className="text-[10px] font-semibold" style={{ color: "var(--muted)" }}>-1.0</span>
      <div
        className="flex-1 h-2.5 rounded-full"
        style={{ background: `linear-gradient(90deg, ${PLUS_SEQUENTIAL_GREEN.join(", ")})`, maxWidth: 180 }}
      />
      <span className="text-[10px] font-semibold" style={{ color: "var(--muted)" }}>+1.0</span>
    </div>
  );
}

export default function CorrelationHeatmap({
  tickers, matrix, onCellClick, selected,
}: {
  tickers: string[];
  matrix: (number | null)[][]; // matrix[i][j] = correlación entre tickers[i] y tickers[j]; null = sin dato
  onCellClick?: (a: string, b: string) => void;
  selected?: { a: string; b: string } | null;
}) {
  const [hover, setHover] = useState<{ i: number; j: number } | null>(null);
  const cell = 44;
  const labelW = 56;

  return (
    <div className="overflow-x-auto">
      <div className="relative inline-block" style={{ width: labelW + cell * tickers.length }}>
        {/* Encabezados de columna */}
        <div className="flex" style={{ marginLeft: labelW }}>
          {tickers.map((t) => (
            <div key={t} className="text-center text-[10px] font-bold pb-1" style={{ width: cell, color: "var(--sub)" }}>
              {t}
            </div>
          ))}
        </div>
        {tickers.map((rowTicker, i) => (
          <div key={rowTicker} className="flex items-center">
            <div className="text-[10px] font-bold text-right pr-2" style={{ width: labelW, color: "var(--sub)" }}>
              {rowTicker}
            </div>
            {tickers.map((colTicker, j) => {
              const value = matrix[i]?.[j] ?? null;
              const isDiagonal = i === j;
              const isHover = hover?.i === i && hover?.j === j;
              const isSelected = !isDiagonal && !!selected && ((selected.a === rowTicker && selected.b === colTicker) || (selected.a === colTicker && selected.b === rowTicker));
              return (
                <div
                  key={colTicker}
                  onMouseEnter={() => setHover({ i, j })}
                  onMouseLeave={() => setHover(null)}
                  onClick={() => !isDiagonal && onCellClick?.(rowTicker, colTicker)}
                  role={!isDiagonal && onCellClick ? "button" : undefined}
                  tabIndex={!isDiagonal && onCellClick ? 0 : undefined}
                  className="flex items-center justify-center relative shrink-0"
                  style={{
                    width: cell, height: cell,
                    background: isDiagonal ? "var(--border)" : value !== null ? colorFor(value) : "var(--raised)",
                    border: isSelected ? "2px solid var(--text)" : "2px solid var(--bg)",
                    cursor: !isDiagonal && onCellClick ? "pointer" : "default",
                  }}
                >
                  <span className="text-[10.5px] font-bold" style={{ color: isDiagonal || value === null ? "var(--muted)" : "#06120d" }}>
                    {isDiagonal ? "—" : value !== null ? value.toFixed(2) : "s/d"}
                  </span>
                  {isHover && !isDiagonal && (
                    <div
                      className="absolute z-10 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap"
                      style={{
                        bottom: "calc(100% + 6px)", left: "50%", transform: "translateX(-50%)",
                        background: "var(--card)", border: "1px solid var(--border-s)", color: "var(--text)",
                        boxShadow: "var(--shadow-md)",
                      }}
                    >
                      {rowTicker} ↔ {colTicker}: {value !== null ? value.toFixed(2) : "sin datos suficientes"}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
