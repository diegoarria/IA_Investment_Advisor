// Nuvos Radar Mobile — Entender las finanzas (Fase 9, parity audit,
// 2026-12-09; rediseño visual Fase 12, 2026-12-10; rediseño visual
// profundo, 2026-12-15 — imagen de referencia de Diego: fondo
// #020C06, verde #16A34A dominante). Reference: frontend/web/src/
// components/subvaluadas/EntenderFinanzasPreview.tsx (the REAL
// production component).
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
//
// Visual rediseño (2026-12-15): replaces the old gold/per-section-hue
// scheme (BLOCK_BLUE/BLOCK_GREEN/BLOCK_STEEL) with the new monochrome-
// green accent throughout, and replaces the locally-duplicated 2-series
// bar chart (DualTrendBarChart) with the shared RadarGroupedBars
// primitive — zero change to what data is fetched, computed or shown.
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
import { RadarCard, RadarSectionHeader, RadarStatTile, RadarGroupedBars } from "./design/RadarPrimitives";
import { radarColorsFor, hexToRgba, type RadarColors } from "./design/radarTheme";

/** Up to 3 most recent real years, revenue bars always, FCF bars only
 * when `showFcf` (never for a bank/insurer) — via the shared
 * RadarGroupedBars primitive (own row/series highlighted by color,
 * never renormalized). */
function DualTrendBarChart({ years, revenue, fcf, showFcf, colors }: {
  years: string[]; revenue: (number | null)[]; fcf: (number | null)[]; showFcf: boolean; colors: RadarColors;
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
          <Text style={{ fontSize: 11, fontWeight: "700", color: colors.sub }}>Ingresos</Text>
        </View>
        {showFcf && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.muted }} />
            <Text style={{ fontSize: 11, fontWeight: "700", color: colors.sub }}>FCF reportado</Text>
          </View>
        )}
      </View>
      <RadarGroupedBars
        colors={colors}
        categories={rows.map((r) => r.year)}
        series={[
          { values: rows.map((r) => r.revenue), color: colors.accent },
          ...(showFcf ? [{ values: rows.map((r) => r.fcf), color: colors.muted }] : []),
        ]}
      />
    </View>
  );
}

function RevenueBarChart({ years, revenue, colors }: { years: string[]; revenue: (number | null)[]; colors: RadarColors }) {
  const rows = years.map((y, i) => ({ year: y, value: revenue[i] })).filter((r) => r.value != null).slice(-5);
  if (rows.length === 0) return null;
  const max = Math.max(...rows.map((r) => r.value as number));
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8, height: 100, marginTop: 10 }}>
      {rows.map((r) => (
        <View key={r.year} style={{ flex: 1, alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
          <Text style={{ fontSize: 10, fontWeight: "700", color: colors.sub }}>{fmtMoney(r.value)}</Text>
          <View style={{ width: "70%", height: Math.max(6, ((r.value as number) / max) * 60), backgroundColor: colors.accent, borderRadius: 3, marginTop: 3 }} />
          <Text style={{ fontSize: 11, fontWeight: "700", color: colors.sub, marginTop: 4 }}>{r.year}</Text>
        </View>
      ))}
    </View>
  );
}

function MarginOutOf100({ marginPct, colors }: { marginPct: number; colors: RadarColors }) {
  const kept = Math.max(0, Math.min(100, marginPct));
  return (
    <View style={{ marginTop: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
        <Text style={{ fontSize: 26, fontWeight: "900", color: colors.accent }}>${kept.toFixed(0)}</Text>
        <Text style={{ fontSize: 12.5, color: colors.sub, flex: 1 }}>de cada $100 que vende, como ganancia</Text>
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
function CashFlowSteps({ steps, colors }: { steps: { label: string; value: string }[]; colors: RadarColors }) {
  return (
    <View style={{ marginTop: 10 }}>
      {steps.map((step, i) => (
        <View key={step.label}>
          <View style={{ borderRadius: 14, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: hexToRgba(colors.accent, 0.1), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.35), alignItems: "center" }}>
            <Text style={{ fontSize: 14, fontWeight: "900", color: colors.text }}>{step.value}</Text>
            <Text style={{ fontSize: 11, fontWeight: "700", color: colors.sub }}>{step.label}</Text>
          </View>
          {i < steps.length - 1 && <Text style={{ textAlign: "center", color: colors.sub, marginVertical: 2 }}>↓</Text>}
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
function NormalizedFcfNote({ year, value, colors }: { year: string; value: number; colors: RadarColors }) {
  return (
    <View style={{ marginTop: 10, padding: 12, borderRadius: 14, backgroundColor: colors.raised, borderWidth: 1.5, borderColor: colors.muted, borderStyle: "dashed" }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: colors.border }}>
          <Text style={{ fontSize: 9.5, fontWeight: "900", color: colors.sub, textTransform: "uppercase" }}>Ajuste Nuvos</Text>
        </View>
        <Text style={{ fontSize: 10.5, color: colors.muted, flex: 1 }}>no es el flujo de caja realmente reportado</Text>
      </View>
      <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub }}>
        Separando la inversión de mantenimiento de la de crecimiento, el flujo de caja "normalizado" en {year}{" "}
        sería de <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtMoney(value)}</Text>.
      </Text>
    </View>
  );
}

function DebtVsCashView({ debt, cash, colors }: { debt: number; cash: number; colors: RadarColors }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, marginTop: 10 }}>
      <View style={{ flex: 1, borderRadius: 14, padding: 12, backgroundColor: colors.raised }}>
        <Text style={{ fontSize: 10, fontWeight: "900", color: colors.sub, textTransform: "uppercase", marginBottom: 4 }}>Deuda financiera</Text>
        <Text style={{ fontSize: 15, fontWeight: "900", color: colors.text }}>{fmtMoney(debt)}</Text>
      </View>
      <View style={{ flex: 1, borderRadius: 14, padding: 12, backgroundColor: hexToRgba(colors.accent, 0.1), borderWidth: 1, borderColor: hexToRgba(colors.accent, 0.4) }}>
        <Text style={{ fontSize: 10, fontWeight: "900", color: colors.accent, textTransform: "uppercase", marginBottom: 4 }}>Efectivo y equivalentes</Text>
        <Text style={{ fontSize: 15, fontWeight: "900", color: colors.text }}>{fmtMoney(cash)}</Text>
      </View>
    </View>
  );
}

function NotApplicableForSector({ reason, colors }: { reason: string; colors: RadarColors }) {
  return (
    <Text style={{ fontSize: 13, lineHeight: 19, color: colors.sub, fontStyle: "italic", marginTop: 10 }}>
      No disponible de forma comparable para este tipo de negocio — {reason}
    </Text>
  );
}

export function EntenderFinanzasContent({ data }: { data: CompanyDiagnosticData }) {
  const { isDark } = useTheme();
  const colors = radarColorsFor(isDark);
  const ft = data.financialTrends;
  const isBank = isFinancialSector(data.sectorModelNote);

  // Exact Web gate — this whole phase depends on real annual
  // statements and cannot be built without inventing figures.
  if (!ft || ft.years.length === 0) {
    return (
      <View style={{ marginHorizontal: 16, marginTop: 16, padding: 16, borderRadius: 16, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}>
        <Text style={{ fontSize: 13.5, lineHeight: 19, color: colors.sub, fontStyle: "italic" }}>
          Todavía no hay suficientes estados financieros anuales reales para {data.ticker} — esta fase depende de
          ese histórico y no puede construirse sin inventar cifras.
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
      <RadarCard colors={colors} tint={colors.accent} strong>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {latestRevenue && (
            <RadarStatTile label={`Ingresos (${latestRevenue.year})`} value={fmtMoney(latestRevenue.value)} delta={yoyDelta(ft.revenue, "pct")} deltaKind="pct" colors={colors} />
          )}
          {latestNetMargin && (
            <RadarStatTile label="Margen neto" value={`${latestNetMargin.value.toFixed(1)}%`} delta={yoyDelta(ft.netMargin, "pp")} deltaKind="pp" colors={colors} />
          )}
          {!isBank && latestFcfReported && (
            <RadarStatTile label={`FCF reportado (${latestFcfReported.year})`} value={fmtMoney(latestFcfReported.value)} delta={yoyDelta(ft.fcfReported, "pct")} deltaKind="pct" colors={colors} />
          )}
        </View>
        <DualTrendBarChart years={ft.years} revenue={ft.revenue} fcf={ft.fcfReported} showFcf={!isBank} colors={colors} />
        {!!interpretation && (
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
            {interpretation}
          </Text>
        )}
        {!!ft._earningsPeriodAsOf && (
          <Text style={{ fontSize: 10.5, color: colors.muted, marginTop: 8 }}>Datos al {ft._earningsPeriodAsOf}.</Text>
        )}
      </RadarCard>

      {/* A. ¿Está vendiendo más? */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="trending-up-outline" tint={colors.accent} label="¿Está vendiendo más?" colors={colors} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>{sellingMoreIdea(data.companyName, ft)}</Text>
        <RevenueBarChart years={ft.years} revenue={ft.revenue} colors={colors} />
        <Text style={{ fontSize: 11, lineHeight: 16, color: colors.muted, marginTop: 10 }}>
          Cifras anuales reales por año fiscal, {ft.years[0]}–{ft.years[ft.years.length - 1]}, en dólares. Fuente: estados financieros anuales reportados (FMP).
        </Text>
      </RadarCard>

      {/* B. ¿Cuánto le queda de lo que vende? */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="pie-chart-outline" tint={colors.accent} label="¿Cuánto le queda de lo que vende?" colors={colors} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
          {latestNetMargin
            ? `Por cada $100 que gana, le quedan $${latestNetMargin.value.toFixed(0)} como ganancia neta en ${latestNetMargin.year}.`
            : "Margen neto no disponible todavía para esta empresa."}
        </Text>
        {latestNetMargin && <MarginOutOf100 marginPct={latestNetMargin.value} colors={colors} />}
        {!!latestNetIncome && (
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 10 }}>
            Beneficio neto real en {latestNetIncome.year}: <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtMoney(latestNetIncome.value)}</Text>.
          </Text>
        )}
        {!!latestOperatingMargin && (
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 6 }}>
            Margen operativo real (antes de impuestos e intereses) en {latestOperatingMargin.year}:{" "}
            <Text style={{ color: colors.text, fontWeight: "800" }}>{latestOperatingMargin.value.toFixed(1)}%</Text> — distinto del margen neto de arriba, que ya incluye esos costos.
          </Text>
        )}
        <Text style={{ fontSize: 11, lineHeight: 16, color: colors.muted, marginTop: 10 }}>
          Cifras anuales reales (no se mezclan con datos trimestrales). Fuente: estados financieros anuales reportados (FMP).
        </Text>
      </RadarCard>

      {/* C. ¿Genera efectivo? — OCF, CapEx y FCF reportado siempre reales
          y distinguidos entre sí; el FCF normalizado vive aparte, con su
          propio tratamiento visual (NormalizedFcfNote), nunca mezclado
          con las cifras reportadas. */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="water-outline" tint={colors.accent} label="¿Genera efectivo?" colors={colors} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
          {isBank
            ? "El flujo de caja de un banco no se lee igual que el de una empresa operativa normal."
            : latestOcf && latestCapex && latestFcfReported
            ? `En ${latestFcfReported.year}, después de invertir en el negocio, le quedaron ${fmtMoney(latestFcfReported.value)} en efectivo real.`
            : "Flujo de caja real no disponible todavía para esta empresa."}
        </Text>
        {isBank ? (
          <NotApplicableForSector reason="gran parte de su flujo de caja 'operativo' refleja depósitos y préstamos, no la operación del negocio en el sentido convencional." colors={colors} />
        ) : latestOcf && latestCapex && latestFcfReported ? (
          <CashFlowSteps
            colors={colors}
            steps={[
              { label: "Efectivo de operaciones (OCF)", value: fmtMoney(latestOcf.value) },
              { label: "Inversiones de capital (CapEx)", value: `-${fmtMoney(latestCapex.value)}` },
              { label: "Efectivo restante (FCF reportado)", value: fmtMoney(latestFcfReported.value) },
            ]}
          />
        ) : null}
        {!isBank && (
          <>
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 10 }}>
              Declarar ganancias (arriba) no es lo mismo que generar efectivo: una empresa puede ser rentable en el papel y aun así necesitar mucho dinero real para operar e invertir.
            </Text>
            {!!latestFcfNormalized && (
              <NormalizedFcfNote year={latestFcfNormalized.year} value={latestFcfNormalized.value} colors={colors} />
            )}
            <Text style={{ fontSize: 11, lineHeight: 16, color: colors.muted, marginTop: 10 }}>
              Cifras anuales reales reportadas (FMP) — Efectivo de operaciones e Inversiones de capital, sin ajustar.
            </Text>
          </>
        )}
      </RadarCard>

      {/* D. ¿Puede pagar sus deudas? */}
      <RadarCard colors={colors}>
        <RadarSectionHeader icon="shield-outline" tint={colors.accent} label="¿Puede pagar sus deudas?" colors={colors} />
        <Text style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontWeight: "600" }}>
          {isBank
            ? "La deuda de un banco incluye los depósitos de sus clientes — no es comparable a la de una empresa normal."
            : debtCash
            ? ft.netCash! >= 0
              ? `Tiene más efectivo que deuda financiera — caja neta positiva de ${fmtMoney(ft.netCash)}.`
              : `Tiene más deuda financiera que efectivo disponible — posición neta de deuda de ${fmtMoney(Math.abs(ft.netCash!))}.`
            : "Deuda y efectivo no disponibles todavía para esta empresa."}
        </Text>
        {isBank ? (
          <NotApplicableForSector reason="su 'deuda' incluye los depósitos de clientes, que no son una obligación comparable a la deuda de una empresa operativa." colors={colors} />
        ) : debtCash ? (
          <DebtVsCashView debt={debtCash.debt} cash={debtCash.cash} colors={colors} />
        ) : null}
        {!isBank && (
          <>
            {!!latestOcf && (
              <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 10 }}>
                Capacidad de generar efectivo: en {latestOcf.year}, el efectivo real de sus operaciones fue de{" "}
                <Text style={{ color: colors.text, fontWeight: "800" }}>{fmtMoney(latestOcf.value)}</Text>.
              </Text>
            )}
            <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginTop: 6 }}>
              Esta comparación por sí sola no basta para concluir si puede cubrir todas sus obligaciones — no incluye compromisos como arrendamientos u otras obligaciones que podrían no estar reflejados aquí.
            </Text>
            <Text style={{ fontSize: 11, lineHeight: 16, color: colors.muted, marginTop: 10 }}>
              Cifras reales más recientes reportadas (FMP) — deuda financiera y efectivo/equivalentes.
            </Text>
          </>
        )}
      </RadarCard>

      {/* E. ¿Está mejorando o empeorando? */}
      {observations.length > 0 && (
        <RadarCard colors={colors}>
          <RadarSectionHeader icon="pulse-outline" tint={colors.accent} label="¿Está mejorando o empeorando?" colors={colors} />
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: colors.sub, marginBottom: 8 }}>
            Esto es un resumen para recordar lo que viste arriba — no una recomendación de inversión.
          </Text>
          {observations.slice(0, 3).map((obs, i) => (
            <View key={i} style={{ flexDirection: "row", gap: 8, marginBottom: 6 }}>
              <Text style={{ color: colors.accent }}>•</Text>
              <Text style={{ fontSize: 13, lineHeight: 19, color: colors.text, flex: 1 }}>{obs}</Text>
            </View>
          ))}
        </RadarCard>
      )}
    </View>
  );
}
