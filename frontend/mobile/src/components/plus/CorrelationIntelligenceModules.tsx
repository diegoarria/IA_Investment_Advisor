// Nuvos Plus — "Correlation Intelligence" (2026-12-31), módulos 01, 02 y 04.
// Paleta reutilizada de Nuvos Radar (RADAR_DARK en
// src/components/subvaluadas/design/radarTheme.ts) — fondo #020c06, verde
// de marca #16A34A, ya validada pixel por pixel contra la imagen de
// referencia de Diego. Todos los números vienen del backend
// (correlation.py::build_reference_scale/build_correlation_insights); este
// archivo solo los presenta.
import React, { useEffect, useState } from "react";
import { View, Text, TouchableOpacity } from "react-native";

export type ReferenceScaleRow = {
  value: number;
  bucket: string;
  label: string;
  explanation: string;
  diversification_implication: string;
};

export type PairInsight = {
  a: string;
  b: string;
  value: number | null;
  n_months: number;
  label: string;
  explanation: string;
  observation: string;
  portfolio_impact: string | null;
};

export const CI = {
  bg: "#020c06",
  surface: "#0A2213",
  surface2: "#0D2817",
  border: "rgba(22,163,74,0.16)",
  borderStrong: "rgba(22,163,74,0.32)",
  text: "#F3F7F4",
  sub: "#9CB3A3",
  muted: "#5E7868",
  dim: "#3A4A40",
  down: "#F87171",
  accent: "#16A34A",
  accentLight: "#4ADE80",
};

function colorForValue(v: number): string {
  if (v > 0) return CI.accent;
  if (v < 0) return CI.down;
  return CI.muted;
}

export function ScaleModule({ scale }: { scale: ReferenceScaleRow[] }) {
  const [selected, setSelected] = useState<number>(scale[Math.floor(scale.length / 2)]?.value ?? 0);
  const row = scale.find((r) => r.value === selected) ?? scale[0];

  return (
    <View>
      <Text style={{ fontSize: 18, fontFamily: "DMSans_800ExtraBold", color: CI.text, marginBottom: 6 }}>
        Entiende cómo se relacionan tus inversiones
      </Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 18 }}>
        La correlación mide, en una escala de -1.00 a +1.00, qué tan parecido se han movido dos activos. Toca cualquier punto para ver su interpretación.
      </Text>

      <View style={{ height: 10, borderRadius: 5, backgroundColor: CI.surface2, marginBottom: 10, overflow: "visible" }}>
        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, borderRadius: 5, backgroundColor: CI.dim }} />
        <View style={{ flexDirection: "row", justifyContent: "space-between", position: "absolute", left: -2, right: -2, top: -5 }}>
          {scale.map((r) => {
            const isSelected = r.value === selected;
            return (
              <TouchableOpacity key={r.value} onPress={() => setSelected(r.value)} hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}>
                <View style={{
                  width: isSelected ? 20 : 14, height: isSelected ? 20 : 14, borderRadius: 10,
                  backgroundColor: CI.bg, borderWidth: 2, borderColor: isSelected ? CI.accentLight : colorForValue(r.value),
                }} />
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 20 }}>
        {scale.map((r) => (
          <Text key={r.value} style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", color: r.value === selected ? CI.accentLight : CI.muted }}>
            {r.value > 0 ? "+" : ""}{r.value.toFixed(2)}
          </Text>
        ))}
      </View>

      {row && (
        <View style={{ borderRadius: 12, borderWidth: 1, borderColor: CI.border, backgroundColor: CI.surface, padding: 14 }}>
          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colorForValue(row.value), marginBottom: 6 }}>{row.label}</Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 8 }}>{row.explanation}</Text>
          <Text style={{ fontSize: 11, lineHeight: 16, color: CI.dim }}>{row.diversification_implication}</Text>
        </View>
      )}
    </View>
  );
}

export function InterpretModule({ scale }: { scale: ReferenceScaleRow[] }) {
  const [selected, setSelected] = useState<number>(scale[0]?.value ?? 0);
  const row = scale.find((r) => r.value === selected) ?? scale[0];

  return (
    <View>
      <Text style={{ fontSize: 18, fontFamily: "DMSans_800ExtraBold", color: CI.text, marginBottom: 6 }}>Interpreta los números</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 14 }}>
        Estos rangos son orientativos, no categorías estadísticas universales.
      </Text>

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
        {scale.map((r) => {
          const isSelected = r.value === selected;
          return (
            <TouchableOpacity
              key={r.value}
              onPress={() => setSelected(r.value)}
              style={{
                paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10,
                backgroundColor: isSelected ? colorForValue(r.value) : CI.surface,
                borderWidth: 1, borderColor: isSelected ? colorForValue(r.value) : CI.border,
              }}
            >
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: isSelected ? CI.bg : colorForValue(r.value) }}>
                {r.value > 0 ? "+" : ""}{r.value.toFixed(2)}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {row && (
        <View style={{ borderRadius: 12, borderWidth: 1, borderColor: CI.border, backgroundColor: CI.surface, padding: 14 }}>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: CI.muted, marginBottom: 4 }}>Clasificación</Text>
          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colorForValue(row.value), marginBottom: 10 }}>{row.label}</Text>
          <View style={{ height: 8, borderRadius: 4, backgroundColor: CI.surface2, marginBottom: 10, flexDirection: "row", justifyContent: row.value < 0 ? "flex-end" : "flex-start" }}>
            <View style={{ width: `${Math.abs(row.value) * 50}%`, height: "100%", borderRadius: 4, backgroundColor: colorForValue(row.value), marginLeft: row.value >= 0 ? "50%" : 0 }} />
          </View>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: CI.muted, marginBottom: 4 }}>Descripción</Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 10 }}>{row.explanation}</Text>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: CI.muted, marginBottom: 4 }}>Implicación para la diversificación</Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: CI.dim }}>{row.diversification_implication}</Text>
        </View>
      )}
    </View>
  );
}

export function PortfolioModule({
  pairs, initialPairKey, period,
}: {
  pairs: PairInsight[];
  initialPairKey: string | null;
  period: { start: string; end: string } | null;
}) {
  const hasReal = pairs.length > 0;
  const [selectedKey, setSelectedKey] = useState<string | null>(initialPairKey ?? (pairs[0] ? `${pairs[0].a}-${pairs[0].b}` : null));
  useEffect(() => {
    if (initialPairKey) setSelectedKey(initialPairKey);
  }, [initialPairKey]);
  const selected = pairs.find((p) => `${p.a}-${p.b}` === selectedKey) ?? pairs[0] ?? null;

  return (
    <View>
      <Text style={{ fontSize: 18, fontFamily: "DMSans_800ExtraBold", color: CI.text, marginBottom: 6 }}>¿Qué significa para tu portafolio?</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 14 }}>
        Una correlación alta no implica necesariamente pérdidas conjuntas, ni una baja garantiza protección — y correlación no es lo mismo que contribución al riesgo.
      </Text>

      {hasReal && pairs.length > 1 && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {pairs.map((p) => {
            const key = `${p.a}-${p.b}`;
            const isSelected = key === selectedKey;
            return (
              <TouchableOpacity
                key={key}
                onPress={() => setSelectedKey(key)}
                style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: isSelected ? CI.accent : CI.surface, borderWidth: 1, borderColor: isSelected ? CI.accent : CI.border }}
              >
                <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: isSelected ? CI.bg : CI.sub }}>{p.a} ↔ {p.b}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {hasReal && selected ? (
        <View style={{ borderRadius: 12, borderWidth: 1, borderColor: CI.border, backgroundColor: CI.surface, padding: 14 }}>
          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: CI.accentLight, marginBottom: 6 }}>
            {selected.a} ↔ {selected.b}: {selected.value !== null ? `${selected.value > 0 ? "+" : ""}${selected.value.toFixed(2)}` : "—"}
          </Text>
          {period && (
            <Text style={{ fontSize: 10.5, color: CI.muted, marginBottom: 8 }}>
              Periodo analizado: {period.start} a {period.end} · {selected.n_months} meses en común.
            </Text>
          )}
          <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 8 }}>{selected.observation}</Text>
          {selected.portfolio_impact ? (
            <Text style={{ fontSize: 12, lineHeight: 17, fontFamily: "DMSans_700Bold", color: CI.accentLight }}>{selected.portfolio_impact}</Text>
          ) : (
            <Text style={{ fontSize: 11, lineHeight: 16, color: CI.dim }}>No hay suficientes datos de ponderación para contextualizar este par en tu portafolio.</Text>
          )}
        </View>
      ) : (
        <View style={{ borderRadius: 12, borderWidth: 1, borderColor: CI.border, backgroundColor: CI.surface, padding: 14 }}>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: CI.muted, marginBottom: 6 }}>Ejemplo ilustrativo (no es tu portafolio real)</Text>
          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: CI.accentLight, marginBottom: 6 }}>ACTIVO A ↔ ACTIVO B: +0.80</Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: CI.sub, marginBottom: 8 }}>
            ACTIVO A representa 20% de un portafolio y ACTIVO B representa 35% (juntos, 55%). Con una correlación de +0.80, parte de esa exposición podría comportarse de manera similar durante determinados periodos — sin que esto implique necesariamente una pérdida conjunta.
          </Text>
          <Text style={{ fontSize: 11, lineHeight: 16, color: CI.dim }}>
            Agrega al menos 2 posiciones verificables a tu portafolio para ver este análisis con tus propios datos.
          </Text>
        </View>
      )}
    </View>
  );
}
