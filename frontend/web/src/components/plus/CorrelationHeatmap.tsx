"use client";

// Nuvos Plus — matriz de correlación (Portfolio X-Ray). Heatmap NxN con
// escala DIVERGING (rojo negativo → gris neutro en 0 → verde positivo,
// 2027-01-01: el ramp secuencial de un solo hue no distinguía "muy
// negativo" de "poco positivo" — ambos caían en tonos oscuros similares;
// ahora cada signo tiene su propia rampa, con magnitud por intensidad),
// con tooltip por celda mostrando el par exacto + valor — nunca solo
// color (dataviz: "identity never by color alone"). Ver docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md para la definición de cada
// métrica que esta matriz visualiza. Celdas `null` (diagonal, o un par sin
// suficientes meses en común) se muestran como "s/d", nunca como 0 — cero
// sería una afirmación falsa de "sin relación".
import { useState } from "react";
import { PLUS_SEQUENTIAL_GREEN, PLUS_SEQUENTIAL_RED } from "@/lib/plusTheme";
import StockAvatar from "@/components/StockAvatar";

export function colorFor(value: number): string {
  const clamped = Math.max(-1, Math.min(1, value));
  if (clamped === 0) return "var(--border)";
  const ramp = clamped > 0 ? PLUS_SEQUENTIAL_GREEN : PLUS_SEQUENTIAL_RED;
  const idx = Math.round(Math.abs(clamped) * (ramp.length - 1));
  return ramp[idx];
}

export function CorrelationLegend() {
  const reversedRed = [...PLUS_SEQUENTIAL_RED].reverse();
  return (
    <div className="flex items-center gap-2 mb-3">
      <span className="text-[10px] font-semibold" style={{ color: "var(--muted)" }}>-1.0</span>
      <div
        className="flex-1 h-2.5 rounded-full"
        style={{ background: `linear-gradient(90deg, ${[...reversedRed, "var(--border)", ...PLUS_SEQUENTIAL_GREEN].join(", ")})`, maxWidth: 220 }}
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
  const labelW = 72;

  return (
    <div className="overflow-x-auto">
      <div className="relative inline-block" style={{ width: labelW + cell * tickers.length }}>
        {/* Encabezados de columna */}
        <div className="flex" style={{ marginLeft: labelW }}>
          {tickers.map((t) => (
            <div key={t} className="flex flex-col items-center gap-0.5 text-center text-[9.5px] font-bold pb-1" style={{ width: cell, color: "var(--sub)" }}>
              <StockAvatar ticker={t} px={16} />
              <span className="truncate" style={{ maxWidth: cell - 4 }}>{t}</span>
            </div>
          ))}
        </div>
        {tickers.map((rowTicker, i) => (
          <div key={rowTicker} className="flex items-center">
            <div className="flex items-center justify-end gap-1.5 text-[10px] font-bold pr-2" style={{ width: labelW, color: "var(--sub)" }}>
              <StockAvatar ticker={rowTicker} px={16} />
              <span className="truncate">{rowTicker}</span>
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
