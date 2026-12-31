// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab (mobile).
//
// Mirrors frontend/web/src/components/etf/lab/PortfolioLabScreen.tsx —
// same business logic (src/lib/portfolioLab.ts, byte-identical to web's
// copy per "no dupliques lógica de negocio entre plataformas"), same
// backend contract (portfolioLabApi.analyze). Nothing here persists a
// hypothetical basket — it only lives in this screen's local state.
//
// #16A34A / #020C06: Diego's own reference palette for this visual
// language (see src/components/subvaluadas/EntenderNegocioContent.tsx
// and RiesgosAVigilarContent.tsx, which already use it).
import React, { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ScrollView, ActivityIndicator, StyleSheet, SafeAreaView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Slider from "@react-native-community/slider";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { etfApi, portfolioLabApi } from "../../src/lib/api";
import StockAvatar from "../../src/components/StockAvatar";
import {
  addPosition, createEmptyPortfolio, isReadyToAnalyze, removePosition, setWeight,
  toAnalyzeRequest, weightSum, MAX_LAB_POSITIONS, type LabPortfolio,
} from "../../src/lib/portfolioLab";

const GREEN = "#16A34A";
const DEBOUNCE_MS = 350;

type AnalyzeResult = any;

function AddEtfSearch({ portfolio, onAdd, colors, t }: { portfolio: LabPortfolio; onAdd: (ticker: string) => void; colors: Colors; t: (k: string, o?: any) => string }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ symbol: string; name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (q.trim().length < 1) { setResults([]); return; }
    setLoading(true);
    debounceRef.current = setTimeout(() => {
      etfApi.search(q, 8, 0).then((res: any) => setResults(res.data.results ?? [])).catch(() => setResults([])).finally(() => setLoading(false));
    }, DEBOUNCE_MS);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [q]);

  if (portfolio.positions.length >= MAX_LAB_POSITIONS) {
    return <Text style={{ fontSize: 12, color: colors.textMuted }}>{t("etf.lab.maxPositionsReached", { max: MAX_LAB_POSITIONS })}</Text>;
  }

  return (
    <View>
      <View style={[st.searchRow, { borderColor: colors.border, backgroundColor: colors.bgRaised }]}>
        <Ionicons name="search" size={15} color={colors.textMuted} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder={t("etf.lab.addEtfPlaceholder")}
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

export default function PortfolioLabScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [portfolios, setPortfolios] = useState<LabPortfolio[]>(() => [createEmptyPortfolio(t("etf.lab.defaultPortfolioName", { n: 1 }))]);
  const [activeId, setActiveId] = useState<string>(portfolios[0].id);
  const [results, setResults] = useState<Record<string, AnalyzeResult | null>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [compareWithId, setCompareWithId] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const active = portfolios.find((p) => p.id === activeId) ?? portfolios[0];

  function updateActive(updater: (p: LabPortfolio) => LabPortfolio) {
    setPortfolios((prev) => prev.map((p) => (p.id === activeId ? updater(p) : p)));
  }

  useEffect(() => {
    if (!active || !isReadyToAnalyze(active)) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void analyze(active), 500);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id, JSON.stringify(active?.positions)]);

  async function analyze(p: LabPortfolio) {
    setLoadingId(p.id);
    setErrorMsg(null);
    try {
      const res = await portfolioLabApi.analyze(toAnalyzeRequest(p));
      setResults((prev) => ({ ...prev, [p.id]: res.data }));
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.detail || t("etf.lab.analyzeError"));
    } finally {
      setLoadingId((id) => (id === p.id ? null : id));
    }
  }

  function addPortfolio() {
    const fresh = createEmptyPortfolio(t("etf.lab.defaultPortfolioName", { n: portfolios.length + 1 }));
    setPortfolios((prev) => [...prev, fresh]);
    setActiveId(fresh.id);
  }

  function removePortfolioTab(id: string) {
    setPortfolios((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (next.length === 0) {
        const fresh = createEmptyPortfolio(t("etf.lab.defaultPortfolioName", { n: 1 }));
        setActiveId(fresh.id);
        return [fresh];
      }
      if (id === activeId) setActiveId(next[0].id);
      return next;
    });
  }

  const result = results[active?.id];
  const sum = weightSum(active);
  const compareResult = compareWithId ? results[compareWithId] : null;
  const comparePortfolio = portfolios.find((p) => p.id === compareWithId);

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]}>{t("etf.lab.title")}</Text>
        <TouchableOpacity onPress={addPortfolio} style={st.addPortfolioBtn}>
          <Ionicons name="add" size={18} color="#06160c" />
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
        <Text style={{ fontSize: 13, color: colors.textSub, marginBottom: 14, lineHeight: 18 }}>{t("etf.lab.subtitle")}</Text>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 14 }}>
          {portfolios.map((p) => (
            <TouchableOpacity
              key={p.id}
              onPress={() => setActiveId(p.id)}
              style={[st.tab, { backgroundColor: p.id === activeId ? GREEN : colors.bgRaised, marginRight: 8 }]}
            >
              <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: p.id === activeId ? "#06160c" : colors.textSub }}>{p.name}</Text>
              {portfolios.length > 1 && (
                <TouchableOpacity onPress={() => removePortfolioTab(p.id)} style={{ marginLeft: 6 }}>
                  <Ionicons name="close" size={13} color={p.id === activeId ? "#06160c" : colors.textSub} />
                </TouchableOpacity>
              )}
            </TouchableOpacity>
          ))}
        </ScrollView>

        <View style={[st.card, { backgroundColor: colors.card, borderColor: GREEN + "55" }]}>
          <View style={st.cardHeaderRow}>
            <Text style={[st.cardTitle, { color: colors.text }]}>{t("etf.lab.compositionTitle")}</Text>
            <Text style={{ fontSize: 11.5, color: active.positions.length === 0 || Math.abs(sum - 100) <= 0.5 ? colors.textSub : "#f87171" }}>
              {t("etf.lab.weightSum", { sum: sum.toFixed(1) })}
            </Text>
          </View>

          {active.positions.length === 0 && (
            <Text style={{ fontSize: 13, color: colors.textMuted, marginBottom: 10 }}>{t("etf.lab.emptyBasket")}</Text>
          )}

          {active.positions.map((pos) => (
            <View key={pos.ticker} style={st.weightRow}>
              <StockAvatar ticker={pos.ticker} size={28} />
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text, width: 56, marginLeft: 8 }}>{pos.ticker}</Text>
              <Slider
                style={{ flex: 1, height: 32 }}
                minimumValue={0} maximumValue={100} step={0.5}
                value={pos.weightPct}
                minimumTrackTintColor={GREEN}
                maximumTrackTintColor={colors.border}
                thumbTintColor={GREEN}
                onValueChange={(w: number) => updateActive((p) => setWeight(p, pos.ticker, w))}
              />
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: GREEN, width: 48, textAlign: "right" }}>{pos.weightPct.toFixed(1)}%</Text>
              <TouchableOpacity onPress={() => updateActive((p) => removePosition(p, pos.ticker))} style={{ marginLeft: 6 }}>
                <Ionicons name="trash-outline" size={15} color={colors.textMuted} />
              </TouchableOpacity>
            </View>
          ))}

          <View style={{ marginTop: 8 }}>
            <AddEtfSearch portfolio={active} onAdd={(ticker) => updateActive((p) => addPosition(p, ticker))} colors={colors} t={t as any} />
          </View>
        </View>

        {errorMsg && (
          <View style={[st.errorBox]}>
            <Ionicons name="warning-outline" size={14} color="#f87171" />
            <Text style={{ fontSize: 12, color: "#f87171", marginLeft: 6, flex: 1 }}>{errorMsg}</Text>
          </View>
        )}

        {loadingId === active.id && (
          <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 14 }}>
            <ActivityIndicator size="small" color={GREEN} />
            <Text style={{ fontSize: 12, color: colors.textSub, marginLeft: 8 }}>{t("etf.lab.analyzing")}</Text>
          </View>
        )}

        {result && (
          <>
            <View style={{ flexDirection: "row", gap: 10, marginBottom: 14 }}>
              <View style={[st.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[st.statLabel, { color: colors.textMuted }]}>{t("etf.lab.weightedCostLabel")}</Text>
                <Text style={[st.statValue, { color: colors.text }]}>
                  {result.weighted_cost.weighted_expense_ratio_pct != null ? `${result.weighted_cost.weighted_expense_ratio_pct.toFixed(2)}%` : "—"}
                </Text>
              </View>
              <View style={[st.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[st.statLabel, { color: colors.textMuted }]}>{t("etf.lab.largestPositionLabel")}</Text>
                <Text style={[st.statValue, { color: colors.text }]}>
                  {result.exposure.concentration.largest_single_position_pct != null ? `${result.exposure.concentration.largest_single_position_pct.toFixed(1)}%` : "—"}
                </Text>
              </View>
            </View>

            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.lab.sectorExposureTitle")}</Text>
              {result.exposure.sector_exposure.by_sector.slice(0, 8).map((row: any, i: number) => (
                <View key={i} style={{ marginBottom: 8 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 12, color: colors.text }}>{row.sector}</Text>
                    <Text style={{ fontSize: 12, color: colors.textSub }}>{row.pct_of_verified_total?.toFixed(1)}%</Text>
                  </View>
                  <View style={[st.barTrack, { backgroundColor: colors.bgRaised }]}>
                    <View style={[st.barFill, { width: `${row.pct_of_verified_total ?? 0}%`, backgroundColor: GREEN }]} />
                  </View>
                </View>
              ))}
            </View>

            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 10 }]}>
              <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.lab.geoExposureTitle")}</Text>
              {result.exposure.geographic_exposure.by_country.slice(0, 8).map((row: any, i: number) => (
                <View key={i} style={{ marginBottom: 8 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text style={{ fontSize: 12, color: colors.text }}>{row.country}</Text>
                    <Text style={{ fontSize: 12, color: colors.textSub }}>{row.pct_of_asset_class_value?.toFixed(1)}%</Text>
                  </View>
                  <View style={[st.barTrack, { backgroundColor: colors.bgRaised }]}>
                    <View style={[st.barFill, { width: `${row.pct_of_asset_class_value ?? 0}%`, backgroundColor: GREEN }]} />
                  </View>
                </View>
              ))}
            </View>

            {result.overlap.pairs.length > 0 && (
              <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 10 }]}>
                <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.lab.overlapTitle")}</Text>
                {result.overlap.pairs.map((pair: any, i: number) => (
                  <View key={i} style={{ marginBottom: 8 }}>
                    <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.text }}>{pair.ticker_a} ↔ {pair.ticker_b}</Text>
                    <Text style={{ fontSize: 12, color: colors.textSub }}>{t("etf.lab.sectorOverlapLine", { pct: pair.sector_overlap.computable ? pair.sector_overlap.overlap_pct.toFixed(1) : "—" })}</Text>
                    <Text style={{ fontSize: 12, color: colors.textSub }}>{t("etf.lab.countryOverlapLine", { pct: pair.country_overlap.computable ? pair.country_overlap.overlap_pct.toFixed(1) : "—" })}</Text>
                  </View>
                ))}
              </View>
            )}

            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 10 }]}>
              <Text style={[st.cardTitle, { color: colors.text, marginBottom: 8 }]}>{t("etf.lab.historicalTitle")}</Text>
              {!result.historical.comparable_across_basket && (
                <Text style={{ fontSize: 11, color: colors.textMuted, marginBottom: 8 }}>{t("etf.lab.historicalNotComparable")}</Text>
              )}
              {result.historical.rows.map((row: any) => (
                <View key={row.ticker} style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 6 }}>
                  <Text style={{ fontSize: 12, color: colors.text }}>{row.ticker}</Text>
                  <Text style={{ fontSize: 12, color: colors.textSub }}>
                    {row.available && row.returns?.one_year_pct != null ? t("etf.lab.oneYearReturn", { pct: row.returns.one_year_pct.toFixed(1) }) : t("etf.lab.historicalUnavailable")}
                  </Text>
                </View>
              ))}
            </View>
          </>
        )}

        {/* Comparar carteras hipotéticas — paridad Web
            (PortfolioLabScreen.tsx's compareMode): solo visible con 2+
            pestañas, nunca compara la cartera activa consigo misma. */}
        {portfolios.length > 1 && (
          <View style={{ marginTop: 20 }}>
            <TouchableOpacity onPress={() => setCompareMode((v) => !v)}>
              <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: GREEN }}>
                {compareMode ? t("etf.lab.hideCompare") : t("etf.lab.showCompare")}
              </Text>
            </TouchableOpacity>
            {compareMode && (
              <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 10 }]}>
                <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.lab.compareTitle")}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {portfolios.filter((p) => p.id !== activeId).map((p) => (
                    <TouchableOpacity
                      key={p.id}
                      onPress={() => {
                        setCompareWithId(p.id);
                        if (isReadyToAnalyze(p) && !results[p.id]) void analyze(p);
                      }}
                      style={[st.tab, { backgroundColor: p.id === compareWithId ? GREEN : colors.bgRaised }]}
                    >
                      <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: p.id === compareWithId ? "#06160c" : colors.textSub }}>{p.name}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                {!compareWithId && (
                  <Text style={{ fontSize: 12, color: colors.textMuted, marginTop: 10 }}>{t("etf.lab.selectPortfolioToCompare")}</Text>
                )}
                {comparePortfolio && compareResult && result && (
                  <View style={{ flexDirection: "row", gap: 16, marginTop: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 2 }}>{active.name}</Text>
                      <Text style={{ fontSize: 11.5, color: colors.textSub }}>{t("etf.lab.weightedCostLabel")}: {result.weighted_cost.weighted_expense_ratio_pct?.toFixed(2) ?? "—"}%</Text>
                      <Text style={{ fontSize: 11.5, color: colors.textSub }}>{t("etf.lab.largestPositionLabel")}: {result.exposure.concentration.largest_single_position_pct?.toFixed(1) ?? "—"}%</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 2 }}>{comparePortfolio.name}</Text>
                      <Text style={{ fontSize: 11.5, color: colors.textSub }}>{t("etf.lab.weightedCostLabel")}: {compareResult.weighted_cost.weighted_expense_ratio_pct?.toFixed(2) ?? "—"}%</Text>
                      <Text style={{ fontSize: 11.5, color: colors.textSub }}>{t("etf.lab.largestPositionLabel")}: {compareResult.exposure.concentration.largest_single_position_pct?.toFixed(1) ?? "—"}%</Text>
                    </View>
                  </View>
                )}
              </View>
            )}
          </View>
        )}

        <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 20, lineHeight: 15 }}>{t("etf.lab.disclaimer")}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8 },
  backBtn: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold" },
  addPortfolioBtn: { width: 28, height: 28, borderRadius: 14, backgroundColor: GREEN, alignItems: "center", justifyContent: "center" },
  content: { padding: 14, paddingBottom: 40 },
  tab: { flexDirection: "row", alignItems: "center", borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14 },
  cardHeaderRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 },
  cardTitle: { fontSize: 13.5, fontFamily: "DMSans_800ExtraBold" },
  weightRow: { flexDirection: "row", alignItems: "center", marginBottom: 2 },
  searchRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8 },
  resultRow: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, paddingVertical: 8, paddingHorizontal: 4 },
  errorBox: { flexDirection: "row", alignItems: "center", backgroundColor: "rgba(248,113,113,0.1)", borderColor: "rgba(248,113,113,0.3)", borderWidth: 1, borderRadius: 12, padding: 10, marginBottom: 14 },
  statCard: { flex: 1, borderRadius: 16, borderWidth: 1, padding: 12 },
  statLabel: { fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", marginBottom: 4 },
  statValue: { fontSize: 20, fontFamily: "DMSans_800ExtraBold" },
  barTrack: { height: 6, borderRadius: 3, overflow: "hidden", marginTop: 3 },
  barFill: { height: "100%", borderRadius: 3 },
});
