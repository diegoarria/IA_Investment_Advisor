// Panel contextual al tocar un par en la matriz de correlación (2026-12-31,
// Diego: "quiero que el usuario pulse cualquier número y comprenda qué
// significa"). Expand-in-place, deliberadamente NO un Modal/Alert nativo
// — ver el comentario de InfoTooltip.tsx sobre el historial real de
// rechazos de App Store por apilamiento de Modal en este repo. Todo el
// contenido viene del backend (correlation.py::build_correlation_insights);
// este componente solo lo presenta.
import React from "react";
import { View, Text } from "react-native";
import type { Colors } from "../../lib/ThemeContext";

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

function Section({ title, body, colors, dim }: { title: string; body: string; colors: Colors; dim?: boolean }) {
  return (
    <View style={{ marginBottom: 8 }}>
      <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: colors.textMuted, marginBottom: 2 }}>{title}</Text>
      <Text style={{ fontSize: 11.5, lineHeight: 16, color: dim ? colors.textDim : colors.textSub }}>{body}</Text>
    </View>
  );
}

export function CorrelationPairDetails({
  insight, period, considerations, colors,
}: {
  insight: PairInsight;
  period: { start: string; end: string } | null;
  considerations: string;
  colors: Colors;
}) {
  return (
    <View style={{ backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.borderStrong, padding: 12, marginTop: -2, marginBottom: 10 }}>
      <Section
        title="Activos analizados"
        body={`${insight.a} ↔ ${insight.b} · correlación: ${insight.value !== null ? insight.value.toFixed(2) : "—"}${period ? ` · periodo: ${period.start} a ${period.end}` : ""} · ${insight.n_months} ${insight.n_months === 1 ? "mes" : "meses"} en común.`}
        colors={colors}
      />
      <Section title="¿Qué significa?" body={`${insight.label}. ${insight.explanation}`} colors={colors} />
      <Section title="¿Qué observamos?" body={insight.observation} colors={colors} />
      {insight.portfolio_impact && (
        <Section title="¿Cómo afecta a tu portafolio?" body={insight.portfolio_impact} colors={colors} />
      )}
      <Section title="Consideraciones" body={considerations} colors={colors} dim />
    </View>
  );
}
