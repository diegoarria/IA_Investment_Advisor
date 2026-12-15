"use client";

// Nuvos Plus — Fase 9: "¿Qué habría pasado si hubieras invertido?". Una
// sola curva (el valor hipotético de la inversión en el tiempo), misma
// técnica de SVG a mano que HistoryComparisonChart.tsx (ningún charting
// library nuevo) — pero simplificada a un solo trazo, verde de marca,
// con un relleno degradado debajo (el mismo patrón visual que
// src/components/ui/Sparkline.tsx ya usa para una sola serie). El
// crosshair siempre muestra la fecha y el valor REAL tal como vienen del
// backend, nunca una interpolación.
import { useRef, useState } from "react";
const GOLD = "#00e887";
import type { HistoryPoint } from "@/lib/historyChartDownsample";

const _Y_AXIS_TICK_COUNT = 4;

function buildYAxisTicks(min: number, max: number, count: number): number[] {
  if (max <= min) return [min];
  const step = (max - min) / (count - 1);
  return Array.from({ length: count }, (_, i) => min + step * i);
}

export function BuyAndHoldChart({
  series,
  height = 180,
  formatValue,
}: {
  series: HistoryPoint[];
  height?: number;
  formatValue?: (v: number) => string;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const n = series.length;
  if (n < 2) return null;

  const width = 600;
  const leftMargin = 34;
  const plotWidth = width - leftMargin;
  const values = series.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const stepX = plotWidth / (n - 1);
  const pad = 6;

  const toX = (i: number) => leftMargin + i * stepX;
  const toY = (v: number) => height - ((v - min) / range) * (height - pad * 2) - pad;

  let linePath = "";
  for (let i = 0; i < n; i++) linePath += (i === 0 ? "M " : "L ") + `${toX(i)} ${toY(series[i].value)}`;
  const areaPath = `${linePath} L ${toX(n - 1)} ${height} L ${toX(0)} ${height} Z`;

  const yTicks = buildYAxisTicks(min, max, _Y_AXIS_TICK_COUNT);

  const updateHoverFromClientX = (clientX: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const relX = ((clientX - rect.left) / rect.width) * width;
    const closest = Math.max(0, Math.min(n - 1, Math.round((relX - leftMargin) / stepX)));
    setHoverIdx(closest);
  };

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => updateHoverFromClientX(e.clientX);
  const handleTap = (e: React.MouseEvent<SVGSVGElement>) => updateHoverFromClientX(e.clientX);

  const hx = hoverIdx != null ? toX(hoverIdx) : null;
  const fmt = formatValue ?? ((v: number) => v.toFixed(2));

  return (
    <div style={{ position: "relative" }}>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        style={{ width: "100%", height, display: "block", cursor: "crosshair", overflow: "visible" }}
        onMouseMove={handleMove}
        onMouseLeave={() => setHoverIdx(null)}
        onClick={handleTap}
        role="img"
        aria-label="Valor hipotético de la inversión en el tiempo"
      >
        <defs>
          <linearGradient id="buyAndHoldFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={GOLD} stopOpacity={0.28} />
            <stop offset="100%" stopColor={GOLD} stopOpacity={0} />
          </linearGradient>
        </defs>
        {yTicks.map((tick, i) => {
          const y = toY(tick);
          return (
            <g key={i}>
              <line x1={leftMargin} y1={y} x2={width} y2={y} stroke="var(--border)" strokeWidth={1} strokeDasharray="2,3" opacity={0.6} />
              <text x={0} y={y} dy={3} fontSize={9} fill="var(--sub)">{fmt(tick)}</text>
            </g>
          );
        })}
        <path d={areaPath} fill="url(#buyAndHoldFill)" stroke="none" />
        <path d={linePath} fill="none" stroke={GOLD} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
        {hx != null && (
          <>
            <line x1={hx} y1={0} x2={hx} y2={height} stroke="var(--border)" strokeWidth={1} />
            <circle cx={hx} cy={toY(series[hoverIdx!].value)} r={3.5} fill={GOLD} stroke="var(--card)" strokeWidth={1.5} />
          </>
        )}
      </svg>
      {hoverIdx != null && (
        <div
          style={{
            position: "absolute", top: -6, left: `${(hx! / width) * 100}%`, transform: "translate(-50%, -100%)",
            background: "var(--card)", border: "1px solid var(--border)", borderRadius: 8, padding: "5px 9px",
            fontSize: 11, whiteSpace: "nowrap", color: "var(--text)", pointerEvents: "none", zIndex: 10,
          }}
        >
          <div style={{ color: "var(--sub)" }}>{series[hoverIdx].date}</div>
          <div><span style={{ color: GOLD }}>●</span> {fmt(series[hoverIdx].value)}</div>
        </div>
      )}
    </div>
  );
}
