"use client";

// Nuvos Plus — histograma de distribución de retornos mensuales, un activo
// por gráfico (se usa en small-multiples). Binning fijo sobre los datos que
// recibe — nunca simula ni rellena huecos para que "se vea bien" (dataviz:
// "plot the data you have"). Interactivo: pasar el mouse sobre una barra
// muestra el intervalo exacto, cuántos meses caen ahí y qué % del total
// representan (Diego, brief UX/financiero 2026-12-31, §2.D).
import { useState } from "react";

export default function ReturnHistogram({
  label, color, monthlyReturnsPct, w = 220, h = 110,
}: {
  label: string;
  color: string;
  monthlyReturnsPct: number[];
  w?: number;
  h?: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (monthlyReturnsPct.length < 2) {
    return (
      <div className="flex items-center justify-center text-[11px]" style={{ width: w, height: h, color: "var(--muted)" }}>
        Historia insuficiente
      </div>
    );
  }
  const min = Math.min(...monthlyReturnsPct);
  const max = Math.max(...monthlyReturnsPct);
  const binCount = 9;
  const binWidth = (max - min || 1) / binCount;
  const bins = new Array(binCount).fill(0);
  monthlyReturnsPct.forEach((r) => {
    const idx = Math.min(binCount - 1, Math.floor((r - min) / binWidth));
    bins[Math.max(0, idx)] += 1;
  });
  const maxCount = Math.max(...bins);
  const total = monthlyReturnsPct.length;
  const padBottom = 16;
  const plotH = h - padBottom;
  const barW = w / binCount;

  return (
    <div>
      <p className="text-[11px] font-bold mb-1" style={{ color: "var(--text)" }}>{label}</p>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-auto" style={{ overflow: "visible" }}>
        <line x1={0} x2={w} y1={plotH} y2={plotH} stroke="var(--border)" strokeWidth={1} />
        {bins.map((count, i) => {
          const barH = maxCount > 0 ? (count / maxCount) * (plotH - 6) : 0;
          const x = i * barW;
          const zeroInBin = min + i * binWidth <= 0 && 0 < min + (i + 1) * binWidth;
          const isHover = hoverIdx === i;
          return (
            <g key={i}>
              <rect
                x={x} y={0}
                width={barW} height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
                onMouseLeave={() => setHoverIdx((v) => (v === i ? null : v))}
                style={{ cursor: "default" }}
              />
              <rect
                x={x + 1.5} y={plotH - barH}
                width={Math.max(barW - 3, 1)} height={barH}
                rx={2}
                fill={zeroInBin ? color : `${color}99`}
                stroke={isHover ? color : "none"}
                strokeWidth={isHover ? 1.5 : 0}
                style={{ pointerEvents: "none" }}
              />
              {isHover && count > 0 && (
                <g style={{ pointerEvents: "none" }}>
                  <rect
                    x={Math.min(Math.max(x - 20, 0), w - 100)} y={Math.max(plotH - barH - 26, 0)}
                    width={100} height={20} rx={5}
                    fill="var(--card)" stroke="var(--border-s)" strokeWidth={1}
                  />
                  <text
                    x={Math.min(Math.max(x - 20, 0), w - 100) + 50} y={Math.max(plotH - barH - 26, 0) + 13}
                    fontSize="8.5" fontWeight={700} textAnchor="middle" fill="var(--text)"
                  >
                    {(min + i * binWidth).toFixed(1)}% a {(min + (i + 1) * binWidth).toFixed(1)}% · {count} ({((count / total) * 100).toFixed(0)}%)
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>
      <div className="flex justify-between text-[9px] mt-0.5" style={{ color: "var(--dim)" }}>
        <span>{min.toFixed(1)}%</span>
        <span>Retorno mensual</span>
        <span>{max.toFixed(1)}%</span>
      </div>
    </div>
  );
}
