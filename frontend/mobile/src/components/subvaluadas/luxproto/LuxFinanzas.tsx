// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Finanzas — composición propia: tendencia (barras agrupadas ingresos/
// FCF por año) + fila de métricas con variación interanual + nota de
// interpretación. Distinta de Negocio (dona) e Industria (barras de
// comparación entre rivales, no de evolución en el tiempo).
import React from "react";
import { View, Text } from "react-native";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE } from "./luxTheme";
import { LuxCard, LuxStatTile } from "./LuxPrimitives";
import { luxFixtureDiagnostic as d } from "./luxFixture";

function GroupedYearBars({ years, revenue, fcf, colors }: { years: string[]; revenue: number[]; fcf: number[]; colors: LuxColors }) {
  const max = Math.max(...revenue, ...fcf.map((v) => Math.abs(v)));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 10, height: 120, marginTop: LUX_SPACE.lg }}>
      {years.map((y, i) => (
        <View key={y} style={{ flex: 1, alignItems: "center", height: "100%", justifyContent: "flex-end" }}>
          <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, height: "100%", justifyContent: "flex-end" }}>
            <View style={{ width: 10, height: Math.max(4, (revenue[i] / max) * 92), backgroundColor: colors.accent, borderRadius: 3 }} />
            <View style={{ width: 10, height: Math.max(4, (Math.abs(fcf[i]) / max) * 92), backgroundColor: fcf[i] >= 0 ? colors.gold : colors.down, borderRadius: 3, opacity: fcf[i] >= 0 ? 1 : 0.6 }} />
          </View>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textMuted, marginTop: 6 }}>{y}</Text>
        </View>
      ))}
    </View>
  );
}

export function LuxFinanzas({ colors }: { colors: LuxColors }) {
  const ft = d.financialTrends!;
  const lastIdx = ft.years.length - 1;
  const rev = ft.revenue[lastIdx]!;
  const revPrior = ft.revenue[lastIdx - 1]!;
  const revYoy = ((rev - revPrior) / Math.abs(revPrior)) * 100;
  const margin = ft.netMargin[lastIdx]!;
  const fcf = ft.fcfReported[lastIdx]!;

  return (
    <View>
      <LuxCard colors={colors} elevated>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, color: colors.accent, textTransform: "uppercase", letterSpacing: 0.8 }}>Tendencia financiera</Text>
        <GroupedYearBars years={ft.years} revenue={ft.revenue as number[]} fcf={ft.fcfReported as number[]} colors={colors} />
        <View style={{ flexDirection: "row", gap: 14, marginTop: LUX_SPACE.md }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: colors.accent }} />
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11, color: colors.textMuted }}>Ingresos</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: colors.gold }} />
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11, color: colors.textMuted }}>Flujo de caja libre</Text>
          </View>
        </View>
      </LuxCard>

      <LuxCard colors={colors}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <LuxStatTile label={`Ingresos ${ft.years[lastIdx]}`} value={`$${(rev / 1000).toFixed(1)}B`} deltaLabel={`${revYoy >= 0 ? "+" : ""}${revYoy.toFixed(0)}%`} deltaUp={revYoy >= 0} colors={colors} />
          <LuxStatTile label="Margen neto" value={`${margin.toFixed(0)}%`} colors={colors} />
          <LuxStatTile label={`FCF ${ft.years[lastIdx]}`} value={`$${fcf}M`} deltaUp={fcf >= 0} colors={colors} />
        </View>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, marginTop: LUX_SPACE.md, lineHeight: 18 }}>
          Los ingresos repuntaron tras dos años de caída cíclica en precios de memoria; el flujo de caja libre reportado sigue comprimido por una fase alta de inversión en capacidad.
        </Text>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textMuted, marginTop: LUX_SPACE.sm }}>Datos al {ft._earningsPeriodAsOf}.</Text>
      </LuxCard>

      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
