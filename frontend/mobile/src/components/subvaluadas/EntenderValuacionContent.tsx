// Nuvos Radar Mobile — Entender la valuación. Rediseño "Institutional
// Luxury" (2026-12-30, rollout por etapas tras Resumen). Reference:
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
// The under_review reliability warning keeps its own always-visible,
// never-hidden treatment (never gated behind an expand, never
// softened). The three scenarios (conservador/base/optimista) keep
// their own distinct selected/unselected visual state.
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
import { LuxCard, LuxSectionLabel } from "./luxproto/LuxPrimitives";
import { RadarParagraphText } from "./design/RadarPrimitives";
import { luxColorsFor, luxRgba, LUX_FONT, LUX_SPACE, type LuxColors } from "./luxproto/luxTheme";

// VERDICT_COLOR stays real/semantic (undervalued=green, overvalued=red)
// — "fair" uses a neutral gray, since green is the dominant brand/
// action color and would be confusing doubled as "neither" here.
const VERDICT_COLOR = { undervalued: "#22c55e", overvalued: "#ef4444", fair: "#8C97AD" } as const;

function DetailRow({ label, value, colors }: { label: string; value: string; colors: LuxColors }) {
  return (
    <View style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, color: colors.textSub, flex: 1, marginRight: 8 }}>{label}</Text>
      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12.5, color: colors.text }}>{value}</Text>
    </View>
  );
}

function RangeBar({ conservative, base, optimistic, price, colors }: {
  conservative: number; base: number; optimistic: number; price: number; colors: LuxColors;
}) {
  const min = Math.min(conservative, base, optimistic, price);
  const max = Math.max(conservative, base, optimistic, price);
  const span = max - min || 1;
  const pctOf = (v: number) => ((v - min) / span) * 100;
  return (
    <View style={{ marginTop: 16 }}>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.surface3, overflow: "hidden" }}>
        <View style={{ position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: "#DD6E63", opacity: 0.3 }} />
      </View>
      <View style={{ height: 16, justifyContent: "center" }}>
        <View style={{ position: "absolute", width: 3, height: 16, borderRadius: 2, backgroundColor: colors.text, left: `${Math.max(0, Math.min(96, pctOf(price)))}%` }} />
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 2 }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textSub }}>Cons. {fmtPrice(conservative)}</Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textSub }}>Base {fmtPrice(base)}</Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textSub }}>Optim. {fmtPrice(optimistic)}</Text>
      </View>
    </View>
  );
}

/** Los 3 escenarios reales — nunca combinados ni promediados entre sí;
 * el seleccionado siempre tiene su propio estado visual distinto
 * (fondo + borde dorado), los otros dos permanecen neutrales. */
function PriceVsValue({ data, selected, onSelect, colors }: {
  data: CompanyDiagnosticData; selected: ScenarioKey; onSelect: (k: ScenarioKey) => void; colors: LuxColors;
}) {
  const valuation = data.valuation!;
  const { currentPrice } = valuation;
  const values = scenarioValues(valuation);
  const selectedValue = values[selected];
  const status = selectedValue != null ? valuationStatus(selectedValue, currentPrice ?? null) : null;
  const verdictColor = status ? VERDICT_COLOR[status.verdict] : colors.textSub;
  const verdictLabel =
    status?.verdict === "overvalued" ? `${Math.abs(status.pct).toFixed(0)}% sobrevalorada`
      : status?.verdict === "undervalued" ? `${Math.abs(status.pct).toFixed(0)}% infravalorada`
      : status ? "Valor razonable" : null;

  return (
    <View>
      <View style={{ flexDirection: "row", gap: 20 }}>
        <View>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.textSub, textTransform: "uppercase" }}>Precio actual</Text>
          <Text style={{ fontFamily: LUX_FONT.display, fontSize: 22, color: colors.text, marginTop: 2 }}>{currentPrice != null ? fmtPrice(currentPrice) : "No disponible"}</Text>
        </View>
        <View>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.textSub, textTransform: "uppercase" }}>Valor estimado — {SCENARIO_LABEL[selected]}</Text>
          <Text style={{ fontFamily: LUX_FONT.display, fontSize: 22, color: colors.gold, marginTop: 2 }}>{selectedValue != null ? fmtPrice(selectedValue) : "No disponible"}</Text>
        </View>
      </View>
      {!!verdictLabel && (
        <View style={{ marginTop: 8, alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: `${verdictColor}22` }}>
          <Text style={{ fontFamily: LUX_FONT.title, fontSize: 11.5, color: verdictColor }}>{verdictLabel}</Text>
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
                backgroundColor: isSelected ? luxRgba(colors.accent, 0.14) : colors.surface3,
                borderWidth: 1, borderColor: isSelected ? colors.accent : colors.border,
                opacity: value == null ? 0.5 : 1,
              }}
            >
              <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: isSelected ? colors.accent : colors.textSub, textTransform: "uppercase" }}>{SCENARIO_LABEL[key]}</Text>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 13, color: isSelected ? colors.accent : colors.text, marginTop: 2 }}>{value != null ? fmtPrice(value) : "—"}</Text>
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

function WhyThisValue({ data, selected, colors }: { data: CompanyDiagnosticData; selected: ScenarioKey; colors: LuxColors }) {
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
    : "Para los bancos y otras empresas financieras, Nuvos usa un modelo diferente: en vez de calcular el flujo de caja libre (el dinero que le sobra a la empresa), mide cuánto vale el dinero de los dueños comparando cuánto gana la empresa con cuánto le cuesta ese dinero.";

  return (
    <LuxCard colors={colors} tint={colors.accent}>
      <LuxSectionLabel icon="help-circle-outline" tint={colors.accent} label="¿Por qué podría valer eso?" colors={colors} />
      <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>{idea}</Text>
      <TouchableOpacity onPress={() => setOpen((o) => !o)} activeOpacity={0.75} style={{ marginTop: 10 }}>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 12, color: colors.accent }}>{open ? "Ver menos" : "Quiero entenderlo mejor"}</Text>
      </TouchableOpacity>
      {open && (
        dcfDetail && scenData ? (
          <View style={{ marginTop: 10 }}>
            <DetailRow label="Ganancia por acción usada" value={`$${scenData.eps!.toFixed(2)}`} colors={colors} />
            <DetailRow label="Múltiplo justo aplicado" value={`${scenData.fair_pe.toFixed(1)}x`} colors={colors} />
            {wacc?.wacc_pct != null && <DetailRow label="Tasa de descuento (WACC)" value={`${wacc.wacc_pct.toFixed(1)}%`} colors={colors} />}
            {!!fairPe?.primary_anchor && <DetailRow label="Referencia usada para el múltiplo" value={fairPe.primary_anchor} colors={colors} />}
            {fcfTrack && (
              <>
                <DetailRow label="Peso — enfoque de ganancias" value={`${valuation.dualTrack!.earnings_track_weight_pct!.toFixed(0)}%`} colors={colors} />
                <DetailRow label="Peso — enfoque de flujo de caja" value={`${valuation.dualTrack!.fcf_track_weight_pct!.toFixed(0)}%`} colors={colors} />
              </>
            )}
            {finalValue != null && <DetailRow label="Valor combinado (real)" value={fmtPrice(finalValue)} colors={colors} />}
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, lineHeight: 15, color: colors.textMuted, marginTop: 8 }}>
              Esto es un resumen. Puedes ver todos los detalles (cómo se calculó, qué peso tuvo cada parte, de dónde vienen los datos y sus límites) en la pestaña Valuación completa de Web.
            </Text>
          </View>
        ) : (
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 10 }}>
            Todavía no tenemos los detalles de este modelo especial para este tipo de empresa en esta vista simple.
          </Text>
        )
      )}
    </LuxCard>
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
function FairValueLineChart({ chart, colors }: { chart: NonNullable<CompanyDiagnosticData["valuation"]>["fairValueChart"]; colors: LuxColors }) {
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
        <Polyline points={toXY(prices)} fill="none" stroke={colors.textSub} strokeWidth={2} />
        <Polyline points={toXY(fairValues)} fill="none" stroke={colors.accent} strokeWidth={2} strokeDasharray="4,3" />
      </Svg>
      <View style={{ flexDirection: "row", gap: 14, marginTop: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 2, backgroundColor: colors.textSub }} />
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textSub }}>Precio real</Text>
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 10, height: 2, backgroundColor: colors.accent }} />
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textSub }}>Valor estimado por Nuvos</Text>
        </View>
      </View>
    </View>
  );
}

function HistoricalChartSection({ data, colors }: { data: CompanyDiagnosticData; colors: LuxColors }) {
  const ctx = data.valuation?.priceHistoryContext;
  if (!ctx) return null;
  const { percentileCheaperThan, daysUsed, todayBucket, buckets } = ctx;
  const markerPct = priceHistoryMarkerPct(percentileCheaperThan);

  return (
    <LuxCard colors={colors} tint={colors.accent}>
      <LuxSectionLabel icon="time-outline" tint={colors.accent} label="¿Cómo ha variado esto en el tiempo?" colors={colors} />
      <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
        El precio real de la acción y el valor que calcula Nuvos no siempre suben y bajan igual — aquí puedes ver cómo se compararon a lo largo de los años.
      </Text>

      <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text, marginTop: 12 }}>{priceHistoryHeadline(todayBucket, data.ticker)}</Text>
      <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, lineHeight: 17, color: colors.textSub, marginTop: 2 }}>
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
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 10, color: BUCKET_COLOR.cheap }}>{PRICE_HISTORY_COPY.bucket.cheap}</Text>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 10, color: colors.textMuted }}>{PRICE_HISTORY_COPY.bucket.normal}</Text>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 10, color: BUCKET_COLOR.expensive }}>{PRICE_HISTORY_COPY.bucket.expensive}</Text>
      </View>

      <FairValueLineChart chart={data.valuation?.fairValueChart ?? null} colors={colors} />

      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 11, color: colors.textMuted, textTransform: "uppercase", marginTop: 14, marginBottom: 8 }}>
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
              backgroundColor: isToday ? `${BUCKET_COLOR[key]}22` : colors.surface3,
              borderWidth: isToday ? 1 : 0, borderColor: `${BUCKET_COLOR[key]}99`,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Text style={{ fontFamily: LUX_FONT.title, fontSize: 10.5, color: BUCKET_COLOR[key], textTransform: "uppercase" }}>{PRICE_HISTORY_COPY.bucket[key]}</Text>
              {isToday && (
                <View style={{ paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, backgroundColor: `${BUCKET_COLOR[key]}33` }}>
                  <Text style={{ fontFamily: LUX_FONT.title, fontSize: 9, color: BUCKET_COLOR[key] }}>{PRICE_HISTORY_COPY.today}</Text>
                </View>
              )}
            </View>
            {b ? (
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 4 }}>
                {PRICE_HISTORY_COPY.timesHigher(b.timesHigherLater, b.daysCount)}{" · "}
                {PRICE_HISTORY_COPY.typicalReturn}:{" "}
                <Text style={{ color: b.medianReturnPct >= 0 ? "#4FA695" : "#DD6E63", fontFamily: LUX_FONT.title }}>
                  {b.medianReturnPct >= 0 ? "+" : ""}{b.medianReturnPct.toFixed(1)}%
                </Text>
              </Text>
            ) : (
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, color: colors.textMuted, marginTop: 4 }}>{PRICE_HISTORY_COPY.insufficientData}</Text>
            )}
          </View>
        );
      })}
    </LuxCard>
  );
}

function SotpComplementaryCard({ sotp, colors }: { sotp: NonNullable<NonNullable<CompanyDiagnosticData["valuation"]>["sotpEstimate"]>; colors: LuxColors }) {
  return (
    <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: 14, padding: 14, borderRadius: 14, backgroundColor: luxRgba(colors.accent, 0.08), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.3) }}>
      <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.accent, textTransform: "uppercase", marginBottom: 6 }}>Estimación SOTP (complementaria)</Text>
      <View style={{ flexDirection: "row", gap: 14, flexWrap: "wrap", marginBottom: 6 }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub }}>Pesimista <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{fmtPrice(sotp.bear)}</Text></Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub }}>Base <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{fmtPrice(sotp.base)}</Text></Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub }}>Optimista <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{fmtPrice(sotp.bull)}</Text></Text>
      </View>
      <RadarParagraphText text={sotp.methodologyNoteEs} style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, lineHeight: 17, color: colors.textSub }} />
    </View>
  );
}

export function EntenderValuacionContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  const [selected, setSelected] = useState<ScenarioKey>("base");
  const valuation = data.valuation;

  // Exact Web gate — this phase cannot show a valuation that doesn't
  // exist. Mirrors the honest "unavailable" degraded state the shell
  // already handles for a missing valuation altogether.
  if (!valuation) {
    return (
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 16, borderRadius: 16, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13.5, lineHeight: 19, color: colors.textSub, fontStyle: "italic" }}>
          Todavía no tenemos una valoración real calculada para {data.ticker}.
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
        <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 14, borderRadius: 14, backgroundColor: "rgba(239,68,68,0.08)", borderLeftWidth: 3, borderLeftColor: colors.down }}>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.down, textTransform: "uppercase", marginBottom: 4 }}>Valoración en revisión</Text>
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12, lineHeight: 17, color: colors.textSub }}>
            Estos números son reales y se pueden comprobar, pero todavía no debes tomarlos como una conclusión final.
            {valuation.reviewReason ? ` ${valuation.reviewReason}` : ""}
          </Text>
        </View>
      )}

      {!!valuation.sotpEstimate && <SotpComplementaryCard sotp={valuation.sotpEstimate} colors={colors} />}

      {/* A. ¿Cuánto cuesta y cuánto podría valer? */}
      <LuxCard colors={colors} elevated tint={colors.accent}>
        <LuxSectionLabel icon="analytics-outline" tint={colors.accent} label="¿Cuánto cuesta y cuánto podría valer?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub, marginBottom: 10 }}>
          El precio es lo que la gente paga hoy por la acción. El valor estimado es lo que el modelo de Nuvos calcula que debería valer el negocio. Esto no es un consejo para comprar o vender.
        </Text>
        <PriceVsValue data={data} selected={selected} onSelect={setSelected} colors={colors} />
      </LuxCard>

      {/* B. ¿Por qué podría valer eso? */}
      <WhyThisValue data={data} selected={selected} colors={colors} />

      {/* Gráfica histórica */}
      <HistoricalChartSection data={data} colors={colors} />

      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: 14, flexDirection: "row", gap: 6, justifyContent: "center" }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, color: colors.textSub, textAlign: "center" }}>
          Esta información es educativa. No es un consejo para comprar o vender.
        </Text>
      </View>
    </View>
  );
}
