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
// REDISEÑO ARQUITECTÓNICO (2026-12-31, tercer incidente en producción):
// antes, "Tu portafolio" solo se mostraba cuando el análisis cuantitativo
// de correlación tenía éxito — un portafolio con pocas posiciones y una
// reciente mostraba "insufficient_data" y el usuario no podía ver NI
// SIQUIERA su propio portafolio. Diego: "SIEMPRE SIEMPRE SIEMPRE DEBE
// PODER LEER EL PORTAFOLIO DEL USUARIO". Ahora la respuesta separa dos
// capas con disponibilidad independiente: `positions`/`total_value`
// (SIEMPRE presente si hay posiciones, nunca depende de historial de
// precios) y `full_correlation`/`downside_correlation`/`risk` (análisis
// cuantitativo, cada bloque con su propio estado — uno insuficiente
// nunca bloquea a los demás ni al portafolio).
//
// Usa el tema estándar de la app (useTheme) — Diego revirtió la identidad
// "Institutional Intelligence" por consistencia visual (2026-12-31).
import React, { useCallback, useEffect, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { router, useLocalSearchParams } from "expo-router";
import StockAvatar from "../../src/components/StockAvatar";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { portfolioExposureApi, savedPortfoliosApi } from "../../src/lib/api";
import { PlusCard, PlusSectionLabel } from "../../src/components/plus/DemoBadge";
import { CorrelationList, type CorrelationPair } from "../../src/components/plus/CorrelationList";
import { CorrelationPairDetails, type PairInsight } from "../../src/components/plus/CorrelationPairDetails";
import { CorrelationSummaryText, type CorrelationSummaryData } from "../../src/components/plus/CorrelationSummaryText";
import { DownsideCorrelationBars } from "../../src/components/plus/DownsideCorrelationBars";
import { InfoTooltip } from "../../src/components/plus/InfoTooltip";
import { HowToInterpretPanel } from "../../src/components/plus/HowToInterpretPanel";
import { CORRELATION_RAMP } from "../../src/components/plus/theme";
import PortfolioLabBody from "../../src/components/etf/lab/PortfolioLabBody";

// "MODO HIPOTÉTICO" (Fase 5, 2027-01-01, paridad Web) — acento ámbar,
// deliberadamente distinto del verde de Nuvos Plus, para que nunca pueda
// confundirse con un dato real del patrimonio del usuario.
const HYPOTHETICAL_ACCENT = "#f59e0b";

type SavedPortfolioSummary = {
  portfolio_key: string;
  name: string;
  allocations: { ticker: string; weight_pct: number }[];
};

type Position = {
  ticker: string;
  name: string | null;
  shares: number | null;
  market_value: number | null;
  weight_pct: number | null;
  verifiable: boolean;
  unverifiable_reason: string | null;
};

type DownsideAPIPair = { a: string; b: string; value: number | null; insufficient_data: boolean; low_confidence?: boolean; n_months: number };
type CorrelationResponse = {
  status: "ok" | "insufficient_assets";
  positions: Position[];
  total_value: number | null;
  position_count: number;
  tickers: string[];
  weights: Record<string, number>;
  correlation_status?: "ok" | "insufficient_data";
  full_correlation: Record<string, Record<string, number | null>>;
  downside_correlation: { pairs: DownsideAPIPair[]; average: number | null; insufficient_data: boolean; preliminary?: boolean; computed_pairs?: number; total_pairs?: number; insufficient_pairs?: number };
  diagnosis: { finding: string; evidence: string; interpretation: string; implication: string; limitations: string } | null;
  concentrated_exposure?: { a: string; b: string; value: number; combined_weight_pct: number }[];
  risk_contributions?: { contributions_pct: Record<string, number>; portfolio_monthly_volatility_pct: number; covered_pairs: number; total_pairs: number } | null;
  correlation_insights: { pairs: PairInsight[]; summary: CorrelationSummaryData | null; considerations: string } | null;
  analysis_period: { start: string; end: string } | null;
  risk: {
    status: "ok" | "insufficient_data";
    annualized_volatility_pct: number | null;
    max_drawdown_pct: number | null;
    weighted_beta: number | null;
    excluded_tickers?: string[];
    volatility_explanation?: string;
    drawdown_explanation?: string;
    beta_explanation?: string;
  };
  source?: "real" | "hypothetical";
  portfolio_name?: string | null;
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

function DiagnosisCard({
  diagnosis, concentratedExposure, riskContributions, colors,
}: {
  diagnosis: NonNullable<CorrelationResponse["diagnosis"]>;
  concentratedExposure?: NonNullable<CorrelationResponse["concentrated_exposure"]>;
  riskContributions?: CorrelationResponse["risk_contributions"];
  colors: Colors;
}) {
  return (
    <PlusCard tint={colors.accent} colors={colors}>
      <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, color: colors.accent, marginBottom: 4 }}>
        El diferenciador de Nuvos Plus
      </Text>
      <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 6 }}>{diagnosis.finding}</Text>
      <Text style={{ fontSize: 11, lineHeight: 16, color: colors.accentLight, marginBottom: 6 }}><Text style={{ fontFamily: "DMSans_700Bold" }}>Datos que lo respaldan: </Text>{diagnosis.evidence}</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginBottom: 8 }}><Text style={{ fontFamily: "DMSans_700Bold", color: colors.textMuted }}>Qué significa: </Text>{diagnosis.interpretation}</Text>
      <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.accentLight, fontFamily: "DMSans_700Bold", marginBottom: 8 }}>{diagnosis.implication}</Text>

      {concentratedExposure && concentratedExposure.length > 0 && (
        <View style={{ backgroundColor: colors.cardElevated, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 9, marginBottom: 8 }}>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: colors.textMuted, marginBottom: 5 }}>Exposición conjunta a activos correlacionados</Text>
          {concentratedExposure.map((p) => (
            <Text key={`${p.a}-${p.b}`} style={{ fontSize: 11, lineHeight: 16, color: colors.textSub }}>
              {p.a} ↔ {p.b}: {p.value.toFixed(2)} de correlación, {p.combined_weight_pct.toFixed(0)}% del portafolio combinado.
            </Text>
          ))}
        </View>
      )}

      {riskContributions && (
        <View style={{ backgroundColor: colors.cardElevated, borderRadius: 10, borderWidth: 1, borderColor: colors.border, padding: 9, marginBottom: 8 }}>
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", color: colors.textMuted, marginBottom: 5 }}>
            Contribución de riesgo estimada (no solo peso nominal)
          </Text>
          {Object.entries(riskContributions.contributions_pct).sort((a, b) => b[1] - a[1]).map(([ticker, pct]) => (
            <View key={ticker} style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 }}>
              <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.textSub, width: 50 }}>{ticker}</Text>
              <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
                <View style={{ width: `${Math.max(0, Math.min(100, pct))}%`, height: "100%", backgroundColor: colors.accent }} />
              </View>
              <Text style={{ fontSize: 10.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, width: 36, textAlign: "right" }}>{pct.toFixed(0)}%</Text>
            </View>
          ))}
          {riskContributions.covered_pairs < riskContributions.total_pairs && (
            <Text style={{ fontSize: 9.5, lineHeight: 13, color: colors.textDim, marginTop: 3 }}>
              Calculado con {riskContributions.covered_pairs} de {riskContributions.total_pairs} pares con historial suficiente.
            </Text>
          )}
        </View>
      )}

      <Text style={{ fontSize: 10.5, lineHeight: 15, color: colors.textDim }}><Text style={{ fontFamily: "DMSans_700Bold" }}>Limitaciones: </Text>{diagnosis.limitations}</Text>
    </PlusCard>
  );
}

function formatMoney(value: number | null): string {
  if (value == null) return "—";
  return `$${value.toLocaleString("es-MX", { maximumFractionDigits: 0 })}`;
}

export default function PortfolioXRayScreen() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ tab?: string; source?: string; key?: string }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [data, setData] = useState<CorrelationResponse | null>(null);
  const [selectedPair, setSelectedPair] = useState<{ a: string; b: string } | null>(null);

  // Fase 5 (2027-01-01, paridad Web) — pestañas: correlación/riesgo del
  // portafolio (real o hipotético) vs. exposición y costos (ex-Portfolio
  // Lab, consolidado aquí). `?tab=lab` deep-linkea directo a la segunda.
  const [activeTab, setActiveTab] = useState<"correlacion" | "exposicion">(params.tab === "lab" ? "exposicion" : "correlacion");

  // Selector de fuente — real vs. hipotético guardado en Strategy Lab.
  // Nunca puede modificar el portafolio real: solo lee, nunca escribe.
  const [savedPortfolios, setSavedPortfolios] = useState<SavedPortfolioSummary[]>([]);
  const [source, setSource] = useState<"real" | "hypothetical">("real");
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);

  useEffect(() => {
    savedPortfoliosApi.list().then((res: any) => setSavedPortfolios(res.data)).catch(() => {});
  }, []);

  const loadReal = useCallback(() => {
    setLoading(true);
    setError(false);
    setSource("real");
    setActiveKey(null);
    portfolioExposureApi.getCorrelation("default")
      .then((res: any) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  const loadHypothetical = useCallback((sp: SavedPortfolioSummary) => {
    setLoading(true);
    setError(false);
    setSource("hypothetical");
    setActiveKey(sp.portfolio_key);
    setSourceMenuOpen(false);
    const allocations = Object.fromEntries(sp.allocations.map((a) => [a.ticker, a.weight_pct]));
    portfolioExposureApi.getHypotheticalCorrelation(allocations, sp.name)
      .then((res: any) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  const load = useCallback(() => {
    if (source === "hypothetical" && activeKey) {
      const sp = savedPortfolios.find((s) => s.portfolio_key === activeKey);
      if (sp) { loadHypothetical(sp); return; }
    }
    loadReal();
  }, [source, activeKey, savedPortfolios, loadHypothetical, loadReal]);

  // Deep-link desde Strategy Lab (?source=hypothetical&key=...) — solo se
  // resuelve una vez que la lista de guardados ya cargó.
  useEffect(() => {
    if (params.source === "hypothetical" && params.key && savedPortfolios.length > 0) {
      const sp = savedPortfolios.find((s) => s.portfolio_key === params.key);
      if (sp) { loadHypothetical(sp); return; }
    }
    if (data === null) loadReal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedPortfolios]);

  const hasPositions = !!data && data.position_count > 0;
  const canCorrelate = !!data && data.status === "ok"; // >= 2 activos verificables
  const selectedInsight: PairInsight | null = selectedPair && data?.correlation_insights
    ? data.correlation_insights.pairs.find((p) => (p.a === selectedPair.a && p.b === selectedPair.b) || (p.a === selectedPair.b && p.b === selectedPair.a)) ?? null
    : null;
  const topWeightPct = data && Object.keys(data.weights).length > 0 ? Math.max(...Object.values(data.weights)) * 100 : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["top", "left", "right"]}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderColor: colors.border }}>
        <TouchableOpacity onPress={() => router.back()} style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" }}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>Portfolio X-Ray</Text>
        <View style={{ width: 36 }} />
      </View>

      {/* Fase 5 — Portfolio Lab (antes /etf/lab) consolidado aquí como una
          segunda pestaña, sin perder ninguna de sus funciones. */}
      <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 12 }}>
        <TouchableOpacity
          onPress={() => setActiveTab("correlacion")}
          style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: activeTab === "correlacion" ? colors.accent : colors.bgRaised }}
        >
          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: activeTab === "correlacion" ? "#06120D" : colors.textSub }}>Correlación y riesgo</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setActiveTab("exposicion")}
          style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: activeTab === "exposicion" ? colors.accent : colors.bgRaised }}
        >
          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: activeTab === "exposicion" ? "#06120D" : colors.textSub }}>Exposición y costos</Text>
        </TouchableOpacity>
      </View>

      {activeTab === "exposicion" ? (
        <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
          <PortfolioLabBody />
        </ScrollView>
      ) : (
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        <Text style={{ fontSize: 13, color: colors.textSub, lineHeight: 18, marginBottom: 10 }}>
          Diagnóstico cuantitativo de tu portafolio: qué tan relacionados están tus activos, especialmente
          cuando el mercado cae.
        </Text>

        {/* Selector de fuente (Fase 5, paridad Web) — real vs. hipotético
            guardado en Strategy Lab. */}
        <TouchableOpacity
          onPress={() => setSourceMenuOpen((v) => !v)}
          style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.bgRaised, borderWidth: 1, borderColor: colors.border, marginBottom: 8 }}
        >
          {source === "hypothetical" && <Ionicons name="flask-outline" size={13} color={HYPOTHETICAL_ACCENT} />}
          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>
            {source === "real" ? "Mi portafolio real" : (data?.portfolio_name || "Portafolio hipotético")}
          </Text>
          <Ionicons name="chevron-down" size={13} color={colors.textMuted} />
        </TouchableOpacity>
        {sourceMenuOpen && (
          <View style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgRaised, marginBottom: 10, overflow: "hidden" }}>
            <TouchableOpacity onPress={() => { setSourceMenuOpen(false); loadReal(); }} style={{ paddingHorizontal: 12, paddingVertical: 10 }}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: source === "real" ? colors.accent : colors.text }}>Mi portafolio real</Text>
            </TouchableOpacity>
            {savedPortfolios.map((sp) => (
              <TouchableOpacity key={sp.portfolio_key} onPress={() => loadHypothetical(sp)} style={{ paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: 1, borderColor: colors.border }}>
                <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: source === "hypothetical" && activeKey === sp.portfolio_key ? HYPOTHETICAL_ACCENT : colors.text }}>{sp.name}</Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity onPress={() => { setSourceMenuOpen(false); router.push("/plus/simulator" as any); }} style={{ paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: 1, borderColor: colors.border }}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.accent }}>+ Crear portafolio hipotético</Text>
            </TouchableOpacity>
          </View>
        )}

        {source === "hypothetical" && !loading && !error && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 10, borderRadius: 10, backgroundColor: `${HYPOTHETICAL_ACCENT}1A`, borderWidth: 1, borderColor: `${HYPOTHETICAL_ACCENT}55`, marginBottom: 14 }}>
            <Ionicons name="flask-outline" size={14} color={HYPOTHETICAL_ACCENT} />
            <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: HYPOTHETICAL_ACCENT, flex: 1 }}>
              MODO HIPOTÉTICO{data?.portfolio_name ? ` · ${data.portfolio_name}` : ""} — este análisis no es tu portafolio real, no puede modificarlo.
            </Text>
          </View>
        )}

        {loading && (
          <View style={{ alignItems: "center", paddingVertical: 40 }}>
            <ActivityIndicator color={colors.accent} />
          </View>
        )}

        {!loading && error && (
          <PlusCard colors={colors}>
            <Text style={{ fontSize: 12.5, color: colors.textSub, marginBottom: 8 }}>No pudimos analizar tu portafolio en este momento.</Text>
            <TouchableOpacity onPress={load}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.accent }}>Reintentar</Text>
            </TouchableOpacity>
          </PlusCard>
        )}

        {!loading && !error && data && !hasPositions && (
          <PlusCard colors={colors}>
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
              Todavía no tienes posiciones registradas en tu portafolio. Agrega al menos una posición en Patrimonio y
              vuelve aquí para ver tu diagnóstico.
            </Text>
          </PlusCard>
        )}

        {/* Tu portafolio — SIEMPRE visible si hay posiciones, sin importar si
            el análisis cuantitativo de correlación pudo calcularse. */}
        {!loading && !error && data && hasPositions && (
          <>
            <PlusCard colors={colors} tint={source === "hypothetical" ? HYPOTHETICAL_ACCENT : undefined}>
              <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
                <PlusSectionLabel colors={colors}>{source === "hypothetical" ? "Portafolio hipotético" : "Tu portafolio"}</PlusSectionLabel>
                {source === "real" && <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>{formatMoney(data.total_value)}</Text>}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {data.positions.map((p) => (
                  <View key={p.ticker} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <StockAvatar ticker={p.ticker} size={22} />
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>
                      {p.ticker}{p.weight_pct != null ? ` · ${p.weight_pct.toFixed(0)}%` : ""}
                    </Text>
                  </View>
                ))}
              </View>
            </PlusCard>

            {!canCorrelate && (
              <PlusCard colors={colors}>
                <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
                  Necesitas al menos 2 posiciones verificables para calcular correlación y diversificación.
                  {data.risk.status === "ok" ? " Mientras tanto, abajo tienes el riesgo general de tu posición actual." : " Agrega otra posición verificable para desbloquear este análisis."}
                </Text>
              </PlusCard>
            )}

            {canCorrelate && (
              <>
                {data.correlation_status === "insufficient_data" && (
                  <PlusCard colors={colors} tint="#f59e0b">
                    <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
                      Todavía no hay suficientes meses de historial compartido entre tus activos para calcular
                      correlación de forma confiable. Esto mejora solo con el tiempo, conforme se acumule historial
                      de precios.
                    </Text>
                  </PlusCard>
                )}

                <PlusCard colors={colors}>
                  <CorrelationLegend colors={colors} />
                  <CorrelationList
                    pairs={toPairs(data.tickers, data.full_correlation)}
                    title="Correlación completa"
                    helpText="Qué tanto se mueven juntos tus activos en promedio, usando todo el historial disponible."
                    colors={colors}
                    selectedPair={selectedPair}
                    onPairPress={(a, b) => setSelectedPair((prev) => (prev && ((prev.a === a && prev.b === b) || (prev.a === b && prev.b === a)) ? null : { a, b }))}
                  />
                  {selectedInsight && data.correlation_insights && (
                    <>
                      <CorrelationPairDetails
                        insight={selectedInsight}
                        period={data.analysis_period}
                        considerations={data.correlation_insights.considerations}
                        colors={colors}
                      />
                      <TouchableOpacity
                        onPress={() => router.push({ pathname: "/etf/correlation-intelligence", params: { module: "3", pair: `${selectedInsight.a}-${selectedInsight.b}` } } as any)}
                        style={{ marginTop: -4, marginBottom: 10 }}
                      >
                        <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.accent }}>Profundizar en Correlation Intelligence →</Text>
                      </TouchableOpacity>
                    </>
                  )}
                  {data.correlation_insights?.summary && (
                    <CorrelationSummaryText summary={data.correlation_insights.summary} topWeightPct={topWeightPct} colors={colors} />
                  )}
                </PlusCard>

                <PlusCard colors={colors}>
                  <DownsideCorrelationBars
                    pairs={data.downside_correlation.pairs.map((p) => ({ a: p.a, b: p.b, value: p.value, lowConfidence: p.low_confidence, insufficientData: p.insufficient_data }))}
                    average={data.downside_correlation.average}
                    preliminary={data.downside_correlation.preliminary}
                    computedPairs={data.downside_correlation.computed_pairs}
                    totalPairs={data.downside_correlation.total_pairs}
                    colors={colors}
                  />
                </PlusCard>

                {data.diagnosis && (
                  <>
                    <PlusSectionLabel colors={colors}>Diagnóstico de diversificación</PlusSectionLabel>
                    <DiagnosisCard
                      diagnosis={data.diagnosis}
                      concentratedExposure={data.concentrated_exposure}
                      riskContributions={data.risk_contributions}
                      colors={colors}
                    />
                  </>
                )}
              </>
            )}

            <PlusSectionLabel colors={colors}>Riesgo general</PlusSectionLabel>
            {data.risk.status === "ok" ? (
              <>
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 8 }}>
                  <RiskTile
                    label="Volatilidad"
                    value={data.risk.annualized_volatility_pct != null ? `${data.risk.annualized_volatility_pct.toFixed(1)}%` : "—"}
                    explain="Mide cuánto han variado los rendimientos de tu portafolio combinado. Una volatilidad mayor implica fluctuaciones más pronunciadas. Necesita suficientes días de historial; si no, se muestra '—'."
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
                <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 10 }}>
                  <Text style={{ width: "31%", fontSize: 9.5, lineHeight: 13, color: colors.textDim }}>{data.risk.volatility_explanation}</Text>
                  <Text style={{ width: "31%", fontSize: 9.5, lineHeight: 13, color: colors.textDim }}>{data.risk.drawdown_explanation}</Text>
                  <Text style={{ width: "31%", fontSize: 9.5, lineHeight: 13, color: colors.textDim }}>{data.risk.beta_explanation}</Text>
                </View>
                {data.risk.excluded_tickers && data.risk.excluded_tickers.length > 0 && (
                  <Text style={{ fontSize: 11, lineHeight: 16, color: colors.textDim, marginBottom: 16 }}>
                    {data.risk.excluded_tickers.join(", ")} {data.risk.excluded_tickers.length === 1 ? "no entra" : "no entran"} en este cálculo por un hueco en su historial de precios — el resto de tu portafolio sí se analizó.
                  </Text>
                )}
              </>
            ) : (
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginBottom: 16 }}>
                No hay suficiente historial todavía para calcular el riesgo del portafolio.
              </Text>
            )}

            {canCorrelate && (
              <>
                <HowToInterpretPanel
                  colors={colors}
                  body="La correlación completa te dice si tus activos suelen moverse juntos en general. La correlación en caídas te dice algo más importante: si se mueven juntos específicamente cuando el mercado está cayendo, que es cuando la diversificación realmente importa. El diagnóstico combina ambas lecturas, junto con qué tan concentrado está tu portafolio, para explicarte qué tan protegido estás realmente — no es una predicción de lo que pasará, sino una lectura de cómo se comportaron tus activos en el pasado."
                />
                <TouchableOpacity
                  onPress={() => router.push("/etf/correlation-intelligence" as any)}
                  style={{ marginTop: 4, marginBottom: 14, borderRadius: 12, borderWidth: 1, borderColor: "rgba(22,163,74,0.32)", backgroundColor: "#020c06", padding: 12 }}
                >
                  <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: "#4ADE80", marginBottom: 2 }}>Correlation Intelligence →</Text>
                  <Text style={{ fontSize: 10.5, color: "#9CB3A3" }}>Entiende cómo se relacionan tus inversiones en menos de 2 minutos</Text>
                </TouchableOpacity>
              </>
            )}
          </>
        )}

        <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim, marginTop: 4 }}>
          {source === "hypothetical"
            ? "Basado en precios históricos reales, pero para una combinación hipotética de activos — no tu portafolio real. No es una recomendación de inversión ni una garantía de resultados futuros."
            : "Basado en precios históricos reales ajustados por dividendos. No es una recomendación de inversión ni una garantía de resultados futuros."}
        </Text>
      </ScrollView>
      )}
    </SafeAreaView>
  );
}
