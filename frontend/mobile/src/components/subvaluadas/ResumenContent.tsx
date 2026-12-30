// Nuvos Radar Mobile — Resumen, contenido real (Fase 3, parity audit,
// 2026-12-09; rediseño visual Fase 12, 2026-12-10). Reference: frontend/
// web/src/components/subvaluadas/ResumenPreview.tsx (the REAL production
// component — never the dev-only /resumen-preview/ route tree, never
// ValuacionPreview.tsx/RiesgosPreview.tsx, which are dead/orphaned on web
// itself).
//
// Deliberately NOT a literal port of ResumenPreview's JSX/CSS grid —
// this is a vertical, touch-friendly adaptation for a phone screen,
// built from native primitives. The DATA, LOGIC and BEHAVIOR are the
// same real fields/rules web uses (see radarResumenFormat.ts for the
// ported pure math, and shareClassInfo.ts for the GOOG/GOOGL copy).
// Fase 12 only replaces the local, duplicated card/label/source-chip
// styling with the shared design system (design/radarTheme,
// design/RadarPrimitives) — zero change to what data is fetched,
// computed or shown.
//
// Fase 3B (2026-12-09, Diego: "no pretendía prohibir el uso de
// /api/qualitative-content/{ticker}... evitar proveedores nuevos,
// cálculos duplicados o información inventada"): this screen now ALSO
// calls the existing, public qualitative-content endpoint — same one
// Web's real production Resumen page already calls — for leadership/
// industry/risk-source content. The two reads are deliberately
// independent (separate hook, separate loading/error state): a
// failure on either one can never block or crash the other.
import React, { useState } from "react";
import { Alert, Image, Text, TouchableOpacity, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import StockAvatar from "../StockAvatar";
import { useTheme } from "../../lib/ThemeContext";
import {
  fmtPrice,
  fmtChange,
  fmtPct,
  changeColor,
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
import { RadarCard, RadarSectionHeader, RadarSourceChips, RadarStatTile, RadarButton } from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, RADAR_GOLD, RADAR_TYPE, type RadarColors } from "./design/radarTheme";

const RISK_FACT_TYPE_COLOR: Record<FactType, { color: string; bg: string }> = {
  hecho: { color: "#ef4444", bg: "rgba(239,68,68,0.12)" },
  interpretacion: { color: "#f59e0b", bg: "rgba(245,158,11,0.12)" },
  escenario_hipotetico: { color: "#8C97AD", bg: "rgba(140,151,173,0.1)" },
};

/** Real CEO headshot when one is on file (`leadership.ceo.photo_url`),
 * same graceful-fallback discipline as ConocerLiderazgoContent's own
 * CeoPhotoOrInitials and web's CeoAvatar (ResumenPreview.tsx) — a
 * missing/failed photo falls back to plain initials, never a broken
 * image or a fabricated stand-in. */
function CeoPhotoOrInitials({ name, photoUrl, colors }: { name: string; photoUrl?: string | null; colors: RadarColors }) {
  const [failed, setFailed] = useState(false);
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  if (photoUrl && !failed) {
    return (
      <Image
        source={{ uri: photoUrl }}
        onError={() => setFailed(true)}
        style={{ width: 40, height: 40, borderRadius: 20, borderWidth: 1, borderColor: hexToRgba(colors.sub, 0.4) }}
      />
    );
  }
  return (
    <View style={{ width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center", backgroundColor: hexToRgba(colors.sub, 0.18), borderWidth: 1, borderColor: hexToRgba(colors.sub, 0.4) }}>
      <Text style={{ fontSize: 13, fontWeight: "900", color: colors.sub }}>{initials}</Text>
    </View>
  );
}

/** Native equivalent of web's RingGauge — same real score value, simple
 * SVG arc (react-native-svg, already a project dependency) instead of
 * porting web's exact implementation. */
function ScoreRing({ score, colors }: { score: number; colors: RadarColors }) {
  const size = 72;
  const stroke = 7;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, score));
  const color = scoreColor(score);
  return (
    <View style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}>
      <Svg width={size} height={size} style={{ position: "absolute" }}>
        <Circle cx={size / 2} cy={size / 2} r={r} stroke={colors.border} strokeWidth={stroke} fill="none" />
        <Circle
          cx={size / 2} cy={size / 2} r={r} stroke={color} strokeWidth={stroke} fill="none"
          strokeDasharray={`${c * (pct / 100)} ${c}`} strokeLinecap="round"
          rotation={-90} originX={size / 2} originY={size / 2}
        />
      </Svg>
      <Text style={{ fontSize: 20, fontWeight: "900", color: colors.text }}>{Math.round(score)}</Text>
    </View>
  );
}

function ShareClassButton({ ticker, colors }: { ticker: string; colors: RadarColors }) {
  const info = shareClassInfoFor(ticker);
  if (!info) return null;
  return (
    <TouchableOpacity
      onPress={() => Alert.alert(info.label, info.body)}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(212,162,76,0.14)" }}
    >
      <Ionicons name="information" size={13} color={RADAR_GOLD} />
    </TouchableOpacity>
  );
}

function RevenueBar({ category, percentage, colors }: { category: string; percentage: number; colors: RadarColors }) {
  return (
    <View style={{ marginBottom: 10 }}>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4 }}>
        <Text style={{ fontSize: 12.5, color: colors.sub, flex: 1, marginRight: 8 }} numberOfLines={1}>{category}</Text>
        <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.text }}>{percentage.toFixed(0)}%</Text>
      </View>
      <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.raised, overflow: "hidden" }}>
        <View style={{ height: "100%", width: `${Math.max(0, Math.min(100, percentage))}%`, backgroundColor: RADAR_GOLD, borderRadius: 3 }} />
      </View>
    </View>
  );
}

/** Horizontal Cons.↔Base↔Optim. band with the real current price marked
 * — native View-based (no SVG needed), same 3 real numbers Web shows,
 * never a literal port of the web bento card. */
function ValuationRangeBar({ conservative, base, optimistic, price, colors }: {
  conservative: number; base: number; optimistic: number; price: number; colors: RadarColors;
}) {
  const min = Math.min(conservative, base, optimistic, price);
  const max = Math.max(conservative, base, optimistic, price);
  const span = max - min || 1;
  const pctOf = (v: number) => ((v - min) / span) * 100;
  return (
    <View style={{ marginTop: 14 }}>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.raised, overflow: "hidden" }}>
        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "#DD6E63", opacity: 0.35 }} />
      </View>
      <View style={{ height: 14, justifyContent: "center" }}>
        <View style={{ position: "absolute", width: 3, height: 14, borderRadius: 2, backgroundColor: colors.text, left: `${Math.max(0, Math.min(96, pctOf(price)))}%` }} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 4 }}>
        <Text style={{ fontSize: 10.5, color: colors.sub }}>Cons. {fmtPrice(conservative)}</Text>
        <Text style={{ fontSize: 10.5, color: colors.sub }}>Base {fmtPrice(base)}</Text>
        <Text style={{ fontSize: 10.5, color: colors.sub }}>Optim. {fmtPrice(optimistic)}</Text>
      </View>
    </View>
  );
}

function EditorialUnavailableNote({ colors, onRetry }: { colors: RadarColors; onRetry: () => void }) {
  return (
    <View style={{ marginHorizontal: 16, marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: colors.raised, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text style={{ fontSize: 11.5, color: colors.sub, flex: 1, marginRight: 8 }}>
        No pudimos cargar la investigación editorial (liderazgo, industria, riesgos con fuente) por ahora.
      </Text>
      <TouchableOpacity onPress={onRetry}>
        <Text style={{ fontSize: 11.5, fontWeight: "900", color: RADAR_GOLD }}>Reintentar</Text>
      </TouchableOpacity>
    </View>
  );
}

export function ResumenContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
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

  return (
    <View>
      {/* Identidad de la empresa */}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 14, marginHorizontal: 16, marginTop: 6 }}>
        <StockAvatar ticker={data.ticker} size={52} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={{ fontSize: 19, fontWeight: "900", color: colors.text, flexShrink: 1 }} numberOfLines={1}>{data.companyName}</Text>
            <ShareClassButton ticker={data.ticker} colors={colors} />
          </View>
          <Text style={{ fontSize: 12.5, color: colors.sub, marginTop: 2 }} numberOfLines={1}>
            {data.ticker} · {data.exchange} · {data.sector}
          </Text>
          {valuation?.currentPrice != null && (
            <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6, marginTop: 4, flexWrap: "wrap" }}>
              <Text style={{ fontSize: 17, fontWeight: "900", color: colors.text }}>{fmtPrice(valuation.currentPrice)}</Text>
              {valuation.currentPriceChange != null && valuation.currentPriceChangePercent != null && (
                <Text style={{ fontSize: 12.5, fontWeight: "800", color: changeColor(valuation.currentPriceChange) }}>
                  {fmtChange(valuation.currentPriceChange)} ({fmtPct(valuation.currentPriceChangePercent)})
                </Text>
              )}
            </View>
          )}
        </View>
      </View>

      {/* Datos obsoletos/stale — nunca ocultado, nunca presentado como actual */}
      {data.stale && (
        <View style={{ marginHorizontal: 16, marginTop: 10, padding: 10, borderRadius: 12, backgroundColor: "rgba(245,158,11,0.1)" }}>
          <Text style={{ fontSize: 11.5, color: "#f59e0b", fontWeight: "700" }}>
            Mostrando el último dato real disponible{data.staleAsOf ? ` (${data.staleAsOf})` : ""} — los proveedores en vivo no respondieron.
          </Text>
        </View>
      )}

      {/* Precio vs. valor estimado */}
      {status && valuation && (
        <RadarCard tint={verdictTint} strong colors={colors}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <RadarSectionHeader icon="speedometer-outline" tint={verdictTint} label="Precio vs. valor estimado" colors={colors} />
            <Text style={{ fontSize: 16 }}>{VERDICT_EMOJI[status.verdict]}</Text>
          </View>
          <Text style={{ fontSize: 34, fontWeight: "900", color: verdictTint }}>
            {status.verdict === "overvalued" ? "+" : status.verdict === "undervalued" ? "-" : "±"}{status.pct.toFixed(1)}%
          </Text>
          <Text style={{ fontSize: 13, fontWeight: "800", color: verdictTint, marginTop: 2 }}>
            {status.verdict === "overvalued" ? "Sobrevalorada" : status.verdict === "undervalued" ? "Subvalorada" : "Cerca del valor estimado"}
          </Text>
          {valuation.currentPrice != null && valuation.baseFairValue != null && (
            <Text style={{ fontSize: 13, color: colors.sub, marginTop: 8 }}>
              <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtPrice(valuation.currentPrice)}</Text> actual vs.{" "}
              <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtPrice(valuation.baseFairValue)}</Text> estimado
            </Text>
          )}
          {valuation.conservative != null && valuation.optimistic != null && valuation.currentPrice != null && (
            <ValuationRangeBar
              conservative={valuation.conservative} base={valuation.baseFairValue} optimistic={valuation.optimistic}
              price={valuation.currentPrice} colors={colors}
            />
          )}
          {valuation.validationStatus === "under_review" && (
            <Text style={{ fontSize: 11.5, color: colors.down, fontWeight: "700", marginTop: 10 }}>
              Valoración en revisión — números reales, aún sin validar.{valuation.reviewReason ? ` ${valuation.reviewReason}` : ""}
            </Text>
          )}
          {data.dataAvailability === "valuation_only" && data.valuationAsOf && (
            <Text style={{ fontSize: 11, color: colors.muted, marginTop: 8 }}>
              Última valoración calculada: {data.valuationAsOf}.
            </Text>
          )}
        </RadarCard>
      )}

      {/* Score Nuvos */}
      {data.score != null && (
        <RadarCard tint={RADAR_GOLD} colors={colors}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
            <ScoreRing score={data.score} colors={colors} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 15, fontWeight: "900", color: colors.text }}>Score Nuvos</Text>
              {data.scoreLabel && <Text style={{ fontSize: 11, fontWeight: "900", color: RADAR_GOLD, marginTop: 2 }}>{data.scoreLabel}</Text>}
              <Text style={{ fontSize: 12, color: colors.sub, marginTop: 4 }}>Evaluación del negocio y sus fundamentos.</Text>
              <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "entender-valuacion") as any)} style={{ marginTop: 6 }}>
                <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.accent }}>Ver componentes →</Text>
              </TouchableOpacity>
            </View>
          </View>
          {!!data.badges?.length && (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 14 }}>
              {data.badges.map((b) => (
                <View key={b} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, backgroundColor: colors.raised }}>
                  <Text style={{ fontSize: 11, fontWeight: "800", color: colors.sub }}>{b}</Text>
                </View>
              ))}
            </View>
          )}
        </RadarCard>
      )}

      {/* Qué hace la empresa (contenido narrativo real de company-diagnostic) */}
      {(data.oneLinerPitch || data.investmentThesis || !!data.moatPoints?.length) && (
        <RadarCard tint={RADAR_GOLD} colors={colors}>
          <RadarSectionHeader icon="business-outline" tint={RADAR_GOLD} label="Qué hace la empresa" colors={colors} />
          {data.oneLinerPitch && <Text style={{ fontSize: RADAR_TYPE.bodySm, lineHeight: 19, color: colors.text, fontWeight: "600" }}>{data.oneLinerPitch}</Text>}
          {data.investmentThesis && (
            <TouchableOpacity onPress={() => setThesisOpen((o) => !o)} activeOpacity={0.8} style={{ marginTop: 10 }}>
              <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub }} numberOfLines={thesisOpen ? undefined : 3}>
                {data.investmentThesis}
              </Text>
              <Text style={{ fontSize: 11.5, fontWeight: "900", color: RADAR_GOLD, marginTop: 4 }}>{thesisOpen ? "Ver menos" : "Ver más"}</Text>
            </TouchableOpacity>
          )}
          {!!data.moatPoints?.length && (
            <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
              {data.moatPoints.map((m, i) => (
                <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
                  <Text style={{ color: RADAR_GOLD }}>•</Text>
                  <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, flex: 1 }}>{m}</Text>
                </View>
              ))}
            </View>
          )}
        </RadarCard>
      )}

      {/* Investigación editorial (qualitative-content) — independiente del
          diagnóstico financiero: si falla, solo esta nota aparece, nunca
          bloquea ni rompe el resto del Resumen. */}
      {editorialState.kind === "unavailable" && (
        <EditorialUnavailableNote colors={colors} onRetry={retryEditorial} />
      )}

      {/* Modelo de negocio (investigación editorial humana — distinta del
          oneLinerPitch/investmentThesis de arriba, que es narrativa IA) */}
      {!!opener && (
        <RadarCard tint={RADAR_GOLD} colors={colors}>
          <RadarSectionHeader icon="cube-outline" tint={RADAR_GOLD} label="Modelo de negocio" colors={colors} />
          <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub }}>{summaryExcerpt(opener)}</Text>
          {topMoat && (
            <View style={{ marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
              <Text style={{ fontSize: 12.5, fontWeight: "900", color: colors.text, marginBottom: 2 }}>Ventaja competitiva</Text>
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub }}>{summaryExcerpt(topMoat.explanation)}</Text>
              <RadarSourceChips raw={topMoat.source_name} colors={colors} />
            </View>
          )}
        </RadarCard>
      )}

      {/* Liderazgo */}
      {leadership?.ceo?.name && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="people-outline" tint={colors.sub} label="Liderazgo" colors={colors} />
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <CeoPhotoOrInitials name={leadership.ceo.name} photoUrl={leadership.ceo.photo_url} colors={colors} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ fontSize: 13.5, fontWeight: "700", color: colors.text }}>{leadership.ceo.name}</Text>
              {leadership.ceo.since && <Text style={{ fontSize: 12, color: colors.sub, marginTop: 2 }}>CEO desde {leadership.ceo.since}</Text>}
            </View>
          </View>
          <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "conocer-liderazgo") as any)} style={{ marginTop: 8 }}>
            <Text style={{ fontSize: 12, fontWeight: "900", color: colors.sub }}>Ver más sobre el liderazgo →</Text>
          </TouchableOpacity>
        </RadarCard>
      )}

      {/* Industria */}
      {(topMarketShare?.segment || topCompetitorRow?.rivals?.length) ? (
        <RadarCard tint="#C97B63" colors={colors}>
          <RadarSectionHeader icon="layers-outline" tint="#C97B63" label="Industria" colors={colors} />
          <Text style={{ fontSize: 13, color: colors.sub }}>
            {topMarketShare?.segment
              ? `Compite en ${topMarketShare.segment.toLowerCase()}.`
              : `Compite en ${(topCompetitorRow?.segment ?? "su mercado").toLowerCase()}.`}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
            {(topMarketShare?.rows ?? [])
              .filter((r) => !!r.name && !r.is_company)
              .slice(0, 3)
              .map((r) => (
                <View key={r.name} style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.raised }}>
                  <Text style={{ fontSize: 11, fontWeight: "800", color: colors.sub }}>{r.name}</Text>
                </View>
              ))}
            {!topMarketShare?.segment && (topCompetitorRow?.rivals ?? []).slice(0, 3).map((r) => (
              <View key={r} style={{ paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.raised }}>
                <Text style={{ fontSize: 11, fontWeight: "800", color: colors.sub }}>{r}</Text>
              </View>
            ))}
          </View>
          <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "entender-industria") as any)} style={{ marginTop: 8 }}>
            <Text style={{ fontSize: 12, fontWeight: "900", color: "#C97B63" }}>Ver análisis de industria →</Text>
          </TouchableOpacity>
        </RadarCard>
      ) : null}

      {/* Riesgos principales — con fuente, cuando la hay */}
      {topRisks.length > 0 && (
        <RadarCard tint="#f59e0b" colors={colors}>
          <RadarSectionHeader icon="alert-circle-outline" tint="#f59e0b" label="Riesgos principales" colors={colors} />
          {topRisks.map(({ risk }, i) => {
            const badge = RISK_FACT_TYPE_COLOR[risk.fact_type];
            return (
              <View key={i} style={i > 0 ? { marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border } : undefined}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ fontSize: 13, fontWeight: "900", color: colors.text, flex: 1, marginRight: 8 }}>{riskCategoryLabel(risk.category)}</Text>
                  <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: badge.bg }}>
                    <Text style={{ fontSize: 10, fontWeight: "800", color: badge.color }}>{risk.fact_type === "hecho" ? "Hecho" : risk.fact_type === "interpretacion" ? "Interpretación" : "Hipotético"}</Text>
                  </View>
                </View>
                <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 4 }}>{riskTitleExcerpt(risk.explanation)}</Text>
                <RadarSourceChips raw={risk.source_name} colors={colors} />
              </View>
            );
          })}
          <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "riesgos-a-vigilar") as any)} style={{ marginTop: 10 }}>
            <Text style={{ fontSize: 12, fontWeight: "900", color: "#f59e0b" }}>Ver todos los riesgos →</Text>
          </TouchableOpacity>
        </RadarCard>
      )}

      {/* Desglose de ingresos */}
      {sortedRevenue.length > 0 && (
        <RadarCard tint={RADAR_GOLD} colors={colors}>
          <RadarSectionHeader icon="pie-chart-outline" tint={RADAR_GOLD} label="Fuentes principales de ingresos" colors={colors} />
          {sortedRevenue.slice(0, 5).map((row) => (
            <RevenueBar key={row.category} category={row.category} percentage={row.percentage} colors={colors} />
          ))}
        </RadarCard>
      )}

      {/* Tendencias financieras */}
      {hasUsableFinancialTrends(ft) && ft && (
        <RadarCard tint="#5B9BD5" colors={colors}>
          <RadarSectionHeader icon="trending-up-outline" tint="#5B9BD5" label="Tendencias financieras" colors={colors} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            {(() => {
              const lastRev = lastRealValue(ft.revenue);
              const lastMargin = lastRealValue(ft.netMargin);
              const lastFcf = lastRealValue(ft.fcfReported);
              return (
                <>
                  {lastRev && (
                    <RadarStatTile label={`Ingresos ${ft.years[lastRev.index] ?? ""}`} value={fmtMoneyShort(lastRev.value)} delta={yoyDelta(ft.revenue, "pct")} deltaKind="pct" colors={colors} />
                  )}
                  {lastMargin && (
                    <RadarStatTile label="Margen neto" value={`${lastMargin.value.toFixed(0)}%`} delta={yoyDelta(ft.netMargin, "pp")} deltaKind="pp" colors={colors} />
                  )}
                  {!isBank && lastFcf && (
                    <RadarStatTile label={`FCF ${ft.years[lastFcf.index] ?? ""}`} value={fmtMoneyShort(lastFcf.value)} delta={yoyDelta(ft.fcfReported, "pct")} deltaKind="pct" colors={colors} />
                  )}
                </>
              );
            })()}
          </View>
          {(() => {
            const line = financialInterpretation(ft, isBank);
            return line ? (
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 10 }}>{line}</Text>
            ) : null;
          })()}
          {ft._earningsPeriodAsOf && (
            <Text style={{ fontSize: 10.5, color: colors.muted, marginTop: 8 }}>Datos al {ft._earningsPeriodAsOf}.</Text>
          )}
          <TouchableOpacity onPress={() => router.push(radarPhasePath(data.ticker, "entender-finanzas") as any)} style={{ marginTop: 8 }}>
            <Text style={{ fontSize: 12, fontWeight: "900", color: "#5B9BD5" }}>Ver análisis completo →</Text>
          </TouchableOpacity>
        </RadarCard>
      )}

      {/* Navegación hacia las demás fases — complementa RadarJourneyNav
          (arriba). Un adelanto de una línea con dato real cuando existe;
          cuando no, el mismo texto genérico (no un dato fabricado) que
          Web usa en su propia grilla de adelantos. "Mi tesis" (Fase 7)
          queda deliberadamente sin adelanto, igual que en Web. */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="compass-outline" tint={colors.accent} label="Explorar el análisis completo" colors={colors} />
        {RADAR_PHASES.filter((p): p is RadarPhase => p !== "resumen").map((phase) => (
          <TouchableOpacity
            key={phase}
            onPress={() => router.push(radarPhasePath(data.ticker, phase) as any)}
            style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={{ fontSize: 13.5, fontWeight: "700", color: colors.text }}>{RADAR_PHASE_LABELS[phase]}</Text>
              <Ionicons name="chevron-forward" size={16} color={colors.muted} />
            </View>
            <Text style={{ fontSize: 12, color: colors.sub, marginTop: 2 }} numberOfLines={1}>
              {phaseTeaser(phase, { opener, leadership, topMarketShare, topCompetitorRow, topRisksCount: topRisks.length })}
            </Text>
          </TouchableOpacity>
        ))}
      </RadarCard>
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
