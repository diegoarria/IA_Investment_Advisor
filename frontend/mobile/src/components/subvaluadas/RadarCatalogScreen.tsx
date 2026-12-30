// Nuvos Radar Mobile — catálogo de instrumentos publicados (Fase 11,
// rediseño visual Fase 12, 2026-12-10). Search/filter screen parity fix
// (2026-12-29): porting Web's Radar landing redesign (Fase 5,
// 2026-12-29 — subvaluadas/page.tsx + RadarHero/RadarFeaturedCards/
// RadarIndustryCards/RadarExploreGrid/RadarResultCard/RadarHowItWorks)
// — the 2 featured-criterion cards, the 6-sector browse grid, the
// active-filter chips row, the filtered result list, the "Empieza a
// explorar" grid, and the static how-it-works steps. Same real data:
// marketApi.radarDirectory()'s RadarDirectoryEntry[] (shared with the
// name/ticker search above it), filtered via the exact same pure
// predicates as Web (radarDirectoryChips.ts) — never re-derived.
//
// The plain name/ticker search bar (fetchRadarCatalog/
// filterCatalogEntries) stays exactly as it already worked — this adds
// the discovery sections below it, shown only while the search box is
// empty (same "search OR browse" split Web's page implicitly has via
// its own query/searchTriggered state).
import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, SafeAreaView, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { router } from "expo-router";
import { useTheme } from "../../lib/ThemeContext";
import StockAvatar from "../StockAvatar";
import { marketApi } from "../../lib/api";
import { fetchRadarCatalog, clearRadarCatalogCache, type RadarCatalogState } from "../../lib/radarCatalog";
import { filterCatalogEntries } from "../../lib/radarCatalogParse";
import { radarPhasePath } from "../../lib/radarPhaseRoutes";
import {
  RADAR_CHIP_SECTORS, countBySector, filterRadarDirectoryByChips, isHighQuality, isUndervalued,
  pickRadarExploreEntries, type RadarChipCriterion, type RadarDirectoryEntry, type RadarDirectoryPayload,
} from "../../lib/radarDirectoryChips";
import { RadarEmptyState, RadarSkeletonBlock } from "./design/RadarPrimitives";
import { radarColorsFor, RADAR_RADIUS, RADAR_TYPE, type RadarColors } from "./design/radarTheme";

const SECTOR_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  Energy: "flash-outline",
  Technology: "hardware-chip-outline",
  Healthcare: "pulse-outline",
  Utilities: "flash-outline",
  Industrials: "construct-outline",
  Materials: "layers-outline",
};

function ResultCard({ entry, colors, t, onPress }: { entry: RadarDirectoryEntry; colors: RadarColors; t: (k: string, o?: Record<string, unknown>) => string; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.85}
      style={{ borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 14 }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <StockAvatar ticker={entry.ticker} size={38} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: RADAR_TYPE.body, fontWeight: "900", color: colors.text }} numberOfLines={1}>{entry.ticker}</Text>
          <Text style={{ fontSize: 12, color: colors.muted }} numberOfLines={1}>{entry.name}</Text>
        </View>
        {entry.valuation_verdict === "undervalued" && entry.mos_pct !== null && (
          <View style={{ borderRadius: 8, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: `${colors.up}22` }}>
            <Text style={{ fontSize: 12, fontWeight: "900", color: colors.up }}>+{entry.mos_pct.toFixed(0)}%</Text>
          </View>
        )}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
        <View>
          <Text style={{ fontSize: 9.5, fontWeight: "800", textTransform: "uppercase", color: colors.dim }}>{t("subvaluadas.chips.priceLabel")}</Text>
          <Text style={{ fontSize: 15, fontWeight: "900", color: colors.text, marginTop: 1 }}>
            {entry.price !== null ? `$${entry.price.toFixed(2)}` : "—"}
          </Text>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Text style={{ fontSize: 9.5, fontWeight: "800", textTransform: "uppercase", color: colors.dim }}>{t("subvaluadas.chips.scoreLabel")}</Text>
          <Text style={{ fontSize: 15, fontWeight: "900", color: entry.score_nuvos !== null ? colors.accent : colors.muted, marginTop: 1 }}>
            {entry.score_nuvos !== null ? entry.score_nuvos : "—"}
          </Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

export function RadarCatalogScreen() {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const { t } = useTranslation();
  const [state, setState] = useState<RadarCatalogState>({ status: "loading" });
  const [query, setQuery] = useState("");

  // Discovery sections data (featured/industry/explore/filters) — same
  // real radar_directory_service.py snapshot Web fetches, independent
  // of the name/ticker search bar's own fetchRadarCatalog state above.
  const [directory, setDirectory] = useState<RadarDirectoryEntry[] | null>(null);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [directoryError, setDirectoryError] = useState(false);
  const [activeSector, setActiveSector] = useState<string | null>(null);
  const [activeCriteria, setActiveCriteria] = useState<Set<RadarChipCriterion>>(new Set());

  const load = React.useCallback((forceRefresh = false) => {
    setState({ status: "loading" });
    fetchRadarCatalog({ forceRefresh }).then(setState);
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    let cancelled = false;
    setDirectoryLoading(true);
    setDirectoryError(false);
    marketApi.radarDirectory()
      .then((res) => {
        if (cancelled) return;
        const body = res.data as RadarDirectoryPayload;
        setDirectory(body.results ?? []);
      })
      .catch(() => { if (!cancelled) setDirectoryError(true); })
      .finally(() => { if (!cancelled) setDirectoryLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const retry = () => {
    clearRadarCatalogCache();
    load(true);
  };

  const openInstrument = (ticker: string) => {
    router.push(radarPhasePath(ticker, "resumen") as any);
  };

  const instruments = state.status === "ready" ? state.instruments : [];
  const filtered = filterCatalogEntries(instruments, query);

  const entries = directory ?? [];
  const undervaluedCount = useMemo(() => entries.filter(isUndervalued).length, [entries]);
  const highQualityCount = useMemo(() => entries.filter(isHighQuality).length, [entries]);
  const sectorCounts = useMemo(() => countBySector(entries), [entries]);
  const chipResults = useMemo(
    () => filterRadarDirectoryByChips(entries, activeSector, activeCriteria),
    [entries, activeSector, activeCriteria],
  );
  const exploreEntries = useMemo(() => pickRadarExploreEntries(entries), [entries]);
  const hasActiveFilters = !!activeSector || activeCriteria.size > 0;

  const toggleCriterion = (c: RadarChipCriterion) => {
    setActiveCriteria((cur) => {
      const next = new Set(cur);
      if (next.has(c)) next.delete(c); else next.add(c);
      return next;
    });
  };
  const selectSector = (value: string) => setActiveSector((cur) => (cur === value ? null : value));
  const clearFilters = () => { setActiveSector(null); setActiveCriteria(new Set()); };

  const showingSearch = query.trim().length > 0;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14 }}>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home" as any))}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="chevron-back" size={18} color={colors.text} />
        </TouchableOpacity>
        <View>
          <Text style={{ fontSize: RADAR_TYPE.h1, fontWeight: "900", color: colors.text, letterSpacing: -0.3 }}>Nuvos Radar</Text>
          <Text style={{ fontSize: 11.5, color: colors.sub, marginTop: 1 }}>Análisis guiado por empresa</Text>
        </View>
      </View>

      {(state.status === "ready" || state.status === "empty") && (
        <View style={{ paddingHorizontal: 16, marginBottom: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 46, borderRadius: RADAR_RADIUS.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 15 }}>
            <Ionicons name="search" size={16} color={colors.muted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Buscar empresa o ticker…"
              placeholderTextColor={colors.muted}
              autoCorrect={false}
              style={{ flex: 1, fontSize: RADAR_TYPE.bodySm, color: colors.text }}
            />
            {query.length > 0 && (
              <TouchableOpacity onPress={() => setQuery("")} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                <Ionicons name="close-circle" size={16} color={colors.muted} />
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      {state.status === "loading" && (
        <View style={{ paddingHorizontal: 16, gap: 10 }}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <RadarSkeletonBlock colors={colors} height={36} width={36} radius={18} />
              <View style={{ flex: 1, gap: 6 }}>
                <RadarSkeletonBlock colors={colors} height={13} width="40%" />
                <RadarSkeletonBlock colors={colors} height={11} width="65%" />
              </View>
            </View>
          ))}
        </View>
      )}

      {state.status === "error" && (
        <RadarEmptyState
          icon="cloud-offline-outline" tint={colors.down} colors={colors}
          title="No se pudo cargar el catálogo"
          subtitle={state.message}
          onRetry={retry}
        />
      )}

      {state.status === "empty" && (
        <RadarEmptyState
          icon="telescope-outline" colors={colors}
          title="Catálogo no disponible"
          subtitle="No hay instrumentos publicados por ahora — vuelve a intentarlo en un momento."
          onRetry={retry}
        />
      )}

      {state.status === "ready" && showingSearch && (
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40 }}>
          {filtered.length === 0 ? (
            <Text style={{ fontSize: RADAR_TYPE.bodySm, color: colors.muted, textAlign: "center", marginTop: 28 }}>
              Ninguna empresa publicada coincide con "{query}".
            </Text>
          ) : (
            filtered.map((entry) => (
              <TouchableOpacity
                key={entry.ticker}
                onPress={() => openInstrument(entry.ticker)}
                activeOpacity={0.75}
                style={{ flexDirection: "row", alignItems: "center", gap: 13, paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: colors.border }}
              >
                <StockAvatar ticker={entry.ticker} size={38} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: RADAR_TYPE.body, fontWeight: "800", color: colors.text }} numberOfLines={1}>{entry.ticker}</Text>
                  <Text style={{ fontSize: 12, color: colors.sub, marginTop: 1 }} numberOfLines={1}>{entry.officialName}</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color={colors.muted} />
              </TouchableOpacity>
            ))
          )}
        </ScrollView>
      )}

      {state.status === "ready" && !showingSearch && (
        <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
          {/* Featured criterion cards — real counts, same predicates the
              chip filter below uses. */}
          <View style={{ flexDirection: "row", gap: 10, marginBottom: 22 }}>
            <TouchableOpacity
              onPress={() => { setActiveSector(null); setActiveCriteria(new Set(["undervalued"])); }}
              style={{ flex: 1, borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 14 }}
            >
              <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: `${colors.accent}24`, marginBottom: 10 }}>
                <Ionicons name="trending-down" size={17} color={colors.accent} />
              </View>
              <Text style={{ fontSize: 14, fontWeight: "900", color: colors.text, marginBottom: 2 }}>{t("subvaluadas.featured.undervaluedTitle")}</Text>
              <Text style={{ fontSize: 11.5, lineHeight: 15.5, color: colors.muted, marginBottom: 8 }}>{t("subvaluadas.featured.undervaluedDesc")}</Text>
              <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>{t("subvaluadas.featured.count", { count: undervaluedCount })}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setActiveSector(null); setActiveCriteria(new Set(["highQuality"])); }}
              style={{ flex: 1, borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 14 }}
            >
              <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: `${colors.accent}24`, marginBottom: 10 }}>
                <Ionicons name="ribbon-outline" size={17} color={colors.accent} />
              </View>
              <Text style={{ fontSize: 14, fontWeight: "900", color: colors.text, marginBottom: 2 }}>{t("subvaluadas.featured.highQualityTitle")}</Text>
              <Text style={{ fontSize: 11.5, lineHeight: 15.5, color: colors.muted, marginBottom: 8 }}>{t("subvaluadas.featured.highQualityDesc")}</Text>
              <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>{t("subvaluadas.featured.count", { count: highQualityCount })}</Text>
            </TouchableOpacity>
          </View>

          {/* Sector browse grid */}
          <Text style={{ fontSize: 13.5, fontWeight: "900", color: colors.text, marginBottom: 10 }}>{t("subvaluadas.industry.title")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 22 }}>
            {RADAR_CHIP_SECTORS.map((s) => {
              const active = activeSector === s.value;
              const count = sectorCounts[s.value] ?? 0;
              return (
                <TouchableOpacity
                  key={s.value}
                  onPress={() => selectSector(s.value)}
                  style={{
                    width: "47.5%", borderRadius: RADAR_RADIUS.card, borderWidth: active ? 1.5 : 1, padding: 13,
                    borderColor: active ? colors.accent : colors.border,
                    backgroundColor: active ? `${colors.accent}14` : colors.card,
                  }}
                >
                  <Ionicons name={SECTOR_ICON[s.value]} size={18} color={colors.accent} style={{ marginBottom: 8 }} />
                  <Text style={{ fontSize: 13, fontWeight: "900", color: colors.text }}>{t(`subvaluadas.radarSectors.${s.labelKey}`)}</Text>
                  <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{t("subvaluadas.industry.count", { count })}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Active filters row */}
          {hasActiveFilters && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 14 }}>
              <Text style={{ fontSize: 11.5, fontWeight: "800", color: colors.muted }}>{t("subvaluadas.chips.activeFilters")}</Text>
              {!!activeSector && (
                <View style={{ borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: `${colors.up}1f` }}>
                  <Text style={{ fontSize: 11.5, fontWeight: "800", color: colors.up }}>
                    {t(`subvaluadas.radarSectors.${RADAR_CHIP_SECTORS.find((s) => s.value === activeSector)?.labelKey}`)}
                  </Text>
                </View>
              )}
              {Array.from(activeCriteria).map((c) => (
                <View key={c} style={{ borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: `${colors.accent}1f` }}>
                  <Text style={{ fontSize: 11.5, fontWeight: "800", color: colors.accent }}>
                    {t(c === "undervalued" ? "subvaluadas.chips.criterionUndervalued" : "subvaluadas.chips.criterionHighQuality")}
                  </Text>
                </View>
              ))}
              <TouchableOpacity onPress={clearFilters}>
                <Text style={{ fontSize: 11.5, fontWeight: "800", color: colors.muted, textDecorationLine: "underline" }}>{t("subvaluadas.chips.clearFilters")}</Text>
              </TouchableOpacity>
            </View>
          )}

          {hasActiveFilters ? (
            <View style={{ marginBottom: 24 }}>
              {directoryLoading ? (
                <ActivityIndicator style={{ marginTop: 24 }} color={colors.accent} />
              ) : directoryError ? (
                <View style={{ borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 20, alignItems: "center" }}>
                  <Text style={{ fontSize: 12.5, color: colors.muted, textAlign: "center" }}>{t("subvaluadas.chips.loadError")}</Text>
                </View>
              ) : chipResults.length === 0 ? (
                <View style={{ borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 24, alignItems: "center" }}>
                  <Text style={{ fontSize: 13, fontWeight: "700", color: colors.sub, textAlign: "center" }}>
                    {activeSector
                      ? t("subvaluadas.chips.empty", { sector: t(`subvaluadas.radarSectors.${RADAR_CHIP_SECTORS.find((s) => s.value === activeSector)?.labelKey}`) })
                      : t("subvaluadas.chips.emptyNoSector")}
                  </Text>
                </View>
              ) : (
                <View style={{ gap: 10 }}>
                  {chipResults.map((r) => (
                    <ResultCard key={r.ticker} entry={r} colors={colors} t={t} onPress={() => openInstrument(r.ticker)} />
                  ))}
                </View>
              )}
            </View>
          ) : (
            <>
              {exploreEntries.length > 0 && (
                <View style={{ marginBottom: 24 }}>
                  <Text style={{ fontSize: 13.5, fontWeight: "900", color: colors.text, marginBottom: 10 }}>{t("subvaluadas.explore.title")}</Text>
                  <View style={{ gap: 10 }}>
                    {exploreEntries.map((e) => (
                      <ResultCard key={e.ticker} entry={e} colors={colors} t={t} onPress={() => openInstrument(e.ticker)} />
                    ))}
                  </View>
                </View>
              )}

              {/* How it works — static, no data dependency */}
              <View style={{ gap: 10, marginBottom: 24 }}>
                {([
                  { icon: "search-outline" as const, titleKey: "subvaluadas.howItWorks.discoverTitle", descKey: "subvaluadas.howItWorks.discoverDesc" },
                  { icon: "trending-up-outline" as const, titleKey: "subvaluadas.howItWorks.analyzeTitle", descKey: "subvaluadas.howItWorks.analyzeDesc" },
                  { icon: "bulb-outline" as const, titleKey: "subvaluadas.howItWorks.understandTitle", descKey: "subvaluadas.howItWorks.understandDesc" },
                ]).map((step, i) => (
                  <View key={step.titleKey} style={{ borderRadius: RADAR_RADIUS.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 14 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
                      <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: `${colors.accent}24` }}>
                        <Ionicons name={step.icon} size={15} color={colors.accent} />
                      </View>
                      <Text style={{ fontSize: 10.5, fontWeight: "900", color: colors.dim }}>{String(i + 1).padStart(2, "0")}</Text>
                    </View>
                    <Text style={{ fontSize: 13.5, fontWeight: "900", color: colors.text, marginBottom: 2 }}>{t(step.titleKey)}</Text>
                    <Text style={{ fontSize: 12, lineHeight: 16.5, color: colors.muted }}>{t(step.descKey)}</Text>
                  </View>
                ))}
              </View>
            </>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
