// Nuvos Radar Mobile — RadarEditorialOnlyFallback gap, parity fix
// (2026-12-29). RN port of Web's RadarEditorialOnlyFallback.tsx: when
// the financial-diagnostic call fails (or hasn't resolved yet) on one
// of the 6 purely-editorial phases (resumen, entender-negocio,
// entender-industria, riesgos-a-vigilar, conocer-liderazgo,
// construir-tesis — see radarPhaseRoutes.ts's RADAR_EDITORIAL_PHASES),
// the independently-fetched editorial content must still render
// normally instead of a blocking error/empty state. entender-finanzas
// and entender-valuacion genuinely need the financial data and never
// use this.
//
// Deliberately lighter-weight than the real phase content components
// (EntenderNegocioContent, ConocerLiderazgoContent, etc.) — those all
// require `data: CompanyDiagnosticData` as a REQUIRED prop, precisely
// because they render real valuation context alongside the editorial
// narrative. This fallback renders ONLY what's actually available
// (editorial/leadership/industry, each independently optional) with
// the same honest-degradation tone as RadarEmptyState — never
// fabricated, never a placeholder standing in for real content.
import React from "react";
import { Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { riskCategoryLabel } from "../../lib/radarEditorialFormat";
import { RadarCard, RadarIconSquare } from "./design/RadarPrimitives";
import type { RadarColors } from "./design/radarTheme";
import type { QualitativeContentDraft, LeadershipTeaserData, IndustryTeaserData } from "../../lib/types/qualitativeContent";
import { flattenQualitativeText, type QualitativeSummaryValue } from "../../lib/radarParagraphFormat";

function Eyebrow({ children, colors }: { children: string; colors: RadarColors }) {
  return (
    <Text style={{ fontSize: 10.5, fontWeight: "800", letterSpacing: 0.5, textTransform: "uppercase", color: colors.muted, marginBottom: 8 }}>
      {children}
    </Text>
  );
}

function TextSection({ label, text, colors }: { label: string; text?: QualitativeSummaryValue; colors: RadarColors }) {
  const flat = flattenQualitativeText(text);
  if (!flat) return null;
  return (
    <View style={{ marginBottom: 14 }}>
      <Eyebrow colors={colors}>{label}</Eyebrow>
      <Text style={{ fontSize: 13.5, lineHeight: 20, color: colors.text }}>{flat}</Text>
    </View>
  );
}

export function RadarEditorialOnlyFallback({
  ticker,
  diagnosticErrorNote,
  editorial,
  leadership,
  industry,
  colors,
}: {
  ticker: string;
  // Optional — when the financial diagnostic simply hasn't resolved YET
  // (not failed), callers pass nothing here so this renders a neutral
  // "loading" note instead of the failure banner below. A still-pending
  // fetch is not a failure and must not look like one.
  diagnosticErrorNote?: string;
  editorial?: QualitativeContentDraft | null;
  leadership?: LeadershipTeaserData | null;
  industry?: IndustryTeaserData | null;
  colors: RadarColors;
}) {
  const ceo = leadership?.ceo;
  const competitors = industry?.competitors ?? [];

  return (
    <View style={{ paddingTop: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginHorizontal: 16 }}>
        <RadarIconSquare size={44} colors={colors}>
          <Text style={{ fontSize: 15, fontWeight: "900", color: colors.text }}>{ticker.slice(0, 2)}</Text>
        </RadarIconSquare>
        <Text style={{ fontSize: 18, fontWeight: "900", letterSpacing: -0.3, color: colors.text }}>{ticker}</Text>
      </View>

      {/* Non-blocking, secondary — the financial side failed (or is
          still loading), but it never replaces the editorial content
          below. A genuine failure gets the red-tinted note; a merely-
          pending fetch gets a neutral one — never presented as an error. */}
      {diagnosticErrorNote ? (
        <View style={{ marginHorizontal: 16, marginTop: 14, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: "rgba(239,68,68,0.08)", borderWidth: 1, borderColor: "rgba(239,68,68,0.25)" }}>
          <Text style={{ fontSize: 12, color: colors.sub }}>{diagnosticErrorNote} Esto no afecta el contenido editorial a continuación.</Text>
        </View>
      ) : (
        <View style={{ marginHorizontal: 16, marginTop: 14, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: colors.raised, borderWidth: 1, borderColor: colors.border }}>
          <Text style={{ fontSize: 12, color: colors.muted }}>Cargando el diagnóstico financiero de {ticker}… el contenido editorial ya está disponible.</Text>
        </View>
      )}

      {!!editorial && (
        <RadarCard colors={colors}>
          <TextSection label="Modelo de negocio" text={editorial.business_model_summary} colors={colors} />
          <TextSection label="Qué vende" text={editorial.sells_summary} colors={colors} />
          <TextSection label="Clientes" text={editorial.customers_summary} colors={colors} />
          <TextSection label="Ventaja competitiva" text={editorial.moat_summary} colors={colors} />
        </RadarCard>
      )}

      {!!editorial && editorial.risks.length > 0 && (
        <RadarCard colors={colors}>
          <Eyebrow colors={colors}>Riesgos a vigilar</Eyebrow>
          <View style={{ gap: 10 }}>
            {editorial.risks.map((risk, i) => (
              <View key={i}>
                <Text style={{ fontSize: 11.5, fontWeight: "800", color: colors.sub }}>{riskCategoryLabel(risk.category)}</Text>
                <Text style={{ fontSize: 13, lineHeight: 18, color: colors.text }}>{risk.explanation}</Text>
              </View>
            ))}
          </View>
        </RadarCard>
      )}

      {!!ceo?.name && (
        <RadarCard colors={colors}>
          <Eyebrow colors={colors}>Liderazgo</Eyebrow>
          <Text style={{ fontSize: 14, fontWeight: "800", color: colors.text }}>{ceo.name}</Text>
          {!!ceo.role_explanation && (
            <Text style={{ fontSize: 13, lineHeight: 18, color: colors.sub, marginTop: 4 }}>{ceo.role_explanation}</Text>
          )}
        </RadarCard>
      )}

      {competitors.length > 0 && (
        <RadarCard colors={colors}>
          <Eyebrow colors={colors}>Industria y competencia</Eyebrow>
          <View style={{ gap: 10 }}>
            {competitors.map((c, i) => (
              <Text key={i} style={{ fontSize: 13, lineHeight: 18, color: colors.text }}>
                <Text style={{ fontWeight: "800" }}>{c.segment ?? ""}: </Text>
                {(c.rivals ?? []).join(", ")}
              </Text>
            ))}
          </View>
        </RadarCard>
      )}

      {!editorial && !ceo?.name && competitors.length === 0 && (
        <View style={{ alignItems: "center", paddingVertical: 48, paddingHorizontal: 20 }}>
          <Ionicons name="document-text-outline" size={22} color={colors.muted} />
          <Text style={{ fontSize: 12.5, color: colors.sub, textAlign: "center", marginTop: 10 }}>
            Todavía no hay contenido disponible para mostrar en este momento.
          </Text>
        </View>
      )}
    </View>
  );
}
