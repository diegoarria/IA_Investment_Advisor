// Nuvos Plus — ETF X-Ray (2026-12-30, Diego: "que se hable SOLO de ETFs",
// y que viva dentro de Explorar ETFs, no en Distribución). Reutiliza los
// mismos sub-componentes que Distribución de Portafolio en mobile
// (PositionsView/SectorsView/GeographyView, distribution/shared.tsx) —
// el backend (GET /api/portfolio-exposure/etf-xray/{id}) filtra de
// entrada solo las posiciones con asset_class == "etf".
import React, { useEffect, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { portfolioExposureApi } from "../../src/lib/api";
import { GlowCard, DiagIconDot } from "../../src/components/subvaluadas/companyDiagnosticShared";
import PositionsView from "../../src/components/distribution/PositionsView";
import SectorsView from "../../src/components/distribution/SectorsView";
import GeographyView from "../../src/components/distribution/GeographyView";
import { fmtMoney, fmtPct } from "../../src/components/distribution/shared";

type Position = {
  ticker: string; name: string | null; asset_class: "equity" | "etf" | "unknown";
  shares: number; avg_price: number; cost_basis: number;
  market_value: number | null; verifiable: boolean; unverifiable_reason: string | null;
  quote_currency: string | null; sector: string | null; country: string | null;
  weight_pct: number | null;
};
type ExposureResponse = {
  portfolio_id: string; portfolio_name: string | null; currency: string; has_other_assets: boolean;
  valuation: {
    total_value_verified: number | null; total_cost_basis_all_positions: number;
    position_count: number; verified_position_count: number; unverifiable_position_count: number;
    valuation_coverage_pct: number | null;
  };
  positions: Position[];
  sector_exposure: { by_sector: { sector: string; value: number; pct_of_verified_total: number | null }[]; coverage_pct: number | null; unclassified_value: number; non_equity_style_value: number; eligible_for_sector_value: number };
  geographic_exposure: { by_country: { country: string; value: number; pct_of_asset_class_value: number | null; asset_class_total_value: number; methodology: "equity_domicile" | "etf_underlying" }[]; equity_domicile_coverage_pct: number | null; etf_underlying_coverage_pct: number | null; etf_non_applicable_value: number; note_es: string };
  concentration: { top_positions: { ticker: string; name: string | null; weight_pct: number }[]; largest_single_position_pct: number | null };
  insights: { category: string; text: string; supporting_data: Record<string, unknown> }[];
  unverifiable_positions: { ticker: string; reason: string | null }[];
};
type Delta = { sector?: string; country?: string; pct_before: number | null; pct_after: number | null; delta_pct_points: number | null; comparable: boolean };
type SimResult = {
  amount: number; hypothetical_ticker: string;
  before: { valuation: ExposureResponse["valuation"] };
  after: { valuation: ExposureResponse["valuation"] };
  sector_deltas: Delta[]; country_deltas: Delta[];
};
type Dimension = "posiciones" | "sectores" | "geografia";

const GOLD = "#00e887";

export default function EtfXRayScreen() {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();
  const lang: "es" | "en" = i18n.language?.startsWith("en") ? "en" : "es";
  const na = t("common.notAvailable", { defaultValue: "No disponible" });

  const [data, setData] = useState<ExposureResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dimension, setDimension] = useState<Dimension>("posiciones");

  const [simTicker, setSimTicker] = useState("");
  const [simAmount, setSimAmount] = useState("1000");
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simResult, setSimResult] = useState<SimResult | null>(null);

  function loadData() {
    let alive = true;
    setLoading(true);
    setError(null);
    portfolioExposureApi.getEtfOnly()
      .then((res: any) => { if (alive) setData(res.data); })
      .catch(() => { if (alive) setError(t("etf.xray.loadError", { defaultValue: "No pudimos cargar la radiografía de tus ETFs." })); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }

  useEffect(() => {
    // getWithRetry already retries HTTP-level transient failures — this
    // just owns the initial load so the same function can re-run from the
    // "Reintentar" link below without resetting any other state.
    return loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runSimulation() {
    const ticker = simTicker.trim().toUpperCase();
    const amount = Number(simAmount);
    if (!ticker || !Number.isFinite(amount) || amount <= 0) return;
    setSimLoading(true);
    setSimError(null);
    setSimResult(null);
    try {
      const res: any = await portfolioExposureApi.simulateEtfAddition("default", ticker, amount);
      setSimResult(res.data);
    } catch (e: any) {
      setSimError(e?.response?.data?.detail || t("etf.xray.simError", { defaultValue: "No pudimos simular esta adición." }));
    } finally {
      setSimLoading(false);
    }
  }

  const isEmpty = !loading && !error && data && data.valuation.position_count === 0;
  const st = makeStyles(colors);

  return (
    <SafeAreaView style={st.container}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={st.headerTitle}>{t("etf.xray.title", { defaultValue: "Radiografía de tus ETFs" })}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content}>
        <Text style={st.subtitle}>{t("etf.xray.subtitle", { defaultValue: "Solo tus ETFs: exposición sectorial y geográfica, concentración, y qué pasaría si agregas otro ETF de otro sector o índice." })}</Text>

        {loading && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 20 }}>
            <ActivityIndicator color={GOLD} />
            <Text style={{ color: colors.textSub, fontSize: 13 }}>{t("portfolio.distribution.loading", { defaultValue: "Analizando tu portafolio…" })}</Text>
          </View>
        )}

        {error && (
          <GlowCard colors={colors} tint="#F87171">
            <Text style={{ color: "#F87171", fontSize: 13, marginBottom: 8 }}>{error}</Text>
            <TouchableOpacity onPress={loadData}>
              <Text style={{ color: "#F87171", fontSize: 12.5, fontFamily: "DMSans_700Bold", textDecorationLine: "underline" }}>{t("plus.simulator.retry")}</Text>
            </TouchableOpacity>
          </GlowCard>
        )}

        {isEmpty && (
          <GlowCard colors={colors} tint={GOLD}>
            <Text style={{ color: colors.text, fontSize: 13.5, lineHeight: 19 }}>
              {data?.has_other_assets
                ? t("etf.xray.emptyHasOtherAssets", { defaultValue: "Tu portafolio tiene posiciones, pero ningún ETF todavía — esta radiografía solo cubre ETFs." })
                : t("etf.xray.emptyNoPortfolio", { defaultValue: "Todavía no tienes ETFs en tu portafolio." })}
            </Text>
            <TouchableOpacity onPress={() => router.push("/(tabs)/portfolio")} style={{ marginTop: 10 }}>
              <Text style={{ color: GOLD, fontFamily: "DMSans_700Bold", fontSize: 13 }}>{t("etf.xray.goToPortfolio", { defaultValue: "Ir a tu Portafolio →" })}</Text>
            </TouchableOpacity>
          </GlowCard>
        )}

        {data && !isEmpty && (
          <>
            <GlowCard colors={colors} tint={GOLD} strong>
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
                <Text style={{ fontSize: 24, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>
                  {fmtMoney(data.valuation.total_value_verified, data.currency, na)}
                </Text>
                <Text style={{ color: colors.textSub, fontSize: 12.5 }}>
                  {t("portfolio.distribution.summary.positionsCount", { count: data.valuation.position_count, defaultValue: `${data.valuation.position_count} posiciones` })}
                </Text>
              </View>
              {data.has_other_assets && (
                <Text style={{ color: colors.textMuted, fontSize: 11, marginTop: 8 }}>
                  {t("etf.xray.scopeNote", { defaultValue: "Solo se muestran tus ETFs — tus acciones individuales no entran en estos cálculos." })}
                </Text>
              )}
            </GlowCard>

            <View style={{ flexDirection: "row", gap: 8, marginVertical: 16, flexWrap: "wrap" }}>
              {([
                { key: "posiciones", label: t("portfolio.distribution.dimensionSelector.positions", { defaultValue: "Posiciones" }) },
                { key: "sectores", label: t("portfolio.distribution.dimensionSelector.sectors", { defaultValue: "Sectores" }) },
                { key: "geografia", label: t("portfolio.distribution.dimensionSelector.geography", { defaultValue: "Geografía" }) },
              ] as const).map((o) => (
                <TouchableOpacity
                  key={o.key}
                  onPress={() => setDimension(o.key)}
                  style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20, backgroundColor: dimension === o.key ? GOLD : colors.cardElevated }}
                >
                  <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: dimension === o.key ? "#04140c" : colors.textSub }}>{o.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {dimension === "posiciones" && (
              <PositionsView
                positions={data.positions}
                topPositions={data.concentration.top_positions}
                largestPct={data.concentration.largest_single_position_pct}
                totalValue={data.valuation.total_value_verified}
                positionCount={data.valuation.position_count}
                currency={data.currency}
                na={na}
                t={t}
                colors={colors}
              />
            )}
            {dimension === "sectores" && (
              <SectorsView
                bySector={data.sector_exposure.by_sector}
                coveragePct={data.sector_exposure.coverage_pct}
                positions={data.positions}
                insights={data.insights}
                currency={data.currency}
                na={na}
                t={t}
                lang={lang}
                colors={colors}
              />
            )}
            {dimension === "geografia" && (
              <GeographyView
                byCountry={data.geographic_exposure.by_country}
                etfCoveragePct={data.geographic_exposure.etf_underlying_coverage_pct}
                equityCoveragePct={data.geographic_exposure.equity_domicile_coverage_pct}
                nonApplicableValue={data.geographic_exposure.etf_non_applicable_value}
                currency={data.currency}
                na={na}
                t={t}
                colors={colors}
              />
            )}

            <View style={{ marginTop: 28 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 6 }}>
                <DiagIconDot name="sparkles-outline" color={GOLD} size={28} />
                <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: colors.text, flex: 1 }}>
                  {t("etf.xray.simTitle", { defaultValue: "¿Qué pasaría si agregas otro ETF?" })}
                </Text>
              </View>
              <Text style={{ color: colors.textSub, fontSize: 12.5, lineHeight: 17, marginBottom: 12 }}>
                {t("etf.xray.simSubtitle", { defaultValue: "Simula sumar un ETF de otro sector, región o índice a tu radiografía actual — solo ETFs, nunca acciones individuales." })}
              </Text>

              <View style={{ flexDirection: "row", gap: 8, marginBottom: 10 }}>
                <TextInput
                  value={simTicker}
                  onChangeText={setSimTicker}
                  placeholder={t("etf.xray.tickerPlaceholder", { defaultValue: "Ticker del ETF" })}
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                  style={[st.input, { flex: 1 }]}
                />
                <TextInput
                  value={simAmount}
                  onChangeText={setSimAmount}
                  keyboardType="numeric"
                  style={[st.input, { width: 90 }]}
                />
              </View>
              <TouchableOpacity
                onPress={runSimulation}
                disabled={simLoading || !simTicker.trim()}
                style={[st.runBtn, (simLoading || !simTicker.trim()) && { opacity: 0.5 }]}
              >
                {simLoading ? <ActivityIndicator color="#04140c" /> : <Text style={st.runBtnText}>{t("etf.xray.simRun", { defaultValue: "Simular" })}</Text>}
              </TouchableOpacity>

              {simError && <Text style={{ color: "#F87171", fontSize: 12.5, marginTop: 8 }}>{simError}</Text>}

              {simResult && (
                <GlowCard colors={colors} tint={GOLD} style={{ marginTop: 14 }}>
                  <Text style={{ color: colors.text, fontSize: 13.5, fontFamily: "DMSans_700Bold", marginBottom: 6 }}>
                    {t("etf.xray.simResultTitle", { ticker: simResult.hypothetical_ticker, amount: fmtMoney(simResult.amount, data.currency, na), defaultValue: `Con ${simResult.hypothetical_ticker}` })}
                  </Text>
                  <Text style={{ color: colors.textSub, fontSize: 12, marginBottom: 10 }}>
                    {fmtMoney(simResult.before.valuation.total_value_verified, data.currency, na)} → {fmtMoney(simResult.after.valuation.total_value_verified, data.currency, na)}
                  </Text>
                  <Text style={st.deltaSectionLabel}>{t("etf.xray.sectorDeltaTitle", { defaultValue: "Cambio en sectores" })}</Text>
                  {simResult.sector_deltas.slice(0, 6).map((d, i) => (
                    <DeltaRow key={i} label={d.sector ?? ""} before={d.pct_before} after={d.pct_after} delta={d.delta_pct_points} na={na} colors={colors} />
                  ))}
                  <Text style={[st.deltaSectionLabel, { marginTop: 10 }]}>{t("etf.xray.countryDeltaTitle", { defaultValue: "Cambio geográfico" })}</Text>
                  {simResult.country_deltas.slice(0, 6).map((d, i) => (
                    <DeltaRow key={i} label={d.country ?? ""} before={d.pct_before} after={d.pct_after} delta={d.delta_pct_points} na={na} colors={colors} />
                  ))}
                </GlowCard>
              )}
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function DeltaRow({ label, before, after, delta, na, colors }: { label: string; before: number | null; after: number | null; delta: number | null; na: string; colors: any }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 6 }}>
      <Text style={{ color: colors.text, fontSize: 12.5, fontFamily: "DMSans_600SemiBold", flex: 1 }} numberOfLines={1}>{label}</Text>
      <Text style={{ color: colors.textSub, fontSize: 11.5 }}>
        {fmtPct(before, na)} → {fmtPct(after, na)}
        {delta !== null && <Text style={{ color: colors.text, fontFamily: "DMSans_700Bold" }}>  {delta >= 0 ? "+" : ""}{delta.toFixed(1)}pp</Text>}
      </Text>
    </View>
  );
}

function makeStyles(colors: any) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.bg },
    header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 10 },
    backBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
    headerTitle: { fontSize: 15.5, fontFamily: "DMSans_800ExtraBold", color: colors.text },
    content: { padding: 16, paddingBottom: 40 },
    subtitle: { color: colors.textSub, fontSize: 13, lineHeight: 18, marginBottom: 16 },
    input: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: colors.text, fontSize: 13, backgroundColor: colors.cardElevated },
    runBtn: { backgroundColor: GOLD, borderRadius: 14, paddingVertical: 12, alignItems: "center" },
    runBtnText: { color: "#04140c", fontFamily: "DMSans_800ExtraBold", fontSize: 13.5 },
    deltaSectionLabel: { fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, color: colors.textMuted, marginBottom: 4 },
  });
}
