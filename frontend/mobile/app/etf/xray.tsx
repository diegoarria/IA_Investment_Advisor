// Nuvos Plus — Portfolio X-Ray (Fase 3/4, 2026-12-31): diagnóstico
// cuantitativo del portafolio REAL del usuario — correlación completa,
// correlación en caídas, diagnóstico de diversificación y riesgo general.
// Reemplazó por completo el X-Ray anterior (exposición por sector/
// geografía, estrictamente ETF-only — ver git history de este archivo);
// ese concepto NO se reutiliza aquí (decisión explícita de Diego). El
// endpoint backend GET /api/portfolio-exposure/etf-xray/{id} que esa
// versión usaba sigue intacto y sin tocar, simplemente esta pantalla ya
// no lo consume.
//
// 2026-12-31 (segunda pasada): conectado al motor REAL de correlación
// (GET /api/portfolio-exposure/correlation/{id}) — ya no es un prototipo
// de demostración. La correlación completa, la correlación en caídas, el
// diagnóstico de diversificación y el riesgo general vienen TODOS del
// backend; esta pantalla solo renderiza, nunca recalcula (Diego: "no
// duplicar lógica financiera").
//
// Usa el tema estándar de la app (useTheme) — Diego revirtió la identidad
// "Institutional Intelligence" por consistencia visual (2026-12-31).
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import StockAvatar from "../../src/components/StockAvatar";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { portfolioExposureApi } from "../../src/lib/api";
import { PlusCard, PlusSectionLabel } from "../../src/components/plus/DemoBadge";
import { CorrelationList, type CorrelationPair } from "../../src/components/plus/CorrelationList";
import { DownsideCorrelationBars } from "../../src/components/plus/DownsideCorrelationBars";
import { InfoTooltip } from "../../src/components/plus/InfoTooltip";
import { HowToInterpretPanel } from "../../src/components/plus/HowToInterpretPanel";
import { CORRELATION_RAMP } from "../../src/components/plus/theme";

type DownsideAPIPair = { a: string; b: string; value: number | null; insufficient_data: boolean; n_months: number };
type CorrelationResponse = {
  status: "ok" | "insufficient_assets" | "insufficient_data";
  tickers: string[];
  weights: Record<string, number>;
  full_correlation: Record<string, Record<string, number | null>>;
  downside_correlation: { pairs: DownsideAPIPair[]; average: number | null; insufficient_data: boolean };
  diagnosis: { finding: string; evidence: string; interpretation: string; implication: string } | null;
  risk: { annualized_volatility_pct: number | null; max_drawdown_pct: number | null; weighted_beta: number | null; status: string };
  excluded_tickers?: string[];
};

function toPairs(tickers: string[], matrix: Record<string, Record<string, number | null>>): CorrelationPair[] {
  const out: CorrelationPair[] = [];
  for (let i = 0; i < tickers.length; i++) {
    for (let j = i + 1; j < tickers.length; j++) {
      const a = tickers[i], b = tickers[j];
      out.push({ a, b, value: matrix[a]?.[b] ?? null });
    }
  }
  return out;
}

function RiskTile({ label, value, color, explain, colors }: { label: string; value: string; color?: string; explain: string; colors: Colors }) {
  return (
    <View style={{ width: "31%", backgroundColor: colors.cardElevated, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 9 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginBottom: 3 }}>
        <Text style={{ fontSize: 8.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: colors.textMuted }}>{label}</Text>
        <InfoTooltip colors={colors} text={explain} iconSize={11} />
      </View>
      <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: color ?? colors.text }}>{value}</Text>
    </View>
  );
}

function CorrelationLegend({ colors }: { colors: Colors }) {
  return (
    <View style={{ marginBottom: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 }}>
        {CORRELATION_RAMP.map((c) => <View key={c} style={{ width: 16, height: 8, borderRadius: 2, backgroundColor: c }} />)}
        <Text style={{ fontSize: 9.5, color: colors.textMuted, marginLeft: 4 }}>0 → +1</Text>
        <View style={{ width: 16, height: 8, borderRadius: 2, backgroundColor: colors.down, marginLeft: 8 }} />
        <Text style={{ fontSize: 9.5, color: colors.textMuted }}>negativa</Text>
      </View>
      <Text style={{ fontSize: 10.5, lineHeight: 15, color: colors.textSub }}>
        Cercano a +1: los activos tienden a moverse en la misma dirección. Cercano a 0: existe poca relación lineal
        entre sus rendimientos. Cercano a -1: tienden a moverse en direcciones opuestas. La correlación no es una
        medida completa del riesgo ni una garantía de diversificación.
      </Text>
    </View>
  );
}

function DiagnosisCard({ diagnosis, colors }: { diagnosis: NonNullable<CorrelationResponse["diagnosis"]>; colors: Colors }) {
  return (
    <PlusCard tint={colors.accent} colors={colors}>
      <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 6 }}>{diagnosis.finding}</Text>
      <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.accentLight, marginBottom: 4 }}>{diagnosis.evidence}</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginBottom: 6 }}>{diagnosis.interpretation}</Text>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textDim }}>{diagnosis.implication}</Text>
    </PlusCard>
  );
}

export default function PortfolioXRayScreen() {
  const { colors } = useTheme();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [data, setData] = useState<CorrelationResponse | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(false);
    portfolioExposureApi.getCorrelation("default")
      .then((res: any) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);

  const positions = data ? data.tickers.map((t) => ({ ticker: t, weightPct: Math.round((data.weights[t] ?? 0) * 1000) / 10 })) : [];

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
        <Text style={{ fontSize: 13, color: colors.textSub, lineHeight: 18, marginBottom: 14 }}>
          Diagnóstico cuantitativo de tu portafolio real: qué tan relacionados están tus activos, especialmente
          cuando el mercado cae.
        </Text>

        {loading && (
          <View style={{ alignItems: "center", paddingVertical: 40 }}>
            <ActivityIndicator color={colors.accent} />
          </View>
        )}

        {!loading && error && (
          <PlusCard colors={colors}>
            <Text style={{ fontSize: 12.5, color: colors.textSub, marginBottom: 8 }}>No pudimos calcular la correlación de tu portafolio en este momento.</Text>
            <TouchableOpacity onPress={load}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.accent }}>Reintentar</Text>
            </TouchableOpacity>
          </PlusCard>
        )}

        {!loading && !error && data?.status === "insufficient_assets" && (
          <PlusCard colors={colors}>
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
              Necesitas al menos 2 posiciones reales en tu portafolio para diagnosticar correlación. Agrega otra
              posición en Patrimonio y vuelve aquí.
            </Text>
          </PlusCard>
        )}

        {!loading && !error && data?.status === "insufficient_data" && (
          <PlusCard colors={colors}>
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
              Todavía no tenemos suficiente historial de precios para los activos de tu portafolio como para calcular
              una correlación confiable.
            </Text>
          </PlusCard>
        )}

        {!loading && !error && data?.status === "ok" && (
          <>
            {data.excluded_tickers && data.excluded_tickers.length > 0 && (
              <PlusCard colors={colors} tint="#f59e0b">
                <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
                  No incluimos {data.excluded_tickers.join(", ")} en este análisis —{" "}
                  {data.excluded_tickers.length === 1 ? "fue agregado" : "fueron agregados"} hace poco y aún no{" "}
                  {data.excluded_tickers.length === 1 ? "tiene" : "tienen"} suficiente historial de precios. El resto
                  de tu portafolio sí se analizó.
                </Text>
              </PlusCard>
            )}

            <PlusCard colors={colors}>
              <PlusSectionLabel colors={colors}>Tu portafolio</PlusSectionLabel>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {positions.map((p) => (
                  <View key={p.ticker} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <StockAvatar ticker={p.ticker} size={22} />
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>{p.ticker} · {p.weightPct}%</Text>
                  </View>
                ))}
              </View>
            </PlusCard>

            <PlusCard colors={colors}>
              <CorrelationLegend colors={colors} />
              <CorrelationList
                pairs={toPairs(data.tickers, data.full_correlation)}
                title="Correlación completa"
                helpText="Qué tanto se mueven juntos tus activos en promedio, usando todo el historial disponible."
                colors={colors}
              />
            </PlusCard>

            <PlusCard colors={colors}>
              <DownsideCorrelationBars pairs={data.downside_correlation.pairs} average={data.downside_correlation.average} colors={colors} />
            </PlusCard>

            {data.diagnosis && (
              <>
                <PlusSectionLabel colors={colors}>Diagnóstico de diversificación</PlusSectionLabel>
                <DiagnosisCard diagnosis={data.diagnosis} colors={colors} />
              </>
            )}

            <PlusSectionLabel colors={colors}>Riesgo general</PlusSectionLabel>
            <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 16 }}>
              <RiskTile
                label="Volatilidad"
                value={data.risk.annualized_volatility_pct != null ? `${data.risk.annualized_volatility_pct.toFixed(1)}%` : "—"}
                explain="Mide cuánto han variado los rendimientos de tu portafolio combinado. Una volatilidad mayor implica fluctuaciones más pronunciadas."
                colors={colors}
              />
              <RiskTile
                label="Máx. caída histórica"
                value={data.risk.max_drawdown_pct != null ? `${data.risk.max_drawdown_pct.toFixed(1)}%` : "—"}
                color={colors.down}
                explain="La mayor caída que habría sufrido tu portafolio combinado desde un máximo histórico hasta un mínimo posterior."
                colors={colors}
              />
              <RiskTile
                label="Beta ponderado"
                value={data.risk.weighted_beta != null ? data.risk.weighted_beta.toFixed(2) : "—"}
                explain="Qué tan sensible es tu portafolio a los movimientos del mercado en general. Por encima de 1 implica más sensibilidad; por debajo, menos."
                colors={colors}
              />
            </View>

            <HowToInterpretPanel
              colors={colors}
              body="La correlación completa te dice si tus activos suelen moverse juntos en general. La correlación en caídas te dice algo más importante: si se mueven juntos específicamente cuando el mercado está cayendo, que es cuando la diversificación realmente importa. El diagnóstico combina ambas lecturas, junto con qué tan concentrado está tu portafolio, para explicarte qué tan protegido estás realmente — no es una predicción de lo que pasará, sino una lectura de cómo se comportaron tus activos en el pasado."
            />
          </>
        )}

        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim, marginTop: 4 }}>
          Basado en precios históricos reales ajustados por dividendos. No es una recomendación de inversión ni una
          garantía de resultados futuros.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}
