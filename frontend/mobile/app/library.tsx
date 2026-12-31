import React, { useCallback, useEffect, useState } from "react";
import {
  View, Text, TextInput, TouchableOpacity, ScrollView,
  StyleSheet, SafeAreaView, ActivityIndicator, Alert,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useTheme } from "../src/lib/ThemeContext";
import { libraryApi, type VaultEntityRef } from "../src/lib/api";

// Fase 2C (Financial Intelligence Graph, Vault Mobile parity — see
// docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE2C.md). Until this phase,
// this screen only ever wrote item_type='note' and had no search, filters,
// entity_refs, or edit — Web's /vault (Fase 2B) already had all of that
// against the same backend contract. This brings mobile to parity.

const ITEM_TYPES = ["analysis", "note", "thesis", "earnings_summary", "upload", "bookmark"] as const;
type ItemType = typeof ITEM_TYPES[number];
const PAGE_SIZE = 30;

function getTypeMeta(t: TFunction): Record<string, { label: string; emoji: string }> {
  return {
    analysis:         { label: t("library.typeAnalysis"), emoji: "📊" },
    note:             { label: t("library.typeNote"),      emoji: "📝" },
    thesis:           { label: t("library.typeThesis"),    emoji: "💡" },
    earnings_summary: { label: t("library.typeEarnings"),  emoji: "📈" },
    upload:           { label: t("library.typeUpload"),    emoji: "📎" },
    bookmark:         { label: t("library.typeBookmark"),  emoji: "🔖" },
  };
}

interface LibraryItem {
  id: string;
  item_type: string;
  ticker: string | null;
  title: string;
  body: string | null;
  source: "user" | "ai";
  entity_refs?: VaultEntityRef[];
  created_at: string;
}

function parseEntityRefsInput(raw: string): VaultEntityRef[] {
  return Array.from(
    new Set(raw.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean)),
  ).map((value) => ({ type: "ticker" as const, value }));
}

export default function LibraryScreen() {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const TYPE_META = getTypeMeta(t);

  const [items, setItems] = useState<LibraryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  // Fase 2D (Financial Intelligence Graph) — Portfolio/Radar deep-link
  // here with ?ticker=X once a parity panel exists on mobile too (not yet
  // built this increment — see Fase 2D report); accepting the param now
  // means the glue is already in place whenever that panel ships.
  const { ticker: tickerParam } = useLocalSearchParams<{ ticker?: string }>();
  const [tickerFilter, setTickerFilter] = useState<string | null>(tickerParam ?? null);
  const [facets, setFacets] = useState<{ item_types: { value: string; count: number }[]; tickers: { value: string; count: number }[] }>({ item_types: [], tickers: [] });

  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formType, setFormType] = useState<ItemType>("note");
  const [formTitle, setFormTitle] = useState("");
  const [formBody, setFormBody] = useState("");
  const [formTicker, setFormTicker] = useState("");
  const [formEntityRefs, setFormEntityRefs] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(handle);
  }, [q]);

  const load = useCallback(async (offset: number, append: boolean) => {
    if (append) setLoadingMore(true); else setLoading(true);
    try {
      const res = await libraryApi.list({
        ticker: tickerFilter || undefined,
        item_type: typeFilter || undefined,
        q: debouncedQ || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      const page = res.data?.items || [];
      setItems((prev) => (append ? [...prev, ...page] : page));
      setTotal(res.data?.total ?? page.length);
    } catch {
      // keep whatever was already loaded
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [tickerFilter, typeFilter, debouncedQ]);

  const loadFacets = useCallback(() => {
    libraryApi.facets().then((res) => setFacets(res.data)).catch(() => {});
  }, []);

  useFocusEffect(useCallback(() => { load(0, false); loadFacets(); }, [load, loadFacets]));
  useEffect(() => { load(0, false); }, [debouncedQ, typeFilter, tickerFilter]); // eslint-disable-line react-hooks/exhaustive-deps

  const resetForm = () => {
    setFormType("note"); setFormTitle(""); setFormBody(""); setFormTicker(""); setFormEntityRefs("");
  };

  const handleAdd = async () => {
    if (!formTitle.trim()) return;
    setSaving(true);
    try {
      const entityRefs = parseEntityRefsInput(formEntityRefs);
      const res = await libraryApi.save({
        item_type: formType,
        title: formTitle.trim(),
        body: formBody.trim() || undefined,
        ticker: formTicker.trim() || undefined,
        source: "user",
        entity_refs: entityRefs,
      });
      setItems((prev) => [
        {
          id: res.data.id, item_type: formType, title: formTitle.trim(), body: formBody.trim() || null,
          ticker: formTicker.trim() ? formTicker.trim().toUpperCase() : null, source: "user",
          entity_refs: entityRefs, created_at: new Date().toISOString(),
        },
        ...prev,
      ]);
      setTotal((n) => n + 1);
      resetForm();
      setAdding(false);
      loadFacets();
    } catch {
      Alert.alert(t("library.error"), t("library.saveErrorMsg"));
    } finally {
      setSaving(false);
    }
  };

  const startEdit = (item: LibraryItem) => {
    setEditingId(item.id);
    setFormTitle(item.title);
    setFormBody(item.body || "");
    setFormEntityRefs((item.entity_refs || []).map((r) => r.value).join(", "));
    setAdding(false);
  };

  const handleSaveEdit = async () => {
    if (!editingId || !formTitle.trim()) return;
    setSaving(true);
    try {
      const entityRefs = parseEntityRefsInput(formEntityRefs);
      await libraryApi.update(editingId, {
        title: formTitle.trim(),
        body: formBody.trim() || undefined,
        entity_refs: entityRefs,
      });
      setItems((prev) => prev.map((i) => (
        i.id === editingId ? { ...i, title: formTitle.trim(), body: formBody.trim() || null, entity_refs: entityRefs } : i
      )));
      setEditingId(null);
      resetForm();
      loadFacets();
    } catch {
      Alert.alert(t("library.error"), t("library.saveErrorMsg"));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = (id: string) => {
    Alert.alert(t("library.deleteTitle"), t("library.deleteConfirmMsg"), [
      { text: t("library.cancel"), style: "cancel" },
      {
        text: t("library.delete"), style: "destructive",
        onPress: async () => {
          const removed = items.find((i) => i.id === id);
          setItems((prev) => prev.filter((i) => i.id !== id));
          setTotal((n) => Math.max(0, n - 1));
          try {
            await libraryApi.delete(id);
            loadFacets();
          } catch {
            if (removed) setItems((prev) => [...prev, removed].sort((a, b) => b.created_at.localeCompare(a.created_at)));
            setTotal((n) => n + 1);
            Alert.alert(t("library.error"), t("library.saveErrorMsg"));
          }
        },
      },
    ]);
  };

  const hasFilters = !!(debouncedQ || typeFilter || tickerFilter);
  const canLoadMore = items.length < total;

  return (
    <SafeAreaView style={[st.container, { backgroundColor: colors.bg }]}>
      <View style={st.header}>
        <Text style={[st.headerTitle, { color: colors.text }]}>{t("library.title")}</Text>
        <TouchableOpacity onPress={() => { setEditingId(null); resetForm(); setAdding((v) => !v); }}>
          <Ionicons name={adding ? "close" : "add-circle-outline"} size={24} color={colors.accentLight} />
        </TouchableOpacity>
      </View>

      <View style={[st.searchBar, { borderColor: colors.border, backgroundColor: colors.card }]}>
        <Ionicons name="search" size={14} color={colors.textMuted} />
        <TextInput
          style={[st.searchInput, { color: colors.text }]}
          value={q} onChangeText={setQ}
          placeholder={t("library.searchPlaceholder")} placeholderTextColor={colors.placeholder}
        />
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.chipsRow} contentContainerStyle={{ paddingHorizontal: 20, gap: 8 }}>
        <TouchableOpacity
          onPress={() => setTypeFilter(null)}
          style={[st.chip, { borderColor: colors.border, backgroundColor: typeFilter === null ? colors.accent : "transparent" }]}
        >
          <Text style={[st.chipText, { color: typeFilter === null ? "#fff" : colors.textMuted }]}>{t("library.allTypes")}</Text>
        </TouchableOpacity>
        {facets.item_types.map((ft) => (
          <TouchableOpacity
            key={ft.value}
            onPress={() => setTypeFilter(ft.value === typeFilter ? null : ft.value)}
            style={[st.chip, { borderColor: colors.border, backgroundColor: typeFilter === ft.value ? colors.accent : "transparent" }]}
          >
            <Text style={[st.chipText, { color: typeFilter === ft.value ? "#fff" : colors.textMuted }]}>
              {TYPE_META[ft.value]?.label || ft.value} ({ft.count})
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {facets.tickers.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={st.chipsRow} contentContainerStyle={{ paddingHorizontal: 20, gap: 8 }}>
          <TouchableOpacity
            onPress={() => setTickerFilter(null)}
            style={[st.chip, { borderColor: colors.border, backgroundColor: tickerFilter === null ? colors.accent : "transparent" }]}
          >
            <Text style={[st.chipText, { color: tickerFilter === null ? "#fff" : colors.textMuted }]}>{t("library.allTickers")}</Text>
          </TouchableOpacity>
          {facets.tickers.map((ft) => (
            <TouchableOpacity
              key={ft.value}
              onPress={() => setTickerFilter(ft.value === tickerFilter ? null : ft.value)}
              style={[st.chip, { borderColor: colors.border, backgroundColor: tickerFilter === ft.value ? colors.accent : "transparent" }]}
            >
              <Text style={[st.chipText, { color: tickerFilter === ft.value ? "#fff" : colors.textMuted }]}>{ft.value} ({ft.count})</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {hasFilters && (
        <TouchableOpacity onPress={() => { setQ(""); setTypeFilter(null); setTickerFilter(null); }} style={{ paddingHorizontal: 20, marginBottom: 4 }}>
          <Text style={[st.clearFilters, { color: colors.accentLight }]}>{t("library.clearFilters")}</Text>
        </TouchableOpacity>
      )}

      <ScrollView contentContainerStyle={st.content} showsVerticalScrollIndicator={false}>
        {adding && (
          <View style={[st.addCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[st.fieldLabel, { color: colors.textMuted }]}>{t("library.typeLabel")}</Text>
            <View style={st.typeRow}>
              {ITEM_TYPES.map((it) => (
                <TouchableOpacity
                  key={it}
                  onPress={() => setFormType(it)}
                  style={[st.chip, { borderColor: colors.border, backgroundColor: formType === it ? colors.accent : "transparent" }]}
                >
                  <Text style={[st.chipText, { color: formType === it ? "#fff" : colors.textMuted }]}>{TYPE_META[it].emoji} {TYPE_META[it].label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={[st.input, { borderColor: colors.border, color: colors.text, marginTop: 10 }]}
              value={formTitle} onChangeText={setFormTitle}
              placeholder={t("library.titlePlaceholder")} placeholderTextColor={colors.placeholder}
            />
            <TextInput
              style={[st.input, { borderColor: colors.border, color: colors.text, marginTop: 8 }]}
              value={formTicker} onChangeText={(v) => setFormTicker(v.toUpperCase())}
              placeholder={t("library.tickerPlaceholder")} placeholderTextColor={colors.placeholder} autoCapitalize="characters"
            />
            <TextInput
              style={[st.input, { borderColor: colors.border, color: colors.text, marginTop: 8 }]}
              value={formEntityRefs} onChangeText={setFormEntityRefs}
              placeholder={t("library.entityRefsPlaceholder")} placeholderTextColor={colors.placeholder} autoCapitalize="characters"
            />
            <Text style={[st.helpText, { color: colors.textDim }]}>{t("library.entityRefsHelp")}</Text>
            <TextInput
              style={[st.input, st.multiline, { borderColor: colors.border, color: colors.text, marginTop: 8 }]}
              value={formBody} onChangeText={setFormBody}
              placeholder={t("library.bodyPlaceholder")} placeholderTextColor={colors.placeholder}
              multiline numberOfLines={4}
            />
            <TouchableOpacity
              style={[st.saveBtn, { backgroundColor: colors.accent, opacity: saving || !formTitle.trim() ? 0.6 : 1 }]}
              onPress={handleAdd} disabled={saving || !formTitle.trim()}
            >
              <Text style={st.saveBtnText}>{saving ? t("library.saving") : t("library.saveButton")}</Text>
            </TouchableOpacity>
          </View>
        )}

        {loading && items.length === 0 ? (
          <ActivityIndicator style={{ marginTop: 40 }} color={colors.accentLight} />
        ) : items.length === 0 ? (
          <View style={st.empty}>
            <Text style={{ fontSize: 32, marginBottom: 8 }}>📚</Text>
            <Text style={[st.emptyText, { color: colors.textMuted }]}>
              {hasFilters ? t("library.emptyFiltered") : t("library.emptyText")}
            </Text>
          </View>
        ) : (
          items.map((item) => {
            const meta = TYPE_META[item.item_type] || { label: item.item_type, emoji: "📄" };
            const isEditing = editingId === item.id;
            const extraTickers = (item.entity_refs || []).filter((r) => r.value !== item.ticker);
            return (
              <View key={item.id} style={[st.itemCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <View style={st.itemHeader}>
                  <Text style={{ fontSize: 16 }}>{meta.emoji}</Text>
                  <View style={{ flex: 1, marginLeft: 8 }}>
                    <Text style={[st.itemTitle, { color: colors.text }]} numberOfLines={1}>{item.title}</Text>
                    <Text style={[st.itemMeta, { color: colors.textDim }]}>
                      {meta.label}{item.ticker ? ` · ${item.ticker}` : ""}{extraTickers.length > 0 ? ` +${extraTickers.map((r) => r.value).join(", ")}` : ""} · {item.source === "ai" ? t("library.generatedByAI") : t("library.yours")}
                    </Text>
                  </View>
                  <TouchableOpacity onPress={() => (isEditing ? setEditingId(null) : startEdit(item))} style={{ marginRight: 12 }}>
                    <Ionicons name={isEditing ? "close" : "pencil-outline"} size={16} color={colors.textDim} />
                  </TouchableOpacity>
                  <TouchableOpacity onPress={() => handleDelete(item.id)}>
                    <Ionicons name="trash-outline" size={16} color={colors.textDim} />
                  </TouchableOpacity>
                </View>

                {isEditing ? (
                  <View style={{ marginTop: 10 }}>
                    <TextInput
                      style={[st.input, { borderColor: colors.border, color: colors.text }]}
                      value={formTitle} onChangeText={setFormTitle}
                      placeholder={t("library.titlePlaceholder")} placeholderTextColor={colors.placeholder}
                    />
                    <TextInput
                      style={[st.input, { borderColor: colors.border, color: colors.text, marginTop: 8 }]}
                      value={formEntityRefs} onChangeText={setFormEntityRefs}
                      placeholder={t("library.entityRefsPlaceholder")} placeholderTextColor={colors.placeholder} autoCapitalize="characters"
                    />
                    <TextInput
                      style={[st.input, st.multiline, { borderColor: colors.border, color: colors.text, marginTop: 8 }]}
                      value={formBody} onChangeText={setFormBody}
                      placeholder={t("library.bodyPlaceholder")} placeholderTextColor={colors.placeholder}
                      multiline numberOfLines={4}
                    />
                    <TouchableOpacity
                      style={[st.saveBtn, { backgroundColor: colors.accent, opacity: saving || !formTitle.trim() ? 0.6 : 1 }]}
                      onPress={handleSaveEdit} disabled={saving || !formTitle.trim()}
                    >
                      <Text style={st.saveBtnText}>{saving ? t("library.saving") : t("library.saveButton")}</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  !!item.body && (
                    <Text style={[st.itemBody, { color: colors.textMuted }]} numberOfLines={3}>{item.body}</Text>
                  )
                )}
              </View>
            );
          })
        )}

        {canLoadMore && !loading && (
          <TouchableOpacity onPress={() => load(items.length, true)} style={{ paddingVertical: 14, alignItems: "center" }}>
            {loadingMore ? (
              <ActivityIndicator color={colors.accentLight} />
            ) : (
              <Text style={[st.clearFilters, { color: colors.accentLight }]}>{t("library.loadMore")}</Text>
            )}
          </TouchableOpacity>
        )}

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12 },
  headerTitle: { fontSize: 20, fontFamily: "DMSans_800ExtraBold" },
  searchBar: { flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 20, marginBottom: 10, borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8 },
  searchInput: { flex: 1, fontSize: 13 },
  chipsRow: { maxHeight: 36, marginBottom: 8 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6 },
  chipText: { fontSize: 11, fontFamily: "DMSans_700Bold" },
  typeRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  clearFilters: { fontSize: 12, fontFamily: "DMSans_700Bold" },
  content: { paddingHorizontal: 20 },
  addCard: { borderRadius: 14, borderWidth: 1, padding: 14, marginBottom: 16 },
  fieldLabel: { fontSize: 11, fontFamily: "DMSans_700Bold", marginBottom: 6 },
  input: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  multiline: { minHeight: 80, textAlignVertical: "top" },
  helpText: { fontSize: 10.5, marginTop: 4 },
  saveBtn: { borderRadius: 12, paddingVertical: 12, alignItems: "center", marginTop: 10 },
  saveBtnText: { color: "#fff", fontFamily: "DMSans_800ExtraBold", fontSize: 14 },
  empty: { alignItems: "center", paddingTop: 60, paddingHorizontal: 20 },
  emptyText: { textAlign: "center", fontSize: 13, lineHeight: 19 },
  itemCard: { borderRadius: 14, borderWidth: 1, padding: 14, marginBottom: 10 },
  itemHeader: { flexDirection: "row", alignItems: "center" },
  itemTitle: { fontSize: 14, fontFamily: "DMSans_700Bold" },
  itemMeta: { fontSize: 11, marginTop: 2 },
  itemBody: { fontSize: 12, marginTop: 8, lineHeight: 17 },
});
