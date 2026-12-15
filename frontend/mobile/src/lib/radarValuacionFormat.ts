// Nuvos Radar Mobile — Entender la valuación (Fase 10, parity audit,
// 2026-12-09): PURE logic ported from Web's REAL production component
// EntenderValuacionPreview.tsx (confirmed as the real production
// reference — imported by frontend/web/src/app/subvaluadas/radar/
// [ticker]/entender-valuacion/page.tsx, explicitly commented "REAL
// production route". `ValuacionPreview.tsx` is confirmed dead code —
// verified by grep across the whole web app: it is imported by
// nothing, not even the dev-only preview route). Zero React Native
// imports, stays unit-testable.
//
// P0 integrity discipline (explicit, per this phase's own
// instruction): every function below only SELECTS or GATES already-
// computed real fields from `company-diagnostic`'s payload — none of
// them computes a new intrinsic value, WACC, growth rate, multiple, or
// any other financial figure. The only "math" here (verdictFor,
// re-exported from valuationStatus) is the exact same real function
// Resumen already uses to decide undervalued/overvalued/fair — not a
// new formula invented for this phase.
import { valuationStatus, type ValuationScenarios } from "./types/companyDiagnostic";

export type ScenarioKey = "conservative" | "base" | "optimistic";

export const SCENARIO_LABEL: Record<ScenarioKey, string> = {
  conservative: "Conservador",
  base: "Base",
  optimistic: "Optimista",
};

/** Exact port of Web's own verdict calculation — reuses the SAME
 * `valuationStatus` function Resumen already calls (companyDiagnostic.ts),
 * never a second, phase-local copy that could silently drift. */
export { valuationStatus };

export function scenarioValues(valuation: ValuationScenarios): Record<ScenarioKey, number | null> {
  return { conservative: valuation.conservative, base: valuation.baseFairValue, optimistic: valuation.optimistic };
}

/** Exact port of Web's `scenKey` mapping — the scenarioBreakdown object
 * uses "bear"/"base"/"bull" keys while the UI's own selector uses
 * "conservative"/"base"/"optimistic"; this is a label translation,
 * never a value substitution (conservative always maps to bear, never
 * to base or bull). */
export function scenarioBreakdownKey(selected: ScenarioKey): "bear" | "base" | "bull" {
  if (selected === "base") return "base";
  if (selected === "conservative") return "bear";
  return "bull";
}

/** Exact port of Web's `hasDcfDetail` gate — the detailed EPS × fair-
 * P/E breakdown only renders when BOTH the scenarioBreakdown object
 * exists AND the selected scenario's own real EPS figure exists.
 * Never fabricated when either is missing — the financial-sector
 * fallback copy renders instead (see WhyThisValueSimple's `idea` in
 * the component). */
export function hasDcfDetail(
  breakdown: ValuationScenarios["scenarioBreakdown"],
  scenData: { eps: number | null; fair_pe: number } | undefined,
): boolean {
  return breakdown != null && scenData?.eps != null;
}

/** Exact port of Web's `hasRealFcfTrack` gate — the dual-track weight
 * breakdown (earnings vs. FCF) only shows for the BASE scenario (never
 * conservative/optimistic, which don't have their own dual-track
 * weights), and only when all 3 real dualTrack fields exist. */
export function hasRealFcfTrack(selected: ScenarioKey, dualTrack: ValuationScenarios["dualTrack"]): boolean {
  return (
    selected === "base" &&
    dualTrack != null &&
    dualTrack.fcf_track_value != null &&
    dualTrack.earnings_track_weight_pct != null &&
    dualTrack.fcf_track_weight_pct != null
  );
}

/** Exact port of Web's HistoryTab marker-position formula —
 * `percentileCheaperThan` is the real % of historical days priced
 * HIGHER than today; the marker sits at (100 − pct)% along a left
 * (cheap) → right (expensive) bar, clamped to [4, 96] purely so the
 * marker never renders flush against either edge. Never recomputes
 * the real percentile itself — that real figure comes straight from
 * `priceHistoryContext.percentileCheaperThan`. */
export function priceHistoryMarkerPct(percentileCheaperThan: number): number {
  return Math.min(96, Math.max(4, 100 - percentileCheaperThan));
}

export const BUCKET_ORDER: ("cheap" | "normal" | "expensive")[] = ["cheap", "normal", "expensive"];
export const BUCKET_COLOR: Record<"cheap" | "normal" | "expensive", string> = {
  cheap: "#4FA695", // same real _SCENARIO_COLOR.bull Web reuses for "cheap"
  normal: "#D4A24C",
  expensive: "#DD6E63", // same real _SCENARIO_COLOR.bear Web reuses for "expensive"
};

export const PRICE_HISTORY_COPY = {
  headline: {
    cheap: (ticker: string) => `${ticker} cotiza más barato de lo habitual`,
    normal: (ticker: string) => `${ticker} cotiza dentro de su rango habitual`,
    expensive: (ticker: string) => `${ticker} cotiza más caro de lo habitual`,
  },
  subheadline: {
    cheap: (pct: number, days: number) => `más barata que en el ${Math.round(pct)}% de los últimos ${days} días de mercado reales.`,
    normal: (_pct: number, days: number) => `ni especialmente cara ni barata frente a los últimos ${days} días de mercado reales.`,
    expensive: (pct: number, days: number) => `más cara que en el ${Math.round(pct)}% de los últimos ${days} días de mercado reales.`,
  },
  bucket: { cheap: "Barata", normal: "Rango habitual", expensive: "Cara" },
  whatHappened: "¿Qué pasó después de valoraciones como la de hoy?",
  timesHigher: (n: number, total: number) => `${n} de ${total} veces el precio fue más alto 1 año después`,
  typicalReturn: "Retorno típico a 1 año",
  insufficientData: "Muy pocos días reales en esta banda para sacar una conclusión.",
  today: "Hoy",
};
