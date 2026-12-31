// Nuvos Radar Mobile — navegación entre fases + encabezado (Fase 2,
// rediseño visual Fase 12, 2026-12-10). La navegación funcional (8
// rutas, `router.replace`, independencia entre fases) NO cambió —
// solo la presentación: píldoras con ícono + color activo con
// gradiente verde (igual que Web's TabNav real, que usa
// `var(--grad-green)`/`var(--shadow-accent-sm)` para el estado
// activo), y un encabezado con identidad real de la empresa (avatar +
// nombre + ticker/bolsa/sector + precio) en vez de solo el ticker en
// texto plano — Web muestra este mismo bloque en las 8 vistas, Mobile
// antes solo lo mostraba en Resumen.
import React, { useState } from "react";
import { ScrollView, Text, TouchableOpacity, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import StockAvatar from "../StockAvatar";
import { fmtPrice, fmtChange, fmtPct, changeColor, type CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import { RADAR_PHASES, RADAR_PHASE_LABELS, radarPhasePath, type RadarPhase } from "../../lib/radarPhaseRoutes";
import { RADAR_RADIUS, RADAR_TYPE, type RadarColors } from "./design/radarTheme";
import RadarExportModal from "./RadarExportModal";

const PHASE_ICON: Record<RadarPhase, keyof typeof Ionicons.glyphMap> = {
  resumen: "grid-outline",
  "entender-negocio": "cube-outline",
  "entender-industria": "layers-outline",
  "riesgos-a-vigilar": "alert-circle-outline",
  "conocer-liderazgo": "people-outline",
  "construir-tesis": "create-outline",
  "entender-finanzas": "trending-up-outline",
  "entender-valuacion": "locate-outline",
};

export function RadarJourneyNav({
  ticker,
  activePhase,
  colors,
}: {
  ticker: string;
  activePhase: RadarPhase;
  colors: RadarColors;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 0 }}
      contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingVertical: 10, alignItems: "center" }}
    >
      {RADAR_PHASES.map((phase) => {
        const active = phase === activePhase;
        const pill = (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 10, borderRadius: RADAR_RADIUS.pill }}>
            <Ionicons name={PHASE_ICON[phase]} size={14} color={active ? "#04140c" : colors.sub} />
            <Text
              numberOfLines={1}
              style={{ fontSize: 12.5, lineHeight: 16, fontWeight: active ? "800" : "600", color: active ? "#04140c" : colors.sub }}
            >
              {RADAR_PHASE_LABELS[phase]}
            </Text>
          </View>
        );
        return (
          <TouchableOpacity
            key={phase}
            onPress={() => { if (!active) router.replace(radarPhasePath(ticker, phase) as any); }}
            activeOpacity={0.85}
            style={{ flexShrink: 0 }}
          >
            {active ? (
              <LinearGradient colors={[colors.accent, colors.accentLight]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: RADAR_RADIUS.pill }}>
                {pill}
              </LinearGradient>
            ) : (
              <View style={{ borderRadius: RADAR_RADIUS.pill, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
                {pill}
              </View>
            )}
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

/** Encabezado real de la empresa (avatar + nombre + ticker·bolsa·sector
 * + precio) — el mismo bloque que Web muestra en las 8 vistas. `data`
 * es opcional: mientras el diagnóstico financiero carga/falla, se
 * muestra una versión mínima (solo el ticker), nunca un dato
 * fabricado. */
export function RadarHeader({
  ticker,
  data,
  colors,
  onBack,
}: {
  ticker: string;
  data?: CompanyDiagnosticData | null;
  colors: RadarColors;
  onBack: () => void;
}) {
  const { i18n } = useTranslation();
  const [exportOpen, setExportOpen] = useState(false);
  const valuation = data?.valuation;
  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <TouchableOpacity
          onPress={onBack}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="chevron-back" size={18} color={colors.text} />
        </TouchableOpacity>
        {data ? (
          <>
            <StockAvatar ticker={ticker} size={40} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: RADAR_TYPE.h1, fontWeight: "900", color: colors.text, letterSpacing: -0.3 }} numberOfLines={1}>{data.companyName}</Text>
              <Text style={{ fontSize: 11.5, color: colors.sub, marginTop: 1 }} numberOfLines={1}>
                {ticker} · {data.exchange}{data.sector ? ` · ${data.sector}` : ""}
              </Text>
            </View>
            {valuation?.currentPrice != null && (
              <View style={{ alignItems: "flex-end" }}>
                <Text style={{ fontSize: RADAR_TYPE.body, fontWeight: "900", color: colors.text }}>{fmtPrice(valuation.currentPrice)}</Text>
                {valuation.currentPriceChange != null && valuation.currentPriceChangePercent != null && (
                  <Text style={{ fontSize: 10.5, fontWeight: "800", color: changeColor(valuation.currentPriceChange) }}>
                    {fmtChange(valuation.currentPriceChange)} ({fmtPct(valuation.currentPriceChangePercent)})
                  </Text>
                )}
              </View>
            )}
          </>
        ) : (
          <Text style={{ fontSize: RADAR_TYPE.h1, fontWeight: "900", color: colors.text, letterSpacing: 0.3 }}>{ticker}</Text>
        )}
        <TouchableOpacity
          onPress={() => setExportOpen(true)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
        >
          <Ionicons name="download-outline" size={18} color={colors.text} />
        </TouchableOpacity>
      </View>
      <RadarExportModal visible={exportOpen} onClose={() => setExportOpen(false)} ticker={ticker} lang={i18n.language} />
    </View>
  );
}
