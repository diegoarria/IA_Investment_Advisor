// Nuvos Plus — Portfolio X-Ray (Fase 3/4, 2026-12-31): reemplaza por
// completo el X-Ray anterior (exposición por sector/geografía,
// estrictamente ETF-only — ver git history de este archivo) por un
// diagnóstico cuantitativo: correlación completa, correlación en caídas,
// diagnóstico de diversificación y riesgo general. El concepto de
// sector/geografía de la versión anterior NO se reutiliza aquí (decisión
// explícita de Diego: este tool es otro, no una v2 del mismo) — el
// endpoint backend GET /api/portfolio-exposure/etf-xray/{id} que esa
// versión usaba sigue intacto y sin tocar, simplemente esta pantalla ya
// no lo consume.
//
// Usa el tema estándar de la app (useTheme) — Diego revirtió la identidad
// "Institutional Intelligence" por consistencia visual (2026-12-31).
//
// PROTOTIPO con datos de demostración — no hay cálculo de correlación en
// el backend todavía (confirmado: no existe ningún cálculo de
// correlación/covarianza en el repo). La definición estadística exacta
// de "correlación en caídas" está fijada en
// docs/NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md antes de implementarse
// — este archivo solo renderiza esa definición con números de ejemplo.
import React from "react";
import { View, Text, ScrollView, TouchableOpacity } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import StockAvatar from "../../src/components/StockAvatar";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { DemoBadge, PlusCard, PlusSectionLabel } from "../../src/components/plus/DemoBadge";
import { CorrelationList, type CorrelationPair } from "../../src/components/plus/CorrelationList";
import { DownsideCorrelationBars } from "../../src/components/plus/DownsideCorrelationBars";

// Portafolio de demostración — NO es el portafolio real del usuario. En
// producción esta pantalla analizará el portafolio real (instrucción de
// Diego), pendiente de que exista el cálculo real de correlación.
const DEMO_PORTFOLIO = [
  { ticker: "AAPL", weightPct: 30 },
  { ticker: "MSFT", weightPct: 25 },
  { ticker: "JNJ", weightPct: 20 },
  { ticker: "SPY", weightPct: 15 },
  { ticker: "BND", weightPct: 10 },
];

const FULL_CORRELATION: CorrelationPair[] = [
  { a: "AAPL", b: "MSFT", value: 0.72 }, { a: "AAPL", b: "JNJ", value: 0.31 },
  { a: "AAPL", b: "SPY", value: 0.81 }, { a: "AAPL", b: "BND", value: -0.08 },
  { a: "MSFT", b: "JNJ", value: 0.35 }, { a: "MSFT", b: "SPY", value: 0.84 },
  { a: "MSFT", b: "BND", value: -0.05 }, { a: "JNJ", b: "SPY", value: 0.52 },
  { a: "JNJ", b: "BND", value: 0.18 }, { a: "SPY", b: "BND", value: 0.12 },
];
// null = "datos insuficientes" (menos de 6 meses con retorno de mercado
// negativo en el periodo disponible) — regla fijada en el doc de
// metodología, no un placeholder arbitrario.
const DOWNSIDE_CORRELATION: CorrelationPair[] = [
  { a: "AAPL", b: "MSFT", value: 0.86 }, { a: "AAPL", b: "JNJ", value: 0.58 },
  { a: "AAPL", b: "SPY", value: 0.91 }, { a: "AAPL", b: "BND", value: -0.21 },
  { a: "MSFT", b: "JNJ", value: 0.61 }, { a: "MSFT", b: "SPY", value: 0.93 },
  { a: "MSFT", b: "BND", value: -0.18 }, { a: "JNJ", b: "SPY", value: 0.70 },
  { a: "JNJ", b: "BND", value: null }, { a: "SPY", b: "BND", value: null },
];
const DOWNSIDE_AVERAGE = 0.43;
const FULL_AVERAGE = 0.37;
const PORTFOLIO_RISK_PCT = 16.4;
const PORTFOLIO_MAX_DRAWDOWN_PCT = -22.8;
const PORTFOLIO_WEIGHTED_BETA = 0.95;

function diversificationNarrative(): string {
  const gap = DOWNSIDE_AVERAGE - FULL_AVERAGE;
  if (gap > 0.1) {
    return `En promedio tus activos no están muy correlacionados (${FULL_AVERAGE.toFixed(2)}), pero esa relación sube a ${DOWNSIDE_AVERAGE.toFixed(2)} en los meses de caída del mercado — tu diversificación es más débil justo cuando más la necesitas.`;
  }
  return `Tus activos muestran una correlación similar en condiciones normales (${FULL_AVERAGE.toFixed(2)}) y en caídas (${DOWNSIDE_AVERAGE.toFixed(2)}) — la diversificación se mantiene razonablemente estable incluso en crisis.`;
}

function RiskTile({ label, value, color, colors }: { label: string; value: string; color?: string; colors: Colors }) {
  return (
    <View style={{ width: "31%", backgroundColor: colors.cardElevated, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 9 }}>
      <Text style={{ fontSize: 8.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: colors.textMuted, marginBottom: 3 }}>{label}</Text>
      <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: color ?? colors.text }}>{value}</Text>
    </View>
  );
}

export default function PortfolioXRayScreen() {
  const { colors } = useTheme();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["top", "left", "right"]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border }}>
        <TouchableOpacity onPress={() => router.back()} style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>Portfolio X-Ray</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <Text style={{ fontSize: 13, color: colors.textSub, lineHeight: 18, flex: 1, marginRight: 10 }}>
            Diagnóstico cuantitativo de tu portafolio: qué tan relacionados están tus activos,
            especialmente cuando el mercado cae.
          </Text>
          <DemoBadge colors={colors} />
        </View>
        <Text style={{ fontSize: 10.5, color: colors.textMuted, marginBottom: 14 }}>
          En producción se usará tu portafolio real. Por ahora se muestra un portafolio de ejemplo.
        </Text>

        <PlusCard colors={colors}>
          <PlusSectionLabel colors={colors}>Portafolio de ejemplo</PlusSectionLabel>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
            {DEMO_PORTFOLIO.map((p) => (
              <View key={p.ticker} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <StockAvatar ticker={p.ticker} size={22} />
                <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>{p.ticker} · {p.weightPct}%</Text>
              </View>
            ))}
          </View>
        </PlusCard>

        <PlusCard colors={colors}>
          <CorrelationList
            pairs={FULL_CORRELATION}
            title="Correlación completa"
            helpText="Qué tanto se mueven juntos tus activos en promedio, usando todo el historial disponible."
            colors={colors}
          />
        </PlusCard>

        <PlusCard colors={colors}>
          <DownsideCorrelationBars pairs={DOWNSIDE_CORRELATION} average={DOWNSIDE_AVERAGE} colors={colors} />
        </PlusCard>

        <PlusSectionLabel colors={colors}>Diagnóstico de diversificación</PlusSectionLabel>
        <PlusCard tint={colors.accent} colors={colors}>
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.text }}>{diversificationNarrative()}</Text>
        </PlusCard>

        <PlusSectionLabel colors={colors}>Riesgo general</PlusSectionLabel>
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 16 }}>
          <RiskTile label="Volatilidad" value={`${PORTFOLIO_RISK_PCT.toFixed(1)}%`} colors={colors} />
          <RiskTile label="Máx. caída histórica" value={`${PORTFOLIO_MAX_DRAWDOWN_PCT.toFixed(1)}%`} color={colors.down} colors={colors} />
          <RiskTile label="Beta ponderado" value={PORTFOLIO_WEIGHTED_BETA.toFixed(2)} colors={colors} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
