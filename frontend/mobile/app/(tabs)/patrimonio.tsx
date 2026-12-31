import React, { useState, useEffect, useMemo } from "react";
import {
  View, Text, TouchableOpacity, ScrollView,
  StyleSheet, ActivityIndicator,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { useAppStore } from "../../src/lib/profileStore";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import { useFxRate } from "../../src/lib/useFxRate";
import { useWatchlistStore } from "../../src/lib/watchlistStore";
import { usePaperStore, PAPER_INITIAL_CASH } from "../../src/lib/paperStore";
import { marketApi } from "../../src/lib/api";
import { useCashDividends } from "../../src/lib/cashDividendsStore";
import { captureFirstPortfolioViewed } from "../../src/lib/onboardingAnalytics";
import StockAvatar from "../../src/components/StockAvatar";
import BalanceVisibilityToggle from "../../src/components/BalanceVisibilityToggle";
import { useBalanceVisibilityStore } from "../../src/lib/balanceVisibilityStore";
import ExplainButton from "../../src/components/ExplainButton";

// ─── Types ─────────────────────────────────────────────────────────────────

interface PriceData {
  price: number | null;
  change_pct: number;
  currency?: string;
  name?: string;
}

type PriceMap = Record<string, PriceData>;

// ─── Helpers ────────────────────────────────────────────────────────────────

const CURRENCY_SYM: Record<string, string> = {
  USD: "$", MXN: "$", ARS: "$", CLP: "$", COP: "$", CAD: "$",
  EUR: "€", GBP: "£", BRL: "R$", JPY: "¥", CHF: "Fr",
};

function fmtMoney(n: number, currency = "USD"): string {
  const sym = CURRENCY_SYM[currency] ?? "$";
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}${sym}${(abs / 1_000_000).toFixed(2)}M`;
  return `${sign}${sym}${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

// ─── Sub-tabs ────────────────────────────────────────────────────────────────

const TABS = ["Portafolio", "Watchlist", "Simulador"] as const;
type TabId = (typeof TABS)[number];

function tabLabel(tab: TabId, t: (k: string) => string): string {
  if (tab === "Portafolio") return t("patrimonio.tabs.portfolio");
  if (tab === "Watchlist") return t("patrimonio.tabs.watchlist");
  return t("patrimonio.tabs.simulator");
}

// ─── Portafolio Tab ──────────────────────────────────────────────────────────

function PortafolioTab({ prices, loading, colors }: { prices: PriceMap; loading: boolean; colors: any }) {
  const { t } = useTranslation();
  const { positions: rawPositions, portfolioCurrency } = usePortfolioStore();
  const fxRate = useFxRate(portfolioCurrency);
  const balanceHidden = useBalanceVisibilityStore((s) => s.hidden);
  const mask = (s: string) => (balanceHidden ? "••••••" : s);

  // "First value" for Ruta Portafolio — this tab is the Stage E landing
  // screen for that goal, so the event belongs here, not only on the
  // deeper /(tabs)/portfolio screen most users won't drill into right away.
  useEffect(() => {
    if (rawPositions.length > 0 && !!useAppStore.getState().profile) {
      captureFirstPortfolioViewed();
    }
  }, [rawPositions.length]);

  // One row per ticker, combining every purchase lot — `rawPositions` keeps each
  // purchase as its own row internally (for the lots panel on /portfolio), but this
  // summary list should never show the same company twice.
  const positions = useMemo(() => {
    const map = new Map<string, { id: string; ticker: string; name?: string; shares: number; avgPrice: number }>();
    for (const p of rawPositions) {
      const existing = map.get(p.ticker);
      if (existing) {
        const newShares = existing.shares + p.shares;
        const newCost = existing.avgPrice * existing.shares + p.avgPrice * p.shares;
        existing.shares = newShares;
        existing.avgPrice = newShares > 0 ? newCost / newShares : 0;
      } else {
        map.set(p.ticker, { id: p.ticker, ticker: p.ticker, name: p.name, shares: p.shares, avgPrice: p.avgPrice });
      }
    }
    return Array.from(map.values());
  }, [rawPositions]);

  const totalValue = positions.reduce((sum, pos) => {
    const p = prices[pos.ticker]?.price ?? pos.avgPrice;
    return sum + pos.shares * p;
  }, 0);

  // Cash held outside stock positions (CETES, bank, bonds, other) and
  // dividends actually paid both count toward the total shown here — from
  // the one shared source every screen uses (cashDividendsStore.ts).
  const { cashTotal, dividendTotal, cashTotalUSD, dividendTotalUSD } = useCashDividends(portfolioCurrency, fxRate);
  const totalValueWithExtras = totalValue + cashTotalUSD + dividendTotalUSD;

  const totalCost = positions.reduce((sum, pos) => sum + pos.shares * pos.avgPrice, 0);
  const totalGain = totalValue - totalCost;
  const totalGainPct = totalCost > 0 ? (totalGain / totalCost) * 100 : 0;

  const { dayGain, dayPrev } = positions.reduce((acc, pos) => {
    const pr = prices[pos.ticker];
    if (!pr?.price) return acc;
    const cp = pr.change_pct ?? 0;
    const prevPrice = cp !== -100 ? pr.price / (1 + cp / 100) : pr.price;
    return {
      dayGain: acc.dayGain + pos.shares * (pr.price - prevPrice),
      dayPrev: acc.dayPrev + pos.shares * prevPrice,
    };
  }, { dayGain: 0, dayPrev: 0 });
  const dayGainPct = dayPrev > 0 ? (dayGain / dayPrev) * 100 : 0;

  return (
    <View style={{ flex: 1 }}>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, gap: 12 }}>
      {/* Summary Row */}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={[ss.statCard, { flex: 1, backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Text style={[ss.statLabel, { color: colors.textMuted }]}>{t("patrimonio.common.totalValue")}</Text>
            <View style={{ backgroundColor: colors.bgRaised ?? colors.card, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ fontSize: 9, fontFamily: "DMSans_800ExtraBold", color: colors.textMuted, letterSpacing: 0.5 }}>{portfolioCurrency}</Text>
            </View>
            <BalanceVisibilityToggle color={colors.textMuted} size={13} />
          </View>
          <Text style={[ss.statValue, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>{mask(fmtMoney(totalValue * fxRate + cashTotal + dividendTotal, portfolioCurrency))}</Text>
        </View>
        <View style={[ss.statCard, { flex: 1, backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[ss.statLabel, { color: colors.textMuted }]}>{t("patrimonio.portfolioTab.dayGain")}</Text>
          <Text
            style={[ss.statValue, { color: dayGain >= 0 ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.5}
          >
            {mask(fmtMoney(dayGain * fxRate, portfolioCurrency))}
          </Text>
          <Text style={{ fontSize: 11, fontFamily: "DMSans_600SemiBold", color: dayGain >= 0 ? colors.up ?? "#10b981" : colors.down ?? "#ef4444", marginTop: 2 }}>
            {fmtPct(dayGainPct)}
          </Text>
        </View>
      </View>

      <View style={[ss.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[ss.statLabel, { color: colors.textMuted }]}>{t("patrimonio.portfolioTab.totalGain")}</Text>
        <Text
          style={[ss.statValue, { color: totalGain >= 0 ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.5}
        >
          {mask(fmtMoney(totalGain * fxRate, portfolioCurrency))}{" "}
          <Text style={ss.statSubValue}>{fmtPct(totalGainPct)}</Text>
        </Text>
      </View>


      {/* Positions List */}
      <View style={[ss.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[ss.cardHeader, { borderBottomColor: colors.border }]}>
          <Text style={[ss.cardTitle, { color: colors.text }]}>{t("patrimonio.portfolioTab.positions", { count: positions.length })}</Text>
          {loading && <ActivityIndicator size="small" color={colors.accentLight} />}
        </View>

        {positions.length === 0 ? (
          <View style={ss.emptyState}>
            <Ionicons name="bar-chart-outline" size={32} color={colors.textMuted} style={{ opacity: 0.4 }} />
            <Text style={[ss.emptyText, { color: colors.textMuted }]}>{t("patrimonio.portfolioTab.empty")}</Text>
          </View>
        ) : (
          positions.map((pos, i) => {
            const pr = prices[pos.ticker];
            const currentPrice = pr?.price ?? pos.avgPrice;
            const currentValue = pos.shares * currentPrice;
            const cost = pos.shares * pos.avgPrice;
            const gainAbs = currentValue - cost;
            const gainPct = cost > 0 ? (gainAbs / cost) * 100 : 0;
            const dayChangePct = pr?.change_pct ?? 0;
            const positive = gainAbs >= 0;

            return (
              <View
                key={pos.id}
                style={[
                  ss.row,
                  i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                ]}
              >
                <StockAvatar ticker={pos.ticker} size={36} />
                <View style={ss.rowInfo}>
                  <Text style={[ss.rowTicker, { color: colors.text }]}>{pos.ticker}</Text>
                  <Text style={[ss.rowSub, { color: colors.textMuted }]}>
                    {t("patrimonio.portfolioTab.sharesAvgLabel", { shares: pos.shares, avgPrice: (pos.avgPrice * fxRate).toFixed(2) })}
                  </Text>
                </View>
                <View style={ss.rowRight}>
                  <Text style={[ss.rowValue, { color: colors.text }]}>{mask(fmtMoney(currentValue * fxRate, portfolioCurrency))}</Text>
                  <View style={ss.rowBadgeRow}>
                    <Text style={[ss.rowBadge, { color: positive ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }]}>
                      {fmtPct(gainPct)}
                    </Text>
                    <Text style={[ss.rowSub, { color: colors.textMuted }]}>
                      {" · "}
                      <Text style={{ color: dayChangePct >= 0 ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }}>
                        {fmtPct(dayChangePct)}
                      </Text>
                    </Text>
                  </View>
                </View>
              </View>
            );
          })
        )}
      </View>

      <TouchableOpacity
        onPress={() => router.push("/(tabs)/portfolio")}
        activeOpacity={0.8}
        style={[ss.btn, { backgroundColor: colors.accent }]}
      >
        <Text style={ss.btnText}>{t("patrimonio.portfolioTab.viewFull")}</Text>
      </TouchableOpacity>
    </ScrollView>

    <ExplainButton
      screen="patrimonio"
      context={{
        total_value: totalValueWithExtras,
        day_gain_pct: dayGainPct,
        total_gain_pct: totalGainPct,
        position_count: positions.length,
        cash_total: cashTotalUSD > 0 ? cashTotalUSD : null,
        dividend_income_received: dividendTotalUSD > 0 ? dividendTotalUSD : null,
        currency: portfolioCurrency,
      }}
      bottomOffset={12}
    />
    </View>
  );
}

// ─── Watchlist Tab ───────────────────────────────────────────────────────────

function WatchlistTab({ prices, loading, colors }: { prices: PriceMap; loading: boolean; colors: any }) {
  const { t } = useTranslation();
  const { items, hasHydrated, hasLoadedFromServer } = useWatchlistStore();
  // 2026-10-20: mirrors (tabs)/watchlist.tsx's own watchlistReady guard —
  // this tab read `items` from the same store but never consulted these
  // flags, so a fresh session landing on Patrimonio FIRST (before ever
  // opening the Watchlist tab) could flash "vacía" during the store's own
  // hydration/first-load window, even though the store itself already
  // protects against a false-empty server read.
  const watchlistReady = hasHydrated && hasLoadedFromServer;

  return (
    <View style={{ flex: 1 }}>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, gap: 12 }}>
      <View style={[ss.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[ss.cardHeader, { borderBottomColor: colors.border }]}>
          <Text style={[ss.cardTitle, { color: colors.text }]}>{t("patrimonio.watchlistTab.title", { count: items.length })}</Text>
          {loading && <ActivityIndicator size="small" color={colors.accentLight} />}
        </View>

        {items.length === 0 && !watchlistReady ? (
          <View style={ss.emptyState}>
            <ActivityIndicator size="small" color={colors.accentLight} />
          </View>
        ) : items.length === 0 ? (
          <View style={ss.emptyState}>
            <Ionicons name="eye-outline" size={32} color={colors.textMuted} style={{ opacity: 0.4 }} />
            <Text style={[ss.emptyText, { color: colors.textMuted }]}>{t("patrimonio.watchlistTab.empty")}</Text>
          </View>
        ) : (
          items.map((item, i) => {
            const pr = prices[item.ticker];
            const price = pr?.price ?? null;
            const changePct = pr?.change_pct ?? 0;
            const positive = changePct >= 0;

            return (
              <View
                key={item.ticker}
                style={[
                  ss.row,
                  i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                ]}
              >
                <StockAvatar ticker={item.ticker} size={36} />
                <View style={ss.rowInfo}>
                  <Text style={[ss.rowTicker, { color: colors.text }]}>{item.ticker}</Text>
                  <Text style={[ss.rowSub, { color: colors.textMuted }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                </View>
                <View style={ss.rowRight}>
                  <Text style={[ss.rowValue, { color: colors.text }]}>
                    {price !== null ? `$${price.toFixed(2)}` : "—"}
                  </Text>
                  <Text style={[ss.rowBadge, { color: positive ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }]}>
                    {fmtPct(changePct)}
                  </Text>
                </View>
              </View>
            );
          })
        )}
      </View>

      <TouchableOpacity
        onPress={() => router.push("/(tabs)/watchlist")}
        activeOpacity={0.8}
        style={[ss.btn, { backgroundColor: colors.accent }]}
      >
        <Text style={ss.btnText}>{t("patrimonio.watchlistTab.viewFull")}</Text>
      </TouchableOpacity>
    </ScrollView>

    {/* Was missing here — ExplainButton previously only rendered inside
        PortafolioTab, so it silently disappeared on this sub-tab entirely
        (Diego: "verifica que... funcionen SIEMPRE en todas las pantallas"). */}
    <ExplainButton
      screen="patrimonio"
      context={{
        watchlist_count: items.length,
        watchlist: items.slice(0, 15).map((item) => ({
          ticker: item.ticker,
          name: item.name,
          price: prices[item.ticker]?.price ?? null,
          change_pct: prices[item.ticker]?.change_pct ?? null,
        })),
      }}
      bottomOffset={12}
    />
    </View>
  );
}

// ─── Simulador Tab ───────────────────────────────────────────────────────────

function SimuladorTab({ prices, loading, colors }: { prices: PriceMap; loading: boolean; colors: any }) {
  const { t } = useTranslation();
  const { cash, positions } = usePaperStore();

  const positionsValue = positions.reduce((sum, pos) => {
    const p = prices[pos.ticker]?.price ?? pos.avgPrice;
    return sum + pos.shares * p;
  }, 0);

  const totalValue = cash + positionsValue;
  const gain = totalValue - PAPER_INITIAL_CASH;
  const gainPct = (gain / PAPER_INITIAL_CASH) * 100;

  return (
    <View style={{ flex: 1 }}>
    <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: 16, gap: 12 }}>
      {/* Summary Row */}
      <View style={{ flexDirection: "row", gap: 8 }}>
        <View style={[ss.statCard, { flex: 1, backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[ss.statLabel, { color: colors.textMuted }]}>{t("patrimonio.common.totalValue")}</Text>
          <Text style={[ss.statValue, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>{fmtMoney(totalValue)}</Text>
        </View>
        <View style={[ss.statCard, { flex: 1, backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[ss.statLabel, { color: colors.textMuted }]}>{t("patrimonio.simuladorTab.cash")}</Text>
          <Text style={[ss.statValue, { color: colors.text }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>{fmtMoney(cash)}</Text>
        </View>
      </View>

      <View style={[ss.statCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Text style={[ss.statLabel, { color: colors.textMuted }]}>{t("patrimonio.simuladorTab.gainVsInitial")}</Text>
        <Text
          style={[ss.statValue, { color: gain >= 0 ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.5}
        >
          {fmtMoney(gain)}{" "}
          <Text style={ss.statSubValue}>{fmtPct(gainPct)}</Text>
        </Text>
      </View>

      {/* Paper Positions */}
      <View style={[ss.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <View style={[ss.cardHeader, { borderBottomColor: colors.border }]}>
          <Text style={[ss.cardTitle, { color: colors.text }]}>Posiciones Paper ({positions.length})</Text>
          {loading && <ActivityIndicator size="small" color={colors.accentLight} />}
        </View>

        {positions.length === 0 ? (
          <View style={ss.emptyState}>
            <Ionicons name="wallet-outline" size={32} color={colors.textMuted} style={{ opacity: 0.4 }} />
            <Text style={[ss.emptyText, { color: colors.textMuted }]}>No tienes posiciones paper</Text>
          </View>
        ) : (
          positions.map((pos, i) => {
            const pr = prices[pos.ticker];
            const currentPrice = pr?.price ?? pos.avgPrice;
            const currentValue = pos.shares * currentPrice;
            const cost = pos.shares * pos.avgPrice;
            const gainAbs = currentValue - cost;
            const gainPct2 = cost > 0 ? (gainAbs / cost) * 100 : 0;
            const positive = gainAbs >= 0;

            return (
              <View
                key={pos.id}
                style={[
                  ss.row,
                  i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                ]}
              >
                <StockAvatar ticker={pos.ticker} size={36} />
                <View style={ss.rowInfo}>
                  <Text style={[ss.rowTicker, { color: colors.text }]}>{pos.ticker}</Text>
                  <Text style={[ss.rowSub, { color: colors.textMuted }]}>
                    {pos.shares} acc · ${pos.avgPrice.toFixed(2)} prom.
                  </Text>
                </View>
                <View style={ss.rowRight}>
                  <Text style={[ss.rowValue, { color: colors.text }]}>{fmtMoney(currentValue, "USD")}</Text>
                  <Text style={[ss.rowBadge, { color: positive ? colors.up ?? "#10b981" : colors.down ?? "#ef4444" }]}>
                    {fmtPct(gainPct2)}
                  </Text>
                </View>
              </View>
            );
          })
        )}
      </View>

      <TouchableOpacity
        onPress={() => router.push("/(tabs)/paper")}
        activeOpacity={0.8}
        style={[ss.btn, { backgroundColor: colors.accent }]}
      >
        <Text style={ss.btnText}>Abrir simulador →</Text>
      </TouchableOpacity>
    </ScrollView>

    {/* Was missing here too — see WatchlistTab's comment above. */}
    <ExplainButton
      screen="patrimonio"
      context={{
        paper_trading: true,
        total_value: totalValue,
        cash: cash,
        gain_vs_initial: gain,
        gain_vs_initial_pct: gainPct,
        position_count: positions.length,
      }}
      bottomOffset={12}
    />
    </View>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

export default function PatrimonioScreen() {
  const { colors } = useTheme();
  const openSidebar = useAppStore((s) => s.openSidebar);
  const [activeTab, setActiveTab] = useState<TabId>("Portafolio");
  const [prices, setPrices] = useState<PriceMap>({});
  const [pricesLoading, setPricesLoading] = useState(false);

  const { positions: portfolioPositions } = usePortfolioStore();
  const { items: watchItems } = useWatchlistStore();
  const { positions: paperPositions } = usePaperStore();

  useEffect(() => {
    const allTickers = [
      ...portfolioPositions.map((p) => p.ticker),
      ...watchItems.map((w) => w.ticker),
      ...paperPositions.map((p) => p.ticker),
    ];
    const unique = [...new Set(allTickers)];
    if (unique.length === 0) return;

    const fetchPrices = (initial = false) => {
      if (initial) setPricesLoading(true);
      marketApi
        .getPrices(unique)
        .then((res: any) => { if (res?.data) setPrices(res.data as PriceMap); })
        .catch(() => {})
        .finally(() => { if (initial) setPricesLoading(false); });
    };

    fetchPrices(true);
    const id = setInterval(() => fetchPrices(false), 30_000);
    return () => clearInterval(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <SafeAreaView edges={["top"]} style={[ss.safe, { backgroundColor: colors.bg }]}>
      {/* Header */}
      <View style={[ss.header, { borderBottomColor: colors.border, flexDirection: "row", alignItems: "center", gap: 10 }]}>
        <TouchableOpacity onPress={openSidebar} style={{ width: 36, height: 36, justifyContent: "center", gap: 6 }} activeOpacity={0.7}>
          <View style={{ height: 2, borderRadius: 1, width: 22, backgroundColor: colors.textSub }} />
          <View style={{ height: 2, borderRadius: 1, width: 14, backgroundColor: colors.accentLight }} />
        </TouchableOpacity>
        <View>
          <Text style={[ss.headerSub, { color: colors.textMuted }]}>Mi dinero</Text>
          <Text style={[ss.headerTitle, { color: colors.text }]}>Patrimonio</Text>
        </View>
      </View>

      {/* Sub-tab switcher */}
      <View style={[ss.tabBar, { borderBottomColor: colors.border, backgroundColor: colors.bg }]}>
        {TABS.map((tab) => (
          <TouchableOpacity
            key={tab}
            onPress={() => setActiveTab(tab)}
            activeOpacity={0.8}
            style={[
              ss.tabBtn,
              activeTab === tab && { backgroundColor: colors.accent },
            ]}
          >
            <Text
              style={[
                ss.tabBtnText,
                { color: activeTab === tab ? "#fff" : colors.textMuted },
              ]}
            >
              {tab}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Content */}
      {activeTab === "Portafolio" && (
        <PortafolioTab prices={prices} loading={pricesLoading} colors={colors} />
      )}
      {activeTab === "Watchlist" && (
        <WatchlistTab prices={prices} loading={pricesLoading} colors={colors} />
      )}
      {activeTab === "Simulador" && (
        <SimuladorTab prices={prices} loading={pricesLoading} colors={colors} />
      )}
    </SafeAreaView>
  );
}

// ─── Styles ──────────────────────────────────────────────────────────────────

const ss = StyleSheet.create({
  safe: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSub: {
    fontSize: 11,
    fontFamily: "DMSans_600SemiBold",
    textTransform: "uppercase",
    letterSpacing: 1,
    marginBottom: 2,
  },
  headerTitle: {
    fontSize: 26,
    fontFamily: "DMSans_800ExtraBold",
    letterSpacing: -0.5,
  },
  tabBar: {
    flexDirection: "row",
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabBtn: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
  },
  tabBtnText: {
    fontSize: 13,
    fontFamily: "DMSans_600SemiBold",
  },
  statCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
  },
  statLabel: {
    fontSize: 11,
    fontFamily: "DMSans_600SemiBold",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  statValue: {
    fontSize: 20,
    fontFamily: "DMSans_800ExtraBold",
    letterSpacing: -0.3,
  },
  statSubValue: {
    fontSize: 14,
    fontFamily: "DMSans_600SemiBold",
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: "hidden",
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cardTitle: {
    fontSize: 14,
    fontFamily: "DMSans_700Bold",
  },
  emptyState: {
    alignItems: "center",
    paddingVertical: 32,
    gap: 8,
  },
  emptyText: {
    fontSize: 13,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  rowInfo: {
    flex: 1,
    minWidth: 0,
  },
  rowTicker: {
    fontSize: 14,
    fontFamily: "DMSans_700Bold",
  },
  rowSub: {
    fontSize: 11,
    marginTop: 1,
  },
  rowRight: {
    alignItems: "flex-end",
  },
  rowValue: {
    fontSize: 14,
    fontFamily: "DMSans_700Bold",
  },
  rowBadgeRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 2,
  },
  rowBadge: {
    fontSize: 12,
    fontFamily: "DMSans_600SemiBold",
    marginTop: 2,
  },
  btn: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
  },
  btnText: {
    color: "#fff",
    fontSize: 14,
    fontFamily: "DMSans_700Bold",
  },
});
