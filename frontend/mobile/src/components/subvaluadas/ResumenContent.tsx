// Nuvos Radar Mobile — Resumen, contenido real. Rediseño "Institutional
// Luxury" (2026-12-30, Diego: llevar el prototipo de luxproto/ a
// producción, por etapas, empezando por Resumen). Reference: frontend/
// web/src/components/subvaluadas/ResumenPreview.tsx (the REAL production
// component on Web) — the DATA, LOGIC and BEHAVIOR below are the exact
// same real fields/rules as before this visual pass; only the
// presentational layer changed (design/RadarPrimitives + radarTheme →
// luxproto's LuxPrimitives + luxTheme). Nothing here reads from or
// depends on luxFixture.ts — every value is real, fetched data.
//
// The shared shell above this component (RadarHeader/RadarJourneyNav in
// RadarPhaseScreen.tsx) is NOT part of this pass — it still uses the
// previous Radar design system until its own rollout turn, so there is
// a deliberate, temporary visual seam between the header/nav and this
// content during the phased rollout.
//
// Fase 3B (2026-12-09, Diego: "no pretendía prohibir el uso de
// /api/qualitative-content/{ticker}... evitar proveedores nuevos,
// cálculos duplicados o información inventada"): this screen also calls
// the existing, public qualitative-content endpoint for leadership/
// industry/risk-source content. The two reads are deliberately
// independent (separate hook, separate loading/error state): a failure
// on either one can never block or crash the other.
import React, { useState } from "react";
import { Alert, Image, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTheme } from "../../lib/ThemeContext";
import {
  fmtPrice,
  scoreColor,
  valuationStatus,
  VERDICT_COLOR,
  VERDICT_EMOJI,
  type CompanyDiagnosticData,
} from "../../lib/types/companyDiagnostic";
import {
  isFinancialSector,
  yoyDelta,
  lastRealValue,
  fmtMoneyShort,
  sortRevenueBreakdown,
  financialInterpretation,
  hasUsableFinancialTrends,
} from "../../lib/radarResumenFormat";
import { shareClassInfoFor } from "../../lib/shareClassInfo";
import { radarPhasePath, RADAR_PHASE_LABELS, RADAR_PHASES, type RadarPhase } from "../../lib/radarPhaseRoutes";
import { useRadarEditorialContent } from "../../lib/useRadarEditorialContent";
import { splitBusinessSummary, summaryExcerpt, riskTitleExcerpt, risksForSummary, riskCategoryLabel } from "../../lib/radarEditorialFormat";
import type { QualitativeRisk, FactType, LeadershipTeaserData } from "../../lib/types/qualitativeContent";
import { LuxCard, LuxSectionLabel, LuxBadge, LuxStatTile, LuxDonut, LuxDonutLegend, LuxBarRow, LuxScenarioBar, LuxCtaLink, LuxSourceChips } from "./luxproto/LuxPrimitives";
import { luxColorsFor, luxRgba, LUX_FONT, LUX_TYPE, LUX_SPACE, type LuxColors } from "./luxproto/luxTheme";

const RISK_FACT_TYPE_COLOR: Record<FactType, { label: string; color: string; bg: string }> = {
  hecho: { label: "Hecho", color: "#ef4444", bg: "rgba(239,68,68,0.12)" },
  interpretacion: { label: "Interpretación", color: "#f59e0b", bg: "rgba(245,158,11,0.12)" },
  escenario_hipotetico: { label: "Hipotético", color: "#8C97AD", bg: "rgba(140,151,173,0.1)" },
};

// Mismos colores por pilar que ya usa CompanyDiagnosticValuationTabs.tsx
// (pillarColor) — "value" queda fuera a propósito (mezcla precio y
// calidad, ver nota de Web en ResumenPreview.tsx ROUND 5).
const PILLAR_COLOR = { quality: "#eab308", trust: "#6366F1", simplicity: "#f59e0b" };

/** Real CEO headshot when one is on file (`leadership.ceo.photo_url`),
 * same graceful-fallback discipline as ConocerLiderazgoContent's own
 * CeoPhotoOrInitials and web's CeoAvatar (ResumenPreview.tsx) — a
 * missing/failed photo falls back to plain initials, never a broken
 * image or a fabricated stand-in. */
function CeoPhotoOrInitials({ name, photoUrl, colors }: { name: string; photoUrl?: string | null; colors: LuxColors }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return (
      <Image
        source={{ uri: photoUrl }}
        onError={() => setFailed(true)}
        style={{ width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: colors.border }}
      />
    );
  }
  return (
    <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: colors.surface3, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.textSub }}>{initials}</Text>
    </View>
  );
}

function ShareClassButton({ ticker, colors }: { ticker: string; colors: LuxColors }) {
  const info = shareClassInfoFor(ticker);
  if (!info) return null;
  return (
    <TouchableOpacity
      onPress={() => Alert.alert(info.label, info.body)}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: luxRgba(colors.gold, 0.14) }}
    >
      <Ionicons name="information" size={13} color={colors.gold} />
    </TouchableOpacity>
  );
}

function EditorialUnavailableNote({ colors, onRetry }: { colors: LuxColors; onRetry: () => void }) {
  return (
    <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.md, padding: 10, borderRadius: 12, backgroundColor: colors.surface3, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11.5, color: colors.textSub, flex: 1, marginRight: 8 }}>
        No pudimos cargar la investigación editorial (liderazgo, industria, riesgos con fuente) por ahora.
      </Text>
      <TouchableOpacity onPress={onRetry}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: colors.gold }}>Reintentar</Text>
      </TouchableOpacity>
    </View>
  );
}

export function ResumenContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  const [thesisOpen, setThesisOpen] = useState(false);
  const valuation = data.valuation;
  const status = valuation ? valuationStatus(valuation.baseFairValue, valuation.currentPrice) : null;
  const ft = data.financialTrends;
  const isBank = isFinancialSector(data.sectorModelNote);
  const sortedRevenue = sortRevenueBreakdown(data.revenueBreakdown);

  // Fase 3B — independent second fetch (qualitative-content). Its own
  // loading/error state never gates or blocks anything derived from
  // `data` above (the financial diagnostic), and vice versa.
  const { state: editorialState, retry: retryEditorial } = useRadarEditorialContent(data.ticker);
  const editorial = editorialState.kind === "ready" ? editorialState.editorial : null;
  const leadership = editorialState.kind === "ready" ? editorialState.leadership : null;
  const industry = editorialState.kind === "ready" ? editorialState.industry : null;
  const { opener } = editorial ? splitBusinessSummary(editorial.business_model_summary) : { opener: "" };
  const { shown: topRisks } = editorial ? risksForSummary(editorial.risks) : { shown: [] as { risk: QualitativeRisk; index: number }[] };
  const topMoat = editorial && editorial.moat.length > 0 ? editorial.moat[0] : null;
  const topMarketShare = industry?.market_share?.[0];
  const topCompetitorRow = industry?.competitors?.[industry.competitors.length - 1] ?? industry?.competitors?.[0];
  const verdictTint = status ? VERDICT_COLOR[status.verdict] : colors.accent;

  // El negocio en pocas palabras — consolida lo que antes eran dos tarjetas
  // separadas ("Qué hace la empresa", narrativa IA de company-diagnostic, y
  // "Modelo de negocio", investigación editorial humana): misma fuente real
  // cada una, un solo lugar, sin repetir la identidad de la empresa que
  // ahora solo vive en el encabezado compartido (RadarHeader). Prioriza el
  // texto editorial humano (`opener`) cuando existe — más específico y
  // fuente-verificado — y cae al oneLinerPitch de la IA solo si no hay
  // investigación editorial todavía para este ticker.
  const businessOpener = opener ? summaryExcerpt(opener) : data.oneLinerPitch;
  const businessMoatExplanation = topMoat ? summaryExcerpt(topMoat.explanation) : null;

  return (
    <View>
      {/* Intro editorial — una sola línea que sintetiza la identidad del
          negocio (oneLinerPitch, ya real, nunca inventado) + qué va a
          encontrar el usuario en este Resumen. La identidad (logo, nombre,
          ticker, precio) ya vive en el encabezado compartido de arriba
          (RadarHeader) — no se repite aquí. */}
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.sm }}>
        {data.oneLinerPitch && (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6 }}>
            <Text style={{ fontFamily: LUX_FONT.headline, fontSize: 16, lineHeight: 22, color: colors.text, flex: 1 }}>{data.oneLinerPitch}</Text>
            <ShareClassButton ticker={data.ticker} colors={colors} />
          </View>
        )}
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 6 }}>
          Valoración, Score Nuvos, liderazgo, industria y riesgos — con acceso al análisis completo en cada sección.
        </Text>
      </View>

      {/* Datos obsoletos/stale — nunca ocultado, nunca presentado como actual */}
      {data.stale && (
        <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.md, padding: 10, borderRadius: 12, backgroundColor: luxRgba(colors.warning, 0.12) }}>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: colors.warning }}>
            Mostrando el último dato real disponible{data.staleAsOf ? ` (${data.staleAsOf})` : ""} — los proveedores en vivo no respondieron.
          </Text>
        </View>
      )}

      {/* Precio vs. valor estimado — ancla visual de la pantalla */}
      {status && valuation && (
        <LuxCard colors={colors} elevated tint={verdictTint}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <LuxSectionLabel icon="speedometer-outline" tint={verdictTint} label="Precio vs. valor estimado" colors={colors} />
            <Text style={{ fontSize: 16 }}>{VERDICT_EMOJI[status.verdict]}</Text>
          </View>
          <Text style={{ fontFamily: LUX_FONT.display, fontSize: LUX_TYPE.display, color: verdictTint }}>
            {status.verdict === "overvalued" ? "+" : status.verdict === "undervalued" ? "-" : "±"}{status.pct.toFixed(1)}%
          </Text>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: verdictTint, marginTop: 2 }}>
            {status.verdict === "overvalued" ? "Más cara de lo que vale" : status.verdict === "undervalued" ? "Más barata de lo que vale" : "Cerca de lo que vale"}
          </Text>
          {valuation.currentPrice != null && valuation.baseFairValue != null && (
            <View style={{ flexDirection: "row", gap: 8, marginTop: LUX_SPACE.lg }}>
              <LuxStatTile label="Precio actual" value={fmtPrice(valuation.currentPrice)} colors={colors} />
              <LuxStatTile label="Valor estimado" value={fmtPrice(valuation.baseFairValue)} colors={colors} />
            </View>
          )}
          {valuation.conservative != null && valuation.optimistic != null && valuation.currentPrice != null && (
            <LuxScenarioBar
              conservative={valuation.conservative} base={valuation.baseFairValue} optimistic={valuation.optimistic}
              price={valuation.currentPrice} colors={colors}
            />
          )}
          {valuation.validationStatus === "under_review" && (
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: colors.down, marginTop: 10 }}>
              Valoración en revisión — números reales, aún sin validar.{valuation.reviewReason ? ` ${valuation.reviewReason}` : ""}
            </Text>
          )}
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, color: colors.textMuted, marginTop: 8 }}>
            {data.dataAvailability === "valuation_only" && data.valuationAsOf
              ? `Última valoración calculada: ${data.valuationAsOf}.`
              : "El precio corresponde a una cotización de mercado en vivo; los escenarios, al modelo de valoración de Nuvos Radar."}
          </Text>
        </LuxCard>
      )}

      {/* Score Nuvos — dona de proporción real + desglose por pilar
          (quality/trust/simplicity; "value" queda fuera a propósito,
          mismo criterio que Web: mezclar precio con calidad del negocio
          confunde las dos cosas, "value" ya tiene su propia tarjeta
          arriba). Mismos pillarScores reales que ya usa la fase completa
          de Valuación — nunca recalculados aquí. */}
      {data.score != null && (
        <LuxCard colors={colors}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
            <LuxDonut
              colors={colors} size={76} strokeWidth={8}
              centerValue={String(Math.round(data.score))} centerLabel="/100"
              segments={[{ value: data.score, color: scoreColor(data.score) }]}
            />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }}>Score Nuvos</Text>
              {data.scoreLabel && <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.gold, marginTop: 2 }}>{data.scoreLabel}</Text>}
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 4 }}>Evaluación del negocio y sus fundamentos.</Text>
              <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "entender-valuacion") as any)} style={{ marginTop: 6 }}>
                <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.accent }}>Ver componentes →</Text>
              </TouchableOpacity>
            </View>
          </View>
          {data.pillarScores && (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 16, marginTop: 16, paddingTop: 14, borderTopWidth: 1, borderTopColor: colors.border }}>
              <LuxDonut
                colors={colors}
                size={72}
                strokeWidth={10}
                segments={[
                  { value: data.pillarScores.quality / 3, color: PILLAR_COLOR.quality },
                  { value: data.pillarScores.trust / 3, color: PILLAR_COLOR.trust },
                  { value: data.pillarScores.simplicity / 3, color: PILLAR_COLOR.simplicity },
                ]}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <LuxDonutLegend
                  colors={colors}
                  rows={[
                    { label: "Calidad", value: data.pillarScores.quality, color: PILLAR_COLOR.quality },
                    { label: "Confianza", value: data.pillarScores.trust, color: PILLAR_COLOR.trust },
                    { label: "Simplicidad", value: data.pillarScores.simplicity, color: PILLAR_COLOR.simplicity },
                  ]}
                />
              </View>
            </View>
          )}
          {!!data.badges?.length && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 14 }}>
              {data.badges.map((b) => (
                <LuxBadge key={b} label={b} color={colors.textSub} bg={colors.surface3} />
              ))}
            </View>
          )}
        </LuxCard>
      )}

      {/* Investigación editorial (qualitative-content) — independiente del
          diagnóstico financiero: si falla, solo esta nota aparece, nunca
          bloquea ni rompe el resto del Resumen. */}
      {editorialState.kind === "unavailable" && (
        <EditorialUnavailableNote colors={colors} onRetry={retryEditorial} />
      )}

      {/* El negocio en pocas palabras — consolida lo que antes eran dos
          tarjetas ("Qué hace la empresa"/IA + "Modelo de negocio"/
          editorial humano) en una sola, sin repetir texto: prioriza el
          texto editorial fuente-verificado cuando existe, y cae a la
          narrativa IA solo si no hay investigación editorial todavía. */}
      {(!!businessOpener || data.investmentThesis || businessMoatExplanation || !!data.moatPoints?.length) && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="cube-outline" tint={colors.gold} label="El negocio en pocas palabras" colors={colors} />
          {businessOpener && <Text style={{ fontFamily: LUX_FONT.body, fontSize: LUX_TYPE.body, lineHeight: 19, color: colors.text }}>{businessOpener}</Text>}
          {data.investmentThesis && (
            <TouchableOpacity onPress={() => setThesisOpen((o) => !o)} activeOpacity={0.8} style={{ marginTop: 10 }}>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub }} numberOfLines={thesisOpen ? undefined : 3}>
                {data.investmentThesis}
              </Text>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: colors.gold, marginTop: 4 }}>{thesisOpen ? "Ver menos" : "Ver más"}</Text>
            </TouchableOpacity>
          )}
          {businessMoatExplanation ? (
            <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.text, marginBottom: 2 }}>Ventaja competitiva</Text>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>{businessMoatExplanation}</Text>
              <LuxSourceChips raw={topMoat?.source_name} colors={colors} />
            </View>
          ) : (
            !!data.moatPoints?.length && (
              <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                {data.moatPoints.map((m, i) => (
                  <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
                    <Text style={{ color: colors.gold }}>•</Text>
                    <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, flex: 1 }}>{m}</Text>
                  </View>
                ))}
              </View>
            )
          )}
          <LuxCtaLink label="Explorar negocio completo" tint={colors.gold} onPress={() => router.push(radarPhasePath(data.ticker, "entender-negocio") as any)} />
        </LuxCard>
      )}

      {/* Liderazgo */}
      {leadership?.ceo?.name && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="people-outline" tint={colors.textSub} label="Liderazgo" colors={colors} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <CeoPhotoOrInitials name={leadership.ceo.name} photoUrl={leadership.ceo.photo_url} colors={colors} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13.5, color: colors.text }}>{leadership.ceo.name}</Text>
              {leadership.ceo.since && <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 2 }}>CEO desde {leadership.ceo.since}</Text>}
            </View>
          </View>
          <LuxCtaLink label="Ver más sobre el liderazgo" tint={colors.textSub} onPress={() => router.push(radarPhasePath(data.ticker, "conocer-liderazgo") as any)} />
        </LuxCard>
      )}

      {/* Industria */}
      {(topMarketShare?.segment || topCompetitorRow?.rivals?.length) ? (
        <LuxCard colors={colors} tint="#C97B63">
          <LuxSectionLabel icon="layers-outline" tint="#C97B63" label="Industria" colors={colors} />
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, color: colors.textSub }}>
            {topMarketShare?.segment
              ? `Compite en ${topMarketShare.segment.toLowerCase()}.`
              : `Compite en ${(topCompetitorRow?.segment ?? "su mercado").toLowerCase()}.`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {(topMarketShare?.rows ?? [])
              .filter((r) => !!r.name && !r.is_company)
              .slice(0, 3)
              .map((r) => (
                <LuxBadge key={r.name} label={r.name} color={colors.textSub} bg={colors.surface3} />
              ))}
            {!topMarketShare?.segment && (topCompetitorRow?.rivals ?? []).slice(0, 3).map((r) => (
              <LuxBadge key={r} label={r} color={colors.textSub} bg={colors.surface3} />
            ))}
          </View>
          <LuxCtaLink label="Ver análisis de industria" tint="#C97B63" onPress={() => router.push(radarPhasePath(data.ticker, "entender-industria") as any)} />
        </LuxCard>
      ) : null}

      {/* Riesgos principales — con fuente, cuando la hay */}
      {topRisks.length > 0 && (
        <LuxCard colors={colors} tint={colors.warning}>
          <LuxSectionLabel icon="alert-circle-outline" tint={colors.warning} label="Riesgos principales" colors={colors} />
          {topRisks.map(({ risk }, i) => {
            const badge = RISK_FACT_TYPE_COLOR[risk.fact_type];
            return (
              <View key={i} style={i > 0 ? { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border } : undefined}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: colors.text, flex: 1, marginRight: 8 }}>{riskCategoryLabel(risk.category)}</Text>
                  <LuxBadge label={badge.label} color={badge.color} bg={badge.bg} />
                </View>
                <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 4 }}>{riskTitleExcerpt(risk.explanation)}</Text>
                <LuxSourceChips raw={risk.source_name} colors={colors} />
              </View>
            );
          })}
          <LuxCtaLink label="Ver todos los riesgos" tint={colors.warning} onPress={() => router.push(radarPhasePath(data.ticker, "riesgos-a-vigilar") as any)} />
        </LuxCard>
      )}

      {/* Desglose de ingresos */}
      {sortedRevenue.length > 0 && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="pie-chart-outline" tint={colors.gold} label="Fuentes principales de ingresos" colors={colors} />
          {sortedRevenue.slice(0, 5).map((row) => (
            <LuxBarRow key={row.category} label={row.category} value={row.percentage} color={colors.gold} colors={colors} />
          ))}
        </LuxCard>
      )}

      {/* Tendencias financieras */}
      {hasUsableFinancialTrends(ft) && ft && (
        <LuxCard colors={colors} tint="#5B9BD5">
          <LuxSectionLabel icon="trending-up-outline" tint="#5B9BD5" label="Tendencias financieras" colors={colors} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            {(() => {
              const lastRev = lastRealValue(ft.revenue);
              const lastMargin = lastRealValue(ft.netMargin);
              const lastFcf = lastRealValue(ft.fcfReported);
              const revDelta = yoyDelta(ft.revenue, "pct");
              const marginDelta = yoyDelta(ft.netMargin, "pp");
              const fcfDelta = yoyDelta(ft.fcfReported, "pct");
              return (
                <>
                  {lastRev && (
                    <LuxStatTile
                      label={`Ingresos ${ft.years[lastRev.index] ?? ""}`} value={fmtMoneyShort(lastRev.value)} colors={colors}
                      deltaLabel={revDelta == null ? undefined : `${revDelta > 0 ? "+" : ""}${revDelta.toFixed(1)}%`}
                      deltaUp={revDelta != null && revDelta > 0} deltaNeutral={revDelta == null || Math.abs(revDelta) < 0.05}
                    />
                  )}
                  {lastMargin && (
                    <LuxStatTile
                      label="Margen neto" value={`${lastMargin.value.toFixed(0)}%`} colors={colors}
                      deltaLabel={marginDelta == null ? undefined : `${marginDelta > 0 ? "+" : ""}${marginDelta.toFixed(1)} pp`}
                      deltaUp={marginDelta != null && marginDelta > 0} deltaNeutral={marginDelta == null || Math.abs(marginDelta) < 0.05}
                    />
                  )}
                  {!isBank && lastFcf && (
                    <LuxStatTile
                      label={`FCF ${ft.years[lastFcf.index] ?? ""}`} value={fmtMoneyShort(lastFcf.value)} colors={colors}
                      deltaLabel={fcfDelta == null ? undefined : `${fcfDelta > 0 ? "+" : ""}${fcfDelta.toFixed(1)}%`}
                      deltaUp={fcfDelta != null && fcfDelta > 0} deltaNeutral={fcfDelta == null || Math.abs(fcfDelta) < 0.05}
                    />
                  )}
                </>
              );
            })()}
          </View>
          {(() => {
            const line = financialInterpretation(ft, isBank);
            return line ? (
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 10 }}>{line}</Text>
            ) : null;
          })()}
          {ft._earningsPeriodAsOf && (
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textMuted, marginTop: 8 }}>Datos al {ft._earningsPeriodAsOf}.</Text>
          )}
          <LuxCtaLink label="Ver análisis completo" tint="#5B9BD5" onPress={() => router.push(radarPhasePath(data.ticker, "entender-finanzas") as any)} />
        </LuxCard>
      )}

      {/* Navegación hacia las demás fases — complementa RadarJourneyNav
          (arriba). Un adelanto de una línea con dato real cuando existe;
          cuando no, el mismo texto genérico (no un dato fabricado) que
          Web usa en su propia grilla de adelantos. "Mi tesis" (Fase 7)
          queda deliberadamente sin adelanto, igual que en Web. */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="compass-outline" tint={colors.accent} label="Explorar el análisis completo" colors={colors} />
        {RADAR_PHASES.filter((p): p is RadarPhase => p !== "resumen").map((phase) => (
          <TouchableOpacity
            key={phase}
            onPress={() => router.push(radarPhasePath(data.ticker, phase) as any)}
            style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13.5, color: colors.text }}>{RADAR_PHASE_LABELS[phase]}</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
            </View>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, marginTop: 2 }} numberOfLines={1}>
              {phaseTeaser(phase, { opener, leadership, topMarketShare, topCompetitorRow, topRisksCount: topRisks.length })}
            </Text>
          </TouchableOpacity>
        ))}
      </LuxCard>
    </View>
  );
}

function phaseTeaser(
  phase: RadarPhase,
  ctx: {
    opener: string;
    leadership: LeadershipTeaserData | null;
    topMarketShare: { segment?: string } | undefined;
    topCompetitorRow: { rivals?: string[] } | undefined;
    topRisksCount: number;
  },
): string {
  switch (phase) {
    case "entender-negocio":
      return ctx.opener ? summaryExcerpt(ctx.opener, 90) : "Qué vende y cómo gana dinero.";
    case "entender-finanzas":
      return "Ingresos, márgenes y flujo de caja a lo largo del tiempo.";
    case "conocer-liderazgo":
      return ctx.leadership?.ceo?.name ? `${ctx.leadership.ceo.name} dirige la empresa.` : "Quién dirige la empresa y qué hace con el dinero.";
    case "entender-industria":
      return ctx.topMarketShare?.segment
        ? `Compite en ${ctx.topMarketShare.segment.toLowerCase()}.`
        : ctx.topCompetitorRow?.rivals?.length
        ? "Contra quién compite en su mercado."
        : "Contra quién compite y qué podría cambiar su mercado.";
    case "riesgos-a-vigilar":
      return ctx.topRisksCount > 0 ? `${ctx.topRisksCount} riesgo${ctx.topRisksCount === 1 ? "" : "s"} identificado${ctx.topRisksCount === 1 ? "" : "s"}.` : "Qué podría salir mal y qué vigilar.";
    case "construir-tesis":
      return "Construye y guarda tu propio razonamiento sobre esta empresa.";
    case "entender-valuacion":
      return "Precio vs. valor estimado, con los supuestos detrás.";
    default:
      return "";
  }
}
