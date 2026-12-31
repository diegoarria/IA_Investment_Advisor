// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Industria — composición propia: barras de comparación de
// participación de mercado (la propia empresa resaltada) + lista corta
// de diferenciadores. Distinta de Negocio (dona de ingresos) y de
// Finanzas (barras de evolución en el tiempo) — aquí son barras de
// comparación ENTRE rivales en un mismo momento.
import React from "react";
import { View, Text } from "react-native";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE } from "./luxTheme";
import { LuxCard, LuxBarRow } from "./LuxPrimitives";
import { luxFixtureDiagnostic as d, luxFixtureIndustry } from "./luxFixture";

export function LuxIndustria({ colors }: { colors: LuxColors }) {
  const share = luxFixtureIndustry.market_share![0];
  const shift = luxFixtureIndustry.industry_shifts![0];

  return (
    <View>
      <LuxCard colors={colors} elevated>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, color: colors.accent, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 4 }}>{share.scope}</Text>
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 13, color: colors.textSub, marginBottom: LUX_SPACE.lg }}>
          Compite en {share.segment!.toLowerCase()} contra otros dos fabricantes de escala comparable.
        </Text>
        {share.rows!.map((r) => (
          <LuxBarRow key={r.name} label={r.name} value={r.percentage} color={r.is_company ? colors.accent : colors.textMuted} highlight={r.is_company} colors={colors} />
        ))}
      </LuxCard>

      <LuxCard colors={colors}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text, marginBottom: LUX_SPACE.sm }}>Qué está cambiando</Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, lineHeight: 18 }}>{shift.change}</Text>
        <View style={{ marginTop: LUX_SPACE.sm, paddingTop: LUX_SPACE.sm, borderTopWidth: 1, borderTopColor: colors.border }}>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.accent }}>Efecto en {d.companyName.split(" ")[0]}</Text>
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, marginTop: 2, lineHeight: 18 }}>{shift.effect_on_company}</Text>
        </View>
      </LuxCard>

      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
