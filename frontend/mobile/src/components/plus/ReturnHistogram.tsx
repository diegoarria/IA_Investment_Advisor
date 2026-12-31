// Histograma de distribución de retornos mensuales, por activo — small
// multiples apilados verticalmente (mismo criterio de layout que
// PriceLineChart en mobile). Cada bucket es una barra; eje X = rango de
// retorno mensual, eje Y = frecuencia (número de meses).
import React, { useState } from "react";
import { View, Text, TouchableOpacity } from "react-native";
import { DemoBadge, InsufficientDataNote } from "./DemoBadge";
import { InfoTooltip } from "./InfoTooltip";
import type { Colors } from "../../lib/ThemeContext";

export type HistogramBucket = { rangeLabel: string; count: number };
export type HistogramSeries = { ticker: string; color: string; buckets: HistogramBucket[] | null };

// Tocar una barra muestra el detalle exacto (intervalo, número de meses,
// % de observaciones) — Diego, §2.D: "cuántos meses se encuentran dentro
// de cada intervalo" y "porcentaje de observaciones, si se calcula
// correctamente". Nunca más de un bucket seleccionado a la vez por serie.
function MiniHistogram({ series, colors, selected, onSelect }: { series: HistogramSeries; colors: Colors; selected: number | null; onSelect: (idx: number | null) => void }) {
  if (!series.buckets || series.buckets.length === 0) {
    return <InsufficientDataNote text={`Sin distribución suficiente para ${series.ticker}`} colors={colors} />;
  }
  const buckets = series.buckets;
  const totalCount = buckets.reduce((sum, b) => sum + b.count, 0);
  const maxCount = Math.max(...buckets.map((b) => b.count), 1);
  const sel = selected !== null ? buckets[selected] : null;
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "flex-end", height: 64, gap: 3 }}>
        {buckets.map((b, i) => (
          <TouchableOpacity
            key={b.rangeLabel}
            style={{ flex: 1, alignItems: "center" }}
            onPress={() => onSelect(selected === i ? null : i)}
            hitSlop={{ top: 6, bottom: 0, left: 2, right: 2 }}
          >
            <View style={{
              width: "100%", height: Math.max(2, (b.count / maxCount) * 52),
              backgroundColor: series.color, borderRadius: 3, opacity: selected === null || selected === i ? 0.85 : 0.35,
            }} />
            <Text style={{ fontSize: 7, color: colors.textMuted, marginTop: 3 }} numberOfLines={1}>{b.rangeLabel}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {sel && (
        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textSub, marginTop: 6 }}>
          {sel.rangeLabel}%: {sel.count} {sel.count === 1 ? "mes" : "meses"}
          {totalCount > 0 ? ` (${((sel.count / totalCount) * 100).toFixed(0)}% de los meses analizados)` : ""}
        </Text>
      )}
    </View>
  );
}

export function ReturnHistogramSmallMultiples({ series, periodLabel, colors, showDemoBadge = true }: { series: HistogramSeries[]; periodLabel: string; colors: Colors; showDemoBadge?: boolean }) {
  const [selected, setSelected] = useState<Record<string, number | null>>({});
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 4 }}>
        <Text style={{ fontSize: 10.5, color: colors.textMuted, fontFamily: "DMSans_600SemiBold" }}>
          Distribución de retornos mensuales · {periodLabel}
        </Text>
        {showDemoBadge && <DemoBadge colors={colors} />}
      </View>
      <InfoTooltip
        colors={colors}
        text="Este gráfico muestra cómo se distribuyeron los rendimientos mensuales de tu estrategia. Permite observar si los resultados fueron relativamente estables o si hubo meses con variaciones importantes. No es una predicción de rendimientos futuros."
      />
      <View style={{ height: 8 }} />
      {series.map((s) => (
        <View key={s.ticker} style={{ marginBottom: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: s.color }} />
            <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{s.ticker}</Text>
          </View>
          <MiniHistogram
            series={s}
            colors={colors}
            selected={selected[s.ticker] ?? null}
            onSelect={(idx) => setSelected((prev) => ({ ...prev, [s.ticker]: idx }))}
          />
        </View>
      ))}
    </View>
  );
}
