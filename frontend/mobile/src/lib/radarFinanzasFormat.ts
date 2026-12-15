// Nuvos Radar Mobile — Entender las finanzas (Fase 9, parity audit,
// 2026-12-09): PURE logic ported from Web's REAL production component
// EntenderFinanzasPreview.tsx. Zero React Native imports, stays
// unit-testable.
//
// Uses ONLY `company-diagnostic`'s `financialTrends`/`sectorModelNote`
// fields (via the SAME useRadarDiagnostic hook every phase already
// uses) — this phase has no dependency on qualitative-content at all,
// confirmed by inspecting Web's real component (it takes only `data`,
// no `editorial`/`leadership`/`industry` prop).
//
// Deliberate reuse (not duplication) of isFinancialSector/yoyDelta/
// financialInterpretation/hasUsableFinancialTrends already ported in
// radarResumenFormat.ts for Fase 3 (Resumen) — same exact real rules,
// same real data; re-deriving them here would risk the two screens
// silently drifting apart on what is the SAME underlying math.
//
// OCF vs. FCF discipline (explicit, non-negotiable per this phase's
// own instruction): `operatingCashFlow` (OCF) and `capex` are the raw
// real reported figures, never netted by this file. `fcfReported` is
// OCF minus |capex| AS ACTUALLY REPORTED — a real figure, not derived
// here. `fcfNormalized` is Nuvos's OWN maintenance/growth-capex
// adjustment — kept textually and visually distinct everywhere it's
// shown, labeled "ajuste propio de Nuvos, no es el flujo de caja
// realmente reportado", exactly like Web. This file never computes a
// new cash-flow metric from scratch — every function below only
// selects/formats real fields already present in financialTrends, or
// reconstructs gross cash from totalDebt+netCash the EXACT same way
// Web's own DebtVsCash already does (not a new calculation invented
// here — a direct port of Web's existing real production formula).
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

export { isFinancialSector, yoyDelta, financialInterpretation, hasUsableFinancialTrends } from "./radarResumenFormat";
export { fmtMoney } from "./radarLiderazgoFormat";

type FinancialTrends = NonNullable<CompanyDiagnosticData["financialTrends"]>;

export interface LastRealPoint {
  value: number;
  year: string;
}

/** Last non-null value + its real fiscal-year label from two index-
 * aligned oldest->newest arrays — exact port of Web's `lastReal`.
 * Never assumes the newest array slot is filled (a ticker can have a
 * real revenue figure for the latest year but a still-unreported FCF
 * figure, or vice versa). */
export function lastReal(values: (number | null)[], years: string[]): LastRealPoint | null {
  for (let i = values.length - 1; i >= 0; i--) {
    const v = values[i];
    if (v != null) return { value: v, year: years[i] ?? "" };
  }
  return null;
}

/** Exact port of Web's `sellingMoreIdea` — compares the latest real
 * revenue year against the FIRST real revenue year in the series
 * (never the array's literal first slot, which may be null), with a
 * real % growth figure only when a real first value exists AND is
 * positive (never divides by zero or a negative base). */
export function sellingMoreIdea(companyName: string, ft: FinancialTrends): string {
  const latestRevenue = lastReal(ft.revenue, ft.years);
  const firstRevenue = ft.revenue.find((v) => v != null) ?? null;
  if (!latestRevenue || firstRevenue == null || firstRevenue <= 0) {
    return "No hay suficiente histórico real para comparar.";
  }
  if (latestRevenue.value > firstRevenue) {
    const growthPct = ((latestRevenue.value - firstRevenue) / firstRevenue) * 100;
    return `${companyName} vendió más en el año fiscal ${latestRevenue.year} que en el ${ft.years[0]} — un crecimiento real de ${growthPct.toFixed(0)}% en ese período.`;
  }
  return `${companyName} vendió menos en el año fiscal ${latestRevenue.year} que en el ${ft.years[0]}.`;
}

/** Up to 3 rule-based observations — exact port of Web's own
 * "¿Está mejorando o empeorando?" list. Never AI-generated, never a
 * new score; each one traceable to a real trend direction. FCF
 * observation is skipped entirely for a financial-sector ticker, same
 * gate as every other FCF-dependent element in this phase. Omitted
 * (not fabricated) when the underlying comparison isn't available. */
export function buildObservations(ft: FinancialTrends, isBank: boolean): string[] {
  const observations: string[] = [];
  const latestRevenue = lastReal(ft.revenue, ft.years);
  const firstRevenue = ft.revenue.find((v) => v != null) ?? null;
  if (latestRevenue && firstRevenue != null && firstRevenue > 0) {
    observations.push(
      latestRevenue.value > firstRevenue
        ? "Mejorando: los ingresos reales crecieron en el período mostrado."
        : "Genera presión: los ingresos reales cayeron en el período mostrado.",
    );
  }
  const marginValid = ft.netMargin.filter((v): v is number => v != null);
  if (marginValid.length >= 2) {
    const delta = marginValid[marginValid.length - 1] - marginValid[0];
    observations.push(
      delta > 0.5
        ? "Mejorando: el margen neto real es más alto hoy que al inicio del período mostrado."
        : delta < -0.5
        ? "Merece seguimiento: el margen neto real es más bajo hoy que al inicio del período mostrado."
        : "Estable: el margen neto real se ha mantenido en un rango similar.",
    );
  }
  const latestOcf = lastReal(ft.operatingCashFlow, ft.years);
  const latestFcfReported = lastReal(ft.fcfReported, ft.years);
  if (!isBank && latestFcfReported && latestOcf) {
    observations.push(
      latestFcfReported.value > 0
        ? "Mejorando: el efectivo real que queda después de invertir en el negocio es positivo en el período más reciente."
        : "Merece seguimiento: el efectivo real que queda después de invertir en el negocio fue negativo en el período más reciente.",
    );
  }
  return observations;
}

/** Reconstructs real GROSS cash from the two real persisted fields
 * (totalDebt, netCash) — exact port of Web's DebtVsCash
 * (`cash={ft.totalDebt + ft.netCash}`). This is NOT a new metric: it
 * is the same linear identity (netCash = cash − debt) Web's own
 * production component already applies; never computed when either
 * real field is null. */
export function debtAndCash(ft: FinancialTrends): { debt: number; cash: number } | null {
  if (ft.totalDebt == null || ft.netCash == null) return null;
  return { debt: ft.totalDebt, cash: ft.totalDebt + ft.netCash };
}
