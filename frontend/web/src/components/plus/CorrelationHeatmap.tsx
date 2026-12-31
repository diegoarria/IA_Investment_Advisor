"use client";

// Nuvos Plus — matriz de correlación (Portfolio X-Ray). Heatmap NxN,
// encoding secuencial de una sola gama (verde institucional), con tooltip
// por celda mostrando el par exacto + valor — nunca solo color (dataviz:
// "identity never by color alone"). Ver docs/
// NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md para la definición de cada
// métrica que esta matriz visualiza.
import { useState } from "react";
import { PLUS_SEQUENTIAL_GREEN } from "@/lib/plusTheme";

function colorFor(value: number): string {
  // value in [-1, 1] → mapeado a los 7 pasos de la rampa secuencial.
  // Para correlaciones negativas (poco frecuentes entre activos de una
  // misma cartera) se usa el primer escalón, el más cercano a la
  // superficie — no hay rampa divergente separada en este prototipo.
  const clamped = Math.max(-1, Math.min(1, value));
  const idx = Math.round(((clamped + 1) / 2) * (PLUS_SEQUENTIAL_GREEN.length - 1));
  return PLUS_SEQUENTIAL_GREEN[idx];
}

export default function CorrelationHeatmap({
  tickers, matrix,
}: {
  tickers: string[];
  matrix: number[][]; // matrix[i][j] = correlación entre tickers[i] y tickers[j]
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
              const value = matrix[i][j];
              const isHover = hover?.i === i && hover?.j === j;
              return (
                <div
                  key={colTicker}
                  onMouseEnter={() => setHover({ i, j })}
                  onMouseLeave={() => setHover(null)}
                  className="flex items-center justify-center relative shrink-0"
                  style={{
                    width: cell, height: cell,
                    background: i === j ? "var(--border)" : colorFor(value),
                    border: "2px solid var(--bg)",
                    cursor: "default",
                  }}
                >
                  <span className="text-[10.5px] font-bold" style={{ color: i === j ? "var(--muted)" : "#06120d" }}>
                    {i === j ? "—" : value.toFixed(2)}
                  </span>
                  {isHover && i !== j && (
                    <div
                      className="absolute z-10 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap"
                      style={{
                        bottom: "calc(100% + 6px)", left: "50%", transform: "translateX(-50%)",
                        background: "var(--card)", border: "1px solid var(--border-s)", color: "var(--text)",
                        boxShadow: "var(--shadow-md)",
                      }}
                    >
                      {rowTicker} ↔ {colTicker}: {value.toFixed(2)}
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
