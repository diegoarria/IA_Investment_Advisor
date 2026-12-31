import React, { useEffect, useCallback, useState } from "react";
import {
  View, Text, ScrollView, StyleSheet, TouchableOpacity,
  Modal, ActivityIndicator, Pressable, Linking, Image, Animated,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { marketApi } from "../lib/api";
import { useTheme } from "../lib/ThemeContext";
import { isSafeHttpUrl } from "../lib/urlSafety";

interface IndexData {
  name: string;
  symbol: string;
  price: number | null;
  change: number;
  change_pct: number;
  futures_price?: number | null;
  futures_change_pct?: number | null;
  session?: "pre" | "regular" | "after" | "futures" | "closed";
}

interface NewsItem {
  uuid: string;
  title: string;
  publisher: string;
  url: string;
  timestamp: number;
  symbol: string;
  thumbnail: string | null;
}

const SHORT: Record<string, string> = {
  "^GSPC": "S&P 500",
  "^IXIC": "Nasdaq",
  "^DJI":  "Dow Jones",
  "^RUT":  "Russell",
  "^VIX":  "VIX",
};

function easterSunday(year: number): Date {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31) - 1;
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month, day);
}

function usMarketHolidays(year: number): Set<string> {
  const nthWd = (y: number, mo: number, n: number, wd: number) => {
    const first = new Date(y, mo, 1);
    return new Date(y, mo, 1 + ((wd - first.getDay() + 7) % 7) + (n - 1) * 7);
  };
  const lastWd = (y: number, mo: number, wd: number) => {
    const last = new Date(y, mo + 1, 0);
    return new Date(y, mo, last.getDate() - ((last.getDay() - wd + 7) % 7));
  };
  const obs = (d: Date) => {
    const w = d.getDay();
    if (w === 6) return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
    if (w === 0) return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    return d;
  };
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const h = new Set<string>();
  h.add(key(obs(new Date(year, 0, 1))));
  h.add(key(nthWd(year, 0, 3, 1)));
  h.add(key(nthWd(year, 1, 3, 1)));
  const gf = new Date(easterSunday(year)); gf.setDate(gf.getDate() - 2); h.add(key(gf));
  h.add(key(lastWd(year, 4, 1)));
  if (year >= 2022) h.add(key(obs(new Date(year, 5, 19))));
  h.add(key(obs(new Date(year, 6, 4))));
  h.add(key(nthWd(year, 8, 1, 1)));
  h.add(key(nthWd(year, 10, 4, 4)));
  h.add(key(obs(new Date(year, 11, 25))));
  return h;
}

function isMarketOpen(): boolean {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short", hour: "numeric", minute: "numeric",
    year: "numeric", month: "numeric", day: "numeric", hour12: false,
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = get("weekday");
  if (day === "Sat" || day === "Sun") return false;
  const year = parseInt(get("year")), month = parseInt(get("month")) - 1, date = parseInt(get("day"));
  if (usMarketHolidays(year).has(`${year}-${month}-${date}`)) return false;
  const mins = parseInt(get("hour")) * 60 + parseInt(get("minute"));
  return mins >= 9 * 60 + 30 && mins < 16 * 60;
}

function fmtPrice(price: number, symbol: string): string {
  if (symbol === "^VIX") return price.toFixed(2);
  if (price >= 10000) return price.toLocaleString("en-US", { maximumFractionDigits: 0 });
  return price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function relTime(ts: number, t: TFunction): string {
  const h = Math.floor((Date.now() / 1000 - ts) / 3600);
  if (h < 1) return t("marketTicker.now");
  if (h === 1) return t("marketTicker.hourAgo");
  if (h < 24) return t("marketTicker.hoursAgo", { count: h });
  const d = Math.floor(h / 24);
  return d === 1 ? t("marketTicker.yesterday") : t("marketTicker.daysAgo", { count: d });
}

function LiveDot({ open }: { open: boolean }) {
  const anim = React.useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!open) { anim.setValue(1); return; }
    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(anim, { toValue: 0.25, duration: 900, useNativeDriver: true }),
        Animated.timing(anim, { toValue: 1,    duration: 900, useNativeDriver: true }),
      ])
    );
    pulse.start();
    return () => pulse.stop();
  }, [open]);

  return (
    <View style={styles.liveWrap}>
      <Animated.View style={[styles.liveDot, { backgroundColor: open ? "#22c55e" : "#6b7280", opacity: anim }]} />
      <Text style={[styles.liveText, { color: open ? "#22c55e" : "#6b7280" }]}>
        {open ? "LIVE" : "CLOSED"}
      </Text>
    </View>
  );
}

export default function MarketTicker() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [data, setData]         = useState<IndexData[]>([]);
  const [loading, setLoading]   = useState(true);
  const [marketOpen, setMarketOpen] = useState(false);

  const [modalIdx, setModalIdx]       = useState<IndexData | null>(null);
  const [newsItems, setNewsItems]     = useState<NewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(false);
  const newsCache = React.useRef<Record<string, NewsItem[]>>({});

  const load = useCallback(async () => {
    try {
      const res = await marketApi.getIndices();
      setData(res.data ?? []);
    } catch {}
    setLoading(false);
  }, []);

  useEffect(() => {
    setMarketOpen(isMarketOpen());
    load();

    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const open = isMarketOpen();
      setMarketOpen(open);
      timer = setTimeout(async () => {
        await load();
        schedule();
      }, open ? 10_000 : 300_000);
    };
    schedule();
    return () => clearTimeout(timer);
  }, []);

  const openNews = async (d: IndexData) => {
    setModalIdx(d);
    if (newsCache.current[d.symbol]) {
      setNewsItems(newsCache.current[d.symbol]);
      return;
    }
    setNewsLoading(true);
    setNewsItems([]);
    try {
      const res = await marketApi.getIndexNews(d.symbol);
      const items: NewsItem[] = (res.data ?? []).slice(0, 3);
      newsCache.current[d.symbol] = items;
      setNewsItems(items);
    } catch {}
    setNewsLoading(false);
  };

  const closeModal = () => { setModalIdx(null); setNewsItems([]); setNewsLoading(false); };

  return (
    <>
      <View style={[styles.bar, { backgroundColor: colors.card, borderBottomColor: colors.border }]}>
        {/* LIVE / CLOSED */}
        <View style={[styles.liveSection, { borderRightColor: colors.border }]}>
          <LiveDot open={marketOpen} />
        </View>

        {loading || data.length === 0 ? (
          <Text style={[styles.placeholder, { color: colors.textDim }]}>{t("marketTicker.loadingMarkets")}</Text>
        ) : (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.scroll}
            bounces={false}
          >
            {data.map((d, i) => {
              const useFutures = (d.session === "pre" || d.session === "after" || d.session === "futures") && d.futures_price != null;
              const displayPrice = useFutures ? d.futures_price! : d.price;
              const displayPct = useFutures ? (d.futures_change_pct ?? 0) : d.change_pct;
              const up  = displayPct >= 0;
              const col = up ? "#22c55e" : "#ef4444";
              const absStr = Math.abs(d.change) >= 0.01
                ? d.change.toFixed(2)
                : d.change.toFixed(4);
              const sessionLabel = d.session === "pre"
                ? t("marketTicker.session.pre")
                : d.session === "after"
                ? t("marketTicker.session.after")
                : d.session === "futures"
                ? t("marketTicker.session.futures")
                : null;
              return (
                <TouchableOpacity
                  key={d.symbol}
                  onPress={() => openNews(d)}
                  activeOpacity={0.7}
                  style={[
                    styles.item,
                    i < data.length - 1 && { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: colors.border },
                  ]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <Text style={[styles.itemName, { color: colors.textSub }]}>
                      {SHORT[d.symbol] ?? d.name}
                    </Text>
                    {useFutures && sessionLabel && (
                      <Text style={styles.sessionBadge}>{sessionLabel}</Text>
                    )}
                  </View>
                  {displayPrice !== null && (
                    <>
                      <Text style={[styles.itemPrice, { color: colors.text }]}>
                        {fmtPrice(displayPrice, d.symbol)}
                      </Text>
                      <Text style={[styles.itemPct, { color: col }]}>
                        {up ? "▲" : "▼"} {Math.abs(displayPct).toFixed(2)}%
                      </Text>
                      {!useFutures && (
                        <Text style={[styles.itemAbs, { color: col }]}>
                          ({up ? "+" : ""}{absStr})
                        </Text>
                      )}
                    </>
                  )}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        )}
      </View>

      {/* News modal */}
      <Modal visible={!!modalIdx} transparent animationType="fade" onRequestClose={closeModal}>
        <Pressable style={styles.overlay} onPress={closeModal}>
          <Pressable
            style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.modalTitle, { color: colors.text }]}>
                  {t("marketTicker.newsTitle", { name: modalIdx ? (SHORT[modalIdx.symbol] ?? modalIdx.name) : "" })}
                </Text>
                {modalIdx?.price != null && (
                  <View style={styles.modalPriceLine}>
                    <Text style={[styles.modalPrice, { color: colors.textMuted }]}>
                      {fmtPrice(modalIdx.price, modalIdx.symbol)}
                    </Text>
                    <Text style={{ fontSize: 12, fontFamily: "DMSans_700Bold", color: modalIdx.change_pct >= 0 ? "#22c55e" : "#ef4444" }}>
                      {modalIdx.change_pct >= 0 ? "▲" : "▼"} {Math.abs(modalIdx.change_pct).toFixed(2)}%
                    </Text>
                  </View>
                )}
              </View>
              <TouchableOpacity onPress={closeModal} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Ionicons name="close" size={22} color={colors.textMuted} />
              </TouchableOpacity>
            </View>

            {/* Body */}
            {newsLoading ? (
              <View style={styles.emptyState}>
                <ActivityIndicator color={colors.accentLight} />
              </View>
            ) : newsItems.length === 0 ? (
              <View style={styles.emptyState}>
                <Text style={[styles.emptyText, { color: colors.textDim }]}>{t("marketTicker.noNews")}</Text>
              </View>
            ) : (
              newsItems.map((item, i) => (
                <TouchableOpacity
                  key={item.uuid || String(i)}
                  style={[styles.newsItem, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }]}
                  onPress={() => { if (isSafeHttpUrl(item.url)) Linking.openURL(item.url); }}
                  activeOpacity={0.75}
                >
                  <View style={styles.newsRow}>
                    <View style={styles.newsLeft}>
                      <View style={styles.newsTitleRow}>
                        <Text style={[styles.newsNum, { color: colors.accentLight }]}>{i + 1}.</Text>
                        <Text style={[styles.newsTitle, { color: colors.text }]} numberOfLines={2}>
                          {item.title}
                        </Text>
                      </View>
                      <Text style={[styles.newsMeta, { color: colors.textDim }]}>
                        {item.publisher} · {relTime(item.timestamp, t)}
                      </Text>
                      <Text style={[styles.readMore, { color: colors.accentLight }]}>
                        {t("marketTicker.readArticle")}
                      </Text>
                    </View>
                    {item.thumbnail ? (
                      <Image
                        source={{ uri: item.thumbnail }}
                        style={styles.thumbnail}
                        resizeMode="cover"
                      />
                    ) : null}
                  </View>
                </TouchableOpacity>
              ))
            )}
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  // ─── Ticker bar ────────────────────────────────────────────────────────────
  bar: {
    height: 34,
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  liveSection: {
    paddingHorizontal: 10,
    height: 34,
    justifyContent: "center",
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  liveWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  liveDot: {
    width: 6, height: 6, borderRadius: 3,
  },
  liveText: {
    fontSize: 9,
    fontFamily: "DMSans_700Bold",
    letterSpacing: 0.6,
  },
  scroll: {
    alignItems: "center",
    height: 34,
  },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 14,
    height: 34,
  },
  itemName: {
    fontSize: 10,
    fontFamily: "DMSans_600SemiBold",
  },
  sessionBadge: {
    fontSize: 7.5,
    fontFamily: "DMSans_700Bold",
    color: "#f59e0b",
    backgroundColor: "rgba(245, 158, 11, 0.15)",
    borderRadius: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    marginLeft: 4,
    overflow: "hidden",
  },
  itemPrice: {
    fontSize: 10.5,
    fontFamily: "DMSans_700Bold",
  },
  itemPct: {
    fontSize: 9.5,
    fontFamily: "DMSans_700Bold",
  },
  itemAbs: {
    fontSize: 9,
    fontFamily: "DMSans_500Medium",
    opacity: 0.65,
  },
  placeholder: {
    fontSize: 11,
    paddingHorizontal: 16,
  },

  // ─── Modal ─────────────────────────────────────────────────────────────────
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  modalCard: {
    width: "100%",
    maxWidth: 440,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    fontSize: 14,
    fontFamily: "DMSans_800ExtraBold",
    letterSpacing: -0.2,
  },
  modalPriceLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 3,
  },
  modalPrice: {
    fontSize: 12,
  },
  emptyState: {
    paddingVertical: 32,
    alignItems: "center",
  },
  emptyText: {
    fontSize: 13,
  },
  newsItem: {
    paddingHorizontal: 20,
    paddingVertical: 14,
  },
  newsRow: {
    flexDirection: "row",
    gap: 12,
  },
  newsLeft: {
    flex: 1,
    gap: 4,
  },
  newsTitleRow: {
    flexDirection: "row",
    gap: 6,
    alignItems: "flex-start",
  },
  newsNum: {
    fontSize: 12,
    fontFamily: "DMSans_800ExtraBold",
    marginTop: 1,
    flexShrink: 0,
  },
  newsTitle: {
    flex: 1,
    fontSize: 13,
    fontFamily: "DMSans_600SemiBold",
    lineHeight: 18,
    letterSpacing: -0.1,
  },
  newsMeta: {
    fontSize: 11,
  },
  readMore: {
    fontSize: 12,
    fontFamily: "DMSans_700Bold",
    marginTop: 2,
  },
  thumbnail: {
    width: 80,
    height: 64,
    borderRadius: 10,
    flexShrink: 0,
  },
});
