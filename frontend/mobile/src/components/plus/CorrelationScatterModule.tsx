// Nuvos Plus — Correlation Intelligence, Módulo 03 ("Observa cómo se
// mueven"), mobile. Mismos datos sintéticos deterministas que la versión
// web (mismo seed/slope/noise) — siempre rotulados como ilustrativos,
// nunca datos reales de ningún activo. El coeficiente mostrado se calcula
// sobre los puntos realmente dibujados.
import React, { useMemo, useState } from "react";
import { View, Text, TouchableOpacity, useWindowDimensions } from "react-native";
import Svg, { Line, Circle } from "react-native-svg";
import { CI } from "./CorrelationIntelligenceModules";

type Scenario = "positive" | "none" | "negative";

const SCENARIOS: { key: Scenario; label: string; seed: number; slope: number; noise: number }[] = [
  { key: "positive", label: "Positiva", seed: 7, slope: 0.85, noise: 0.18 },
  { key: "none", label: "Prácticamente nula", seed: 13, slope: 0, noise: 1.0 },
  { key: "negative", label: "Negativa", seed: 21, slope: -0.85, noise: 0.18 },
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

function generatePoints(seed: number, slope: number, noise: number, n = 32): { x: number; y: number }[] {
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

const EXPLANATION: Record<Scenario, string> = {
  positive: "Cuando uno sube, el otro tiende a subir también — y cuando cae, el otro tiende a caer en la misma medida.",
  none: "No hay un patrón claro entre los movimientos de ambos: conocer uno no ayuda a predecir el otro.",
  negative: "Cuando uno sube, el otro tiende a bajar, y viceversa.",
};

export default function CorrelationScatterModule() {
  const { width } = useWindowDimensions();
  const [scenario, setScenario] = useState<Scenario>("positive");
  const cfg = SCENARIOS.find((s) => s.key === scenario)!;
  const points = useMemo(() => generatePoints(cfg.seed, cfg.slope, cfg.noise), [cfg.seed, cfg.slope, cfg.noise]);
  const r = useMemo(() => pearson(points), [points]);
  const fit = useMemo(() => linearFit(points), [points]);

  const size = Math.min(width - 48, 320);
  const height = size * 0.75;
  const scaleX = (v: number) => ((v + 1.4) / 2.8) * size;
  const dotColor = r > 0.1 ? CI.accent : r < -0.1 ? CI.down : CI.muted;

  const x1 = -1.4, x2 = 1.4;
  const y1 = fit.m * x1 + fit.b;
  const y2 = fit.m * x2 + fit.b;

  return (
    <View>
      <Text style={{ fontSize: 18, fontFamily: "DMSans_800ExtraBold", color: CI.text, marginBottom: 4 }}>Observa cómo se mueven</Text>
      <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: CI.muted, marginBottom: 14 }}>
        Datos ilustrativos — no corresponden a ningún activo real
      </Text>

      <View style={{ flexDirection: "row", gap: 8, marginBottom: 14 }}>
        {SCENARIOS.map((s) => {
          const isSelected = s.key === scenario;
          return (
            <TouchableOpacity
              key={s.key}
              onPress={() => setScenario(s.key)}
              style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, backgroundColor: isSelected ? CI.accent : CI.surface, borderWidth: 1, borderColor: isSelected ? CI.accent : CI.border }}
            >
              <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: isSelected ? CI.bg : CI.sub }}>{s.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <View style={{ borderRadius: 12, borderWidth: 1, borderColor: CI.border, backgroundColor: CI.surface, padding: 14, alignItems: "center" }}>
        <Svg width={size} height={height}>
          <Line x1={0} y1={height * 0.5} x2={size} y2={height * 0.5} stroke={CI.border} strokeWidth={1} />
          <Line x1={size / 2} y1={0} x2={size / 2} y2={height} stroke={CI.border} strokeWidth={1} />
          <Line
            x1={scaleX(x1)} y1={height * 0.5 - y1 * (height * 0.4)}
            x2={scaleX(x2)} y2={height * 0.5 - y2 * (height * 0.4)}
            stroke={dotColor} strokeWidth={1.5} strokeDasharray="4 3" opacity={0.85}
          />
          {points.map((p, i) => (
            <Circle key={i} cx={scaleX(p.x)} cy={height * 0.5 - p.y * (height * 0.4)} r={3.2} fill={dotColor} opacity={0.85} />
          ))}
        </Svg>
        <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: dotColor, marginTop: 8 }}>
          Correlación del ejemplo: {r > 0 ? "+" : ""}{r.toFixed(2)}
        </Text>
        <Text style={{ fontSize: 11.5, lineHeight: 16, color: CI.sub, marginTop: 6, textAlign: "center" }}>{EXPLANATION[scenario]}</Text>
      </View>

      <Text style={{ fontSize: 10.5, lineHeight: 15, color: CI.dim, marginTop: 10 }}>
        Esto es una ilustración de cómo se ve cada tipo de relación, no una predicción ni una afirmación de causalidad.
      </Text>
    </View>
  );
}
