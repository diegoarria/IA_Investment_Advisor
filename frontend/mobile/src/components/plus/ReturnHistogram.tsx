// Histograma de distribución de retornos mensuales, por activo — small
// multiples apilados verticalmente (mismo criterio de layout que
// PriceLineChart en mobile). Cada bucket es una barra; eje X = rango de
// retorno mensual, eje Y = frecuencia (número de meses).
import React from "react";
import { View, Text } from "react-native";
import { DemoBadge, InsufficientDataNote } from "./DemoBadge";
import type { Colors } from "../../lib/ThemeContext";

export type HistogramBucket = { rangeLabel: string; count: number };
export type HistogramSeries = { ticker: string; color: string; buckets: HistogramBucket[] | null };

function MiniHistogram({ series, colors }: { series: HistogramSeries; colors: Colors }) {
  if (!series.buckets || series.buckets.length === 0) {
    return <InsufficientDataNote text={`Sin distribución suficiente para ${series.ticker}`} colors={colors} />;
  }
  const maxCount = Math.max(...series.buckets.map((b) => b.count), 1);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", height: 64, gap: 3 }}>
      {series.buckets.map((b) => (
        <View key={b.rangeLabel} style={{ flex: 1, alignItems: "center" }}>
          <View style={{
            width: "100%", height: Math.max(2, (b.count / maxCount) * 52),
            backgroundColor: series.color, borderRadius: 3, opacity: 0.85,
          }} />
          <Text style={{ fontSize: 7, color: colors.textMuted, marginTop: 3 }} numberOfLines={1}>{b.rangeLabel}</Text>
        </View>
      ))}
    </View>
  );
}

export function ReturnHistogramSmallMultiples({ series, periodLabel, colors, showDemoBadge = true }: { series: HistogramSeries[]; periodLabel: string; colors: Colors; showDemoBadge?: boolean }) {
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <Text style={{ fontSize: 10.5, color: colors.textMuted, fontFamily: "DMSans_600SemiBold" }}>
          Distribución de retornos mensuales · {periodLabel}
        </Text>
        {showDemoBadge && <DemoBadge colors={colors} />}
      </View>
      {series.map((s) => (
        <View key={s.ticker} style={{ marginBottom: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: s.color }} />
            <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{s.ticker}</Text>
          </View>
          <MiniHistogram series={s} colors={colors} />
        </View>
      ))}
    </View>
  );
}
