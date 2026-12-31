// Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership (mobile).
// Mirrors frontend/web/src/components/etf/ownership/TotalOwnershipScreen.tsx
// — same business logic (src/lib/totalOwnership.ts, byte-identical to
// web's copy), same backend contract (etfTotalOwnershipApi.simulate).
import React, { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ScrollView, ActivityIndicator, StyleSheet, SafeAreaView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { etfApi, etfTotalOwnershipApi } from "../../src/lib/api";
import StockAvatar from "../../src/components/StockAvatar";
import {
  addTicker, clampAnnualReturnPct, isReadyToSimulate, removeTicker,
  DEFAULT_ANNUAL_RETURN_PCT, MAX_OWNERSHIP_TICKERS, HORIZONS_YEARS,
} from "../../src/lib/totalOwnership";

const GREEN = "#16A34A";
const DEBOUNCE_MS = 350;
const TICKER_COLORS = [GREEN, "#60a5fa", "#f59e0b", "#f472b6"];

function fmtMoney(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

function AddEtfSearch({ tickers, onAdd, colors, t }: { tickers: string[]; onAdd: (ticker: string) => void; colors: Colors; t: (k: string, o?: any) => string }) {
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

  if (tickers.length >= MAX_OWNERSHIP_TICKERS) {
    return <Text style={{ fontSize: 12, color: colors.textMuted }}>{t("etf.ownership.maxTickersReached", { max: MAX_OWNERSHIP_TICKERS })}</Text>;
  }

  return (
    <View>
      <View style={[st.searchRow, { borderColor: colors.border, backgroundColor: colors.bgRaised }]}>
        <Ionicons name="search" size={15} color={colors.textMuted} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder={t("etf.ownership.addEtfPlaceholder")}
          placeholderTextColor={colors.textMuted}
          style={{ flex: 1, fontSize: 13.5, color: colors.text, marginLeft: 6 }}
        />
        {loading && <ActivityIndicator size="small" color={colors.textMuted} />}
      </View>
      {results.map((r) => {
        const already = tickers.includes(r.symbol.toUpperCase());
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

export default function TotalOwnershipScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const [tickers, setTickers] = useState<string[]>([]);
  const [initialCapital, setInitialCapital] = useState("10000");
  const [monthlyContribution, setMonthlyContribution] = useState("0");
  const [annualReturnPct, setAnnualReturnPct] = useState(String(DEFAULT_ANNUAL_RETURN_PCT));
  const [horizonYears, setHorizonYears] = useState(10);
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const initialNum = Math.max(0, Number(initialCapital) || 0);
  const monthlyNum = Math.max(0, Number(monthlyContribution) || 0);
  const returnNum = clampAnnualReturnPct(Number(annualReturnPct) || 0);

  useEffect(() => {
    if (!isReadyToSimulate(tickers, initialNum, monthlyNum)) { setResult(null); return; }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void simulate(), 500);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickers.join(","), initialNum, monthlyNum, returnNum]);

  async function simulate() {
    setLoading(true);
    setError(null);
    try {
      const res = await etfTotalOwnershipApi.simulate(tickers, initialNum, monthlyNum, returnNum);
      setResult(res.data);
    } catch (err: any) {
      setError(err?.response?.data?.detail || t("etf.ownership.simulateError"));
    } finally {
      setLoading(false);
    }
  }

  const rows = (result?.tickers ?? []).map((row: any, i: number) => ({
    ...row,
    color: TICKER_COLORS[i % TICKER_COLORS.length],
    horizon: row.horizons?.find((h: any) => h.years === horizonYears),
  }));
  const maxFinalValue = Math.max(1, ...rows.map((r: any) => r.horizon?.final_value_with_fee ?? 0));

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]}>{t("etf.ownership.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
        <Text style={{ fontSize: 13, color: colors.textSub, marginBottom: 14, lineHeight: 18 }}>{t("etf.ownership.subtitle")}</Text>

        <View style={[st.card, { backgroundColor: colors.card, borderColor: GREEN + "55" }]}>
          <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.ownership.etfsTitle")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 10 }}>
            {tickers.map((ticker: string, i: number) => (
              <View key={ticker} style={[st.chip, { borderColor: TICKER_COLORS[i % TICKER_COLORS.length] + "66", backgroundColor: colors.bgRaised }]}>
                <StockAvatar ticker={ticker} size={20} />
                <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginLeft: 6, marginRight: 6 }}>{ticker}</Text>
                <TouchableOpacity onPress={() => setTickers((prev) => removeTicker(prev, ticker))}>
                  <Ionicons name="close" size={13} color={colors.textMuted} />
                </TouchableOpacity>
              </View>
            ))}
          </View>
          <AddEtfSearch tickers={tickers} onAdd={(ticker) => setTickers((prev) => addTicker(prev, ticker))} colors={colors} t={t as any} />
        </View>

        <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 10 }]}>
          <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.ownership.assumptionsTitle")}</Text>
          <Text style={[st.inputLabel, { color: colors.textMuted }]}>{t("etf.ownership.initialCapitalLabel")}</Text>
          <TextInput value={initialCapital} onChangeText={setInitialCapital} keyboardType="numeric" style={[st.input, { borderColor: colors.border, backgroundColor: colors.bgRaised, color: colors.text }]} />
          <Text style={[st.inputLabel, { color: colors.textMuted, marginTop: 10 }]}>{t("etf.ownership.monthlyContributionLabel")}</Text>
          <TextInput value={monthlyContribution} onChangeText={setMonthlyContribution} keyboardType="numeric" style={[st.input, { borderColor: colors.border, backgroundColor: colors.bgRaised, color: colors.text }]} />
          <Text style={[st.inputLabel, { color: colors.textMuted, marginTop: 10 }]}>{t("etf.ownership.annualReturnLabel")}</Text>
          <TextInput value={annualReturnPct} onChangeText={setAnnualReturnPct} keyboardType="numeric" style={[st.input, { borderColor: colors.border, backgroundColor: colors.bgRaised, color: colors.text }]} />
          <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 8, lineHeight: 15 }}>{t("etf.ownership.returnDisclaimer")}</Text>
        </View>

        {error && (
          <View style={st.errorBox}>
            <Ionicons name="warning-outline" size={14} color="#f87171" />
            <Text style={{ fontSize: 12, color: "#f87171", marginLeft: 6, flex: 1 }}>{error}</Text>
          </View>
        )}

        {loading && (
          <View style={{ flexDirection: "row", alignItems: "center", marginTop: 14 }}>
            <ActivityIndicator size="small" color={GREEN} />
            <Text style={{ fontSize: 12, color: colors.textSub, marginLeft: 8 }}>{t("etf.ownership.simulating")}</Text>
          </View>
        )}

        {result && (
          <>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 14, marginBottom: 10 }}>
              {HORIZONS_YEARS.map((y) => (
                <TouchableOpacity key={y} onPress={() => setHorizonYears(y)} style={[st.tab, { backgroundColor: y === horizonYears ? GREEN : colors.bgRaised, marginRight: 8 }]}>
                  <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: y === horizonYears ? "#06160c" : colors.textSub }}>{t("etf.ownership.yearsLabel", { n: y })}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.ownership.impactTitle", { n: horizonYears })}</Text>
              {rows.map((row: any) => (
                <View key={row.ticker} style={{ marginBottom: 12 }}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.text }}>
                      {row.ticker}{row.available ? ` · ${t("etf.ownership.expenseRatioInline", { pct: row.expense_ratio_pct.toFixed(2) })}` : ""}
                    </Text>
                    {row.horizon && <Text style={{ fontSize: 12, color: colors.textSub }}>{fmtMoney(row.horizon.final_value_with_fee)}</Text>}
                  </View>
                  {!row.available ? (
                    <Text style={{ fontSize: 11, color: colors.textMuted }}>{t("etf.ownership.expenseRatioUnavailable")}</Text>
                  ) : row.horizon && (
                    <>
                      <View style={[st.barTrack, { backgroundColor: colors.bgRaised }]}>
                        <View style={[st.barFill, { width: `${(row.horizon.final_value_with_fee / maxFinalValue) * 100}%`, backgroundColor: row.color }]} />
                      </View>
                      <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 3 }}>
                        {t("etf.ownership.costImpactLine", { impact: fmtMoney(row.horizon.cost_impact), pct: row.horizon.cost_impact_pct_of_zero_fee?.toFixed(1) ?? "—" })}
                      </Text>
                    </>
                  )}
                </View>
              ))}
            </View>

            {/* Tabla comparativa por horizonte — paridad Web
                (TotalOwnershipScreen.tsx's <table>): cada ETF es una fila
                desplazable horizontalmente con una columna por horizonte
                de HORIZONS_YEARS, nunca solo el horizonte seleccionado
                arriba. */}
            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, marginTop: 10 }]}>
              <Text style={[st.cardTitle, { color: colors.text, marginBottom: 10 }]}>{t("etf.ownership.tableTitle")}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View>
                  <View style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: colors.border, paddingBottom: 6 }}>
                    <Text style={[st.tableCell, { width: 64, color: colors.textMuted, fontFamily: "DMSans_700Bold" }]}>{t("etf.ownership.colEtf")}</Text>
                    {HORIZONS_YEARS.map((y) => (
                      <Text key={y} style={[st.tableCell, { width: 72, color: colors.textMuted, fontFamily: "DMSans_700Bold", textAlign: "right" }]}>{t("etf.ownership.yearsShort", { n: y })}</Text>
                    ))}
                  </View>
                  {rows.map((row: any) => (
                    <View key={row.ticker} style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: colors.border, paddingVertical: 8 }}>
                      <Text style={[st.tableCell, { width: 64, color: colors.text, fontFamily: "DMSans_800ExtraBold" }]}>{row.ticker}</Text>
                      {HORIZONS_YEARS.map((y) => {
                        const h = row.horizons?.find((x: any) => x.years === y);
                        return (
                          <Text key={y} style={[st.tableCell, { width: 72, color: colors.textSub, textAlign: "right" }]}>
                            {h ? fmtMoney(h.cost_impact) : "—"}
                          </Text>
                        );
                      })}
                    </View>
                  ))}
                </View>
              </ScrollView>
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 10, lineHeight: 15 }}>{t("etf.ownership.tableNote")}</Text>
            </View>

            <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 12, lineHeight: 15 }}>{result.assumptions.methodology_es}</Text>
          </>
        )}

        <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 20, lineHeight: 15 }}>{t("etf.ownership.disclaimer")}</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8 },
  backBtn: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", flex: 1, textAlign: "center" },
  content: { padding: 14, paddingBottom: 40 },
  card: { borderRadius: 18, borderWidth: 1, padding: 14 },
  cardTitle: { fontSize: 13.5, fontFamily: "DMSans_800ExtraBold" },
  chip: { flexDirection: "row", alignItems: "center", borderRadius: 999, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 5 },
  searchRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8 },
  resultRow: { flexDirection: "row", alignItems: "center", borderBottomWidth: 1, paddingVertical: 8, paddingHorizontal: 4 },
  inputLabel: { fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase" },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13.5, marginTop: 4 },
  errorBox: { flexDirection: "row", alignItems: "center", backgroundColor: "rgba(248,113,113,0.1)", borderColor: "rgba(248,113,113,0.3)", borderWidth: 1, borderRadius: 12, padding: 10, marginTop: 14 },
  tab: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  barTrack: { height: 6, borderRadius: 3, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 3 },
  tableCell: { fontSize: 11.5, paddingRight: 8 },
});
