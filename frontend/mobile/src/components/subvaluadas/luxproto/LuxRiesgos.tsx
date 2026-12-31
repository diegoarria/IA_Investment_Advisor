// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Riesgos — lista vertical de tarjetas, cada una con ícono + título +
// badge de severidad + explicación corta. "Niveles de severidad
// existentes" = fact_type real (hecho/interpretación/hipotético), el
// único campo de este tipo que existe hoy en el dato real — nunca se
// inventa una escala nueva.
import React from "react";
import { View, Text } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { LuxColors, LUX_FONT, LUX_SPACE, luxRgba } from "./luxTheme";
import { LuxCard, LuxBadge } from "./LuxPrimitives";
import { luxFixtureEditorial } from "./luxFixture";
import type { FactType } from "../../../lib/types/qualitativeContent";

const RISK_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  "Ciclicidad de precios": "trending-up",
  "Intensidad de capital": "hardware-chip-outline",
  "Competencia intensa": "globe-outline",
};

function severityFor(colors: LuxColors, factType: FactType): { label: string; color: string; bg: string } {
  if (factType === "hecho") return { label: "Alto", color: colors.down, bg: luxRgba(colors.down, 0.14) };
  if (factType === "interpretacion") return { label: "Medio", color: colors.warning, bg: luxRgba(colors.warning, 0.14) };
  return { label: "Bajo", color: colors.textSub, bg: luxRgba(colors.textSub, 0.14) };
}

export function LuxRiesgos({ colors }: { colors: LuxColors }) {
  return (
    <View>
      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.8, marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.md }}>
        Riesgos clave
      </Text>
      {luxFixtureEditorial.risks.map((risk) => {
        const sev = severityFor(colors, risk.fact_type);
        return (
          <LuxCard key={risk.category} colors={colors}>
            <View style={{ flexDirection: "row", gap: 12 }}>
              <View style={{ width: 36, height: 36, borderRadius: 11, backgroundColor: sev.bg, alignItems: "center", justifyContent: "center" }}>
                <Ionicons name={RISK_ICON[risk.category] ?? "alert-circle-outline"} size={17} color={sev.color} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, flex: 1 }}>{risk.category}</Text>
                  <LuxBadge label={sev.label} color={sev.color} bg={sev.bg} />
                </View>
                <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, marginTop: 4, lineHeight: 18 }}>{risk.explanation}</Text>
              </View>
            </View>
          </LuxCard>
        );
      })}
      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
