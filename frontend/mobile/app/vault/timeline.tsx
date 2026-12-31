import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { vaultApi, type VaultEvent, type VaultConnectionEntityType } from "../../src/lib/api";
import VaultEventConnections from "../../src/components/vault/VaultEventConnections";

// Nuvos Vault — Mobile parity build (2026-12-29), Timeline phase.
// Mirrors Web's /vault/timeline exactly — GET /api/vault/timeline
// (NOT /api/graph/timeline, the older separate Bitácora surface at
// /journal, left untouched), over vault_events (migration 135).
// Groups by day (Hoy/Ayer/date) client-side — the backend's own
// ordering (occurred_at desc, id desc) already makes same-day rows
// contiguous, so grouping never re-sorts anything.
//
// The 8 real event_type values and 5 real entity_type values below are
// exactly Web's own lists (confirmed via grep across the backend by
// that page's doc comment) — any other value still renders (fallback
// label = the raw string) since the backend's filter params accept
// anything, but nothing new is invented here either.
//
// Only 3 of the 5 entity_type values are in vault_connections_
// service.ALLOWED_ENTITY_TYPES ("library_item", "thesis_version",
// "investment_decision") — the contextual "Ver relaciones" toggle only
// ever renders for those three, same as Web.

const EVENT_TYPES = [
  "thesis_created", "thesis_reviewed", "valuation_viewed",
  "investment_decision_logged", "financial_goal_created",
  "watchlist_added", "watchlist_removed", "vault_item_saved",
] as const;

const EVENT_TYPE_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  thesis_created: "book-outline",
  thesis_reviewed: "refresh-outline",
  valuation_viewed: "trending-up-outline",
  investment_decision_logged: "checkbox-outline",
  financial_goal_created: "flag-outline",
  watchlist_added: "eye-outline",
  watchlist_removed: "eye-off-outline",
  vault_item_saved: "archive-outline",
};

const ENTITY_TYPES = [
  "library_item", "thesis_version", "investment_decision",
  "financial_goal", "investment_graph_event",
] as const;

const CONNECTABLE_ENTITY_TYPES = new Set<VaultConnectionEntityType>([
  "library_item", "thesis_version", "investment_decision",
]);

function eventTypeLabel(t: TFunction, eventType: string): string {
  const key = `vault.timeline.eventTypes.${eventType}`;
  const translated = t(key);
  return translated === key ? eventType : translated;
}

function entityTypeLabel(t: TFunction, entityType: string): string {
  const key = `vault.timeline.entityTypes.${entityType}`;
  const translated = t(key);
  return translated === key ? entityType : translated;
}

function isConnectable(ev: VaultEvent): { entityType: VaultConnectionEntityType; entityId: string } | null {
  if (!ev.entity_type || !ev.entity_id) return null;
  if (!CONNECTABLE_ENTITY_TYPES.has(ev.entity_type as VaultConnectionEntityType)) return null;
  return { entityType: ev.entity_type as VaultConnectionEntityType, entityId: ev.entity_id };
}

// Fase D.4 cross-navigation (Timeline -> Research/Decisions), ported
// as-is: only ever built from the event's own real `ticker` field —
// never a fabricated relation. A thesis event with no ticker gets no
// link (never falls back to the generic list).
function crossNavTarget(ev: VaultEvent): { label: "research" | "decisions"; href: string } | null {
  if (!ev.ticker) return null;
  if (ev.event_type === "thesis_created" || ev.event_type === "thesis_reviewed") {
    return { label: "research", href: `/vault/research/${encodeURIComponent(ev.ticker)}` };
  }
  if (ev.event_type === "investment_decision_logged") {
    return { label: "decisions", href: "/vault/decisions" };
  }
  return null;
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function dayLabel(iso: string, t: TFunction, locale: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(d, today)) return t("vault.timeline.today");
  if (isSameDay(d, yesterday)) return t("vault.timeline.yesterday");
  try {
    return d.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });
  } catch {
    return iso;
  }
}

function timeLabel(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

interface DayGroup { label: string; events: VaultEvent[] }

function groupByDay(events: VaultEvent[], t: TFunction, locale: string): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const ev of events) {
    const label = dayLabel(ev.occurred_at, t, locale);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.events.push(ev);
    else groups.push({ label, events: [ev] });
  }
  return groups;
}

const PAGE_LIMIT = 30;

export default function VaultTimelineScreen() {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [tickerInput, setTickerInput] = useState("");
  const [debouncedTicker, setDebouncedTicker] = useState("");
  const [eventType, setEventType] = useState<string | null>(null);
  const [entityType, setEntityType] = useState<string | null>(null);

  const [items, setItems] = useState<VaultEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTicker(tickerInput.trim().toUpperCase()), 300);
    return () => clearTimeout(handle);
  }, [tickerInput]);

  const reload = useCallback(() => {
    setLoading(true);
    setError(false);
    vaultApi.getTimeline({
      limit: PAGE_LIMIT,
      ticker: debouncedTicker || undefined,
      event_type: eventType || undefined,
      entity_type: entityType || undefined,
    })
      .then((res) => { setItems(res.data.events); setNextCursor(res.data.next_cursor); })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [debouncedTicker, eventType, entityType]);

  // Mirrors Web: skip reload on mount (the initial fetch below already
  // handles it), fire on every filter change after that — a filter
  // change must restart the list/cursor from scratch, never append onto
  // stale results.
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; reload(); return; }
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedTicker, eventType, entityType]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(false);
    vaultApi.getTimeline({
      limit: PAGE_LIMIT, before: nextCursor,
      ticker: debouncedTicker || undefined,
      event_type: eventType || undefined,
      entity_type: entityType || undefined,
    })
      .then((res) => { setItems((prev) => [...prev, ...res.data.events]); setNextCursor(res.data.next_cursor); })
      .catch(() => setError(true))
      .finally(() => setLoadingMore(false));
  }, [nextCursor, loadingMore, debouncedTicker, eventType, entityType]);

  const hasFilters = !!(debouncedTicker || eventType || entityType);
  const clearFilters = () => { setTickerInput(""); setEventType(null); setEntityType(null); };
  const groups = groupByDay(items, t, i18n.language);

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace("/vault" as any))} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]} numberOfLines={1}>{t("vault.timeline.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        <Text style={[st.subtitle, { color: colors.textMuted }]}>{t("vault.timeline.subtitle")}</Text>

        <View style={[st.filtersCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <TextInput
            value={tickerInput}
            onChangeText={setTickerInput}
            placeholder={t("vault.timeline.filters.tickerPlaceholder")}
            placeholderTextColor={colors.textMuted}
            autoCapitalize="characters"
            style={[st.tickerInput, { color: colors.text, borderColor: colors.border }]}
          />

          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chipRow}>
            <FilterChip label={t("vault.timeline.filters.allEventTypes")} active={eventType === null} onPress={() => setEventType(null)} colors={colors} />
            {EVENT_TYPES.map((et) => (
              <FilterChip key={et} label={eventTypeLabel(t, et)} active={eventType === et} onPress={() => setEventType(et === eventType ? null : et)} colors={colors} />
            ))}
          </ScrollView>

          <Text style={[st.filterLabel, { color: colors.textMuted }]}>{t("vault.timeline.filters.entityTypeLabel")}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.chipRow}>
            <FilterChip label={t("vault.timeline.filters.allEntityTypes")} active={entityType === null} onPress={() => setEntityType(null)} colors={colors} />
            {ENTITY_TYPES.map((en) => (
              <FilterChip key={en} label={entityTypeLabel(t, en)} active={entityType === en} onPress={() => setEntityType(en === entityType ? null : en)} colors={colors} />
            ))}
          </ScrollView>

          {hasFilters && (
            <TouchableOpacity onPress={clearFilters} style={{ alignSelf: "flex-end", marginTop: 4 }}>
              <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("vault.filters.clear")}</Text>
            </TouchableOpacity>
          )}
        </View>

        {loading ? (
          <ActivityIndicator style={{ marginTop: 30 }} color={colors.accentLight} />
        ) : error && items.length === 0 ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.timeline.loadError")}</Text>
            <TouchableOpacity onPress={reload} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("vault.timeline.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        ) : items.length === 0 ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>
              {hasFilters ? t("vault.timeline.empty") : t("vault.timeline.emptyUnfiltered")}
            </Text>
          </View>
        ) : (
          <View style={{ gap: 16 }}>
            {groups.map((group) => (
              <View key={group.label} style={{ gap: 8 }}>
                <Text style={[st.dayLabel, { color: colors.textMuted }]}>{group.label}</Text>
                <View style={{ gap: 8 }}>
                  {group.events.map((ev) => {
                    const connectable = isConnectable(ev);
                    const crossNav = crossNavTarget(ev);
                    return (
                      <View key={ev.id} style={[st.eventCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
                          <View style={[st.iconSquare, { backgroundColor: colors.bg }]}>
                            <Ionicons name={EVENT_TYPE_ICON[ev.event_type] ?? "pulse-outline"} size={14} color={colors.accentLight} />
                          </View>
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                              <Text style={[st.eventTitle, { color: colors.text }]} numberOfLines={2}>{ev.title}</Text>
                              <Text style={[st.eventTime, { color: colors.textMuted }]}>{timeLabel(ev.occurred_at, i18n.language)}</Text>
                            </View>
                            {!!ev.description && (
                              <Text style={[st.eventDesc, { color: colors.textMuted }]} numberOfLines={3}>{ev.description}</Text>
                            )}
                            <View style={st.pillRow}>
                              <Pill label={eventTypeLabel(t, ev.event_type)} tone="neutral" colors={colors} />
                              {!!ev.ticker && <Pill label={ev.ticker} tone="accent" colors={colors} />}
                            </View>
                            {connectable && <VaultEventConnections entityType={connectable.entityType} entityId={connectable.entityId} />}
                            {crossNav && (
                              <TouchableOpacity onPress={() => router.push(crossNav.href as any)} style={st.crossNavRow}>
                                <Ionicons name={crossNav.label === "research" ? "book-outline" : "checkbox-outline"} size={11} color={colors.accentLight} />
                                <Text style={[st.crossNavText, { color: colors.accentLight }]}>{t(`vault.timeline.crossNav.${crossNav.label}`)}</Text>
                              </TouchableOpacity>
                            )}
                          </View>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            ))}
          </View>
        )}

        {error && items.length > 0 && (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.timeline.loadMoreError")}</Text>
            <TouchableOpacity onPress={reload} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("vault.timeline.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {!error && !!nextCursor && !loading && (
          <TouchableOpacity onPress={loadMore} disabled={loadingMore} style={st.loadMoreBtn}>
            <Text style={[st.loadMoreText, { color: colors.accentLight, opacity: loadingMore ? 0.4 : 1 }]}>
              {loadingMore ? t("vault.timeline.loadingMore") : t("vault.timeline.loadMore")}
            </Text>
          </TouchableOpacity>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function FilterChip({ label, active, onPress, colors }: { label: string; active: boolean; onPress: () => void; colors: ReturnType<typeof useTheme>["colors"] }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[
        st.filterChip,
        active
          ? { backgroundColor: colors.accentLight, borderColor: colors.accentLight }
          : { backgroundColor: "transparent", borderColor: colors.border },
      ]}
    >
      <Text style={{ fontSize: 11, fontFamily: "DMSans_700Bold", color: active ? "#04140c" : colors.textMuted }} numberOfLines={1}>{label}</Text>
    </TouchableOpacity>
  );
}

function Pill({ label, tone, colors }: { label: string; tone: "neutral" | "accent"; colors: ReturnType<typeof useTheme>["colors"] }) {
  const toneColor = tone === "accent" ? colors.accentLight : colors.textMuted;
  return (
    <View style={[st.pill, { borderColor: toneColor + "55", backgroundColor: toneColor + "1A" }]}>
      <Text style={[st.pillText, { color: toneColor }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 10 },
  backBtn: { width: 30, height: 30, alignItems: "flex-start", justifyContent: "center" },
  headerTitle: { fontSize: 16, fontFamily: "DMSans_800ExtraBold", flex: 1, textAlign: "center" },
  content: { paddingHorizontal: 20, paddingTop: 4 },
  subtitle: { fontSize: 12.5, lineHeight: 17, marginBottom: 14 },
  filtersCard: { borderRadius: 14, borderWidth: 1, padding: 12, marginBottom: 16, gap: 10 },
  tickerInput: { fontSize: 13, borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  chipRow: { gap: 6, paddingRight: 4 },
  filterChip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 9, paddingVertical: 5 },
  filterLabel: { fontSize: 11, fontFamily: "DMSans_700Bold" },
  stateBox: { alignItems: "center", paddingTop: 30, gap: 12 },
  emptyText: { fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  retryBtn: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10 },
  retryBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 13 },
  dayLabel: { fontSize: 11, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", letterSpacing: 0.3 },
  eventCard: { borderRadius: 14, borderWidth: 1, padding: 12 },
  iconSquare: { width: 28, height: 28, borderRadius: 9, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  eventTitle: { fontSize: 13, fontFamily: "DMSans_700Bold", lineHeight: 18, flex: 1 },
  eventTime: { fontSize: 10.5, flexShrink: 0 },
  eventDesc: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  pillRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 6, flexWrap: "wrap" },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontSize: 9.5, fontFamily: "DMSans_800ExtraBold" },
  crossNavRow: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 8 },
  crossNavText: { fontSize: 11, fontFamily: "DMSans_600SemiBold" },
  loadMoreBtn: { alignItems: "center", paddingTop: 10 },
  loadMoreText: { fontSize: 12.5, fontFamily: "DMSans_700Bold" },
});
