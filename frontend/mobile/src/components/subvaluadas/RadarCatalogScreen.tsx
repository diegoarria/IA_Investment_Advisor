// Nuvos Radar Mobile — catálogo de instrumentos publicados (Fase 11,
// rediseño visual Fase 12, 2026-12-10). Misma lógica de datos
// (fetchRadarCatalog, filterCatalogEntries, caché de 5 min) — solo
// presentación, ahora con el sistema de diseño compartido.
import React, { useEffect, useState } from "react";
import { ActivityIndicator, SafeAreaView, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTheme } from "../../lib/ThemeContext";
import StockAvatar from "../StockAvatar";
import { fetchRadarCatalog, clearRadarCatalogCache, type RadarCatalogState } from "../../lib/radarCatalog";
import { filterCatalogEntries } from "../../lib/radarCatalogParse";
import { radarPhasePath } from "../../lib/radarPhaseRoutes";
import { RadarEmptyState, RadarSkeletonBlock } from "./design/RadarPrimitives";
import { radarColorsFor, RADAR_RADIUS, RADAR_TYPE } from "./design/radarTheme";

export function RadarCatalogScreen() {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const [state, setState] = useState<RadarCatalogState>({ status: "loading" });
  const [query, setQuery] = useState("");

  const load = React.useCallback((forceRefresh = false) => {
    setState({ status: "loading" });
    fetchRadarCatalog({ forceRefresh }).then(setState);
  }, []);

  useEffect(() => { load(); }, [load]);

  const retry = () => {
    clearRadarCatalogCache();
    load(true);
  };

  const openInstrument = (ticker: string) => {
    router.push(radarPhasePath(ticker, "resumen") as any);
  };

  const instruments = state.status === "ready" ? state.instruments : [];
  const filtered = filterCatalogEntries(instruments, query);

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

      {state.status === "ready" && (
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
    </SafeAreaView>
  );
}
