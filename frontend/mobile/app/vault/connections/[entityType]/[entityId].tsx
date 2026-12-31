import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../../../../src/lib/ThemeContext";
import {
  vaultApi, type VaultConnectionEntityType, type VaultConnectionsResponse,
} from "../../../../src/lib/api";

// Nuvos Vault — Mobile parity build (2026-12-29), Connections phase
// (final phase). Mirrors Web's /vault/connections/[entityType]/
// [entityId] exactly — the EXISTING GET /api/vault/connections
// (vaultApi.getConnections, already used by Research/Timeline since
// earlier phases), no new backend/contract. Reuses the same gating
// discipline: the 4 entity types below are exactly
// vault_connections_service.ALLOWED_ENTITY_TYPES, read directly from
// that file, not guessed.
//
// This is a navigation/url-param surface, not a new data model — it
// never infers a relation vault_links/vault_connections_service didn't
// already resolve:
//   - entity_type=library_item -> links is VaultLink[] (this item's own
//     outgoing links to a thesis version or a goal).
//   - entity_type=thesis_version|goal -> links is VaultLinkReverseItem[]
//     (every library_item this user has pointed at this target).
//   - entity_type=investment_decision -> links is ALWAYS [] — vault_links
//     has never modeled a relation for decisions — renders as a real,
//     honest empty state, never a fabricated dead end disguised as
//     something else.
//
// `entity: null` means "doesn't exist OR belongs to another user" by
// backend design (same indistinguishable-by-design contract
// VaultEventConnections already relies on) — rendered as a quiet
// "unavailable" state, never as an error, never guessing which case.
//
// Web's "Ver en Guardados" targets /vault/guardados — that screen
// doesn't exist on Mobile (the Guardados phase was never built; Mobile
// treats the existing /library CRUD as that equivalent, same
// substitution every earlier phase already made) — so this routes to
// /library instead, exactly as Overview/Research detail already do.

const ALLOWED_ENTITY_TYPES: readonly VaultConnectionEntityType[] = [
  "library_item", "thesis_version", "goal", "investment_decision",
];

function isAllowedEntityType(value: string): value is VaultConnectionEntityType {
  return (ALLOWED_ENTITY_TYPES as readonly string[]).includes(value);
}

const ENTITY_ICON: Record<VaultConnectionEntityType, keyof typeof Ionicons.glyphMap> = {
  library_item: "archive-outline",
  thesis_version: "book-outline",
  goal: "flag-outline",
  investment_decision: "checkbox-outline",
};

type AnyLink = VaultConnectionsResponse["links"][number];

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

export default function VaultConnectionsScreen() {
  const { entityType: rawEntityType, entityId: rawEntityId } = useLocalSearchParams<{ entityType: string; entityId: string }>();
  const entityId = (rawEntityId || "").toString();
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [data, setData] = useState<VaultConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const entityType = isAllowedEntityType((rawEntityType || "").toString()) ? (rawEntityType as VaultConnectionEntityType) : null;

  const fetchConnections = useCallback(() => {
    if (!entityType) return;
    setLoading(true);
    setError(false);
    vaultApi.getConnections(entityType, entityId)
      .then((res) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [entityType, entityId]);

  useEffect(() => { fetchConnections(); }, [fetchConnections]);

  const iconName = entityType ? ENTITY_ICON[entityType] : "link";

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace("/vault" as any))} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]} numberOfLines={1}>{t("vault.connections.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        <View style={st.subtitleRow}>
          <Ionicons name={iconName} size={16} color={colors.accentLight} />
          <Text style={[st.subtitle, { color: colors.textMuted }]}>{t("vault.connections.subtitle")}</Text>
        </View>

        {!entityType ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.connections.invalidType")}</Text>
          </View>
        ) : loading ? (
          <ActivityIndicator style={{ marginTop: 30 }} color={colors.accentLight} />
        ) : error ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.connections.loadError")}</Text>
            <TouchableOpacity onPress={fetchConnections} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("library.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        ) : !data || !data.entity ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyTitleText, { color: colors.text }]}>{t("vault.connections.notFound")}</Text>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.connections.notFoundDescription")}</Text>
          </View>
        ) : (
          <>
            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Pill
                label={t(`vault.timeline.entityTypes.${entityType === "goal" ? "financial_goal" : entityType}`)}
                tone="neutral"
                colors={colors}
              />

              {entityType === "library_item" && "item_type" in data.entity && (() => {
                const itemEntity = data.entity as Extract<VaultConnectionsResponse["entity"], { item_type: string }>;
                return (
                  <View style={{ marginTop: 8, gap: 6 }}>
                    <View style={st.pillRow}>
                      <Pill label={t(`vault.itemTypes.${itemEntity.item_type}`)} tone="accent" colors={colors} />
                      {!!itemEntity.ticker && <Pill label={itemEntity.ticker} tone="accent" colors={colors} />}
                    </View>
                    <Text style={[st.entityTitle, { color: colors.text }]}>{itemEntity.title}</Text>
                    <Text style={[st.metaText, { color: colors.textMuted }]}>{formatDate(itemEntity.created_at, i18n.language)}</Text>
                    <LinkOutRow
                      label={t("vault.connections.viewInGuardados")}
                      onPress={() => router.push((itemEntity.ticker ? `/library?ticker=${encodeURIComponent(itemEntity.ticker)}` : "/library") as any)}
                      colors={colors}
                    />
                  </View>
                );
              })()}

              {entityType === "thesis_version" && "version" in data.entity && (() => {
                const thesisEntity = data.entity as Extract<VaultConnectionsResponse["entity"], { version: number }>;
                return (
                  <View style={{ marginTop: 8, gap: 6 }}>
                    <View style={st.pillRow}>
                      <Pill label={thesisEntity.ticker} tone="accent" colors={colors} />
                      <Pill label={`v${thesisEntity.version}`} tone="neutral" colors={colors} />
                      {thesisEntity.is_current && <Pill label={t("vault.research.detail.myThesis.current")} tone="positive" colors={colors} />}
                    </View>
                    <Text style={[st.bodyText, { color: colors.text }]}>{thesisEntity.thesis_summary}</Text>
                    <LinkOutRow
                      label={t("vault.connections.viewInResearch")}
                      onPress={() => router.push(`/vault/research/${encodeURIComponent(thesisEntity.ticker)}` as any)}
                      colors={colors}
                    />
                  </View>
                );
              })()}

              {entityType === "goal" && "goal_type" in data.entity && (
                <View style={{ marginTop: 8, gap: 6 }}>
                  <Text style={[st.entityTitle, { color: colors.text }]}>{data.entity.label || data.entity.goal_type}</Text>
                  {data.entity.target_usd != null && (
                    <Text style={[st.bodyText, { color: colors.textMuted }]}>${data.entity.target_usd.toLocaleString("en-US")}</Text>
                  )}
                  <LinkOutRow label={t("vault.connections.editGoals")} onPress={() => router.push("/profile/edit" as any)} colors={colors} />
                </View>
              )}

              {entityType === "investment_decision" && "action" in data.entity && (() => {
                const decisionEntity = data.entity as Extract<VaultConnectionsResponse["entity"], { action: string }>;
                return (
                  <View style={{ marginTop: 8, gap: 6 }}>
                    <View style={st.pillRow}>
                      <Pill
                        label={getActionLabel(t, decisionEntity.action)}
                        tone={decisionEntity.action === "buy" ? "positive" : decisionEntity.action === "sell" ? "negative" : "neutral"}
                        colors={colors}
                      />
                      <Pill label={decisionEntity.ticker} tone="accent" colors={colors} />
                    </View>
                    <Text style={[st.metaText, { color: colors.textMuted }]}>{formatDate(decisionEntity.created_at, i18n.language)}</Text>
                    <LinkOutRow
                      label={t("vault.connections.viewInResearch")}
                      onPress={() => router.push(`/vault/research/${encodeURIComponent(decisionEntity.ticker)}` as any)}
                      colors={colors}
                    />
                  </View>
                );
              })()}
            </View>

            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[st.cardTitle, { color: colors.text }]}>{t("vault.connections.relatedTitle")}</Text>
              {data.links.length === 0 ? (
                <Text style={[st.emptyText, { color: colors.textMuted, textAlign: "left", marginTop: 8 }]}>
                  {t("vault.connections.noRelations")}
                </Text>
              ) : (
                <View style={{ gap: 6, marginTop: 8 }}>
                  {data.links.map((link) => (
                    <ConnectionLinkRow key={link.id} link={link} colors={colors} t={t} />
                  ))}
                </View>
              )}
            </View>
          </>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

function ConnectionLinkRow({ link, colors, t }: { link: AnyLink; colors: ReturnType<typeof useTheme>["colors"]; t: TFunction }) {
  if ("to_type" in link) {
    if (link.to_type === "thesis_version" && link.target) {
      return (
        <TouchableOpacity
          onPress={() => router.push(`/vault/research/${encodeURIComponent(link.target?.ticker ?? "")}` as any)}
          style={[st.linkRow, { backgroundColor: colors.bg }]}
        >
          <Text style={[st.linkRowText, { color: colors.text }]} numberOfLines={1}>
            {t("vault.timeline.connections.thesisLink", { ticker: link.target.ticker, version: link.target.version })}
          </Text>
          <Ionicons name="open-outline" size={13} color={colors.textMuted} />
        </TouchableOpacity>
      );
    }
    return (
      <View style={[st.linkRow, { backgroundColor: colors.bg }]}>
        <Text style={[st.linkRowText, { color: colors.textMuted }]} numberOfLines={1}>
          {link.target?.label || t("vault.timeline.connections.goalFallback")}
        </Text>
      </View>
    );
  }
  const ticker = link.item?.ticker;
  return (
    <TouchableOpacity
      onPress={() => router.push((ticker ? `/library?ticker=${encodeURIComponent(ticker)}` : "/library") as any)}
      disabled={!link.item}
      style={[st.linkRow, { backgroundColor: colors.bg }]}
    >
      <Text style={[st.linkRowText, { color: colors.text }]} numberOfLines={1}>
        {link.item?.title ?? t("vault.timeline.connections.itemFallback")}
      </Text>
      {!!link.item && <Ionicons name="open-outline" size={13} color={colors.textMuted} />}
    </TouchableOpacity>
  );
}

function LinkOutRow({ label, onPress, colors }: { label: string; onPress: () => void; colors: ReturnType<typeof useTheme>["colors"] }) {
  return (
    <TouchableOpacity onPress={onPress} style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingTop: 2 }}>
      <Text style={{ fontSize: 11.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{label}</Text>
      <Ionicons name="open-outline" size={13} color={colors.accentLight} />
    </TouchableOpacity>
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
  subtitleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginBottom: 16 },
  subtitle: { fontSize: 12.5, lineHeight: 17, flex: 1 },
  stateBox: { alignItems: "center", paddingTop: 30, gap: 10 },
  emptyTitleText: { fontSize: 14, fontFamily: "DMSans_800ExtraBold", textAlign: "center" },
  emptyText: { fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  retryBtn: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10 },
  retryBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 13 },
  card: { borderRadius: 14, borderWidth: 1, padding: 14, marginBottom: 12 },
  cardTitle: { fontSize: 13.5, fontFamily: "DMSans_800ExtraBold" },
  pillRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2, alignSelf: "flex-start" },
  pillText: { fontSize: 9.5, fontFamily: "DMSans_800ExtraBold" },
  entityTitle: { fontSize: 14, fontFamily: "DMSans_700Bold" },
  bodyText: { fontSize: 13, lineHeight: 19 },
  metaText: { fontSize: 10.5 },
  linkRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 9 },
  linkRowText: { fontSize: 12, flex: 1 },
});
