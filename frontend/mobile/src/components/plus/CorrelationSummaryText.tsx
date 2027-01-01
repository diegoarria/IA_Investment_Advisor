// Resumen educativo de la matriz completa (2026-12-31, Diego: sección 4 —
// "no utilizar únicamente el promedio para calificar la diversificación").
// Todos los números vienen de correlation.py::summarize_correlation_matrix.
import React from "react";
import { View, Text } from "react-native";
import type { Colors } from "../../lib/ThemeContext";

export type CorrelationSummaryData = {
  average: number;
  analyzed_pairs: number;
  total_pairs: number;
  coverage_pct: number;
  highest_pair: { a: string; b: string; value: number };
  lowest_pair: { a: string; b: string; value: number };
  negative_pairs: { a: string; b: string; value: number }[];
};

export function CorrelationSummaryText({
  summary, topWeightPct, colors,
}: {
  summary: CorrelationSummaryData;
  topWeightPct: number | null;
  colors: Colors;
}) {
  return (
    <View style={{ marginTop: 4, marginBottom: 10, gap: 4 }}>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textSub }}>
        Se analizaron {summary.analyzed_pairs} de {summary.total_pairs} pares posibles ({summary.coverage_pct.toFixed(0)}% de cobertura), con un promedio de {summary.average.toFixed(2)}.
      </Text>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textSub }}>
        El par más correlacionado es {summary.highest_pair.a} ↔ {summary.highest_pair.b} ({summary.highest_pair.value.toFixed(2)}); el menos relacionado es {summary.lowest_pair.a} ↔ {summary.lowest_pair.b} ({summary.lowest_pair.value.toFixed(2)}).
      </Text>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textSub }}>
        {summary.negative_pairs.length === 0
          ? "Ningún par muestra correlación negativa en el periodo analizado."
          : `${summary.negative_pairs.length === 1 ? "Hay un par" : `Hay ${summary.negative_pairs.length} pares`} con correlación negativa: ${summary.negative_pairs.map((p) => `${p.a} ↔ ${p.b} (${p.value.toFixed(2)})`).join(", ")}.`}
      </Text>
      <Text style={{ fontSize: 10.5, lineHeight: 15, color: colors.textDim }}>
        Este promedio es solo una señal entre varias — la concentración real de tu portafolio también importa{topWeightPct != null && topWeightPct >= 40 ? ` (tu posición más grande representa ${topWeightPct.toFixed(0)}% del total).` : "."}
      </Text>
    </View>
  );
}
