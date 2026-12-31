// Nuvos Radar Mobile — shell compartido de las 8 vistas (Fase 2,
// rediseño visual Fase 12, 2026-12-10). La lógica de disponibilidad
// (loading/degraded/insufficient_data/network_error/session_expired/
// auth_error/full) NO cambió — solo su presentación, ahora con el
// sistema de diseño compartido (RadarEmptyState/RadarLoadingSkeleton)
// y un encabezado con identidad real de la empresa, no solo el ticker.
import React, { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../../lib/ThemeContext";
import { useRadarDiagnostic } from "../../lib/useRadarDiagnostic";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import { hasEditorialFallbackContent } from "../../lib/radarEditorialState";
import { useAppStore } from "../../lib/profileStore";
import { RadarHeader, RadarJourneyNav } from "./RadarJourneyNav";
import { RadarEmptyState, RadarLoadingSkeleton, RadarButton, RadarSkeletonBlock } from "./design/RadarPrimitives";
import { RadarEditorialOnlyFallback } from "./RadarEditorialOnlyFallback";
import { radarColorsFor } from "./design/radarTheme";
import PaywallModal from "../PaywallModal";
import { isRadarEditorialPhase, type RadarPhase } from "../../lib/radarPhaseRoutes";
import type { RadarDiagnosticState } from "../../lib/radarDiagnosticState";
import type { RadarEditorialState } from "../../lib/radarEditorialState";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";

// Nuvos Radar Freemium weekly-unlock gate, Mobile parity fix (2026-12-29):
// mirrors Web's RadarLockedOverlay (RadarPremiumGate.tsx) — a locked
// ficha never shows real content (there is none to show: the backend's
// locked_teaser() carries only ticker/name/sector), just a blurred
// placeholder + a centered lock card, with the SAME PaywallModal every
// other locked feature in this app uses, auto-opened 2s after mount
// (same delay Diego specified for Web). The 8-phase RadarJourneyNav
// above this in the tree keeps rendering regardless — a locked user can
// still see/navigate every phase, each independently re-checking access
// on its own fetch, same as Web.
function RadarLockedState({
  colors, name, sector, remaining,
}: { colors: ReturnType<typeof radarColorsFor>; name: string | null; sector: string | null; remaining: number }) {
  const { t } = useTranslation();
  const [paywallOpen, setPaywallOpen] = useState(false);
  const profile = useAppStore((s) => s.profile);
  const guest = !profile;

  useEffect(() => {
    const timer = setTimeout(() => setPaywallOpen(true), 2000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <View style={{ position: "relative" }}>
      <View importantForAccessibility="no-hide-descendants" style={{ paddingTop: 8, opacity: 0.35 }} pointerEvents="none">
        <View style={{ marginHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 12 }}>
          <RadarSkeletonBlock colors={colors} height={52} width={52} radius={26} />
          <View style={{ flex: 1, gap: 8 }}>
            <RadarSkeletonBlock colors={colors} height={16} width="70%" />
            <RadarSkeletonBlock colors={colors} height={12} width="45%" />
          </View>
        </View>
        <RadarSkeletonBlock colors={colors} height={110} radius={22} style={{ marginHorizontal: 16, marginTop: 20 }} />
        <RadarSkeletonBlock colors={colors} height={140} radius={22} style={{ marginHorizontal: 16, marginTop: 14 }} />
      </View>
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 20 }}>
        <View style={{ width: "100%", borderRadius: 20, padding: 24, alignItems: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
          <View style={{ width: 48, height: 48, borderRadius: 14, alignItems: "center", justifyContent: "center", marginBottom: 14, backgroundColor: "rgba(212,162,76,0.14)" }}>
            <Ionicons name="lock-closed" size={20} color="#D4A24C" />
          </View>
          <Text style={{ fontSize: 17, fontWeight: "900", color: colors.text, textAlign: "center", marginBottom: 6 }}>
            {t("subvaluadas.radarLock.title")}
          </Text>
          {!!(name || sector) && (
            <Text style={{ fontSize: 12, color: colors.sub, textAlign: "center", marginBottom: 8 }} numberOfLines={1}>
              {[name, sector].filter(Boolean).join(" · ")}
            </Text>
          )}
          <Text style={{ fontSize: 13, lineHeight: 18, color: colors.muted, textAlign: "center", marginBottom: 18 }}>
            {t(guest ? "subvaluadas.radarLock.descGuest" : "subvaluadas.radarLock.desc")}
          </Text>
          <RadarButton label={t("subvaluadas.radarLock.cta")} onPress={() => setPaywallOpen(true)} colors={colors} />
        </View>
      </View>
      <PaywallModal
        visible={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        reason={t("subvaluadas.radarLock.paywallReason")}
      />
    </View>
  );
}

// RadarEditorialOnlyFallback gap (parity fix, 2026-12-29): on one of
// the 6 editorial phases, when the financial diagnostic has failed (or
// is still loading) but the independent editorial fetch has real
// content, render that instead of a blocking empty state/skeleton —
// exact same principle as Web's page.tsx (see RadarEditorialOnlyFallback
// .tsx's own doc comment, Etapa B, 2026-11-30). `errorNote` is the
// honest, phase-specific note shown non-blocking above the editorial
// content; `undefined` (the loading case) renders the neutral "still
// loading" note instead of a failure one.
function renderEditorialFallbackIfAvailable(
  editorialCtx: { ticker: string; isEditorialPhase: boolean; editorialState: RadarEditorialState },
  colors: ReturnType<typeof radarColorsFor>,
  errorNote: string | undefined,
): React.ReactNode | null {
  if (!editorialCtx.isEditorialPhase || !hasEditorialFallbackContent(editorialCtx.editorialState)) return null;
  const { editorial, leadership, industry } = editorialCtx.editorialState as Extract<RadarEditorialState, { kind: "ready" }>;
  return (
    <RadarEditorialOnlyFallback
      ticker={editorialCtx.ticker}
      diagnosticErrorNote={errorNote}
      editorial={editorial}
      leadership={leadership}
      industry={industry}
      colors={colors}
    />
  );
}

function renderBody(
  state: RadarDiagnosticState,
  colors: ReturnType<typeof radarColorsFor>,
  retry: () => void,
  renderFull: ((data: CompanyDiagnosticData) => React.ReactNode) | undefined,
  editorialCtx: { ticker: string; isEditorialPhase: boolean; editorialState: RadarEditorialState },
) {
  switch (state.kind) {
    case "loading":
      return renderEditorialFallbackIfAvailable(editorialCtx, colors, undefined) ?? <RadarLoadingSkeleton colors={colors} />;
    case "locked":
      return <RadarLockedState colors={colors} name={state.name} sector={state.sector} remaining={state.remaining} />;
    case "session_expired":
      return renderEditorialFallbackIfAvailable(editorialCtx, colors, "Tu sesión expiró.") ?? (
        <RadarEmptyState
          icon="lock-closed-outline" tint={colors.down} colors={colors}
          title="Tu sesión expiró"
          subtitle="Vuelve a iniciar sesión para continuar viendo este análisis."
          onRetry={() => router.replace("/" as any)}
          retryLabel="Iniciar sesión"
        />
      );
    case "auth_error":
      return renderEditorialFallbackIfAvailable(editorialCtx, colors, "No tienes acceso al diagnóstico financiero.") ?? (
        <RadarEmptyState
          icon="ban-outline" tint={colors.down} colors={colors}
          title="No tienes acceso a este contenido"
          subtitle="Esta sección requiere una cuenta o un plan distinto."
        />
      );
    case "network_error":
      return renderEditorialFallbackIfAvailable(editorialCtx, colors, "No se pudo cargar el diagnóstico financiero.") ?? (
        <RadarEmptyState
          icon="cloud-offline-outline" colors={colors}
          title="No se pudo cargar esta fase"
          subtitle="Revisa tu conexión e inténtalo de nuevo. Las demás fases siguen disponibles."
          onRetry={retry}
        />
      );
    case "insufficient_data":
      return renderEditorialFallbackIfAvailable(editorialCtx, colors, "No encontramos una ficha financiera completa todavía.") ?? (
        <RadarEmptyState
          icon="information-circle-outline" colors={colors}
          title="Todavía no hay suficiente información"
          subtitle="Nuvos Radar prefiere decir la verdad a inventar un dato — vuelve a intentarlo más tarde."
          onRetry={retry}
        />
      );
    case "degraded": {
      const reasonText =
        state.reason === "valuation_only"
          ? "Mostramos los datos reales disponibles; el resto de esta fase está incompleto por ahora."
          : state.reason === "unavailable"
          ? "No hay una valoración calculada todavía para este instrumento."
          : "Esta fase tiene datos parciales — nunca inventados, solo incompletos.";
      return (
        <View>
          <View style={{ marginHorizontal: 16, marginTop: 14, padding: 14, borderRadius: 16, backgroundColor: `${colors.accent}14`, borderWidth: 1, borderColor: `${colors.accent}33` }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accentLight }} />
              <View style={{ flex: 1 }}>
                <RadarDegradedNote text={reasonText} colors={colors} />
              </View>
            </View>
          </View>
          {renderFull ? renderFull(state.data) : (
            <RadarEmptyState icon="construct-outline" colors={colors} title="Contenido completo en camino" subtitle="El diseño final de esta fase llega en una próxima entrega." />
          )}
        </View>
      );
    }
    case "full":
      return renderFull ? (
        renderFull(state.data)
      ) : (
        <RadarEmptyState
          icon="construct-outline" colors={colors}
          title="Contenido completo en camino"
          subtitle="Los datos reales ya están disponibles — el diseño final de esta fase llega en una próxima entrega."
        />
      );
  }
}

function RadarDegradedNote({ text, colors }: { text: string; colors: ReturnType<typeof radarColorsFor> }) {
  return <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub }}>{text}</Text>;
}

export function RadarPhaseScreen({
  phase,
  renderFull,
}: {
  phase: RadarPhase;
  renderFull?: (data: CompanyDiagnosticData) => React.ReactNode;
}) {
  const params = useLocalSearchParams<{ ticker?: string }>();
  const ticker = (params.ticker || "").toUpperCase();
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const insets = useSafeAreaInsets();
  const { state, retry } = useRadarDiagnostic(ticker);
  const data = state.kind === "full" || state.kind === "degraded" ? state.data : null;

  // RadarEditorialOnlyFallback gap (parity fix, 2026-12-29): fetched
  // from `ticker` — a route param, known synchronously before the
  // financial diagnostic even starts — never from `data.ticker`, so a
  // failed/still-loading diagnostic can never block this independent
  // fetch. Only actually requested on the 6 editorial phases (passing
  // "" otherwise short-circuits useRadarEditorialContent's own fetch,
  // same as it does for a route with no ticker at all).
  const isEditorialPhase = isRadarEditorialPhase(phase);
  const { state: editorialState } = useRadarEditorialContent(isEditorialPhase ? ticker : "");

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
      <RadarHeader
        ticker={ticker}
        data={data}
        colors={colors}
        onBack={() => (router.canGoBack() ? router.back() : router.replace("/(tabs)/home" as any))}
      />
      <RadarJourneyNav ticker={ticker} activePhase={phase} colors={colors} />
      <ScrollView contentContainerStyle={{ paddingBottom: 48 }}>
        {!ticker ? (
          <RadarEmptyState icon="warning-outline" colors={colors} title="Instrumento no especificado" subtitle="Vuelve a buscar la empresa que quieres analizar." />
        ) : (
          renderBody(state, colors, retry, renderFull, { ticker, isEditorialPhase, editorialState })
        )}
      </ScrollView>
    </View>
  );
}
