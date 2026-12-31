import React, { useEffect, useState, useMemo, useCallback } from "react";
import StockAvatar from "../../src/components/StockAvatar";
import { useFocusEffect } from "expo-router";
import {
  View, Text, FlatList, TouchableOpacity, Modal,
  StyleSheet, RefreshControl, SafeAreaView, ActivityIndicator, ScrollView, Image, Linking,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import Markdown from "react-native-markdown-display";
import { useTranslation } from "react-i18next";
import { notificationsApi, marketApi, smartAlertsApi } from "../../src/lib/api";
import { useTheme, Colors } from "../../src/lib/ThemeContext";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import { useSubscriptionStore, hasPremiumAccess } from "../../src/lib/subscriptionStore";
import PaywallModal from "../../src/components/PaywallModal";
import { isSafeHttpUrl } from "../../src/lib/urlSafety";
import { navigateForNotificationData } from "../../src/lib/notificationNav";

type IoniconName = React.ComponentProps<typeof Ionicons>["name"];

interface Notification {
  id: string;
  type: string;
  title: string;
  message: string;
  read: boolean;
  created_at: string;
  data?: Record<string, unknown>;
}

interface PriceData {
  price: number | null;
  change_pct: number | null;
}

const TYPE_ICONS: Record<string, IoniconName> = {
  market_move:        "trending-down-outline",
  earnings_event:     "bar-chart-outline",
  learning_progress:  "rocket-outline",
  personalized_insight: "bulb-outline",
  market_summary:     "trending-up-outline",
};

interface NewsItem {
  uuid: string;
  title: string;
  publisher: string;
  url: string;
  timestamp: number;
  symbol: string;
  thumbnail: string | null;
}

export default function NotificationsScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unread, setUnread]         = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  // News tab
  const [newsTab, setNewsTab] = useState<"general" | "portfolio">("general");

  // General market news
  const [generalNews, setGeneralNews]           = useState<NewsItem[]>([]);
  const [generalNewsLoading, setGeneralNewsLoading] = useState(false);
  const [generalNewsError, setGeneralNewsError] = useState(false);
  const [generalNewsShown, setGeneralNewsShown] = useState(10);

  // Portfolio news
  const { positions } = usePortfolioStore();
  const [news, setNews]             = useState<NewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsError, setNewsError]   = useState(false);

  // News filter + pagination
  const [newsFilter, setNewsFilter] = useState<string | null>(null);
  const [newsShown, setNewsShown]   = useState(10);

  // Portfolio today prices
  const [portPrices, setPortPrices] = useState<Record<string, PriceData>>({});
  const [portPricesLoading, setPortPricesLoading] = useState(false);
  const [portSort, setPortSort]     = useState<"gainers" | "losers" | "default">("gainers");

  const subStore = useSubscriptionStore();
  const isPremiumAccess = hasPremiumAccess(subStore);
  const [paywallOpen, setPaywallOpen] = useState(false);

  // Smart Alerts — 100% Premium (Diego's Aug 16 Free/Premium spec, §7).
  // Free sees a real, never-fabricated count of what Arthur already
  // detected, never the alert content itself.
  const [smartAlertsTeaser, setSmartAlertsTeaser] = useState<number | null>(null);
  const [smartAlertsPaywallOpen, setSmartAlertsPaywallOpen] = useState(false);
  useEffect(() => {
    if (isPremiumAccess) return;
    smartAlertsApi.getTeaser()
      .then((res: { data: { count: number } }) => setSmartAlertsTeaser(res.data.count ?? 0))
      .catch(() => setSmartAlertsTeaser(0));
  }, [isPremiumAccess]);

  // Alert context modal
  const [alertModal, setAlertModal]     = useState<{ ticker: string; change_pct: number } | null>(null);
  const [alertInsight, setAlertInsight] = useState<string | null>(null);

  // AI news summary modal
  const [newsModal, setNewsModal]         = useState<NewsItem | null>(null);
  const [newsSummary, setNewsSummary]     = useState<string | null>(null);
  const [newsSummaryLoading, setNewsSummaryLoading] = useState(false);

  const openNewsSummary = (item: NewsItem) => {
    setNewsModal(item);
    setNewsSummary(null);
    setNewsSummaryLoading(true);
    marketApi.summarizeNews(item.title, item.url)
      .then((res) => setNewsSummary(res.data.summary ?? null))
      .catch(() => setNewsSummary(t("notifications.summaryError")))
      .finally(() => setNewsSummaryLoading(false));
  };

  const handleRequestSummary = async () => {
    if (!newsModal) return;
    setNewsSummaryLoading(true);
    try {
      const res = await marketApi.summarizeNews(newsModal.title, newsModal.url);
      setNewsSummary(res.data.summary ?? null);
    } catch {
      setNewsSummary(t("notifications.summaryError"));
    }
    setNewsSummaryLoading(false);
  };
  const [alertLoading, setAlertLoading] = useState(false);

  const markdownStyles = useMemo(() => ({
    body: { color: colors.textSub, fontSize: 13, lineHeight: 20 },
    paragraph: { marginVertical: 2 },
    strong: { color: colors.text, fontFamily: "DMSans_700Bold" },
    bullet_list: { marginVertical: 3 },
    list_item: { color: colors.textSub, fontSize: 13, lineHeight: 20 },
  }), [colors]);

  const loadNotifications = async () => {
    try {
      const res = await notificationsApi.getAll();
      setNotifications(res.data.notifications ?? []);
      setUnread(res.data.unread_count ?? 0);
    } catch {}
  };

  const loadPortfolioPrices = useCallback(async () => {
    if (positions.length === 0) return;
    setPortPricesLoading(true);
    try {
      const res = await marketApi.getPrices(positions.map((p) => p.ticker));
      const result: Record<string, PriceData> = {};
      for (const [t, d] of Object.entries(res.data as Record<string, { price: number | null; change_pct: number | null }>)) {
        result[t] = { price: d.price, change_pct: d.change_pct };
      }
      setPortPrices(result);
    } catch {}
    setPortPricesLoading(false);
    // Depends on the actual ticker set, not just its length — a same-count
    // swap (sell one, buy a different one the same day) didn't recreate
    // this memoized callback before, so it kept fetching the old tickers
    // until something else changed `positions.length`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions.map((p) => p.ticker).join(",")]);

  const loadGeneralNews = useCallback(async () => {
    setGeneralNewsLoading(true); setGeneralNewsError(false);
    try {
      const res = await marketApi.getNews(["SPY", "QQQ", "AAPL", "NVDA", "MSFT", "AMZN", "META", "TSLA", "BTC-USD", "GLD"]);
      setGeneralNews(res.data ?? []);
    } catch { setGeneralNewsError(true); }
    setGeneralNewsLoading(false);
  }, []);

  const loadPortfolioNews = useCallback(async () => {
    if (positions.length === 0) return;
    setNewsLoading(true);
    setNewsError(false);
    try {
      const tickers = [...new Set(positions.map((p) => p.ticker))];
      const res = await marketApi.getNews(tickers);
      setNews(res.data ?? []);
    } catch {
      setNewsError(true);
    }
    setNewsLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions.map((p) => p.ticker).join(",")]);

  useEffect(() => { loadNotifications(); loadGeneralNews(); }, []);

  useFocusEffect(useCallback(() => {
    loadPortfolioNews();
    loadPortfolioPrices();
    const interval = setInterval(() => loadPortfolioPrices(), 30_000);
    return () => clearInterval(interval);
  }, [loadPortfolioNews, loadPortfolioPrices]));

  const handleMarkRead = async (id: string) => {
    try {
      await notificationsApi.markRead(id);
      setNotifications((prev) => prev.map((n) => n.id === id ? { ...n, read: true } : n));
      setUnread((c) => Math.max(0, c - 1));
    } catch {
      // A network failure here previously threw before any state update
      // ran, leaving the unread badge/dot stuck with no feedback and no
      // retry — tapping again just repeats the same failed request instead
      // of looking broken, which is an acceptable degrade for a non-critical
      // read-receipt.
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await notificationsApi.markAllRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      setUnread(0);
    } catch {}
  };

  const openAlertContext = async (ticker: string, change_pct: number) => {
    setAlertModal({ ticker, change_pct });
    setAlertInsight(null);
    setAlertLoading(true);
    try {
      const res = await marketApi.alertContext(ticker, change_pct);
      setAlertInsight(res.data.insight);
    } catch {
      // Previously left alertInsight null forever with no distinction
      // between "still loading" and "failed" — the modal rendered an
      // empty body with no way to know it broke or to retry.
      setAlertInsight(t("notifications.alertContextError"));
    }
    setAlertLoading(false);
  };

  // Sorted positions for "Hoy en tu portafolio"
  const sortedPositions = useMemo(() => {
    // One row per ticker: the same ticker can sit in several portfolios/lots,
    // which showed it twice and crashed React's list keys ("two children with
    // the same key"). This list only shows today's move per ticker, so the
    // first occurrence is enough.
    const unique = positions.filter((p, i) => positions.findIndex((q) => q.ticker === p.ticker) === i);
    if (portSort === "default") return unique;
    return [...unique].sort((a, b) => {
      const pa = portPrices[a.ticker]?.change_pct ?? null;
      const pb = portPrices[b.ticker]?.change_pct ?? null;
      if (pa === null && pb === null) return 0;
      if (pa === null) return 1;
      if (pb === null) return -1;
      return portSort === "gainers" ? pb - pa : pa - pb;
    });
  }, [positions, portPrices, portSort]);

  // Filtered + paginated news
  const filteredNews = useMemo(
    () => newsFilter ? news.filter((n) => n.symbol === newsFilter) : news,
    [news, newsFilter]
  );
  const visibleNews = filteredNews.slice(0, newsShown);

  const renderNotification = ({ item }: { item: Notification }) => (
    <TouchableOpacity
      style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }, !item.read && styles.cardUnread]}
      onPress={() => {
        // Previously only marked read — tapping an earnings_event or
        // market_move notification (both carry a real `screen`/`ticker` in
        // `data`, see notification_service.py) did nothing at all once
        // already read: no navigation, no feedback.
        if (!item.read) handleMarkRead(item.id);
        navigateForNotificationData(item.data);
      }}
      activeOpacity={0.75}
    >
      <View style={styles.cardRow}>
        <View style={[styles.cardIconBox, { backgroundColor: item.read ? colors.border + "60" : colors.accentLight + "18" }]}>
          <Ionicons
            name={TYPE_ICONS[item.type] ?? "notifications-outline"}
            size={19}
            color={item.read ? colors.textDim : colors.accentLight}
          />
        </View>
        <View style={styles.cardBody}>
          <Text style={[styles.cardTitle, !item.read && { color: colors.text }]}>{item.title}</Text>
          <Text style={styles.cardMessage} numberOfLines={3}>{item.message}</Text>
          <Text style={styles.cardDate}>
            {new Date(item.created_at).toLocaleDateString("es", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
          </Text>
        </View>
        {!item.read && <View style={styles.unreadDot} />}
      </View>
    </TouchableOpacity>
  );

  const PortfolioTodaySection = () => {
    if (positions.length === 0) return null;
    return (
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {/* Header */}
        <View style={[styles.sectionHeader, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>{t("notifications.portfolioToday")}</Text>
          {portPricesLoading && <ActivityIndicator size="small" color={colors.accentLight} style={{ marginLeft: 4 }} />}
          {/* Sort buttons */}
          <View style={styles.sortButtons}>
            {([
              { key: "gainers" as const, label: t("notifications.sort.gainers") },
              { key: "losers"  as const, label: t("notifications.sort.losers") },
              { key: "default" as const, label: t("notifications.sort.default") },
            ]).map(({ key, label }) => (
              <TouchableOpacity
                key={key}
                style={[styles.sortBtn, portSort === key && styles.sortBtnActive]}
                onPress={() => setPortSort(key)}
                activeOpacity={0.7}
              >
                <Text style={[styles.sortBtnText, portSort === key && styles.sortBtnTextActive]}>{label}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Position rows */}
        {sortedPositions.map((pos) => {
          const d   = portPrices[pos.ticker];
          const pct = d?.change_pct ?? null;
          const px  = d?.price ?? null;
          const up  = pct !== null && pct >= 0;
          return (
            <View key={pos.ticker} style={[styles.portTodayRow, { borderTopColor: colors.border }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: 1 }}>
                <StockAvatar ticker={pos.ticker} size={34} />
                <View>
                  <Text style={[styles.portTodayTicker, { color: colors.text }]}>{pos.ticker}</Text>
                  {pos.name && pos.name !== pos.ticker && (
                    <Text style={[styles.portTodayName, { color: colors.textDim }]}>{pos.name}</Text>
                  )}
                </View>
              </View>
              <View style={styles.portTodayRight}>
                {px !== null && (
                  <Text style={[styles.portTodayPrice, { color: colors.textSub }]}>
                    ${px.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </Text>
                )}
                {pct !== null ? (
                  <View style={[styles.portTodayBadge, { backgroundColor: up ? "rgba(34,197,94,0.12)" : "rgba(239,68,68,0.12)" }]}>
                    <Text style={[styles.portTodayBadgeText, { color: up ? "#22c55e" : "#ef4444" }]}>
                      {up ? "+" : ""}{pct.toFixed(2)}%
                    </Text>
                  </View>
                ) : (
                  <Text style={{ color: colors.textDim, fontSize: 12, minWidth: 58, textAlign: "center" }}>—</Text>
                )}
              </View>
            </View>
          );
        })}
      </View>
    );
  };

  const NewsSection = () => {
    const tickers = [...new Set(positions.map((p) => p.ticker))];

    const renderNewsItem = (item: NewsItem) => (
      <TouchableOpacity
        key={item.uuid}
        style={[styles.newsRow, { borderTopColor: colors.border }]}
        onPress={() => openNewsSummary(item)}
        activeOpacity={0.75}
      >
        {item.thumbnail ? (
          <Image source={{ uri: item.thumbnail }} style={styles.newsThumbnail} />
        ) : (
          <View style={[styles.newsThumbnail, { backgroundColor: colors.border, alignItems: "center", justifyContent: "center" }]}>
            <Ionicons name="newspaper-outline" size={18} color={colors.textDim} />
          </View>
        )}
        <View style={{ flex: 1 }}>
          <View style={styles.newsTickerRow}>
            <View style={[styles.newsTickerBadge, { backgroundColor: colors.accentGlow }]}>
              <Text style={[styles.newsTickerText, { color: colors.accentLight }]}>{item.symbol}</Text>
            </View>
            <Text style={[styles.newsDate, { color: colors.textDim }]}>
              {new Date(item.timestamp * 1000).toLocaleDateString("es", { day: "numeric", month: "short" })}
            </Text>
          </View>
          <Text style={[styles.newsTitle, { color: colors.text }]} numberOfLines={2}>{item.title}</Text>
          <Text style={[styles.newsPublisher, { color: colors.textMuted }]}>{item.publisher}</Text>
        </View>
      </TouchableOpacity>
    );

    const generalBody = () => {
      if (generalNewsLoading) return (
        <View style={styles.newsEmptyState}>
          <ActivityIndicator color={colors.accentLight} />
          <Text style={[styles.newsEmptyText, { color: colors.textDim }]}>{t("notifications.news.loadingGeneral")}</Text>
        </View>
      );
      if (generalNewsError) return (
        <TouchableOpacity style={styles.newsEmptyState} onPress={loadGeneralNews} activeOpacity={0.7}>
          <Ionicons name="refresh-outline" size={24} color={colors.textDim} />
          <Text style={[styles.newsEmptyText, { color: colors.textMuted }]}>{t("notifications.news.loadError")}</Text>
        </TouchableOpacity>
      );
      if (generalNews.length === 0) return (
        <View style={styles.newsEmptyState}>
          <Ionicons name="newspaper-outline" size={28} color={colors.textDim} />
          <Text style={[styles.newsEmptyText, { color: colors.textMuted }]}>{t("notifications.news.noNewsAvailable")}</Text>
        </View>
      );
      const visible = generalNews.slice(0, generalNewsShown);
      return (
        <>
          {visible.map(renderNewsItem)}
          {visible.length < generalNews.length && (
            <TouchableOpacity style={[styles.newsShowMore, { borderTopColor: colors.border }]}
              onPress={() => setGeneralNewsShown((n) => n + 10)} activeOpacity={0.7}>
              <Text style={[styles.newsShowMoreText, { color: colors.accentLight }]}>
                {t("notifications.news.showMore", { count: Math.min(10, generalNews.length - visible.length) })}
              </Text>
            </TouchableOpacity>
          )}
        </>
      );
    };

    const portfolioBody = () => {
      if (positions.length === 0) return (
        <View style={styles.newsEmptyState}>
          <Ionicons name="briefcase-outline" size={28} color={colors.textDim} />
          <Text style={[styles.newsEmptyText, { color: colors.textMuted }]}>
            {t("notifications.news.importToSee")}
          </Text>
        </View>
      );
      if (newsLoading) return (
        <View style={styles.newsEmptyState}>
          <ActivityIndicator color={colors.accentLight} />
          <Text style={[styles.newsEmptyText, { color: colors.textDim }]}>
            {t("notifications.news.searchingFor", { tickers: tickers.join(", ") })}
          </Text>
        </View>
      );
      if (newsError) return (
        <TouchableOpacity style={styles.newsEmptyState} onPress={loadPortfolioNews} activeOpacity={0.7}>
          <Ionicons name="refresh-outline" size={24} color={colors.textDim} />
          <Text style={[styles.newsEmptyText, { color: colors.textMuted }]}>{t("notifications.news.loadError")}</Text>
        </TouchableOpacity>
      );
      if (filteredNews.length === 0) return (
        <View style={styles.newsEmptyState}>
          <Ionicons name="newspaper-outline" size={28} color={colors.textDim} />
          <Text style={[styles.newsEmptyText, { color: colors.textMuted }]}>
            {newsFilter ? t("notifications.news.noNewsFiltered", { ticker: newsFilter }) : t("notifications.news.noNews")}
          </Text>
        </View>
      );
      return (
        <>
          {visibleNews.map(renderNewsItem)}
          {visibleNews.length < filteredNews.length && (
            <TouchableOpacity style={[styles.newsShowMore, { borderTopColor: colors.border }]}
              onPress={() => setNewsShown((n) => n + 10)} activeOpacity={0.7}>
              <Text style={[styles.newsShowMoreText, { color: colors.accentLight }]}>
                {t("notifications.news.showMore", { count: Math.min(10, filteredNews.length - visibleNews.length) })}
              </Text>
            </TouchableOpacity>
          )}
        </>
      );
    };

    return (
      <View style={[styles.section, { backgroundColor: colors.card, borderColor: colors.border }]}>
        {/* Header */}
        <View style={[styles.sectionHeader, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
          <Ionicons name="newspaper-outline" size={14} color={colors.accentLight} />
          <Text style={[styles.sectionTitle, { color: colors.text }]}>{t("notifications.news.title")}</Text>
          <Text style={[styles.sectionSubtitle, { color: colors.textDim }]}>{t("notifications.news.subtitle")}</Text>
        </View>

        {/* Tab bar */}
        <View style={[styles.newsTabs, { backgroundColor: colors.bgRaised, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }]}>
          {([
            { key: "general"   as const, label: t("notifications.news.tabGeneral") },
            { key: "portfolio" as const, label: `${t("notifications.news.tabPortfolio")}${!isPremiumAccess ? " 🔒" : ""}` },
          ]).map(({ key, label }) => (
            <TouchableOpacity
              key={key}
              style={[styles.newsTabBtn, newsTab === key && { backgroundColor: "rgba(0,168,94,0.14)", borderColor: "rgba(0,168,94,0.3)" }]}
              onPress={() => {
                if (key === "portfolio" && !isPremiumAccess) { setPaywallOpen(true); return; }
                setNewsTab(key);
              }}
              activeOpacity={0.7}
            >
              <Text style={[styles.newsTabText, { color: newsTab === key ? colors.accentLight : colors.textMuted }]}>
                {label}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Ticker filter chips — only in portfolio tab */}
        {newsTab === "portfolio" && positions.length > 0 && !newsLoading && news.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            style={styles.chipScroll} contentContainerStyle={styles.chipScrollContent}>
            <TouchableOpacity style={[styles.chip, newsFilter === null && styles.chipActive]}
              onPress={() => { setNewsFilter(null); setNewsShown(10); }} activeOpacity={0.7}>
              <Text style={[styles.chipText, newsFilter === null && styles.chipTextActive]}>{t("notifications.news.all")}</Text>
            </TouchableOpacity>
            {tickers.map((ticker) => {
              const count = news.filter((n) => n.symbol === ticker).length;
              if (count === 0) return null;
              const active = newsFilter === ticker;
              return (
                <TouchableOpacity key={ticker}
                  style={[styles.chip, active && styles.chipActive, !isPremiumAccess && { opacity: 0.7 }]}
                  onPress={() => isPremiumAccess ? (setNewsFilter(ticker), setNewsShown(10)) : setPaywallOpen(true)}
                  activeOpacity={0.7}>
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {!isPremiumAccess ? "🔒 " : ""}{ticker} · {count}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}

        {newsTab === "general" ? generalBody() : (
          !isPremiumAccess ? (
            <View style={{ alignItems: "center", paddingVertical: 40, paddingHorizontal: 28, gap: 12 }}>
              <Text style={{ fontSize: 40 }}>💼</Text>
              <Text style={{ fontSize: 15, fontFamily: "DMSans_800ExtraBold", color: colors.text, textAlign: "center" }}>
                {t("notifications.news.portfolioTitle")}
              </Text>
              <Text style={{ fontSize: 13, color: colors.textMuted, textAlign: "center", lineHeight: 20 }}>
                {t("notifications.news.portfolioPremiumDesc")}
              </Text>
              <TouchableOpacity
                onPress={() => setPaywallOpen(true)}
                style={{ marginTop: 8, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 20, backgroundColor: colors.accent }}
                activeOpacity={0.85}
              >
                <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: "#fff" }}>{t("notifications.news.unlockPremium")}</Text>
              </TouchableOpacity>
            </View>
          ) : portfolioBody()
        )}
      </View>
    );
  };

  const SmartAlertsSection = () => {
    if (isPremiumAccess) return null;
    const zero = smartAlertsTeaser === 0;
    return (
      <TouchableOpacity
        style={{ borderWidth: 1, borderRadius: 16, borderColor: colors.border, backgroundColor: colors.card, marginTop: 12 }}
        onPress={() => setSmartAlertsPaywallOpen(true)}
        activeOpacity={0.8}
      >
        <View style={{ flexDirection: "row", alignItems: "center", padding: 14, gap: 12 }}>
          <Ionicons name="lock-closed" size={18} color={colors.textMuted} />
          <Text style={{ flex: 1, fontSize: 13, color: colors.text, lineHeight: 18 }}>
            {smartAlertsTeaser === null
              ? t("notifications.smartAlerts.loading")
              : zero
              ? t("notifications.smartAlerts.teaserZero")
              : t("notifications.smartAlerts.teaser", { count: smartAlertsTeaser })}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      {unread > 0 && (
        <TouchableOpacity style={styles.markAllBtn} onPress={handleMarkAllRead}>
          <Text style={styles.markAllText}>{t("notifications.markAllRead", { count: unread })}</Text>
        </TouchableOpacity>
      )}

      <FlatList
        data={notifications}
        keyExtractor={(item) => item.id}
        renderItem={renderNotification}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([loadNotifications(), loadGeneralNews(), loadPortfolioNews(), loadPortfolioPrices()]);
              setRefreshing(false);
            }}
            tintColor="#22c55e"
          />
        }
        ListHeaderComponent={<><NewsSection /><PortfolioTodaySection /><SmartAlertsSection /></>}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Ionicons name="notifications-outline" size={48} color={colors.textMuted} style={{ marginBottom: 16 }} />
            <Text style={styles.emptyText}>{t("notifications.emptyTitle")}</Text>
            <Text style={styles.emptySubtext}>
              {t("notifications.emptySubtitle")}
            </Text>
          </View>
        }
      />

      <PaywallModal
        visible={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        reason={t("notifications.news.paywallReason")}
      />

      <PaywallModal
        visible={smartAlertsPaywallOpen}
        onClose={() => setSmartAlertsPaywallOpen(false)}
        reason={
          smartAlertsTeaser === null
            ? t("notifications.smartAlerts.teaserZero")
            : smartAlertsTeaser === 0
            ? t("notifications.smartAlerts.teaserZero")
            : t("notifications.smartAlerts.teaser", { count: smartAlertsTeaser })
        }
      />

      {/* AI News summary modal */}
      <Modal visible={!!newsModal} transparent animationType="slide" onRequestClose={() => { setNewsModal(null); setNewsSummary(null); }}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.modalHandle} />

            {/* Article header — fixed, never scrolls */}
            <View style={styles.modalHeader}>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 }}>
                  <View style={[styles.nsTickerBadge, { backgroundColor: "rgba(0,168,94,0.12)", borderColor: "rgba(0,168,94,0.25)" }]}>
                    <Text style={[styles.nsTickerText, { color: colors.accentLight }]}>{newsModal?.symbol}</Text>
                  </View>
                  <Text style={[styles.nsPublisher, { color: colors.textDim }]}>{newsModal?.publisher}</Text>
                </View>
                <Text style={[styles.modalTitle, { color: colors.text }]} numberOfLines={2}>{newsModal?.title}</Text>
              </View>
              <TouchableOpacity onPress={() => { setNewsModal(null); setNewsSummary(null); }} style={{ padding: 2 }}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </TouchableOpacity>
            </View>

            <View style={[styles.nsDivider, { backgroundColor: colors.border }]} />

            {/* Scrollable body — summary can be long */}
            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>

            {/* State 1: Loading — auto-starts on open */}
            {newsSummaryLoading && (
              <View style={styles.nsLoadingContainer}>
                <View style={[styles.nsLoadingIcon, { backgroundColor: "rgba(168,85,247,0.15)", borderColor: "rgba(168,85,247,0.3)" }]}>
                  <ActivityIndicator color="#c084fc" size="large" />
                </View>
                <Text style={[styles.nsLoadingTitle, { color: colors.text }]}>{t("notifications.summaryModal.readingArticle")}</Text>
                <Text style={[styles.nsLoadingSub, { color: colors.textMuted }]}>{t("notifications.summaryModal.extracting")}</Text>
                {[1, 0.88, 0.94, 0.72].map((w, i) => (
                  <View key={i} style={[styles.nsSkeletonLine, { width: `${w * 100}%` as any, opacity: 0.8 - i * 0.12 }]} />
                ))}
                <TouchableOpacity
                  style={[styles.nsSecondaryBtn, { backgroundColor: colors.bgRaised, borderColor: colors.border, marginTop: 8 }]}
                  activeOpacity={0.75}
                  onPress={() => { setNewsModal(null); setNewsSummary(null); if (isSafeHttpUrl(newsModal?.url)) Linking.openURL(newsModal!.url).catch(() => {}); }}
                >
                  <Text style={[styles.nsSecondaryTitle, { color: colors.textSub, fontSize: 12 }]}>{t("notifications.summaryModal.viewFullArticle")}</Text>
                </TouchableOpacity>
              </View>
            )}

            {/* State 3: Summary */}
            {!!newsSummary && !newsSummaryLoading && (() => {
              const SKIP = new Set(["THE","AND","FOR","INC","LLC","ETF","CEO","USD","SEC","IA","DE","EN","LA","EL","LOS","LAS","UNA","CON","SUS","QUE"]);
              const renderPlain = (text: string, pfx: string) =>
                text.split(/(\$[\d,.]+[BMK]?|[+-]?\d+\.?\d*%|[A-Z]{2,5}(?=[\s,.]|$))/g).map((p, j) => {
                  if (/^\$[\d,.]+/.test(p) || /[+-]?\d+\.?\d*%/.test(p))
                    return <Text key={`${pfx}-${j}`} style={{ fontFamily: "DMSans_700Bold", color: /^[-−]/.test(p) ? "#f87171" : "#4ade80" }}>{p}</Text>;
                  if (/^[A-Z]{2,5}$/.test(p) && !SKIP.has(p))
                    return <Text key={`${pfx}-${j}`} style={{ fontFamily: "DMSans_700Bold", color: "#c084fc" }}>{p}</Text>;
                  return <Text key={`${pfx}-${j}`}>{p}</Text>;
                });
              const paragraphs = newsSummary.split(/\n+/).filter(p => p.trim().length > 0);
              return (
                <>
                  <View style={[styles.nsSummaryCard, { borderColor: "rgba(168,85,247,0.22)", backgroundColor: "rgba(168,85,247,0.05)" }]}>
                    <View style={styles.nsSummaryShimmer} />
                    <View style={{ padding: 14 }}>
                      {/* Header */}
                      <View style={styles.nsSummaryHeader}>
                        <View style={[styles.nsSummaryIconBox, { backgroundColor: "rgba(168,85,247,0.18)", borderColor: "rgba(168,85,247,0.35)" }]}>
                          <Text style={{ fontSize: 16 }}>✦</Text>
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.nsSummaryTitle}>{t("notifications.summaryModal.aiSummary")}</Text>
                          <Text style={[styles.nsSummarySub, { color: colors.textDim }]}>{t("notifications.summaryModal.generatedBy")}</Text>
                        </View>
                        <View style={[styles.nsPremiumBadge, { backgroundColor: "rgba(168,85,247,0.12)", borderColor: "rgba(168,85,247,0.25)" }]}>
                          <Text style={styles.nsPremiumText}>Premium</Text>
                        </View>
                      </View>

                      {/* Block paragraphs */}
                      <View style={{ gap: 14 }}>
                        {paragraphs.map((para, idx) => {
                          const segs = para.trim().split(/(\*\*[^*]+\*\*)/g);
                          const boldIdx = segs.findIndex(s => s.startsWith("**") && s.endsWith("**"));
                          const prefix = boldIdx > 0 ? segs.slice(0, boldIdx).join("").trim() : "";
                          const title  = boldIdx >= 0 ? segs[boldIdx].slice(2, -2) : "";
                          const body   = boldIdx >= 0 ? segs.slice(boldIdx + 1).join("").trim() : para.trim();
                          return (
                            <View key={idx}>
                              {!!title && (
                                <Text style={{ fontFamily: "DMSans_800ExtraBold", color: colors.text, fontSize: 13, marginBottom: 4 }}>
                                  {prefix ? `${prefix} ` : ""}{title}
                                </Text>
                              )}
                              {!!body && (
                                <Text style={[styles.nsSummaryPara, { color: colors.textSub }]}>
                                  {renderPlain(body, String(idx))}
                                </Text>
                              )}
                            </View>
                          );
                        })}
                      </View>

                      {/* Footer + buttons */}
                      <View style={[styles.nsSummaryFooter, { borderTopColor: "rgba(168,85,247,0.1)" }]}>
                        <View style={{ flexDirection: "row", gap: 8 }}>
                          <TouchableOpacity
                            style={[styles.newsSummaryBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                            onPress={() => { setNewsModal(null); setNewsSummary(null); if (isSafeHttpUrl(newsModal?.url)) Linking.openURL(newsModal!.url).catch(() => {}); }}
                          >
                            <Text style={[styles.newsSummaryBtnText, { color: colors.textSub }]}>{t("notifications.summaryModal.viewArticle")}</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={[styles.newsSummaryBtn, { borderColor: "rgba(168,85,247,0.3)", backgroundColor: "rgba(168,85,247,0.1)" }]}
                            onPress={() => { setNewsModal(null); setNewsSummary(null); }}
                          >
                            <Text style={[styles.newsSummaryBtnText, { color: "#c084fc" }]}>{t("notifications.summaryModal.close")}</Text>
                          </TouchableOpacity>
                        </View>
                        <Text style={[styles.nsDisclaimer, { color: colors.textDim }]}>
                          {t("notifications.summaryModal.disclaimer")}
                        </Text>
                      </View>
                    </View>
                  </View>
                </>
              );
            })()}

            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Alert context modal */}
      <Modal visible={!!alertModal} transparent animationType="slide" onRequestClose={() => setAlertModal(null)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                {(alertModal?.change_pct ?? 0) >= 0 ? "📈" : "📉"} {alertModal?.ticker} {(alertModal?.change_pct ?? 0) >= 0 ? t("notifications.alertModal.up") : t("notifications.alertModal.down")} {Math.abs(alertModal?.change_pct ?? 0).toFixed(1)}%
              </Text>
              <TouchableOpacity onPress={() => setAlertModal(null)}>
                <Ionicons name="close" size={22} color={colors.textMuted} />
              </TouchableOpacity>
            </View>
            <ScrollView style={{ maxHeight: 320 }}>
              {alertLoading ? (
                <View style={{ alignItems: "center", padding: 32 }}>
                  <ActivityIndicator color={colors.accentLight} />
                  <Text style={{ color: colors.textMuted, marginTop: 12 }}>{t("notifications.alertModal.analyzing")}</Text>
                </View>
              ) : (
                <Markdown style={markdownStyles}>{alertInsight ?? ""}</Markdown>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function makeStyles(c: Colors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: c.bg },
    list: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 40 },

    // Mark all button
    markAllBtn: {
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
      marginHorizontal: 14, marginTop: 12,
      backgroundColor: c.accentLight + "12",
      borderWidth: 1, borderColor: c.accentLight + "40",
      borderRadius: 12, paddingVertical: 11,
    },
    markAllText: { color: c.accentLight, fontSize: 13, fontFamily: "DMSans_600SemiBold", letterSpacing: 0.1 },

    // Sections
    section: {
      borderRadius: 16, borderWidth: 1, overflow: "hidden", marginBottom: 16,
    },
    sectionHeader: {
      flexDirection: "row", alignItems: "center", gap: 7,
      paddingHorizontal: 14, paddingVertical: 12,
    },
    sectionTitle: { fontSize: 13, fontFamily: "DMSans_700Bold", letterSpacing: 0.2 },
    sectionSubtitle: { fontSize: 11, letterSpacing: 0.2 },

    // Sort buttons (for Hoy en tu portafolio)
    sortButtons: { flexDirection: "row", gap: 4, marginLeft: "auto" },
    sortBtn: {
      paddingHorizontal: 7, paddingVertical: 4,
      borderRadius: 8, backgroundColor: "transparent",
    },
    sortBtnActive: { backgroundColor: c.accent },
    sortBtnText: { fontSize: 9, fontFamily: "DMSans_600SemiBold", color: c.textMuted },
    sortBtnTextActive: { color: "#fff" },

    // Portfolio today rows
    portTodayRow: {
      flexDirection: "row", alignItems: "center", justifyContent: "space-between",
      paddingHorizontal: 14, paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    portTodayTicker: { fontSize: 14, fontFamily: "DMSans_800ExtraBold", letterSpacing: -0.2 },
    portTodayName:   { fontSize: 10, marginTop: 2, letterSpacing: 0.1 },
    portTodayRight:  { flexDirection: "row", alignItems: "center", gap: 8 },
    portTodayPrice:  { fontSize: 13, fontFamily: "DMSans_600SemiBold" },
    portTodayBadge:  { borderRadius: 20, paddingHorizontal: 8, paddingVertical: 3, minWidth: 62, alignItems: "center" },
    portTodayBadgeText: { fontSize: 11, fontFamily: "DMSans_700Bold" },

    // News filter chips
    chipScroll: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    chipScrollContent: { paddingHorizontal: 12, paddingVertical: 10, gap: 6, flexDirection: "row" },
    chip: {
      paddingHorizontal: 10, paddingVertical: 5,
      borderRadius: 20, borderWidth: 1,
      borderColor: c.border, backgroundColor: "transparent",
    },
    chipActive: { backgroundColor: c.accent, borderColor: c.accent },
    chipText:       { fontSize: 10, fontFamily: "DMSans_700Bold", color: c.textMuted },
    chipTextActive: { color: "#fff" },

    // Portfolio news
    newsRow: {
      flexDirection: "row", alignItems: "flex-start", gap: 12,
      paddingHorizontal: 14, paddingVertical: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
    },
    newsThumbnail: { width: 60, height: 60, borderRadius: 10, flexShrink: 0 },
    newsTickerRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 4 },
    newsTickerBadge: { borderRadius: 5, paddingHorizontal: 6, paddingVertical: 2 },
    newsTickerText: { fontSize: 10, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.4 },
    newsDate:      { fontSize: 10 },
    newsTitle:     { fontSize: 13, fontFamily: "DMSans_600SemiBold", lineHeight: 18, marginBottom: 4 },
    newsPublisher: { fontSize: 11 },
    newsEmptyState: {
      alignItems: "center" as const, gap: 10,
      paddingHorizontal: 16, paddingVertical: 20,
    },
    newsEmptyText: { fontSize: 13, textAlign: "center" as const, lineHeight: 19 },
    newsShowMore: {
      borderTopWidth: StyleSheet.hairlineWidth,
      paddingVertical: 14,
      alignItems: "center",
    },
    newsShowMoreText: { fontSize: 12, fontFamily: "DMSans_600SemiBold" },

    // News summary modal — new design
    nsTickerBadge: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2 },
    nsTickerText: { fontSize: 10, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.3 },
    nsPublisher: { fontSize: 10 },
    nsDivider: { height: StyleSheet.hairlineWidth, marginVertical: 14 },

    // Choice screen
    nsHeroBtn: { borderRadius: 14, borderWidth: 1, overflow: "hidden" },
    nsShimmerLine: { height: 2, backgroundColor: "rgba(168,85,247,0.7)" },
    nsHeroIcon: {
      width: 52, height: 52, borderRadius: 14, borderWidth: 1,
      alignItems: "center", justifyContent: "center",
    },
    nsHeroTitle: { fontSize: 16, fontFamily: "DMSans_800ExtraBold", color: "#c084fc" },
    nsHeroSub: { fontSize: 12, marginTop: 2 },
    nsPremiumBadge: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 7, paddingVertical: 2, alignSelf: "flex-start" },
    nsPremiumText: { fontSize: 9, fontFamily: "DMSans_800ExtraBold", color: "#c084fc", letterSpacing: 0.3 },
    nsSecondaryBtn: {
      flexDirection: "row", alignItems: "center", gap: 12,
      borderRadius: 14, borderWidth: 1, padding: 12,
    },
    nsSecondaryIcon: {
      width: 42, height: 42, borderRadius: 10, borderWidth: 1,
      alignItems: "center", justifyContent: "center",
    },
    nsSecondaryTitle: { fontSize: 14, fontFamily: "DMSans_700Bold" },
    nsSecondarySub: { fontSize: 11, marginTop: 2 },

    // Loading state
    nsLoadingContainer: { alignItems: "center", gap: 10, paddingVertical: 16 },
    nsLoadingIcon: {
      width: 60, height: 60, borderRadius: 18, borderWidth: 1,
      alignItems: "center", justifyContent: "center", marginBottom: 4,
    },
    nsLoadingTitle: { fontSize: 14, fontFamily: "DMSans_700Bold" },
    nsLoadingSub: { fontSize: 12, marginBottom: 8 },
    nsSkeletonLine: {
      height: 10, borderRadius: 6, backgroundColor: "rgba(168,85,247,0.1)",
      marginVertical: 4, alignSelf: "flex-start",
    },

    // Summary display
    nsSummaryCard: { borderRadius: 14, borderWidth: 1, overflow: "hidden" },
    nsSummaryShimmer: { height: 2, backgroundColor: "rgba(168,85,247,0.7)" },
    nsSummaryHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 14 },
    nsSummaryIconBox: {
      width: 38, height: 38, borderRadius: 11, borderWidth: 1,
      alignItems: "center", justifyContent: "center",
    },
    nsSummaryTitle: { fontSize: 11, fontFamily: "DMSans_800ExtraBold", letterSpacing: 1.4, color: "#c084fc", textTransform: "uppercase" },
    nsSummarySub: { fontSize: 9, marginTop: 1 },
    nsParagraphRow: { flexDirection: "row", gap: 10, alignItems: "stretch" },
    nsAccentBar: { width: 2, borderRadius: 2, backgroundColor: "rgba(168,85,247,0.6)" },
    nsSummaryPara: { flex: 1, fontSize: 14, lineHeight: 24 },
    nsSummaryFooter: { marginTop: 14, paddingTop: 12, borderTopWidth: 1, gap: 8 },
    nsDisclaimer: { fontSize: 10, textAlign: "center" },

    newsSummaryBtn: {
      flex: 1, alignItems: "center", justifyContent: "center",
      borderWidth: 1, borderRadius: 10, paddingVertical: 10,
    },
    newsSummaryBtnText: { fontSize: 12, fontFamily: "DMSans_600SemiBold" },

    // News tabs
    newsTabs: {
      flexDirection: "row", borderRadius: 10, padding: 3, gap: 4, alignSelf: "stretch",
    },
    newsTabBtn: {
      flex: 1, borderRadius: 8, paddingVertical: 7, alignItems: "center",
      borderWidth: 1, borderColor: "transparent",
    },
    newsTabText: { fontSize: 12, fontFamily: "DMSans_700Bold" },

    // Notification cards
    card: {
      backgroundColor: c.card,
      borderWidth: 1, borderColor: c.border,
      borderRadius: 16, padding: 14, marginBottom: 8,
    },
    cardUnread: {
      borderColor: c.accentLight + "50",
      backgroundColor: c.accentLight + "06",
    },
    cardRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
    cardIconBox: {
      width: 38, height: 38, borderRadius: 11,
      alignItems: "center", justifyContent: "center",
      flexShrink: 0, marginTop: 1,
    },
    cardBody: { flex: 1 },
    cardTitle: { color: c.textSub, fontFamily: "DMSans_600SemiBold", fontSize: 14, marginBottom: 4, lineHeight: 20 },
    cardMessage: { color: c.textMuted, fontSize: 13, lineHeight: 19 },
    cardDate: { color: c.textDim, fontSize: 10, marginTop: 7, letterSpacing: 0.2 },
    unreadDot: {
      width: 9, height: 9, borderRadius: 5,
      backgroundColor: c.accentLight, marginTop: 5, flexShrink: 0,
      shadowColor: c.accentLight, shadowOpacity: 0.8, shadowRadius: 4, shadowOffset: { width: 0, height: 0 },
    },

    // Empty state
    empty: { alignItems: "center", paddingTop: 56, paddingHorizontal: 32 },
    emptyText: { color: c.textMuted, fontSize: 17, fontFamily: "DMSans_700Bold", letterSpacing: -0.3, marginTop: 16 },
    emptySubtext: { color: c.textDim, fontSize: 13, textAlign: "center", marginTop: 8, lineHeight: 20 },

    // Alert modal
    modalOverlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.65)", justifyContent: "flex-end" },
    modalCard: {
      borderTopLeftRadius: 24, borderTopRightRadius: 24,
      borderWidth: 1, borderBottomWidth: 0,
      padding: 22, paddingTop: 14,
      minHeight: "55%",
    },
    modalHandle: { width: 36, height: 4, borderRadius: 2, backgroundColor: c.borderStrong, alignSelf: "center", marginBottom: 18 },
    modalHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 16 },
    modalTitle: { fontSize: 15, fontFamily: "DMSans_700Bold", flex: 1, letterSpacing: -0.2 },
  });
}
