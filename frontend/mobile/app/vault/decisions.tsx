import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import { vaultApi, type VaultDecision } from "../../src/lib/api";

// Nuvos Vault — Mobile parity build (2026-12-29), Decisions phase.
// Mirrors Web's /vault/decisions exactly — GET /api/vault/decisions,
// a second READ surface over the same investment_decisions table
// /journal's DiarioDecisionesCard reads, never a second write/delete
// path (that stays exclusively under /api/decisions).
//
// Backend limitation, confirmed by reading backend/app/api/routes/
// vault.py: this endpoint accepts ONLY limit/before — no ticker/
// action/trigger filter param exists server-side. No filter UI is
// built here as a result (a client-only filter over one fetched page
// would silently misrepresent itself as real server-side filtering,
// and would break the moment "Cargar más" pulled in more unfiltered
// data) — a documented backend limitation, not an oversight, same as
// Web's own doc comment on this page.
//
// `decision.thesis` — when present — is a free-form JSONB blob; the
// ONLY keys ever written to it are motivo/expectativa/horizonte/
// conviccion/invalidaria_la_tesis. Those five are rendered by name;
// nothing else is inferred from this field's shape.
//
// Omitted vs. Web (no Mobile destination yet): "Ver conexiones"
// (/vault/connections/investment_decision/{id}) — lands in a later
// phase. "Ver investigación de {ticker}" IS included — /vault/research
// already exists on Mobile since the previous phase.

const PAGE_LIMIT = 30;
const THESIS_NOTE_KEYS = ["motivo", "expectativa", "horizonte", "conviccion", "invalidaria_la_tesis"] as const;

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function getActionLabel(t: TFunction, action: string): string {
  const labels: Record<string, string> = {
    buy: t("diarioDecisiones.actions.buy"),
    sell: t("diarioDecisiones.actions.sell"),
    hold: t("diarioDecisiones.actions.hold"),
    ignored_alert: t("diarioDecisiones.actions.ignoredAlert"),
    acted_on_alert: t("diarioDecisiones.actions.actedOnAlert"),
  };
  return labels[action] ?? action;
}

function getTriggerLabel(t: TFunction, trigger: string): string {
  const labels: Record<string, string> = {
    manual: t("diarioDecisiones.triggers.manual"),
    alert: t("diarioDecisiones.triggers.alert"),
    mentor: t("diarioDecisiones.triggers.mentor"),
    fomo: t("diarioDecisiones.triggers.fomo"),
    panic: t("diarioDecisiones.triggers.panic"),
    research: t("diarioDecisiones.triggers.research"),
    auto_sync: t("diarioDecisiones.triggers.autoSync"),
  };
  return labels[trigger] ?? trigger;
}

function DecisionThesisNote({
  thesis, t, colors,
}: { thesis: Record<string, unknown>; t: TFunction; colors: ReturnType<typeof useTheme>["colors"] }) {
  const [open, setOpen] = useState(false);
  const entries = THESIS_NOTE_KEYS
    .map((key) => [key, thesis[key]] as const)
    .filter((entry): entry is [typeof THESIS_NOTE_KEYS[number], string] => typeof entry[1] === "string" && entry[1].trim() !== "");

  if (entries.length === 0) return null;

  return (
    <View style={{ marginTop: 6 }}>
      <TouchableOpacity onPress={() => setOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("vault.decisions.reasoning.toggle")}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={11} color={colors.accentLight} />
      </TouchableOpacity>
      {open && (
        <View style={{ marginTop: 6, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: colors.border, gap: 4 }}>
          {entries.map(([key, value]) => (
            <Text key={key} style={{ fontSize: 11.5, color: colors.textMuted, lineHeight: 16 }}>
              <Text style={{ fontFamily: "DMSans_700Bold", color: colors.textMuted }}>{t(`vault.decisions.reasoning.${key}`)}: </Text>
              {value}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

export default function VaultDecisionsScreen() {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [items, setItems] = useState<VaultDecision[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(false);

  const reload = useCallback(() => {
    setLoading(true);
    setError(false);
    vaultApi.getDecisions({ limit: PAGE_LIMIT })
      .then((res) => { setItems(res.data.decisions); setNextCursor(res.data.next_cursor); })
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { reload(); }, [reload]);

  const loadMore = useCallback(() => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(false);
    vaultApi.getDecisions({ limit: PAGE_LIMIT, before: nextCursor })
      .then((res) => { setItems((prev) => [...prev, ...res.data.decisions]); setNextCursor(res.data.next_cursor); })
      .catch(() => setError(true))
      .finally(() => setLoadingMore(false));
  }, [nextCursor, loadingMore]);

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace("/vault" as any))} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]} numberOfLines={1}>{t("vault.decisions.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        <Text style={[st.subtitle, { color: colors.textMuted }]}>{t("vault.decisions.subtitle")}</Text>

        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentLight} />
        ) : error && items.length === 0 ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.decisions.loadError")}</Text>
            <TouchableOpacity onPress={reload} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("vault.decisions.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        ) : items.length === 0 ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.decisions.empty")}</Text>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            {items.map((d) => {
              const tone = d.action === "buy" ? "positive" : d.action === "sell" ? "negative" : "neutral";
              return (
                <View key={d.id} style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
                  <View style={st.cardTop}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <View style={st.pillRow}>
                        <Pill label={getActionLabel(t, d.action)} tone={tone} colors={colors} />
                        <Pill label={d.ticker} tone="accent" colors={colors} />
                        <Pill label={getTriggerLabel(t, d.trigger)} tone="neutral" colors={colors} />
                      </View>

                      <View style={st.metaRow}>
                        {d.price_at_action != null && (
                          <Text style={[st.priceText, { color: colors.text }]}>${d.price_at_action.toLocaleString("en-US")}</Text>
                        )}
                        {d.portfolio_value_at_action != null && (
                          <Text style={[st.metaText, { color: colors.textMuted }]}>
                            {t("vault.decisions.portfolioValue", { value: d.portfolio_value_at_action.toLocaleString("en-US") })}
                          </Text>
                        )}
                      </View>

                      {!!d.notes && (
                        <Text style={[st.notesText, { color: colors.textMuted }]}>"{d.notes}"</Text>
                      )}

                      {!!d.thesis && <DecisionThesisNote thesis={d.thesis} t={t} colors={colors} />}

                      <View style={[st.linkRow, { gap: 14 }]}>
                        <TouchableOpacity
                          onPress={() => router.push(`/vault/research/${encodeURIComponent(d.ticker)}` as any)}
                          style={st.linkRowInner}
                        >
                          <Ionicons name="book-outline" size={11} color={colors.accentLight} />
                          <Text style={[st.linkText, { color: colors.accentLight }]}>{t("vault.decisions.researchLink", { ticker: d.ticker })}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          onPress={() => router.push(`/vault/connections/investment_decision/${encodeURIComponent(d.id)}` as any)}
                          style={st.linkRowInner}
                        >
                          <Ionicons name="link" size={11} color={colors.accentLight} />
                          <Text style={[st.linkText, { color: colors.accentLight }]}>{t("vault.decisions.viewConnections")}</Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                    <Text style={[st.dateText, { color: colors.textMuted }]}>{formatDate(d.created_at, i18n.language)}</Text>
                  </View>
                </View>
              );
            })}
          </View>
        )}

        {error && items.length > 0 && (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.decisions.loadMoreError")}</Text>
            <TouchableOpacity onPress={reload} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("vault.decisions.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {!error && !!nextCursor && !loading && (
          <TouchableOpacity onPress={loadMore} disabled={loadingMore} style={st.loadMoreBtn}>
            <Text style={[st.loadMoreText, { color: colors.accentLight, opacity: loadingMore ? 0.4 : 1 }]}>
              {loadingMore ? t("vault.decisions.loadingMore") : t("vault.decisions.loadMore")}
            </Text>
          </TouchableOpacity>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function Pill({ label, tone, colors }: { label: string; tone: "neutral" | "accent" | "positive" | "negative"; colors: ReturnType<typeof useTheme>["colors"] }) {
  const toneColor = tone === "accent" ? colors.accentLight : tone === "positive" ? "#22c55e" : tone === "negative" ? "#ef4444" : colors.textMuted;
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
  stateBox: { alignItems: "center", paddingTop: 40, gap: 12 },
  emptyText: { fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  retryBtn: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10 },
  retryBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 13 },
  card: { borderRadius: 14, borderWidth: 1, padding: 14 },
  cardTop: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 10 },
  pillRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 6 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontSize: 9.5, fontFamily: "DMSans_800ExtraBold" },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 10, flexWrap: "wrap" },
  priceText: { fontSize: 12.5, fontFamily: "DMSans_700Bold" },
  metaText: { fontSize: 11 },
  notesText: { fontSize: 12, fontStyle: "italic", lineHeight: 17, marginTop: 6 },
  linkRow: { flexDirection: "row", alignItems: "center", marginTop: 8, flexWrap: "wrap" },
  linkRowInner: { flexDirection: "row", alignItems: "center", gap: 4 },
  linkText: { fontSize: 10.5, fontFamily: "DMSans_700Bold" },
  dateText: { fontSize: 10.5, flexShrink: 0 },
  loadMoreBtn: { alignItems: "center", paddingTop: 10 },
  loadMoreText: { fontSize: 12.5, fontFamily: "DMSans_700Bold" },
});
