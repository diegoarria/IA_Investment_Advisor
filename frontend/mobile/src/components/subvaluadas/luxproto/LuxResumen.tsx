// Nuvos Radar Mobile — "Institutional Luxury" prototipo (2026-12-30).
// Resumen — "centro de mando": el veredicto de valoración es el ancla
// visual (resuelve el problema #1 del brief: "el usuario no entiende
// inmediatamente qué puede hacer" — aquí entiende de inmediato si la
// empresa está cara o barata, sin leer nada). Score Nuvos y el
// carrusel de descubrimiento guiado completan la pantalla — nunca un
// listado plano de 7 filas idénticas.
import React from "react";
import { View, Text } from "react-native";
import { LuxColors, LUX_FONT, LUX_TYPE, LUX_SPACE } from "./luxTheme";
import { LuxCard, LuxStatTile, LuxDonut } from "./LuxPrimitives";
import { LuxDiscoveryCarousel } from "./LuxShell";
import { luxFixtureDiagnostic as d, luxFixtureLeadership, luxFixtureEditorial } from "./luxFixture";
import { valuationStatus, VERDICT_COLOR } from "../../../lib/types/companyDiagnostic";

export function LuxResumen({ colors }: { colors: LuxColors }) {
  const v = d.valuation!;
  const status = valuationStatus(v.baseFairValue, v.currentPrice)!;
  const tint = VERDICT_COLOR[status.verdict];
  const topRisk = luxFixtureEditorial.risks[0];

  return (
    <View>
      {/* Hero — una sola cifra manda la pantalla, Bloomberg-style */}
      <LuxCard colors={colors} elevated tint={tint}>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: LUX_TYPE.micro, color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.8 }}>
          Precio vs. valor estimado
        </Text>
        <Text style={{ fontFamily: LUX_FONT.display, fontSize: LUX_TYPE.display, color: tint, marginTop: 4 }}>
          {status.verdict === "overvalued" ? "+" : status.verdict === "undervalued" ? "-" : "±"}{status.pct.toFixed(1)}%
        </Text>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: tint, marginTop: 2 }}>
          {status.verdict === "undervalued" ? "Más barata de lo que vale" : status.verdict === "overvalued" ? "Más cara de lo que vale" : "Cerca de lo que vale"}
        </Text>
        <View style={{ flexDirection: "row", gap: 8, marginTop: LUX_SPACE.lg }}>
          <LuxStatTile label="Precio actual" value={`$${v.currentPrice.toFixed(2)}`} colors={colors} />
          <LuxStatTile label="Valor estimado" value={`$${v.baseFairValue.toFixed(2)}`} colors={colors} />
        </View>
      </LuxCard>

      {/* Score Nuvos */}
      <LuxCard colors={colors}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
          <LuxDonut
            colors={colors} size={88} strokeWidth={10} centerValue={String(d.score)} centerLabel="/100"
            segments={[
              { value: d.pillarScores!.quality / 3, color: colors.accent },
              { value: d.pillarScores!.trust / 3, color: colors.gold },
              { value: d.pillarScores!.simplicity / 3, color: colors.textSub },
            ]}
          />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }}>Score Nuvos</Text>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.accent, marginTop: 2 }}>{d.scoreLabel}</Text>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textMuted, marginTop: 4, lineHeight: 16 }}>
              Evaluación del negocio y sus fundamentos.
            </Text>
          </View>
        </View>
      </LuxCard>

      {/* Intro editorial — una línea, no un párrafo */}
      <LuxCard colors={colors}>
        <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 16, color: colors.text, lineHeight: 22 }}>{d.oneLinerPitch}</Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, marginTop: 6, lineHeight: 18 }}>
          Valoración, liderazgo, industria y riesgos — con acceso al análisis completo en cada sección.
        </Text>
      </LuxCard>

      {/* Descubrimiento guiado — 3 accesos directos, un dato real cada uno */}
      <LuxDiscoveryCarousel
        ticker={d.ticker}
        colors={colors}
        items={[
          { section: "negocio", icon: "cube-outline", tint: colors.accent, headline: d.oneLinerPitch!, caption: "Explorar el negocio" },
          { section: "lideres", icon: "people-outline", tint: colors.gold, headline: `${luxFixtureLeadership.ceo!.name} dirige la empresa.`, caption: `CEO desde ${luxFixtureLeadership.ceo!.since}` },
          { section: "riesgos", icon: "alert-circle-outline", tint: colors.warning, headline: topRisk.category, caption: `${luxFixtureEditorial.risks.length} riesgos identificados` },
        ]}
      />

      <View style={{ height: LUX_SPACE.xl }} />
    </View>
  );
}
