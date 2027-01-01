// Fase 9C §3/§4: Explorador de ETFs — búsqueda, categorías curadas
// (del backend, nunca inferidas en el cliente) y descubrimiento
// educativo. Mismo contrato que frontend/web/src/app/etf/page.tsx.
// Acceso: Herramientas → "Explorar ETFs" (ver portfolio.tsx), igual que
// Subvaluadas/Earnings — sin saturar la barra principal de Expo Router.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ScrollView, ActivityIndicator, StyleSheet, SafeAreaView } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme, type Colors } from "../../src/lib/ThemeContext";
import { etfApi } from "../../src/lib/api";
import { createRequestGuard } from "../../src/lib/requestGuard";
import { ticketsToFetch, hasMoreToLoad, visibleSlice } from "../../src/lib/etfCardBatching";
import EtfCard, { EtfCardSkeleton, type EtfCardData } from "../../src/components/EtfCard";
import { GlowCard, DiagEyebrow, DiagIconDot } from "../../src/components/subvaluadas/companyDiagnosticShared";
import { useAppStore } from "../../src/lib/profileStore";
import { saveOnboardingGoal } from "../../src/lib/onboardingAnalytics";

const DEBOUNCE_MS = 350;
const PAGE_SIZE = 6;
const SEARCH_PAGE_SIZE = 30;
const DISCOVERY_TICKERS = ["VOO", "QQQ", "VXUS"];
const GOLD = "#00e887";

const CATEGORY_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  mercado_amplio: "globe-outline",
  tecnologia: "hardware-chip-outline",
  salud: "medkit-outline",
  mercados_internacionales: "earth-outline",
  financiero_y_energia: "cash-outline",
  consumo_e_industria: "cart-outline",
};

type Category = { key: string; label: string; etfs: { ticker: string; label?: string }[] };

export default function EtfExplorerScreen() {
  const { t, i18n } = useTranslation();
  const { colors } = useTheme();
  const st = useMemo(() => styles(colors), [colors]);
  // Every /api/etf/* route requires a real session (no guest/public
  // counterpart exists, confirmed in backend) — without this guard a
  // guest landing here saw the screen quietly 401 into a generic error,
  // same gap web had. profile presence is the same sync auth proxy
  // app/index.tsx already uses (no synchronous SecureStore read exists).
  const profile = useAppStore((s) => s.profile);
  const isGuest = !profile;

  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ symbol: string; name?: string }[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingSearchMore, setLoadingSearchMore] = useState(false);
  const [searchOffset, setSearchOffset] = useState(0);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchError, setSearchError] = useState(false);

  const [categories, setCategories] = useState<Category[] | null>(null);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [categoriesError, setCategoriesError] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<Category | null>(null);

  // Lista de tickers "activa" en este momento (búsqueda, categoría, o
  // descubrimiento) — las tarjetas se cargan en lotes de PAGE_SIZE,
  // nunca todas de una vez (Fase 9C §7: "no realizar solicitudes
  // excesivas"). Cambiar de lista reinicia el lote visible a 0.
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [cardsByTicker, setCardsByTicker] = useState<Record<string, EtfCardData>>({});
  const [cardsLoading, setCardsLoading] = useState(false);
  const cardsGuardRef = useRef(createRequestGuard());

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (isGuest) { setCategoriesLoading(false); return; }
    setCategoriesLoading(true);
    setCategoriesError(false);
    etfApi.getCategories()
      .then((res) => setCategories(res.data?.categories ?? []))
      .catch(() => setCategoriesError(true))
      .finally(() => setCategoriesLoading(false));
  }, [isGuest]);

  useEffect(() => {
    if (isGuest) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    let cancelled = false;
    const q = query.trim();
    setSearchResults(null);
    setSearchOffset(0);
    setSearchHasMore(false);
    setSearchError(false);
    if (!q) return;
    debounceRef.current = setTimeout(() => {
      setSearching(true);
      etfApi.search(q, SEARCH_PAGE_SIZE, 0)
        .then((res) => {
          if (cancelled) return;
          const found = res.data?.results ?? [];
          setSearchResults(found);
          setSearchOffset(found.length);
          setSearchHasMore(Boolean(res.data?.has_more));
        })
        .catch(() => { if (!cancelled) { setSearchResults([]); setSearchError(true); } })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, DEBOUNCE_MS);
    return () => { cancelled = true; if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [query, isGuest]);

  // La lista "activa" de tickers por mostrar, según la vista actual.
  const activeTickers: string[] | null = query.trim()
    ? (searchResults ? searchResults.map((r) => r.symbol) : null)
    : selectedCategory
      ? selectedCategory.etfs.map((e) => e.ticker)
      : DISCOVERY_TICKERS;

  useEffect(() => { setVisibleCount(PAGE_SIZE); }, [query, selectedCategory]);

  useEffect(() => {
    if (!activeTickers || activeTickers.length === 0) return;
    const toFetch = ticketsToFetch(activeTickers, visibleCount, cardsByTicker);
    if (toFetch.length === 0) return;
    const reqId = cardsGuardRef.current.next();
    setCardsLoading(true);
    etfApi.getCards(toFetch, i18n.language === "en" ? "en" : "es")
      .then((res) => {
        if (!cardsGuardRef.current.isCurrent(reqId)) return;
        const cards: EtfCardData[] = res.data?.cards ?? [];
        setCardsByTicker((prev) => {
          const next = { ...prev };
          for (const c of cards) next[c.ticker] = c;
          return next;
        });
      })
      .catch(() => {
        if (!cardsGuardRef.current.isCurrent(reqId)) return;
        setCardsByTicker((prev) => {
          const next = { ...prev };
          for (const tk of toFetch) next[tk] = { ticker: tk, available: false };
          return next;
        });
      })
      .finally(() => { if (cardsGuardRef.current.isCurrent(reqId)) setCardsLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTickers?.join(","), visibleCount]);

  const openTicker = (ticker: string) => router.push(`/etf/${encodeURIComponent(ticker)}` as any);
  const openCompare = () => router.push("/etf/compare" as any);

  const visibleTickers = visibleSlice(activeTickers, visibleCount);
  const canLoadMore = hasMoreToLoad(activeTickers, visibleCount);

  const loadMore = async () => {
    if (cardsLoading || loadingSearchMore) return;
    if (canLoadMore) {
      setVisibleCount((n) => n + PAGE_SIZE);
      return;
    }
    const q = query.trim();
    if (!q || !searchHasMore) return;
    setLoadingSearchMore(true);
    try {
      const res = await etfApi.search(q, SEARCH_PAGE_SIZE, searchOffset);
      if (query.trim() !== q) return;
      const next = res.data?.results ?? [];
      setSearchResults((current) => [...(current ?? []), ...next]);
      setSearchOffset((current) => current + next.length);
      setSearchHasMore(Boolean(res.data?.has_more));
      setVisibleCount((current) => current + PAGE_SIZE);
    } catch {
      setSearchError(true);
    } finally {
      setLoadingSearchMore(false);
    }
  };

  if (isGuest) {
    return (
      <SafeAreaView style={st.container}>
        <View style={st.header}>
          <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </TouchableOpacity>
          <Text style={st.headerTitle}>{t("etf.explorer.title")}</Text>
          <View style={{ width: 36 }} />
        </View>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24 }}>
          <View style={{
            width: 56, height: 56, borderRadius: 18, alignItems: "center", justifyContent: "center",
            backgroundColor: `${GOLD}1a`, borderWidth: 1, borderColor: `${GOLD}40`, marginBottom: 20,
          }}>
            <Ionicons name="pie-chart-outline" size={26} color={GOLD} />
          </View>
          <Text style={{ fontSize: 19, fontFamily: "DMSans_800ExtraBold", color: colors.text, textAlign: "center", marginBottom: 8 }}>
            {t("etf.explorer.guestTitle")}
          </Text>
          <Text style={{ fontSize: 13.5, color: colors.textSub, textAlign: "center", lineHeight: 19, marginBottom: 24 }}>
            {t("etf.explorer.guestSubtitle")}
          </Text>
          <TouchableOpacity
            onPress={() => { saveOnboardingGoal("etf"); router.push("/"); }}
            style={{ backgroundColor: GOLD, paddingVertical: 14, paddingHorizontal: 28, borderRadius: 16 }}
          >
            <Text style={{ color: "#000", fontFamily: "DMSans_800ExtraBold", fontSize: 14.5 }}>{t("etf.explorer.guestCta")}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={st.container}>
      <View style={st.header}>
        <TouchableOpacity onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="chevron-back" size={22} color={colors.text} />
        </TouchableOpacity>
        <Text style={st.headerTitle}>{t("etf.explorer.title")}</Text>
        <View style={{ width: 30 }} />
      </View>

      <ScrollView contentContainerStyle={st.content} keyboardShouldPersistTaps="handled">
        {/* Paridad Web (app/etf/page.tsx's hero <section>): eyebrow + título +
            subtítulo + 3 CTAs (Lab/Comparar/Costo real) + 3 "propuestas de
            valor" numeradas — antes mobile solo tenía 3 botones de icono
            sueltos en el header, sin el resto de esta sección. */}
        <GlowCard colors={colors} tint={GOLD} strong style={{ marginBottom: 22 }}>
          <DiagEyebrow colors={colors} color={GOLD}>{t("etf.explorer.heroEyebrow")}</DiagEyebrow>
          <Text style={st.heroTitle}>{t("etf.explorer.heroTitle")}</Text>
          <Text style={st.heroSubtitle}>{t("etf.explorer.heroSubtitle")}</Text>

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 16 }}>
            <TouchableOpacity onPress={() => router.push({ pathname: "/etf/xray", params: { tab: "lab" } } as any)} style={st.heroCta} activeOpacity={0.85}>
              <Ionicons name="flask-outline" size={14} color={GOLD} />
              <Text style={st.heroCtaText}>{t("etf.explorer.labCta")}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={openCompare} style={st.heroCta} activeOpacity={0.85}>
              <Ionicons name="git-compare-outline" size={14} color={GOLD} />
              <Text style={st.heroCtaText}>{t("etf.explorer.compareCta")}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => router.push("/etf/ownership" as any)} style={st.heroCta} activeOpacity={0.85}>
              <Ionicons name="wallet-outline" size={14} color={GOLD} />
              <Text style={st.heroCtaText}>{t("etf.explorer.ownershipCta")}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => router.push("/plus/simulator" as any)} style={st.heroCta} activeOpacity={0.85}>
              <Ionicons name="trending-up-outline" size={14} color={GOLD} />
              <Text style={st.heroCtaText}>{t("etf.explorer.simulatorCta")}</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => router.push("/etf/xray" as any)} style={st.heroCta} activeOpacity={0.85}>
              <Ionicons name="pie-chart-outline" size={14} color={GOLD} />
              <Text style={st.heroCtaText}>{t("etf.explorer.xrayCta")}</Text>
            </TouchableOpacity>
          </View>

          <View style={{ gap: 8, marginTop: 16 }}>
            {(["costs", "exposure", "risk"] as const).map((key, i) => (
              <View key={key} style={st.valueRow}>
                <View style={st.valuePill}>
                  <Text style={st.valuePillText}>{i + 1}</Text>
                </View>
                <Text style={st.valueText}>{t(`etf.explorer.value.${key}`)}</Text>
              </View>
            ))}
          </View>
        </GlowCard>

        <Text style={st.subtitle}>{t("etf.explorer.subtitle")}</Text>

        <View style={[st.searchRow, { borderColor: colors.border, backgroundColor: colors.bgRaised ?? colors.card }]}>
          <Ionicons name="search" size={16} color={colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={t("etf.explorer.searchPlaceholder")}
            placeholderTextColor={colors.textMuted}
            style={{ flex: 1, color: colors.text, fontSize: 13, paddingVertical: 9 }}
            autoCapitalize="none"
          />
          {searching && <ActivityIndicator size="small" color={GOLD} />}
        </View>

        {query.trim() ? (
          <View style={{ gap: 8, marginTop: 10 }}>
            {searchError && <Text style={st.errorText}>{t("etf.explorer.searchError")}</Text>}
            {!searching && searchResults?.length === 0 && (
              <Text style={st.mutedText}>{t("etf.explorer.searchEmpty", { query: query.trim() })}</Text>
            )}
            {visibleTickers.map((tk) => (
              cardsByTicker[tk]
                ? <EtfCard key={tk} card={cardsByTicker[tk]} onPress={() => openTicker(tk)} />
                : <EtfCardSkeleton key={tk} />
            ))}
          </View>
        ) : (
          <View style={{ gap: 14, marginTop: 14 }}>
            {!selectedCategory && (
              <View style={{ gap: 8 }}>
                <Text style={st.sectionTitle}>{t("etf.explorer.categoriesTitle")}</Text>
                <Text style={st.noteText}>{t("etf.explorer.categoriesEducationalNote")}</Text>
                {categoriesLoading && (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 }}>
                    <ActivityIndicator color={GOLD} />
                    <Text style={st.mutedText}>{t("etf.explorer.categoriesLoading")}</Text>
                  </View>
                )}
                {categoriesError && <Text style={st.errorText}>{t("etf.explorer.categoriesError")}</Text>}
                {/* Paridad Web (page.tsx's GlowCard+IconSquare grid): antes
                    mobile usaba una caja plana sin la superficie "glow" ni
                    el icono dentro de un cuadro con tinte. */}
                <View style={{ gap: 8 }}>
                  {categories?.filter((cat) => cat.etfs.length > 0).map((cat) => (
                    <TouchableOpacity key={cat.key} onPress={() => setSelectedCategory(cat)} activeOpacity={0.85}>
                      <GlowCard colors={colors} tint={GOLD}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                          <DiagIconDot name={CATEGORY_ICON[cat.key] ?? "pie-chart-outline"} color={GOLD} size={40} />
                          <View style={{ flex: 1 }}>
                            <Text style={st.categoryLabel} numberOfLines={2}>{cat.label ?? t(`etf.explorer.categories.${cat.key}`)}</Text>
                            <Text style={st.categoryCount}>{cat.etfs.length} {t("etf.explorer.resultsTitle").toLowerCase()}</Text>
                          </View>
                          <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
                        </View>
                      </GlowCard>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}

            {selectedCategory && (
              <View style={{ gap: 8 }}>
                <TouchableOpacity onPress={() => setSelectedCategory(null)} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                  <Ionicons name="chevron-back" size={14} color={colors.textMuted} />
                  <Text style={st.mutedText}>{t("etf.explorer.backToCategories")}</Text>
                </TouchableOpacity>
                <Text style={st.sectionTitle}>{selectedCategory.label ?? t(`etf.explorer.categories.${selectedCategory.key}`)}</Text>
                <Text style={st.noteText}>{t("etf.explorer.categoryCuratedNote")}</Text>
                <View style={{ gap: 8 }}>
                  {visibleTickers.map((tk) => (
                    cardsByTicker[tk]
                      ? <EtfCard key={tk} card={cardsByTicker[tk]} onPress={() => openTicker(tk)} />
                      : <EtfCardSkeleton key={tk} />
                  ))}
                </View>
              </View>
            )}

            {!selectedCategory && (
              <View style={{ gap: 8 }}>
                <Text style={st.sectionTitle}>{t("etf.explorer.discoveryTitle")}</Text>
                <Text style={st.noteText}>{t("etf.explorer.discoveryNote")}</Text>
                <View style={{ gap: 8 }}>
                  {DISCOVERY_TICKERS.map((tk) => (
                    cardsByTicker[tk]
                      ? <EtfCard key={tk} card={cardsByTicker[tk]} onPress={() => openTicker(tk)} />
                      : <EtfCardSkeleton key={tk} />
                  ))}
                </View>
              </View>
            )}
          </View>
        )}

        {(canLoadMore || (query.trim() && searchHasMore)) && (
          <TouchableOpacity
            onPress={loadMore}
            disabled={cardsLoading || loadingSearchMore}
            style={[st.loadMoreBtn, { borderColor: colors.border }]}
            activeOpacity={0.8}
          >
            {(cardsLoading || loadingSearchMore)
              ? <ActivityIndicator size="small" color={GOLD} />
              : <Text style={{ color: colors.text, fontSize: 12.5, fontFamily: "DMSans_700Bold" }}>{t("etf.explorer.loadMore")}</Text>}
          </TouchableOpacity>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = (c: Colors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: c.bg },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8 },
  backBtn: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 15, fontFamily: "DMSans_800ExtraBold", color: c.text },
  content: { padding: 14, paddingBottom: 40 },
  heroTitle: { fontSize: 21, fontFamily: "DMSans_800ExtraBold", color: c.text, lineHeight: 26, marginBottom: 8 },
  heroSubtitle: { fontSize: 13, color: c.textSub, lineHeight: 19 },
  heroCta: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: `${GOLD}1f`, borderWidth: 1, borderColor: `${GOLD}66` },
  heroCtaText: { fontSize: 12, fontFamily: "DMSans_800ExtraBold", color: GOLD },
  valueRow: { flexDirection: "row", alignItems: "center", gap: 10, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 9, backgroundColor: "rgba(4,10,20,0.24)" },
  valuePill: { width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: `${GOLD}1f` },
  valuePillText: { fontSize: 10, fontFamily: "DMSans_800ExtraBold", color: GOLD },
  valueText: { fontSize: 12, fontFamily: "DMSans_600SemiBold", color: c.text, flex: 1 },
  subtitle: { fontSize: 12.5, color: c.textSub, marginBottom: 10 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10 },
  sectionTitle: { fontSize: 14, fontFamily: "DMSans_800ExtraBold", color: c.text },
  noteText: { fontSize: 11, color: c.textMuted },
  mutedText: { fontSize: 12, color: c.textMuted },
  errorText: { fontSize: 12, color: "#E0A030" },
  categoryLabel: { fontSize: 13, fontFamily: "DMSans_700Bold", color: c.text },
  categoryCount: { fontSize: 10.5, color: c.textMuted, marginTop: 2 },
  loadMoreBtn: { marginTop: 14, borderWidth: 1, borderRadius: 12, paddingVertical: 10, alignItems: "center" },
});
