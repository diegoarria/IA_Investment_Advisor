import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../../src/lib/ThemeContext";
import {
  vaultApi,
  type VaultOverviewResponse, type VaultOverviewSection,
  type VaultEvent, type VaultUserThesis, type VaultDecision,
  type VaultOverviewGoal, type VaultOverviewSavedItem,
} from "../../src/lib/api";

// Nuvos Vault — Mobile parity build (2026-12-29), Phase 1: Overview.
// Mirrors Web's /vault (frontend/web/src/app/vault/page.tsx) exactly —
// same GET /api/vault/overview contract via vaultApi.getOverview(), same
// 5 sections, same available/empty/populated three-way split per
// section (never render a failed section as if it were genuinely
// empty). "Ver todo" only renders for Guardados (→ /vault/guardados,
// already exists on Mobile as app/library.tsx) and Metas (→
// /profile/edit, already exists) — Timeline/Research/Decisions have no
// Mobile screen yet (later phases), so those three sections show their
// preview with no dead-end link rather than navigating to a route that
// doesn't exist.

const MAX_ITEMS = 5;

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function getDecisionActionLabel(t: TFunction, action: string): string {
  const labels: Record<string, string> = {
    buy: t("diarioDecisiones.actions.buy"),
    sell: t("diarioDecisiones.actions.sell"),
    hold: t("diarioDecisiones.actions.hold"),
    ignored_alert: t("diarioDecisiones.actions.ignoredAlert"),
    acted_on_alert: t("diarioDecisiones.actions.actedOnAlert"),
  };
  return labels[action] ?? action;
}

const ITEM_TYPE_KEY: Record<string, string> = {
  analysis: "typeAnalysis", note: "typeNote", thesis: "typeThesis",
  earnings_summary: "typeEarnings", upload: "typeUpload", bookmark: "typeBookmark",
};

function Pill({ label, tone, colors }: { label: string; tone: "neutral" | "accent" | "positive" | "negative"; colors: ReturnType<typeof useTheme>["colors"] }) {
  const toneColor = tone === "accent" ? colors.accentLight : tone === "positive" ? "#16A34A" : tone === "negative" ? "#DC2626" : colors.textMuted;
  return (
    <View style={[st.pill, { borderColor: toneColor + "55", backgroundColor: toneColor + "1A" }]}>
      <Text style={[st.pillText, { color: toneColor }]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function SectionCard<T>({
  icon, title, section, emptyTitle, viewAllLabel, onViewAll, renderItem, colors,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  section: VaultOverviewSection<T>;
  emptyTitle: string;
  viewAllLabel?: string;
  onViewAll?: () => void;
  renderItem: (item: T) => React.ReactNode;
  colors: ReturnType<typeof useTheme>["colors"];
}) {
  return (
    <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
      <View style={st.cardHeader}>
        <View style={st.cardHeaderLeft}>
          <View style={[st.iconSquare, { backgroundColor: colors.bg }]}>
            <Ionicons name={icon} size={14} color={colors.accentLight} />
          </View>
          <Text style={[st.cardTitle, { color: colors.text }]}>{title}</Text>
        </View>
        {viewAllLabel && onViewAll && (
          <TouchableOpacity onPress={onViewAll} style={st.viewAllBtn}>
            <Text style={[st.viewAllText, { color: colors.accentLight }]}>{viewAllLabel}</Text>
            <Ionicons name="chevron-forward" size={12} color={colors.accentLight} />
          </TouchableOpacity>
        )}
      </View>

      {!section.available ? (
        <Text style={[st.unavailable, { color: colors.textDim }]}>—</Text>
      ) : !section.items || section.items.length === 0 ? (
        <Text style={[st.emptyText, { color: colors.textMuted }]}>{emptyTitle}</Text>
      ) : (
        <View style={{ gap: 8 }}>
          {section.items.slice(0, MAX_ITEMS).map((item, i) => <View key={i}>{renderItem(item)}</View>)}
        </View>
      )}
    </View>
  );
}

export default function VaultOverviewScreen() {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [data, setData] = useState<VaultOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const fetchOverview = useCallback(() => {
    setLoading(true);
    setError(false);
    vaultApi.getOverview()
      .then((res) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchOverview(); }, [fetchOverview]);

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        <View style={st.header}>
          <Ionicons name="archive-outline" size={20} color={colors.accentLight} />
          <View style={{ flex: 1 }}>
            <Text style={[st.headerTitle, { color: colors.text }]}>{t("vault.overview.title")}</Text>
            <Text style={[st.headerSubtitle, { color: colors.textMuted }]}>{t("vault.overview.subtitle")}</Text>
          </View>
        </View>

        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentLight} />
        ) : error || !data ? (
          <View style={st.errorBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.overview.loadError")}</Text>
            <TouchableOpacity onPress={fetchOverview} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("library.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {!data.complete && (
              <View style={[st.degradedNotice, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Text style={[st.degradedText, { color: colors.textMuted }]}>{t("vault.overview.degradedNotice")}</Text>
              </View>
            )}

            <SectionCard<VaultEvent>
              icon="pulse-outline"
              title={t("vault.overview.sections.activity.title")}
              section={data.recent_activity}
              emptyTitle={t("vault.overview.sections.activity.empty")}
              viewAllLabel={t("vault.overview.sections.activity.viewAll")}
              onViewAll={() => router.push("/vault/timeline" as any)}
              colors={colors}
              renderItem={(ev) => (
                <View style={[st.row, { backgroundColor: colors.bg }]}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[st.rowTitle, { color: colors.text }]} numberOfLines={1}>{ev.title}</Text>
                    {!!ev.description && (
                      <Text style={[st.rowDesc, { color: colors.textMuted }]} numberOfLines={2}>{ev.description}</Text>
                    )}
                    <View style={st.pillRow}>
                      <Pill label={ev.source_module} tone="neutral" colors={colors} />
                      {ev.ticker && <Pill label={ev.ticker} tone="accent" colors={colors} />}
                    </View>
                  </View>
                  <Text style={[st.rowDate, { color: colors.textDim }]}>{formatDate(ev.occurred_at, i18n.language)}</Text>
                </View>
              )}
            />

            <SectionCard<VaultUserThesis>
              icon="book-outline"
              title={t("vault.overview.sections.theses.title")}
              section={data.active_theses}
              emptyTitle={t("vault.overview.sections.theses.empty")}
              viewAllLabel={t("vault.overview.sections.theses.viewAll")}
              onViewAll={() => router.push("/vault/research" as any)}
              colors={colors}
              renderItem={(th) => (
                <TouchableOpacity style={[st.row, { backgroundColor: colors.bg }]} onPress={() => router.push(`/vault/research/${encodeURIComponent(th.ticker)}` as any)}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={st.pillRow}>
                      <Pill label={th.ticker} tone="accent" colors={colors} />
                      <Pill label={`v${th.version}`} tone="neutral" colors={colors} />
                    </View>
                    <Text style={[st.rowDesc, { color: colors.textMuted, marginTop: 4 }]} numberOfLines={2}>{th.thesis_summary}</Text>
                  </View>
                </TouchableOpacity>
              )}
            />

            <SectionCard<VaultDecision>
              icon="checkbox-outline"
              title={t("vault.overview.sections.decisions.title")}
              section={data.recent_decisions}
              emptyTitle={t("vault.overview.sections.decisions.empty")}
              viewAllLabel={t("vault.overview.sections.decisions.viewAll")}
              onViewAll={() => router.push("/vault/decisions" as any)}
              colors={colors}
              renderItem={(d) => (
                <View style={[st.row, { backgroundColor: colors.bg }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Pill label={getDecisionActionLabel(t, d.action)} tone={d.action === "buy" ? "positive" : d.action === "sell" ? "negative" : "neutral"} colors={colors} />
                    <Text style={[st.rowTitle, { color: colors.text }]} numberOfLines={1}>{d.ticker}</Text>
                    {d.price_at_action != null && (
                      <Text style={[st.rowDesc, { color: colors.textDim }]}>${d.price_at_action.toLocaleString("en-US")}</Text>
                    )}
                  </View>
                  <Text style={[st.rowDate, { color: colors.textDim }]}>{formatDate(d.created_at, i18n.language)}</Text>
                </View>
              )}
            />

            <SectionCard<VaultOverviewGoal>
              icon="flag-outline"
              title={t("vault.overview.sections.goals.title")}
              section={data.financial_goals}
              emptyTitle={t("vault.overview.sections.goals.empty")}
              viewAllLabel={t("vault.overview.sections.goals.viewAll")}
              onViewAll={() => router.push("/profile/edit" as any)}
              colors={colors}
              renderItem={(g) => (
                <View style={[st.row, { backgroundColor: colors.bg }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Text style={[st.rowTitle, { color: colors.text }]} numberOfLines={1}>{g.label ?? g.goal_type}</Text>
                    {g.is_primary && <Pill label={t("vault.overview.sections.goals.primary")} tone="accent" colors={colors} />}
                  </View>
                  {g.target_usd != null && (
                    <Text style={[st.rowDesc, { color: colors.textMuted }]}>${g.target_usd.toLocaleString("en-US")}</Text>
                  )}
                </View>
              )}
            />

            <SectionCard<VaultOverviewSavedItem>
              icon="archive-outline"
              title={t("vault.overview.sections.saved.title")}
              section={data.saved_items}
              emptyTitle={t("vault.overview.sections.saved.empty")}
              viewAllLabel={t("vault.overview.sections.saved.manage")}
              onViewAll={() => router.push("/library" as any)}
              colors={colors}
              renderItem={(it) => (
                <View style={[st.row, { backgroundColor: colors.bg }]}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                    <Pill label={t(`library.${ITEM_TYPE_KEY[it.item_type] ?? "typeNote"}`)} tone="neutral" colors={colors} />
                    {it.ticker && <Pill label={it.ticker} tone="accent" colors={colors} />}
                    <Text style={[st.rowTitle, { color: colors.text, flex: 1 }]} numberOfLines={1}>{it.title}</Text>
                  </View>
                  {it.is_favorite && <Ionicons name="star" size={12} color={colors.accentLight} />}
                </View>
              )}
            />
          </>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  content: { paddingHorizontal: 20, paddingTop: 8 },
  header: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginBottom: 16 },
  headerTitle: { fontSize: 22, fontFamily: "DMSans_800ExtraBold" },
  headerSubtitle: { fontSize: 12.5, marginTop: 2, lineHeight: 17 },
  errorBox: { alignItems: "center", paddingTop: 40, gap: 12 },
  retryBtn: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10 },
  retryBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 13 },
  degradedNotice: { borderRadius: 12, borderWidth: 1, padding: 10, marginBottom: 12 },
  degradedText: { fontSize: 11.5, lineHeight: 16 },
  card: { borderRadius: 14, borderWidth: 1, padding: 14, marginBottom: 12 },
  cardHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 },
  cardHeaderLeft: { flexDirection: "row", alignItems: "center", gap: 8, flex: 1, minWidth: 0 },
  iconSquare: { width: 26, height: 26, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  cardTitle: { fontSize: 13.5, fontFamily: "DMSans_800ExtraBold" },
  viewAllBtn: { flexDirection: "row", alignItems: "center", gap: 2 },
  viewAllText: { fontSize: 11.5, fontFamily: "DMSans_700Bold" },
  unavailable: { fontSize: 12, paddingVertical: 8 },
  emptyText: { fontSize: 12, lineHeight: 17, paddingVertical: 8, textAlign: "center" },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 9 },
  rowTitle: { fontSize: 12.5, fontFamily: "DMSans_700Bold" },
  rowDesc: { fontSize: 11.5, marginTop: 1, lineHeight: 15 },
  rowDate: { fontSize: 10, flexShrink: 0 },
  pillRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4, flexWrap: "wrap" },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontSize: 9.5, fontFamily: "DMSans_800ExtraBold" },
});
