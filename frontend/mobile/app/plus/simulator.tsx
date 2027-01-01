// Nuvos Plus — Strategy Lab (rediseño 2026-12-30, Diego: "diseño
// extraordinario... que ayude a entender riesgos, escenarios y
// estrategias"). Paridad con frontend/web/src/app/plus/simulator/page.tsx
// — mismo backend (POST /api/portfolio-exposure/strategy-simulation),
// que ahora también devuelve benchmarks (SPY, 60/40), stress_tests (2
// crisis históricas reales) y risk_profile (perfil de riesgo declarado
// del usuario vs. la volatilidad resultante).
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ScrollView, ActivityIndicator, StyleSheet, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Polyline, Line as SvgLine, Text as SvgText } from "react-native-svg";
import Slider from "@react-native-community/slider";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { etfApi, portfolioExposureApi, savedPortfoliosApi } from "../../src/lib/api";
import StockAvatar from "../../src/components/StockAvatar";
import { GlowCard, DiagIconDot } from "../../src/components/subvaluadas/companyDiagnosticShared";
import {
  addPosition, createEmptyPortfolio, isReadyToAnalyze, removePosition, setWeight,
  weightSum, MAX_LAB_POSITIONS, type LabPortfolio,
} from "../../src/lib/portfolioLab";

// Fase 5 (2027-01-01, paridad Web) — portafolios hipotéticos guardables.
type SavedPortfolio = {
  portfolio_key: string;
  name: string;
  allocations: { ticker: string; weight_pct: number }[];
  initial_capital: number | null;
  monthly_contribution: number | null;
  period: Period | null;
  rebalance_frequency: RebalanceFrequency | null;
};
import { assetColor } from "../../src/components/plus/theme";
import { DemoBadge, PlusCard } from "../../src/components/plus/DemoBadge";
import { ReturnHistogramSmallMultiples, type HistogramSeries } from "../../src/components/plus/ReturnHistogram";
import { InfoTooltip } from "../../src/components/plus/InfoTooltip";
import { HowToInterpretPanel } from "../../src/components/plus/HowToInterpretPanel";

// Retornos mensuales derivados de la MISMA serie real que ya devuelve el
// backend (twrr.index / benchmarks[...].index) — no son datos inventados,
// es el mismo índice normalizado, solo reexpresado mes a mes para el
// histograma. Luego se agrupan en buckets de ancho fijo (2 puntos
// porcentuales) para el componente de small-multiples.
function monthlyReturnsFromIndex(index: { value: number }[] | undefined): number[] {
  if (!index || index.length < 2) return [];
  const out: number[] = [];
  for (let i = 1; i < index.length; i++) {
    const prev = index[i - 1].value;
    if (prev) out.push(((index[i].value - prev) / prev) * 100);
  }
  return out;
}

function bucketReturns(returns: number[]): { rangeLabel: string; count: number }[] | null {
  if (returns.length < 2) return null;
  const BUCKET_WIDTH = 2;
  const min = Math.floor(Math.min(...returns) / BUCKET_WIDTH) * BUCKET_WIDTH;
  const max = Math.ceil(Math.max(...returns) / BUCKET_WIDTH) * BUCKET_WIDTH;
  const buckets: { rangeLabel: string; count: number }[] = [];
  for (let start = min; start < max; start += BUCKET_WIDTH) {
    buckets.push({ rangeLabel: `${start.toFixed(0)}`, count: 0 });
  }
  returns.forEach((r) => {
    const idx = Math.min(buckets.length - 1, Math.max(0, Math.floor((r - min) / BUCKET_WIDTH)));
    buckets[idx].count += 1;
  });
  return buckets;
}

const DEBOUNCE_MS = 350;
const GREEN = "#22c55e";
const RED = "#ef4444";
const SPY_COLOR = "#6EA8FE";
const BLEND_COLOR = "#F0B429";
const DONUT_PALETTE = ["#00e887", "#8FD7C4", SPY_COLOR, BLEND_COLOR, "#F87171", "#C084FC", "#FB923C", "#34D399", "#F472B6", "#60A5FA"];

type Period = "1y" | "3y" | "5y" | "10y";
type RebalanceFrequency = "none" | "monthly" | "quarterly" | "annual";
type IndexPoint = { date: string; value: number };
type TwrrStats = {
  index?: IndexPoint[];
  cagr_pct: number | null;
  annualized_volatility_pct: number | null;
  maximum_drawdown_pct: number | null;
  sharpe_ratio: number | null;
  assumed_risk_free_rate_pct: number;
};
type BenchmarkResult = (TwrrStats & { status: "ok" }) | { status: "unavailable"; reason: string };
type StressTest =
  | { status: "ok"; label_es: string; label_en: string; start_date: string; end_date: string; return_pct: number; maximum_drawdown_pct: number | null }
  | { status: "unavailable"; reason: string; label_es: string; label_en: string };
type RiskProfile = {
  declared_risk_tolerance: string | null;
  cohort: "conservative" | "moderate" | "aggressive";
  typical_volatility_band_pct: { low: number; high: number };
  volatility_vs_profile: "lower_than_typical" | "typical" | "higher_than_typical" | null;
  note_es: string; note_en: string;
};
type SimResponse = {
  status: "ok" | "unavailable";
  reason?: string;
  ticker?: string;
  twrr?: TwrrStats;
  money_weighted?: {
    series: IndexPoint[];
    total_contributed: number;
    final_value: number;
    total_growth_pct: number | null;
  };
  benchmarks?: { sp500: BenchmarkResult; classic_60_40: BenchmarkResult };
  stress_tests?: { covid_crash_2020: StressTest; bear_market_2022: StressTest };
  risk_profile?: RiskProfile;
};

function fmtPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
}
function pctColor(v: number | null | undefined, muted: string): string {
  if (v === null || v === undefined) return muted;
  return v >= 0 ? GREEN : RED;
}
function fmtMoney(v: number): string {
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

// Separador de miles mientras se escribe (Diego, 2026-12-30: "$10,000" en
// vez de "10000") — el estado guarda solo dígitos crudos, esto es
// puramente de presentación.
function formatDigitsWithCommas(digits: string): string {
  if (!digits) return "";
  return parseInt(digits, 10).toLocaleString("en-US");
}

function MoneyField({ value, onChangeText, colors }: { value: string; onChangeText: (digits: string) => void; colors: Colors }) {
  return (
    <View style={{ position: "relative", justifyContent: "center" }}>
      <Text style={{ position: "absolute", left: 12, fontSize: 13, fontFamily: "DMSans_600SemiBold", color: colors.textMuted, zIndex: 1 }}>$</Text>
      <TextInput
        value={formatDigitsWithCommas(value)}
        onChangeText={(t) => onChangeText(t.replace(/[^\d]/g, ""))}
        keyboardType="number-pad"
        style={[st.input, { backgroundColor: colors.cardElevated, borderColor: colors.border, color: colors.text, paddingLeft: 22 }]}
      />
    </View>
  );
}

function Pill({ label, selected, onPress, colors }: { label: string; selected: boolean; onPress: () => void; colors: Colors }) {
  return (
    <TouchableOpacity onPress={onPress} style={[st.pill, { backgroundColor: selected ? colors.accent : colors.cardElevated, borderColor: selected ? colors.accent : colors.border }]}>
      <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: selected ? "#06120D" : colors.textSub }}>{label}</Text>
    </TouchableOpacity>
  );
}

function Tile({ tint, border, children }: { tint: string; border: string; children: React.ReactNode }) {
  return <View style={[st.tile, { borderColor: border, backgroundColor: `${tint}0d` }]}>{children}</View>;
}

function fieldLabel(color: string) { return { fontSize: 11, fontFamily: "DMSans_700Bold" as const, textTransform: "uppercase" as const, letterSpacing: 0.3, color }; }
function sectionLabel(color: string) { return { fontSize: 11, fontFamily: "DMSans_700Bold" as const, textTransform: "uppercase" as const, letterSpacing: 0.3, color, marginBottom: 10 }; }
function tileLabel(color: string) { return { fontSize: 10, fontFamily: "DMSans_700Bold" as const, textTransform: "uppercase" as const, color, marginBottom: 3 }; }

function AddTickerSearch({ portfolio, onAdd, colors, t }: { portfolio: LabPortfolio; onAdd: (ticker: string) => void; colors: Colors; t: (k: string, o?: any) => string }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ symbol: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  function handleChange(v: string) {
    setQ(v);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (v.trim().length < 1) { setResults([]); return; }
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      etfApi.search(v, 8, 0).then((res: any) => setResults(res.data.results ?? [])).catch(() => setResults([])).finally(() => setLoading(false));
    }, DEBOUNCE_MS);
  }

  if (portfolio.positions.length >= MAX_LAB_POSITIONS) {
    return <Text style={{ fontSize: 12, color: colors.textMuted }}>{t("plus.simulator.maxPositionsReached", { max: MAX_LAB_POSITIONS })}</Text>;
  }

  return (
    <View>
      <View style={[st.searchRow, { borderColor: colors.border, backgroundColor: colors.cardElevated }]}>
        <Ionicons name="search" size={15} color={colors.textMuted} />
        <TextInput
          value={q}
          onChangeText={handleChange}
          placeholder={t("plus.simulator.addEtfPlaceholder")}
          placeholderTextColor={colors.textMuted}
          style={{ flex: 1, fontSize: 13.5, color: colors.text, marginLeft: 6 }}
        />
        {loading && <ActivityIndicator size="small" color={colors.textMuted} />}
      </View>
      {results.map((r) => {
        const already = portfolio.positions.some((p) => p.ticker === r.symbol.toUpperCase());
        return (
          <TouchableOpacity
            key={r.symbol}
            disabled={already}
            onPress={() => { onAdd(r.symbol); setQ(""); setResults([]); }}
            style={[st.resultRow, { borderColor: colors.border, opacity: already ? 0.4 : 1 }]}
          >
            <StockAvatar ticker={r.symbol} size={24} />
            <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginLeft: 8 }}>{r.symbol}</Text>
            <Text numberOfLines={1} style={{ fontSize: 12, color: colors.textSub, marginLeft: 8, flex: 1 }}>{r.name}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

function AllocationDonut({ portfolio }: { portfolio: LabPortfolio }) {
  // Sin conic-gradient en RN: una fila de barras apiladas (mismo dato,
  // sin dependencia nueva) cumple el mismo propósito — ver la mezcla de
  // un vistazo antes de correr la simulación.
  if (portfolio.positions.length === 0) return null;
  let acc = 0;
  return (
    <View style={{ marginBottom: 10 }}>
      <View style={{ flexDirection: "row", height: 10, borderRadius: 6, overflow: "hidden", marginBottom: 8 }}>
        {portfolio.positions.map((p, i) => {
          acc += p.weightPct;
          return <View key={p.ticker} style={{ width: `${p.weightPct}%`, backgroundColor: DONUT_PALETTE[i % DONUT_PALETTE.length] }} />;
        })}
        {acc < 100 && <View style={{ width: `${100 - acc}%`, backgroundColor: "#ffffff22" }} />}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        {portfolio.positions.map((p, i) => (
          <View key={p.ticker} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: DONUT_PALETTE[i % DONUT_PALETTE.length] }} />
            <Text style={{ fontSize: 10.5, fontFamily: "DMSans_600SemiBold", color: "#9aa5b1" }}>{p.ticker} · {p.weightPct.toFixed(0)}%</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

// Hasta 3 series ya indexadas ~100 en t0 (misma ventana) — por posición,
// no por fecha exacta, igual que la versión web. §2.C del brief: tocar la
// gráfica revela fecha y valor exacto de cada serie en ese punto — mismo
// periodo y mismos supuestos para estrategia y benchmark (comparten el
// mismo índice de posiciones, nunca recortados por separado).
function ComparisonChart({ series, dates, colors }: { series: { label: string; color: string; values: number[] }[]; dates: string[]; colors: Colors }) {
  const usable = series.filter((s) => s.values.length >= 2);
  const [touchIdx, setTouchIdx] = useState<number | null>(null);
  if (usable.length === 0) return null;
  const width = 300, height = 160, rightMargin = 56, topMargin = 6, bottomMargin = 6;
  const plotW = width - rightMargin, plotH = height - topMargin - bottomMargin;
  const allValues = usable.flatMap((s) => s.values);
  const min = Math.min(...allValues), max = Math.max(...allValues), range = max - min || 1;
  const yFor = (v: number) => topMargin + plotH - ((v - min) / range) * plotH;
  const n = usable[0].values.length;

  function handleTouch(locationX: number) {
    const idx = Math.max(0, Math.min(n - 1, Math.round((locationX / plotW) * (n - 1))));
    setTouchIdx(idx);
  }

  return (
    <View>
      <View
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(e) => handleTouch(e.nativeEvent.locationX)}
        onResponderMove={(e) => handleTouch(e.nativeEvent.locationX)}
        onResponderRelease={() => setTouchIdx(null)}
      >
        <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
          <SvgLine x1={0} x2={plotW} y1={yFor(100)} y2={yFor(100)} stroke={colors.border} strokeWidth={1} strokeDasharray="3,4" />
          {touchIdx !== null && (
            <SvgLine x1={(touchIdx / (n - 1)) * plotW} x2={(touchIdx / (n - 1)) * plotW} y1={topMargin} y2={topMargin + plotH} stroke={colors.textMuted} strokeWidth={1} strokeDasharray="2,3" />
          )}
          {usable.map((s) => {
            const pts = s.values.map((v, i) => `${(i / (s.values.length - 1)) * plotW},${yFor(v)}`).join(" ");
            const endY = yFor(s.values[s.values.length - 1]);
            return (
              <React.Fragment key={s.label}>
                <Polyline points={pts} fill="none" stroke={s.color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
                <SvgText x={plotW + 4} y={endY + 3} fontSize={8.5} fontWeight="700" fill={s.color}>{s.label}</SvgText>
              </React.Fragment>
            );
          })}
        </Svg>
      </View>
      {touchIdx !== null && dates[touchIdx] && (
        <View style={{ marginTop: 6, padding: 8, borderRadius: 8, backgroundColor: colors.cardElevated, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", color: colors.textMuted, marginBottom: 3 }}>{dates[touchIdx]}</Text>
          {usable.map((s) => (
            <Text key={s.label} style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: s.color }}>{s.label}: {s.values[touchIdx].toFixed(1)}</Text>
          ))}
        </View>
      )}
    </View>
  );
}

function StatCard({ label, value, color, explanation, vsLabel, vsBetter, colors }: {
  label: string; value: string; color: string; explanation: string; vsLabel?: string; vsBetter?: boolean | null; colors: Colors;
}) {
  return (
    <Tile tint={colors.accent} border={colors.border}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginBottom: 3 }}>
        <Text style={tileLabel(colors.textMuted)}>{label}</Text>
        <InfoTooltip colors={colors} text={explanation} iconSize={11} />
      </View>
      <Text style={[st.tileValue, { color }]}>{value}</Text>
      {vsLabel && vsBetter !== null && vsBetter !== undefined && (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 3, marginTop: 2 }}>
          <Ionicons name={vsBetter ? "trending-up" : "trending-down"} size={10} color={vsBetter ? GREEN : RED} />
          <Text style={{ fontSize: 9.5, fontFamily: "DMSans_700Bold", color: vsBetter ? GREEN : RED }}>{vsLabel}</Text>
        </View>
      )}
    </Tile>
  );
}

// Jerarquía de resultados (§2.B del brief): crecimiento, riesgo y peor
// caída son los tres indicadores con prioridad visual — más grandes que
// las métricas complementarias de abajo, nunca solo otra fila igual.
function PrimaryTile({ label, value, color, explanation, colors }: { label: string; value: string; color: string; explanation: string; colors: Colors }) {
  return (
    <View style={{ flex: 1, minWidth: 100, borderWidth: 1, borderRadius: 14, borderColor: colors.border, backgroundColor: `${colors.accent}0d`, padding: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 5 }}>
        <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, color: colors.textMuted }}>{label}</Text>
        <InfoTooltip colors={colors} text={explanation} iconSize={12} />
      </View>
      <Text style={{ fontSize: 21, fontFamily: "DMSans_800ExtraBold", color }}>{value}</Text>
    </View>
  );
}

function RiskProfileCallout({ riskProfile, colors, t }: { riskProfile: RiskProfile; colors: Colors; t: (k: string, o?: any) => string }) {
  const statusColor = riskProfile.volatility_vs_profile === "higher_than_typical" ? "#F0B429"
    : riskProfile.volatility_vs_profile === "lower_than_typical" ? SPY_COLOR
    : GREEN;
  const statusLabel = riskProfile.volatility_vs_profile
    ? t(`plus.simulator.riskProfile.status.${riskProfile.volatility_vs_profile}`)
    : t("plus.simulator.riskProfile.status.unknown");
  return (
    <GlowCard colors={colors} tint={statusColor} style={{ marginBottom: 14 }}>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <DiagIconDot name="shield-outline" color={statusColor} size={28} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 2 }}>
            {t("plus.simulator.riskProfile.title", { cohort: t(`plus.simulator.riskProfile.cohort.${riskProfile.cohort}`) })}
          </Text>
          <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: statusColor, marginBottom: 4 }}>{statusLabel}</Text>
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.textSub, marginBottom: 6 }}>
            {t("plus.simulator.riskProfile.bandText", { low: riskProfile.typical_volatility_band_pct.low, high: riskProfile.typical_volatility_band_pct.high })}
          </Text>
          <Text style={{ fontSize: 10, lineHeight: 14, color: colors.textDim }}>{riskProfile.note_es}</Text>
        </View>
      </View>
    </GlowCard>
  );
}

function StressTestCard({ test, colors, t }: { test: StressTest; colors: Colors; t: (k: string, o?: any) => string }) {
  if (test.status !== "ok") {
    return (
      <Tile tint={colors.border} border={colors.border}>
        <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.textSub, marginBottom: 4 }}>{test.label_es}</Text>
        <Text style={{ fontSize: 10, color: colors.textDim }}>{t("plus.simulator.stressTests.unavailable")}</Text>
      </Tile>
    );
  }
  return (
    <Tile tint={RED} border={colors.border}>
      <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.text, marginBottom: 5 }}>{test.label_es}</Text>
      <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: pctColor(test.return_pct, colors.textMuted) }}>{fmtPct(test.return_pct, 1)}</Text>
      {test.maximum_drawdown_pct !== null && (
        <Text style={{ fontSize: 10, fontFamily: "DMSans_600SemiBold", color: colors.textDim, marginTop: 1 }}>
          {t("plus.simulator.stressTests.maxDrawdown", { pct: Math.abs(test.maximum_drawdown_pct).toFixed(1) })}
        </Text>
      )}
    </Tile>
  );
}

function buildNarrative(result: SimResponse, t: (k: string, o?: any) => string): string[] {
  const lines: string[] = [];
  const twrr = result.twrr;
  const sp500 = result.benchmarks?.sp500;
  if (twrr?.cagr_pct != null && sp500?.status === "ok" && sp500.cagr_pct != null) {
    const diff = twrr.cagr_pct - sp500.cagr_pct;
    lines.push(diff >= 0
      ? t("plus.simulator.narrative.beatSp500", { diff: Math.abs(diff).toFixed(1) })
      : t("plus.simulator.narrative.behindSp500", { diff: Math.abs(diff).toFixed(1) }));
  }
  if (twrr?.annualized_volatility_pct != null && sp500?.status === "ok" && sp500.annualized_volatility_pct != null) {
    const diff = twrr.annualized_volatility_pct - sp500.annualized_volatility_pct;
    if (Math.abs(diff) > 1) {
      lines.push(diff > 0
        ? t("plus.simulator.narrative.moreVolatileThanSp500", { diff: Math.abs(diff).toFixed(1) })
        : t("plus.simulator.narrative.lessVolatileThanSp500", { diff: Math.abs(diff).toFixed(1) }));
    }
  }
  const bear = result.stress_tests?.bear_market_2022;
  if (bear?.status === "ok") lines.push(t("plus.simulator.narrative.bearMarketFact", { pct: Math.abs(bear.return_pct).toFixed(1) }));
  if (result.risk_profile?.volatility_vs_profile === "higher_than_typical") lines.push(t("plus.simulator.narrative.riskAboveProfile"));
  return lines;
}

export default function PortfolioSimulatorScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [portfolio, setPortfolio] = useState<LabPortfolio>(() => createEmptyPortfolio("Estrategia"));
  const [initialCapital, setInitialCapital] = useState("10000");
  const [monthlyContribution, setMonthlyContribution] = useState("0");
  const [period, setPeriod] = useState<Period>("5y");
  const [rebalanceFrequency, setRebalanceFrequency] = useState<RebalanceFrequency>("none");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SimResponse | null>(null);

  // Fase 5 (2027-01-01, paridad Web) — portafolios hipotéticos guardables.
  // `loadedKey` null = estrategia nueva/sin guardar; con un guardado
  // cargado, "Guardar" actualiza ese registro en vez de crear uno nuevo.
  // Nunca toca el portafolio real del usuario.
  const [savedPortfolios, setSavedPortfolios] = useState<SavedPortfolio[]>([]);
  const [savedLoading, setSavedLoading] = useState(true);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [realPortfolioBusy, setRealPortfolioBusy] = useState(false);

  // Fase 6 (2027-01-01, paridad Web) — comparación lado a lado de 2
  // portafolios guardados. Reutiliza strategySimulation sin cambios.
  const [compareAKey, setCompareAKey] = useState<string>("");
  const [compareBKey, setCompareBKey] = useState<string>("");
  const [compareAResult, setCompareAResult] = useState<SimResponse | null>(null);
  const [compareBResult, setCompareBResult] = useState<SimResponse | null>(null);
  const [compareLoading, setCompareLoading] = useState(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const initialCapitalNum = parseFloat(initialCapital) || 0;
  const sum = weightSum(portfolio);
  const ready = isReadyToAnalyze(portfolio) && initialCapitalNum > 0;

  useEffect(() => {
    savedPortfoliosApi.list()
      .then((res: any) => setSavedPortfolios(res.data))
      .catch(() => {})
      .finally(() => setSavedLoading(false));
  }, []);

  function loadSavedPortfolio(sp: SavedPortfolio) {
    setPortfolio({
      id: sp.portfolio_key,
      name: sp.name,
      positions: sp.allocations.map((a) => ({ ticker: a.ticker, weightPct: a.weight_pct })),
    });
    if (sp.initial_capital != null) setInitialCapital(String(sp.initial_capital));
    if (sp.monthly_contribution != null) setMonthlyContribution(String(sp.monthly_contribution));
    if (sp.period) setPeriod(sp.period);
    if (sp.rebalance_frequency) setRebalanceFrequency(sp.rebalance_frequency);
    setLoadedKey(sp.portfolio_key);
    setResult(null);
    setSaveError(null);
  }

  async function saveCurrentStrategy(asNew: boolean) {
    if (!ready) return;
    setSaveBusy(true);
    setSaveError(null);
    const name = portfolio.name.trim() || "Mi estrategia";
    const body = {
      name,
      allocations: portfolio.positions.map((p) => ({ ticker: p.ticker, weight_pct: p.weightPct })),
      initial_capital: initialCapitalNum,
      monthly_contribution: parseFloat(monthlyContribution) || 0,
      period,
      rebalance_frequency: rebalanceFrequency,
    };
    try {
      if (loadedKey && !asNew) {
        const res = await savedPortfoliosApi.update(loadedKey, body);
        setSavedPortfolios((prev) => prev.map((sp) => (sp.portfolio_key === loadedKey ? res.data : sp)));
      } else {
        const res = await savedPortfoliosApi.create(body);
        setSavedPortfolios((prev) => [res.data, ...prev]);
        setLoadedKey(res.data.portfolio_key);
      }
    } catch (err: any) {
      setSaveError(err?.response?.data?.detail || "No se pudo guardar el portafolio. Intenta de nuevo.");
    } finally {
      setSaveBusy(false);
    }
  }

  async function duplicateSavedPortfolio(key: string) {
    try {
      const res = await savedPortfoliosApi.duplicate(key);
      setSavedPortfolios((prev) => [res.data, ...prev]);
    } catch {
      setSaveError("No se pudo duplicar el portafolio guardado.");
    }
  }

  async function deleteSavedPortfolio(key: string) {
    try {
      await savedPortfoliosApi.remove(key);
      setSavedPortfolios((prev) => prev.filter((sp) => sp.portfolio_key !== key));
      if (loadedKey === key) setLoadedKey(null);
    } catch {
      setSaveError("No se pudo eliminar el portafolio guardado.");
    }
  }

  // "Empezar desde mi portafolio real" — lee las posiciones ya calculadas
  // por Portfolio X-Ray (mismo endpoint, ningún cálculo nuevo) y las copia
  // a una canasta editable en memoria. Nunca escribe en user_portfolio ni
  // en ningún portafolio guardado — es solo un punto de partida.
  async function startFromRealPortfolio() {
    setRealPortfolioBusy(true);
    setSaveError(null);
    try {
      const res = await portfolioExposureApi.getCorrelation();
      const real = (res.data?.positions ?? [])
        .filter((p: { verifiable: boolean; weight_pct: number | null }) => p.verifiable && p.weight_pct != null)
        .sort((a: { weight_pct: number }, b: { weight_pct: number }) => b.weight_pct - a.weight_pct)
        .slice(0, MAX_LAB_POSITIONS);
      if (real.length === 0) {
        setSaveError("No encontramos posiciones verificables en tu portafolio real todavía.");
        return;
      }
      const total = real.reduce((s: number, p: { weight_pct: number }) => s + p.weight_pct, 0);
      const rescaled: { ticker: string; weightPct: number }[] = real.map((p: { ticker: string; weight_pct: number }) => ({
        ticker: p.ticker,
        weightPct: Math.round((p.weight_pct / total) * 100 * 10) / 10,
      }));
      const drift = Math.round((100 - rescaled.reduce((s: number, p: { weightPct: number }) => s + p.weightPct, 0)) * 10) / 10;
      if (drift !== 0) {
        let largest = 0;
        for (let i = 1; i < rescaled.length; i++) if (rescaled[i].weightPct > rescaled[largest].weightPct) largest = i;
        rescaled[largest].weightPct = Math.round((rescaled[largest].weightPct + drift) * 10) / 10;
      }
      setPortfolio({ id: `from-real-${Date.now()}`, name: "Desde mi portafolio real", positions: rescaled });
      setLoadedKey(null);
      setResult(null);
    } catch {
      setSaveError("No se pudo cargar tu portafolio real. Intenta de nuevo.");
    } finally {
      setRealPortfolioBusy(false);
    }
  }

  async function simulateSavedPortfolio(sp: SavedPortfolio): Promise<SimResponse> {
    const allocations: Record<string, number> = {};
    sp.allocations.forEach((a) => { allocations[a.ticker] = a.weight_pct; });
    const cap = sp.initial_capital ?? 10000;
    const contrib = sp.monthly_contribution ?? 0;
    const per = sp.period ?? "5y";
    const reb = sp.rebalance_frequency ?? "none";
    let res = await portfolioExposureApi.strategySimulation(allocations, cap, contrib, per, reb);
    if (res.data?.status === "unavailable") {
      res = await portfolioExposureApi.strategySimulation(allocations, cap, contrib, per, reb);
    }
    return res.data;
  }

  async function runComparison() {
    const a = savedPortfolios.find((sp) => sp.portfolio_key === compareAKey);
    const b = savedPortfolios.find((sp) => sp.portfolio_key === compareBKey);
    if (!a || !b) return;
    setCompareLoading(true);
    setCompareError(null);
    setCompareAResult(null);
    setCompareBResult(null);
    try {
      const [resA, resB] = await Promise.all([simulateSavedPortfolio(a), simulateSavedPortfolio(b)]);
      setCompareAResult(resA);
      setCompareBResult(resB);
    } catch {
      setCompareError("No se pudo comparar estos portafolios. Intenta de nuevo.");
    } finally {
      setCompareLoading(false);
    }
  }

  async function runSimulation() {
    if (!ready) return;
    setLoading(true);
    setError(null);
    setResult(null);
    const allocations: Record<string, number> = {};
    portfolio.positions.forEach((p) => { allocations[p.ticker] = p.weightPct; });
    try {
      let res = await portfolioExposureApi.strategySimulation(
        allocations, initialCapitalNum, parseFloat(monthlyContribution) || 0, period, rebalanceFrequency
      );
      // "unavailable" is a 200, not an HTTP error — getWithRetry/postWithRetry
      // never see it, so one silent retry covers a transient FMP hiccup
      // before any failure state ever reaches the user.
      if (res.data?.status === "unavailable") {
        res = await portfolioExposureApi.strategySimulation(
          allocations, initialCapitalNum, parseFloat(monthlyContribution) || 0, period, rebalanceFrequency
        );
      }
      setResult(res.data);
    } catch {
      setError(t("plus.simulator.error"));
    } finally {
      setLoading(false);
    }
  }

  const comparisonSeries = useMemo(() => {
    if (!result?.twrr?.index) return [];
    const series: { label: string; color: string; values: number[] }[] = [
      { label: t("plus.simulator.chart.yourStrategy"), color: "#00e887", values: result.twrr.index.map((p) => p.value) },
    ];
    const sp500 = result.benchmarks?.sp500;
    if (sp500?.status === "ok" && sp500.index) series.push({ label: "S&P 500", color: SPY_COLOR, values: sp500.index.map((p) => p.value) });
    const blend = result.benchmarks?.classic_60_40;
    if (blend?.status === "ok" && blend.index) series.push({ label: "60/40", color: BLEND_COLOR, values: blend.index.map((p) => p.value) });
    return series;
  }, [result, t]);

  const comparisonDates = useMemo(() => result?.twrr?.index?.map((p) => p.date) ?? [], [result]);

  // §2.A: frase que describe la estrategia construida, se recalcula sola
  // cuando cambian activos/pesos — ningún paso nuevo para el usuario.
  const strategyExplanation = useMemo(() => {
    if (portfolio.positions.length === 0) return null;
    const list = portfolio.positions.map((p) => `${p.weightPct.toFixed(0)}% ${p.ticker}`).join(", ");
    return t("plus.simulator.strategyExplanation", { list });
  }, [portfolio.positions, t]);

  const narrative = useMemo(() => (result?.status === "ok" ? buildNarrative(result, t) : []), [result, t]);

  // Histogramas de distribución mensual — derivados de las MISMAS series
  // reales ya traídas arriba para el comparativo (no una llamada nueva,
  // no datos inventados). "Tu estrategia" siempre entra si hay índice;
  // los benchmarks solo si el backend los marcó "ok".
  const histogramSeries = useMemo((): HistogramSeries[] => {
    if (!result?.twrr?.index) return [];
    const out: HistogramSeries[] = [
      { ticker: t("plus.simulator.chart.yourStrategy"), color: colors.accent, buckets: bucketReturns(monthlyReturnsFromIndex(result.twrr.index)) },
    ];
    const sp500 = result.benchmarks?.sp500;
    if (sp500?.status === "ok" && sp500.index) out.push({ ticker: "S&P 500", color: assetColor(0), buckets: bucketReturns(monthlyReturnsFromIndex(sp500.index)) });
    const blend = result.benchmarks?.classic_60_40;
    if (blend?.status === "ok" && blend.index) out.push({ ticker: "60/40", color: assetColor(1), buckets: bucketReturns(monthlyReturnsFromIndex(blend.index)) });
    return out;
  }, [result, t]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }} edges={["top", "left", "right"]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]}>{t("plus.simulator.title")}</Text>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
        <Text style={{ fontSize: 13, color: colors.textSub, marginBottom: 14, lineHeight: 18 }}>{t("plus.simulator.subtitle")}</Text>

        {/* Fase 5 (2027-01-01, paridad Web) — portafolios hipotéticos
            guardados: cargar/duplicar/eliminar. Nunca toca el portafolio
            real del usuario. */}
        {(savedPortfolios.length > 0 || savedLoading) && (
          <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <Text style={sectionLabel(colors.textMuted)}>Mis portafolios guardados</Text>
              <Text style={{ fontSize: 10.5, color: colors.textMuted }}>({savedPortfolios.length}/10)</Text>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {savedPortfolios.map((sp) => {
                const active = loadedKey === sp.portfolio_key;
                return (
                  <View
                    key={sp.portfolio_key}
                    style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 10, paddingRight: 6, paddingVertical: 6, borderRadius: 999, backgroundColor: active ? `${colors.accent}1F` : colors.cardElevated, borderWidth: 1, borderColor: active ? colors.accent : colors.border }}
                  >
                    <TouchableOpacity onPress={() => loadSavedPortfolio(sp)}>
                      <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>{sp.name}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => duplicateSavedPortfolio(sp.portfolio_key)}>
                      <Ionicons name="copy-outline" size={13} color={colors.textMuted} />
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => deleteSavedPortfolio(sp.portfolio_key)}>
                      <Ionicons name="trash-outline" size={13} color={colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                );
              })}
            </View>
          </GlowCard>
        )}

        {/* Comparar portafolios guardados — Fase 6 (2027-01-01, paridad
            Web). Solo visible con 2+ guardados; cada lado corre su propia
            strategySimulation con sus propios parámetros guardados. */}
        {savedPortfolios.length >= 2 && (
          <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
            <Text style={[sectionLabel(colors.textMuted), { marginBottom: 8 }]}>Comparar portafolios guardados</Text>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginBottom: 6 }}>Portafolio A</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
              {savedPortfolios.map((sp) => (
                <Pill key={sp.portfolio_key} label={sp.name} selected={compareAKey === sp.portfolio_key} onPress={() => setCompareAKey(sp.portfolio_key)} colors={colors} />
              ))}
            </View>
            <Text style={{ fontSize: 11, color: colors.textMuted, marginBottom: 6 }}>Portafolio B</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 12 }}>
              {savedPortfolios.map((sp) => (
                <Pill key={sp.portfolio_key} label={sp.name} selected={compareBKey === sp.portfolio_key} onPress={() => setCompareBKey(sp.portfolio_key)} colors={colors} />
              ))}
            </View>
            <TouchableOpacity
              onPress={runComparison}
              disabled={!compareAKey || !compareBKey || compareAKey === compareBKey || compareLoading}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.accent, opacity: !compareAKey || !compareBKey || compareAKey === compareBKey || compareLoading ? 0.4 : 1 }}
            >
              {compareLoading ? <ActivityIndicator size="small" color="#06120D" /> : <Ionicons name="git-compare-outline" size={14} color="#06120D" />}
              <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: "#06120D" }}>Comparar</Text>
            </TouchableOpacity>
            {compareAKey && compareBKey && compareAKey === compareBKey && (
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 8 }}>Elige dos portafolios distintos para compararlos.</Text>
            )}
            {compareError && (
              <Text style={{ fontSize: 11, color: RED, marginTop: 8 }}>{compareError}</Text>
            )}
            {compareAResult && compareBResult && (() => {
              const aName = savedPortfolios.find((sp) => sp.portfolio_key === compareAKey)?.name ?? "A";
              const bName = savedPortfolios.find((sp) => sp.portfolio_key === compareBKey)?.name ?? "B";
              const rows: { label: string; a: string; b: string; aVal: number | null; bVal: number | null; higherIsBetter: boolean }[] = [
                { label: "CAGR", a: fmtPct(compareAResult.twrr?.cagr_pct), b: fmtPct(compareBResult.twrr?.cagr_pct), aVal: compareAResult.twrr?.cagr_pct ?? null, bVal: compareBResult.twrr?.cagr_pct ?? null, higherIsBetter: true },
                { label: "Volatilidad anualizada", a: fmtPct(compareAResult.twrr?.annualized_volatility_pct), b: fmtPct(compareBResult.twrr?.annualized_volatility_pct), aVal: compareAResult.twrr?.annualized_volatility_pct ?? null, bVal: compareBResult.twrr?.annualized_volatility_pct ?? null, higherIsBetter: false },
                { label: "Máxima caída", a: fmtPct(compareAResult.twrr?.maximum_drawdown_pct), b: fmtPct(compareBResult.twrr?.maximum_drawdown_pct), aVal: compareAResult.twrr?.maximum_drawdown_pct ?? null, bVal: compareBResult.twrr?.maximum_drawdown_pct ?? null, higherIsBetter: true },
                { label: "Sharpe", a: compareAResult.twrr?.sharpe_ratio != null ? compareAResult.twrr.sharpe_ratio.toFixed(2) : "—", b: compareBResult.twrr?.sharpe_ratio != null ? compareBResult.twrr.sharpe_ratio.toFixed(2) : "—", aVal: compareAResult.twrr?.sharpe_ratio ?? null, bVal: compareBResult.twrr?.sharpe_ratio ?? null, higherIsBetter: true },
                { label: "Valor final", a: compareAResult.money_weighted ? fmtMoney(compareAResult.money_weighted.final_value) : "—", b: compareBResult.money_weighted ? fmtMoney(compareBResult.money_weighted.final_value) : "—", aVal: compareAResult.money_weighted?.final_value ?? null, bVal: compareBResult.money_weighted?.final_value ?? null, higherIsBetter: true },
                { label: "Crecimiento total", a: fmtPct(compareAResult.money_weighted?.total_growth_pct, 1), b: fmtPct(compareBResult.money_weighted?.total_growth_pct, 1), aVal: compareAResult.money_weighted?.total_growth_pct ?? null, bVal: compareBResult.money_weighted?.total_growth_pct ?? null, higherIsBetter: true },
              ];
              return (
                <View style={{ marginTop: 14 }}>
                  {(compareAResult.status === "unavailable" || compareBResult.status === "unavailable") && (
                    <Text style={{ fontSize: 11, color: colors.textMuted, marginBottom: 10 }}>Uno de los dos portafolios no pudo simularse con datos suficientes — los valores faltantes se muestran como "—".</Text>
                  )}
                  <View style={{ flexDirection: "row", marginBottom: 6 }}>
                    <View style={{ flex: 1 }} />
                    <Text style={{ flex: 1, fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: colors.text, textAlign: "center" }} numberOfLines={1}>{aName}</Text>
                    <Text style={{ flex: 1, fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: colors.text, textAlign: "center" }} numberOfLines={1}>{bName}</Text>
                  </View>
                  {rows.map((r) => {
                    const aBetter = r.aVal != null && r.bVal != null && (r.higherIsBetter ? r.aVal > r.bVal : r.aVal < r.bVal);
                    const bBetter = r.aVal != null && r.bVal != null && (r.higherIsBetter ? r.bVal > r.aVal : r.bVal < r.aVal);
                    return (
                      <View key={r.label} style={{ flexDirection: "row", alignItems: "center", marginBottom: 6 }}>
                        <Text style={{ flex: 1, fontSize: 11, color: colors.textSub }}>{r.label}</Text>
                        <Text style={{ flex: 1, fontSize: 12, fontFamily: "DMSans_700Bold", color: aBetter ? GREEN : colors.text, textAlign: "center" }}>{r.a}</Text>
                        <Text style={{ flex: 1, fontSize: 12, fontFamily: "DMSans_700Bold", color: bBetter ? GREEN : colors.text, textAlign: "center" }}>{r.b}</Text>
                      </View>
                    );
                  })}
                </View>
              );
            })()}
          </GlowCard>
        )}

        <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 }}>
            <Ionicons name="pencil-outline" size={14} color={colors.textMuted} />
            <TextInput
              value={portfolio.name}
              onChangeText={(v) => setPortfolio((p) => ({ ...p, name: v }))}
              placeholder="Nombre de la estrategia"
              placeholderTextColor={colors.textMuted}
              style={{ flex: 1, fontSize: 13.5, fontFamily: "DMSans_700Bold", color: colors.text }}
            />
            <TouchableOpacity
              onPress={startFromRealPortfolio}
              disabled={realPortfolioBusy}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.cardElevated }}
            >
              {realPortfolioBusy ? <ActivityIndicator size="small" color={colors.textMuted} /> : <Ionicons name="wallet-outline" size={13} color={colors.textMuted} />}
              <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.textMuted }}>Desde mi real</Text>
            </TouchableOpacity>
          </View>
          <AllocationDonut portfolio={portfolio} />
          {portfolio.positions.map((pos, i) => (
            <View key={pos.ticker} style={st.weightRow}>
              <StockAvatar ticker={pos.ticker} size={28} />
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text, width: 56, marginLeft: 8 }}>{pos.ticker}</Text>
              <Slider
                style={{ flex: 1, height: 32 }}
                minimumValue={0} maximumValue={100} step={0.5}
                value={pos.weightPct}
                minimumTrackTintColor={DONUT_PALETTE[i % DONUT_PALETTE.length]}
                maximumTrackTintColor={colors.border}
                thumbTintColor={Platform.OS === "android" ? DONUT_PALETTE[i % DONUT_PALETTE.length] : undefined}
                onValueChange={(w: number) => setPortfolio((p) => setWeight(p, pos.ticker, w))}
              />
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: DONUT_PALETTE[i % DONUT_PALETTE.length], width: 48, textAlign: "right" }}>{pos.weightPct.toFixed(1)}%</Text>
              <TouchableOpacity onPress={() => setPortfolio((p) => removePosition(p, pos.ticker))} style={{ marginLeft: 6 }}>
                <Ionicons name="trash-outline" size={15} color={colors.textMuted} />
              </TouchableOpacity>
            </View>
          ))}
          <View style={{ marginTop: portfolio.positions.length > 0 ? 8 : 0 }}>
            <AddTickerSearch portfolio={portfolio} onAdd={(ticker) => setPortfolio((p) => addPosition(p, ticker))} colors={colors} t={t as any} />
          </View>
          {portfolio.positions.length > 0 && (
            <Text style={{ fontSize: 11.5, marginTop: 8, color: Math.abs(sum - 100) <= 0.5 ? colors.textSub : RED }}>
              {t("plus.simulator.weightSum", { sum: sum.toFixed(1) })}
            </Text>
          )}
          {strategyExplanation && (
            <Text style={{ fontSize: 11.5, lineHeight: 16, marginTop: 8, color: colors.textSub }}>{strategyExplanation}</Text>
          )}

          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderColor: colors.border }}>
            <TouchableOpacity
              onPress={() => saveCurrentStrategy(false)}
              disabled={!ready || saveBusy}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.accent, opacity: !ready || saveBusy ? 0.4 : 1 }}
            >
              {saveBusy ? <ActivityIndicator size="small" color="#06120D" /> : <Ionicons name="save-outline" size={14} color="#06120D" />}
              <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: "#06120D" }}>{loadedKey ? "Guardar cambios" : "Guardar"}</Text>
            </TouchableOpacity>
            {loadedKey && (
              <TouchableOpacity
                onPress={() => saveCurrentStrategy(true)}
                disabled={!ready || saveBusy}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: colors.cardElevated, borderWidth: 1, borderColor: colors.border, opacity: !ready || saveBusy ? 0.4 : 1 }}
              >
                <Ionicons name="copy-outline" size={14} color={colors.text} />
                <Text style={{ fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>Guardar como nueva</Text>
              </TouchableOpacity>
            )}
          </View>
          {saveError && (
            <Text style={{ fontSize: 11, color: RED, marginTop: 8 }}>{saveError}</Text>
          )}
          {loadedKey && (
            <TouchableOpacity
              onPress={() => router.push({ pathname: "/etf/xray", params: { source: "hypothetical", key: loadedKey } } as any)}
              style={{ marginTop: 10, borderRadius: 12, borderWidth: 1, borderColor: "rgba(22,163,74,0.32)", backgroundColor: "#020c06", padding: 12 }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Ionicons name="grid-outline" size={14} color="#4ADE80" />
                <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: "#4ADE80" }}>Analizar diversificación y riesgo →</Text>
              </View>
              <Text style={{ fontSize: 10.5, color: "#9CB3A3", marginTop: 2 }}>Portfolio X-Ray</Text>
            </TouchableOpacity>
          )}
        </GlowCard>

        <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
          <Text style={fieldLabel(colors.textMuted)}>{t("plus.simulator.initialCapital")}</Text>
          <MoneyField value={initialCapital} onChangeText={setInitialCapital} colors={colors} />
          <Text style={[fieldLabel(colors.textMuted), { marginTop: 10 }]}>{t("plus.simulator.monthlyContribution")}</Text>
          <MoneyField value={monthlyContribution} onChangeText={setMonthlyContribution} colors={colors} />

          <Text style={[fieldLabel(colors.textMuted), { marginTop: 10, marginBottom: 6 }]}>{t("plus.simulator.period")}</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {(["1y", "3y", "5y", "10y"] as Period[]).map((p) => (
              <Pill key={p} label={t(`plus.simulator.periodOptions.${p}`)} selected={period === p} onPress={() => setPeriod(p)} colors={colors} />
            ))}
          </View>

          <Text style={[fieldLabel(colors.textMuted), { marginTop: 10, marginBottom: 6 }]}>{t("plus.simulator.rebalanceFrequency")}</Text>
          <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
            {(["none", "monthly", "quarterly", "annual"] as RebalanceFrequency[]).map((f) => (
              <Pill key={f} label={t(`plus.simulator.rebalanceOptions.${f}`)} selected={rebalanceFrequency === f} onPress={() => setRebalanceFrequency(f)} colors={colors} />
            ))}
          </View>

          <TouchableOpacity
            onPress={runSimulation}
            disabled={!ready || loading}
            style={[st.runBtn, { backgroundColor: colors.accent, opacity: !ready || loading ? 0.5 : 1 }]}
          >
            {loading ? <ActivityIndicator color="#06120D" /> : <Ionicons name="trending-up" size={16} color="#06120D" />}
            <Text style={st.runBtnText}>{loading ? t("plus.simulator.running") : t("plus.simulator.run")}</Text>
          </TouchableOpacity>
        </GlowCard>

        {error && (
          <View style={[st.errorBox, { flexDirection: "column", alignItems: "flex-start" }]}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <Ionicons name="warning-outline" size={14} color={RED} />
              <Text style={{ fontSize: 12, color: RED, marginLeft: 6, flex: 1 }}>{error}</Text>
            </View>
            <TouchableOpacity onPress={runSimulation} disabled={loading} style={{ marginTop: 8 }}>
              <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: RED, textDecorationLine: "underline" }}>{t("plus.simulator.retry")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {result?.status === "unavailable" && (
          <View style={[st.errorBox, { flexDirection: "column", alignItems: "flex-start" }]}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <Ionicons name="warning-outline" size={14} color={RED} />
              <Text style={{ fontSize: 12, color: RED, marginLeft: 6, flex: 1 }}>
                {t(`plus.simulator.unavailableReason.${result.reason}`, { ticker: result.ticker, defaultValue: t("plus.simulator.unavailable") })}
              </Text>
            </View>
            <TouchableOpacity onPress={runSimulation} disabled={loading} style={{ marginTop: 8 }}>
              <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: RED, textDecorationLine: "underline" }}>{t("plus.simulator.retry")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {result?.status === "ok" && result.money_weighted && result.twrr && (
          <>
            {narrative.length > 0 && (
              <GlowCard colors={colors} tint={colors.accent} strong style={{ marginBottom: 14 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
                  <DiagIconDot name="sparkles-outline" color={colors.accent} size={26} />
                  <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text, flex: 1 }}>{t("plus.simulator.narrative.title")}</Text>
                </View>
                {narrative.map((line, i) => (
                  <Text key={i} style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginBottom: 4 }}>• {line}</Text>
                ))}
              </GlowCard>
            )}

            {comparisonSeries.length > 1 && (
              <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
                <Text style={sectionLabel(colors.textMuted)}>{t("plus.simulator.chart.title")}</Text>
                <Text style={{ fontSize: 10.5, lineHeight: 14, color: colors.textDim, marginBottom: 2 }}>{t("plus.simulator.chart.subtitle")}</Text>
                <Text style={{ fontSize: 10, lineHeight: 13, color: colors.textDim, marginBottom: 10, fontStyle: "italic" }}>{t("plus.simulator.chartTooltipHint")}</Text>
                <ComparisonChart series={comparisonSeries} dates={comparisonDates} colors={colors} />
              </GlowCard>
            )}

            <GlowCard colors={colors} tint={colors.accent} strong style={{ marginBottom: 14 }}>
              <Text style={sectionLabel(colors.textMuted)}>{t("plus.simulator.primary.title")}</Text>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <PrimaryTile
                  colors={colors}
                  label={t("plus.simulator.primary.growth")}
                  value={fmtPct(result.money_weighted.total_growth_pct, 1)}
                  color={pctColor(result.money_weighted.total_growth_pct, colors.textMuted)}
                  explanation={t("plus.simulator.explain.growth")}
                />
                <PrimaryTile
                  colors={colors}
                  label={t("plus.simulator.primary.risk")}
                  value={fmtPct(result.twrr.annualized_volatility_pct)}
                  color={colors.text}
                  explanation={t("plus.simulator.explain.volatility")}
                />
                <PrimaryTile
                  colors={colors}
                  label={t("plus.simulator.primary.worstDrawdown")}
                  value={fmtPct(result.twrr.maximum_drawdown_pct)}
                  color={pctColor(result.twrr.maximum_drawdown_pct, colors.textMuted)}
                  explanation={t("plus.simulator.explain.maxDrawdown")}
                />
              </View>
            </GlowCard>

            <HowToInterpretPanel
              colors={colors}
              title={t("plus.simulator.howToInterpret.title")}
              body={t("plus.simulator.howToInterpret.body")}
            />

            <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
              <Text style={sectionLabel(colors.textMuted)}>{t("plus.simulator.secondaryTitle")}</Text>
              <View style={{ flexDirection: "row", gap: 10, flexWrap: "wrap" }}>
                <StatCard
                  colors={colors}
                  label={t("plus.simulator.cagr")}
                  value={fmtPct(result.twrr.cagr_pct)}
                  color={pctColor(result.twrr.cagr_pct, colors.textMuted)}
                  explanation={t("plus.simulator.explain.cagr")}
                  vsLabel={result.benchmarks?.sp500.status === "ok" && result.benchmarks.sp500.cagr_pct != null && result.twrr.cagr_pct != null
                    ? t("plus.simulator.vsSp500", { diff: Math.abs(result.twrr.cagr_pct - result.benchmarks.sp500.cagr_pct).toFixed(1) }) : undefined}
                  vsBetter={result.benchmarks?.sp500.status === "ok" && result.benchmarks.sp500.cagr_pct != null && result.twrr.cagr_pct != null
                    ? result.twrr.cagr_pct >= result.benchmarks.sp500.cagr_pct : null}
                />
                <StatCard colors={colors} label={t("plus.simulator.sharpe")} value={result.twrr.sharpe_ratio != null ? result.twrr.sharpe_ratio.toFixed(2) : "—"} color={colors.text} explanation={t("plus.simulator.explain.sharpe")} />
              </View>
              {result.twrr.sharpe_ratio != null && (
                <Text style={{ fontSize: 10.5, lineHeight: 14, marginTop: 10, color: colors.textDim }}>
                  {t("plus.simulator.sharpeAssumption", { rate: result.twrr.assumed_risk_free_rate_pct })}
                </Text>
              )}
              <Text style={{ fontSize: 10.5, lineHeight: 14, marginTop: 4, color: colors.textDim }}>{t("plus.simulator.twrrNote")}</Text>
            </GlowCard>

            {result.risk_profile && <RiskProfileCallout riskProfile={result.risk_profile} colors={colors} t={t as any} />}

            {result.stress_tests && (
              <GlowCard colors={colors} tint={RED} style={{ marginBottom: 14 }}>
                <Text style={sectionLabel(colors.textMuted)}>{t("plus.simulator.stressTests.title")}</Text>
                <Text style={{ fontSize: 10.5, lineHeight: 14, color: colors.textDim, marginBottom: 10 }}>{t("plus.simulator.stressTests.subtitle")}</Text>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <StressTestCard test={result.stress_tests.covid_crash_2020} colors={colors} t={t as any} />
                  <StressTestCard test={result.stress_tests.bear_market_2022} colors={colors} t={t as any} />
                </View>
              </GlowCard>
            )}

            <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
              <Text style={sectionLabel(colors.textMuted)}>{t("plus.simulator.resultTitle")}</Text>
              <View style={{ flexDirection: "row", gap: 10 }}>
                <Tile tint={colors.accent} border={colors.border}>
                  <Text style={tileLabel(colors.textMuted)}>{t("plus.simulator.finalValue")}</Text>
                  <Text style={[st.tileValue, { color: colors.text }]}>{fmtMoney(result.money_weighted.final_value)}</Text>
                </Tile>
                <Tile tint={colors.accent} border={colors.border}>
                  <Text style={tileLabel(colors.textMuted)}>{t("plus.simulator.totalContributed")}</Text>
                  <Text style={[st.tileValue, { color: colors.text }]}>{fmtMoney(result.money_weighted.total_contributed)}</Text>
                </Tile>
                <Tile tint={colors.accent} border={colors.border}>
                  <Text style={tileLabel(colors.textMuted)}>{t("plus.simulator.totalGrowth")}</Text>
                  <Text style={[st.tileValue, { color: pctColor(result.money_weighted.total_growth_pct, colors.textMuted) }]}>{fmtPct(result.money_weighted.total_growth_pct, 1)}</Text>
                </Tile>
              </View>
              <Text style={{ fontSize: 10.5, lineHeight: 14, marginTop: 10, color: colors.textDim }}>{t("plus.simulator.moneyWeightedNote")}</Text>
            </GlowCard>

            {/* Distribución de retornos mensuales — derivada de las series
                reales ya traídas arriba, no datos de demostración. */}
            {histogramSeries.length > 0 && (
              <GlowCard colors={colors} tint={colors.accent} style={{ marginBottom: 14 }}>
                <ReturnHistogramSmallMultiples series={histogramSeries} periodLabel={t(`plus.simulator.periodOptions.${period}`)} colors={colors} showDemoBadge={false} />
              </GlowCard>
            )}

            {/* Vista previa de Fase 4 — alcance todavía pendiente de
                Strategy Lab (reinversión de dividendos); no conectada a
                ningún cálculo nuevo. La comparación de portafolios (la
                otra vista previa que vivía aquí) ya es real — ver la
                tarjeta "Comparar portafolios guardados" arriba. */}
            <PlusCard tint={colors.accent} colors={colors}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <DiagIconDot name="repeat-outline" color={colors.accent} size={26} />
                  <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>Reinversión de dividendos</Text>
                </View>
                <DemoBadge label="Vista previa" colors={colors} />
              </View>
              <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.textSub, marginLeft: 34 }}>
                Próximamente podrás elegir si los dividendos de cada activo se reinvierten automáticamente dentro de la simulación o se contabilizan aparte.
              </Text>
            </PlusCard>
          </>
        )}

        <Text style={{ fontSize: 10.5, lineHeight: 15, color: colors.textDim, marginBottom: 20 }}>{t("plus.simulator.disclaimer")}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 10 },
  backBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 15.5, fontFamily: "DMSans_800ExtraBold" },
  weightRow: { flexDirection: "row", alignItems: "center", paddingVertical: 4 },
  searchRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 9 },
  resultRow: { flexDirection: "row", alignItems: "center", paddingVertical: 8, borderBottomWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, marginTop: 6 },
  pill: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1 },
  runBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 14, paddingVertical: 12, marginTop: 14 },
  runBtnText: { color: "#06120D", fontFamily: "DMSans_800ExtraBold", fontSize: 13.5 },
  errorBox: { flexDirection: "row", alignItems: "center", padding: 10, borderRadius: 12, backgroundColor: "#ef444422", marginBottom: 14 },
  tile: { flex: 1, minWidth: 90, borderWidth: 1, borderRadius: 12, padding: 10 },
  tileValue: { fontSize: 16, fontFamily: "DMSans_800ExtraBold" },
});
