// Nuvos Radar Mobile — Entender la valuación (Fase 10, parity audit,
// 2026-12-09; rediseño visual Fase 12, 2026-12-10). Reference:
// frontend/web/src/components/subvaluadas/EntenderValuacionPreview.tsx
// — confirmed the REAL production component (imported by the real
// production route; `ValuacionPreview.tsx` confirmed dead code,
// imported nowhere).
//
// Uses ONLY `company-diagnostic`'s payload — no qualitative-content
// dependency, confirmed by inspecting Web's real component signature
// (takes only `data`).
//
// P0 integrity discipline: this file NEVER recomputes an intrinsic
// value, WACC, growth rate, multiple, or any other financial figure.
// Every number shown is read directly from `data.valuation`; every
// gate (hasDcfDetail, hasRealFcfTrack) is an exact port of Web's own
// real gating logic (radarValuacionFormat.ts). The historical chart
// section is a deliberate visual simplification of Web's SVG
// FairValueLineChart (two native lines instead of a shaded-region SVG
// polygon chart) — same real points, same real values, never a
// different data source or a new calculation.
//
// Fase 12: the under_review reliability warning keeps its own
// always-visible, never-hidden treatment (never gated behind an
// expand, never softened) — only its container now uses the shared
// design tokens. The three scenarios (conservador/base/optimista)
// keep their own distinct selected/unselected visual state.
import React, { useState } from "react";
import { Text, TouchableOpacity, View } from "react-native";
import Svg, { Polyline } from "react-native-svg";
import { useTheme } from "../../lib/ThemeContext";
import {
  fmtPrice,
  type CompanyDiagnosticData,
} from "../../lib/types/companyDiagnostic";
import {
  SCENARIO_LABEL,
  scenarioValues,
  scenarioBreakdownKey,
  hasDcfDetail,
  hasRealFcfTrack,
  priceHistoryMarkerPct,
  BUCKET_ORDER,
  BUCKET_COLOR,
  PRICE_HISTORY_COPY,
  valuationStatus,
  type ScenarioKey,
} from "../../lib/radarValuacionFormat";
import { RadarCard, RadarSectionHeader, RadarParagraphText } from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, type RadarColors } from "./design/radarTheme";

// Rediseño visual profundo (2026-12-15): BLOCK_BLUE (decorative icon
// tint) moves to the green accent like every other phase. VERDICT_COLOR
// stays real/semantic (undervalued=green, overvalued=red) — "fair" moves
// off the old gold to a neutral gray, since green is now the dominant
// brand/action color and would be confusing doubled as "neither" here.
const VERDICT_COLOR = { undervalued: "#22c55e", overvalued: "#ef4444", fair: "#8C97AD" } as const;

function DetailRow({ label, value, colors }: { label: string; value: string; colors: RadarColors }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={{ fontSize: 12, color: colors.sub, flex: 1, marginRight: 8 }}>{label}</Text>
      <Text style={{ fontSize: 12.5, fontWeight: "800", color: colors.text }}>{value}</Text>
    </View>
  );
}

function RangeBar({ conservative, base, optimistic, price, colors }: {
  conservative: number; base: number; optimistic: number; price: number; colors: RadarColors;
}) {
  const min = Math.min(conservative, base, optimistic, price);
  const max = Math.max(conservative, base, optimistic, price);
  const span = max - min || 1;
  const pctOf = (v: number) => ((v - min) / span) * 100;
  return (
    <View style={{ marginTop: 16 }}>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.raised, overflow: "hidden" }}>
        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "#DD6E63", opacity: 0.3 }} />
      </View>
      <View style={{ height: 16, justifyContent: "center" }}>
        <View style={{ position: "absolute", width: 3, height: 16, borderRadius: 2, backgroundColor: colors.text, left: `${Math.max(0, Math.min(96, pctOf(price)))}%` }} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
        <Text style={{ fontSize: 10.5, color: colors.sub }}>Cons. {fmtPrice(conservative)}</Text>
        <Text style={{ fontSize: 10.5, color: colors.sub }}>Base {fmtPrice(base)}</Text>
        <Text style={{ fontSize: 10.5, color: colors.sub }}>Optim. {fmtPrice(optimistic)}</Text>
      </View>
    </View>
  );
}

/** Los 3 escenarios reales — nunca combinados ni promediados entre sí;
 * el seleccionado siempre tiene su propio estado visual distinto
 * (fondo + borde dorado), los otros dos permanecen neutrales. */
function PriceVsValue({ data, selected, onSelect, colors }: {
  data: CompanyDiagnosticData; selected: ScenarioKey; onSelect: (k: ScenarioKey) => void; colors: RadarColors;
}) {
  const valuation = data.valuation!;
  const { currentPrice } = valuation;
  const values = scenarioValues(valuation);
  const selectedValue = values[selected];
  const status = selectedValue != null ? valuationStatus(selectedValue, currentPrice ?? null) : null;
  const verdictColor = status ? VERDICT_COLOR[status.verdict] : colors.sub;
  const verdictLabel =
    status?.verdict === "overvalued" ? `${Math.abs(status.pct).toFixed(0)}% sobrevalorada`
      : status?.verdict === "undervalued" ? `${Math.abs(status.pct).toFixed(0)}% infravalorada`
      : status ? "Valor razonable" : null;

  return (
    <View>
      <View style={{ flexDirection: "row", gap: 20 }}>
        <View>
          <Text style={{ fontSize: 10, fontWeight: "900", color: colors.sub, textTransform: "uppercase" }}>Precio actual</Text>
          <Text style={{ fontSize: 22, fontWeight: "900", color: colors.text, marginTop: 2 }}>{currentPrice != null ? fmtPrice(currentPrice) : "No disponible"}</Text>
        </View>
        <View>
          <Text style={{ fontSize: 10, fontWeight: "900", color: colors.sub, textTransform: "uppercase" }}>Valor estimado — {SCENARIO_LABEL[selected]}</Text>
          <Text style={{ fontSize: 22, fontWeight: "900", color: colors.accent, marginTop: 2 }}>{selectedValue != null ? fmtPrice(selectedValue) : "No disponible"}</Text>
        </View>
      </View>
      {!!verdictLabel && (
        <View style={{ marginTop: 8, alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: `${verdictColor}22` }}>
          <Text style={{ fontSize: 11.5, fontWeight: "800", color: verdictColor }}>{verdictLabel}</Text>
        </View>
      )}
      <View style={{ flexDirection: "row", gap: 8, marginTop: 14 }}>
        {(Object.keys(SCENARIO_LABEL) as ScenarioKey[]).map((key) => {
          const value = values[key];
          const isSelected = key === selected;
          return (
            <TouchableOpacity
              key={key} disabled={value == null} onPress={() => onSelect(key)}
              style={{
                flex: 1, borderRadius: 14, paddingVertical: 10, alignItems: "center",
                backgroundColor: isSelected ? hexToRgba(colors.accent, 0.14) : colors.raised,
                borderWidth: 1, borderColor: isSelected ? colors.accent : colors.border,
                opacity: value == null ? 0.5 : 1,
              }}
            >
              <Text style={{ fontSize: 9.5, fontWeight: "900", color: isSelected ? colors.accent : colors.sub, textTransform: "uppercase" }}>{SCENARIO_LABEL[key]}</Text>
              <Text style={{ fontSize: 13, fontWeight: "900", color: isSelected ? colors.accent : colors.text, marginTop: 2 }}>{value != null ? fmtPrice(value) : "—"}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {values.conservative != null && values.base != null && values.optimistic != null && currentPrice != null && currentPrice > 0 && (
        <RangeBar conservative={values.conservative} base={values.base} optimistic={values.optimistic} price={currentPrice} colors={colors} />
      )}
    </View>
  );
}

function WhyThisValue({ data, selected, colors }: { data: CompanyDiagnosticData; selected: ScenarioKey; colors: RadarColors }) {
  const valuation = data.valuation!;
  const [open, setOpen] = useState(false);
  const breakdown = valuation.scenarioBreakdown;
  const scenKey = scenarioBreakdownKey(selected);
  const scenData = breakdown?.[scenKey];
  const dcfDetail = hasDcfDetail(breakdown, scenData);
  const fcfTrack = hasRealFcfTrack(selected, valuation.dualTrack);
  const wacc = valuation.waccDetails;
  const fairPe = valuation.fairPeBreakdown;
  const values = scenarioValues(valuation);
  const finalValue = values[selected];

  const idea = dcfDetail
    ? "Nuvos estima el valor de la empresa analizando sus ganancias, el dinero que genera y los supuestos sobre su futuro."
    : "Nuvos usa un modelo distinto para empresas del sector financiero: estima cuánto vale su capital propio a partir de su rentabilidad frente a su costo, en vez de proyectar flujo de caja libre.";

  return (
    <RadarCard colors={colors} tint={colors.accent}>
      <RadarSectionHeader icon="help-circle-outline" tint={colors.accent} label="¿Por qué podría valer eso?" colors={colors} />
      <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>{idea}</Text>
      <TouchableOpacity onPress={() => setOpen((o) => !o)} activeOpacity={0.75} style={{ marginTop: 10 }}>
        <Text style={{ fontSize: 12, fontWeight: "900", color: colors.accent }}>{open ? "Ver menos" : "Quiero entenderlo mejor"}</Text>
      </TouchableOpacity>
      {open && (
        dcfDetail && scenData ? (
          <View style={{ marginTop: 10 }}>
            <DetailRow label="Ganancia por acción usada" value={`$${scenData.eps!.toFixed(2)}`} colors={colors} />
            <DetailRow label="Múltiplo justo aplicado" value={`${scenData.fair_pe.toFixed(1)}x`} colors={colors} />
            {wacc?.wacc_pct != null && <DetailRow label="Tasa de descuento (WACC)" value={`${wacc.wacc_pct.toFixed(1)}%`} colors={colors} />}
            {!!fairPe?.primary_anchor && <DetailRow label="Ancla del múltiplo justo" value={fairPe.primary_anchor} colors={colors} />}
            {fcfTrack && (
              <>
                <DetailRow label="Peso — enfoque de ganancias" value={`${valuation.dualTrack!.earnings_track_weight_pct!.toFixed(0)}%`} colors={colors} />
                <DetailRow label="Peso — enfoque de flujo de caja" value={`${valuation.dualTrack!.fcf_track_weight_pct!.toFixed(0)}%`} colors={colors} />
              </>
            )}
            {finalValue != null && <DetailRow label="Valor combinado (real)" value={fmtPrice(finalValue)} colors={colors} />}
            <Text style={{ fontSize: 11, lineHeight: 15, color: colors.muted, marginTop: 8 }}>
              Esta es una síntesis — el desglose completo (metodología, ponderaciones, fuentes y limitaciones) vive en la pestaña Valuación completa de Web.
            </Text>
          </View>
        ) : (
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 10 }}>
            Los supuestos detallados de este modelo sectorial específico todavía no están disponibles en esta vista simplificada.
          </Text>
        )
      )}
    </RadarCard>
  );
}

function priceHistoryHeadline(bucket: "cheap" | "normal" | "expensive", ticker: string) {
  return PRICE_HISTORY_COPY.headline[bucket](ticker);
}
function priceHistorySubheadline(bucket: "cheap" | "normal" | "expensive", pct: number, days: number) {
  return PRICE_HISTORY_COPY.subheadline[bucket](pct, days);
}

/** Simplified native line chart — two real series (price, fair value),
 * no shaded-region polygons (Web's own SVG does cheap/expensive
 * shading between the lines; omitted here as a deliberate visual
 * simplification, never a change to the underlying real points). */
function FairValueLineChart({ chart, colors }: { chart: NonNullable<CompanyDiagnosticData["valuation"]>["fairValueChart"]; colors: RadarColors }) {
  if (!chart || chart.points.length < 2) return null;
  const width = 280;
  const height = 110;
  const prices = chart.points.map((p) => p.price);
  const fairValues = chart.points.map((p) => p.fairValue);
  const all = [...prices, ...fairValues];
  const min = Math.min(...all) * 0.94;
  const max = Math.max(...all) * 1.06;
  const span = max - min || 1;
  const toXY = (vals: number[]) =>
    vals.map((v, i) => `${(i / (vals.length - 1)) * width},${height - ((v - min) / span) * height}`).join(" ");
  return (
    <View style={{ marginTop: 12 }}>
      <Svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <Polyline points={toXY(prices)} fill="none" stroke={colors.sub} strokeWidth={2} />
        <Polyline points={toXY(fairValues)} fill="none" stroke={colors.accent} strokeWidth={2} strokeDasharray="4,3" />
      </Svg>
      <View style={{ flexDirection: "row", gap: 14, marginTop: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 2, backgroundColor: colors.sub }} />
          <Text style={{ fontSize: 10.5, color: colors.sub }}>Precio real</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 2, backgroundColor: colors.accent }} />
          <Text style={{ fontSize: 10.5, color: colors.sub }}>Valor estimado por Nuvos</Text>
        </View>
      </View>
    </View>
  );
}

function HistoricalChartSection({ data, colors }: { data: CompanyDiagnosticData; colors: RadarColors }) {
  const ctx = data.valuation?.priceHistoryContext;
  if (!ctx) return null;
  const { percentileCheaperThan, daysUsed, todayBucket, buckets } = ctx;
  const markerPct = priceHistoryMarkerPct(percentileCheaperThan);

  return (
    <RadarCard colors={colors} tint={colors.accent}>
      <RadarSectionHeader icon="time-outline" tint={colors.accent} label="¿Cómo ha variado esto en el tiempo?" colors={colors} />
      <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
        El precio real de la acción y el valor estimado por Nuvos no siempre se han movido igual — aquí puedes ver esa relación a lo largo de los años.
      </Text>

      <Text style={{ fontSize: 14, fontWeight: "900", color: colors.text, marginTop: 12 }}>{priceHistoryHeadline(todayBucket, data.ticker)}</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: colors.sub, marginTop: 2 }}>
        {priceHistorySubheadline(todayBucket, percentileCheaperThan, daysUsed)}
      </Text>

      <View style={{ marginTop: 14 }}>
        <View style={{ height: 8, borderRadius: 4, overflow: "hidden", flexDirection: "row" }}>
          <View style={{ flex: 1, backgroundColor: BUCKET_COLOR.cheap }} />
          <View style={{ flex: 1, backgroundColor: colors.border }} />
          <View style={{ flex: 1, backgroundColor: BUCKET_COLOR.expensive }} />
        </View>
        <View style={{ height: 14, justifyContent: "center" }}>
          <View style={{ position: "absolute", width: 2, height: 14, backgroundColor: colors.text, left: `${markerPct}%` }} />
        </View>
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
        <Text style={{ fontSize: 10, fontWeight: "800", color: BUCKET_COLOR.cheap }}>{PRICE_HISTORY_COPY.bucket.cheap}</Text>
        <Text style={{ fontSize: 10, fontWeight: "800", color: colors.muted }}>{PRICE_HISTORY_COPY.bucket.normal}</Text>
        <Text style={{ fontSize: 10, fontWeight: "800", color: BUCKET_COLOR.expensive }}>{PRICE_HISTORY_COPY.bucket.expensive}</Text>
      </View>

      <FairValueLineChart chart={data.valuation?.fairValueChart ?? null} colors={colors} />

      <Text style={{ fontSize: 11, fontWeight: "900", color: colors.muted, textTransform: "uppercase", marginTop: 14, marginBottom: 8 }}>
        {PRICE_HISTORY_COPY.whatHappened}
      </Text>
      {BUCKET_ORDER.map((key) => {
        const b = buckets[key];
        const isToday = key === todayBucket;
        return (
          <View
            key={key}
            style={{
              borderRadius: 14, padding: 10, marginBottom: 8,
              backgroundColor: isToday ? `${BUCKET_COLOR[key]}22` : colors.raised,
              borderWidth: isToday ? 1 : 0, borderColor: `${BUCKET_COLOR[key]}99`,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontSize: 10.5, fontWeight: "900", color: BUCKET_COLOR[key], textTransform: "uppercase" }}>{PRICE_HISTORY_COPY.bucket[key]}</Text>
              {isToday && (
                <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: `${BUCKET_COLOR[key]}33` }}>
                  <Text style={{ fontSize: 9, fontWeight: "900", color: BUCKET_COLOR[key] }}>{PRICE_HISTORY_COPY.today}</Text>
                </View>
              )}
            </View>
            {b ? (
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 4 }}>
                {PRICE_HISTORY_COPY.timesHigher(b.timesHigherLater, b.daysCount)}{" · "}
                {PRICE_HISTORY_COPY.typicalReturn}:{" "}
                <Text style={{ color: b.medianReturnPct >= 0 ? "#4FA695" : "#DD6E63", fontWeight: "800" }}>
                  {b.medianReturnPct >= 0 ? "+" : ""}{b.medianReturnPct.toFixed(1)}%
                </Text>
              </Text>
            ) : (
              <Text style={{ fontSize: 11, color: colors.muted, marginTop: 4 }}>{PRICE_HISTORY_COPY.insufficientData}</Text>
            )}
          </View>
        );
      })}
    </RadarCard>
  );
}

function SotpComplementaryCard({ sotp, colors }: { sotp: NonNullable<NonNullable<CompanyDiagnosticData["valuation"]>["sotpEstimate"]>; colors: RadarColors }) {
  return (
    <View style={{ marginHorizontal: 16, marginTop: 14, padding: 14, borderRadius: 14, backgroundColor: hexToRgba(colors.accent, 0.08), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.3) }}>
      <Text style={{ fontSize: 10, fontWeight: "900", color: colors.accent, textTransform: "uppercase", marginBottom: 6 }}>Estimación SOTP (complementaria)</Text>
      <View style={{ flexDirection: "row", gap: 14, flexWrap: "wrap", marginBottom: 6 }}>
        <Text style={{ fontSize: 12.5, color: colors.sub }}>Pesimista <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtPrice(sotp.bear)}</Text></Text>
        <Text style={{ fontSize: 12.5, color: colors.sub }}>Base <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtPrice(sotp.base)}</Text></Text>
        <Text style={{ fontSize: 12.5, color: colors.sub }}>Optimista <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtPrice(sotp.bull)}</Text></Text>
      </View>
      <RadarParagraphText text={sotp.methodologyNoteEs} style={{ fontSize: 12, lineHeight: 17, color: colors.sub }} />
    </View>
  );
}

export function EntenderValuacionContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const [selected, setSelected] = useState<ScenarioKey>("base");
  const valuation = data.valuation;

  // Exact Web gate — this phase cannot show a valuation that doesn't
  // exist. Mirrors the honest "unavailable" degraded state the shell
  // already handles for a missing valuation altogether.
  if (!valuation) {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontSize: 13.5, lineHeight: 19, color: colors.sub, fontStyle: "italic" }}>
          Todavía no hay una valoración real calculada para {data.ticker}.
        </Text>
      </View>
    );
  }

  const underReview = valuation.validationStatus === "under_review";

  return (
    <View>
      {/* Nunca se oculta ni se suaviza esta advertencia — una valoración
          en revisión nunca se presenta como validada. Siempre visible,
          nunca detrás de un expand. */}
      {underReview && (
        <View style={{ marginHorizontal: 16, marginTop: 16, padding: 14, borderRadius: 14, backgroundColor: "rgba(239,68,68,0.08)", borderLeftWidth: 3, borderLeftColor: colors.down }}>
          <Text style={{ fontSize: 10, fontWeight: "900", color: colors.down, textTransform: "uppercase", marginBottom: 4 }}>Valoración en revisión</Text>
          <Text style={{ fontSize: 12, lineHeight: 17, color: colors.sub }}>
            Estos números son reales y trazables, pero todavía no deben leerse como una conclusión validada.
            {valuation.reviewReason ? ` ${valuation.reviewReason}` : ""}
          </Text>
        </View>
      )}

      {!!valuation.sotpEstimate && <SotpComplementaryCard sotp={valuation.sotpEstimate} colors={colors} />}

      {/* A. ¿Cuánto cuesta y cuánto podría valer? */}
      <RadarCard colors={colors} tint={colors.accent}>
        <RadarSectionHeader icon="analytics-outline" tint={colors.accent} label="¿Cuánto cuesta y cuánto podría valer?" colors={colors} />
        <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub, marginBottom: 10 }}>
          El precio es lo que el mercado paga hoy; el valor estimado es lo que el modelo de Nuvos calcula que podría valer el negocio. No es una recomendación de compra o venta.
        </Text>
        <PriceVsValue data={data} selected={selected} onSelect={setSelected} colors={colors} />
      </RadarCard>

      {/* B. ¿Por qué podría valer eso? */}
      <WhyThisValue data={data} selected={selected} colors={colors} />

      {/* Gráfica histórica */}
      <HistoricalChartSection data={data} colors={colors} />

      <View style={{ marginHorizontal: 16, marginTop: 14, flexDirection: "row", gap: 6, justifyContent: "center" }}>
        <Text style={{ fontSize: 11, color: colors.sub, textAlign: "center" }}>
          Esta información es educativa y no constituye una recomendación de compra o venta.
        </Text>
      </View>
    </View>
  );
}
