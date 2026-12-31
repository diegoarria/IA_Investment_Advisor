import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../../src/lib/ThemeContext";
import { vaultApi, type VaultUserThesis } from "../../../src/lib/api";

// Nuvos Vault — Mobile parity build (2026-12-29), Research phase (list).
// Mirrors Web's /vault/research exactly — GET /api/vault/research with
// no `ticker` via vaultApi.getResearchOverview(), server-capped at 50,
// no cursor pagination at all (a personal thesis history is realistically
// small, per the backend's own comment) — the search box filters the
// already-fetched list client-side, never a second fake "backend filter".
// No company-name field exists anywhere in this contract (VaultUserThesis
// only has `ticker`), so none is shown here either.

const OVERVIEW_LIMIT = 50;

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

export default function VaultResearchListScreen() {
  const { colors } = useTheme();
  const { t, i18n } = useTranslation();

  const [theses, setTheses] = useState<VaultUserThesis[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");

  const fetchOverview = useCallback(() => {
    setLoading(true);
    setError(false);
    vaultApi.getResearchOverview(OVERVIEW_LIMIT)
      .then((res) => setTheses(res.data.theses))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchOverview(); }, [fetchOverview]);

  const filtered = useMemo(() => {
    if (!theses) return [];
    const q = query.trim().toUpperCase();
    if (!q) return theses;
    return theses.filter((th) => th.ticker.includes(q));
  }, [theses, query]);

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace("/vault" as any))} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={[st.headerTitle, { color: colors.text }]} numberOfLines={1}>{t("vault.research.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        <Text style={[st.subtitle, { color: colors.textMuted }]}>{t("vault.research.subtitle")}</Text>

        {!!theses && theses.length > 0 && (
          <View style={[st.searchBox, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="search" size={14} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t("vault.research.searchPlaceholder")}
              placeholderTextColor={colors.textMuted}
              autoCapitalize="characters"
              style={[st.searchInput, { color: colors.text }]}
            />
          </View>
        )}

        {loading ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentLight} />
        ) : error ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.research.loadError")}</Text>
            <TouchableOpacity onPress={fetchOverview} style={[st.retryBtn, { backgroundColor: colors.accent }]}>
              <Text style={st.retryBtnText}>{t("library.loadMore")}</Text>
            </TouchableOpacity>
          </View>
        ) : !theses || theses.length === 0 ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.research.empty")}</Text>
          </View>
        ) : filtered.length === 0 ? (
          <View style={st.stateBox}>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>{t("vault.research.emptySearch")}</Text>
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            {filtered.map((th) => (
              <TouchableOpacity
                key={th.id}
                onPress={() => router.push(`/vault/research/${encodeURIComponent(th.ticker)}` as any)}
                style={[st.card, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <View style={st.pillRow}>
                    <Pill label={th.ticker} tone="accent" colors={colors} />
                    <Pill label={`v${th.version}`} tone="neutral" colors={colors} />
                  </View>
                  <Text style={[st.cardDesc, { color: colors.textMuted }]} numberOfLines={2}>{th.thesis_summary}</Text>
                  <Text style={[st.cardDate, { color: colors.textDim }]}>{formatDate(th.edited_at ?? th.created_at, i18n.language)}</Text>
                </View>
                <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
              </TouchableOpacity>
            ))}
          </View>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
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
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 14 },
  searchInput: { flex: 1, fontSize: 13, padding: 0 },
  stateBox: { alignItems: "center", paddingTop: 40, gap: 12 },
  emptyText: { fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  retryBtn: { borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10 },
  retryBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 13 },
  card: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, borderRadius: 14, borderWidth: 1, padding: 14 },
  pillRow: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  pill: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 7, paddingVertical: 2 },
  pillText: { fontSize: 9.5, fontFamily: "DMSans_800ExtraBold" },
  cardDesc: { fontSize: 12.5, lineHeight: 17 },
  cardDate: { fontSize: 10, marginTop: 4 },
});
