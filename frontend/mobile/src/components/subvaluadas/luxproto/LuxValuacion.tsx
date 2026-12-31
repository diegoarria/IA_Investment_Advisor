// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Valuación — la versión completa de lo que Resumen solo adelanta:
// barra de escenarios con marcador "Hoy", múltiplos (P/E actual vs.
// promedio histórico) y nota honesta de fecha/procedencia — nunca una
// fecha inventada (mismo principio que ya aplicamos en producción).
import React from "react";
import { View, Text } from "react-native";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE } from "./luxTheme";
import { LuxCard, LuxScenarioBar, LuxStatTile } from "./LuxPrimitives";
import { luxFixtureDiagnostic as d } from "./luxFixture";

export function LuxValuacion({ colors }: { colors: LuxColors }) {
  const v = d.valuation!;
  return (
    <View>
      <LuxCard colors={colors} elevated>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, color: colors.accent, textTransform: "uppercase", letterSpacing: 0.8 }}>Escenarios de valor</Text>
        <Text style={{ fontFamily: LUX_FONT.display, fontSize: 30, color: colors.text, marginTop: 6 }}>${v.currentPrice.toFixed(2)}</Text>
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 12, color: colors.textMuted }}>Precio actual</Text>
        <LuxScenarioBar conservative={v.conservative} base={v.baseFairValue} optimistic={v.optimistic} price={v.currentPrice} colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, color: colors.textMuted, marginTop: LUX_SPACE.md }}>
          El precio corresponde a una cotización de mercado en vivo; los escenarios, al modelo de valoración de Nuvos Radar.
        </Text>
      </LuxCard>

      <LuxCard colors={colors}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text, marginBottom: LUX_SPACE.md }}>Múltiplos</Text>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <LuxStatTile label="P/E actual" value={v.peCurrent!.toFixed(1) + "x"} colors={colors} />
          <LuxStatTile label="P/E histórico" value={v.peHistoricalAvg!.toFixed(1) + "x"} colors={colors} />
          <LuxStatTile label="Margen de seguridad" value={`${v.marginOfSafetyPercent.toFixed(0)}%`} deltaUp colors={colors} />
        </View>
      </LuxCard>

      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
