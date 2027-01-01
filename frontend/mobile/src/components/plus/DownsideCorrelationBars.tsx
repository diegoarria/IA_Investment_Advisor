// Correlación en caídas: barra horizontal por par + barra de promedio.
// Definición estadística exacta: docs/NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md
// ("Métricas de Portfolio X-Ray" → "Correlación en caídas"). El texto que
// se muestra aquí es la versión en lenguaje simple de esa definición, no
// la fórmula — la fórmula vive solo en el doc de metodología.
import React from "react";
import { View, Text } from "react-native";
import { InsufficientDataNote } from "./DemoBadge";
import type { CorrelationPair } from "./CorrelationList";
import type { Colors } from "../../lib/ThemeContext";

function Bar({ label, value, highlight, lowConfidence, colors }: { label: string; value: number | null; highlight?: boolean; lowConfidence?: boolean; colors: Colors }) {
  if (value === null) {
    return (
      <View style={{ marginBottom: 10 }}>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.text, marginBottom: 4 }}>{label}</Text>
        <InsufficientDataNote colors={colors} />
      </View>
    );
  }
  const widthPct = Math.max(2, Math.min(100, Math.abs(value) * 100));
  const barColor = value < 0 ? colors.down : colors.accentLight;
  return (
    <View style={{ marginBottom: 10 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.text }}>{label}</Text>
        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: barColor }}>{value.toFixed(2)}</Text>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.cardElevated, overflow: "hidden" }}>
        <View style={{ width: `${widthPct}%`, height: "100%", borderRadius: 4, backgroundColor: highlight ? colors.accent : barColor, opacity: lowConfidence ? 0.55 : 1 }} />
      </View>
    </View>
  );
}

type DownsidePairWithConfidence = CorrelationPair & { lowConfidence?: boolean };

export function DownsideCorrelationBars({ pairs, average, preliminary, computedPairs, totalPairs, colors }: { pairs: DownsidePairWithConfidence[]; average: number | null; preliminary?: boolean; computedPairs?: number; totalPairs?: number; colors: Colors }) {
  return (
    <View>
      <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 6 }}>
        Correlación en caídas
      </Text>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textSub, marginBottom: 12 }}>
        Mide si tus activos tienden a caer juntos específicamente en los meses en que
        el mercado estuvo a la baja — aunque en promedio no parezcan muy correlacionados.
        Un valor alto aquí significa menos protección real en una crisis.
      </Text>
      {pairs.map((p) => <Bar key={`${p.a}-${p.b}`} label={`${p.a} · ${p.b}`} value={p.value} lowConfidence={p.lowConfidence} colors={colors} />)}
      <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />
      <Bar label="Promedio del portafolio" value={average} highlight colors={colors} />
      {totalPairs !== undefined && totalPairs > 0 && (
        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim, marginTop: 4 }}>
          {average !== null
            ? `${computedPairs} de ${totalPairs} pares pudieron calcularse con suficiente historial de caídas.`
            : `Ningún par tuvo al menos 2 meses de caída del mercado en común (0 de ${totalPairs}) — se necesita más historial compartido para mostrar un promedio.`}
        </Text>
      )}
      {preliminary && average !== null && (
        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim, marginTop: 4 }}>
          Preliminar: calculado con menos meses de caída de los ideales para máxima confianza. Mejora conforme se acumule más historial.
        </Text>
      )}
    </View>
  );
}
