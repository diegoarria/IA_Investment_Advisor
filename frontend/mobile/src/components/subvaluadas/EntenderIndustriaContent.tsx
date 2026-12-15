// Nuvos Radar Mobile — Industria (Fase 5, parity audit, 2026-12-09;
// rediseño visual Fase 12, 2026-12-10; rediseño visual profundo,
// 2026-12-15 — imagen de referencia de Diego: fondo #020C06, verde
// #16A34A dominante, mapa de competidores como visual principal).
// Reference: frontend/web/src/components/subvaluadas/
// EntenderIndustriaPreview.tsx (the REAL production component).
//
// Same endpoint as Resumen/Modelo de negocio — GET /api/qualitative-
// content/{ticker}'s `industry` field, via the SAME
// useRadarEditorialContent hook (no second call). Resumen/Negocio only
// ever read a narrow subset of this field (competitors/market_share);
// this phase reads the REAL full shape (market_growth,
// competitive_strength, industry_shifts, watch) — same single fetch,
// just more of its already-returned data.
//
// Deliberately NOT a literal port of Web's 2-column grid/hover shadows
// — a vertical, touch-friendly adaptation. Every section below is
// independently optional, exactly mirroring Web's own JSX gates: no
// `industry` at all -> the same honest fallback message Web shows;
// missing market_growth/competitive_strength/industry_shifts/watch ->
// that ONE section is omitted, never a fabricated placeholder.
//
// Visual rediseño (2026-12-15): replaces the old gold/per-section-hue
// scheme (BLOCK_BLUE/BLOCK_GREEN/BLOCK_STEEL) with the new monochrome-
// green accent throughout, and replaces the old plain-% market-share
// rows with RadarBarComparison (real values, own row highlighted) —
// zero change to what data is fetched, computed or shown.
import React from "react";
import { Text, TouchableOpacity, View } from "react-native";
import { useTheme } from "../../lib/ThemeContext";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import {
  normalizeMarketGrowthFindings,
  findMarketShareForSegment,
  pickMainAndSecondRival,
} from "../../lib/radarIndustriaFormat";
import type { IndustryMarketShare } from "../../lib/types/qualitativeContent";
import {
  RadarCard,
  RadarSectionHeader,
  RadarExpandRow,
  RadarSourceChips,
  RadarLoadingSkeleton,
  RadarBarComparison,
  RadarFlowSteps,
  RadarParagraphText,
} from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, type RadarColors } from "./design/radarTheme";

/** Real, sourced market-share breakdown for one segment — the
 * company's own row highlighted, real percentages only, never
 * normalized to sum to 100 (the real source may only cover the top
 * few players). Same real rows Web's MarketShareCard shows, now via
 * the shared RadarBarComparison primitive. */
function MarketShareCard({ ms, colors }: { ms: IndustryMarketShare; colors: RadarColors }) {
  const rows = ms.rows ?? [];
  if (rows.length === 0) return null;
  return (
    <View style={{ marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: colors.raised }}>
      <Text style={{ fontSize: 10, fontWeight: "900", color: colors.sub, textTransform: "uppercase", marginBottom: 8 }}>
        Participación de mercado{ms.scope ? ` (${ms.scope})` : ""}
      </Text>
      <RadarBarComparison
        colors={colors}
        rows={rows.map((r) => ({ label: r.name, value: r.percentage, highlight: r.is_company }))}
      />
      <RadarSourceChips raw={ms.source_name} colors={colors} />
    </View>
  );
}

export function EntenderIndustriaContent({ data }: { data: CompanyDiagnosticData }) {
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
          No pudimos cargar el contenido de Industria por ahora.
        </Text>
        <TouchableOpacity onPress={retry}>
          <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>Reintentar</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const industry = state.industry;

  // Exact Web gate — this whole phase depends on real, sourced
  // industry research and cannot be built without inventing it.
  if (!industry) {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontSize: 13.5, lineHeight: 19, color: colors.sub, fontStyle: "italic" }}>
          Todavía no hay contenido investigado y verificado sobre la industria y competencia de {data.ticker} — esta
          fase depende de esa investigación real y no puede construirse sin inventar información.
        </Text>
      </View>
    );
  }

  const competitors = industry.competitors ?? [];
  const findings = normalizeMarketGrowthFindings(industry.market_growth);
  const lead = findings[0];
  const { main: mainRival, second: secondRival } = pickMainAndSecondRival(industry.competitive_strength);
  const shift = industry.industry_shifts?.[0];
  const secondShift = industry.industry_shifts?.[1];
  const watch = (industry.watch ?? []).slice(0, 3);

  return (
    <View>
      {/* A. ¿Contra quién compite? — omitido si no hay ningún competidor real. */}
      {competitors.length > 0 && (
        <RadarCard colors={colors} tint={colors.accent} strong>
          <RadarSectionHeader icon="layers-outline" tint={colors.accent} label="¿Contra quién compite?" colors={colors} />
          <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
            Compite en varios negocios distintos, con rivales diferentes según el producto.
          </Text>
          {competitors.map((row) => {
            const ms = row.segment ? findMarketShareForSegment(industry.market_share, row.segment) : undefined;
            return (
              <View key={row.segment ?? Math.random()} style={{ marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: colors.raised }}>
                {!!row.segment && (
                  <Text style={{ fontSize: 10, fontWeight: "900", color: colors.sub, textTransform: "uppercase", marginBottom: 6 }}>{row.segment}</Text>
                )}
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {(row.rivals ?? []).map((rival) => (
                    <View key={rival} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: hexToRgba(colors.accent, 0.1), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.3) }}>
                      <Text style={{ fontSize: 11.5, fontWeight: "700", color: colors.text }}>{rival}</Text>
                    </View>
                  ))}
                </View>
                {ms && <MarketShareCard ms={ms} colors={colors} />}
              </View>
            );
          })}
          <RadarExpandRow colors={colors}>
            {competitors.map((row) => (
              <View key={row.segment ?? Math.random()} style={{ marginBottom: 10 }}>
                {!!row.segment && <Text style={{ fontSize: 12, fontWeight: "800", color: colors.sub, marginBottom: 2 }}>{row.segment}</Text>}
                {!!row.note && <RadarParagraphText text={row.note} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />}
                <RadarSourceChips raw={row.source_name} colors={colors} />
              </View>
            ))}
          </RadarExpandRow>
        </RadarCard>
      )}

      {/* B. ¿Está creciendo su mercado? — omitido si no hay ningún hallazgo real. */}
      {lead && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="trending-up-outline" tint={colors.accent} label="¿Está creciendo su mercado?" colors={colors} />
          <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>{lead.finding}</Text>
          {!!industry.market_growth?.distinction_note && (
            <View style={{ marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: hexToRgba(colors.accent, 0.08), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.3) }}>
              <Text style={{ fontSize: 10.5, fontWeight: "900", color: colors.accent, textTransform: "uppercase", marginBottom: 4 }}>Importante</Text>
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.text }}>{industry.market_growth.distinction_note}</Text>
            </View>
          )}
          <RadarExpandRow colors={colors}>
            {!!industry.market_growth?.note && (
              <View style={{ marginBottom: 10 }}>
                <RadarParagraphText text={industry.market_growth.note} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />
              </View>
            )}
            {findings.map((f, i) => (
              <View key={i} style={i > 0 ? { marginTop: 10 } : undefined}>
                <Text style={{ fontSize: 12, fontWeight: "800", color: colors.sub, textTransform: "capitalize", marginBottom: 2 }}>{f.label}</Text>
                <RadarParagraphText text={f.figure_note} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />
              </View>
            ))}
          </RadarExpandRow>
        </RadarCard>
      )}

      {/* C. ¿Qué tan fuerte es frente a sus competidores? — omitido sin rival real. */}
      {mainRival && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="shield-half-outline" tint={colors.accent} label="¿Qué tan fuerte es frente a sus competidores?" colors={colors} />
          <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
            Sus ventajas no se entienden en abstracto — se entienden frente a rivales concretos.
          </Text>
          <View style={{ marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: colors.raised }}>
            <Text style={{ fontSize: 11, fontWeight: "900", color: colors.accent, textTransform: "uppercase", marginBottom: 4 }}>Frente a {mainRival.rival}</Text>
            <RadarParagraphText text={mainRival.evidence} style={{ fontSize: 13, lineHeight: 19, color: colors.text }} />
            <Text style={{ fontSize: 12, lineHeight: 17, color: colors.sub, marginTop: 6, fontStyle: "italic" }}>{mainRival.caveat}</Text>
          </View>
          <RadarExpandRow colors={colors}>
            <RadarSourceChips raw={mainRival.source_name} colors={colors} />
            {secondRival && (
              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
                <Text style={{ fontSize: 11, fontWeight: "900", color: colors.accent, textTransform: "uppercase", marginBottom: 4 }}>Frente a {secondRival.rival}</Text>
                <RadarParagraphText text={secondRival.evidence} style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} />
                <Text style={{ fontSize: 12, lineHeight: 17, color: colors.sub, marginTop: 4, fontStyle: "italic" }}>{secondRival.caveat}</Text>
                <RadarSourceChips raw={secondRival.source_name} colors={colors} />
              </View>
            )}
          </RadarExpandRow>
        </RadarCard>
      )}

      {/* D. ¿Qué podría cambiar su industria? — omitido sin cambio real. */}
      {shift && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="swap-horizontal-outline" tint={colors.accent} label="¿Qué podría cambiar su industria?" colors={colors} />
          <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
            {shift.is_prediction ? "Esto es un cambio en desarrollo — no una certeza ya confirmada." : "Esto ya es un hecho, no una hipótesis futura."}
          </Text>
          <RadarFlowSteps
            colors={colors}
            steps={[
              { label: "Cambio", text: shift.change },
              { label: "Qué significa para la industria", text: shift.what_it_means },
              { label: "Posible efecto en la empresa", text: shift.effect_on_company },
            ]}
          />
          <RadarExpandRow colors={colors}>
            <RadarSourceChips raw={shift.source_name} colors={colors} />
            {secondShift && (
              <View style={{ marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
                <Text style={{ fontSize: 13, fontWeight: "700", color: colors.text, lineHeight: 19 }}>{secondShift.change}</Text>
                <Text style={{ fontSize: 12.5, color: colors.sub, marginTop: 4, lineHeight: 18 }}>{secondShift.effect_on_company}</Text>
                <RadarSourceChips raw={secondShift.source_name} colors={colors} />
              </View>
            )}
          </RadarExpandRow>
        </RadarCard>
      )}

      {/* E. ¿Qué deberíamos vigilar? — omitido sin lista real. */}
      {watch.length > 0 && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="eye-outline" tint={colors.accent} label="¿Qué deberíamos vigilar?" colors={colors} />
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginBottom: 8 }}>
            Esto es un resumen para recordar lo que viste arriba — no repite todos los riesgos de la pestaña Riesgos.
          </Text>
          {watch.map((item, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              <Text style={{ color: colors.accent }}>•</Text>
              <Text style={{ fontSize: 13, lineHeight: 19, color: colors.text, flex: 1 }}>{item}</Text>
            </View>
          ))}
        </RadarCard>
      )}
    </View>
  );
}
