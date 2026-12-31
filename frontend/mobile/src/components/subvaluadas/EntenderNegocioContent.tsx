// Nuvos Radar Mobile — Modelo de negocio. Rediseño "Institutional
// Luxury" (2026-12-30, rollout por etapas tras Resumen). Reference:
// frontend/web/src/components/subvaluadas/EntenderNegocioPreview.tsx
// (the REAL production component).
//
// Deliberately NOT a literal port of its JSX/CSS — a vertical,
// touch-friendly adaptation. The DATA, LOGIC and BEHAVIOR are the same
// real fields/rules Web uses:
//   - "¿Qué vende?": sells_summary (or the business-model opener) +
//     a real donut chart of revenueBreakdown + full labeled bars
//     behind an expand.
//   - "¿Cómo gana dinero?": Alphabet's real, documented two-sided ad
//     model (gated by isAlphabetIssuer, the whole issuer — not a
//     literal `ticker === "GOOGL"` check) for GOOG/GOOGL; a real
//     top-revenue-source fact for every other ticker.
//   - "¿Quiénes son sus clientes?": Alphabet's real two-sided
//     breakdown, or editorial.customers_summary for any other ticker
//     with real content — OMITTED ENTIRELY (never a blank/templated
//     card) when neither exists.
//   - "¿Por qué la eligen?": moat_summary or the top moat's real
//     explanation, with ALL moat entries' full text + sources behind
//     an expand — or an honest "no disponible todavía" fallback.
//
// Scope note / real finding from this phase's own Web inspection: Web's
// 5th block ("¿Qué necesita para operar?") renders a HARDCODED capex
// figure gated only by a risk-text regex match, not by ticker — a
// real, pre-existing bug in Web (out of scope to fix). DELIBERATELY
// OMITTED on Mobile since replicating it would mean inventing/
// mismatching a number for whichever ticker's risk text happens to
// match that regex.
import React from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { useTheme } from "../../lib/ThemeContext";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import { splitBusinessSummary } from "../../lib/radarEditorialFormat";
import { sortRevenueBreakdown, topRevenueFact } from "../../lib/radarResumenFormat";
import { isAlphabetIssuer } from "../../lib/isAlphabetIssuer";
import type { QualitativeMoat } from "../../lib/types/qualitativeContent";
import {
  LuxCard,
  LuxSectionLabel,
  LuxExpandRow,
  LuxSourceChips,
  LuxLoadingSkeleton,
  LuxDonut,
  LuxDonutLegend,
  LuxFlowSteps,
} from "./luxproto/LuxPrimitives";
import { RadarParagraphText } from "./design/RadarPrimitives";
import { luxColorsFor, luxRgba, LUX_FONT, LUX_TYPE, LUX_SPACE, type LuxColors } from "./luxproto/luxTheme";

// Misma paleta de 6 tonos verdes (variando luminosidad, nunca de hue)
// para diferenciar segmentos del donut sin introducir colores ajenos a
// la identidad de marca.
const DONUT_PALETTE = ["#16A34A", "#22C55E", "#4ADE80", "#86EFAC", "#15803D", "#0D9F55"];

function RevenueBarsDetail({ rows, colors }: { rows: { category: string; percentage: number }[]; colors: LuxColors }) {
  if (rows.length === 0) return null;
  return (
    <View>
      {rows.map((row) => (
        <View key={row.category} style={{ marginBottom: 10 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, color: colors.textSub }}>{row.category}</Text>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text }}>{row.percentage.toFixed(1)}%</Text>
          </View>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
            <View style={{ height: "100%", width: `${Math.max(0, Math.min(100, row.percentage))}%`, backgroundColor: colors.accent, borderRadius: 3 }} />
          </View>
        </View>
      ))}
      <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textMuted, marginTop: 2 }}>
        % del ingreso total más reciente reportado, por línea de negocio. Clasificación propia de Nuvos, no idéntica a los segmentos exactos del reporte oficial.
      </Text>
    </View>
  );
}

function TopRevenueFactView({ top, others, colors }: { top: { category: string; percentage: number }; others: { category: string; percentage: number }[]; colors: LuxColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
        <Text style={{ fontFamily: LUX_FONT.display, fontSize: 28, color: colors.accent }}>{top.percentage.toFixed(0)}%</Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, color: colors.textSub, flex: 1 }}>del ingreso viene de <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{top.category}</Text></Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden", marginTop: 8 }}>
        <View style={{ height: "100%", width: `${Math.min(top.percentage, 100)}%`, backgroundColor: colors.accent, borderRadius: 3 }} />
      </View>
      {others.length > 0 && (
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 8 }}>
          También genera ingresos con {others.map((r) => r.category).join(", ")}.
        </Text>
      )}
    </View>
  );
}

function AdModelDetail({ colors }: { colors: LuxColors }) {
  return (
    <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
      La persona que busca en Google no es quien le paga — Alphabet no le cobra por usar el buscador. Quien
      paga directamente es el anunciante, por el espacio publicitario. Por separado, una empresa que usa
      Google Cloud paga directamente por el cómputo que consume — un negocio distinto al de publicidad.
      Una porción menor de ingresos sí viene de una persona pagando directamente, como YouTube Premium o
      un teléfono Pixel.
    </Text>
  );
}

function MoatDetail({ moat, colors }: { moat: QualitativeMoat; colors: LuxColors }) {
  return (
    <View>
      <RadarParagraphText text={moat.explanation} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.text }} />
      {!!moat.weakening_factors && (
        <View style={{ marginTop: 8 }}>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.textSub, textTransform: "uppercase" }}>Por qué no es fácil de copiar</Text>
          <View style={{ marginTop: 2 }}>
            <RadarParagraphText text={moat.weakening_factors} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }} />
          </View>
        </View>
      )}
      {!!moat.evidence && (
        <View style={{ marginTop: 8 }}>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.textSub, textTransform: "uppercase" }}>Evidencia</Text>
          <View style={{ marginTop: 2 }}>
            <RadarParagraphText text={moat.evidence} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }} />
          </View>
        </View>
      )}
      <LuxSourceChips raw={moat.source_name} colors={colors} />
    </View>
  );
}

export function EntenderNegocioContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  const { state, retry } = useRadarEditorialContent(data.ticker);

  if (state.kind === "loading") {
    return <LuxLoadingSkeleton colors={colors} />;
  }

  if (state.kind === "unavailable") {
    return (
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 16, borderRadius: 16, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, flex: 1, marginRight: 10 }}>
          No pudimos cargar el contenido de Modelo de negocio por ahora.
        </Text>
        <TouchableOpacity onPress={retry}>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.accent }}>Reintentar</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const editorial = state.editorial;

  // Exact Web gate — this whole phase depends on real editorial content
  // and cannot be built without inventing it.
  if (!editorial) {
    return (
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 16, borderRadius: 16, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13.5, lineHeight: 19, color: colors.textSub, fontStyle: "italic" }}>
          Todavía no hay contenido editorial (publicado o en vista previa) para {data.ticker} — esta fase depende de ese
          contenido y no puede construirse sin inventar información.
        </Text>
      </View>
    );
  }

  const { opener, detail } = splitBusinessSummary(editorial.business_model_summary);
  const sortedRevenue = sortRevenueBreakdown(data.revenueBreakdown);
  const isGoogleAdModel = isAlphabetIssuer(data.ticker);
  const revenueFact = topRevenueFact(data.revenueBreakdown);
  const sellsSummary = editorial.sells_summary;
  const customersSummary = editorial.customers_summary;
  const moatSummary = editorial.moat_summary;
  const moat = editorial.moat;
  const topMoat = moat[0];
  const otherMoats = moat.slice(1);

  // Donut segments — top 5 real categories + one real "Otros" bucket IF
  // the remainder is genuinely positive (never fabricated: if the real
  // rows already sum to ~100%, no "Otros" slice is added at all).
  const topRevenue = sortedRevenue.slice(0, 5);
  const topRevenueSum = topRevenue.reduce((s, r) => s + r.percentage, 0);
  const otherPct = sortedRevenue.length > 5 ? Math.max(0, 100 - topRevenueSum) : 0;
  const donutRows = [
    ...topRevenue.map((r, i) => ({ label: r.category, value: r.percentage, color: DONUT_PALETTE[i % DONUT_PALETTE.length] })),
    ...(otherPct > 0.5 ? [{ label: "Otros", value: otherPct, color: colors.textMuted }] : []),
  ];

  return (
    <View>
      {/* Idea principal — headline real (sells_summary/opener), nunca
          una frase genérica inventada. */}
      <LuxCard colors={colors} elevated tint={colors.accent}>
        <LuxSectionLabel icon="bulb-outline" tint={colors.accent} label="Idea principal" colors={colors} />
        <RadarParagraphText text={sellsSummary || opener} style={{ fontFamily: LUX_FONT.title, fontSize: 15, lineHeight: 21, color: colors.text }} />
      </LuxCard>

      {/* Composición de ingresos — donut real, solo si hay desglose. */}
      {sortedRevenue.length > 0 && (
        <LuxCard colors={colors} tint={colors.accent}>
          <LuxSectionLabel icon="pie-chart-outline" tint={colors.accent} label="Ingresos por segmento" colors={colors} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 18 }}>
            <LuxDonut segments={donutRows} colors={colors} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <LuxDonutLegend rows={donutRows} colors={colors} />
            </View>
          </View>
          <LuxExpandRow colors={colors} label="Ver desglose completo">
            <RevenueBarsDetail rows={sortedRevenue} colors={colors} />
          </LuxExpandRow>
        </LuxCard>
      )}

      {/* ¿Qué vende? — el detalle narrativo completo del opener, cuando
          existe, detrás de un expand (ya no repite el headline de arriba). */}
      {!!opener && opener !== sellsSummary && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="cube-outline" tint={colors.accent} label="¿Qué vende?" colors={colors} />
          <RadarParagraphText text={opener} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13.5, lineHeight: 20, color: colors.textSub }} />
        </LuxCard>
      )}

      {/* ¿Cómo gana dinero? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="cash-outline" tint={colors.accent} label={isGoogleAdModel ? "¿Cómo gana dinero Google?" : "¿Cómo gana dinero?"} colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
          {isGoogleAdModel ? "Su principal negocio es la publicidad." : "Cobra directamente a sus clientes, línea de negocio por línea de negocio."}
        </Text>
        {isGoogleAdModel ? (
          <LuxFlowSteps
            colors={colors}
            steps={[{ text: "Personas usan Google" }, { text: "Empresas anuncian" }, { text: "Google cobra" }]}
          />
        ) : revenueFact ? (
          <TopRevenueFactView top={revenueFact.top} others={revenueFact.others} colors={colors} />
        ) : null}
        {(isGoogleAdModel || !!detail) && (
          <LuxExpandRow colors={colors}>
            {isGoogleAdModel && <AdModelDetail colors={colors} />}
            {!!detail && (
              <View style={{ marginTop: isGoogleAdModel ? 8 : 0 }}>
                <RadarParagraphText text={detail} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13.5, lineHeight: 20, color: colors.textSub }} />
              </View>
            )}
          </LuxExpandRow>
        )}
      </LuxCard>

      {/* ¿Quiénes son sus clientes? — omitido por completo si no hay
          contenido real (nunca una tarjeta en blanco/plantilla). */}
      {isGoogleAdModel ? (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="people-outline" tint={colors.accent} label="¿Quiénes son sus clientes?" colors={colors} />
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
            No todas las personas que usan un producto de Alphabet son, en sentido estricto, sus clientes.
          </Text>
          <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
            <View style={{ flex: 1, borderRadius: 14, padding: 12, backgroundColor: colors.surface3 }}>
              <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.textSub, textTransform: "uppercase", marginBottom: 4 }}>No le pagan directamente</Text>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 17, color: colors.text }}>Personas que usan Google Search o YouTube de forma gratuita.</Text>
            </View>
            <View style={{ flex: 1, borderRadius: 14, padding: 12, backgroundColor: luxRgba(colors.accent, 0.1), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.35) }}>
              <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10.5, color: colors.accent, textTransform: "uppercase", marginBottom: 4 }}>Sí le pagan directamente</Text>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 17, color: colors.text }}>Anunciantes, empresas clientes de Google Cloud, y personas con una suscripción (YouTube Premium) o un dispositivo (Pixel).</Text>
            </View>
          </View>
        </LuxCard>
      ) : customersSummary ? (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="people-outline" tint={colors.accent} label="¿Quiénes son sus clientes?" colors={colors} />
          <RadarParagraphText text={customersSummary} style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }} />
        </LuxCard>
      ) : null}

      {/* ¿Por qué la eligen? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="shield-checkmark-outline" tint={colors.accent} label="¿Por qué la eligen?" colors={colors} />
        {topMoat ? (
          <>
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>{moatSummary || topMoat.explanation}</Text>
            <LuxExpandRow colors={colors}>
              <MoatDetail moat={topMoat} colors={colors} />
              {otherMoats.map((m, i) => (
                <View key={i} style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <MoatDetail moat={m} colors={colors} />
                </View>
              ))}
            </LuxExpandRow>
          </>
        ) : (
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 14, lineHeight: 20, color: colors.textSub }}>Ventajas competitivas no disponibles todavía para esta empresa.</Text>
        )}
      </LuxCard>
    </View>
  );
}
