// Nuvos Plus — Fase 9 (paridad Web): "¿Qué habría pasado si hubieras
// invertido?" — una sola curva (el valor hipotético de la inversión en
// el tiempo), mismo trazo a mano con react-native-svg que
// HistoryComparisonChart.tsx, verde de marca, sin librería nueva. Nunca
// recalcula nada: dibuja los puntos REALES que el backend ya devolvió.
import React, { useState } from "react";
import { View, type LayoutChangeEvent } from "react-native";
import Svg, { Polyline, Line as SvgLine, Text as SvgText } from "react-native-svg";
import type { HistoryPoint } from "../lib/historyChartDownsample";
import { maxPointsForWidth } from "../lib/chartResolution";
import { buildDisplaySeries } from "../lib/historyChartDownsample";
import type { Colors } from "../lib/ThemeContext";

const GOLD = "#00e887";
const _Y_AXIS_TICK_COUNT = 4;

function buildYAxisTicks(min: number, max: number, count: number): number[] {
  if (max <= min) return [min];
  const step = (max - min) / (count - 1);
  return Array.from({ length: count }, (_, i) => min + step * i);
}

export default function BuyAndHoldChart({
  series, colors, height = 160, formatValue,
}: {
  series: HistoryPoint[]; colors: Colors; height?: number; formatValue?: (v: number) => string;
}) {
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const onLayout = (e: LayoutChangeEvent) => setMeasuredWidth(e.nativeEvent.layout.width);
  if (series.length < 2) return null;

  const width = 320;
  // buildDisplaySeries expects two series (before/after); reusing it with
  // the same series twice keeps the downsampling logic single-sourced,
  // then only `a` is drawn.
  const { a } = buildDisplaySeries(series, series, maxPointsForWidth(measuredWidth ?? width));
  const leftMargin = 34;
  const plotWidth = width - leftMargin;
  const topMargin = 10;
  const plotHeight = height - topMargin - 10;

  const values = a.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;

  const xFor = (i: number) => leftMargin + (i / (a.length - 1)) * plotWidth;
  const yFor = (v: number) => topMargin + plotHeight - ((v - min) / range) * plotHeight;
  const points = a.map((p, i) => `${xFor(i)},${yFor(p.value)}`).join(" ");
  const ticks = buildYAxisTicks(min, max, _Y_AXIS_TICK_COUNT);
  const fmt = formatValue ?? ((v: number) => v.toFixed(0));

  return (
    <View onLayout={onLayout}>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
        {ticks.map((tick, i) => (
          <React.Fragment key={i}>
            <SvgLine x1={leftMargin} x2={width} y1={yFor(tick)} y2={yFor(tick)} stroke={colors.border} strokeWidth={1} />
            <SvgText x={2} y={yFor(tick) + 3} fontSize={7.5} fill={colors.textMuted}>{fmt(tick)}</SvgText>
          </React.Fragment>
        ))}
        <Polyline points={points} fill="none" stroke={GOLD} strokeWidth={2} />
      </Svg>
    </View>
  );
}
