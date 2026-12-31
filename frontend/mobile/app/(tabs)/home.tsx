import React, { useEffect, useState, useCallback, useRef, useMemo } from "react";
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  Image, RefreshControl, Animated, Dimensions,
  Modal, Pressable, ActivityIndicator, Linking, TextInput, Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Path, Defs, LinearGradient, Stop, Circle } from "react-native-svg";
import { LinearGradient as ExpoLinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { router, useFocusEffect } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { useAppStore } from "../../src/lib/profileStore";
import { profileApi, syncApi, billingApi, feedbackApi, learnApi } from "../../src/lib/api";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import { useFxRate } from "../../src/lib/useFxRate";
import { useLearnStore, getUnclaimedMilestones, type StreakMilestone, getNextMilestone } from "../../src/lib/learnStore";
import StreakMilestoneModal from "../../src/components/StreakMilestoneModal";
import { useSubscriptionStore } from "../../src/lib/subscriptionStore";
import { hasPremiumAccess } from "../../src/lib/subscriptionStore";
import { marketApi, notificationsApi, portfolioExposureApi } from "../../src/lib/api";
import { useCashDividends } from "../../src/lib/cashDividendsStore";
import { useChatStore } from "../../src/lib/chatStore";
import { usePaperStore } from "../../src/lib/paperStore";
import StockAvatar from "../../src/components/StockAvatar";
import InsightCallout from "../../src/components/InsightCallout";
import MobileOnboardingChecklist, { type OnboardingStep } from "../../src/components/MobileOnboardingChecklist";
import MobileHomeScreenPickerModal, { HOME_SCREEN_KEY } from "../../src/components/MobileHomeScreenPickerModal";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "../../src/lib/supabase";
import PricingModal from "../../src/components/PricingModal";
import MorningBriefCard from "../../src/components/MorningBriefCard";
import BalanceVisibilityToggle from "../../src/components/BalanceVisibilityToggle";
import { useBalanceVisibilityStore } from "../../src/lib/balanceVisibilityStore";
import ExplainButton from "../../src/components/ExplainButton";
import { isDismissedToday, dismissToday, isWeekdayET } from "../../src/lib/dailyDismiss";
import { isNYSEOpen, readPriceCache, writePriceCache, needsPriceRefresh } from "../../src/lib/marketHours";
import { whenModalGuardClear } from "../../src/lib/paywallModalGuard";

// ── Sparkline helpers ─────────────────────────────────────────────────────────
function sparkPath(prices: number[], w: number, h: number, close = false): string {
  if (prices.length < 2) return "";
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const rng = max - min || 1;
  const pad = 1.5;
  const pts = prices.map((p, i) => {
    const x = pad + (i / (prices.length - 1)) * (w - pad * 2);
    const y = pad + (h - pad * 2) - ((p - min) / rng) * (h - pad * 2);
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  const line = pts.map((pt, i) => `${i === 0 ? "M" : "L"} ${pt}`).join(" ");
  return close ? `${line} L ${(w - pad).toFixed(1)} ${h} L ${pad.toFixed(1)} ${h} Z` : line;
}

function Sparkline({ prices, color, width = 72, height = 32 }: {
  prices: number[]; color: string; width?: number; height?: number;
}) {
  const gradId = `g${color.replace("#","")}`;
  return (
    <Svg width={width} height={height}>
      <Defs>
        <LinearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0"   stopColor={color} stopOpacity="0.28" />
          <Stop offset="1"   stopColor={color} stopOpacity="0"    />
        </LinearGradient>
      </Defs>
      <Path d={sparkPath(prices, width, height, true)} fill={`url(#${gradId})`} />
      <Path d={sparkPath(prices, width, height)} stroke={color} strokeWidth="1.6"
            fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

// ── Index detail modal ────────────────────────────────────────────────────────
interface IdxData {
  name: string; symbol: string; price: number | null; change: number; change_pct: number;
  futures_price?: number | null; futures_change_pct?: number | null;
  session?: "pre" | "regular" | "after" | "futures" | "closed";
}
interface NewsItem { uuid: string; title: string; publisher: string; url: string; timestamp: number; thumbnail: string | null; }

const SHORT: Record<string, string> = {
  "^GSPC": "S&P 500", "^IXIC": "Nasdaq", "^DJI": "Dow Jones", "^RUT": "Russell", "^VIX": "VIX",
};

function relTime(ts: number, t: (k: string, o?: any) => string): string {
  const h = Math.floor((Date.now() / 1000 - ts) / 3600);
  if (h < 1) return t("home.idx.now");
  if (h === 1) return t("home.idx.hoursAgoOne");
  if (h < 24) return t("home.idx.hoursAgo", { h });
  const d = Math.floor(h / 24);
  return d === 1 ? t("home.idx.yesterday") : t("home.idx.daysAgo", { d });
}

const IDX_PERIOD_KEYS = ["1d", "5d", "6m", "ytd", "1y", "5y", "max"] as const;

function calcReturn(prices: number[]): number | null {
  if (prices.length < 2 || prices[0] === 0) return null;
  return ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100;
}

function IndexDetailModal({ idx, chartPrices, onClose, colors }: {
  idx: IdxData; chartPrices: number[]; onClose: () => void; colors: any;
}) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState("1d");
  const [periodPrices, setPeriodPrices] = useState(chartPrices);
  const [periodLoading, setPeriodLoading] = useState(false);
  const [news, setNews]     = useState<NewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(true);
  const priceCache = useRef<Record<string, number[]>>({ "1d": chartPrices });

  useEffect(() => {
    marketApi.getIndexNews(idx.symbol)
      .then((res: any) => setNews((res.data ?? []).slice(0, 3)))
      .catch(() => {})
      .finally(() => setNewsLoading(false));
  }, [idx.symbol]);

  const loadPeriod = async (p: string) => {
    setPeriod(p);
    if (priceCache.current[p]) { setPeriodPrices(priceCache.current[p]); return; }
    setPeriodLoading(true);
    try {
      const res: any = await marketApi.getChart(idx.symbol, p);
      const prices: number[] = res?.data?.prices ?? [];
      priceCache.current[p] = prices;
      setPeriodPrices(prices);
    } catch {}
    setPeriodLoading(false);
  };

  const isHistorical = period !== "1d" && period !== "5d";
  const periodReturn  = isHistorical ? calcReturn(periodPrices) : null;
  const useFutures    = !isHistorical && (idx.session === "pre" || idx.session === "after" || idx.session === "futures") && idx.futures_price != null;
  const displayPrice  = useFutures ? idx.futures_price! : idx.price;
  const displayPct    = periodReturn ?? (useFutures ? (idx.futures_change_pct ?? 0) : idx.change_pct);
  const sessionLabel  = idx.session === "pre" ? t("home.markets.session.pre")
    : idx.session === "after" ? t("home.markets.session.after")
    : idx.session === "futures" ? t("home.markets.session.futures")
    : null;
  const up   = displayPct >= 0;
  const col  = up ? "#22c55e" : "#ef4444";
  const CHDIMS = { w: W - 80, h: 140 };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={idxMStyles.overlay} onPress={onClose}>
        <Pressable style={[idxMStyles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
                   onPress={(e) => e.stopPropagation()}>

          {/* Header */}
          <View style={idxMStyles.header}>
            <View>
              <View style={{ flexDirection: "row", alignItems: "center" }}>
                <Text style={[idxMStyles.name, { color: colors.text }]}>
                  {SHORT[idx.symbol] ?? idx.name}
                </Text>
                {useFutures && sessionLabel && (
                  <Text style={{
                    fontSize: 9, fontFamily: "DMSans_700Bold", color: "#f59e0b",
                    backgroundColor: "rgba(245, 158, 11, 0.15)", borderRadius: 5,
                    paddingHorizontal: 5, paddingVertical: 1.5, marginLeft: 6, overflow: "hidden",
                  }}>{sessionLabel}</Text>
                )}
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 4 }}>
                <Text style={{ fontSize: 22, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>
                  {displayPrice != null
                    ? idx.symbol === "^VIX"
                      ? displayPrice.toFixed(2)
                      : displayPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                    : "—"}
                </Text>
                <View style={[idxMStyles.changePill, { backgroundColor: col + "18" }]}>
                  <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: col }}>
                    {up ? "▲" : "▼"} {Math.abs(displayPct).toFixed(2)}%
                  </Text>
                </View>
                {isHistorical && (
                  <Text style={{ fontSize: 10, color: colors.textDim, fontFamily: "DMSans_600SemiBold" }}>
                    {t(`home.idx.periods.${period}`)}
                  </Text>
                )}
              </View>
              {isHistorical && (
                <Text style={{ fontSize: 11, color: colors.textDim, marginTop: 3 }}>
                  {t("home.idx.today")}{" "}
                  <Text style={{ color: idx.change_pct >= 0 ? "#22c55e" : "#ef4444", fontFamily: "DMSans_700Bold" }}>
                    {idx.change_pct >= 0 ? "+" : ""}{idx.change_pct.toFixed(2)}%
                  </Text>
                </Text>
              )}
            </View>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Ionicons name="close" size={22} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          {/* Period selector */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
                      contentContainerStyle={idxMStyles.periods}>
            {IDX_PERIOD_KEYS.map((key) => (
              <TouchableOpacity key={key} onPress={() => loadPeriod(key)}
                                style={[idxMStyles.periodBtn,
                                        period === key && { backgroundColor: col + "22", borderColor: col + "60" }]}>
                <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold",
                               color: period === key ? col : colors.textMuted }}>
                  {t(`home.idx.periods.${key}`)}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          {/* Chart */}
          <View style={{ alignItems: "center", paddingVertical: 8, paddingHorizontal: 20 }}>
            {periodLoading ? (
              <View style={{ width: CHDIMS.w, height: CHDIMS.h, alignItems: "center", justifyContent: "center" }}>
                <ActivityIndicator color={col} />
              </View>
            ) : periodPrices.length > 1 ? (
              <Sparkline prices={periodPrices} color={col} width={CHDIMS.w} height={CHDIMS.h} />
            ) : (
              <View style={{ width: CHDIMS.w, height: CHDIMS.h, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: colors.textDim, fontSize: 12 }}>{t("home.idx.noData")}</Text>
              </View>
            )}
          </View>

          {/* Divider */}
          <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginHorizontal: 20 }} />

          {/* News */}
          <View style={{ paddingHorizontal: 20, paddingTop: 14, paddingBottom: 20 }}>
            <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.textMuted,
                           letterSpacing: 0.6, textTransform: "uppercase", marginBottom: 10 }}>
              {t("home.idx.news")}
            </Text>
            {newsLoading ? (
              <ActivityIndicator color={colors.accentLight} style={{ marginTop: 8 }} />
            ) : news.length === 0 ? (
              <Text style={{ color: colors.textDim, fontSize: 12 }}>{t("home.idx.noNews")}</Text>
            ) : (
              news.map((item, i) => (
                <TouchableOpacity key={item.uuid || i} onPress={() => Linking.openURL(item.url)}
                                  activeOpacity={0.75}
                                  style={[idxMStyles.newsRow, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}>
                  <View style={{ flex: 1 }}>
                    <View style={{ flexDirection: "row", gap: 6, alignItems: "flex-start" }}>
                      <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: colors.accentLight, flexShrink: 0 }}>{i + 1}.</Text>
                      <Text style={{ flex: 1, fontSize: 13, fontFamily: "DMSans_600SemiBold", color: colors.text, lineHeight: 18 }} numberOfLines={2}>
                        {item.title}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 11, color: colors.textDim, marginTop: 4 }}>
                      {item.publisher} · {relTime(item.timestamp, t)}
                    </Text>
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: colors.accentLight, marginTop: 4 }}>
                      {t("home.idx.readArticle")}
                    </Text>
                  </View>
                  {item.thumbnail && (
                    <Image source={{ uri: item.thumbnail }} style={idxMStyles.thumb} resizeMode="cover" />
                  )}
                </TouchableOpacity>
              ))
            )}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const idxMStyles = StyleSheet.create({
  overlay:    { flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "flex-end" },
  card:       { borderRadius: 24, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden",
                maxHeight: "88%", borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  header:     { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between",
                paddingHorizontal: 20, paddingTop: 20, paddingBottom: 12 },
  name:       { fontSize: 13, fontFamily: "DMSans_600SemiBold", letterSpacing: 0.3, textTransform: "uppercase", opacity: 0.6 },
  changePill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  periods:    { flexDirection: "row", gap: 6, paddingHorizontal: 20, marginBottom: 4 },
  periodBtn:  { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 20 },
  newsRow:    { flexDirection: "row", gap: 12, paddingVertical: 12, alignItems: "flex-start" },
  thumb:      { width: 72, height: 56, borderRadius: 10, flexShrink: 0 },
});

const { width: W } = Dimensions.get("window");

const CURRENCY_SYMBOL: Record<string, string> = {
  USD: "$", EUR: "€", GBP: "£", JPY: "¥", MXN: "$", ARS: "$", BRL: "R$",
};

function fmt(n: number, currency = "USD") {
  const sym = CURRENCY_SYMBOL[currency] ?? "$";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}${sym}${(abs / 1_000_000).toFixed(2)}M`;
  return `${sign}${sym}${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(n: number) {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

// ── Skeleton placeholder ──────────────────────────────────────────────────────
function Skeleton({ w, h, r = 8 }: { w: number | string; h: number; r?: number }) {
  const anim = useRef(new Animated.Value(0.4)).current;
  useEffect(() => {
    Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 1, duration: 800, useNativeDriver: true }),
        Animated.timing(anim, { toValue: 0.4, duration: 800, useNativeDriver: true }),
      ])
    ).start();
  }, []);
  return (
    <Animated.View style={{
      width: w as any, height: h, borderRadius: r,
      backgroundColor: "#1a2540", opacity: anim,
    }} />
  );
}

// ── Streak Ring ───────────────────────────────────────────────────────────────
// Progress ring (0-1) with content in the middle — streak, maturity.
function MiniRing({ pct, color, children }: { pct: number; color: string; children: React.ReactNode }) {
  const { colors } = useTheme();
  const size = 56, stroke = 5, r = (size - stroke) / 2, c = 2 * Math.PI * r;
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute" }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.border} strokeWidth={stroke} fill="none" />
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} fill="none" strokeLinecap="round"
                strokeDasharray={`${c * Math.max(0, Math.min(1, pct))} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </Svg>
      {children}
    </View>
  );
}

function StreakRing({ streak }: { streak: number }) {
  const { colors } = useTheme();
  const next = getNextMilestone(streak);
  return (
    <MiniRing pct={next ? streak / next.days : 1} color="#f59e0b">
      <Text style={[ss.streakNum, { color: streak > 0 ? colors.text : colors.textMuted }]}>{streak}</Text>
    </MiniRing>
  );
}

// ── Quick Action Chip ─────────────────────────────────────────────────────────
function ActionChip({ icon, label, onPress, accent = false, colors }: any) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.8}
      style={[ss.chip, { backgroundColor: colors.card, borderColor: colors.border }]}
    >
      <View style={[ss.chipIcon, { backgroundColor: accent ? colors.accent : colors.bgRaised }]}>
        <Ionicons name={icon} size={19} color={accent ? "#fff" : colors.text} />
      </View>
      <Text style={[ss.chipLabel, { color: colors.text }]} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

export default function HomeScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const profile    = useAppStore((s) => s.profile);
  const setProfile = useAppStore((s) => s.setProfile);
  const openSidebar = useAppStore((s) => s.openSidebar);
  const maturity   = useAppStore((s) => s.maturityScore);
  const streak              = useLearnStore((s) => s.streak);
  const completedToday      = useLearnStore((s) => s.completedToday);
  const claimedMilestones   = useLearnStore((s) => s.claimedMilestones);
  const setClaimedMilestones = useLearnStore((s) => s.setClaimedMilestones);
  const markMilestoneClaimed = useLearnStore((s) => s.markMilestoneClaimed);
  const [pendingMilestone, setPendingMilestone] = React.useState<StreakMilestone | null>(null);
  const [claimingMilestone, setClaimingMilestone] = React.useState(false);
  // Every pending delay/poll started by loadData's duo/milestone/feedback
  // guard-wait below (see whenModalGuardClear) — cancelled on unmount so
  // none of them can call a state setter after this screen is gone.
  const pendingGuardWaitsRef = useRef<Array<() => void>>([]);
  useEffect(() => {
    return () => {
      pendingGuardWaitsRef.current.forEach((cancel) => cancel());
      pendingGuardWaitsRef.current = [];
    };
  }, []);
  const { positions, portfolioCurrency, closedPositions, inceptionDate } = usePortfolioStore();
  const fxRate = useFxRate(portfolioCurrency);
  // Cash + dividends from the one shared source every screen uses
  // (cashDividendsStore.ts) — last good value shown instantly, never wiped
  // by a failed request, same currency conversion everywhere.
  const { cashTotal, dividendTotal, cashTotalUSD, dividendTotalUSD } = useCashDividends(portfolioCurrency, fxRate);
  // Distinct holdings, not purchase lots — buying more of a ticker you
  // already own shouldn't inflate this count.
  const distinctPositionsCount = useMemo(() => new Set(positions.map((p) => p.ticker)).size, [positions]);
  const hasChatted = useChatStore((s) => s.sessions.some((sess) => sess.messages.length > 0));
  const subStore = useSubscriptionStore();
  const isPremium = hasPremiumAccess(subStore);

  const [prices,     setPrices]    = useState<Record<string, any>>({});
  const [news,       setNews]      = useState<any[]>([]);
  const [indices,    setIndices]       = useState<any[]>([]);
  const [indexCharts, setIndexCharts]     = useState<Record<string, number[]>>({});
  const [selectedIdx, setSelectedIdx]     = useState<IdxData | null>(null);
  const [idxRefresh,  setIdxRefresh]      = useState<Date | null>(null);
  const [unread,      setUnread]     = useState(0);
  const [totalNotifs, setTotalNotifs] = useState(0);
  const [topNotifs,   setTopNotifs]  = useState<any[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [loading,    setLoading]   = useState(true);
  const [ytdGain,    setYtdGain]   = useState<number | null>(null);
  const [ytdPct,     setYtdPct]    = useState<number | null>(null);
  const [shortGain,  setShortGain] = useState<number | null>(null);
  const [shortPct,   setShortPct]  = useState<number | null>(null);
  // Real "MAX" return from the backend — same field/formula as the Portfolio
  // screen's MAX toggle (POST /api/market/portfolio-returns, returns.max),
  // not the client-side cost-basis approximation below. null while loading.
  const [maxGain, setMaxGain] = useState<number | null>(null);
  const [maxPct,  setMaxPct]  = useState<number | null>(null);
  const [showGoalModal, setShowGoalModal] = useState(false);
  const [showScreenPicker, setShowScreenPicker] = useState(false);
  const [showPricing, setShowPricing] = useState(false);
  // Duo plan setup
  const [showDuoModal, setShowDuoModal] = useState(false);
  const [duoSecondaryEmail, setDuoSecondaryEmail] = useState("");
  const [duoSaving, setDuoSaving] = useState(false);
  const [duoMyEmail, setDuoMyEmail] = useState("");

  const [showFeedbackModal, setShowFeedbackModal] = useState(false);
  const [feedbackRating, setFeedbackRating]       = useState(0);
  const [feedbackMessage, setFeedbackMessage]     = useState("");
  const [feedbackSaving, setFeedbackSaving]       = useState(false);
  const [feedbackDone, setFeedbackDone]           = useState(false);
  const [goalDraft,     setGoalDraft]     = useState("");
  const [goalAmtDraft,  setGoalAmtDraft]  = useState("");
  const [savingGoal,    setSavingGoal]    = useState(false);
  const [goalError,     setGoalError]     = useState("");

  // ── Broker call (checklist item only — see onboardingSteps below) ─────────
  // Free-call window: 24h from broker_offer_seen_at (server-anchored so it's
  // consistent across devices). Starts ticking as soon as home is on screen
  // (see the mount effect below).
  const [freeWindowMsLeft, setFreeWindowMsLeft] = useState<number | null>(null);
  const freeWindowTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const BROKER_FREE_WINDOW_MS = 24 * 60 * 60 * 1000;
  const BROKER_CALENDLY_URL = "https://calendly.com/diego-arria19/sesion-1-1-con-diego-nuvos-ai";

  // Diego, 2026-09-15: "evitarme lo de Apple IAP... tal como lo hace
  // Spotify" — no paid checkout of any kind happens inside the app anymore
  // (Apple 3.1.1 bans it regardless of payment vendor or whether it opens
  // via Linking.openURL vs an embedded form). Once the 24h free window
  // expires, this just tells the user to book on the web instead of
  // opening a Stripe checkout.
  const handleBrokerCheckout = async () => {
    Alert.alert(t("home.broker.checkoutError"), t("pricingModal.manageOnWeb"));
  };

  // Shared entry point for the "book the broker call" checklist item: free
  // during the 24h window (straight to Calendly, no payment involved). Once
  // that window expires, booking now happens on nuvosai.com instead of a
  // paid checkout inside the app. Treat "not loaded yet" as still-free — a
  // slow network read should never accidentally block a user who was
  // actually still inside the window.
  const handleBookBrokerCall = async () => {
    const stillFree = freeWindowMsLeft === null || freeWindowMsLeft > 0;
    if (stillFree) {
      Linking.openURL(BROKER_CALENDLY_URL);
      return;
    }
    await handleBrokerCheckout();
  };

  const handleDuoSave = () => {
    if (!duoSecondaryEmail.includes("@")) return;
    Alert.alert(
      t("home.duo.confirmTitle"),
      `1. ${duoMyEmail || t("home.duo.yourAccountFallback")}\n2. ${duoSecondaryEmail}`,
      [
        { text: t("home.duo.confirmCancel"), style: "cancel" },
        {
          text: t("home.duo.confirmSave"),
          onPress: async () => {
            setDuoSaving(true);
            try {
              await billingApi.duoSetup(duoSecondaryEmail);
              setShowDuoModal(false);
              Alert.alert(t("home.duo.savedTitle"), t("home.duo.savedMsg"));
            } catch {
              Alert.alert(t("common.error"), t("home.duo.saveError"));
            } finally {
              setDuoSaving(false);
            }
          },
        },
      ]
    );
  };

  const startFreeWindowTimer = async () => {
    let seenMs: number;
    try {
      const res: any = await billingApi.brokerOfferSeen();
      seenMs = new Date(res.data.broker_offer_seen_at).getTime();
    } catch {
      // Fallback to AsyncStorage if backend unreachable
      const KEY = "nuvos_broker_upsell_seen_at";
      let stored = await AsyncStorage.getItem(KEY);
      if (!stored) { stored = String(Date.now()); await AsyncStorage.setItem(KEY, stored); }
      seenMs = Number(stored);
    }
    const tick = () => {
      const rem = BROKER_FREE_WINDOW_MS - (Date.now() - seenMs);
      setFreeWindowMsLeft(rem > 0 ? rem : 0);
    };
    tick();
    freeWindowTimerRef.current = setInterval(tick, 1000);
  };

  // Starts as soon as the checklist is on screen — not gated behind opening
  // the broker modal, since the free window applies to the checklist item too.
  useEffect(() => {
    startFreeWindowTimer();
    return () => { if (freeWindowTimerRef.current) clearInterval(freeWindowTimerRef.current); };
  }, []);


  const fmtCountdown = (ms: number) => {
    const h = Math.floor(ms / 3_600_000);
    const m = Math.floor((ms % 3_600_000) / 60_000);
    const s = Math.floor((ms % 60_000) / 1_000);
    return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
  };

  const lesson = (key: string, topicId: string, emoji: string) => ({
    emoji, topicId,
    title: t(`home.lessons.${key}.title`),
    body: t(`home.lessons.${key}.body`),
    tip: t(`home.lessons.${key}.tip`),
  });
  const DAILY_LESSONS = [
    lesson("diversif", "diversif", "🥧"),
    lesson("dca", "dca", "📅"),
    lesson("dividendo", "dividendo", "💰"),
    lesson("pe_ratio", "pe_ratio", "📈"),
    lesson("moat", "moat", "🛡️"),
    lesson("aversion", "aversion", "⚠️"),
    lesson("rebalanceo", "rebalanceo", "🔄"),
    lesson("fund", "fund", "📊"),
    lesson("horizonte", "diversif", "🎯"),
    lesson("fomo", "fomo", "🧠"),
    lesson("etf", "etf", "🏦"),
    lesson("comprar_negocios", "moat", "💡"),
    lesson("bull_bear", "bull_bear", "📉"),
    lesson("concentracion", "diversif", "🌍"),
  ];
  const dailyLesson = DAILY_LESSONS[new Date().getDay() % DAILY_LESSONS.length];

  const goalName   = profile?.investment_goal ?? null;
  const goalAmount = parseFloat((profile as any)?.investment_goal_amount ?? "0") || 0;

  const yearsToGoal = React.useMemo(() => {
    const pmt = parseFloat(profile?.monthly_contribution ?? "0") || 0;
    if (pmt <= 0 || goalAmount <= 0) return null;
    const rate = profile?.risk_tolerance === "aggressive" ? 0.12 : profile?.risk_tolerance === "conservative" ? 0.07 : 0.10;
    const r = rate / 12;
    const n = Math.log(1 + (goalAmount * r) / pmt) / Math.log(1 + r);
    if (!isFinite(n) || n <= 0) return null;
    const yrs = Math.ceil(n / 12);
    return yrs;
  }, [profile?.monthly_contribution, goalAmount, profile?.risk_tolerance]);

  const sym = CURRENCY_SYMBOL[portfolioCurrency] ?? "$";
  const balanceHidden = useBalanceVisibilityStore((s) => s.hidden);
  const mask = (s: string) => (balanceHidden ? "••••••" : s);

  // ── Computed portfolio totals ─────────────────────────────────────────────
  const { total, dayGain, dayGainPct, totalGain, totalGainPct } = React.useMemo(() => {
    if (!positions.length) return { total: 0, dayGain: 0, dayGainPct: 0, totalGain: 0, totalGainPct: 0 };
    let total = 0, dayGain = 0, costBasis = 0;
    for (const p of positions) {
      const px       = prices[p.ticker];
      const curr     = px?.price ?? p.avgPrice;
      // Derive previous close from change_pct: prev = curr / (1 + change_pct/100)
      const cp       = px?.change_pct ?? 0;
      const prev     = cp !== -100 ? curr / (1 + cp / 100) : curr;
      total     += curr * p.shares;
      dayGain   += (curr - prev) * p.shares;
      costBasis += p.avgPrice * p.shares;
    }
    const dayGainPct   = total > 0 ? (dayGain / (total - dayGain)) * 100 : 0;
    const totalGain    = total - costBasis;
    const totalGainPct = costBasis > 0 ? (totalGain / costBasis) * 100 : 0;
    return { total, dayGain, dayGainPct, totalGain, totalGainPct };
  }, [positions, prices]);

  // Positions can hold the same ticker more than once (separate buy lots) —
  // "Top Movers"/"Más caídas hoy" are about which STOCKS moved, not which
  // lots, so dedupe by ticker first. Without this, a ticker held in two lots
  // rendered two rows with the same React key ("Encountered two children
  // with the same key").
  const uniquePositionsByTicker = React.useMemo(() => {
    const seen = new Set<string>();
    return positions.filter((p) => {
      if (seen.has(p.ticker)) return false;
      seen.add(p.ticker);
      return true;
    });
  }, [positions]);

  // ── Top gainers today (positive movers only, sorted best first, max 4) ──────
  const movers = React.useMemo(() => {
    return [...uniquePositionsByTicker]
      .map((p) => {
        const px  = prices[p.ticker];
        const curr = px?.price ?? p.avgPrice;
        const chg  = px?.change_pct ?? 0;
        return { ...p, curr, chg };
      })
      .filter((m) => m.chg > 0)
      .sort((a, b) => b.chg - a.chg)
      .slice(0, 4);
  }, [uniquePositionsByTicker, prices]);

  // ── Top losers (only negative, sorted worst first, max 4) ─────────────────
  const losers = React.useMemo(() => {
    return [...uniquePositionsByTicker]
      .map((p) => {
        const px   = prices[p.ticker];
        const curr = px?.price ?? p.avgPrice;
        const chg  = px?.change_pct ?? 0;
        return { ...p, curr, chg };
      })
      .filter((m) => m.chg < 0)
      .sort((a, b) => a.chg - b.chg)
      .slice(0, 4);
  }, [uniquePositionsByTicker, prices]);

  // ── "Decide mejor" audit, 2026-09-11 — mirrors web's home/page.tsx:
  // real, honest insight (which position moved the most $ today, never
  // just biggest %) from data already loaded here — no new endpoint,
  // never shown with nothing real to say. ──────────────────────────────
  const topMoverInsight = React.useMemo(() => {
    if (uniquePositionsByTicker.length < 2) return null;
    let best: { ticker: string; dollarImpact: number; pct: number } | null = null;
    for (const p of uniquePositionsByTicker) {
      const px = prices[p.ticker];
      const curr = px?.price ?? p.avgPrice;
      const cp = px?.change_pct ?? 0;
      if (!cp) continue;
      const prev = cp !== -100 ? curr / (1 + cp / 100) : curr;
      const dollarImpact = (curr - prev) * p.shares * fxRate;
      if (!best || Math.abs(dollarImpact) > Math.abs(best.dollarImpact)) {
        best = { ticker: p.ticker, dollarImpact, pct: cp };
      }
    }
    return best;
  }, [uniquePositionsByTicker, prices, fxRate]);

  // Dismissible for the rest of today (Diego, 2026-09-12) — same
  // daily-reset pattern as the Morning Brief flashcard below, own key so
  // the two don't share state.
  const TOP_MOVER_INSIGHT_DISMISS_KEY = "nuvos_top_mover_insight_dismissed";
  const [topMoverDismissed, setTopMoverDismissed] = React.useState(false);
  React.useEffect(() => {
    isDismissedToday(TOP_MOVER_INSIGHT_DISMISS_KEY).then((dismissed) => {
      if (dismissed) setTopMoverDismissed(true);
    });
  }, []);

  // ETF sector-concentration nudge (Diego, 2026-12-30: "nudge de
  // solapamiento" → pivoted to sector/geo concentration, since real
  // holdings overlap needs FMP /etf/holdings access this plan doesn't
  // have). Reuses the EXACT same insight the ETF X-Ray screen already
  // computes (GET /etf-xray/{id}'s "dominant_sector" observation) — no
  // new backend logic, and it never shows unless that real observation
  // actually fired (>= 30% of the user's ETF-only value in one sector).
  const [etfConcentrationInsight, setEtfConcentrationInsight] = React.useState<{ sector: string; pct: number } | null>(null);
  const ETF_CONCENTRATION_INSIGHT_DISMISS_KEY = "nuvos_etf_concentration_insight_dismissed";
  const [etfConcentrationDismissed, setEtfConcentrationDismissed] = React.useState(false);
  React.useEffect(() => {
    isDismissedToday(ETF_CONCENTRATION_INSIGHT_DISMISS_KEY).then((dismissed) => {
      if (dismissed) setEtfConcentrationDismissed(true);
    });
    portfolioExposureApi.getEtfOnly()
      .then((res: any) => {
        const insight = (res.data?.insights ?? []).find((i: { category: string }) => i.category === "dominant_sector");
        if (insight?.supporting_data?.sector && insight.supporting_data.total_pct_of_portfolio != null) {
          setEtfConcentrationInsight({ sector: insight.supporting_data.sector, pct: insight.supporting_data.total_pct_of_portfolio });
        }
      })
      .catch(() => {});
  }, []);

  // ── Data loading ──────────────────────────────────────────────────────────
  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const tickers = positions.map((p) => p.ticker);
      // Diego, 2026-09-27: the portfolio value only moves during market
      // hours — show the last saved prices instantly, and only hit the
      // network when the market is open (or the saved close is stale).
      const priceCache = await readPriceCache();
      if (priceCache) setPrices((prev: any) => ({ ...priceCache.prices, ...prev }));
      const refreshPrices = tickers.length > 0 && needsPriceRefresh(priceCache, tickers);
      const [priceRes, notifRes, idxRes] = await Promise.allSettled([
        refreshPrices ? marketApi.getPrices(tickers) : Promise.resolve({ data: null }),
        notificationsApi.getAll(),
        marketApi.getIndices(),
      ]);
      if (priceRes.status === "fulfilled" && priceRes.value.data) {
        setPrices((prev: any) => ({ ...prev, ...priceRes.value.data }));
        writePriceCache(priceRes.value.data);
      }
      if (notifRes.status === "fulfilled") {
        const d = notifRes.value.data;
        setUnread(d?.unread_count ?? 0);
        const items: any[] = d?.notifications ?? d?.items ?? [];
        setTotalNotifs(items.length);
        setTopNotifs(items.slice(0, 2));
      }
      if (idxRes.status === "fulfilled") {
        const idxData: IdxData[] = idxRes.value.data ?? [];
        setIndices(idxData);
        setIdxRefresh(new Date());
        // Fetch 1D sparklines in background — no await, fire and forget
        idxData.forEach((idx: IdxData) => {
          marketApi.getChart(idx.symbol, "1d").then((res: any) => {
            const prices: number[] = res?.data?.prices ?? [];
            if (prices.length > 1) setIndexCharts(prev => ({ ...prev, [idx.symbol]: prices }));
          }).catch(() => {});
        });
      }

      // News + YTD only when we have positions
      if (tickers.length) {
        // Fire-and-forget, same as the portfolio-chart calls right below it —
        // news is below the fold and shouldn't block removing the skeleton.
        marketApi.getNews(tickers.slice(0, 6)).then((newsRes: any) => {
          if (newsRes) setNews((newsRes.data?.articles ?? newsRes.data?.news ?? []).slice(0, 6));
        }).catch(() => {});

        // Must match Portfolio page's posPayload exactly (including purchase_date) —
        // the backend uses purchase_date to adjust the base for mid-period buys, so
        // omitting it here would make the same endpoint return a different number.
        const posPayload = positions.map((p) => ({ ticker: p.ticker, shares: p.shares, avg_price: p.avgPrice, purchase_date: p.purchaseDate ?? null }));
        if (isPremium) {
          marketApi.getPortfolioChart(posPayload, "ytd").then((res: any) => {
            if (res?.data) { setYtdGain(res.data.period_amount ?? null); setYtdPct(res.data.period_pct ?? null); }
          }).catch(() => {});
          // Same call the Portfolio screen's MAX toggle uses (positions +
          // closed positions + inceptionDate) so "Total" here is pixel-identical
          // to what the user sees there, not a separate client-side estimate.
          const closedPosPayload = closedPositions.map((c) => ({
            ticker: c.ticker, shares: c.shares, avg_price: c.avgPrice, close_price: c.closePrice,
            purchase_date: c.purchaseDate ?? null, close_date: c.closeDate ?? null,
          }));
          marketApi.getPortfolioReturns(posPayload, closedPosPayload, inceptionDate).then((res: any) => {
            const max = res?.data?.returns?.max;
            if (max) { setMaxGain(max.amount ?? null); setMaxPct(max.pct ?? null); }
          }).catch(() => {});
        } else {
          marketApi.getPortfolioChart(posPayload, "5d").then((res: any) => {
            if (res?.data) { setYtdGain(res.data.period_amount ?? null); setYtdPct(res.data.period_pct ?? null); }
          }).catch(() => {});
          marketApi.getPortfolioChart(posPayload, "1mo").then((res: any) => {
            if (res?.data) { setShortGain(res.data.period_amount ?? null); setShortPct(res.data.period_pct ?? null); }
          }).catch(() => {});
        }
      }
    } catch {}

    // Check duo plan setup pending + sync claimed milestones (only on first load, not silent refresh)
    if (!silent) {
      billingApi.getStatus().then(async (res: any) => {
        if (res?.data?.duo_setup_pending) {
          const { data: { user } } = await supabase.auth.getUser();
          if (user?.email) setDuoMyEmail(user.email);
          // Deferred (not shown directly) so this never races a second
          // native Modal presentation against the push-permission Alert —
          // see whenModalGuardClear's own comment for the Apple rejection
          // this traces back to. Its cancel fn is tracked so navigating
          // away before the Alert closes can't call setShowDuoModal on an
          // unmounted screen.
          pendingGuardWaitsRef.current.push(whenModalGuardClear(() => setShowDuoModal(true)));
        }
        // Sync claimed milestones from server and show celebration for any unclaimed
        const serverClaimed: number[] = res?.data?.claimed_streak_milestones ?? [];
        setClaimedMilestones(serverClaimed);
        const currentStreak = useLearnStore.getState().streak;
        const unclaimed = getUnclaimedMilestones(currentStreak, serverClaimed);
        if (unclaimed.length > 0) {
          const timeoutId = setTimeout(() => {
            pendingGuardWaitsRef.current.push(whenModalGuardClear(() => setPendingMilestone(unclaimed[0])));
          }, 1200);
          pendingGuardWaitsRef.current.push(() => clearTimeout(timeoutId));
        }
      }).catch(() => {});

      // Check if feedback prompt should be shown
      feedbackApi.status().then((res: any) => {
        if (res?.data?.should_show) {
          const timeoutId = setTimeout(() => {
            pendingGuardWaitsRef.current.push(whenModalGuardClear(() => setShowFeedbackModal(true)));
          }, 3000);
          pendingGuardWaitsRef.current.push(() => clearTimeout(timeoutId));
        }
      }).catch(() => {});
    }

    // Full sync from server: maturity + investment goal
    syncApi.getAll().then((res: any) => {
      const d = res.data;
      // Maturity — bidirectional, keep highest
      const serverScore: number = d?.maturity?.score ?? 0;
      const serverHistory = d?.maturity?.history ?? [];
      const { maturityScore: localScore, maturityHistory: localHistory, profile } = useAppStore.getState();
      if (serverScore > localScore) {
        useAppStore.setState({ maturityScore: serverScore, maturityHistory: serverHistory });
      } else if (localScore > serverScore) {
        syncApi.pushMaturity(localScore, localHistory).catch(() => {});
      }
      // Investment goal — server is always source of truth
      if (profile && (d?.investment_goal !== undefined)) {
        useAppStore.setState({
          profile: {
            ...profile,
            investment_goal: d.investment_goal ?? profile.investment_goal,
            investment_goal_amount: d.investment_goal_amount ?? profile.investment_goal_amount,
          },
        });
      }
    }).catch(() => {});
    setLoading(false);
    setRefreshing(false);
  }, [positions, closedPositions, inceptionDate]);

  useFocusEffect(useCallback(() => {
    loadData(true);
    // Refresh prices + indices every 30s while screen is focused — market
    // hours only; outside them the numbers stay fixed (Diego, 2026-09-27).
    const id = setInterval(async () => {
      const tickers = positions.map((p) => p.ticker);
      if (tickers.length && needsPriceRefresh(await readPriceCache(), tickers)) {
        marketApi.getPrices(tickers)
          .then((res: any) => { if (res?.data) { setPrices((prev: any) => ({ ...prev, ...res.data })); writePriceCache(res.data); } })
          .catch(() => {});
      }
      if (!isNYSEOpen()) return;
      marketApi.getIndices()
        .then((res: any) => { if (res?.data) { setIndices(res.data ?? []); setIdxRefresh(new Date()); } })
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(id);
  }, [loadData, positions])); // eslint-disable-line react-hooks/exhaustive-deps

  const onRefresh = () => { setRefreshing(true); loadData(); };

  const GOAL_OPTIONS = [
    { key: "house",             label: t("common.goals.house"),             emoji: "🏠" },
    { key: "car",               label: t("common.goals.car"),               emoji: "🚗" },
    { key: "passive_income",    label: t("home.goalOptions.passive_income"), emoji: "💸" },
    { key: "retirement",        label: t("common.goals.retirement"),        emoji: "👴" },
    { key: "financial_freedom", label: t("common.goals.financial_freedom"), emoji: "🦅" },
    { key: "long_term_wealth",  label: t("common.goals.long_term_wealth"),  emoji: "🏛️" },
  ];

  const openGoalModal = () => {
    setGoalDraft(profile?.investment_goal ?? "");
    setGoalAmtDraft((profile as any)?.investment_goal_amount ?? "");
    setShowGoalModal(true);
  };

  const saveGoal = async () => {
    if (!goalDraft) return;
    setSavingGoal(true);
    setGoalError("");
    try {
      await profileApi.update({ investment_goal: goalDraft, investment_goal_amount: goalAmtDraft || null });
      const fresh = await profileApi.get();
      if (fresh?.data) setProfile(fresh.data);
      setShowGoalModal(false);
    } catch (err: any) {
      const msg = err?.response?.data?.detail ?? err?.message ?? t("common.error");
      setGoalError(msg);
      console.error("saveGoal error:", err?.response ?? err);
    }
    setSavingGoal(false);
  };

  const greeting = () => {
    const h = new Date().getHours();
    if (h < 12) return t("home.greeting.morning");
    if (h < 19) return t("home.greeting.afternoon");
    return t("home.greeting.evening");
  };

  // NYSE trading hours: Mon–Fri 09:30–16:00 ET (UTC-4 in summer, UTC-5 in winter)
  const isMarketOpen = React.useMemo(() => isNYSEOpen(), []);

  const firstName = profile?.name?.split(" ")[0] ?? t("home.investorFallback");

  // ── Onboarding checklist ──────────────────────────────────────────────────
  const markBrokerConfigured = async () => {
    if (profile?.has_broker) return;
    try {
      await profileApi.update({ has_broker: true });
      const fresh = await profileApi.get();
      setProfile(fresh.data);
    } catch {}
  };

  const { trades: paperTrades } = usePaperStore();
  const hasPaperTraded = paperTrades.length > 0;

  const [checklistPermanentlyDone, setChecklistPermanentlyDone] = useState(false);
  const [opportunityViewed, setOpportunityViewed] = useState(false);
  // Diego, 2026-08-29: reinforces the "Decide mejor" anchor once more, the
  // first time Home is seen after onboarding — same dismiss-forever pattern
  // as the checklist above (local flag only, no server sync needed for a
  // one-time reinforcement message). Mirrors web's home/page.tsx.
  const [welcomeCardDismissed, setWelcomeCardDismissed] = useState(false);
  useEffect(() => {
    AsyncStorage.getItem("nuvos_checklist_done").then((v) => { if (v === "1") setChecklistPermanentlyDone(true); });
    AsyncStorage.getItem("nuvos_opportunity_viewed").then((v) => { if (v === "1") setOpportunityViewed(true); });
    AsyncStorage.getItem("nuvos_welcome_card_dismissed").then((v) => { if (v === "1") setWelcomeCardDismissed(true); });
  }, []);
  const dismissWelcomeCard = () => {
    AsyncStorage.setItem("nuvos_welcome_card_dismissed", "1");
    setWelcomeCardDismissed(true);
  };

  // ── Morning Brief full flashcard — auto-open once per day ────────────────
  // Diego, 2026-08-30: "que abarquen gran parte de la pantalla... cuando se
  // inicie sesión, se haga refresh o así aparezca 1 sola vez al día." Marks
  // itself seen the moment it navigates (not on close/return), so reopening
  // the app 5 minutes later doesn't loop back into it — same daily-reset
  // dismiss helper MorningBriefCard already uses, different key so the two
  // features don't share state.
  useEffect(() => {
    if (!isPremium || !isWeekdayET()) return;
    const MORNING_BRIEF_FLASHCARD_KEY = "nuvos_morning_brief_flashcard_seen";
    isDismissedToday(MORNING_BRIEF_FLASHCARD_KEY).then((seen) => {
      if (seen) return;
      dismissToday(MORNING_BRIEF_FLASHCARD_KEY);
      router.push("/morning-brief" as any);
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPremium]);

  // Restore checklist_done from server so a fresh device/reinstall doesn't resurface it
  useEffect(() => {
    syncApi.getAll().then((res: any) => {
      if (res.data?.checklist_done) {
        AsyncStorage.setItem("nuvos_checklist_done", "1");
        setChecklistPermanentlyDone(true);
      }
    }).catch(() => {});
  }, []);

  // Step 1 branches on the user's declared investing status: someone who
  // already invests should be pushed to add their real portfolio, while
  // someone who hasn't should try the risk-free simulator first.
  const showAddPortfolioStep = !!profile?.has_investments;

  const onboardingSteps: OnboardingStep[] = [
    showAddPortfolioStep
      ? { emoji: "💼", title: t("home.onboarding.step1Title"), description: t("home.onboarding.step1Desc"), completed: positions.length > 0 }
      : { emoji: "🎮", title: t("home.onboarding.stepSimTitle"), description: t("home.onboarding.stepSimDesc"), completed: hasPaperTraded },
    {
      emoji: "📞",
      title: t("home.onboarding.step6Title"),
      description:
        freeWindowMsLeft === null || freeWindowMsLeft > 0
          ? t("home.onboarding.step6DescFree", { time: freeWindowMsLeft !== null ? fmtCountdown(freeWindowMsLeft) : "24:00:00" })
          : t("home.onboarding.step6DescExpired"),
      completed: !!profile?.has_broker,
      secondaryAction: { label: t("home.onboarding.step6AlreadyHave"), onPress: markBrokerConfigured },
    },
    { emoji: "🤖", title: t("home.onboarding.step3Title"), description: t("home.onboarding.step3Desc"), completed: hasChatted },
    { emoji: "👀", title: t("home.onboarding.stepOpportunityTitle"), description: t("home.onboarding.stepOpportunityDesc"), completed: opportunityViewed },
  ];
  const allOnboardingDone = checklistPermanentlyDone || onboardingSteps.every((s) => s.completed);

  const persistChecklistDone = () => {
    AsyncStorage.setItem("nuvos_checklist_done", "1");
    syncApi.pushChecklistDone().catch(() => {});
    setChecklistPermanentlyDone(true);
  };

  // Redirect to saved start-screen preference on first focus (before data loads)
  const hasRedirected = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (hasRedirected.current) return;
      hasRedirected.current = true;
      AsyncStorage.getItem(HOME_SCREEN_KEY).then((saved) => {
        if (!saved) return; // picker will show once onboarding is done
        const routes: Record<string, string> = {
          patrimonio:    "/(tabs)/patrimonio",
          chat:          "/(tabs)/chat",
          notifications: "/(tabs)/notifications",
          academy:       "/(tabs)/academy",
          portfolio:     "/(tabs)/portfolio",
          learn:         "/(tabs)/learn",
        };
        const route = routes[saved];
        if (route) router.replace(route as any);
      });
    }, [])
  );

  // Show picker after onboarding is done (only if no preference saved yet)
  useEffect(() => {
    if (loading || !allOnboardingDone) return;
    persistChecklistDone();
    AsyncStorage.getItem(HOME_SCREEN_KEY).then((saved) => {
      if (!saved) setShowScreenPicker(true);
    });
    // Show pricing modal once after checklist completion (free users only)
    if (!isPremium) {
      AsyncStorage.getItem("nuvos_pricing_shown").then((shown) => {
        if (!shown) {
          AsyncStorage.setItem("nuvos_pricing_shown", "1");
          setTimeout(() => setShowPricing(true), 1200);
        }
      });
    }
  }, [loading, allOnboardingDone]);

  const handleOnboardingStep = (index: number) => {
    if (index === 1) { handleBookBrokerCall(); return; }
    if (index === 2) { router.push({ pathname: "/(tabs)/chat" as any, params: { tour: "3" } }); return; }
    if (index === 3) { router.push("/subvaluadas" as any); return; }
    router.push({ pathname: (showAddPortfolioStep ? "/(tabs)/portfolio" : "/(tabs)/paper") as any, params: { tour: "1" } });
  };

  return (
    <SafeAreaView style={[ss.root, { backgroundColor: colors.bg }]} edges={["top"]}>

      {/* ── Goal Modal ───────────────────────────────────────────────────────── */}
      <Modal visible={showGoalModal} transparent animationType="fade" onRequestClose={() => setShowGoalModal(false)}>
        <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "center", alignItems: "center", padding: 20 }}
                   onPress={() => setShowGoalModal(false)}>
          <Pressable onPress={e => e.stopPropagation()}
                     style={{ width: "100%", maxWidth: 400, backgroundColor: colors.card, borderRadius: 20, padding: 22, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 4 }}>{t("home.goalModal.title")}</Text>
            <Text style={{ fontSize: 12, color: colors.textMuted, marginBottom: 16 }}>{t("home.goalModal.subtitle")}</Text>

            {/* Goal options grid */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
              {GOAL_OPTIONS.map(g => (
                <TouchableOpacity key={g.key} onPress={() => setGoalDraft(g.key)} activeOpacity={0.7}
                  style={{ width: "47%", flexDirection: "row", alignItems: "center", gap: 8, padding: 10, borderRadius: 12,
                    backgroundColor: goalDraft === g.key ? "rgba(0,212,126,0.10)" : colors.bgRaised,
                    borderWidth: 1, borderColor: goalDraft === g.key ? "rgba(0,212,126,0.50)" : colors.border }}>
                  <Text style={{ fontSize: 20 }}>{g.emoji}</Text>
                  <Text style={{ fontSize: 11, fontFamily: "DMSans_600SemiBold", color: goalDraft === g.key ? "#00d47e" : colors.textSub, flex: 1 }} numberOfLines={2}>{g.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {/* Amount input */}
            <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", color: colors.textMuted, letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 6 }}>
              {t("home.goalModal.amountLabel")}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.bgRaised, borderRadius: 12,
              borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 18 }}>
              <Text style={{ fontSize: 14, fontFamily: "DMSans_700Bold", color: colors.textDim }}>$</Text>
              <TextInput
                value={goalAmtDraft}
                onChangeText={setGoalAmtDraft}
                placeholder={t("home.goalModal.amountPlaceholder")}
                placeholderTextColor={colors.textDim}
                keyboardType="numeric"
                style={{ flex: 1, fontSize: 14, fontFamily: "DMSans_600SemiBold", color: colors.text }}
              />
              <Text style={{ fontSize: 12, color: colors.textDim }}>USD</Text>
            </View>

            {/* Error */}
            {!!goalError && (
              <Text style={{ fontSize: 12, color: "#f87171", textAlign: "center", marginTop: -4 }}>{goalError}</Text>
            )}

            {/* Actions */}
            <View style={{ flexDirection: "row", gap: 10 }}>
              <TouchableOpacity onPress={() => setShowGoalModal(false)} activeOpacity={0.7}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: "center" }}>
                <Text style={{ fontSize: 14, fontFamily: "DMSans_700Bold", color: colors.textSub }}>{t("common.cancel")}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={saveGoal} disabled={!goalDraft || savingGoal} activeOpacity={0.7}
                style={{ flex: 1, paddingVertical: 12, borderRadius: 12, backgroundColor: goalDraft ? "#00d47e" : colors.border, alignItems: "center" }}>
                <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: goalDraft ? "#000" : colors.textDim }}>
                  {savingGoal ? t("common.saving2") : t("common.save")}
                </Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <View style={[ss.header, { backgroundColor: colors.bg, borderBottomColor: colors.border }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <TouchableOpacity onPress={openSidebar} style={{ width: 36, height: 36, justifyContent: "center", gap: 6 }} activeOpacity={0.7}>
            <View style={{ height: 2, borderRadius: 1, width: 22, backgroundColor: colors.textSub }} />
            <View style={{ height: 2, borderRadius: 1, width: 14, backgroundColor: colors.accentLight }} />
          </TouchableOpacity>
          <View>
            <Text style={[ss.greeting, { color: colors.textMuted }]}>{greeting()}</Text>
            <Text style={[ss.name, { color: colors.text }]} numberOfLines={1}>{firstName} 👋</Text>
          </View>
        </View>
        <View style={ss.headerRight}>
          {/* Market open/closed dot */}
          <View style={[ss.marketDotWrap, { backgroundColor: isMarketOpen ? "rgba(34,197,94,0.1)" : colors.bgRaised, borderColor: isMarketOpen ? "rgba(34,197,94,0.3)" : colors.border }]}>
            <View style={[ss.marketDot, { backgroundColor: isMarketOpen ? "#22c55e" : colors.textDim }]} />
            <Text style={[ss.marketDotLabel, { color: isMarketOpen ? "#22c55e" : colors.textDim }]}>
              {isMarketOpen ? t("home.marketOpen") : t("home.marketClosed")}
            </Text>
          </View>

          <TouchableOpacity
            onPress={() => router.navigate("/(tabs)/notifications")}
            style={[ss.iconBtn, { backgroundColor: colors.bgRaised, borderColor: colors.border }]}
          >
            <Ionicons name="notifications-outline" size={20} color={colors.textSub} />
            {unread > 0 && (
              <View style={ss.badge}>
                <Text style={ss.badgeText}>{unread > 9 ? "9+" : unread}</Text>
              </View>
            )}
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => router.navigate("/(tabs)/profile")}
            style={[ss.avatar, {
              backgroundColor: colors.accent + "22",
              borderColor: colors.accent + "60",
            }]}
          >
            {profile?.avatarUri
              ? <Image source={{ uri: profile.avatarUri }} style={ss.avatarImg} />
              : <Text style={[ss.avatarInitial, { color: colors.accentLight }]}>
                  {(profile?.name ?? "U").charAt(0).toUpperCase()}
                </Text>
            }
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={ss.scroll}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh}
            tintColor={colors.accentLight} colors={[colors.accentLight]} />
        }
      >
        {/* Moved to the very top of Home (Diego, 2026-09-23) — small gap under the
            header. Diego, 2026-09-11 — "Decide mejor" audit: real decision-hook for
            Home, mirroring web (frontend/web/src/app/home/page.tsx). Only
            rendered when there's genuinely something real to say. */}
        {topMoverInsight && !topMoverDismissed && (
          <View style={{ paddingHorizontal: 16, paddingTop: 8, marginBottom: 12 }}>
            <InsightCallout
              colors={colors}
              icon="flash"
              title={t("home.topMoverInsight.title", { ticker: topMoverInsight.ticker })}
              body={t(
                topMoverInsight.dollarImpact >= 0
                  ? "home.topMoverInsight.bodyPositive"
                  : "home.topMoverInsight.bodyNegative",
                {
                  amount: balanceHidden ? "••••" : fmt(Math.abs(topMoverInsight.dollarImpact) * fxRate, portfolioCurrency),
                  pct: fmtPct(topMoverInsight.pct),
                },
              )}
              ctaLabel={t("home.topMoverInsight.cta", { ticker: topMoverInsight.ticker })}
              onPressCta={() => router.push(`/subvaluadas?ticker=${topMoverInsight.ticker}` as any)}
              onDismiss={() => {
                dismissToday(TOP_MOVER_INSIGHT_DISMISS_KEY);
                setTopMoverDismissed(true);
              }}
            />
          </View>
        )}

        {etfConcentrationInsight && !etfConcentrationDismissed && (
          <View style={{ paddingHorizontal: 16, paddingTop: topMoverInsight && !topMoverDismissed ? 0 : 8, marginBottom: 12 }}>
            <InsightCallout
              colors={colors}
              icon="briefcase"
              title={t("home.etfConcentrationInsight.title", { sector: etfConcentrationInsight.sector })}
              body={t("home.etfConcentrationInsight.body", { pct: Math.round(etfConcentrationInsight.pct), sector: etfConcentrationInsight.sector })}
              ctaLabel={t("home.etfConcentrationInsight.cta")}
              onPressCta={() => router.push("/etf/xray" as any)}
              onDismiss={() => {
                dismissToday(ETF_CONCENTRATION_INSIGHT_DISMISS_KEY);
                setEtfConcentrationDismissed(true);
              }}
            />
          </View>
        )}

        {!welcomeCardDismissed && (
          <View style={{
            marginHorizontal: 16, marginBottom: 12, borderRadius: 16, overflow: "hidden",
            borderWidth: 1, borderColor: "rgba(0,212,126,0.3)", backgroundColor: colors.card,
          }}>
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 14, paddingRight: 40 }}>
              <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: "rgba(0,212,126,0.14)", alignItems: "center", justifyContent: "center" }}>
                <Ionicons name="sparkles" size={17} color={colors.accentLight} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13.5, fontFamily: "DMSans_800ExtraBold", color: colors.text, marginBottom: 2 }}>
                  {t("home.welcomeCard.title")}
                </Text>
                <Text style={{ fontSize: 12, lineHeight: 17, color: colors.textSub, marginBottom: 8 }}>
                  {t("home.welcomeCard.body")}
                </Text>
                <TouchableOpacity onPress={() => router.push("/(tabs)/chat")}>
                  <Text style={{ fontSize: 12.5, fontFamily: "DMSans_800ExtraBold", color: colors.accentLight }}>
                    {t("home.welcomeCard.cta")} →
                  </Text>
                </TouchableOpacity>
              </View>
            </View>
            <TouchableOpacity
              onPress={dismissWelcomeCard}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              style={{ position: "absolute", top: 10, right: 10, width: 26, height: 26, alignItems: "center", justifyContent: "center" }}
            >
              <Ionicons name="close" size={16} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
        )}

        <MorningBriefCard style={{ marginHorizontal: 16, marginBottom: 12 }} />

        {/* ── Onboarding checklist ─────────────────────────────────────────── */}
        {!allOnboardingDone && (
          <MobileOnboardingChecklist steps={onboardingSteps} onStepPress={handleOnboardingStep} onDismiss={persistChecklistDone} />
        )}

        {/* ── Hero cards row (portfolio + broker) ─────────────────────────── */}
        <ScrollView
          horizontal
          pagingEnabled={false}
          showsHorizontalScrollIndicator={false}
          decelerationRate="fast"
          snapToInterval={W - 16}
          snapToAlignment="start"
          contentContainerStyle={{ paddingLeft: 16, paddingRight: 8, gap: 10, flexDirection: "row", marginTop: 16 }}
        >
        {/* ── Portfolio Hero Card — polished 2026-09-28: same layout as the
            original (label + value left, today's badge right, three stat
            columns), with a subtle brand-green gradient, higher-contrast
            labels (textSub instead of textMuted), a bordered badge and the
            stats in an inset panel so every number reads clearly. ── */}
        <TouchableOpacity
          activeOpacity={0.92}
          onPress={() => router.navigate("/(tabs)/portfolio")}
          style={[ss.heroCard, {
            backgroundColor: colors.card, borderColor: colors.accent + "40",
            marginHorizontal: 0, marginTop: 0, width: W - 48,
            shadowColor: colors.accent,
          }]}
        >
          <ExpoLinearGradient
            colors={[colors.accent + "24", colors.accent + "08", colors.card]}
            locations={[0, 0.45, 1]}
            start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View pointerEvents="none" style={[ss.heroGlow, { backgroundColor: colors.accentLight + "14" }]} />

          {/* Label row; the value gets the full width below, today's badge under it. */}
          <View style={[ss.heroTop, { alignItems: "center" }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1 }}>
              <View style={[ss.heroDot, { backgroundColor: colors.accentLight }]} />
              <Text style={[ss.heroLabel, { color: colors.textSub }]} numberOfLines={1}>{t("home.portfolio.label")}</Text>
              <View style={[ss.heroCcy, { borderColor: colors.accent + "59", backgroundColor: colors.accent + "1A" }]}>
                <View style={[ss.heroCcySym, { backgroundColor: colors.accentLight }]}>
                  <Text style={[ss.heroCcySymText, { color: colors.bg }]}>{sym}</Text>
                </View>
                <Text style={[ss.heroCcyText, { color: colors.accentLight }]}>{portfolioCurrency}</Text>
              </View>
              <BalanceVisibilityToggle color={colors.textSub} size={19} />
            </View>
          </View>

          {loading
            ? <View style={{ marginTop: 14 }}><Skeleton w={200} h={44} r={10} /></View>
            : <Text
                style={[ss.heroBalance, { color: colors.text }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.5}
              >
                {mask(fmt(total * fxRate + cashTotal + dividendTotal, portfolioCurrency))}
              </Text>
          }
          <View style={[ss.heroGainBadge, { alignSelf: "flex-start", marginTop: 10,
            backgroundColor: (dayGain >= 0 ? colors.up : colors.down) + "1F",
            borderColor: (dayGain >= 0 ? colors.up : colors.down) + "59",
          }]}>
            <Ionicons
              name={dayGain >= 0 ? "trending-up" : "trending-down"}
              size={14}
              color={dayGain >= 0 ? colors.up : colors.down}
            />
            {loading
              ? <Skeleton w={60} h={14} r={4} />
              : <Text style={[ss.heroGainText, { color: dayGain >= 0 ? colors.up : colors.down }]}>
                  {fmtPct(dayGainPct)} {t("home.portfolio.todaySuffix")}
                </Text>
            }
          </View>
          {/* Cash / dividends — Diego, 2026-10-16: "CORRÍGELO Y MUÉSTRALO
              SIEMPRE". Used to hide entirely whenever cashTotal/
              dividendTotal were 0, which read as "my cash disappeared" the
              moment a user's real balance actually was zero —
              indistinguishable from data loss even though nothing was
              lost. Now always shown (still respecting the balanceHidden
              eye toggle, an intentional privacy control, not a bug) so a
              real $0.00 is always visible instead of the row vanishing.
              Mirror of the same fix on web's home/page.tsx. */}
          {!balanceHidden && !loading && (
            <View style={{ marginTop: 12, gap: 4 }}>
              <View style={ss.heroExtraRow}>
                <Ionicons name="wallet-outline" size={14} color={colors.accentLight} />
                <Text style={[ss.heroExtraText, { color: colors.textSub }]} numberOfLines={1}>
                  <Text style={{ color: colors.text, fontFamily: "DMSans_700Bold" }}>{fmt(cashTotal, portfolioCurrency)}</Text> en efectivo
                </Text>
              </View>
              <View style={ss.heroExtraRow}>
                <Ionicons name="cash-outline" size={14} color={colors.accentLight} />
                <Text style={[ss.heroExtraText, { color: colors.textSub }]} numberOfLines={1}>
                  <Text style={{ color: colors.text, fontFamily: "DMSans_700Bold" }}>{fmt(dividendTotal, portfolioCurrency)}</Text> en dividendos recibidos
                </Text>
              </View>
            </View>
          )}

          {!loading && positions.length > 0 && (() => {
            const cols: { label: string; pct: number | null; amt: number | null }[] = [
              { label: t("home.portfolio.today"), pct: dayGainPct, amt: dayGain },
              { label: isPremium ? "YTD" : "5D", pct: ytdGain !== null ? (ytdPct ?? 0) : null, amt: ytdGain },
              isPremium
                ? { label: "Total", pct: maxGain !== null ? (maxPct ?? 0) : null, amt: maxGain }
                : { label: "1M", pct: shortGain !== null ? (shortPct ?? 0) : null, amt: shortGain },
            ];
            return (
              <View style={[ss.heroStats, { backgroundColor: colors.bg + "B3", borderColor: colors.border }]}>
                {cols.map((c, i) => {
                  const pos = (c.amt ?? 0) >= 0;
                  return (
                    <React.Fragment key={c.label}>
                      {i > 0 && <View style={[ss.heroDivider, { backgroundColor: colors.border }]} />}
                      <View style={ss.heroStat}>
                        <Text style={[ss.heroStatLabel, { color: colors.textSub }]}>{c.label}</Text>
                        <Text style={[ss.heroStatPct, { color: c.pct === null ? colors.textSub : pos ? colors.up : colors.down }]}
                              numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                          {c.pct === null ? "—" : fmtPct(c.pct)}
                        </Text>
                        {c.amt !== null && (
                          <Text style={[ss.heroStatVal, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                            {mask(`${pos ? "+" : ""}${fmt(c.amt * fxRate, portfolioCurrency)}`)}
                          </Text>
                        )}
                      </View>
                    </React.Fragment>
                  );
                })}
              </View>
            );
          })()}

          {!positions.length && !loading && (
            <View style={[ss.emptyPortfolio, { borderColor: colors.border, gap: 10 }]}>
              <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{t("home.portfolio.emptyTitle")}</Text>
              <Text style={{ fontSize: 12, color: colors.textMuted, lineHeight: 17 }}>
                {t("home.portfolio.emptyBody")}
              </Text>
              <View style={ss.popularRow}>
                {["AAPL", "NVDA", "MSFT", "TSLA", "GOOGL"].map((ticker) => (
                  <TouchableOpacity
                    key={ticker}
                    onPress={() => router.navigate("/(tabs)/portfolio")}
                    style={[ss.popularChip, { backgroundColor: colors.bgRaised, borderColor: colors.border }]}
                  >
                    <Text style={[ss.popularChipText, { color: colors.accentLight }]}>{ticker}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity
                onPress={() => router.navigate("/(tabs)/portfolio")}
                activeOpacity={0.8}
                style={{ backgroundColor: colors.accent, borderRadius: 12, paddingVertical: 11, alignItems: "center" }}
              >
                <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: "#fff" }}>{t("home.portfolio.addPosition")}</Text>
              </TouchableOpacity>
            </View>
          )}

        </TouchableOpacity>


        </ScrollView>

        {/* ── Stat Strip ───────────────────────────────────────────────────── */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, gap: 8, flexDirection: "row" }}>
          <TouchableOpacity activeOpacity={0.8}
            onPress={() => router.navigate("/(tabs)/patrimonio")}
            style={[ss.statChip, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[ss.statIcon, { backgroundColor: (dayGain >= 0 ? colors.up : colors.down) + "18" }]}>
              <Ionicons name={dayGain >= 0 ? "trending-up" : "trending-down"} size={16}
                color={dayGain >= 0 ? colors.up : colors.down} />
            </View>
            <View>
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: dayGain >= 0 ? colors.up : colors.down }}>
                {fmtPct(dayGainPct)}
              </Text>
              <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("home.stats.portfolioToday")}</Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity activeOpacity={0.8}
            onPress={() => router.navigate("/(tabs)/academy")}
            style={[ss.statChip, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[ss.statIcon, { backgroundColor: "rgba(245,158,11,0.14)" }]}>
              <Ionicons name="flame-outline" size={16} color="#f59e0b" />
            </View>
            <View>
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>
                {t("home.stats.days", { count: streak })}
              </Text>
              <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("home.stats.streak")}</Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity activeOpacity={0.8}
            onPress={openGoalModal}
            style={[ss.statChip, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[ss.statIcon, { backgroundColor: colors.accentLight + "18" }]}>
              <Ionicons name="flag-outline" size={16} color={colors.accentLight} />
            </View>
            <View>
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: colors.text }} numberOfLines={1}>
                {goalName ? (GOAL_OPTIONS.find(g => g.key === goalName)?.label ?? goalName) : t("home.stats.noGoal")}
              </Text>
              <Text style={{ fontSize: 10, color: colors.textMuted }}>
                {yearsToGoal ? t("home.stats.inYears", { years: yearsToGoal }) : t("home.stats.goal")}
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity activeOpacity={0.8}
            onPress={() => router.navigate("/(tabs)/notifications")}
            style={[ss.statChip, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={[ss.statIcon, { backgroundColor: unread > 0 ? "rgba(239,68,68,0.14)" : colors.bgRaised }]}>
              <Ionicons name="notifications-outline" size={16} color={unread > 0 ? "#ef4444" : colors.textSub} />
            </View>
            <View>
              <Text style={{ fontSize: 13, fontFamily: "DMSans_800ExtraBold", color: unread > 0 ? "#ef4444" : colors.text }}>
                {unread > 0 ? t("home.stats.newAlerts", { count: unread }) : totalNotifs > 0 ? t("home.stats.alertsCount", { count: totalNotifs }) : t("home.stats.noAlerts")}
              </Text>
              <Text style={{ fontSize: 10, color: colors.textMuted }}>{t("home.stats.alerts")}</Text>
            </View>
          </TouchableOpacity>
        </ScrollView>

        {/* ── Índices de mercado ───────────────────────────────────────────── */}
        {indices.length > 0 && (() => {
          // Derived values used in this block
          const nonVix  = indices.filter((i: IdxData) => i.symbol !== "^VIX");
          const best    = nonVix.length
            ? nonVix.reduce((a: IdxData, b: IdxData) => b.change_pct > a.change_pct ? b : a, nonVix[0])
            : null;
          const vixIdx  = indices.find((i: IdxData) => i.symbol === "^VIX");
          const vixPrice = vixIdx?.price ?? null;
          const sentiment = vixPrice == null ? null
            : vixPrice < 15 ? { label: t("home.markets.sentimentLabels.calm"),           color: "#22c55e", bar: 15  }
            : vixPrice < 20 ? { label: t("home.markets.sentimentLabels.normal"),         color: "#84cc16", bar: 35  }
            : vixPrice < 30 ? { label: t("home.markets.sentimentLabels.cautious"),       color: "#f59e0b", bar: 65  }
            :                 { label: t("home.markets.sentimentLabels.highVolatility"), color: "#ef4444", bar: 100 };
          const secsSince = idxRefresh ? Math.round((Date.now() - idxRefresh.getTime()) / 1000) : null;
          const updLabel  = secsSince == null ? null : secsSince < 5 ? t("home.idx.now") : secsSince < 60 ? `${secsSince}s` : `${Math.round(secsSince / 60)}min`;

          return (
            <View>
              {/* Section header */}
              <View style={[ss.sectionHeader, { marginTop: 28 }]}>
                <Text style={[ss.sectionTitle, { color: colors.text }]}>{t("home.markets.title")}</Text>
                {updLabel && (
                  <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 10,
                                 backgroundColor: colors.bgRaised ?? colors.card }}>
                    <Text style={{ fontSize: 9, color: colors.textDim, fontFamily: "DMSans_600SemiBold" }}>
                      {updLabel === t("home.idx.now") ? t("home.idx.now") : t("home.markets.updatedAgo", { time: updLabel })}
                    </Text>
                  </View>
                )}
              </View>

              {/* Cards */}
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: 16, gap: 10, flexDirection: "row" }}
              >
                {indices.map((idx: IdxData) => {
                  const useFutures   = (idx.session === "pre" || idx.session === "after" || idx.session === "futures") && idx.futures_price != null;
                  const displayPrice = useFutures ? idx.futures_price! : idx.price;
                  const displayPct   = useFutures ? (idx.futures_change_pct ?? 0) : idx.change_pct;
                  const up     = displayPct >= 0;
                  const col    = up ? colors.up : colors.down;
                  const prices = indexCharts[idx.symbol];
                  const isBest = best?.symbol === idx.symbol;
                  const sessionLabel = idx.session === "pre"
                    ? t("home.markets.session.pre")
                    : idx.session === "after"
                    ? t("home.markets.session.after")
                    : idx.session === "futures"
                    ? t("home.markets.session.futures")
                    : null;
                  return (
                    <TouchableOpacity
                      key={idx.symbol}
                      activeOpacity={0.75}
                      onPress={() => setSelectedIdx(idx)}
                      style={[ss.idxChip, { backgroundColor: colors.card, borderColor: colors.border }]}
                    >
                      {/* Best performer badge */}
                      {isBest && (
                        <View style={{ position: "absolute", top: 10, right: 10, borderRadius: 999,
                                       backgroundColor: "rgba(245,158,11,0.14)", paddingHorizontal: 6, paddingVertical: 2, zIndex: 1 }}>
                          <Text style={{ fontSize: 8.5, fontFamily: "DMSans_800ExtraBold", color: "#f59e0b", letterSpacing: 0.4 }}>{t("home.markets.best")}</Text>
                        </View>
                      )}
                      <View style={{ flexDirection: "row", alignItems: "center" }}>
                        <Text style={[ss.idxName, { color: colors.textSub }]}>{idx.name}</Text>
                        {useFutures && sessionLabel && (
                          <Text style={{
                            fontSize: 7.5, fontFamily: "DMSans_700Bold", color: "#f59e0b",
                            backgroundColor: "rgba(245, 158, 11, 0.15)", borderRadius: 4,
                            paddingHorizontal: 4, paddingVertical: 1, marginLeft: 4, overflow: "hidden",
                          }}>{sessionLabel}</Text>
                        )}
                      </View>
                      {displayPrice != null && (
                        <Text style={[ss.idxPrice, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                          {displayPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </Text>
                      )}
                      <View style={{ alignSelf: "flex-start", borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: col + "18" }}>
                        <Text style={[ss.idxChange, { color: col }]}>
                          {up ? "+" : ""}{displayPct.toFixed(2)}%
                        </Text>
                      </View>
                      {/* Sparkline */}
                      <View style={{ marginTop: 6 }}>
                        {prices && prices.length > 1 ? (
                          <Sparkline prices={prices} color={col} width={88} height={34} />
                        ) : (
                          <View style={{ width: 88, height: 34, opacity: 0.15,
                                         borderRadius: 4, backgroundColor: col }} />
                        )}
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {/* VIX sentiment */}
              {sentiment && vixPrice != null && (
                <View style={{ marginHorizontal: 16, marginTop: 10, borderRadius: 16,
                               paddingHorizontal: 16, paddingVertical: 12, flexDirection: "row",
                               alignItems: "center", gap: 12,
                               backgroundColor: colors.card,
                               borderWidth: 1, borderColor: colors.border }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", color: colors.textMuted,
                                   textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 3 }}>
                      {t("home.markets.sentiment")}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Text style={{ fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: sentiment.color }}>
                        {sentiment.label}
                      </Text>
                      <Text style={{ fontSize: 10, color: colors.textDim }}>
                        VIX {vixPrice.toFixed(2)}
                      </Text>
                    </View>
                  </View>
                  {/* Progress bar */}
                  <View style={{ width: 72, height: 5, borderRadius: 3,
                                 backgroundColor: colors.border, overflow: "hidden" }}>
                    <View style={{ width: `${sentiment.bar}%` as any, height: "100%",
                                   borderRadius: 3, backgroundColor: sentiment.color }} />
                  </View>
                </View>
              )}
            </View>
          );
        })()}

        {/* ── Index detail modal ───────────────────────────────────────────── */}
        {selectedIdx && (
          <IndexDetailModal
            idx={selectedIdx}
            chartPrices={indexCharts[selectedIdx.symbol] ?? []}
            onClose={() => setSelectedIdx(null)}
            colors={colors}
          />
        )}

        {/* ── Lección recomendada ──────────────────────────────────────────── */}
        <TouchableOpacity
          activeOpacity={0.88}
          onPress={() => router.navigate({ pathname: "/(tabs)/learn", params: { topicId: dailyLesson.topicId } })}
          style={[ss.lessonCard, {
            backgroundColor: colors.card,
            borderColor: completedToday ? "rgba(34,197,94,0.35)" : colors.border,
          }]}>
          <View style={[ss.lessonIcon, { backgroundColor: completedToday ? "rgba(34,197,94,0.14)" : colors.accentLight + "14", alignSelf: "flex-start", marginTop: 2 }]}>
            <Ionicons name={completedToday ? "checkmark-circle-outline" : "school-outline"} size={22} color={completedToday ? "#22c55e" : colors.accentLight} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", marginBottom: 3, textTransform: "uppercase", letterSpacing: 1,
              color: completedToday ? "#22c55e" : colors.textMuted }}>
              {completedToday ? t("home.lessonCard.completedToday") : t("home.lessonCard.lessonOfDay")}
            </Text>
            <Text style={{ fontSize: 15, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{dailyLesson.title}</Text>
            {"body" in dailyLesson && !completedToday && (
              <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 4, lineHeight: 16 }} numberOfLines={2}>
                {(dailyLesson as { body: string }).body}
              </Text>
            )}
            {"tip" in dailyLesson && !completedToday && (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, marginTop: 5 }}>
                <Ionicons name="bulb-outline" size={13} color={colors.accentLight} />
                <Text style={{ flex: 1, fontSize: 11.5, color: colors.accentLight, fontFamily: "DMSans_600SemiBold" }} numberOfLines={1}>
                  {(dailyLesson as { tip: string }).tip}
                </Text>
              </View>
            )}
          </View>
          <Ionicons name="chevron-forward" size={16} color={colors.textMuted} style={{ alignSelf: "center" }} />
        </TouchableOpacity>

        {/* ── Quick Actions ────────────────────────────────────────────────── */}
        <View style={ss.actions}>
          <ActionChip icon="chatbubble-ellipses-outline" label={t("common.nav.mentor")}
            onPress={() => router.navigate("/(tabs)/chat")} accent colors={colors} />
          <ActionChip icon="wallet-outline" label={t("common.nav.patrimonio")}
            onPress={() => router.navigate("/(tabs)/patrimonio")} colors={colors} />
          <ActionChip icon="school-outline" label={t("common.nav.academy")}
            onPress={() => router.navigate("/(tabs)/academy")} colors={colors} />

        </View>

        {/* ── Top Movers ───────────────────────────────────────────────────── */}
        {(loading || movers.length > 0) && (
          <View style={ss.section}>
            <View style={ss.sectionHeader}>
              <Text style={[ss.sectionTitle, { color: colors.text }]}>{t("home.sections.risingToday")}</Text>
              <TouchableOpacity onPress={() => router.navigate("/(tabs)/portfolio")}>
                <Text style={[ss.sectionLink, { color: colors.accentLight }]}>{t("common.seeAll")}</Text>
              </TouchableOpacity>
            </View>
            <View style={[ss.moversCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              {loading
                ? [0,1,2].map((i) => (
                    <View key={i} style={[ss.moverRow, i > 0 && { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
                      <Skeleton w={36} h={36} r={10} />
                      <View style={{ flex: 1, gap: 6 }}>
                        <Skeleton w={60} h={13} />
                        <Skeleton w={100} h={11} />
                      </View>
                      <Skeleton w={50} h={20} r={6} />
                    </View>
                  ))
                : movers.map((m, i) => (
                    <View key={m.ticker}
                      style={[ss.moverRow,
                        i > 0 && { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth }
                      ]}
                    >
                      <StockAvatar ticker={m.ticker} size={38} />
                      <View style={{ flex: 1 }}>
                        <Text style={[ss.moverTicker, { color: colors.text }]}>{m.ticker}</Text>
                        <Text style={[ss.moverName, { color: colors.textMuted }]}
                          numberOfLines={1}>{m.name ?? m.ticker}</Text>
                      </View>
                      <View style={{ alignItems: "flex-end" }}>
                        <Text style={[ss.moverPrice, { color: colors.text }]}>{sym}{(m.curr * fxRate).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>
                        <View style={[ss.moverBadge, { backgroundColor: m.chg >= 0 ? colors.up + "18" : colors.down + "18" }]}>
                          <Text style={[ss.moverBadgeText, { color: m.chg >= 0 ? colors.up : colors.down }]}>
                            {fmtPct(m.chg)}
                          </Text>
                        </View>
                      </View>
                    </View>
                  ))
              }
            </View>
          </View>
        )}

        {/* ── Más caídas hoy ───────────────────────────────────────────────── */}
        {losers.length > 0 && (
          <View style={ss.section}>
            <View style={ss.sectionHeader}>
              <Text style={[ss.sectionTitle, { color: colors.text }]}>{t("home.sections.fallingToday")}</Text>
              <TouchableOpacity onPress={() => router.navigate("/(tabs)/portfolio")}>
                <Text style={[ss.sectionLink, { color: colors.accentLight }]}>{t("common.seeAll")}</Text>
              </TouchableOpacity>
            </View>
            <View style={[ss.moversCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              {losers.map((m, i) => (
                <View key={m.ticker}
                  style={[ss.moverRow,
                    i > 0 && { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth }
                  ]}
                >
                  <StockAvatar ticker={m.ticker} size={38} />
                  <View style={{ flex: 1 }}>
                    <Text style={[ss.moverTicker, { color: colors.text }]}>{m.ticker}</Text>
                    <Text style={[ss.moverName, { color: colors.textMuted }]}
                      numberOfLines={1}>{m.name ?? m.ticker}</Text>
                  </View>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={[ss.moverPrice, { color: colors.text }]}>{sym}{(m.curr * fxRate).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>
                    <View style={[ss.moverBadge, { backgroundColor: colors.down + "18" }]}>
                      <Text style={[ss.moverBadgeText, { color: colors.down }]}>
                        {fmtPct(m.chg)}
                      </Text>
                    </View>
                  </View>
                </View>
              ))}
            </View>
          </View>
        )}

        {/* ── Lo más importante hoy ────────────────────────────────────────── */}
        {topNotifs.length > 0 && (
          <View style={ss.section}>
            <View style={ss.sectionHeader}>
              <Text style={[ss.sectionTitle, { color: colors.text }]}>{t("home.sections.topToday")}</Text>
              <TouchableOpacity onPress={() => router.navigate("/(tabs)/notifications")}>
                <Text style={[ss.sectionLink, { color: colors.accentLight }]}>{t("common.seeAll")}</Text>
              </TouchableOpacity>
            </View>
            <View style={[ss.moversCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              {topNotifs.map((n: any, i: number) => {
                const icon: any =
                  n.type === "price_alert" ? "trending-up-outline" :
                  n.type === "earnings"    ? "bar-chart-outline" :
                  n.type === "news"        ? "newspaper-outline" :
                  n.type === "portfolio"   ? "briefcase-outline" : "notifications-outline";
                return (
                  <TouchableOpacity key={n.id ?? i}
                    activeOpacity={0.8}
                    onPress={() => router.navigate("/(tabs)/notifications")}
                    style={[ss.moverRow, i > 0 && { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth }]}>
                    <View style={[ss.lessonIcon, { width: 38, height: 38, backgroundColor: colors.bgRaised }]}>
                      <Ionicons name={icon} size={18} color={colors.textSub} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 13, fontFamily: "DMSans_700Bold", color: colors.text }}
                            numberOfLines={1}>{n.title}</Text>
                      {n.body && (
                        <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 2 }}
                              numberOfLines={2}>{n.body}</Text>
                      )}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        )}

        {/* ── Streak + Madurez ─────────────────────────────────────────────── */}
        <View style={ss.statsRow}>
          {/* Racha */}
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => router.navigate("/(tabs)/learn")}
            style={[ss.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <StreakRing streak={streak} />
            <Text style={[ss.statCardTitle, { color: colors.text }]}>{t("home.streakCard.title")}</Text>
            <Text style={[ss.statCardSub, { color: colors.textMuted }]}>
              {streak === 0 ? t("home.streakCard.start") : streak === 1 ? t("home.streakCard.oneDay") : t("home.streakCard.days", { count: streak })}
            </Text>
          </TouchableOpacity>

          {/* Madurez */}
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => router.navigate("/(tabs)/profile")}
            style={[ss.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}
          >
            <MiniRing pct={maturity / 100} color={maturity >= 70 ? colors.up : maturity >= 40 ? "#f59e0b" : colors.info}>
              <Text style={[ss.maturityScore, { color: colors.text }]}>{maturity}</Text>
            </MiniRing>
            <Text style={[ss.statCardTitle, { color: colors.text }]}>{t("home.maturityCard.title")}</Text>
            <Text style={[ss.statCardSub, { color: colors.textMuted }]}>
              {maturity >= 70 ? t("home.maturityCard.mature") : maturity >= 40 ? t("home.maturityCard.inProgress") : t("home.maturityCard.developing")}
            </Text>
          </TouchableOpacity>

          {/* Premium CTA o Learn CTA */}
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={() => !isPremium
              ? router.navigate("/(tabs)/profile")
              : router.navigate("/(tabs)/learn")
            }
            style={[ss.statCard, {
              backgroundColor: colors.card,
              borderColor: !isPremium ? "rgba(167,139,250,0.4)" : colors.border,
            }]}
          >
            <View style={[ss.maturityRing, { borderWidth: 0, backgroundColor: !isPremium ? "rgba(124,58,237,0.14)" : colors.accentLight + "14" }]}>
              <Ionicons
                name={!isPremium ? "diamond-outline" : "school-outline"}
                size={20}
                color={!isPremium ? "#a78bfa" : colors.accentLight}
              />
            </View>
            <Text style={[ss.statCardTitle, { color: colors.text }]}>
              {!isPremium ? t("home.premiumCard.premium") : t("home.premiumCard.learn")}
            </Text>
            <Text style={[ss.statCardSub, { color: !isPremium ? "#a78bfa" : colors.textMuted }]}>
              {!isPremium ? t("home.premiumCard.unlock") : t("home.premiumCard.seeLessons")}
            </Text>
          </TouchableOpacity>
        </View>

        {/* ── Portfolio News ───────────────────────────────────────────────── */}
        {news.length > 0 && (
          <View style={ss.section}>
            <View style={ss.sectionHeader}>
              <Text style={[ss.sectionTitle, { color: colors.text }]}>{t("home.sections.news")}</Text>
              <TouchableOpacity onPress={() => router.navigate("/(tabs)/notifications")}>
                <Text style={[ss.sectionLink, { color: colors.accentLight }]}>{t("common.seeMore")}</Text>
              </TouchableOpacity>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={ss.newsScroll}>
              {news.map((item: any, i: number) => (
                <View key={i} style={[ss.newsCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  {item.thumbnail_url || item.thumbnail ? (
                    <Image
                      source={{ uri: item.thumbnail_url ?? item.thumbnail }}
                      style={ss.newsThumb}
                    />
                  ) : (
                    <View style={[ss.newsThumb, { backgroundColor: colors.bgRaised, alignItems: "center", justifyContent: "center" }]}>
                      <Ionicons name="newspaper-outline" size={24} color={colors.textDim} />
                    </View>
                  )}
                  <View style={ss.newsBody}>
                    <Text style={[ss.newsTicker, { color: colors.accentLight }]}>
                      {item.ticker ?? ""}
                    </Text>
                    <Text style={[ss.newsTitle, { color: colors.text }]} numberOfLines={3}>
                      {item.title}
                    </Text>
                    <Text style={[ss.newsPublisher, { color: colors.textMuted }]} numberOfLines={1}>
                      {item.publisher ?? item.source}
                    </Text>
                  </View>
                </View>
              ))}
            </ScrollView>
          </View>
        )}

        {/* ── AI Insight CTA ───────────────────────────────────────────────── */}
        <TouchableOpacity
          activeOpacity={0.88}
          onPress={() => router.navigate("/(tabs)/chat")}
          style={[ss.insightCard, { borderColor: colors.accent + "40" }]}
        >
          <ExpoLinearGradient
            colors={[colors.accent + "24", colors.card]}
            start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
            style={StyleSheet.absoluteFill}
          />
          <View style={[ss.insightIcon, { backgroundColor: colors.accent }]}>
            <Ionicons name="sparkles" size={21} color="#fff" />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[ss.insightTitle, { color: colors.text }]}>{t("home.aiCta.title")}</Text>
            <Text style={[ss.insightSub, { color: colors.textMuted }]}>
              {distinctPositionsCount
                ? t("home.aiCta.withPositions", { count: distinctPositionsCount })
                : t("home.aiCta.noPositions")
              }
            </Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textDim} />
        </TouchableOpacity>

        <View style={{ height: 32 }} />
      </ScrollView>

      <MobileHomeScreenPickerModal
        visible={showScreenPicker}
        onDone={async (route) => {
          const key = route.replace("/(tabs)/", "");
          await AsyncStorage.setItem(HOME_SCREEN_KEY, key);
          setShowScreenPicker(false);
          if (route !== "/(tabs)/home") router.replace(route as any);
        }}
      />

      <PricingModal visible={showPricing} onClose={() => setShowPricing(false)} />

      {/* ── Duo Plan Setup Modal ──────────────────────────────────────── */}
      <Modal visible={showDuoModal} transparent animationType="fade" onRequestClose={() => {}}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "center", alignItems: "center", padding: 20 }}>
          <View style={{ width: "100%", maxWidth: 400, backgroundColor: colors.card, borderRadius: 22, padding: 24, borderWidth: 1, borderColor: colors.border }}>
            <Text style={{ fontSize: 22, textAlign: "center", marginBottom: 4 }}>👫</Text>
            <Text style={{ fontSize: 17, fontFamily: "DMSans_800ExtraBold", color: colors.text, textAlign: "center", marginBottom: 6 }}>
              {t("home.duo.modalTitle")}
            </Text>
            <Text style={{ fontSize: 12, color: colors.textMuted, textAlign: "center", marginBottom: 20 }}>
              {t("home.duo.modalSub")}
            </Text>

            {/* Account 1 */}
            <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>
              {t("home.duo.account1")}
            </Text>
            <View style={{ padding: 13, backgroundColor: colors.bgRaised, borderRadius: 12, borderWidth: 1, borderColor: colors.border, marginBottom: 16 }}>
              <Text style={{ color: colors.textSub, fontSize: 14 }}>
                {duoMyEmail || t("common.loading")}
              </Text>
            </View>

            {/* Account 2 */}
            <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.6, marginBottom: 6 }}>
              {t("home.duo.account2")}
            </Text>
            <TextInput
              value={duoSecondaryEmail}
              onChangeText={setDuoSecondaryEmail}
              placeholder={t("home.duo.emailPlaceholder")}
              placeholderTextColor={colors.textDim}
              keyboardType="email-address"
              autoCapitalize="none"
              style={{
                padding: 13,
                backgroundColor: colors.bgRaised,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: duoSecondaryEmail.includes("@") ? "rgba(0,212,126,0.5)" : colors.border,
                color: colors.text,
                fontSize: 14,
                marginBottom: 20,
              }}
            />

            {/* Save button */}
            <TouchableOpacity
              onPress={handleDuoSave}
              disabled={duoSaving || !duoSecondaryEmail.includes("@")}
              activeOpacity={0.8}
              style={{
                backgroundColor: duoSaving || !duoSecondaryEmail.includes("@") ? "rgba(0,212,126,0.2)" : "#00d47e",
                borderRadius: 14,
                paddingVertical: 14,
                alignItems: "center",
              }}
            >
              <Text style={{ color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 15 }}>
                {duoSaving ? t("home.duo.saving") : t("common.save")}
              </Text>
            </TouchableOpacity>

            {/* Skip — can add from profile later */}
            <TouchableOpacity
              onPress={() => setShowDuoModal(false)}
              activeOpacity={0.7}
              style={{ alignItems: "center", paddingTop: 4 }}
            >
              <Text style={{ fontSize: 13, color: colors.textMuted, textDecorationLine: "underline" }}>
                {t("home.duo.addLater")}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* ── Streak Milestone Celebration ─────────────────────── */}
      <StreakMilestoneModal
        milestone={pendingMilestone}
        claiming={claimingMilestone}
        onClaim={async () => {
          if (!pendingMilestone) return;
          setClaimingMilestone(true);
          try {
            await learnApi.claimMilestone(pendingMilestone.days);
            markMilestoneClaimed(pendingMilestone.days);
          } catch {}
          setClaimingMilestone(false);
          setPendingMilestone(null);
          // Show next unclaimed if any
          const updated = [...claimedMilestones, pendingMilestone.days];
          const remaining = getUnclaimedMilestones(streak, updated);
          if (remaining.length > 0) setTimeout(() => setPendingMilestone(remaining[0]), 400);
        }}
      />

      {/* ── Feedback Modal ─────────────────────────────────────── */}
      <Modal
        visible={showFeedbackModal}
        transparent
        animationType="fade"
        onRequestClose={() => {
          setShowFeedbackModal(false);
          feedbackApi.seen().catch(() => {});
        }}
      >
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", alignItems: "center", padding: 24 }}>
          <View style={{ backgroundColor: colors.card, borderRadius: 24, padding: 24, width: "100%", maxWidth: 360, gap: 16 }}>
            {feedbackDone ? (
              <View style={{ alignItems: "center", paddingVertical: 8, gap: 10 }}>
                <Text style={{ fontSize: 40 }}>🙌</Text>
                <Text style={{ color: colors.text, fontFamily: "DMSans_800ExtraBold", fontSize: 17, textAlign: "center" }}>{t("home.feedback.thanksTitle")}</Text>
                <Text style={{ color: colors.textSub, fontSize: 14, textAlign: "center" }}>{t("home.feedback.thanksBody")}</Text>
              </View>
            ) : (
              <>
                {/* Header */}
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colors.text, fontFamily: "DMSans_800ExtraBold", fontSize: 17 }}>{t("home.feedback.title")}</Text>
                    <Text style={{ color: colors.textSub, fontSize: 13, marginTop: 3 }}>{t("home.feedback.subtitle")}</Text>
                  </View>
                  <TouchableOpacity onPress={() => {
                    setShowFeedbackModal(false);
                    feedbackApi.seen().catch(() => {});
                  }}>
                    <Text style={{ color: colors.textSub, fontSize: 22, lineHeight: 24 }}>×</Text>
                  </TouchableOpacity>
                </View>

                {/* Stars */}
                <View style={{ flexDirection: "row", justifyContent: "center", gap: 8 }}>
                  {[1, 2, 3, 4, 5].map((s) => (
                    <TouchableOpacity key={s} onPress={() => setFeedbackRating(s)}>
                      <Text style={{ fontSize: 36, opacity: s <= feedbackRating ? 1 : 0.3 }}>⭐</Text>
                    </TouchableOpacity>
                  ))}
                </View>

                {/* Text input — shown once a star is tapped */}
                {feedbackRating > 0 && (
                  <TextInput
                    placeholder={t("home.feedback.placeholder")}
                    placeholderTextColor={colors.textDim}
                    value={feedbackMessage}
                    onChangeText={setFeedbackMessage}
                    multiline
                    numberOfLines={3}
                    style={{
                      backgroundColor: colors.bgRaised,
                      borderRadius: 12,
                      padding: 12,
                      color: colors.text,
                      fontSize: 14,
                      minHeight: 80,
                      textAlignVertical: "top",
                    }}
                  />
                )}

                {/* Buttons */}
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <TouchableOpacity
                    onPress={() => {
                      setShowFeedbackModal(false);
                      feedbackApi.seen().catch(() => {});
                    }}
                    style={{ flex: 1, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: "center" }}
                  >
                    <Text style={{ color: colors.textSub, fontFamily: "DMSans_600SemiBold", fontSize: 14 }}>{t("home.feedback.notNow")}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    disabled={!feedbackRating || feedbackSaving}
                    onPress={async () => {
                      if (!feedbackRating) return;
                      setFeedbackSaving(true);
                      try {
                        await feedbackApi.submit(feedbackRating, feedbackMessage.trim() || undefined);
                        setFeedbackDone(true);
                        setTimeout(() => { setShowFeedbackModal(false); setFeedbackDone(false); setFeedbackRating(0); setFeedbackMessage(""); }, 2500);
                      } catch {} finally { setFeedbackSaving(false); }
                    }}
                    style={{
                      flex: 2, paddingVertical: 12, borderRadius: 12, alignItems: "center",
                      backgroundColor: feedbackRating ? "#00d47e" : "rgba(0,212,126,0.2)",
                    }}
                  >
                    <Text style={{ color: feedbackRating ? "#fff" : colors.textSub, fontFamily: "DMSans_800ExtraBold", fontSize: 14 }}>
                      {feedbackSaving ? t("home.feedback.sending") : t("home.feedback.send")}
                    </Text>
                  </TouchableOpacity>
                </View>
              </>
            )}
          </View>
        </View>
      </Modal>

      <ExplainButton
        screen="home"
        context={{
          portfolio_value: total,
          day_gain_pct: dayGainPct,
          day_gain_amount: dayGain,
          total_gain_pct: totalGainPct,
          goal_progress_pct: goalAmount > 0 ? (total / goalAmount) * 100 : null,
          cash_total: cashTotalUSD > 0 ? cashTotalUSD : null,
          dividend_income_received: dividendTotalUSD > 0 ? dividendTotalUSD : null,
          market_indices: indices.map((idx: any) => ({ name: idx.name, change_pct: idx.change_pct })),
          top_gainers: movers.map((m) => ({ ticker: m.ticker, change_pct: m.chg })),
          top_losers: losers.map((m) => ({ ticker: m.ticker, change_pct: m.chg })),
        }}
        bottomOffset={12}
      />
    </SafeAreaView>
  );
}

const ss = StyleSheet.create({
  root: { flex: 1 },

  // Header
  header: {
    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
    paddingHorizontal: 20, paddingTop: 8, paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  greeting: { fontSize: 11, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 1.1 },
  name:     { fontSize: 22, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.5, marginTop: 1, maxWidth: 170 },
  headerRight: { flexDirection: "row", alignItems: "center", gap: 10 },
  iconBtn: {
    width: 38, height: 38, borderRadius: 19, borderWidth: 1,
    alignItems: "center", justifyContent: "center",
  },
  badge: {
    position: "absolute", top: -4, right: -4,
    minWidth: 16, height: 16, borderRadius: 8,
    backgroundColor: "#ef4444", alignItems: "center", justifyContent: "center",
    paddingHorizontal: 3,
  },
  badgeText: { color: "#fff", fontSize: 9, fontFamily: "DMSans_800ExtraBold" },

  // Market status dot
  marketDotWrap: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 999, borderWidth: 1, paddingHorizontal: 9, paddingVertical: 5 },
  marketDot: { width: 6, height: 6, borderRadius: 3 },
  marketDotLabel: { fontSize: 11, fontFamily: "DMSans_700Bold" },

  // Index chips
  idxChip: {
    borderRadius: 18, borderWidth: 1,
    paddingHorizontal: 14, paddingTop: 12, paddingBottom: 12,
    gap: 4, alignItems: "flex-start", minWidth: 124,
  },
  idxName:   { fontSize: 10.5, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.6 },
  idxPrice:  { fontSize: 16, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.4 },
  idxChange: { fontSize: 11, fontFamily: "DMSans_700Bold" },

  avatar: {
    width: 38, height: 38, borderRadius: 19, borderWidth: 1.5,
    alignItems: "center", justifyContent: "center",
  },
  avatarImg:     { width: 38, height: 38, borderRadius: 19 },
  avatarInitial: { fontSize: 16, fontFamily: "DMSans_800ExtraBold" },

  scroll: { paddingBottom: 24 },

  // Hero card
  heroCard: {
    marginHorizontal: 16, marginTop: 16,
    borderRadius: 22, borderWidth: 1,
    padding: 20, overflow: "hidden",
    shadowOpacity: 0.16, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 6,
  },
  heroGlow: { position: "absolute", top: -90, right: -70, width: 200, height: 200, borderRadius: 100 },
  heroTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" },
  heroDot:      { width: 6, height: 6, borderRadius: 3 },
  heroLabel:    { fontSize: 12, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 1 },
  heroCcy:      { flexDirection: "row", alignItems: "center", gap: 5, paddingLeft: 3, paddingRight: 8, paddingVertical: 3, borderRadius: 999, borderWidth: 1 },
  heroCcySym:   { minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 3, alignItems: "center", justifyContent: "center" },
  heroCcySymText: { fontSize: 10, fontFamily: "DMSans_800ExtraBold" },
  heroCcyText:  { fontSize: 11, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.8 },
  heroBalance:  { fontSize: 44, fontFamily: "DMSans_800ExtraBold", letterSpacing: -1.5, marginTop: 14 },
  heroExtraRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  heroExtraText: { fontSize: 13, fontFamily: "DMSans_500Medium", flexShrink: 1 },
  heroGainBadge: {
    flexDirection: "row", alignItems: "center", gap: 4, borderWidth: 1,
    paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
  },
  heroGainText: { fontSize: 13, fontFamily: "DMSans_800ExtraBold" },
  heroStats: {
    flexDirection: "row", marginTop: 18, paddingVertical: 14, paddingHorizontal: 14,
    borderRadius: 14, borderWidth: 1,
  },
  heroStat:      { flex: 1 },
  heroStatLabel: { fontSize: 11.5, fontFamily: "DMSans_700Bold", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.8 },
  heroStatPct:   { fontSize: 20, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.4 },
  heroStatVal:   { fontSize: 13.5, fontFamily: "DMSans_600SemiBold", marginTop: 3 },
  heroDivider:   { width: StyleSheet.hairlineWidth, marginHorizontal: 12 },
  emptyPortfolio: {
    marginTop: 12, paddingVertical: 14, paddingHorizontal: 14,
    borderRadius: 12, borderWidth: 1, borderStyle: "dashed",
  },
  emptyPortfolioText: { fontSize: 12, fontFamily: "DMSans_500Medium", marginBottom: 10 },
  popularRow: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  popularChip: {
    borderRadius: 8, borderWidth: 1,
    paddingHorizontal: 11, paddingVertical: 5,
  },
  popularChipText: { fontSize: 12, fontFamily: "DMSans_700Bold" },

  // Quick actions
  actions: {
    flexDirection: "row", paddingHorizontal: 16, marginTop: 12, gap: 10,
  },
  chip: {
    flex: 1, alignItems: "center", gap: 8,
    paddingVertical: 14, borderRadius: 18, borderWidth: 1,
  },
  chipIcon: { width: 40, height: 40, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  chipLabel: { fontSize: 12.5, fontFamily: "DMSans_700Bold" },

  // Sections
  section:       { marginTop: 28 },
  sectionHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 16, marginBottom: 12 },
  sectionTitle:  { fontSize: 17, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.4 },
  sectionLink:   { fontSize: 13, fontFamily: "DMSans_700Bold" },

  // Movers card
  moversCard: { marginHorizontal: 16, borderRadius: 20, borderWidth: 1, overflow: "hidden" },
  moverRow:   { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  moverDot:   { width: 38, height: 38, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  moverDotText:    { fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: "#fff" },
  moverTicker:     { fontSize: 14, fontFamily: "DMSans_700Bold" },
  moverName:       { fontSize: 12, fontFamily: "DMSans_400Regular", marginTop: 1 },
  moverPrice:      { fontSize: 14, fontFamily: "DMSans_600SemiBold" },
  moverBadge:      { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, marginTop: 3 },
  moverBadgeText:  { fontSize: 11, fontFamily: "DMSans_700Bold" },

  // Stats row
  statsRow: { flexDirection: "row", paddingHorizontal: 16, marginTop: 28, gap: 10 },
  statCard: {
    flex: 1, borderRadius: 20, borderWidth: 1,
    alignItems: "center", paddingVertical: 18, paddingHorizontal: 8, gap: 7,
  },
  statCardTitle: { fontSize: 13, fontFamily: "DMSans_800ExtraBold", textAlign: "center", marginTop: 2 },
  statCardSub:   { fontSize: 10, fontFamily: "DMSans_500Medium", textAlign: "center" },

  // Streak ring
  streakRing: {
    width: 52, height: 52, borderRadius: 26, borderWidth: 2,
    alignItems: "center", justifyContent: "center", gap: 0,
  },
  streakEmoji: { fontSize: 18, lineHeight: 22 },
  streakNum:   { fontSize: 18, fontFamily: "DMSans_800ExtraBold" },
  streakLabel: { fontSize: 9, fontFamily: "DMSans_600SemiBold" },

  // Maturity ring
  maturityRing: {
    width: 56, height: 56, borderRadius: 28, borderWidth: 2,
    alignItems: "center", justifyContent: "center",
  },
  maturityScore: { fontSize: 18, fontFamily: "DMSans_800ExtraBold" },

  // News
  newsScroll: { paddingLeft: 16 },
  newsCard: {
    width: W * 0.64, borderRadius: 20, borderWidth: 1,
    marginRight: 10, overflow: "hidden",
  },
  newsThumb:     { width: "100%", height: 110 },
  newsBody:      { padding: 12 },
  newsTicker:    { fontSize: 11, fontFamily: "DMSans_700Bold", marginBottom: 4 },
  newsTitle:     { fontSize: 13, fontFamily: "DMSans_600SemiBold", lineHeight: 18, marginBottom: 6 },
  newsPublisher: { fontSize: 11, fontFamily: "DMSans_400Regular" },

  // Insight CTA
  insightCard: {
    flexDirection: "row", alignItems: "center", gap: 14,
    marginHorizontal: 16, marginTop: 28,
    borderRadius: 20, borderWidth: 1, padding: 18, overflow: "hidden",
  },
  insightIcon:  { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  insightTitle: { fontSize: 15, fontFamily: "DMSans_700Bold", marginBottom: 3 },
  insightSub:   { fontSize: 12, fontFamily: "DMSans_400Regular", lineHeight: 17 },

  // Stat strip chips
  statChip: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingLeft: 10, paddingRight: 16, paddingVertical: 10,
    borderRadius: 16, borderWidth: 1, minWidth: 128,
  },
  statIcon: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },

  // Lesson card
  lessonCard: {
    flexDirection: "row", alignItems: "center", gap: 14,
    marginHorizontal: 16, marginTop: 28,
    borderRadius: 20, borderWidth: 1, padding: 16,
  },
  lessonIcon: {
    width: 44, height: 44, borderRadius: 12,
    alignItems: "center", justifyContent: "center",
  },
});
