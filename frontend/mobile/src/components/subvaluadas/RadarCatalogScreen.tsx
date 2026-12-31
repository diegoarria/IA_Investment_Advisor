// Nuvos Radar Mobile — catálogo de instrumentos publicados. Migrado al
// sistema visual Institutional Luxury (2026-12-30, Diego: "Migremos
// todo lo existente a Lux", tras el carrusel Spotlight) — mismo patrón
// que las 8 fases de la ficha y el propio Spotlight: capa visual
// reemplazada, CERO cambio a los datos/lógica/predicados reales.
//
// Historia funcional (se conserva íntegra): porting de Web's Radar
// landing redesign (Fase 5, 2026-12-29 — subvaluadas/page.tsx +
// RadarHero/RadarFeaturedCards/RadarIndustryCards/RadarExploreGrid/
// RadarResultCard/RadarHowItWorks) — las 2 tarjetas de criterio
// destacado, la grilla de 6 sectores, la fila de filtros activos, la
// lista de resultados filtrados, la grilla "Empieza a explorar" y los
// pasos estáticos de cómo funciona. Mismo dato real:
// marketApi.radarDirectory()'s RadarDirectoryEntry[] (compartido con la
// búsqueda por nombre/ticker de arriba), filtrado con los mismos
// predicados puros que Web (radarDirectoryChips.ts) — nunca re-derivado.
//
// La búsqueda por nombre/ticker (fetchRadarCatalog/filterCatalogEntries)
// sigue funcionando exactamente igual — las secciones de descubrimiento
// debajo solo se muestran mientras el cuadro de búsqueda está vacío
// (el mismo split "buscar O explorar" que Web tiene implícito vía su
// propio estado query/searchTriggered).
import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Dimensions, SafeAreaView, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";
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
  pickRadarExploreEntries, pickRadarSpotlightEntries, type RadarChipCriterion, type RadarDirectoryEntry, type RadarDirectoryPayload,
} from "../../lib/radarDirectoryChips";
import { LuxCard, LuxSectionLabel, LuxEmptyState, LuxSkeletonBlock, LuxBadge } from "./luxproto/LuxPrimitives";
import { luxColorsFor, luxRgba, LUX_FONT, LUX_TYPE, LUX_SPACE, LUX_RADIUS, type LuxColors } from "./luxproto/luxTheme";

const SECTOR_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  Energy: "flash-outline",
  Technology: "hardware-chip-outline",
  Healthcare: "pulse-outline",
  Utilities: "flash-outline",
  Industrials: "construct-outline",
  Materials: "layers-outline",
};

function ResultCard({ entry, colors, t, onPress }: { entry: RadarDirectoryEntry; colors: LuxColors; t: (k: string, o?: Record<string, unknown>) => string; onPress: () => void }) {
  return (
    <TouchableOpacity onPress={onPress} activeOpacity={0.85}>
      <LuxCard colors={colors} style={{ marginHorizontal: 0, marginTop: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <StockAvatar ticker={entry.ticker} size={38} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }} numberOfLines={1}>{entry.ticker}</Text>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub }} numberOfLines={1}>{entry.name}</Text>
          </View>
          {entry.valuation_verdict === "undervalued" && entry.mos_pct !== null && (
            <LuxBadge label={`+${entry.mos_pct.toFixed(0)}%`} color={colors.up} bg={luxRgba(colors.up, 0.14)} />
          )}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
          <View>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: colors.textMuted, textTransform: "uppercase" }}>{t("subvaluadas.chips.priceLabel")}</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text, marginTop: 1 }}>
              {entry.price !== null ? `$${entry.price.toFixed(2)}` : "—"}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: colors.textMuted, textTransform: "uppercase" }}>{t("subvaluadas.chips.scoreLabel")}</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: entry.score_nuvos !== null ? colors.gold : colors.textMuted, marginTop: 1 }}>
              {entry.score_nuvos !== null ? entry.score_nuvos : "—"}
            </Text>
          </View>
        </View>
      </LuxCard>
    </TouchableOpacity>
  );
}

const SPOTLIGHT_CARD_WIDTH = Math.round(Dimensions.get("window").width * 0.74);
const SPOTLIGHT_CARD_GAP = 12;

/** Una empresa real con el mayor margen de seguridad confirmado —
 * nunca rotación aleatoria ni personalización inventada (ver
 * pickRadarSpotlightEntries). */
function SpotlightCard({ entry, colors, onPress }: { entry: RadarDirectoryEntry; colors: LuxColors; onPress: () => void }) {
  return (
    <TouchableOpacity activeOpacity={0.88} onPress={onPress} style={{ width: SPOTLIGHT_CARD_WIDTH, marginRight: SPOTLIGHT_CARD_GAP }}>
      <LuxCard colors={colors} elevated tint={colors.accent} style={{ marginHorizontal: 0, marginTop: 0 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <StockAvatar ticker={entry.ticker} size={36} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }} numberOfLines={1}>{entry.ticker}</Text>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, color: colors.textSub }} numberOfLines={1}>{entry.name}</Text>
          </View>
          {entry.score_nuvos !== null && (
            <View style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: LUX_RADIUS.pill, backgroundColor: luxRgba(colors.gold, 0.16) }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11, color: colors.gold }}>{entry.score_nuvos}</Text>
            </View>
          )}
        </View>
        <Text style={{ fontFamily: LUX_FONT.display, fontSize: LUX_TYPE.display - 4, color: colors.accent, marginTop: 14 }}>
          +{(entry.mos_pct as number).toFixed(0)}%
        </Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 2 }}>
          por debajo de su valor real
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
          <View>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: colors.textMuted, textTransform: "uppercase" }}>Precio</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, marginTop: 1 }}>
              {entry.price !== null ? `$${entry.price.toFixed(2)}` : "—"}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: colors.textMuted, textTransform: "uppercase" }}>Valor estimado</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, marginTop: 1 }}>
              {entry.intrinsic_value_base !== null ? `$${entry.intrinsic_value_base.toFixed(2)}` : "—"}
            </Text>
          </View>
        </View>
      </LuxCard>
    </TouchableOpacity>
  );
}

export function RadarCatalogScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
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
  const spotlightEntries = useMemo(() => pickRadarSpotlightEntries(entries), [entries]);
  const hasActiveFilters = !!activeSector || activeCriteria.size > 0;

  const selectSector = (value: string) => setActiveSector((cur) => (cur === value ? null : value));
  const clearFilters = () => { setActiveSector(null); setActiveCriteria(new Set()); };

  const showingSearch = query.trim().length > 0;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: LUX_SPACE.lg, paddingTop: 8, paddingBottom: 14 }}>
        <TouchableOpacity
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home" as any))}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="chevron-back" size={18} color={colors.text} />
        </TouchableOpacity>
        <View>
          <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 20, color: colors.text, letterSpacing: -0.3 }}>Nuvos Radar</Text>
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, color: colors.textSub, marginTop: 1 }}>Análisis guiado por empresa</Text>
        </View>
      </View>

      {(state.status === "ready" || state.status === "empty") && (
        <View style={{ paddingHorizontal: LUX_SPACE.lg, marginBottom: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, height: 46, borderRadius: LUX_RADIUS.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, paddingHorizontal: 15 }}>
            <Ionicons name="search" size={16} color={colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Buscar empresa o ticker…"
              placeholderTextColor={colors.textMuted}
              autoCorrect={false}
              style={{ flex: 1, fontFamily: LUX_FONT.bodyRegular, fontSize: 14, color: colors.text }}
            />
            {query.length > 0 && (
              <TouchableOpacity onPress={() => setQuery("")} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}>
                <Ionicons name="close-circle" size={16} color={colors.textMuted} />
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}

      {state.status === "loading" && (
        <View style={{ paddingHorizontal: LUX_SPACE.lg, gap: 10 }}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <LuxSkeletonBlock colors={colors} height={36} width={36} radius={18} />
              <View style={{ flex: 1, gap: 6 }}>
                <LuxSkeletonBlock colors={colors} height={13} width="40%" />
                <LuxSkeletonBlock colors={colors} height={11} width="65%" />
              </View>
            </View>
          ))}
        </View>
      )}

      {state.status === "error" && (
        <LuxEmptyState
          icon="cloud-offline-outline" tint={colors.down} colors={colors}
          title="No se pudo cargar el catálogo"
          subtitle={state.message}
          onRetry={retry}
        />
      )}

      {state.status === "empty" && (
        <LuxEmptyState
          icon="telescope-outline" colors={colors}
          title="Catálogo no disponible"
          subtitle="No hay instrumentos publicados por ahora — vuelve a intentarlo en un momento."
          onRetry={retry}
        />
      )}

      {state.status === "ready" && showingSearch && (
        <ScrollView contentContainerStyle={{ paddingHorizontal: LUX_SPACE.lg, paddingBottom: 40 }}>
          {filtered.length === 0 ? (
            // Paridad Web (subvaluadas/page.tsx's handleSearch/
            // resolveCompanyQuery): cuando el ticker/nombre no está en el
            // catálogo curado, Web nunca deja la búsqueda en un callejón
            // sin salida — cae al análisis rápido antiguo. Mobile ya tenía
            // toda esa lógica de resolución (TickerEntryResolver en
            // app/subvaluadas/index.tsx vía ?ticker=), solo le faltaba este
            // botón para llegar a ella desde una búsqueda sin resultados.
            <View style={{ alignItems: "center", marginTop: 28, gap: 14 }}>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 14, color: colors.textMuted, textAlign: "center" }}>
                {t("subvaluadas.catalogSearch.noMatch", { query })}
              </Text>
              <TouchableOpacity
                onPress={() => router.push(`/subvaluadas?ticker=${encodeURIComponent(query.trim())}` as any)}
                activeOpacity={0.85}
                style={{ borderRadius: LUX_RADIUS.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1, paddingHorizontal: 18, paddingVertical: 11 }}
              >
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text }}>
                  {t("subvaluadas.catalogSearch.quickAnalysisCta", { query })}
                </Text>
              </TouchableOpacity>
            </View>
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
                  <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }} numberOfLines={1}>{entry.ticker}</Text>
                  <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 1 }} numberOfLines={1}>{entry.officialName}</Text>
                </View>
                <Ionicons name="chevron-forward" size={17} color={colors.textMuted} />
              </TouchableOpacity>
            ))
          )}
        </ScrollView>
      )}

      {state.status === "ready" && !showingSearch && (
        <ScrollView contentContainerStyle={{ paddingHorizontal: LUX_SPACE.lg, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
          {/* Spotlight — el mayor margen de seguridad real confirmado,
              nunca rotación aleatoria ni personalización inventada (ver
              pickRadarSpotlightEntries). Omitido por completo si no hay
              al menos 3 empresas que cumplan el criterio real. */}
          {spotlightEntries.length > 0 && (
            <View style={{ marginHorizontal: -LUX_SPACE.lg, marginBottom: 22 }}>
              <View style={{ marginHorizontal: LUX_SPACE.lg, marginBottom: 12 }}>
                <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 16, color: colors.text }}>Las más baratas frente a su valor real</Text>
                <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 2 }}>
                  Negocios sólidos que hoy cuestan mucho menos de lo que realmente valen.
                </Text>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: LUX_SPACE.lg }}
                decelerationRate="fast"
                snapToInterval={SPOTLIGHT_CARD_WIDTH + SPOTLIGHT_CARD_GAP}
                snapToAlignment="start"
              >
                {spotlightEntries.map((e) => (
                  <SpotlightCard key={e.ticker} entry={e} colors={colors} onPress={() => openInstrument(e.ticker)} />
                ))}
              </ScrollView>
            </View>
          )}

          {/* Featured criterion cards — real counts, same predicates the
              chip filter below uses. */}
          <View style={{ flexDirection: "row", gap: 10, marginBottom: 22 }}>
            <TouchableOpacity
              onPress={() => { setActiveSector(null); setActiveCriteria(new Set(["undervalued"])); }}
              style={{ flex: 1 }}
            >
              <LuxCard colors={colors} style={{ marginHorizontal: 0, marginTop: 0 }}>
                <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: luxRgba(colors.accent, 0.16), marginBottom: 10 }}>
                  <Ionicons name="trending-down" size={17} color={colors.accent} />
                </View>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, marginBottom: 2 }}>{t("subvaluadas.featured.undervaluedTitle")}</Text>
                <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, lineHeight: 15.5, color: colors.textMuted, marginBottom: 8 }}>{t("subvaluadas.featured.undervaluedDesc")}</Text>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.accent }}>{t("subvaluadas.featured.count", { count: undervaluedCount })}</Text>
              </LuxCard>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setActiveSector(null); setActiveCriteria(new Set(["highQuality"])); }}
              style={{ flex: 1 }}
            >
              <LuxCard colors={colors} style={{ marginHorizontal: 0, marginTop: 0 }}>
                <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: luxRgba(colors.accent, 0.16), marginBottom: 10 }}>
                  <Ionicons name="ribbon-outline" size={17} color={colors.accent} />
                </View>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, marginBottom: 2 }}>{t("subvaluadas.featured.highQualityTitle")}</Text>
                <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, lineHeight: 15.5, color: colors.textMuted, marginBottom: 8 }}>{t("subvaluadas.featured.highQualityDesc")}</Text>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.accent }}>{t("subvaluadas.featured.count", { count: highQualityCount })}</Text>
              </LuxCard>
            </TouchableOpacity>
          </View>

          {/* Sector browse grid */}
          <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 15, color: colors.text, marginBottom: 10 }}>{t("subvaluadas.industry.title")}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, marginBottom: 22 }}>
            {RADAR_CHIP_SECTORS.map((s) => {
              const active = activeSector === s.value;
              const count = sectorCounts[s.value] ?? 0;
              return (
                <TouchableOpacity
                  key={s.value}
                  onPress={() => selectSector(s.value)}
                  style={{
                    width: "47.5%", borderRadius: LUX_RADIUS.lg, borderWidth: active ? 1.5 : 1, padding: 13,
                    borderColor: active ? colors.accent : colors.border,
                    backgroundColor: active ? luxRgba(colors.accent, 0.12) : colors.surface1,
                  }}
                >
                  <Ionicons name={SECTOR_ICON[s.value]} size={18} color={colors.accent} style={{ marginBottom: 8 }} />
                  <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text }}>{t(`subvaluadas.radarSectors.${s.labelKey}`)}</Text>
                  <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, color: colors.textMuted, marginTop: 1 }}>{t("subvaluadas.industry.count", { count })}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {/* Active filters row */}
          {hasActiveFilters && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 14 }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: colors.textMuted }}>{t("subvaluadas.chips.activeFilters")}</Text>
              {!!activeSector && (
                <LuxBadge
                  label={t(`subvaluadas.radarSectors.${RADAR_CHIP_SECTORS.find((s) => s.value === activeSector)?.labelKey}`)}
                  color={colors.up} bg={luxRgba(colors.up, 0.12)}
                />
              )}
              {Array.from(activeCriteria).map((c) => (
                <LuxBadge
                  key={c}
                  label={t(c === "undervalued" ? "subvaluadas.chips.criterionUndervalued" : "subvaluadas.chips.criterionHighQuality")}
                  color={colors.accent} bg={luxRgba(colors.accent, 0.12)}
                />
              ))}
              <TouchableOpacity onPress={clearFilters}>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: colors.textMuted, textDecorationLine: "underline" }}>{t("subvaluadas.chips.clearFilters")}</Text>
              </TouchableOpacity>
            </View>
          )}

          {hasActiveFilters ? (
            <View style={{ marginBottom: 24 }}>
              {directoryLoading ? (
                <ActivityIndicator style={{ marginTop: 24 }} color={colors.accent} />
              ) : directoryError ? (
                <LuxCard colors={colors} style={{ marginHorizontal: 0, marginTop: 0, alignItems: "center" }}>
                  <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textMuted, textAlign: "center" }}>{t("subvaluadas.chips.loadError")}</Text>
                </LuxCard>
              ) : chipResults.length === 0 ? (
                <LuxCard colors={colors} style={{ marginHorizontal: 0, marginTop: 0, alignItems: "center" }}>
                  <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.textSub, textAlign: "center" }}>
                    {activeSector
                      ? t("subvaluadas.chips.empty", { sector: t(`subvaluadas.radarSectors.${RADAR_CHIP_SECTORS.find((s) => s.value === activeSector)?.labelKey}`) })
                      : t("subvaluadas.chips.emptyNoSector")}
                  </Text>
                </LuxCard>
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
                  <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 15, color: colors.text, marginBottom: 10 }}>{t("subvaluadas.explore.title")}</Text>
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
                  <LuxCard key={step.titleKey} colors={colors} style={{ marginHorizontal: 0, marginTop: 0 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
                      <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: luxRgba(colors.accent, 0.16) }}>
                        <Ionicons name={step.icon} size={15} color={colors.accent} />
                      </View>
                      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 10.5, color: colors.textDim }}>{String(i + 1).padStart(2, "0")}</Text>
                    </View>
                    <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13.5, color: colors.text, marginBottom: 2 }}>{t(step.titleKey)}</Text>
                    <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, lineHeight: 16.5, color: colors.textMuted }}>{t(step.descKey)}</Text>
                  </LuxCard>
                ))}
              </View>
            </>
          )}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
