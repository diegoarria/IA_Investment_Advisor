import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../../src/lib/ThemeContext";
import { vaultApi, type VaultResearchDetailResponse } from "../../../src/lib/api";
import VaultClaimsList from "../../../src/components/vault/VaultClaimsList";

// Nuvos Vault — Mobile parity build (2026-12-29), Research phase
// (detail). Mirrors Web's /vault/research/[ticker] exactly — GET
// /api/vault/research?ticker=... via vaultApi.getResearchDetail(), the
// full per-ticker contract (my_thesis/thesis_history kept under
// personal keys, vs. nuvos_draft/valuation kept under global keys).
// "Mi tesis" and "Análisis de Nuvos" render as two visually distinct
// cards and are NEVER merged — a global draft or valuation is never
// presented as the user's own opinion. Each is independently available/
// empty: a missing personal thesis never hides an available global
// valuation, and vice versa.
//
// Guardados here is a read-only preview (saved_documents, already
// scoped to this ticker by the backend) with a link out to the real
// CRUD at /library — never a second management surface.
//
// Omitted vs. Web for now (no Mobile destination exists yet — same "no
// dead-end link" discipline as the Overview phase): the "Ver mis
// decisiones" link (/vault/decisions) and "Ver conexiones"
// (/vault/connections/thesis_version/{id}) — both land in later phases.

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

const CONFIDENCE_COLOR: Record<string, string> = {
  high: "#22c55e", medium: "#eab308", low: "#9CA3AF",
};

export default function VaultResearchDetailScreen() {
  const { ticker: tickerParam } = useLocalSearchParams<{ ticker: string }>();
  const ticker = (tickerParam || "").toString().toUpperCase();
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [data, setData] = useState<VaultResearchDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const fetchDetail = useCallback(() => {
    if (!ticker) return;
    setLoading(true);
    setError(false);
    vaultApi.getResearchDetail(ticker)
      .then((res) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, [ticker]);

  useEffect(() => { fetchDetail(); }, [fetchDetail]);

  const olderVersions = data?.thesis_history.filter((v) => v.id !== data.my_thesis?.id) ?? [];
  const hiddenVersions = data ? Math.max(0, data.thesis_history_total - data.thesis_history.length) : 0;

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace("/vault/research" as any))} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]} numberOfLines={1}>{ticker}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentLight} />
        ) : error || !data ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.research.detail.loadError")}</Text>
            <TouchableOpacity onPress={fetchDetail} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("library.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {/* ── Mi tesis — personal, prominent treatment ── */}
            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <Text style={[st.cardTitle, { color: colors.text }]}>{t("vault.research.detail.myThesis.title")}</Text>

              {!data.my_thesis ? (
                <Text style={[st.emptyText, { color: colors.textMuted, textAlign: "left", marginTop: 8 }]}>
                  {t("vault.research.detail.myThesis.empty", { ticker })}
                </Text>
              ) : (
                <View style={{ gap: 10, marginTop: 8 }}>
                  <View style={st.pillRow}>
                    <Pill label={`v${data.my_thesis.version}`} tone="accent" colors={colors} />
                    <Pill label={t("vault.research.detail.myThesis.current")} tone="positive" colors={colors} />
                  </View>
                  <Text style={[st.bodyText, { color: colors.text }]}>{data.my_thesis.thesis_summary}</Text>
                  <Text style={[st.metaText, { color: colors.textMuted }]}>
                    {data.my_thesis.edited_at
                      ? t("vault.research.detail.myThesis.updatedAt", { date: formatDate(data.my_thesis.edited_at, i18n.language) })
                      : t("vault.research.detail.myThesis.createdAt", { date: formatDate(data.my_thesis.created_at, i18n.language) })}
                  </Text>
                  <TouchableOpacity
                    onPress={() => router.push(`/vault/connections/thesis_version/${encodeURIComponent(data.my_thesis!.id)}` as any)}
                    style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
                  >
                    <Ionicons name="link" size={12} color={colors.accentLight} />
                    <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>
                      {t("vault.research.detail.myThesis.viewConnections")}
                    </Text>
                  </TouchableOpacity>

                  <ClaimsBlock label={t("vault.research.detail.myThesis.strengths")} claims={data.my_thesis.strengths} colors={colors} />
                  <ClaimsBlock label={t("vault.research.detail.myThesis.risks")} claims={data.my_thesis.key_risks} colors={colors} />
                  <ClaimsBlock label={t("vault.research.detail.myThesis.criticalVariables")} claims={data.my_thesis.critical_variables} colors={colors} />
                  <ClaimsBlock label={t("vault.research.detail.myThesis.invalidation")} claims={data.my_thesis.invalidation_events} colors={colors} />
                </View>
              )}

              {olderVersions.length > 0 && (
                <View style={[st.historySection, { borderTopColor: colors.border }]}>
                  <TouchableOpacity onPress={() => setHistoryOpen((v) => !v)} style={st.historyToggle}>
                    <Text style={[st.historyToggleText, { color: colors.accentLight }]}>{t("vault.research.detail.myThesis.history")}</Text>
                    <Ionicons name={historyOpen ? "chevron-up" : "chevron-down"} size={14} color={colors.accentLight} />
                  </TouchableOpacity>
                  {historyOpen && (
                    <View style={{ gap: 8, marginTop: 8 }}>
                      {olderVersions.map((v) => (
                        <View key={v.id} style={[st.historyRow, { backgroundColor: colors.bg }]}>
                          <View style={st.pillRow}>
                            <Pill label={`v${v.version}`} tone="neutral" colors={colors} />
                            <Text style={[st.metaText, { color: colors.textMuted }]}>{formatDate(v.edited_at ?? v.created_at, i18n.language)}</Text>
                          </View>
                          <Text style={[st.cardDesc, { color: colors.textMuted }]} numberOfLines={2}>{v.thesis_summary}</Text>
                        </View>
                      ))}
                      {hiddenVersions > 0 && (
                        <Text style={[st.metaText, { color: colors.textMuted }]}>
                          {t("vault.research.detail.myThesis.moreVersions", { count: hiddenVersions })}
                        </Text>
                      )}
                    </View>
                  )}
                </View>
              )}
            </View>

            {/* ── Análisis de Nuvos — global, visually distinct, read-only ── */}
            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border, borderStyle: "dashed" }]}>
              <View style={st.cardTitleRow}>
                <Ionicons name="sparkles" size={15} color={colors.accentLight} />
                <Text style={[st.cardTitle, { color: colors.text }]}>{t("vault.research.detail.nuvos.title")}</Text>
              </View>
              <Text style={[st.disclaimer, { color: colors.textMuted }]}>{t("vault.research.detail.nuvos.disclaimer")}</Text>

              {!data.nuvos_draft ? (
                <Text style={[st.emptyText, { color: colors.textMuted, textAlign: "left", marginTop: 8 }]}>
                  {t("vault.research.detail.nuvos.draftEmpty", { ticker })}
                </Text>
              ) : (
                <View style={[st.raisedBox, { backgroundColor: colors.bg, marginTop: 8 }]}>
                  <Pill
                    label={t("vault.research.detail.nuvos.confidence", { level: data.nuvos_draft.confidence })}
                    tone={data.nuvos_draft.confidence === "high" ? "positive" : data.nuvos_draft.confidence === "low" ? "neutral" : "warning"}
                    colors={colors}
                  />
                  <Text style={[st.bodyText, { color: colors.text, marginTop: 8 }]}>{data.nuvos_draft.thesis_summary}</Text>
                  <Text style={[st.metaText, { color: colors.textMuted, marginTop: 6 }]}>
                    {t("vault.research.detail.nuvos.generatedAt", { date: formatDate(data.nuvos_draft.generated_at, i18n.language) })}
                  </Text>
                  {data.nuvos_draft.key_risks.length > 0 && (
                    <View style={{ marginTop: 8 }}>
                      <ClaimsBlock label={t("vault.research.detail.myThesis.risks")} claims={data.nuvos_draft.key_risks} colors={colors} />
                    </View>
                  )}
                </View>
              )}

              {!data.valuation ? (
                <Text style={[st.emptyText, { color: colors.textMuted, textAlign: "left", marginTop: 10 }]}>
                  {t("vault.research.detail.nuvos.valuationEmpty", { ticker })}
                </Text>
              ) : data.valuation.validation_status !== "valid" ? (
                <Text style={[st.emptyText, { color: colors.textMuted, textAlign: "left", marginTop: 10 }]}>
                  {data.valuation.validation_status === "insufficient_data"
                    ? t("vault.research.detail.nuvos.valuationInsufficient")
                    : t("vault.research.detail.nuvos.valuationFailed")}
                </Text>
              ) : (
                <View style={[st.raisedBox, { backgroundColor: colors.bg, marginTop: 10, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }]}>
                  <View>
                    <Text style={[st.valuationValue, { color: colors.text }]}>
                      {data.valuation.intrinsic_value_usd != null
                        ? `$${data.valuation.intrinsic_value_usd.toLocaleString("en-US")} ${data.valuation.currency}`
                        : "—"}
                    </Text>
                    <Text style={[st.metaText, { color: colors.textMuted }]}>
                      {t("vault.research.detail.nuvos.methodology", { method: data.valuation.methodology })}
                    </Text>
                  </View>
                  <Text style={[st.metaText, { color: colors.textMuted, flexShrink: 0 }]}>
                    {t("vault.research.detail.nuvos.computedAt", { date: formatDate(data.valuation.computed_at, i18n.language) })}
                  </Text>
                </View>
              )}
            </View>

            {/* ── Guardados — read-only preview, links to the real CRUD ── */}
            <View style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
              <View style={st.cardTitleRow}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
                  <Ionicons name="archive-outline" size={15} color={colors.accentLight} />
                  <Text style={[st.cardTitle, { color: colors.text }]}>{t("vault.research.detail.saved.title")}</Text>
                </View>
                <TouchableOpacity onPress={() => router.push(`/library?ticker=${encodeURIComponent(ticker)}` as any)} style={st.manageBtn}>
                  <Text style={[st.manageBtnText, { color: colors.accentLight }]}>{t("vault.research.detail.saved.manage")}</Text>
                  <Ionicons name="open-outline" size={12} color={colors.accentLight} />
                </TouchableOpacity>
              </View>

              {data.saved_documents.length === 0 ? (
                <Text style={[st.emptyText, { color: colors.textMuted, textAlign: "left", marginTop: 8 }]}>
                  {t("vault.research.detail.saved.empty", { ticker })}
                </Text>
              ) : (
                <View style={{ gap: 6, marginTop: 8 }}>
                  {data.saved_documents.map((doc) => (
                    <View key={doc.id} style={[st.savedRow, { backgroundColor: colors.bg }]}>
                      <Pill label={t(`vault.itemTypes.${doc.item_type}`, { defaultValue: doc.item_type })} tone="neutral" colors={colors} />
                      <Text style={[st.savedTitle, { color: colors.text }]} numberOfLines={1}>{doc.title}</Text>
                    </View>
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

function ClaimsBlock({ label, claims, colors }: { label: string; claims: { text: string; confidence: "low" | "medium" | "high"; source?: string | null; source_date?: string | null; kind: "fact" | "inference" | "ai_opinion" }[]; colors: ReturnType<typeof useTheme>["colors"] }) {
  if (claims.length === 0) return null;
  return (
    <View>
      <Text style={[st.claimsLabel, { color: colors.textMuted }]}>{label}</Text>
      <VaultClaimsList claims={claims} textColor={colors.textMuted} sourceColor={colors.textDim} />
    </View>
  );
}

function Pill({ label, tone, colors }: { label: string; tone: "neutral" | "accent" | "positive" | "warning"; colors: ReturnType<typeof useTheme>["colors"] }) {
  const toneColor = tone === "accent" ? colors.accentLight : tone === "positive" ? "#22c55e" : tone === "warning" ? "#eab308" : colors.textMuted;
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
  stateBox: { alignItems: "center", paddingTop: 40, gap: 12 },
  emptyText: { fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  retryBtn: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10 },
  retryBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 13 },
  card: { borderRadius: 14, borderWidth: 1, padding: 14, marginBottom: 12 },
  cardTitle: { fontSize: 13.5, fontFamily: "DMSans_800ExtraBold" },
  cardTitleRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  disclaimer: { fontSize: 11, fontStyle: "italic" },
  bodyText: { fontSize: 13, lineHeight: 19 },
  metaText: { fontSize: 10.5 },
  pillRow: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontSize: 9.5, fontFamily: "DMSans_800ExtraBold" },
  claimsLabel: { fontSize: 10.5, fontFamily: "DMSans_800ExtraBold", textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 5 },
  historySection: { marginTop: 10, paddingTop: 10, borderTopWidth: 1 },
  historyToggle: { flexDirection: "row", alignItems: "center", gap: 4 },
  historyToggleText: { fontSize: 11.5, fontFamily: "DMSans_700Bold" },
  historyRow: { borderRadius: 10, padding: 9 },
  cardDesc: { fontSize: 12, lineHeight: 16, marginTop: 4 },
  raisedBox: { borderRadius: 10, padding: 10 },
  valuationValue: { fontSize: 17, fontFamily: "DMSans_800ExtraBold" },
  manageBtn: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  manageBtnText: { fontSize: 11.5, fontFamily: "DMSans_700Bold" },
  savedRow: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  savedTitle: { fontSize: 12.5, flex: 1 },
});
