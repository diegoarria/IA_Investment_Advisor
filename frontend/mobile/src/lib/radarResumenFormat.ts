// Nuvos Radar Mobile — Fase 3 (parity audit, 2026-12-09): PURE logic
// behind the Resumen screen's financial/revenue sections, porting the
// SAME real math Web's ResumenPreview.tsx/EntenderFinanzasPreview.tsx
// already use (yoyDeltaTeaser, fmtMoneyTeaser, isFinancialSector,
// financialInterpretationTeaser) — never re-derived, never a new
// convention. Zero React Native imports, stays unit-testable.
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

/** Mirrors company_diagnostic_service.py's own sector_type gate — FCF
 * reads structurally differently for a deposit-taking bank/insurer, so
 * callers must gate FCF display the same way the real finance phase
 * does, never show it unconditionally. */
export function isFinancialSector(sectorModelNote: CompanyDiagnosticData["sectorModelNote"]): boolean {
  return sectorModelNote?.sector_type === "financial";
}

/** Real year-over-year change between the last two non-null values in
 * an oldest->newest array. `kind: "pct"` for $ figures, `kind: "pp"`
 * for a metric that's already a %. Null when there aren't two real
 * points to compare — never fabricated (mirrors Web's yoyDeltaTeaser
 * exactly). */
export function yoyDelta(values: (number | null)[] | undefined, kind: "pct" | "pp"): number | null {
  if (!values) return null;
  const idxs: number[] = [];
  for (let i = 0; i < values.length; i++) if (values[i] != null) idxs.push(i);
  if (idxs.length < 2) return null;
  const prev = values[idxs[idxs.length - 2]] as number;
  const last = values[idxs[idxs.length - 1]] as number;
  if (kind === "pp") return last - prev;
  if (prev === 0) return null;
  return ((last - prev) / Math.abs(prev)) * 100;
}

/** Last non-null value (and its index) in an array — never assumes the
 * last array position itself is populated (mirrors Web's lastRealFt). */
export function lastRealValue(arr: (number | null)[] | undefined): { value: number; index: number } | null {
  if (!arr) return null;
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] != null) return { value: arr[i] as number, index: i };
  }
  return null;
}

/** $ formatting consistent with Web's fmtMoneyTeaser — abbreviates to
 * B/M, never shows a raw multi-digit number. */
export function fmtMoneyShort(value: number | null | undefined): string {
  if (value == null) return "";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(abs / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1 })}B`;
  return `$${Math.round(abs / 1e6).toLocaleString("en-US")}M`;
}

/** Revenue breakdown sorted by percentage descending — same ordering
 * Web's JourneyTeaserGrid uses before taking the top N rows. */
export function sortRevenueBreakdown(
  rows: { category: string; percentage: number }[] | undefined,
): { category: string; percentage: number }[] {
  if (!rows) return [];
  return [...rows].sort((a, b) => b.percentage - a.percentage);
}

/** Top revenue line + the other real segment names (no percentages for
 * those, just names) — exact logic port of Web's TopRevenueFact
 * (EntenderNegocioPreview.tsx), used for any non-Alphabet ticker's
 * "¿Cómo gana dinero?" visual. Null when there's no real breakdown. */
export function topRevenueFact(
  rows: { category: string; percentage: number }[] | undefined,
): { top: { category: string; percentage: number }; others: { category: string; percentage: number }[] } | null {
  const sorted = sortRevenueBreakdown(rows);
  if (sorted.length === 0) return null;
  return { top: sorted[0], others: sorted.slice(1) };
}

/** Rule-based one-liner — revenue/margin trend direction + FCF sign,
 * never AI-generated, never fabricated when there isn't enough real
 * history. Mirrors Web's financialInterpretationTeaser exactly. */
export function financialInterpretation(
  ft: NonNullable<CompanyDiagnosticData["financialTrends"]>,
  isBank: boolean,
): string | null {
  const parts: string[] = [];
  const revValid = ft.revenue.filter((v): v is number => v != null);
  if (revValid.length >= 2) {
    const delta = revValid[revValid.length - 1] - revValid[0];
    parts.push(delta > 0 ? "ingresos en crecimiento" : delta < 0 ? "ingresos en contracción" : "ingresos estables");
  }
  const marginValid = ft.netMargin.filter((v): v is number => v != null);
  if (marginValid.length >= 2) {
    const delta = marginValid[marginValid.length - 1] - marginValid[0];
    parts.push(
      delta > 0.5 ? "margen neto mejorando" : delta < -0.5 ? "margen neto bajo presión" : "margen neto estable",
    );
  }
  if (!isBank) {
    const lastFcf = lastRealValue(ft.fcfReported);
    if (lastFcf) parts.push(lastFcf.value > 0 ? "flujo de caja libre positivo" : "flujo de caja libre negativo");
  }
  if (parts.length === 0) return null;
  return `En resumen: ${parts.join(", ")}.`;
}

/** Whether financialTrends has ANY real content worth rendering a
 * section for — the same gate Web uses before showing its freshness
 * pill, so that pill never appears with nothing real behind it. */
export function hasUsableFinancialTrends(ft: CompanyDiagnosticData["financialTrends"] | undefined | null): boolean {
  if (!ft) return false;
  const firstYear = ft.years?.[0];
  const lastYear = ft.years?.[ft.years.length - 1];
  const firstRevenue = ft.revenue?.[0];
  const lastRevenue = ft.revenue?.[ft.revenue.length - 1];
  const hasRevenueTrend = !!firstYear && !!lastYear && firstYear !== lastYear && firstRevenue != null && lastRevenue != null;
  const lastMargin = lastRealValue(ft.netMargin);
  const lastFcf = lastRealValue(ft.fcfReported);
  return hasRevenueTrend || lastMargin != null || lastFcf != null;
}
