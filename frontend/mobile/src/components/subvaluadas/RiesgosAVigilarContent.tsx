// Nuvos Radar Mobile — Riesgos a vigilar (Fase 6, parity audit,
// 2026-12-09; rediseño visual Fase 12, 2026-12-10; rediseño visual
// profundo, 2026-12-15 — imagen de referencia de Diego: fondo
// #020C06, verde #16A34A dominante). Reference: frontend/web/src/
// components/subvaluadas/VigilarRiesgosPreview.tsx — the REAL
// production component for this phase. Deliberately NOT
// RiesgosPreview.tsx (dev-only/orphaned, confirmed in the Fase-0 parity
// audit and explicitly excluded by this phase's own instruction).
//
// Real finding from inspecting Web's production file line-by-line: its
// own "Ver todos los riesgos en la pestaña Riesgos →" link is
// hardcoded to `/subvaluadas/resumen-preview/${ticker}/riesgos` —
// the dev-only admin/preview route tree — regardless of whether the
// page is running in production or dev (unlike every other link on
// this same screen, which correctly uses `basePath`). A real
// production user tapping that link would be sent to a route that
// isn't meant for them. This looks like a genuine, pre-existing dead
// link in Web (out of scope to fix here, per this phase's own
// instruction not to modify Web) — DELIBERATELY NOT reproduced on
// Mobile: there is no real "ver todos los riesgos" destination to link
// to in production today, so this phase simply doesn't render that CTA
// rather than invent/duplicate a broken one.
//
// Same endpoint as every other phase — GET /api/qualitative-content/
// {ticker}'s `risks` field, via the SAME useRadarEditorialContent hook
// already used by Resumen/Modelo de negocio/Industria. No new fetch.
//
// Visual rediseño (2026-12-15): replaces the local gold/decorative-red
// scheme (BLOCK_RED tinted every risk card's category icon the SAME
// way regardless of actual severity — purely decorative, not driven by
// a real field) with the new monochrome-green accent. The ONE place
// color still carries real meaning here is RISK_FACT_TYPE_BADGE
// (hecho/interpretación/escenario hipotético ARE the real backend
// `fact_type` field) — that stays untouched, per the new direction's
// own rule that real semantic colors are the only non-green source.
// No RadarImpactBadge here: the real `QualitativeRisk` shape has no
// alto/medio/bajo impact/materiality field to show honestly — inventing
// one would violate the "never invent data" rule this session follows
// everywhere else, so this phase stays without that badge.
import React from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useTheme } from "../../lib/ThemeContext";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import { risksForSummary, riskCategoryLabel } from "../../lib/radarEditorialFormat";
import { splitExplanation } from "../../lib/radarRiesgosFormat";
import type { QualitativeRisk, FactType } from "../../lib/types/qualitativeContent";
import { RadarCard, RadarExpandRow, RadarSourceChips, RadarLoadingSkeleton, RadarParagraphText } from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, type RadarColors } from "./design/radarTheme";

// Same real fact_type badge Resumen's own teaser uses (ResumenContent.tsx's
// RISK_FACT_TYPE_COLOR) — duplicated locally per this session's own
// established convention (every phase file duplicates small shared visual
// bits rather than cross-importing between phase files, never touching an
// already-approved phase's file to extract a shared one). Real, backend-
// driven semantic colors — the one place this phase doesn't use the green
// accent, per the new design direction's own rule.
const RISK_FACT_TYPE_BADGE: Record<FactType, { label: string; color: string; bg: string }> = {
  hecho: { label: "Hecho confirmado", color: "#ef4444", bg: "rgba(239,68,68,0.12)" },
  interpretacion: { label: "Interpretación", color: "#f59e0b", bg: "rgba(245,158,11,0.12)" },
  escenario_hipotetico: { label: "Escenario hipotético", color: "#8C97AD", bg: "rgba(140,151,173,0.1)" },
};

// Decorative category icon only — never implies severity. Same mapping
// intent as Web's _CATEGORY_ICON, using Ionicons names instead of
// porting lucide-react icons literally.
const CATEGORY_ICON: Record<string, keyof typeof Ionicons.glyphMap> = {
  competencia: "people-outline",
  regulacion: "document-text-outline",
  rentabilidad: "cash-outline",
  deuda_liquidez: "wallet-outline",
  concentracion_clientes: "person-outline",
  tecnologia_disrupcion: "hardware-chip-outline",
  ejecucion_operativa: "construct-outline",
  riesgo_sectorial: "business-outline",
};
function categoryIcon(category: string): keyof typeof Ionicons.glyphMap {
  return CATEGORY_ICON[category] ?? "help-circle-outline";
}

/** One risk — category + fact_type badge, short headline (never the
 * full dense paragraph by default), optional one-clause summary, and
 * an expand with the real remaining detail, watch_indicator (with its
 * own lower-certainty caveat), uncertainty, and sources. Exact logic
 * port of Web's RiskCard. Never omitted just because detail/
 * watch_indicator/uncertainty/source_name are individually absent —
 * only the expand control itself is hidden when NONE of those exist. */
function RiskCard({ risk, colors }: { risk: QualitativeRisk; colors: RadarColors }) {
  const { headline, summary, detail } = splitExplanation(risk.explanation);
  const hasExpand = Boolean(detail || risk.watch_indicator || risk.uncertainty || risk.source_name);
  const badge = RISK_FACT_TYPE_BADGE[risk.fact_type];
  return (
    <View style={{ borderRadius: 14, padding: 12, backgroundColor: colors.raised, marginBottom: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
        <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: hexToRgba(colors.accent, 0.14), alignItems: "center", justifyContent: "center" }}>
          <Ionicons name={categoryIcon(risk.category)} size={14} color={colors.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ fontSize: 10.5, fontWeight: "900", color: colors.sub, textTransform: "uppercase", flex: 1 }} numberOfLines={1}>
              {riskCategoryLabel(risk.category)}
            </Text>
            <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: badge.bg }}>
              <Text style={{ fontSize: 10, fontWeight: "800", color: badge.color }}>{badge.label}</Text>
            </View>
          </View>
          <Text style={{ fontSize: 14, fontWeight: "800", color: colors.text, marginTop: 4, lineHeight: 19 }}>{headline}</Text>
          {!!summary && <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 4 }}>{summary}</Text>}
        </View>
      </View>
      {hasExpand && (
        <RadarExpandRow colors={colors} label="Ver detalle y fuentes">
          {!!detail && <RadarParagraphText text={detail} style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub }} />}
          {!!risk.watch_indicator && (
            <View style={{ marginTop: detail ? 8 : 0 }}>
              <Text style={{ fontSize: 12.5, lineHeight: 18 }}>
                <Text style={{ fontWeight: "800", color: colors.text }}>Qué vigilar: </Text>
                <Text style={{ color: colors.sub }}>{risk.watch_indicator}</Text>
              </Text>
              <Text style={{ fontSize: 10.5, fontStyle: "italic", color: colors.muted, marginTop: 2 }}>
                Esto describe algo a futuro — tiene menos certeza que el resto de esta tarjeta.
              </Text>
            </View>
          )}
          {!!risk.uncertainty && (
            <View style={{ marginTop: 8 }}>
              <RadarParagraphText text={risk.uncertainty} style={{ fontSize: 11.5, fontStyle: "italic", color: colors.sub, lineHeight: 16 }} />
            </View>
          )}
          <RadarSourceChips raw={risk.source_name} colors={colors} />
        </RadarExpandRow>
      )}
    </View>
  );
}

export function RiesgosAVigilarContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const { state, retry } = useRadarEditorialContent(data.ticker);

  if (state.kind === "loading") {
    return <RadarLoadingSkeleton colors={colors} />;
  }

  if (state.kind === "unavailable") {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 12.5, color: colors.sub, flex: 1, marginRight: 10 }}>
          No pudimos cargar los riesgos editoriales por ahora.
        </Text>
        <TouchableOpacity onPress={retry}>
          <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>Reintentar</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const risks = state.editorial?.risks ?? [];

  if (risks.length === 0) {
    return (
      <RadarCard colors={colors} tint={colors.accent}>
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.sub, fontStyle: "italic" }}>
          Todavía no hay riesgos editoriales publicados para esta empresa.
        </Text>
      </RadarCard>
    );
  }

  const { shown } = risksForSummary(risks);

  return (
    <View>
      <RadarCard colors={colors} tint={colors.accent} strong>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ width: 36, height: 36, borderRadius: Math.round(36 * 0.32), alignItems: "center", justifyContent: "center", backgroundColor: hexToRgba(colors.accent, 0.14) }}>
              <Ionicons name="alert-circle-outline" size={17} color={colors.accent} />
            </View>
            <Text style={{ fontSize: 17, fontWeight: "800", color: colors.text, letterSpacing: -0.2 }}>¿Qué deberíamos vigilar?</Text>
          </View>
          <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: hexToRgba(colors.accent, 0.14) }}>
            <Text style={{ fontSize: 11.5, fontWeight: "800", color: colors.accent }}>
              {risks.length} identificado{risks.length === 1 ? "" : "s"}
            </Text>
          </View>
        </View>
        {shown.map(({ risk }, i) => <RiskCard key={i} risk={risk} colors={colors} />)}
      </RadarCard>

      <View style={{ marginHorizontal: 16, marginTop: 14, flexDirection: "row", alignItems: "center", gap: 6, justifyContent: "center" }}>
        <Ionicons name="alert-circle-outline" size={13} color={colors.muted} />
        <Text style={{ fontSize: 11.5, color: colors.sub, textAlign: "center" }}>
          Esta información es educativa y no constituye una recomendación de compra o venta.
        </Text>
      </View>
    </View>
  );
}
