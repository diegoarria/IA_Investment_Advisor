// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Negocio — composición propia: resumen ejecutivo (titular + párrafo
// corto) + dona de ingresos por segmento (no barras — distinto de
// Industria, que SÍ usa barras, para que cada sección se sienta propia)
// + tarjeta "La clave" con la ventaja competitiva.
import React from "react";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE, luxRgba } from "./luxTheme";
import { LuxCard, LuxDonut } from "./LuxPrimitives";
import { luxFixtureDiagnostic as d, luxFixtureEditorial } from "./luxFixture";
import { flattenQualitativeText } from "../../../lib/radarParagraphFormat";

const SEGMENT_COLOR = ["#16A34A", "#4ADE80", "#86EFAC", "#D4A24C", "#5E7868"];

export function LuxNegocio({ colors }: { colors: LuxColors }) {
  const revenue = d.revenueBreakdown!;
  const total = d.financialTrends!.revenue[d.financialTrends!.revenue.length - 1]!;
  const topMoat = luxFixtureEditorial.moat[0];

  return (
    <View>
      <LuxCard colors={colors} elevated>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, color: colors.accent, textTransform: "uppercase", letterSpacing: 0.8 }}>Resumen ejecutivo</Text>
        <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 19, color: colors.text, marginTop: 6, lineHeight: 25 }}>
          ¿Cómo gana dinero {d.companyName}?
        </Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, color: colors.textSub, marginTop: 8, lineHeight: 19 }}>
          {flattenQualitativeText(luxFixtureEditorial.business_model_summary)}
        </Text>
      </LuxCard>

      <LuxCard colors={colors}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, marginBottom: LUX_SPACE.md }}>Ingresos por segmento</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 20 }}>
          <LuxDonut
            colors={colors} size={110} strokeWidth={16}
            centerValue={`$${(total / 1000).toFixed(1)}B`} centerLabel="Ingresos"
            segments={revenue.map((r, i) => ({ value: r.percentage, color: SEGMENT_COLOR[i % SEGMENT_COLOR.length] }))}
          />
          <View style={{ flex: 1, gap: 8 }}>
            {revenue.map((r, i) => (
              <View key={r.category} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: SEGMENT_COLOR[i % SEGMENT_COLOR.length] }} />
                <Text style={{ fontFamily: LUX_FONT.body, fontSize: 12, color: colors.textSub, flex: 1 }} numberOfLines={1}>{r.category}</Text>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12, color: colors.text }}>{r.percentage}%</Text>
              </View>
            ))}
          </View>
        </View>
      </LuxCard>

      <LuxCard colors={colors} tint={colors.gold}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: LUX_SPACE.sm }}>
          <View style={{ width: 28, height: 28, borderRadius: 9, backgroundColor: luxRgba(colors.gold, 0.16), alignItems: "center", justifyContent: "center" }}>
            <Ionicons name="shield-checkmark-outline" size={14} color={colors.gold} />
          </View>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text }}>La clave</Text>
        </View>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, color: colors.textSub, lineHeight: 19 }}>{topMoat.explanation}</Text>
      </LuxCard>

      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
