// Small-multiples de precio histórico (una serie indexada ~100 por
// activo + benchmark), apiladas verticalmente para mobile (un grid NxN
// de escritorio no cabe en una pantalla angosta). Reutiliza el mismo
// enfoque SVG que ya existe en este archivo de Strategy Lab v1
// (Polyline sobre react-native-svg) — no se introduce ninguna librería
// nueva de gráficos.
import React from "react";
import { View, Text } from "react-native";
import Svg, { Polyline, Line as SvgLine } from "react-native-svg";
import { DemoBadge, InsufficientDataNote } from "./DemoBadge";
import type { Colors } from "../../lib/ThemeContext";

export type PriceSeries = { ticker: string; color: string; values: number[] | null };

function MiniPriceChart({ series, colors }: { series: PriceSeries; colors: Colors }) {
  const width = 300, height = 90, topMargin = 6, bottomMargin = 6;
  const plotH = height - topMargin - bottomMargin;
  if (!series.values || series.values.length < 2) {
    return (
      <View style={{ height, justifyContent: "center" }}>
        <InsufficientDataNote text={`Sin historia suficiente para ${series.ticker}`} colors={colors} />
      </View>
    );
  }
  const min = Math.min(...series.values), max = Math.max(...series.values), range = max - min || 1;
  const yFor = (v: number) => topMargin + plotH - ((v - min) / range) * plotH;
  const pts = series.values.map((v, i) => `${(i / (series.values!.length - 1)) * width},${yFor(v)}`).join(" ");
  return (
    <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
      <SvgLine x1={0} x2={width} y1={yFor(100)} y2={yFor(100)} stroke={colors.border} strokeWidth={1} strokeDasharray="3,4" />
      <Polyline points={pts} fill="none" stroke={series.color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

export function PriceSmallMultiples({ series, periodLabel, colors }: { series: PriceSeries[]; periodLabel: string; colors: Colors }) {
  return (
    <View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <Text style={{ fontSize: 10.5, color: colors.textMuted, fontFamily: "DMSans_600SemiBold" }}>
          Precio histórico indexado (base 100) · {periodLabel}
        </Text>
        <DemoBadge colors={colors} />
      </View>
      {series.map((s) => (
        <View key={s.ticker} style={{ marginBottom: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 }}>
            <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: s.color }} />
            <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{s.ticker}</Text>
          </View>
          <MiniPriceChart series={s} colors={colors} />
        </View>
      ))}
    </View>
  );
}
