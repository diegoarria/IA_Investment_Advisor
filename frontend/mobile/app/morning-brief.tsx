import React, { useCallback, useEffect, useRef, useState } from "react";
import { View, Text, TouchableOpacity, ScrollView, SafeAreaView, ActivityIndicator, StyleSheet } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../src/lib/ThemeContext";
import { morningBriefFullApi } from "../src/lib/api";
import StockAvatar from "../src/components/StockAvatar";
import PaywallModal from "../src/components/PaywallModal";

interface TopMover { ticker: string; change_pct: number; impact_usd: number; }
interface NewsItem { ticker: string; headline: string; category: string | null; }
interface EventItem { type: string; ticker: string | null; label: string; impact: string | null; }
interface MorningBriefData {
  is_premium: true;
  has_portfolio?: boolean;
  portfolio_value: number | null;
  change_usd: number | null;
  change_pct: number | null;
  sp500_change_pct: number | null;
  top_mover: TopMover | null;
  news: NewsItem[];
  events: EventItem[];
}
interface MorningBriefTeaser {
  is_premium: false;
  has_portfolio?: boolean;
  portfolio_value: number | null;
  change_usd: number | null;
  change_pct: number | null;
  news_count: number;
  events_count: number;
}

// Diego (2026-09-27): the Morning Brief must ALWAYS open — never sit
// spinning and then say "no hay información". The backend now always
// returns a brief (market part even without a portfolio) within ~12s; the
// app retries on its own and, as a last resort, offers a retry button.
const RETRY_DELAYS_MS = [0, 1500, 4000];
const BRIEF_TIMEOUT_MS = 45000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fmtUsd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export default function MorningBriefScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();

  const [data, setData] = useState<MorningBriefData | MorningBriefTeaser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);

  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(false);
    for (const delay of RETRY_DELAYS_MS) {
      if (delay) await sleep(delay);
      if (seq !== loadSeq.current) return;
      try {
        const res = await morningBriefFullApi.get(BRIEF_TIMEOUT_MS);
        if (seq !== loadSeq.current) return;
        setData(res.data);
        setLoading(false);
        return;
      } catch {}
    }
    if (seq !== loadSeq.current) return;
    setError(true);
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  const isUp = (data?.change_usd ?? 0) >= 0;
  const isPremiumData = data?.is_premium === true;
  const hasPortfolio = data ? data.has_portfolio !== false && data.portfolio_value !== null : false;
  const sp500Up = ((isPremiumData ? data.sp500_change_pct : null) ?? 0) >= 0;

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <ScrollView contentContainerStyle={st.content}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
          <Text style={[st.title, { color: colors.text, marginBottom: 0 }]}>🧠 {t("morningBrief.title")}</Text>
          <TouchableOpacity
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home" as any))}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityLabel="Cerrar"
          >
            <Ionicons name="close" size={24} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {loading ? (
          <ActivityIndicator color={colors.accentLight} style={{ marginTop: 40 }} />
        ) : error || !data ? (
          <View style={[st.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={{ fontSize: 13, color: colors.textMuted, textAlign: "center", marginBottom: 14 }}>{t("morningBrief.loadError")}</Text>
            <TouchableOpacity onPress={load} style={{ backgroundColor: "#00d47e", borderRadius: 14, paddingVertical: 10, paddingHorizontal: 24 }}>
              <Text style={{ color: "#000", fontFamily: "DMSans_800ExtraBold", fontSize: 13 }}>{t("morningBrief.retry")}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {!hasPortfolio ? (
              <View style={[st.valueCard, { backgroundColor: colors.bgRaised, borderColor: colors.border }]}>
                <Text style={{ fontSize: 13, lineHeight: 18, color: colors.textSub }}>{t("morningBrief.noPortfolio")}</Text>
                {isPremiumData && data.sp500_change_pct != null && (
                  <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 8 }}>
                    S&P 500: <Text style={{ color: sp500Up ? "#00d47e" : "#ef4444", fontFamily: "DMSans_800ExtraBold" }}>{sp500Up ? "+" : ""}{data.sp500_change_pct}%</Text>
                  </Text>
                )}
              </View>
            ) : (
            <View style={[st.valueCard, { backgroundColor: colors.bgRaised, borderColor: colors.border }]}>
              <Text style={{ fontSize: 10, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.5, color: colors.textMuted, marginBottom: 4 }}>
                {t("morningBrief.portfolioLabel").toUpperCase()}
              </Text>
              <Text style={{ fontSize: 26, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{fmtUsd(data.portfolio_value ?? 0)}</Text>
              {data.change_usd !== null && data.change_pct !== null && (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6 }}>
                  <Ionicons name={isUp ? "trending-up" : "trending-down"} size={14} color={isUp ? "#00d47e" : "#ef4444"} />
                  <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: isUp ? "#00d47e" : "#ef4444" }}>
                    {isUp ? "+" : ""}{fmtUsd(data.change_usd)} ({isUp ? "+" : ""}{data.change_pct}%)
                  </Text>
                </View>
              )}
              {isPremiumData && data.sp500_change_pct !== null && (
                <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 4 }}>
                  S&P 500: <Text style={{ color: sp500Up ? "#00d47e" : "#ef4444", fontFamily: "DMSans_800ExtraBold" }}>{sp500Up ? "+" : ""}{data.sp500_change_pct}%</Text>
                </Text>
              )}
            </View>
            )}

            {isPremiumData && data.news.length === 0 && data.events.length === 0 && (
              <Text style={{ fontSize: 12, color: colors.textMuted, marginBottom: 14 }}>{t("morningBrief.quietDay")}</Text>
            )}

            {isPremiumData ? (
              <>
                {data.top_mover && (
                  <View style={{ marginBottom: 14 }}>
                    <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 6 }}>🏆 {t("morningBrief.topMoverLabel")}</Text>
                    <TouchableOpacity
                      onPress={() => router.push(`/stock/${data.top_mover!.ticker}` as any)}
                      style={[st.moverCard, { backgroundColor: colors.card, borderColor: colors.border }]}
                    >
                      <StockAvatar ticker={data.top_mover.ticker} size={32} />
                      <View style={{ marginLeft: 10 }}>
                        <Text style={{ fontSize: 14, fontFamily: "DMSans_700Bold", color: colors.text }}>{data.top_mover.ticker}</Text>
                        <Text style={{ fontSize: 11, color: data.top_mover.change_pct >= 0 ? "#00d47e" : "#ef4444" }}>
                          {data.top_mover.change_pct >= 0 ? "+" : ""}{data.top_mover.change_pct}% · {fmtUsd(data.top_mover.impact_usd)} {t("morningBrief.impactLabel")}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  </View>
                )}

                {data.news.length > 0 && (
                  <View style={{ marginBottom: 14 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 }}>
                      <Ionicons name="newspaper-outline" size={14} color={colors.text} />
                      <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("morningBrief.newsLabel")}</Text>
                    </View>
                    <View style={[st.list, { borderColor: colors.border }]}>
                      {data.news.map((n, i) => (
                        <View key={i} style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.card, borderTopWidth: i > 0 ? 1 : 0, borderColor: colors.border }}>
                          <Text style={{ fontSize: 10, fontFamily: "DMSans_800ExtraBold", color: colors.accentLight, marginTop: 1 }}>{n.ticker}</Text>
                          <Text style={{ flex: 1, fontSize: 12, lineHeight: 16, color: colors.text }}>{n.headline}</Text>
                        </View>
                      ))}
                    </View>
                  </View>
                )}

                {data.events.length > 0 && (
                  <View style={{ marginBottom: 16 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 }}>
                      <Ionicons name="time-outline" size={14} color={colors.text} />
                      <Text style={{ fontSize: 11, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("morningBrief.watchTodayLabel")}</Text>
                    </View>
                    <View style={[st.list, { borderColor: colors.border }]}>
                      {data.events.map((e, i) => (
                        <View key={i} style={{ paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.card, borderTopWidth: i > 0 ? 1 : 0, borderColor: colors.border }}>
                          <Text style={{ fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.text }}>{i + 1}. {e.label}</Text>
                          {e.impact && (
                            <Text style={{ fontSize: 11.5, lineHeight: 16, color: colors.textSub, marginTop: 3 }}>{e.impact}</Text>
                          )}
                        </View>
                      ))}
                    </View>
                  </View>
                )}
              </>
            ) : (
              <>
                <View style={{ flexDirection: "row", gap: 10, marginBottom: 14 }}>
                  <View style={[st.teaserStat, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    <Ionicons name="newspaper-outline" size={16} color={colors.accentLight} />
                    <View style={{ marginLeft: 8 }}>
                      <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{data.news_count}</Text>
                      <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("morningBrief.teaserNewsLabel")}</Text>
                    </View>
                  </View>
                  <View style={[st.teaserStat, { backgroundColor: colors.card, borderColor: colors.border }]}>
                    <Ionicons name="time-outline" size={16} color={colors.accentLight} />
                    <View style={{ marginLeft: 8 }}>
                      <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{data.events_count}</Text>
                      <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("morningBrief.teaserEventsLabel")}</Text>
                    </View>
                  </View>
                </View>
                <TouchableOpacity
                  onPress={() => setPaywallOpen(true)}
                  style={[st.premiumCta, { backgroundColor: colors.bgRaised, flexDirection: "row", justifyContent: "center", gap: 6, marginBottom: 16 }]}
                >
                  <Ionicons name="lock-closed" size={14} color={colors.textMuted} />
                  <Text style={{ color: colors.textMuted, fontFamily: "DMSans_800ExtraBold", fontSize: 13 }}>{t("morningBrief.premiumCta")}</Text>
                </TouchableOpacity>
              </>
            )}

            <TouchableOpacity
              onPress={() => router.navigate("/(tabs)/portfolio")}
              style={{ backgroundColor: "#00d47e", borderRadius: 16, paddingVertical: 14, alignItems: "center" }}
            >
              <Text style={{ color: "#000", fontFamily: "DMSans_800ExtraBold", fontSize: 14 }}>{t(hasPortfolio ? "morningBrief.seeFullPortfolio" : "morningBrief.addPortfolio")}</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
      {data && !isPremiumData && (
        <PaywallModal
          visible={paywallOpen}
          onClose={() => setPaywallOpen(false)}
          reason={t("morningBrief.premiumReason", { newsCount: data.news_count, eventsCount: data.events_count })}
        />
      )}
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20 },
  teaserStat: { flex: 1, flexDirection: "row", alignItems: "center", borderRadius: 16, borderWidth: 1, padding: 12 },
  premiumCta: { paddingVertical: 12, borderRadius: 16 },
  title: { fontSize: 20, fontFamily: "DMSans_800ExtraBold", marginBottom: 16 },
  emptyCard: { borderRadius: 20, borderWidth: 1, padding: 32, alignItems: "center" },
  valueCard: { borderRadius: 16, borderWidth: 1, padding: 14, marginBottom: 14 },
  moverCard: { borderRadius: 16, borderWidth: 1, padding: 12, flexDirection: "row", alignItems: "center" },
  list: { borderRadius: 16, borderWidth: 1, overflow: "hidden" },
});
