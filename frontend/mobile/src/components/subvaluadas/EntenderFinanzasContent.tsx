// Nuvos Radar Mobile — Entender las finanzas. Rediseño "Institutional
// Luxury" (2026-12-30, rollout por etapas tras Resumen). Reference:
// frontend/web/src/components/subvaluadas/EntenderFinanzasPreview.tsx
// (the REAL production component).
//
// Uses ONLY `company-diagnostic`'s payload (financialTrends +
// sectorModelNote) — confirmed by inspection that Web's real component
// here takes no `editorial`/`leadership`/`industry` prop at all, unlike
// every phase since Fase 5. No qualitative-content call in this file.
//
// OCF vs. FCF discipline (explicit, per this phase's instruction):
// `operatingCashFlow` and `capex` are shown as their own real reported
// series, never netted here; `fcfReported` is shown as its own real
// field (OCF − |capex| AS ACTUALLY REPORTED, computed by the backend,
// never recomputed in this file); `fcfNormalized` is ALWAYS labeled
// "ajuste propio de Nuvos (no es el flujo de caja realmente
// reportado)" wherever it appears, exactly like Web, and never shown
// without `fcfReported` already visible alongside it. The dashed,
// badge-marked callout stays clearly separate from the solid
// real-figures flow above it, instead of relying on text alone to
// carry that difference.
//
// Bank/insurer gate: sections C ("¿Genera efectivo?") and D ("¿Puede
// pagar sus deudas?") use the exact same `isFinancialSector` check
// Resumen already uses (sourced from the backend's own
// `sectorModelNote.sector_type`, never a client-side sector-string
// guess) — an honest "no disponible de forma comparable" replaces the
// metric, never a forced number.
import React from "react";
import { Text, View } from "react-native";
import { useTheme } from "../../lib/ThemeContext";
import type { CompanyDiagnosticData } from "../../lib/types/companyDiagnostic";
import {
  lastReal,
  sellingMoreIdea,
  buildObservations,
  debtAndCash,
  isFinancialSector,
  yoyDelta,
  financialInterpretation,
  fmtMoney,
} from "../../lib/radarFinanzasFormat";
import { LuxCard, LuxSectionLabel, LuxStatTile, LuxGroupedBars } from "./luxproto/LuxPrimitives";
import { luxColorsFor, luxRgba, LUX_FONT, LUX_SPACE, type LuxColors } from "./luxproto/luxTheme";

function deltaProps(delta: number | null, kind: "pct" | "pp") {
  if (delta == null) return { deltaLabel: undefined, deltaUp: false, deltaNeutral: true };
  return {
    deltaLabel: `${delta > 0 ? "+" : ""}${delta.toFixed(1)}${kind === "pp" ? "pp" : "%"}`,
    deltaUp: delta > 0,
    deltaNeutral: Math.abs(delta) < 0.05,
  };
}

/** Up to 3 most recent real years, revenue bars always, FCF bars only
 * when `showFcf` (never for a bank/insurer) — via the shared
 * LuxGroupedBars primitive (own row/series highlighted by color, never
 * renormalized). */
function DualTrendBarChart({ years, revenue, fcf, showFcf, colors }: {
  years: string[]; revenue: (number | null)[]; fcf: (number | null)[]; showFcf: boolean; colors: LuxColors;
}) {
  const rows = years
    .map((y, i) => ({ year: y, revenue: revenue[i], fcf: showFcf ? fcf[i] : null }))
    .filter((r) => r.revenue != null)
    .slice(-3);
  if (rows.length === 0) return null;
  return (
    <View style={{ marginTop: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.accent }} />
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11, color: colors.textSub }}>Ingresos</Text>
        </View>
        {showFcf && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.textMuted }} />
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11, color: colors.textSub }}>FCF reportado</Text>
          </View>
        )}
      </View>
      <LuxGroupedBars
        colors={colors}
        categories={rows.map((r) => r.year)}
        series={[
          { values: rows.map((r) => r.revenue), color: colors.accent },
          ...(showFcf ? [{ values: rows.map((r) => r.fcf), color: colors.textMuted }] : []),
        ]}
      />
    </View>
  );
}

function RevenueBarChart({ years, revenue, colors }: { years: string[]; revenue: (number | null)[]; colors: LuxColors }) {
  const rows = years.map((y, i) => ({ year: y, value: revenue[i] })).filter((r) => r.value != null).slice(-5);
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((r) => r.value as number));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, height: 100, marginTop: 10 }}>
      {rows.map((r) => (
        <View key={r.year} style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 10, color: colors.textSub }}>{fmtMoney(r.value)}</Text>
          <View style={{ width: "70%", height: Math.max(6, ((r.value as number) / max) * 60), backgroundColor: colors.accent, borderRadius: 3, marginTop: 3 }} />
          <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11, color: colors.textSub, marginTop: 4 }}>{r.year}</Text>
        </View>
      ))}
    </View>
  );
}

function MarginOutOf100({ marginPct, colors }: { marginPct: number; colors: LuxColors }) {
  const kept = Math.max(0, Math.min(100, marginPct));
  return (
    <View style={{ marginTop: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
        <Text style={{ fontFamily: LUX_FONT.display, fontSize: 26, color: colors.accent }}>${kept.toFixed(0)}</Text>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, color: colors.textSub, flex: 1 }}>de cada $100 que vende, como ganancia</Text>
      </View>
      <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: "hidden", marginTop: 6 }}>
        <View style={{ height: "100%", width: `${kept}%`, backgroundColor: colors.accent, borderRadius: 4 }} />
      </View>
    </View>
  );
}

/** Cadena OCF → CapEx → FCF reportado — siempre cifras reales,
 * reportadas, nunca el ajuste normalizado (ese vive aparte, en
 * `NormalizedFcfNote`, con su propio tratamiento visual). */
function CashFlowSteps({ steps, colors }: { steps: { label: string; value: string }[]; colors: LuxColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      {steps.map((step, i) => (
        <View key={step.label}>
          <View style={{ borderRadius: 14, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: luxRgba(colors.accent, 0.1), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.35), alignItems: "center" }}>
            <Text style={{ fontFamily: LUX_FONT.title, fontSize: 14, color: colors.text }}>{step.value}</Text>
            <Text style={{ fontFamily: LUX_FONT.body, fontSize: 11, color: colors.textSub }}>{step.label}</Text>
          </View>
          {i < steps.length - 1 && <Text style={{ textAlign: "center", color: colors.textSub, marginVertical: 2 }}>↓</Text>}
        </View>
      ))}
    </View>
  );
}

/** El ajuste normalizado de Nuvos — SIEMPRE con su propio borde
 * punteado + badge "Ajuste Nuvos" y SIEMPRE después de que el FCF
 * reportado real ya esté visible (nunca sustituyéndolo). El punteado
 * es intencional: visualmente distinto de los pasos reales reportados
 * arriba, para que nunca se confunda uno con el otro. */
function NormalizedFcfNote({ year, value, colors }: { year: string; value: number; colors: LuxColors }) {
  return (
    <View style={{ marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: colors.surface3, borderWidth: 1.5, borderColor: colors.textMuted, borderStyle: "dashed" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: colors.border }}>
          <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 9.5, color: colors.textSub, textTransform: "uppercase" }}>Ajuste Nuvos</Text>
        </View>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textMuted, flex: 1 }}>no es el flujo de caja que la empresa reportó</Text>
      </View>
      <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub }}>
        Separamos el dinero usado para mantener el negocio del dinero usado para crecer. Con ese ajuste, el flujo de caja "normalizado" en {year}{" "}
        sería de <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{fmtMoney(value)}</Text>.
      </Text>
    </View>
  );
}

function DebtVsCashView({ debt, cash, colors }: { debt: number; cash: number; colors: LuxColors }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
      <View style={{ flex: 1, borderRadius: 14, padding: 12, backgroundColor: colors.surface3 }}>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.textSub, textTransform: "uppercase", marginBottom: 4 }}>Deuda financiera</Text>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }}>{fmtMoney(debt)}</Text>
      </View>
      <View style={{ flex: 1, borderRadius: 14, padding: 12, backgroundColor: luxRgba(colors.accent, 0.1), borderWidth: 1, borderColor: luxRgba(colors.accent, 0.4) }}>
        <Text style={{ fontFamily: LUX_FONT.caption, fontSize: 10, color: colors.accent, textTransform: "uppercase", marginBottom: 4 }}>Efectivo disponible</Text>
        <Text style={{ fontFamily: LUX_FONT.title, fontSize: 15, color: colors.text }}>{fmtMoney(cash)}</Text>
      </View>
    </View>
  );
}

function NotApplicableForSector({ reason, colors }: { reason: string; colors: LuxColors }) {
  return (
    <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.textSub, fontStyle: "italic", marginTop: 10 }}>
      No disponible de forma comparable para este tipo de negocio — {reason}
    </Text>
  );
}

export function EntenderFinanzasContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  const ft = data.financialTrends;
  const isBank = isFinancialSector(data.sectorModelNote);

  // Exact Web gate — this whole phase depends on real annual
  // statements and cannot be built without inventing figures.
  if (!ft || ft.years.length === 0) {
    return (
      <View style={{ marginHorizontal: LUX_SPACE.lg, marginTop: LUX_SPACE.lg, padding: 16, borderRadius: 16, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13.5, lineHeight: 19, color: colors.textSub, fontStyle: "italic" }}>
          Todavía no hay suficientes años de datos financieros reales de {data.ticker} — esta fase necesita ese
          historial y no podemos inventar cifras para completarla.
        </Text>
      </View>
    );
  }

  const latestRevenue = lastReal(ft.revenue, ft.years);
  const latestNetMargin = lastReal(ft.netMargin, ft.years);
  const latestOperatingMargin = lastReal(ft.operatingMargin, ft.years);
  const latestNetIncome = lastReal(ft.netIncome, ft.years);
  const latestOcf = lastReal(ft.operatingCashFlow, ft.years);
  const latestCapex = lastReal(ft.capex, ft.years);
  const latestFcfReported = lastReal(ft.fcfReported, ft.years);
  const latestFcfNormalized = lastReal(ft.fcfNormalized, ft.years);
  const interpretation = financialInterpretation(ft, isBank);
  const observations = buildObservations(ft, isBank);
  const debtCash = debtAndCash(ft);

  return (
    <View>
      {/* Snapshot — mismas cifras que las tarjetas de abajo, nunca una fuente distinta */}
      <LuxCard colors={colors} elevated tint={colors.accent}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {latestRevenue && (
            <LuxStatTile label={`Ingresos (${latestRevenue.year})`} value={fmtMoney(latestRevenue.value)} colors={colors} {...deltaProps(yoyDelta(ft.revenue, "pct"), "pct")} />
          )}
          {latestNetMargin && (
            <LuxStatTile label="Margen neto" value={`${latestNetMargin.value.toFixed(1)}%`} colors={colors} {...deltaProps(yoyDelta(ft.netMargin, "pp"), "pp")} />
          )}
          {!isBank && latestFcfReported && (
            <LuxStatTile label={`FCF reportado (${latestFcfReported.year})`} value={fmtMoney(latestFcfReported.value)} colors={colors} {...deltaProps(yoyDelta(ft.fcfReported, "pct"), "pct")} />
          )}
        </View>
        <DualTrendBarChart years={ft.years} revenue={ft.revenue} fcf={ft.fcfReported} showFcf={!isBank} colors={colors} />
        {!!interpretation && (
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
            {interpretation}
          </Text>
        )}
        {!!ft._earningsPeriodAsOf && (
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 10.5, color: colors.textMuted, marginTop: 8 }}>Datos al {ft._earningsPeriodAsOf}.</Text>
        )}
      </LuxCard>

      {/* A. ¿Está vendiendo más? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="trending-up-outline" tint={colors.accent} label="¿Está vendiendo más?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>{sellingMoreIdea(data.companyName, ft)}</Text>
        <RevenueBarChart years={ft.years} revenue={ft.revenue} colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, lineHeight: 16, color: colors.textMuted, marginTop: 10 }}>
          Cifras reales de cada año fiscal, {ft.years[0]}–{ft.years[ft.years.length - 1]}, en dólares. Fuente: los reportes financieros anuales de la empresa (FMP).
        </Text>
      </LuxCard>

      {/* B. ¿Cuánto le queda de lo que vende? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="pie-chart-outline" tint={colors.accent} label="¿Cuánto le queda de lo que vende?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
          {latestNetMargin
            ? `Por cada $100 que gana, le quedan $${latestNetMargin.value.toFixed(0)} como ganancia neta en ${latestNetMargin.year}.`
            : "Margen neto no disponible todavía para esta empresa."}
        </Text>
        {latestNetMargin && <MarginOutOf100 marginPct={latestNetMargin.value} colors={colors} />}
        {!!latestNetIncome && (
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 10 }}>
            Beneficio neto real en {latestNetIncome.year}: <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{fmtMoney(latestNetIncome.value)}</Text>.
          </Text>
        )}
        {!!latestOperatingMargin && (
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 6 }}>
            Margen operativo real (lo que queda antes de pagar impuestos e intereses) en {latestOperatingMargin.year}:{" "}
            <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{latestOperatingMargin.value.toFixed(1)}%</Text> — es distinto del margen neto de arriba, que ya incluye esos pagos.
          </Text>
        )}
        <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, lineHeight: 16, color: colors.textMuted, marginTop: 10 }}>
          Cifras reales de todo el año (no se mezclan con datos de un solo trimestre). Fuente: los reportes financieros anuales de la empresa (FMP).
        </Text>
      </LuxCard>

      {/* C. ¿Genera efectivo? — OCF, CapEx y FCF reportado siempre reales
          y distinguidos entre sí; el FCF normalizado vive aparte, con su
          propio tratamiento visual (NormalizedFcfNote), nunca mezclado
          con las cifras reportadas. */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="water-outline" tint={colors.accent} label="¿Genera efectivo?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
          {isBank
            ? "El flujo de caja de un banco no se lee igual que el de una empresa operativa normal."
            : latestOcf && latestCapex && latestFcfReported
            ? `En ${latestFcfReported.year}, después de invertir en el negocio, le quedaron ${fmtMoney(latestFcfReported.value)} en efectivo real.`
            : "Flujo de caja real no disponible todavía para esta empresa."}
        </Text>
        {isBank ? (
          <NotApplicableForSector reason="gran parte de ese dinero viene de depósitos y préstamos, no de operar el negocio como lo haría una empresa normal." colors={colors} />
        ) : latestOcf && latestCapex && latestFcfReported ? (
          <CashFlowSteps
            colors={colors}
            steps={[
              { label: "Dinero que entra de operar el negocio (OCF)", value: fmtMoney(latestOcf.value) },
              { label: "Dinero invertido en el negocio (CapEx)", value: `-${fmtMoney(latestCapex.value)}` },
              { label: "Dinero que le queda (FCF reportado)", value: fmtMoney(latestFcfReported.value) },
            ]}
          />
        ) : null}
        {!isBank && (
          <>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 10 }}>
              Tener ganancias (arriba) no es lo mismo que tener efectivo en mano: una empresa puede ganar dinero "en papel" y aun así necesitar mucho efectivo real para seguir operando e invirtiendo.
            </Text>
            {!!latestFcfNormalized && (
              <NormalizedFcfNote year={latestFcfNormalized.year} value={latestFcfNormalized.value} colors={colors} />
            )}
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, lineHeight: 16, color: colors.textMuted, marginTop: 10 }}>
              Cifras reales reportadas por la empresa (FMP) — dinero de operar el negocio y dinero invertido en él, sin ningún ajuste.
            </Text>
          </>
        )}
      </LuxCard>

      {/* D. ¿Puede pagar sus deudas? */}
      <LuxCard colors={colors}>
        <LuxSectionLabel icon="shield-outline" tint={colors.accent} label="¿Puede pagar sus deudas?" colors={colors} />
        <Text style={{ fontFamily: LUX_FONT.body, fontSize: 14, lineHeight: 20, color: colors.text }}>
          {isBank
            ? "La deuda de un banco incluye los depósitos de sus clientes — no es comparable a la de una empresa normal."
            : debtCash
            ? ft.netCash! >= 0
              ? `Tiene más efectivo que deuda financiera — caja neta positiva de ${fmtMoney(ft.netCash)}.`
              : `Tiene más deuda financiera que efectivo disponible — posición neta de deuda de ${fmtMoney(Math.abs(ft.netCash!))}.`
            : "Deuda y efectivo no disponibles todavía para esta empresa."}
        </Text>
        {isBank ? (
          <NotApplicableForSector reason="su 'deuda' incluye el dinero de los depósitos de sus clientes, que no es lo mismo que la deuda de una empresa normal." colors={colors} />
        ) : debtCash ? (
          <DebtVsCashView debt={debtCash.debt} cash={debtCash.cash} colors={colors} />
        ) : null}
        {!isBank && (
          <>
            {!!latestOcf && (
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 10 }}>
                Capacidad de generar efectivo: en {latestOcf.year}, el dinero real que entró de operar el negocio fue de{" "}
                <Text style={{ fontFamily: LUX_FONT.title, color: colors.text }}>{fmtMoney(latestOcf.value)}</Text>.
              </Text>
            )}
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginTop: 6 }}>
              Esta comparación sola no alcanza para saber si la empresa puede pagar todo lo que debe — no incluye otros compromisos, como contratos de renta a largo plazo, que podrían no estar aquí.
            </Text>
            <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 11, lineHeight: 16, color: colors.textMuted, marginTop: 10 }}>
              Cifras reales más recientes reportadas por la empresa (FMP) — deuda financiera y efectivo disponible.
            </Text>
          </>
        )}
      </LuxCard>

      {/* E. ¿Está mejorando o empeorando? */}
      {observations.length > 0 && (
        <LuxCard colors={colors}>
          <LuxSectionLabel icon="pulse-outline" tint={colors.accent} label="¿Está mejorando o empeorando?" colors={colors} />
          <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 12.5, lineHeight: 18, color: colors.textSub, marginBottom: 8 }}>
            Esto es un resumen para recordar lo que viste arriba — no una recomendación de inversión.
          </Text>
          {observations.slice(0, 3).map((obs, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              <Text style={{ color: colors.accent }}>•</Text>
              <Text style={{ fontFamily: LUX_FONT.bodyRegular, fontSize: 13, lineHeight: 19, color: colors.text, flex: 1 }}>{obs}</Text>
            </View>
          ))}
        </LuxCard>
      )}
    </View>
  );
}
