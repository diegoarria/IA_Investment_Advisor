// Fase 9C §5: Comparador de ETFs — mismo contrato que
// frontend/web/src/app/etf/compare/page.tsx (GET /api/etf/compare).
// Nunca afirma que un ETF es "mejor" — solo re-presenta diferencias
// concretas que el backend ya validó (comparison.py). Rendimiento
// histórico solo se compara si el backend confirma moneda y fechas
// efectivas idénticas; cada rendimiento individual conserva sus datos.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ScrollView, ActivityIndicator, StyleSheet, SafeAreaView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { etfApi, portfolioExposureApi } from "../../src/lib/api";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import { createRequestGuard } from "../../src/lib/requestGuard";
import { addToCompareSelection, removeFromCompareSelection, canCompare, MAX_COMPARE } from "../../src/lib/etfCompareSelection";
import { formatWeightPct, formatExpenseRatioPct, costTierColor, formatUsdCompact } from "../../src/lib/etfFormat";
import StockAvatar from "../../src/components/StockAvatar";

const GOLD = "#00e887";
const DEBOUNCE_MS = 350;
const TICKER_COLORS = [GOLD, "#60a5fa", "#f0b429", "#8fd7c4", "#f87171"]; // 5 colores — paridad con MAX_COMPARE=5

type Insight = { category: string; text: string; supporting_data: Record<string, unknown> };
type EtfSummary = {
  ticker: string;
  identification: { name?: string | null; etf_company?: string | null; exchange?: string | null; domicile?: string | null; quote_currency?: string | null };
  costs: { expense_ratio_pct: number | null; cost_tier: string | null; nav_currency?: string | null; aum_usd?: number | null };
  exposure: { holdings_count: number | null };
  diversification: { by_sector: { top1_name: string | null }; by_country: { top1_name: string | null } };
  performance: {
    ytd_pct: number | null; ytd_start_date: string | null; ytd_end_date: string | null;
    one_year_pct: number | null; one_year_start_date: string | null; one_year_end_date: string | null;
    three_year_pct: number | null; three_year_start_date: string | null; three_year_end_date: string | null;
    five_year_pct: number | null; five_year_start_date: string | null; five_year_end_date: string | null;
    ten_year_pct: number | null; ten_year_start_date: string | null; ten_year_end_date: string | null;
    max_pct: number | null; max_start_date: string | null; max_end_date: string | null; max_is_full_history: boolean; currency?: string | null;
  };
  risk?: { annualized_volatility_pct: number | null; maximum_drawdown_pct: number | null; period_start: string | null; period_end: string | null; observations: number; updated_at: number | null; sufficient_history: boolean; currency?: string | null } | null;
  data_quality?: { structural_fetched_at?: number | null; price_fetched_at?: number | null };
};
type WeightRow = { name: string } & Record<string, number | null | string>;
type ExposureBlock = {
  sector_exposure?: { coverage_pct?: number | null; comparison_complete?: boolean };
  geographic_exposure?: { equity_domicile_coverage_pct?: number | null; etf_underlying_coverage_pct?: number | null; equity_domicile_comparison_complete?: boolean; etf_underlying_comparison_complete?: boolean };
};
type CompareResponse = {
  tickers: string[];
  etfs: EtfSummary[];
  unavailable: { ticker: string; reason: string }[];
  comparison_ready: boolean;
  exposure_comparison: { sectors: WeightRow[]; countries: WeightRow[] };
  comparison_summary: string | null;
  comparison_insights: Insight[];
  performance_note: string;
  performance_comparisons: Record<string, { comparable: boolean; reason: string; currency: string | null; start_date: string | null; end_date: string | null; spread_pct_points: number | null }>;
};

export default function EtfCompareScreen() {
  const params = useLocalSearchParams<{ tickers?: string }>();
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const st = useMemo(() => styles(colors), [colors]);
  const na = t("etf.detail.notAvailable");
  const portfolioId = usePortfolioStore((s) => s.activePortfolioId);
  const portfolioCurrency = usePortfolioStore((s) => s.portfolioCurrency);

  const [selected, setSelected] = useState<string[]>(() =>
    params.tickers ? params.tickers.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean).slice(0, MAX_COMPARE) : []
  );
  const [selectionError, setSelectionError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ symbol: string; name?: string }[] | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [result, setResult] = useState<CompareResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [perfOpen, setPerfOpen] = useState(false);
  const [simAmount, setSimAmount] = useState("1000");
  const [simResults, setSimResults] = useState<Record<string, any>>({});
  const [simFailed, setSimFailed] = useState<string[]>([]);
  const [simLoading, setSimLoading] = useState(false);
  const guardRef = useRef(createRequestGuard());

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    if (!q) { setSearchResults(null); return; }
    debounceRef.current = setTimeout(() => {
      etfApi.search(q, 30).then((res) => setSearchResults(res.data?.results ?? [])).catch(() => setSearchResults([]));
    }, DEBOUNCE_MS);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [query]);

  const runCompare = () => {
    if (!canCompare(selected)) return;
    const reqId = guardRef.current.next();
    setLoading(true);
    setError(false);
    etfApi.compare(selected, i18n.language === "en" ? "en" : "es")
      .then((res) => { if (guardRef.current.isCurrent(reqId)) setResult(res.data); })
      .catch(() => { if (guardRef.current.isCurrent(reqId)) { setResult(null); setError(true); } })
      .finally(() => { if (guardRef.current.isCurrent(reqId)) setLoading(false); });
  };

  // Precarga desde la ficha (?tickers=A,B) — se corre una sola vez al
  // montar, nunca automáticamente ante cada cambio de selección.
  useEffect(() => {
    if (selected.length >= 2) runCompare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addTicker = (tk: string) => {
    const r = addToCompareSelection(selected, tk, MAX_COMPARE);
    setSelected(r.selected);
    setSelectionError(r.error);
    setQuery("");
    setSearchResults(null);
    if (r.error) setTimeout(() => setSelectionError(null), 2500);
  };
  const removeTicker = (tk: string) => {
    setSelected((prev) => removeFromCompareSelection(prev, tk));
    setResult(null);
  };

  const colorFor = (ticker: string) => TICKER_COLORS[selected.indexOf(ticker)] ?? colors.textMuted;

  // Paridad Web (page.tsx's comparableFeeDifference): solo se calcula si
  // el backend reportó la comisión de TODOS los ETFs comparados — nunca
  // una diferencia parcial a partir de los que sí tienen dato.
  const feeValues = result?.etfs.map((etf) => etf.costs.expense_ratio_pct) ?? [];
  const comparableFeeDifference = feeValues.length >= 2 && feeValues.every((v) => v != null)
    ? Math.max(...(feeValues as number[])) - Math.min(...(feeValues as number[]))
    : null;

  const runPortfolioSimulations = async () => {
    const amount = Number(simAmount);
    if (!result || !Number.isFinite(amount) || amount <= 0) return;
    setSimLoading(true);
    setSimFailed([]);
    const responses = await Promise.all(result.etfs.map(async (etf) => {
      try {
        const res = await portfolioExposureApi.simulate(portfolioId || "default", etf.ticker, amount);
        return [etf.ticker, res.data] as const;
      } catch { return [etf.ticker, null] as const; }
    }));
    setSimResults(Object.fromEntries(responses.filter(([, value]) => value).map(([ticker, value]) => [ticker, value])));
    setSimFailed(responses.filter(([, value]) => !value).map(([ticker]) => ticker));
    setSimLoading(false);
  };

  return (
    <SafeAreaView style={st.container}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={st.headerTitle}>{t("etf.compare.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
        <Text style={st.subtitle}>{t("etf.compare.subtitle")}</Text>

        <Text style={st.subhead}>{t("etf.compare.selectorLabel")} ({t("etf.compare.selectedCount", { count: selected.length })})</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
          {selected.map((tk) => (
            <View key={tk} style={[st.chip, { borderColor: colorFor(tk) }]}>
              <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: colorFor(tk) }}>{tk}</Text>
              <TouchableOpacity onPress={() => removeTicker(tk)} accessibilityLabel={t("etf.compare.remove", { ticker: tk })}>
                <Ionicons name="close-circle" size={15} color={colors.textMuted} />
              </TouchableOpacity>
            </View>
          ))}
        </View>
        {!!selectionError && (
          <Text style={{ fontSize: 11, color: "#E0A030", marginTop: 4 }}>
            {selectionError === "max_reached" ? t("etf.compare.maxReached") : t("etf.compare.alreadyAdded", { ticker: query.trim().toUpperCase() })}
          </Text>
        )}

        {selected.length < MAX_COMPARE && (
          <View style={[st.searchRow, { borderColor: colors.border, backgroundColor: colors.bgRaised ?? colors.card }]}>
            <Ionicons name="search" size={15} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t("etf.compare.selectorPlaceholder")}
              placeholderTextColor={colors.textMuted}
              style={{ flex: 1, color: colors.text, fontSize: 13, paddingVertical: 8 }}
              autoCapitalize="none"
            />
          </View>
        )}
        {!!searchResults?.length && (
          <View style={{ gap: 4, marginTop: 6 }}>
            {searchResults.map((r) => (
              <TouchableOpacity key={r.symbol} onPress={() => addTicker(r.symbol)} style={[st.resultRow, { borderColor: colors.border }]} activeOpacity={0.8}>
                <StockAvatar ticker={r.symbol} size={22} />
                <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.text }}>{r.symbol}</Text>
                {!!r.name && <Text style={{ fontSize: 11, color: colors.textMuted, flex: 1 }} numberOfLines={1}>{r.name}</Text>}
              </TouchableOpacity>
            ))}
          </View>
        )}

        {selected.length < 2 && <Text style={st.mutedText}>{t("etf.compare.minRequired")}</Text>}

        <TouchableOpacity
          onPress={runCompare}
          disabled={!canCompare(selected) || loading}
          style={[st.compareBtn, { backgroundColor: canCompare(selected) ? GOLD : colors.border }]}
          activeOpacity={0.85}
        >
          {loading ? <ActivityIndicator size="small" color="#04211a" /> : (
            <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: canCompare(selected) ? "#04211a" : colors.textMuted }}>
              {t("etf.compare.compareButton")}
            </Text>
          )}
        </TouchableOpacity>

        {error && <Text style={st.errorText}>{t("etf.compare.error")}</Text>}

        {!loading && result && !result.comparison_ready && (
          <View style={[st.card, { marginTop: 14 }]}>
            <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("etf.compare.notReadyTitle")}</Text>
            <Text style={st.mutedText}>{t("etf.compare.notReadyBody")}</Text>
          </View>
        )}

        {!loading && result && result.unavailable.length > 0 && (
          <View style={{ marginTop: 10, gap: 4 }}>
            {result.unavailable.map((u) => (
              <Text key={u.ticker} style={st.errorText}>
                {u.reason === "not_etf" ? t("etf.compare.unavailableReason.not_etf", { ticker: u.ticker }) : t("etf.compare.unavailableReason.unavailable", { ticker: u.ticker })}
              </Text>
            ))}
          </View>
        )}

        {!loading && result && result.comparison_ready && (
          <View style={{ gap: 16, marginTop: 14 }}>
            {!!result.comparison_summary && (
              <Text style={{ fontSize: 13, color: colors.text, fontFamily: "DMSans_700Bold", lineHeight: 19 }}>{result.comparison_summary}</Text>
            )}

            {/* Resumen por ETF */}
            <View style={{ gap: 8 }}>
              {result.etfs.map((etf) => (
                <View key={etf.ticker} style={[st.card, { borderColor: colorFor(etf.ticker) }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <StockAvatar ticker={etf.ticker} size={28} />
                    <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{etf.ticker}</Text>
                    {!!etf.identification.name && <Text style={{ fontSize: 11, color: colors.textMuted, flex: 1 }} numberOfLines={1}>{etf.identification.name}</Text>}
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                    <Text style={st.metaText}>{t("etf.detail.metrics.expenseRatio")}: {formatExpenseRatioPct(etf.costs.expense_ratio_pct, na)}</Text>
                    <Text style={st.metaText}>{t("etf.compare.annualCostExample", { amount: "10,000" })}: {etf.costs.expense_ratio_pct == null ? na : `${portfolioCurrency} ${(10000 * etf.costs.expense_ratio_pct / 100).toFixed(2)}`}</Text>
                    <Text style={st.metaText}>{t("etf.detail.metrics.holdingsCount")}: {etf.exposure.holdings_count ?? na}</Text>
                    <Text style={st.metaText}>{t("etf.detail.metrics.dominantSector")}: {etf.diversification.by_sector.top1_name ?? na}</Text>
                    <Text style={st.metaText}>{t("etf.detail.metrics.dominantCountry")}: {etf.diversification.by_country.top1_name ?? na}</Text>
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 }}>
                    {!!etf.identification.exchange && <Text style={st.metaText}>{t("etf.detail.summary.exchange")}: {etf.identification.exchange}</Text>}
                    {!!etf.identification.domicile && <Text style={st.metaText}>{t("etf.detail.summary.domicile")}: {etf.identification.domicile}</Text>}
                    {!!etf.costs.nav_currency && <Text style={st.metaText}>{t("etf.detail.summary.navCurrency")}: {etf.costs.nav_currency}</Text>}
                  </View>
                  <TouchableOpacity onPress={() => router.push(`/etf/${encodeURIComponent(etf.ticker)}` as any)}>
                    <Text style={{ fontSize: 11, color: GOLD, fontFamily: "DMSans_700Bold", marginTop: 6 }}>{t("etf.compare.viewFicha")}</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>

            {/* Entender la comparación */}
            <Section title={t("etf.compare.understand.title")} colors={colors}>
              {result.comparison_insights.length === 0
                ? <Text style={st.mutedText}>{t("etf.compare.understand.empty")}</Text>
                : result.comparison_insights.map((ins, i) => (
                  <View key={i} style={st.card}><Text style={{ fontSize: 12.5, color: colors.text, lineHeight: 18 }}>{ins.text}</Text></View>
                ))}
              <Text style={st.disclaimerText}>{t("etf.compare.understand.disclaimer")}</Text>
            </Section>

            {/* Sectores */}
            <Section title={t("etf.compare.sectors.title")} colors={colors}>
              {result.exposure_comparison.sectors.length === 0
                ? <Text style={st.mutedText}>{t("etf.compare.sectors.empty")}</Text>
                : result.exposure_comparison.sectors.slice(0, 8).map((row, i) => (
                  <CompareRow key={i} row={row} tickers={selected} colorFor={colorFor} na={na} colors={colors} />
                ))}
            </Section>

            {/* Geografía */}
            <Section title={t("etf.compare.countries.title")} colors={colors}>
              {result.exposure_comparison.countries.length === 0
                ? <Text style={st.mutedText}>{t("etf.compare.countries.empty")}</Text>
                : result.exposure_comparison.countries.slice(0, 6).map((row, i) => (
                  <CompareRow key={i} row={row} tickers={selected} colorFor={colorFor} na={na} colors={colors} />
                ))}
            </Section>

            <Section title={t("etf.compare.performance.comparableTitle")} colors={colors}>
              <Text style={st.disclaimerText}>{t("etf.compare.performance.comparableNote")}</Text>
              {([
                ["YTD", "ytd_pct", "ytd_start_date", "ytd_end_date"],
                [t("etf.detail.performance.oneYear"), "one_year_pct", "one_year_start_date", "one_year_end_date"],
                [t("etf.detail.performance.threeYear"), "three_year_pct", "three_year_start_date", "three_year_end_date"],
                [t("etf.detail.performance.fiveYear"), "five_year_pct", "five_year_start_date", "five_year_end_date"],
                [t("etf.detail.performance.tenYear"), "ten_year_pct", "ten_year_start_date", "ten_year_end_date"],
              ] as const).map(([label, key, startKey, endKey]) => {
                const values = result.etfs.map((etf) => etf.performance[key]);
                const comparison = result.performance_comparisons[key];
                return <View key={key} style={[st.card, { gap: 4 }]}>
                  <Text style={st.subhead}>{label} · {comparison?.comparable && comparison.spread_pct_points != null ? t("etf.compare.performance.range", { spread: comparison.spread_pct_points.toFixed(2), currency: comparison.currency, start: comparison.start_date, end: comparison.end_date }) : t(`etf.compare.performance.reason.${comparison?.reason || "insufficient_history"}`)}</Text>
                  {result.etfs.map((etf, i) => <Text key={etf.ticker} style={{ fontSize: 12, color: colorFor(etf.ticker), fontFamily: "DMSans_700Bold" }}>{etf.ticker}: {formatWeightPct(values[i], na)} · {etf.performance.currency || na} · {etf.performance[startKey] || na} – {etf.performance[endKey] || na}</Text>)}
                </View>;
              })}
            </Section>

            <Section title={t("etf.compare.risk.title")} colors={colors}>
              <Text style={st.disclaimerText}>{t("etf.compare.risk.note")}</Text>
              {result.etfs.map((etf) => <View key={etf.ticker} style={st.card}>
                <Text style={{ fontSize: 12, color: colorFor(etf.ticker), fontFamily: "DMSans_800ExtraBold" }}>{etf.ticker}</Text>
                {etf.risk?.sufficient_history ? <>
                  <Text style={st.mutedText}>{t("etf.detail.risk.volatility")}: {formatWeightPct(etf.risk.annualized_volatility_pct, na)} · {etf.risk.currency || na}</Text>
                  <Text style={st.mutedText}>{t("etf.detail.risk.drawdown")}: {formatWeightPct(etf.risk.maximum_drawdown_pct, na)} · {etf.risk.currency || na}</Text>
                  <Text style={st.disclaimerText}>{etf.risk.period_start} – {etf.risk.period_end} · n={etf.risk.observations} · {etf.risk.updated_at ? new Date(etf.risk.updated_at * 1000).toLocaleDateString() : na}</Text>
                </> : <Text style={st.mutedText}>{t("etf.compare.risk.insufficient")}</Text>}
              </View>)}
            </Section>

            {/* Costos y posiciones — AUM y comisión por ETF + diferencia
                de comisión resumida (nunca repite el expenseRatio/
                annualCostExample ya mostrados en la tarjeta resumen de
                arriba, solo agrega AUM y el spread agregado). */}
            <Section title={t("etf.compare.costsAndPositions.title")} colors={colors}>
              {result.etfs.map((etf) => (
                <View key={etf.ticker} style={st.card}>
                  <Text style={{ fontSize: 12, color: colorFor(etf.ticker), fontFamily: "DMSans_800ExtraBold" }}>{etf.ticker}</Text>
                  <View style={{ gap: 3, marginTop: 4 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={st.mutedText}>{t("etf.detail.costs.expenseRatio")}</Text>
                      <Text style={{ fontSize: 12, color: colors.text, fontFamily: "DMSans_700Bold" }}>{formatExpenseRatioPct(etf.costs.expense_ratio_pct, na)}</Text>
                    </View>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={st.mutedText}>{t("etf.compare.annualCostExample", { amount: "10,000" })}</Text>
                      <Text style={{ fontSize: 12, color: colors.text, fontFamily: "DMSans_700Bold" }}>
                        {etf.costs.expense_ratio_pct == null ? na : `${portfolioCurrency} ${(10000 * etf.costs.expense_ratio_pct / 100).toFixed(2)}`}
                      </Text>
                    </View>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={st.mutedText}>{t("etf.detail.costs.aum")}</Text>
                      <Text style={{ fontSize: 12, color: colors.text, fontFamily: "DMSans_700Bold" }}>{formatUsdCompact(etf.costs.aum_usd, na)}</Text>
                    </View>
                    <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                      <Text style={st.mutedText}>{t("etf.detail.metrics.holdingsCount")}</Text>
                      <Text style={{ fontSize: 12, color: colors.text, fontFamily: "DMSans_700Bold" }}>{etf.exposure.holdings_count ?? na}</Text>
                    </View>
                  </View>
                </View>
              ))}
              <Text style={st.disclaimerText}>
                {comparableFeeDifference == null
                  ? t("etf.compare.costsAndPositions.incomplete")
                  : t("etf.compare.costsAndPositions.spread", { percentagePoints: comparableFeeDifference.toFixed(2), amount: (10000 * comparableFeeDifference / 100).toFixed(2), currency: portfolioCurrency })}
              </Text>
            </Section>

            <Section title={t("etf.compare.portfolio.title")} colors={colors}>
              <Text style={st.disclaimerText}>{t("etf.compare.portfolio.description", { portfolio: portfolioId || "default", currency: portfolioCurrency })}</Text>
              <TextInput keyboardType="decimal-pad" value={simAmount} onChangeText={setSimAmount} placeholder={t("etf.compare.portfolio.amount")} placeholderTextColor={colors.textMuted} style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, color: colors.text, borderColor: colors.border, marginTop: 8 }} />
              <TouchableOpacity onPress={runPortfolioSimulations} disabled={simLoading || !Number.isFinite(Number(simAmount)) || Number(simAmount) <= 0} style={[st.compareBtn, { backgroundColor: GOLD, marginTop: 6 }]}>
                {simLoading ? <ActivityIndicator size="small" color="#04211a" /> : <Text style={{ color: "#04211a", fontFamily: "DMSans_800ExtraBold", textAlign: "center" }}>{t("etf.compare.portfolio.run")}</Text>}
              </TouchableOpacity>
              {simFailed.length > 0 && <Text accessibilityRole="alert" style={[st.disclaimerText, { color: "#E05252" }]}>{t("etf.compare.portfolio.partialError", { tickers: simFailed.join(", ") })}</Text>}
              {result.etfs.map((etf) => {
                const sim = simResults[etf.ticker];
                return <View key={etf.ticker} style={st.card}>
                  <Text style={{ fontSize: 12, color: colorFor(etf.ticker), fontFamily: "DMSans_800ExtraBold" }}>{etf.ticker}</Text>
                  {sim ? <>
                    {[...(sim.sector_deltas ?? []).slice(0, 3).map((row: any) => ({ name: row.sector, before: row.pct_before, after: row.pct_after, delta: row.delta_pct_points, comparable: row.comparable, source: t("etf.compare.sectors.title") })), ...(sim.country_deltas ?? []).slice(0, 3).map((row: any) => ({ name: row.country, before: row.pct_before, after: row.pct_after, delta: row.delta_pct_points, comparable: row.comparable, source: row.methodology === "etf_underlying" ? t("etf.compare.portfolio.underlyingCountry") : t("etf.compare.portfolio.equityDomicile") }))].map((row: any, i: number) => <Text key={`${row.name}-${i}`} style={st.mutedText}>{row.name} ({row.source}) · {t("etf.compare.portfolio.beforeAfter", { before: row.before == null ? na : `${row.before.toFixed(1)}%`, after: row.after == null ? na : `${row.after.toFixed(1)}%` })} · {row.comparable && row.delta != null ? `${row.delta >= 0 ? "+" : ""}${row.delta.toFixed(1)} pp` : t("etf.compare.portfolio.deltaUnavailable")}</Text>)}
                    <Text style={st.disclaimerText}>{t("etf.compare.portfolio.coverage", {
                      sectorBefore: sim.before?.sector_exposure?.coverage_pct == null ? na : `${sim.before.sector_exposure.coverage_pct}%`,
                      sectorAfter: sim.after?.sector_exposure?.coverage_pct == null ? na : `${sim.after.sector_exposure.coverage_pct}%`,
                      equityBefore: sim.before?.geographic_exposure?.equity_domicile_coverage_pct == null ? na : `${sim.before.geographic_exposure.equity_domicile_coverage_pct}%`,
                      equityAfter: sim.after?.geographic_exposure?.equity_domicile_coverage_pct == null ? na : `${sim.after.geographic_exposure.equity_domicile_coverage_pct}%`,
                      etfBefore: sim.before?.geographic_exposure?.etf_underlying_coverage_pct == null ? na : `${sim.before.geographic_exposure.etf_underlying_coverage_pct}%`,
                      etfAfter: sim.after?.geographic_exposure?.etf_underlying_coverage_pct == null ? na : `${sim.after.geographic_exposure.etf_underlying_coverage_pct}%`,
                    })}</Text>
                    <Text style={st.disclaimerText}>{t("etf.compare.portfolio.denominatorNote")}</Text>
                  </> : <Text style={st.mutedText}>{t("etf.compare.portfolio.unavailable")}</Text>}
                </View>;
              })}
              <Text style={st.disclaimerText}>{t("etf.compare.portfolio.readOnly")}</Text>
            </Section>

            {/* Rendimiento histórico individual y comparaciones validadas por el backend */}
            <View>
              <TouchableOpacity onPress={() => setPerfOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Ionicons name={perfOpen ? "chevron-down" : "chevron-forward"} size={14} color={colors.textMuted} />
                <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("etf.compare.performance.title")}</Text>
              </TouchableOpacity>
              {perfOpen && (
                <View style={{ gap: 6, marginTop: 8 }}>
                  <Text style={st.disclaimerText}>{result.performance_note}</Text>
                  {result.etfs.map((etf) => (
                    <Text key={etf.ticker} style={st.mutedText}>
                      {etf.ticker}: {formatWeightPct(etf.performance.max_pct, na)} · {etf.performance.currency || na} · {etf.performance.max_start_date || na} – {etf.performance.max_end_date || na} ({etf.performance.max_is_full_history
                        ? t("etf.detail.performance.maxFullHistory")
                        : t("etf.detail.performance.maxCapped", { years: 10 })})
                    </Text>
                  ))}
                </View>
              )}
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function CompareRow({ row, tickers, colorFor, na, colors }: { row: WeightRow; tickers: string[]; colorFor: (t: string) => string; na: string; colors: Colors }) {
  return (
    <View style={{ marginBottom: 6 }}>
      <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }} numberOfLines={1}>{row.name}</Text>
      <View style={{ flexDirection: "row", gap: 10, marginTop: 2 }}>
        {tickers.map((tk) => (
          <Text key={tk} style={{ fontSize: 11, color: colorFor(tk), fontFamily: "DMSans_700Bold" }}>
            {tk}: {formatWeightPct(typeof row[tk] === "number" ? (row[tk] as number) : null, na)}
          </Text>
        ))}
      </View>
    </View>
  );
}

function Section({ title, colors, children }: { title: string; colors: Colors; children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{title}</Text>
      {children}
    </View>
  );
}

const styles = (c: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: c.bg },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8 },
  backBtn: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", color: c.text },
  content: { padding: 14, paddingBottom: 40 },
  subtitle: { fontSize: 12.5, color: c.textSub, marginBottom: 10 },
  subhead: { fontSize: 11.5, fontFamily: "DMSans_800ExtraBold", color: c.textSub, textTransform: "uppercase" },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1.5, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 5 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, marginTop: 10 },
  resultRow: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 10, padding: 8 },
  compareBtn: { borderRadius: 12, paddingVertical: 11, alignItems: "center", marginTop: 12 },
  errorText: { fontSize: 12, color: "#E0A030", marginTop: 8 },
  mutedText: { fontSize: 12, color: c.textSub, marginTop: 4 },
  metaText: { fontSize: 10.5, color: c.textMuted },
  disclaimerText: { fontSize: 10.5, color: c.textMuted, fontStyle: "italic" },
  card: { borderRadius: 14, borderWidth: 1, borderColor: c.border, backgroundColor: c.card, padding: 12 },
});
