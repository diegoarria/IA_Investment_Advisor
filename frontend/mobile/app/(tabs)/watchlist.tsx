import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  View, Text, TextInput, TouchableOpacity,
  StyleSheet, ActivityIndicator, ScrollView, Alert, Modal,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { router, useLocalSearchParams } from "expo-router";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { useWatchlistStore } from "../../src/lib/watchlistStore";
import { useSubscriptionStore, hasPremiumAccess } from "../../src/lib/subscriptionStore";
import { usePortfolioStore } from "../../src/lib/portfolioStore";
import { useFxRate } from "../../src/lib/useFxRate";
import { marketApi, watchlistExtApi, priceAlertsApi } from "../../src/lib/api";
import type { QuoteDetail } from "../../src/lib/quoteDetailsFormat";
import { fmtVolume, fmtMarketCap, fmtEarningsDate, fmtPE } from "../../src/lib/quoteDetailsFormat";
import { posthog } from "../../src/config/posthog";
import StockAvatar from "../../src/components/StockAvatar";
import PaywallModal from "../../src/components/PaywallModal";
import MobileEarningsCalendar from "../../src/components/MobileEarningsCalendar";

const FREE_LIMIT = 25;

interface ExtPrice {
  ticker: string;
  name: string;
  price: number | null;
  prev_close: number | null;
  change: number;
  change_pct: number;
  currency: string;
  market_state: string;
  pre_market_price: number | null;
  pre_market_change_pct: number | null;
  post_market_price: number | null;
  post_market_change_pct: number | null;
}

interface SearchResult {
  ticker: string;
  name: string;
}

const CURRENCY_SYM: Record<string, string> = {
  USD: "$", MXN: "$", ARS: "$", CLP: "$", COP: "$", CAD: "$",
  EUR: "€", GBP: "£", BRL: "R$", JPY: "¥", CHF: "Fr",
};

function fmtPrice(price: number | null, currency = "USD"): string {
  if (price === null || price === undefined) return "—";
  const sym = CURRENCY_SYM[currency] ?? "$";
  return `${sym}${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(pct: number | null): string {
  if (pct === null || pct === undefined) return "—";
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

// A converted price in a currency with a large USD→X rate (MXN, JPY, ARS…)
// can render far wider than the fixed-width right column was sized for —
// shrink the font via adjustsFontSizeToFit instead of letting RN's Text
// clip/wrap it. See the price Text nodes below.
const PRICE_MIN_FONT_SCALE = 0.55;

// Status pills — deliberately fixed colors in both themes (same convention
// as up/down percentage colors elsewhere): a live/pre/post/closed market
// badge should read the same regardless of light or dark mode.
function MarketStateBadge({ state }: { state: string }) {
  const { t } = useTranslation();
  const s = (state || "").toUpperCase();
  if (s === "REGULAR") {
    return (
      <View style={[badge.wrap, { backgroundColor: "rgba(34,197,94,0.12)" }]}>
        <View style={badge.dot} />
        <Text style={[badge.text, { color: "#00d47e" }]}>{t("watchlist.marketState.live")}</Text>
      </View>
    );
  }
  if (s === "PRE" || s === "PREPRE") {
    return (
      <View style={[badge.wrap, { backgroundColor: "rgba(245,158,11,0.12)" }]}>
        <Text style={[badge.text, { color: "#f59e0b" }]}>{t("watchlist.marketState.preMkt")}</Text>
      </View>
    );
  }
  if (s === "POST" || s === "POSTPOST") {
    return (
      <View style={[badge.wrap, { backgroundColor: "rgba(99,102,241,0.12)" }]}>
        <Text style={[badge.text, { color: "#818cf8" }]}>{t("watchlist.marketState.postMkt")}</Text>
      </View>
    );
  }
  return (
    <View style={[badge.wrap, { backgroundColor: "rgba(148,163,184,0.08)" }]}>
      <Text style={[badge.text, { color: "#64748b" }]}>{t("watchlist.marketState.closed")}</Text>
    </View>
  );
}

const badge = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#00d47e" },
  text: { fontSize: 10, fontFamily: "DMSans_700Bold", letterSpacing: 0.2 },
});

// ─── Watchlist Row ────────────────────────────────────────────────────────────

interface RowProps {
  item: { ticker: string; name: string };
  index: number;
  itemCount: number;
  prices: Record<string, ExtPrice>;
  quoteDetails: Record<string, QuoteDetail>;
  fxRate: number;
  displayCurrency: string;
  editMode: boolean;
  advanced?: boolean;
  onRemove: (ticker: string) => void;
  onMoveUp: (index: number) => void;
  onMoveDown: (index: number) => void;
  onAlert: (ticker: string, currentPrice: number | null) => void;
  hasAlert?: boolean;
  colors: Colors;
}

function WatchlistRow({ item, index, itemCount, prices, quoteDetails, fxRate, displayCurrency, editMode, advanced, onRemove, onMoveUp, onMoveDown, onAlert, hasAlert, colors }: RowProps) {
  const { t, i18n } = useTranslation();
  const qd = quoteDetails[item.ticker] as QuoteDetail | undefined;
  const p = prices[item.ticker] as ExtPrice | undefined;
  const conv = (price: number | null | undefined) => price == null ? null : price * fxRate;
  const dayUp  = (p?.change_pct ?? 0) >= 0;
  const dayCol = dayUp ? "#00d47e" : "#ff5c5c";
  const ms = (p?.market_state ?? "").toUpperCase();
  const showPre  = (ms === "PRE"  || ms === "PREPRE")  && !!p?.pre_market_price;
  // "CLOSED" is Yahoo's real marketState once the post-market session
  // itself ends (~8pm ET) — the AH move from that just-finished session is
  // still the relevant number to show until pre-market opens again, not
  // nothing (Diego: "no veo los porcentajes del AH" while the ticker bar
  // read CLOSED, confirmed live).
  const showPost = (ms === "POST" || ms === "POSTPOST" || ms === "CLOSED") && !!p?.post_market_price;
  // In advanced mode, also show pre/post even during regular hours if data is available
  const showPreAdv  = advanced && !showPre  && !showPost && !!p?.pre_market_price;
  const showPostAdv = advanced && !showPre  && !showPost && !showPreAdv && !!p?.post_market_price;

  const primaryPrice = conv(showPre ? p!.pre_market_price : showPost ? p!.post_market_price : p?.price ?? null);
  const primaryPct   = showPre ? p!.pre_market_change_pct : showPost ? p!.post_market_change_pct : p?.change_pct ?? null;
  const primaryColor    = showPre ? "#f59e0b" : showPost ? "#818cf8" : colors.text;
  const primaryPctColor = showPre ? "#f59e0b" : showPost ? "#818cf8" : dayCol;

  return (
    <View style={[rw.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
    <View style={rw.row}>
      {editMode ? (
        <View style={rw.reorderCol}>
          <TouchableOpacity
            onPress={() => onMoveUp(index)}
            disabled={index === 0}
            style={[rw.arrowBtn, { opacity: index === 0 ? 0.2 : 1 }]}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          >
            <Ionicons name="chevron-up" size={18} color={colors.textMuted} />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => onMoveDown(index)}
            disabled={index === itemCount - 1}
            style={[rw.arrowBtn, { opacity: index === itemCount - 1 ? 0.2 : 1 }]}
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
          >
            <Ionicons name="chevron-down" size={18} color={colors.textMuted} />
          </TouchableOpacity>
        </View>
      ) : null}

      <TouchableOpacity
        style={rw.inner}
        onPress={() => router.push(`/stock/${item.ticker}` as any)}
        activeOpacity={0.6}
      >
        <StockAvatar ticker={item.ticker} size={44} />

        <View style={{ flex: 1, marginLeft: 12 }}>
          <View style={rw.tickerRow}>
            <Text style={[rw.ticker, { color: colors.text }]}>{item.ticker}</Text>
            {p && <MarketStateBadge state={p.market_state} />}
          </View>
          <Text style={[rw.name, { color: colors.textMuted }]} numberOfLines={1}>
            {p?.name ?? item.name}
          </Text>
          {(showPre || showPost) && p?.change_pct != null && (
            <View style={rw.dayChangeRow}>
              <Ionicons name={dayUp ? "caret-up" : "caret-down"} size={9} color={dayCol} />
              <Text style={[rw.dayChangeText, { color: dayCol }]}>
                {fmtPct(p.change_pct)} {t("watchlist.row.vsPrevClose")}
              </Text>
            </View>
          )}
        </View>

        <View style={rw.rightCol}>
          <Text
            style={[rw.price, { color: primaryColor, fontVariant: ["tabular-nums"] }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={PRICE_MIN_FONT_SCALE}
          >
            {primaryPrice != null ? fmtPrice(primaryPrice, displayCurrency) : "—"}
          </Text>
          {primaryPct != null && (
            <View style={[rw.pctRow, { backgroundColor: primaryPctColor + "1f" }]}>
              <Ionicons
                name={(primaryPct ?? 0) >= 0 ? "caret-up" : "caret-down"}
                size={9}
                color={primaryPctColor}
              />
              <Text style={[rw.changePct, { color: primaryPctColor, fontVariant: ["tabular-nums"] }]}>
                {fmtPct(primaryPct)}
              </Text>
            </View>
          )}
          {(showPre || showPost) && p?.price != null && (
            <Text style={[rw.closeLabel, { color: colors.textMuted }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={PRICE_MIN_FONT_SCALE}>
              {showPre ? t("watchlist.row.regShort") : t("watchlist.row.close")} {fmtPrice(conv(p.price), displayCurrency)}
            </Text>
          )}
          {showPreAdv && p?.pre_market_price != null && (
            <Text style={[rw.closeLabel, { color: "#f59e0b" }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={PRICE_MIN_FONT_SCALE}>
              {t("watchlist.row.prePrefix")} {fmtPrice(conv(p.pre_market_price), displayCurrency)}{p?.pre_market_change_pct != null ? ` (${fmtPct(p.pre_market_change_pct)})` : ""}
            </Text>
          )}
          {showPostAdv && p?.post_market_price != null && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3 }}>
              <View style={{ width: 15, height: 15, borderRadius: 7.5, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(125,211,252,0.16)" }}>
                <Ionicons name="moon" size={8} color="#7dd3fc" />
              </View>
              {p?.post_market_change_pct != null && (
                <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: p.post_market_change_pct >= 0 ? "#00d47e" : "#ff5c5c", fontVariant: ["tabular-nums"] }}>
                  {p.post_market_change_pct >= 0 ? "+" : ""}{p.post_market_change_pct.toFixed(2)}%
                </Text>
              )}
            </View>
          )}
        </View>
      </TouchableOpacity>

      {!editMode && (
        <View style={{ alignItems: "center", justifyContent: "center", gap: 10, paddingRight: 10, paddingLeft: 2 }}>
          <TouchableOpacity
            onPress={() => onAlert(item.ticker, prices[item.ticker]?.price ?? null)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            
          >
            <Ionicons
              name={hasAlert ? "notifications" : "notifications-outline"}
              size={16}
              color={hasAlert ? "#00d47e" : colors.textDim}
            />
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => onRemove(item.ticker)}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            
          >
            <Ionicons name="close-outline" size={17} color={colors.textDim} />
          </TouchableOpacity>
        </View>
      )}
    </View>

    {/* Paridad Web (AdvancedStockTable.tsx): volumen, market cap, P/E y
        fecha de earnings — siempre visibles en Web (showVol/showCap/
        showPE/showEarnings hardcodeados a `true`), antes ausentes por
        completo en mobile. Atados a `advanced` igual que el resto de
        este row (pre/post-market), no al modo "básico". El rango 52
        semanas de Web (show52W) se omitió aquí a propósito, 2026-12-30:
        Diego decidió que se veía mal en una tarjeta de este ancho. */}
    {advanced && !editMode && (
      <View style={[rw.metricsRow, { borderTopColor: colors.border }]}>
        <View style={rw.metricItem}>
          <Text style={[rw.metricLabel, { color: colors.textMuted }]}>{t("watchlist.row.metrics.volume")}</Text>
          <Text style={[rw.metricValue, { color: colors.textSub }]}>{fmtVolume(qd?.volume)}</Text>
        </View>
        <View style={rw.metricItem}>
          <Text style={[rw.metricLabel, { color: colors.textMuted }]}>{t("watchlist.row.metrics.marketCap")}</Text>
          <Text style={[rw.metricValue, { color: colors.textSub }]}>{fmtMarketCap(qd?.marketCap)}</Text>
        </View>
        <View style={rw.metricItem}>
          <Text style={[rw.metricLabel, { color: colors.textMuted }]}>{t("watchlist.row.metrics.pe")}</Text>
          <Text style={[rw.metricValue, { color: colors.textSub }]}>{fmtPE(qd?.pe)}</Text>
        </View>
        <View style={rw.metricItem}>
          <Text style={[rw.metricLabel, { color: colors.textMuted }]}>{t("watchlist.row.metrics.earnings")}</Text>
          <Text style={[rw.metricValue, { color: colors.textSub }]}>{fmtEarningsDate(qd?.earningsDate, i18n.language === "en" ? "en" : "es")}</Text>
        </View>
      </View>
    )}
    </View>
  );
}

const rw = StyleSheet.create({
  card: {
    borderWidth: 1, borderRadius: 20, overflow: "hidden",
    shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 2,
  },
  row: { flexDirection: "row", alignItems: "center", minHeight: 80, paddingLeft: 14 },
  metricsRow: { flexDirection: "row", flexWrap: "wrap", gap: 14, paddingHorizontal: 14, paddingBottom: 12, paddingTop: 2, borderTopWidth: StyleSheet.hairlineWidth },
  metricItem: { minWidth: 70 },
  metricLabel: { fontSize: 9, fontFamily: "DMSans_700Bold", textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 1 },
  metricValue: { fontSize: 12, fontFamily: "DMSans_700Bold", fontVariant: ["tabular-nums"] },
  reorderCol: { width: 32, alignItems: "center", justifyContent: "center", gap: 0 },
  arrowBtn: { paddingVertical: 4, paddingHorizontal: 4 },
  inner: { flex: 1, flexDirection: "row", alignItems: "center", paddingRight: 8, paddingVertical: 12 },
  tickerRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 2 },
  ticker: { fontSize: 16, fontFamily: "DMSans_700Bold", letterSpacing: -0.1 },
  name: { fontSize: 12, marginBottom: 1 },
  dayChangeRow: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: 2 },
  dayChangeText: { fontSize: 10, fontFamily: "DMSans_600SemiBold" },
  rightCol: { alignItems: "flex-end", gap: 2, marginLeft: 8 },
  price: { fontSize: 16, fontFamily: "DMSans_700Bold", letterSpacing: -0.2 },
  pctRow: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  changePct: { fontSize: 12.5, fontFamily: "DMSans_700Bold" },
  closeLabel: { fontSize: 10, marginTop: 1 },
});

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function WatchlistScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const { macroEventId } = useLocalSearchParams<{ macroEventId?: string }>();
  const { items, add, remove, has, reorder, hasHydrated, hasLoadedFromServer } = useWatchlistStore();
  // Diego, 2026-10-14: don't trust items.length===0 as "really empty" until
  // local storage has rehydrated AND the first server read has resolved —
  // otherwise a cold start briefly shows the empty card for a watchlist
  // that's simply still loading. See watchlistStore.ts's hasHydrated/
  // hasLoadedFromServer comment.
  const watchlistReady = hasHydrated && hasLoadedFromServer;
  const subStore = useSubscriptionStore();
  const isPremium = hasPremiumAccess(subStore);
  const { positions, portfolioCurrency } = usePortfolioStore();
  const fxRate = useFxRate(portfolioCurrency);

  const [prices, setPrices]               = useState<Record<string, ExtPrice>>({});
  const [pricesLoading, setPricesLoading] = useState(false);
  // Paridad Web (AdvancedStockTable.tsx): volumen, market cap, P/E y
  // fecha de earnings — snapshot cacheado aparte de `prices` (que viene de
  // watchlistExtApi.batchPrices, un endpoint más liviano sin estos campos).
  // Nunca bloquea el render del precio si falla/tarda.
  const [quoteDetails, setQuoteDetails] = useState<Record<string, QuoteDetail>>({});
  const [query, setQuery]                 = useState("");
  const [suggestions, setSuggestions]     = useState<SearchResult[]>([]);
  const [searching, setSearching]         = useState(false);
  const [addingTicker, setAddingTicker]   = useState<string | null>(null);
  const [paywallOpen, setPaywallOpen]     = useState(false);
  const [secondsLeft, setSecondsLeft]     = useState(60);
  const [editMode, setEditMode]           = useState(false);
  const [sortMode, setSortMode]           = useState<"default" | "gainers" | "losers">("default");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshRef  = useRef<ReturnType<typeof setInterval> | null>(null);

  // Default is "advanced" for everyone — never start on the simplified view.
  const [viewMode, setViewMode] = useState<"basic" | "advanced">("advanced");

  type PriceAlert = { ticker: string; target_price: number; condition: string };
  const [alerts, setAlerts]                 = useState<Record<string, PriceAlert>>({});
  const [alertModal, setAlertModal]         = useState<{ ticker: string; currentPrice: number | null } | null>(null);
  const [alertPrice, setAlertPrice]         = useState("");
  const [alertCondition, setAlertCondition] = useState<"above" | "below">("below");
  const [savingAlert, setSavingAlert]       = useState(false);

  useEffect(() => {
    priceAlertsApi.list().then((r: any) => {
      const map: Record<string, PriceAlert> = {};
      for (const a of r.data ?? []) map[a.ticker] = a;
      setAlerts(map);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    import("../../src/lib/api").then(({ syncApi }) => {
      syncApi.getAll().then((res: any) => {
        const mode = res.data?.watchlist_view_mode;
        if (mode === "basic" || mode === "advanced") setViewMode(mode);
      }).catch(() => {});
    });
  }, []);

  const toggleViewMode = () => {
    const next: "basic" | "advanced" = viewMode === "basic" ? "advanced" : "basic";
    setViewMode(next);
    import("../../src/lib/api").then(({ syncApi }) => syncApi.pushWatchlistViewMode(next).catch(() => {}));
  };

  const openAlertModal = (ticker: string, currentPrice: number | null) => {
    const existing = alerts[ticker];
    setAlertPrice(existing ? String(existing.target_price) : "");
    setAlertCondition(existing?.condition === "above" ? "above" : "below");
    setAlertModal({ ticker, currentPrice });
  };

  const saveAlert = async () => {
    if (!alertModal || !alertPrice || isNaN(Number(alertPrice))) return;
    setSavingAlert(true);
    try {
      const res = await priceAlertsApi.create(alertModal.ticker, Number(alertPrice), alertCondition);
      posthog.capture("price_alert_created", { ticker: alertModal.ticker, condition: alertCondition, target_price: Number(alertPrice) });
      setAlerts((prev) => ({ ...prev, [alertModal.ticker]: res.data }));
      setAlertModal(null);
    } catch {
      // Used to swallow the failure and just stop spinning — indistinguishable
      // from the UI freezing, with the modal staying open unexplained.
      Alert.alert(t("common.error"), t("watchlist.alerts.saveError", "No se pudo guardar la alerta. Intenta de nuevo."));
    }
    finally { setSavingAlert(false); }
  };

  const deleteAlert = async (ticker: string) => {
    try {
      await priceAlertsApi.remove(ticker);
    } catch {
      // Used to discard the outcome and remove it locally regardless — if the
      // DELETE actually failed server-side, the alert is still live there and
      // fires later with no context, since the UI already said it was gone.
      Alert.alert(t("common.error"), t("watchlist.alerts.deleteError", "No se pudo eliminar la alerta. Intenta de nuevo."));
      return;
    }
    setAlerts((prev) => { const n = { ...prev }; delete n[ticker]; return n; });
    setAlertModal(null);
  };

  const loadPrices = useCallback(async (silent = false) => {
    if (items.length === 0) return;
    if (!silent) setPricesLoading(true);
    try {
      const res = await watchlistExtApi.batchPrices(items.map((i) => i.ticker));
      setPrices(res.data as Record<string, ExtPrice>);
    } catch {}
    if (!silent) setPricesLoading(false);
  }, [items.length]);

  useEffect(() => { loadPrices(); }, [items.length]);

  // Volumen/cap/P-E/earnings/52W cambian poco dentro de una sesión — se
  // piden una vez por cambio del set de tickers, no en el polling de 60s
  // de `prices` (ese sí necesita refrescar seguido por el precio en vivo).
  useEffect(() => {
    if (items.length === 0) { setQuoteDetails({}); return; }
    let cancelled = false;
    marketApi.getQuoteDetails(items.map((i) => i.ticker))
      .then((res) => { if (!cancelled) setQuoteDetails(res.data ?? {}); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [items.length]);

  useEffect(() => {
    setSecondsLeft(60);
    if (refreshRef.current) clearInterval(refreshRef.current);
    refreshRef.current = setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) { loadPrices(true); return 60; }
        return s - 1;
      });
    }, 1000);
    return () => { if (refreshRef.current) clearInterval(refreshRef.current); };
  }, [loadPrices]);

  const handleSearch = (text: string) => {
    setQuery(text);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (text.trim().length < 1) { setSuggestions([]); return; }
    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await marketApi.searchTickers(text.trim());
        setSuggestions((res.data.results || []).slice(0, 6));
      } catch {}
      setSearching(false);
    }, 300);
  };

  const handleAdd = async (ticker: string, name: string) => {
    if (has(ticker)) {
      Alert.alert(t("watchlist.alerts.alreadyAdded.title"), t("watchlist.alerts.alreadyAdded.message", { ticker }));
      setQuery(""); setSuggestions([]);
      return;
    }
    if (!isPremium && items.length >= FREE_LIMIT) { setPaywallOpen(true); return; }
    setAddingTicker(ticker);
    add(ticker, name);
    posthog.capture("watchlist_stock_added", { ticker, watchlist_size: items.length + 1 });
    setQuery(""); setSuggestions([]);
    setAddingTicker(null);
    setTimeout(() => loadPrices(true), 400);
  };

  const handleMoveUp   = (index: number) => { if (index > 0) reorder(index, index - 1); };
  const handleMoveDown = (index: number) => { if (index < items.length - 1) reorder(index, index + 1); };

  const sortedItems = React.useMemo(() => {
    if (sortMode === "default") return items;
    return [...items].sort((a, b) => {
      const pctA = prices[a.ticker]?.change_pct ?? 0;
      const pctB = prices[b.ticker]?.change_pct ?? 0;
      return sortMode === "gainers" ? pctB - pctA : pctA - pctB;
    });
  }, [items, sortMode, prices]);

  // Pagination — same as web: max 20 per page. Sorting applies to the whole
  // list first, then the page slices it; reorder indices stay global.
  const PAGE_SIZE = 20;
  const [page, setPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(sortedItems.length / PAGE_SIZE));
  useEffect(() => { if (page > pageCount - 1) setPage(pageCount - 1); }, [page, pageCount]);
  const pageStart = page * PAGE_SIZE;
  const pagedItems = sortedItems.slice(pageStart, pageStart + PAGE_SIZE);

  const summary = React.useMemo(() => {
    const vals = items.map((i) => prices[i.ticker]?.change_pct).filter((v): v is number => typeof v === "number");
    if (vals.length === 0) return null;
    const up = vals.filter((v) => v >= 0).length;
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    return { up, down: vals.length - up, avg };
  }, [items, prices]);

  const freePct  = Math.min((items.length / FREE_LIMIT) * 100, 100);
  const freeFull = !isPremium && items.length >= FREE_LIMIT;

  return (
    <View style={[s.container, { backgroundColor: colors.bg }]}>

      {/* Watchlist content */}
      <ScrollView
          contentContainerStyle={s.scroll}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Search */}
          <View style={[s.searchWrap, { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1 }]}>
            <Ionicons name="search-outline" size={16} color={colors.textMuted} />
            <TextInput
              style={[s.searchInput, { color: colors.text }]}
              placeholder={t("watchlist.search.placeholder")}
              placeholderTextColor={colors.textDim}
              value={query}
              onChangeText={handleSearch}
              autoCapitalize="characters"
              autoCorrect={false}
            />
            {searching && <ActivityIndicator size="small" color="#00d47e" />}
            {query.length > 0 && !searching && (
              <TouchableOpacity onPress={() => { setQuery(""); setSuggestions([]); }}>
                <Ionicons name="close-circle" size={16} color={colors.textMuted} />
              </TouchableOpacity>
            )}
          </View>

          {/* Suggestions */}
          {suggestions.length > 0 && (
            <View style={[s.suggestionsCard, { backgroundColor: colors.card }]}>
              {suggestions.map((sg) => (
                <TouchableOpacity
                  key={sg.ticker}
                  style={[s.suggRow, { borderTopColor: colors.border }]}
                  onPress={() => handleAdd(sg.ticker, sg.name)}
                  disabled={addingTicker === sg.ticker}
                >
                  <StockAvatar ticker={sg.ticker} size={32} />
                  <View style={{ flex: 1, marginLeft: 10 }}>
                    <Text style={s.suggTicker}>{sg.ticker}</Text>
                    <Text style={[s.suggName, { color: colors.textMuted }]}>{sg.name}</Text>
                  </View>
                  {has(sg.ticker) ? (
                    <Ionicons name="checkmark-circle" size={18} color="#00d47e" />
                  ) : addingTicker === sg.ticker ? (
                    <ActivityIndicator size="small" color="#00d47e" />
                  ) : (
                    <Ionicons name="add-circle-outline" size={18} color="#00d47e" />
                  )}
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* Free tier bar */}
          {!isPremium && (
            <View style={[s.tierBar, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.tierTop}>
                <Text style={[s.tierLabel, { color: colors.textMuted }]}>{t("watchlist.tier.label", { count: items.length, limit: FREE_LIMIT })}</Text>
                {freeFull && (
                  <TouchableOpacity onPress={() => setPaywallOpen(true)}>
                    <Text style={s.tierUpgrade}>{t("watchlist.tier.upgrade")}</Text>
                  </TouchableOpacity>
                )}
              </View>
              <View style={[s.tierTrack, { backgroundColor: colors.border }]}>
                <View style={[s.tierFill, { width: `${freePct}%` as never, backgroundColor: freePct >= 80 ? "#f59e0b" : "#00d47e" }]} />
              </View>
            </View>
          )}

          {/* Empty state — only once hydration + first server read have
              actually resolved, never just because items is momentarily [] */}
          {items.length === 0 && watchlistReady && (
            <View style={[s.emptyCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={s.emptyIcon}>
                <Ionicons name="eye-outline" size={26} color="#00d47e" />
              </View>
              <Text style={[s.emptyTitle, { color: colors.text }]}>{t("watchlist.empty.title")}</Text>
              <Text style={[s.emptySub, { color: colors.textMuted }]}>
                {t("watchlist.empty.subtitle")}
              </Text>
            </View>
          )}
          {items.length === 0 && !watchlistReady && (
            <View style={{ paddingVertical: 40, alignItems: "center" }}>
              <ActivityIndicator size="small" color="#00d47e" />
            </View>
          )}

          {/* Summary */}
          {items.length > 0 && summary && (
            <View style={[s.heroCard, { backgroundColor: colors.card, borderColor: summary.avg >= 0 ? "rgba(0,212,126,0.28)" : "rgba(255,92,92,0.28)" }]}>
              <View style={[s.heroGlow, { backgroundColor: summary.avg >= 0 ? "rgba(0,212,126,0.10)" : "rgba(255,92,92,0.10)" }]} />
              <Text style={[s.heroLabel, { color: colors.textMuted }]}>{t("watchlist.summary.today", "TU WATCHLIST HOY")}</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Ionicons name={summary.avg >= 0 ? "trending-up" : "trending-down"} size={24} color={summary.avg >= 0 ? "#00d47e" : "#ff5c5c"} />
                <Text style={[s.heroValue, { color: summary.avg >= 0 ? "#00d47e" : "#ff5c5c" }]}>{fmtPct(summary.avg)}</Text>
                <Text style={{ fontSize: 11, color: colors.textMuted, marginTop: 8 }}>{t("watchlist.summary.avg", "promedio")}</Text>
              </View>
              <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
                <View style={[s.heroChip, { backgroundColor: "rgba(0,212,126,0.12)" }]}>
                  <Ionicons name="caret-up" size={10} color="#00d47e" />
                  <Text style={[s.heroChipText, { color: "#00d47e" }]}>{summary.up} {t("watchlist.summary.up", "suben")}</Text>
                </View>
                <View style={[s.heroChip, { backgroundColor: "rgba(255,92,92,0.12)" }]}>
                  <Ionicons name="caret-down" size={10} color="#ff5c5c" />
                  <Text style={[s.heroChipText, { color: "#ff5c5c" }]}>{summary.down} {t("watchlist.summary.down", "bajan")}</Text>
                </View>
                <View style={[s.heroChip, { backgroundColor: colors.bgRaised }]}>
                  <Text style={[s.heroChipText, { color: colors.textMuted }]}>{items.length} {t("watchlist.summary.stocks", "acciones")}</Text>
                </View>
              </View>
            </View>
          )}

          {/* Watchlist */}
          {items.length > 0 && (
            <View style={{ gap: 10 }}>
              <View style={s.listHeader}>
                <Text style={[s.listHeaderText, { color: colors.text }]}>{t("watchlist.tabs.watchlist")}</Text>
                <View style={{ marginLeft: "auto" }}>
                  {pricesLoading
                    ? <ActivityIndicator size="small" color="#00d47e" />
                    : (
                      <TouchableOpacity
                        style={[s.refreshPill, { backgroundColor: colors.card, borderColor: colors.border }]}
                        onPress={() => { loadPrices(); setSecondsLeft(60); }}
                      >
                        <View style={s.liveDot} />
                        <Ionicons name="refresh-outline" size={12} color={colors.textDim} />
                        <Text style={[s.counterText, { color: colors.textDim }]}>{secondsLeft}s</Text>
                      </TouchableOpacity>
                    )
                  }
                </View>
              </View>

              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingRight: 8 }}>
                {items.length > 1 && !editMode && (
                  <>
                    <TouchableOpacity
                      onPress={() => setSortMode((v) => v === "gainers" ? "default" : "gainers")}
                      style={[s.sortBtn, { borderColor: colors.border, backgroundColor: colors.card }, sortMode === "gainers" && { backgroundColor: "#00d47e22", borderColor: "#00d47e" }]}
                    >
                      <Ionicons name="arrow-up" size={11} color={sortMode === "gainers" ? "#00d47e" : colors.textDim} />
                      <Text style={[s.sortBtnText, { color: sortMode === "gainers" ? "#00d47e" : colors.textDim }]}>{t("watchlist.sort.gainers")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setSortMode((v) => v === "losers" ? "default" : "losers")}
                      style={[s.sortBtn, { borderColor: colors.border, backgroundColor: colors.card }, sortMode === "losers" && { backgroundColor: "#ff5c5c22", borderColor: "#ff5c5c" }]}
                    >
                      <Ionicons name="arrow-down" size={11} color={sortMode === "losers" ? "#ff5c5c" : colors.textDim} />
                      <Text style={[s.sortBtnText, { color: sortMode === "losers" ? "#ff5c5c" : colors.textDim }]}>{t("watchlist.sort.losers")}</Text>
                    </TouchableOpacity>
                  </>
                )}
                {items.length > 1 && sortMode === "default" && (
                  <TouchableOpacity
                    onPress={() => setEditMode((v) => !v)}
                    style={[s.sortBtn, { backgroundColor: editMode ? "rgba(0,212,126,0.12)" : colors.card, borderColor: editMode ? "#00d47e" : colors.border }]}
                  >
                    <Ionicons name={editMode ? "checkmark" : "reorder-three-outline"} size={13} color={editMode ? "#00d47e" : colors.textDim} />
                    <Text style={[s.sortBtnText, { color: editMode ? "#00d47e" : colors.textDim }]}>
                      {editMode ? t("watchlist.edit.done") : t("watchlist.edit.reorder")}
                    </Text>
                  </TouchableOpacity>
                )}
                {!editMode && (
                  <TouchableOpacity
                    onPress={toggleViewMode}
                    style={[s.sortBtn, { borderColor: colors.border, backgroundColor: colors.card }, viewMode === "advanced" && { backgroundColor: "rgba(99,102,241,0.12)", borderColor: "#6366f1" }]}
                  >
                    <Text style={[s.sortBtnText, { color: viewMode === "advanced" ? "#818cf8" : colors.textDim }]}>
                      {viewMode === "basic" ? t("watchlist.viewMode.basic") : t("watchlist.viewMode.advanced")}
                    </Text>
                  </TouchableOpacity>
                )}
              </ScrollView>

              {pagedItems.map((item, i) => (
                <WatchlistRow
                  key={item.ticker}
                  item={item}
                  index={pageStart + i}
                  itemCount={items.length}
                  prices={prices}
                  quoteDetails={quoteDetails}
                  fxRate={fxRate}
                  displayCurrency={portfolioCurrency}
                  editMode={editMode && sortMode === "default"}
                  advanced={viewMode === "advanced"}
                  onRemove={(ticker: string) => { posthog.capture("watchlist_stock_removed", { ticker, watchlist_size: items.length - 1 }); remove(ticker); }}
                  onMoveUp={handleMoveUp}
                  onMoveDown={handleMoveDown}
                  onAlert={openAlertModal}
                  hasAlert={!!alerts[item.ticker]}
                  colors={colors}
                />
              ))}

              {sortedItems.length > PAGE_SIZE && (
                <View style={s.pager}>
                  <TouchableOpacity
                    onPress={() => setPage((p) => Math.max(0, p - 1))}
                    disabled={page === 0}
                    style={[s.pageBtn, { borderColor: colors.border, opacity: page === 0 ? 0.3 : 1 }]}
                    accessibilityLabel={t("watchlist.pagination.prev")}
                  >
                    <Ionicons name="chevron-back" size={16} color={colors.text} />
                  </TouchableOpacity>
                  {Array.from({ length: pageCount }, (_, i) => (
                    <TouchableOpacity
                      key={i}
                      onPress={() => setPage(i)}
                      style={[s.pageBtn, {
                        borderColor: i === page ? "#00d47e" : colors.border,
                        backgroundColor: i === page ? "rgba(0,212,126,0.12)" : "transparent",
                      }]}
                    >
                      <Text style={[s.pageBtnText, { color: i === page ? "#00d47e" : colors.textMuted }]}>{i + 1}</Text>
                    </TouchableOpacity>
                  ))}
                  <TouchableOpacity
                    onPress={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                    disabled={page === pageCount - 1}
                    style={[s.pageBtn, { borderColor: colors.border, opacity: page === pageCount - 1 ? 0.3 : 1 }]}
                    accessibilityLabel={t("watchlist.pagination.next")}
                  >
                    <Ionicons name="chevron-forward" size={16} color={colors.text} />
                  </TouchableOpacity>
                </View>
              )}
              {sortedItems.length > PAGE_SIZE && (
                <Text style={[s.pagerInfo, { color: colors.textDim }]}>
                  {t("watchlist.pagination.showing", { from: pageStart + 1, to: Math.min(pageStart + PAGE_SIZE, sortedItems.length), total: sortedItems.length })}
                </Text>
              )}
            </View>
          )}

          {/* Earnings Calendar */}
          <MobileEarningsCalendar
            watchlistTickers={items.map((i) => i.ticker)}
            portfolioTickers={positions.map((p) => p.ticker)}
            tickerNames={Object.fromEntries(items.map((i) => [i.ticker, i.name]))}
            isPremium={isPremium}
            onUpgrade={() => setPaywallOpen(true)}
            initialEventId={typeof macroEventId === "string" ? macroEventId : undefined}
          />
        </ScrollView>

      <PaywallModal visible={paywallOpen} onClose={() => setPaywallOpen(false)} />

      {/* Price Alert Modal */}
      <Modal visible={!!alertModal} transparent animationType="fade" onRequestClose={() => setAlertModal(null)}>
        <TouchableOpacity
          style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.75)", justifyContent: "center", alignItems: "center", padding: 24 }}
          activeOpacity={1} onPress={() => setAlertModal(null)}
        >
          <TouchableOpacity activeOpacity={1} onPress={() => {}}
            style={{ width: "100%", borderRadius: 22, padding: 20, gap: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View>
                <Text style={{ fontSize: 10, fontFamily: "DMSans_700Bold", color: colors.textMuted, textTransform: "uppercase", letterSpacing: 0.5, marginBottom: 2 }}>{t("watchlist.alertModal.title")}</Text>
                <Text style={{ fontSize: 18, fontFamily: "DMSans_800ExtraBold", color: colors.text }}>{alertModal?.ticker}</Text>
              </View>
              <TouchableOpacity onPress={() => setAlertModal(null)} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Ionicons name="close" size={20} color={colors.textMuted} />
              </TouchableOpacity>
            </View>

            {alertModal?.currentPrice != null && (
              <Text style={{ fontSize: 12, color: colors.textMuted }}>
                {t("watchlist.alertModal.currentPrice")} <Text style={{ fontFamily: "DMSans_700Bold", color: colors.text }}>${alertModal.currentPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>
              </Text>
            )}

            <View style={{ flexDirection: "row", borderRadius: 14, overflow: "hidden", borderWidth: 1, borderColor: colors.border }}>
              {(["below", "above"] as const).map((c) => (
                <TouchableOpacity key={c} onPress={() => setAlertCondition(c)} activeOpacity={0.8}
                  style={{ flex: 1, paddingVertical: 10, alignItems: "center", backgroundColor: alertCondition === c ? "#00d47e" : colors.bgRaised }}>
                  <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: alertCondition === c ? "#000" : colors.textMuted }}>
                    {c === "below" ? t("watchlist.alertModal.below") : t("watchlist.alertModal.above")}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <TextInput
              placeholder={t("watchlist.alertModal.placeholder")}
              placeholderTextColor={colors.textDim}
              keyboardType="numeric"
              value={alertPrice}
              onChangeText={setAlertPrice}
              style={{ backgroundColor: colors.bgRaised, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 14, fontSize: 15, fontFamily: "DMSans_600SemiBold", color: colors.text, borderWidth: 1, borderColor: colors.border }}
            />

            <View style={{ flexDirection: "row", gap: 10 }}>
              {alertModal && alerts[alertModal.ticker] && (
                <TouchableOpacity onPress={() => deleteAlert(alertModal.ticker)} activeOpacity={0.8}
                  style={{ flex: 1, paddingVertical: 14, borderRadius: 14, alignItems: "center", borderWidth: 1, borderColor: "#ff5c5c" }}>
                  <Text style={{ fontSize: 14, fontFamily: "DMSans_700Bold", color: "#ff5c5c" }}>{t("common.delete")}</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity onPress={saveAlert} activeOpacity={0.8} disabled={savingAlert || !alertPrice}
                style={{ flex: 1, paddingVertical: 14, borderRadius: 14, alignItems: "center", backgroundColor: "#00d47e", opacity: (!alertPrice || savingAlert) ? 0.5 : 1,
                  shadowColor: "#00d47e", shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6,
                }}>
                <Text style={{ fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: "#000" }}>{savingAlert ? t("common.saving2") : t("watchlist.alertModal.save")}</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

    </View>
  );
}

const s = StyleSheet.create({
  pager:       { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, marginTop: 14, flexWrap: "wrap" },
  pageBtn:     { minWidth: 34, height: 34, paddingHorizontal: 8, borderRadius: 10, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pageBtnText: { fontSize: 12, fontFamily: "DMSans_800ExtraBold" },
  pagerInfo:   { fontSize: 11, textAlign: "center", marginTop: 8 },
  container: { flex: 1 },
  scroll: { padding: 16, gap: 12, paddingBottom: 40 },

  // Search
  searchWrap: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingHorizontal: 14, paddingVertical: 12,
    borderRadius: 18,
  },
  searchInput: { flex: 1, fontSize: 14, fontFamily: "DMSans_500Medium" },

  // Suggestions
  suggestionsCard: { borderRadius: 16, borderWidth: 1, borderColor: "rgba(0,212,126,0.2)", overflow: "hidden" },
  suggRow: { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: StyleSheet.hairlineWidth },
  suggTicker: { fontSize: 13, fontFamily: "DMSans_700Bold", letterSpacing: -0.2, color: "#00d47e" },
  suggName: { fontSize: 11, marginTop: 1 },

  // Tier bar
  tierBar: { padding: 14, borderRadius: 14, borderWidth: 1, gap: 8 },
  tierTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  tierLabel: { fontSize: 12, fontFamily: "DMSans_600SemiBold" },
  tierUpgrade: { fontSize: 12, fontFamily: "DMSans_700Bold", color: "#00d47e" },
  tierTrack: { height: 4, borderRadius: 2 },
  tierFill: { height: 4, borderRadius: 2 },

  // Empty state
  emptyCard: { alignItems: "center", padding: 40, borderRadius: 20, borderWidth: 1, borderStyle: "dashed" },
  emptyIcon: { width: 56, height: 56, borderRadius: 16, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,212,126,0.1)", borderWidth: 1, borderColor: "rgba(0,212,126,0.2)", marginBottom: 14 },
  emptyTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", marginBottom: 8 },
  emptySub: { fontSize: 13, textAlign: "center", lineHeight: 20 },

  // List card
  heroCard: { borderRadius: 24, borderWidth: 1, padding: 18, overflow: "hidden" },
  heroGlow: { position: "absolute", top: -60, right: -40, width: 180, height: 180, borderRadius: 90 },
  heroLabel: { fontSize: 10, fontFamily: "DMSans_800ExtraBold", letterSpacing: 0.8, marginBottom: 6 },
  heroValue: { fontSize: 32, fontFamily: "DMSans_700Bold", letterSpacing: -0.8 },
  heroChip: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20 },
  heroChipText: { fontSize: 11, fontFamily: "DMSans_700Bold" },
  listHeader: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 2, marginTop: 4 },
  listHeaderText: { fontSize: 18, fontFamily: "DMSans_700Bold", letterSpacing: -0.3 },
  refreshPill: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, borderWidth: 1 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#00d47e" },
  editBtn: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20, borderWidth: 1 },
  editBtnText: { fontSize: 11, fontFamily: "DMSans_700Bold" },
  counterText: { fontSize: 11 },
  sortRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  sortBtn: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 20, borderWidth: 1 },
  sortBtnText: { fontSize: 10, fontFamily: "DMSans_700Bold" },
});
