"use client";

// Nuvos Plus — Correlation Intelligence, Módulo 03 ("Observa cómo se
// mueven"). Dispersión + línea de tendencia sobre datos 100% sintéticos,
// generados de forma determinística (mismo seed en cada render) y
// rotulados como ilustrativos en todo momento — nunca se presentan como
// datos reales de ningún activo. El coeficiente mostrado se calcula sobre
// los puntos realmente dibujados (nunca un número inventado aparte del
// gráfico).
import { useMemo, useState } from "react";

type Scenario = "positive" | "none" | "negative";

const SCENARIOS: { key: Scenario; label: string; seed: number; slope: number; noise: number }[] = [
  { key: "positive", label: "Correlación positiva", seed: 7, slope: 0.85, noise: 0.18 },
  { key: "none", label: "Correlación prácticamente nula", seed: 13, slope: 0, noise: 1.0 },
  { key: "negative", label: "Correlación negativa", seed: 21, slope: -0.85, noise: 0.18 },
];

function mulberry32(seed: number) {
  let a = seed;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generatePoints(seed: number, slope: number, noise: number, n = 36): { x: number; y: number }[] {
  const rand = mulberry32(seed);
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i < n; i++) {
    const x = rand() * 2 - 1;
    const y = slope * x + (rand() * 2 - 1) * noise;
    points.push({ x, y });
  }
  return points;
}

function pearson(points: { x: number; y: number }[]): number {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    dx += (p.x - mx) ** 2;
    dy += (p.y - my) ** 2;
  }
  const denom = Math.sqrt(dx * dy);
  return denom === 0 ? 0 : num / denom;
}

function linearFit(points: { x: number; y: number }[]): { m: number; b: number } {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let num = 0, den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  const m = den === 0 ? 0 : num / den;
  return { m, b: my - m * mx };
}

export default function CorrelationScatterModule({ colors }: { colors: { text: string; sub: string; muted: string; dim: string; surface: string; surface2: string; border: string; accent: string; accentLight: string; down: string; bg: string } }) {
  const [scenario, setScenario] = useState<Scenario>("positive");
  const cfg = SCENARIOS.find((s) => s.key === scenario)!;
  const points = useMemo(() => generatePoints(cfg.seed, cfg.slope, cfg.noise), [cfg.seed, cfg.slope, cfg.noise]);
  const r = useMemo(() => pearson(points), [points]);
  const fit = useMemo(() => linearFit(points), [points]);

  const size = 320;
  const pad = 24;
  const scale = (v: number) => pad + ((v + 1.4) / 2.8) * (size - 2 * pad);
  const dotColor = r > 0.1 ? colors.accent : r < -0.1 ? colors.down : colors.muted;

  const x1 = -1.4, x2 = 1.4;
  const y1 = fit.m * x1 + fit.b;
  const y2 = fit.m * x2 + fit.b;

  const explanation: Record<Scenario, string> = {
    positive: "Cuando uno sube, el otro tiende a subir también — y cuando cae, el otro tiende a caer en la misma medida. Los puntos se agrupan cerca de una línea ascendente.",
    none: "No hay un patrón claro entre los movimientos de ambos: conocer uno no ayuda a predecir el otro. Los puntos están dispersos sin una dirección definida.",
    negative: "Cuando uno sube, el otro tiende a bajar, y viceversa. Los puntos se agrupan cerca de una línea descendente.",
  };

  return (
    <div>
      <h3 className="text-[20px] font-black mb-1.5 tracking-tight" style={{ color: colors.text }}>
        Observa cómo se mueven
      </h3>
      <p className="text-[11px] font-bold uppercase tracking-wide mb-4" style={{ color: colors.muted }}>
        Datos ilustrativos — no corresponden a ningún activo real
      </p>

      <div className="flex gap-2 mb-4">
        {SCENARIOS.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => setScenario(s.key)}
            className="px-3 py-1.5 rounded-lg text-[11.5px] font-bold"
            style={{
              background: scenario === s.key ? colors.accent : colors.surface,
              color: scenario === s.key ? colors.bg : colors.sub,
              border: `1px solid ${scenario === s.key ? colors.accent : colors.border}`,
            }}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="rounded-xl p-4" style={{ background: colors.surface, border: `1px solid ${colors.border}` }}>
        <svg viewBox={`0 0 ${size} ${size * 0.7}`} width="100%" height="auto" role="img" aria-label={`Dispersión ilustrativa: ${cfg.label}`}>
          <line x1={pad} y1={size * 0.35} x2={size - pad} y2={size * 0.35} stroke={colors.border} strokeWidth={1} />
          <line x1={size / 2} y1={8} x2={size / 2} y2={size * 0.7 - 8} stroke={colors.border} strokeWidth={1} />
          <line
            x1={scale(x1)} y1={size * 0.35 - y1 * (size * 0.3)}
            x2={scale(x2)} y2={size * 0.35 - y2 * (size * 0.3)}
            stroke={dotColor} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.85}
          />
          {points.map((p, i) => (
            <circle key={i} cx={scale(p.x)} cy={size * 0.35 - p.y * (size * 0.3)} r={3.5} fill={dotColor} opacity={0.85} />
          ))}
        </svg>
        <p className="text-[12px] font-bold mt-2" style={{ color: dotColor }}>
          Correlación del ejemplo: {r > 0 ? "+" : ""}{r.toFixed(2)}
        </p>
        <p className="text-[12px] leading-relaxed mt-1.5" style={{ color: colors.sub }}>{explanation[scenario]}</p>
      </div>

      <p className="text-[10.5px] leading-relaxed mt-3" style={{ color: colors.dim }}>
        Esto es una ilustración de cómo se ve cada tipo de relación, no una predicción ni una afirmación de causalidad: que dos cosas se muevan juntas no significa que una cause la otra.
      </p>
    </div>
  );
}
