// Nuvos Radar Mobile — Fase 11 (integración del punto de entrada,
// 2026-12-10): punto de entrada real de Radar desde la navegación
// normal de la app. Reemplaza lo que antes era, directamente, la
// pantalla antigua de 4 pilares.
//
// Flujo:
//   - Sin `ticker` en la URL (todos los accesos "planos": tab de
//     Radar, Sidebar, botón de journal.tsx) -> catálogo nuevo
//     (RadarCatalogScreen), que a su vez usa el catálogo dinámico de
//     Fase 1 — nunca una lista hardcodeada.
//   - Con `ticker` en la URL (home.tsx, journal.tsx,
//     weekly-ritual/sunday.tsx — cada uno ya conocía el ticker de
//     antemano) -> se resuelve contra ese MISMO catálogo dinámico:
//       - resuelto (uno de los instrumentos publicados) -> redirige de
//         inmediato al nuevo Radar (`/subvaluadas/radar/{ticker}`),
//         nunca a la experiencia antigua.
//       - el catálogo falla al cargar, O responde con cero instrumentos
//         de forma inesperada -> estado de error honesto con reintento
//         — NUNCA abre la pantalla antigua para ocultar ninguno de los
//         dos casos (requisito P0, fail-closed, endurecido 2026-12-10).
//       - el catálogo carga bien CON instrumentos reales, y ese ticker
//         específico no es uno de los publicados -> LegacyDiagnosticScreen
//         (el antiguo componente de 4 pilares, extraído sin cambios de
//         comportamiento) — el único caso real en el que sigue
//         teniendo sentido, para tickers fuera del universo de Radar.
//
// Ninguno de los 4 puntos de entrada existentes (home.tsx, journal.tsx,
// Sidebar.tsx, weekly-ritual/sunday.tsx, notificationRoute.ts) fue
// modificado — todos siguen navegando a "/subvaluadas" o
// "/subvaluadas?ticker=X" exactamente igual; el cambio de
// comportamiento vive enteramente aquí, en un solo lugar.
import React, { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, SafeAreaView, Text, TouchableOpacity, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../src/lib/ThemeContext";
import { fetchRadarCatalog, type RadarCatalogState } from "../../src/lib/radarCatalog";
import { decideRadarEntry } from "../../src/lib/radarEntryRouting";
import { radarPhasePath } from "../../src/lib/radarPhaseRoutes";
import { RadarCatalogScreen } from "../../src/components/subvaluadas/RadarCatalogScreen";
import { LegacyDiagnosticScreen } from "../../src/components/subvaluadas/LegacyDiagnosticScreen";

const GOLD = "#D4A24C";

function colorsFor(isDark: boolean) {
  return isDark
    ? { bg: "#0A0F1A", card: "#111A2B", text: "#EBEEF5", textSub: "#8C97AD", border: "rgba(255,255,255,0.08)" }
    : { bg: "#F4F7FB", card: "#FFFFFF", text: "#0A1628", textSub: "#304660", border: "#DCE5F0" };
}

export default function SubvaluadasEntryScreen() {
  const params = useLocalSearchParams<{ ticker?: string }>();
  const ticker = (params.ticker ?? "").trim();

  // Sin ticker: el catálogo mismo hace su propio único fetch — no se
  // duplica aquí.
  if (!ticker) return <RadarCatalogScreen />;

  return <TickerEntryResolver ticker={ticker} />;
}

/** Resuelve un ticker explícito (ya conocido por el llamador) contra
 * el catálogo dinámico, y decide si redirige al nuevo Radar o cae en
 * la pantalla antigua — ver `radarEntryRouting.ts` para la lógica pura
 * ya probada. */
function TickerEntryResolver({ ticker }: { ticker: string }) {
  const { isDark } = useTheme();
  const colors = colorsFor(isDark);
  const [catalogState, setCatalogState] = useState<RadarCatalogState>({ status: "loading" });

  const load = useCallback(() => {
    setCatalogState({ status: "loading" });
    fetchRadarCatalog().then(setCatalogState);
  }, []);

  useEffect(() => { load(); }, [load]);

  const decision = decideRadarEntry({ tickerParam: ticker, catalogState });

  useEffect(() => {
    if (decision.kind === "redirect") {
      router.replace(radarPhasePath(decision.ticker, "resumen") as any);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decision.kind, decision.kind === "redirect" ? decision.ticker : null]);

  if (decision.kind === "loading" || decision.kind === "redirect") {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, alignItems: "center", justifyContent: "center" }}>
        <ActivityIndicator size="large" color={GOLD} />
      </View>
    );
  }

  // Fail-closed, 2026-12-10: un fallo real del catálogo ("catalog_error")
  // o una respuesta vacía inesperada ("catalog_unavailable" — el fetch
  // tuvo éxito pero devolvió cero instrumentos) comparten el mismo
  // estado honesto con reintento. Ninguno de los dos cae jamás en
  // LegacyDiagnosticScreen — "no sabemos si este ticker está publicado"
  // nunca se trata como "este ticker no está publicado".
  if (decision.kind === "catalog_error" || decision.kind === "catalog_unavailable") {
    const message =
      decision.kind === "catalog_error"
        ? decision.message
        : "El catálogo de Nuvos Radar no está disponible en este momento.";
    return (
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.bg }}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 }}>
          <Ionicons name="cloud-offline-outline" size={30} color={colors.textSub} />
          <Text style={{ fontSize: 14, color: colors.textSub, textAlign: "center", marginTop: 12, marginBottom: 16 }}>{message}</Text>
          <TouchableOpacity onPress={load} style={{ backgroundColor: GOLD, paddingHorizontal: 20, paddingVertical: 11, borderRadius: 12 }}>
            <Text style={{ fontSize: 13, fontWeight: "800", color: "#0A0F1A" }}>Reintentar</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home" as any))} style={{ marginTop: 14 }}>
            <Text style={{ fontSize: 13, fontWeight: "700", color: colors.textSub }}>Volver</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  // decision.kind === "legacy" (el único caso restante aquí — "catalog"
  // nunca ocurre dentro de este componente, porque `ticker` siempre es
  // no vacío cuando se renderiza) — este ticker específico no está en
  // el catálogo dinámico, que SÍ cargó con instrumentos reales; la
  // experiencia antigua sigue siendo real y válida para él.
  if (decision.kind !== "legacy") return null;
  return <LegacyDiagnosticScreen initialTicker={decision.ticker} initialSearchTriggered />;
}
