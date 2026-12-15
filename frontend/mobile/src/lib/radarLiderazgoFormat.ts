// Nuvos Radar Mobile — Conocer a quienes dirigen (Fase 7, parity
// audit, 2026-12-09): PURE logic ported from Web's REAL production
// component ConocerLiderazgoPreview.tsx. Zero React Native imports,
// stays unit-testable.
import type { LeadershipCapitalAllocation, LeadershipIncentiveAlignment } from "./types/qualitativeContent";

/** $ formatting consistent with Web's own local fmtMoney for this
 * phase — "N/D" (not available) for null/undefined, never a fabricated
 * $0. Distinct from radarResumenFormat.ts's fmtMoneyShort (that one
 * returns "" for absent values; this phase's real component returns
 * the explicit "N/D" string instead — exact port, not reconciled). */
export function fmtMoney(value: number | null | undefined): string {
  if (value == null) return "N/D";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toLocaleString("en-US", { maximumFractionDigits: 1 })}B`;
  return `${sign}$${Math.round(abs / 1e6).toLocaleString("en-US")}M`;
}

/** Exact port of Web's `hasCapexFlow` gate — the 4-box capex/buyback/
 * dividend visual only applies when ALL THREE real figures exist
 * (never a partially-fabricated flow). A bank or any ticker missing
 * one of these gets the honest sector_note/note/summary framing
 * instead, never a forced industrial metric. */
export function hasCapexFlow(ca: LeadershipCapitalAllocation): boolean {
  return ca.capex != null && ca.buybacks != null && ca.dividends_paid != null;
}

/** Real YoY capex growth %, null when there's no real prior-year
 * figure to compare against — never fabricated. */
export function capexGrowthPct(ca: LeadershipCapitalAllocation): number | null {
  if (ca.capex == null || !ca.capex_prior_year) return null;
  return ((ca.capex - ca.capex_prior_year) / ca.capex_prior_year) * 100;
}

/** "subieron"/"bajaron" direction for buybacks YoY, null when there's
 * no real prior-year figure — never guessed. */
export function buybacksDirection(ca: LeadershipCapitalAllocation): "subieron" | "bajaron" | null {
  if (ca.buybacks == null || ca.buybacks_prior_year == null) return null;
  return ca.buybacks > ca.buybacks_prior_year ? "subieron" : "bajaron";
}

/** Real prose fallback when the structured 4-box flow's numeric fields
 * aren't present — `summary` is one real research shape's own field
 * name (Cohorte-2), `note` another's (Cohorte-1) — exact port of
 * Web's `ca.note ?? ca.summary ?? null`. */
export function capitalAllocationNote(ca: LeadershipCapitalAllocation): string | null {
  return ca.note ?? ca.summary ?? null;
}

export interface ResolvedCompensation {
  amount: number | null;
  period: string | null;
  baseSalary: number | null;
  sourceName: string | null;
  note: string | null;
  verified: boolean | null;
}

/** Normalizes the two real research shapes real tickers have actually
 * produced (a deep structured `last_confirmed_total_compensation`
 * object for Cohorte-1, or a flat set of fields for Cohorte-2) into
 * one shape — exact port of Web's own normalization. Every field
 * falls back to the flat shape's own real field, never to a
 * fabricated number; `baseSalary` has no flat-shape equivalent at all
 * (stays null for every Cohorte-2 ticker, exactly as Web shows no
 * base-salary line for those). */
export function resolveCompensation(incentive: LeadershipIncentiveAlignment): ResolvedCompensation {
  const comp = incentive.last_confirmed_total_compensation;
  return {
    amount: comp?.amount_usd ?? incentive.compensation_amount_usd ?? null,
    period: comp?.fiscal_year ?? incentive.compensation_period ?? null,
    baseSalary: comp?.base_salary_usd ?? null,
    sourceName: comp?.source_name ?? incentive.source_name ?? null,
    note: comp?.note ?? incentive.note ?? null,
    verified: incentive.compensation_2025_verified ?? incentive.compensation_verified ?? null,
  };
}

/** Real total direct shares (Class A + Class C, when both exist) —
 * null when ownership itself is null/unconfirmed, never a fabricated
 * share count. */
export function ownershipTotalShares(
  ownership: NonNullable<LeadershipIncentiveAlignment["direct_ownership"]> | null | undefined,
): number | null {
  if (!ownership) return null;
  return ownership.shares_class_c + ownership.shares_class_a;
}
