// Mirror of frontend/web/src/lib/types/companyDiagnostic.ts — keep both in sync.

export interface CompetitorComparison {
  metricName: string;
  targetCompanyValue: string;
  competitorValue: string;
  competitorName: string;
  nuvosAdvantageNote: string;
}

export interface SectorComparisonRow {
  metricName: string;
  companyValue: string;
  sectorValue: string;
  delta: "up" | "down" | "flat" | null;
  deltaLabel: string;
}

export interface SectorComparison {
  sector: string;
  peerCount: number;
  peerTickers: string[];
  rows: SectorComparisonRow[];
  insight: string;
}

export interface ValuationScenarios {
  conservative: number;
  baseFairValue: number;
  optimistic: number;
  currentPrice: number;
  // Radar Mobile parity (2026-12-09 audit, Fase 1 of the price-change
  // feature already shipped on web) — mirrors web's own field exactly:
  // the day's $/% move vs. prior close, same live quote call already
  // made for `currentPrice`. Optional/null whenever the live quote
  // itself was unavailable — never defaults to 0 (that would read as
  // "flat", a fabricated claim).
  currentPriceChange?: number | null;
  currentPriceChangePercent?: number | null;
  marginOfSafetyPercent: number;
  // Mirror of web's own field — distinct from marginOfSafetyPercent
  // (denominator is price, not intrinsic value). Optional: absent on
  // the degraded "valuation_only" shape, same as web.
  upsidePotentialPercent?: number | null;
  // Mirror of web's own field (2026-10-27 audit) — a completed, non-
  // failing valuation can still be untrustworthy. "under_review" means
  // the numbers are real/traceable but must render a warning, never be
  // presented as a validated conclusion, and never hide the card.
  validationStatus?: "valid" | "under_review";
  reviewReason?: string | null;
  // 2026-10-20: nullable — the "valuation_only" degraded state
  // (CompanyDiagnosticData.dataAvailability) never has a fresh EPS/P/E.
  peCurrent: number | null;
  peHistoricalAvg: number | null;
  evFcf: number | null;
  fcfAssumptions: {
    fcf_reported: number | null;
    fcf_normalized: number | null;
    maintenance_capex_estimate: number | null;
    growth_capex_estimate: number | null;
    methodology_note: string;
  } | null;
  waccDetails: {
    method: string;
    wacc_pct: number | null;
    beta: number | null;
    risk_free_rate_pct: number | null;
    equity_risk_premium_pct: number | null;
    cost_of_equity_pct: number | null;
    cost_of_debt_pct: number | null;
    tax_rate_pct: number | null;
    equity_weight_pct: number | null;
    debt_weight_pct: number | null;
  } | null;
  peForward: number | null;
  peNormalized: number | null;
  // Diego, 2026-09-03 — brought over from web's Fase 3 hero redesign (see
  // /Users/diegoarria/.claude/plans/dapper-scribbling-honey.md). Real
  // production fields the backend already returns; mobile's type just
  // hadn't declared them yet.
  analystTarget: { target_high: number | null; target_low: number | null; target_mean: number | null; target_median: number | null } | null;
  classification: {
    category: string;
    confidence: number;
    secondary_category: string | null;
    reason: string;
    factors: string[];
    method: string;
  } | null;
  fairPeBreakdown: {
    fair_pe: number;
    band: [number, number];
    primary_anchor: string;
    base_multiple: number | null;
    adjustments: { factor: string; points: number; reason: string }[];
    factors: { name: string; value: number | null; weight: number | null; reason: string }[];
  } | null;
  // Shadow-mode dual-track fair value — see CompanyDiagnosticShadowDualTrack.tsx.
  // ADDITIVE ONLY: never used for baseFairValue/marginOfSafetyPercent above.
  shadowDualTrack: ShadowDualTrack | null;
  // Mirror of web's own field — persisted dual-track blend transparency
  // ("Ver cómo llegamos a este valor"). Distinct from shadowDualTrack
  // above (different shape, different real computation) — null
  // whenever the blend didn't run or didn't produce a usable result.
  dualTrack?: {
    earnings_track_value: number | null;
    earnings_track_weight_pct: number | null;
    fcf_track_value: number | null;
    fcf_track_weight_pct: number | null;
    blended_fair_value: number | null;
    version: string;
  } | null;
  // Mirror of web's own field — pure EPS x P/E multiplication of the
  // real scenarioBreakdown numbers. Null on the legacy DCF fallback.
  sensitivityGrid?: {
    rows: {
      epsLabel: string;
      eps: number;
      values: { peLabel: string; pe: number; fairValue: number }[];
    }[];
  } | null;
  // Mirror of web's own field (2026-12-02) — complementary Sum-of-the-
  // Parts estimate for true conglomerates (BRK-B today). Optional/
  // undefined on every response today — the migration hasn't been
  // applied to production yet (same caveat as web's own doc comment).
  // Never fabricated/invented when absent.
  sotpEstimate?: {
    methodology: "sotp_conglomerate";
    bear: number;
    base: number;
    bull: number;
    confidence: "alta" | "media" | "baja";
    methodologyNoteEs: string;
    asOf: { segmentDataAsOf: string; shareCountAsOf: string };
  } | null;
  // Diego, 2026-09-06 — brought over from web (same real production fields
  // company_diagnostic_service.py already returns; mobile's type just
  // hadn't declared them yet, same gap the fields above had).
  scenarioBreakdown: {
    bear: { eps: number | null; fair_pe: number; fair_value_per_share: number | null };
    base: { eps: number | null; fair_pe: number; fair_value_per_share: number | null };
    bull: { eps: number | null; fair_pe: number; fair_value_per_share: number | null };
  } | null;
  priceHistoryContext: {
    percentileCheaperThan: number;
    daysUsed: number;
    todayBucket: "cheap" | "normal" | "expensive";
    buckets: Record<
      "cheap" | "normal" | "expensive",
      { daysCount: number; timesHigherLater: number; medianReturnPct: number } | null
    >;
  } | null;
  fairValueChart: {
    points: { date: string; price: number; fairValue: number }[];
    effectiveMultiple: number;
    currentTtmEps: number;
  } | null;
}

export type ShadowDualTrack =
  | { applicable: false; note: string | null }
  | {
      applicable: true;
      earningsTrackValue: number;
      earningsTrackMultiple: number;
      multipleNote: string | null;
      epsUsed: number;
      epsNote: string | null;
      epsFlaggedQuarters: string[];
      fcfTrackValue: number | null;
      fcfTrackNote: string | null;
      capexSupercycleDetected: boolean;
      normalizedFcfMarginPct: number | null;
      blendedFairValue: number;
      earningsTrackWeightPct: number | null;
      fcfTrackWeightPct: number | null;
    };

export interface CompanyDiagnosticData {
  // Diego, 2026-09-09: set when this search was past the free weekly VI
  // search limit — data is still real (never fabricated); the card dims
  // everything but name/logo/price and shows an upgrade CTA.
  locked?: boolean;
  // Diego, 2026-09-23 (web parity — see web's own type for the fuller
  // note): set when every real provider was down and the backend served
  // the last real, previously-computed diagnostic instead of failing.
  stale?: boolean;
  staleAsOf?: string | null;
  // 2026-10-20: set only in the two degraded states — every real
  // provider is down AND there's no fresh/stale cache either.
  // "valuation_only" = a real persisted value exists (company_valuations,
  // Supabase) to fall back on, shown with `valuationAsOf`; "unavailable"
  // = that table has never had one either. Absent = normal full card.
  dataAvailability?: "valuation_only" | "unavailable";
  valuationAsOf?: string | null;
  ticker: string;
  companyName: string;
  sector: string;
  exchange: string;
  score?: number;
  scoreLabel?: string;
  pillarScores?: {
    quality: number;
    trust: number;
    value: number;
    simplicity: number;
  };
  badges?: string[];
  oneLinerPitch?: string;
  investmentThesis: string | null;
  revenueBreakdown?: { category: string; percentage: number }[];
  moatPoints?: string[];
  competitorComparison: {
    competitorName: string;
    rows: CompetitorComparison[];
    conclusion: string;
  } | null;
  sectorComparison: SectorComparison | null;
  financialHealth?: {
    longTermDebt: string;
    netCash: string;
    roic: string;
    operatingMargin: string;
    netMargin: string;
    operatingCashFlow: string;
  };
  // Mirror of web's own field (Radar 2.0 Fase 2, "Entender las finanzas")
  // — real per-year arrays, oldest->newest, same length, index-aligned.
  // `operatingCashFlow`/`capex` are raw real reported figures (never
  // netted); `fcfReported` is OCF-|capex| as actually reported;
  // `fcfNormalized` is Nuvos's own maintenance/growth-capex adjustment —
  // keep these visually/textually distinct, never show fcfNormalized as
  // if it were the reported figure. Null/absent when this ticker has
  // too few years of real statements.
  financialTrends?: {
    years: string[];
    revenue: (number | null)[];
    netIncome: (number | null)[];
    operatingMargin: (number | null)[];
    netMargin: (number | null)[];
    operatingCashFlow: (number | null)[];
    capex: (number | null)[];
    fcfReported: (number | null)[];
    fcfNormalized: (number | null)[];
    totalDebt: number | null;
    netCash: number | null;
    _earningsPeriodAsOf?: string | null;
  } | null;
  roicAdjustedForBuybacks?: boolean;
  valuation?: ValuationScenarios | null;
  sectorModelNote: { sector_type: string; detalle: string } | null;
  noiseVsReality: {
    marketSaw: string;
    nuvosReality: string;
  } | null;
  actionPlan: {
    profile: string;
    strategy: string;
  } | null;
}

// 2026-10-20 — mirror of web's own type. See web's doc comment for why
// this exists: every deep-dive sub-component (Hero, pillars,
// ValuationTabs) declares its `data` prop as THIS type, never the
// broader CompanyDiagnosticData, so isFullDiagnostic() is what proves to
// TypeScript only a true full diagnostic ever reaches them.
export type FullCompanyDiagnosticData = CompanyDiagnosticData & {
  dataAvailability?: undefined;
  score: number;
  scoreLabel: string;
  pillarScores: {
    quality: number;
    trust: number;
    value: number;
    simplicity: number;
  };
  badges: string[];
  oneLinerPitch: string;
  revenueBreakdown: { category: string; percentage: number }[];
  moatPoints: string[];
  financialHealth: {
    longTermDebt: string;
    netCash: string;
    roic: string;
    operatingMargin: string;
    netMargin: string;
    operatingCashFlow: string;
  };
  roicAdjustedForBuybacks: boolean;
  valuation: ValuationScenarios;
};

// Mirror of web's own guard (2026-10-20 audit) — must check REAL presence
// of the fields every deep-dive sub-component destructures
// unconditionally (valuation, pillarScores, score), not just the absence
// of `dataAvailability`. An empty/malformed body ({} with no
// dataAvailability flag — a bad-JSON or empty-response failure mode) used
// to pass the old, looser check (`!data.dataAvailability` alone) and then
// crash deep inside a sub-screen on `data.valuation.baseFairValue` — the
// exact class of bug Radar's "siempre abre" requirement forbids.
export function isUsableDiagnosticResponse(data: unknown): data is CompanyDiagnosticData {
  return !!data && typeof data === "object" && typeof (data as { ticker?: unknown }).ticker === "string";
}

export function isFullDiagnostic(data: CompanyDiagnosticData): data is FullCompanyDiagnosticData {
  const d = data as Partial<FullCompanyDiagnosticData>;
  return !data.dataAvailability && typeof d.score === "number" && !!d.pillarScores && !!d.valuation;
}

export function fmtPrice(v: number | null | undefined, currency = "USD"): string {
  if (v == null) return "—";
  const sym = currency === "EUR" ? "€" : currency === "GBP" ? "£" : "$";
  return `${sym}${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

// Mirror of web's stock.ts fmtChange — Fase 3 (parity audit,
// 2026-12-09). Explicit "+"/"-" prefix on BOTH signs (never relies on
// Math.abs + a conditional "+" alone, which silently drops the minus
// sign for a negative value — a real, already-fixed bug on web).
export function fmtChange(v: number | null | undefined, currency = "USD"): string {
  if (v == null) return "—";
  const sym = currency === "EUR" ? "€" : currency === "GBP" ? "£" : "$";
  return `${v >= 0 ? "+" : "-"}${sym}${Math.abs(v).toFixed(2)}`;
}

export function fmtPct(v: number | null | undefined): string {
  if (v == null) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

export function changeColor(v: number | null | undefined): string {
  if (v == null || v === 0) return "#8C97AD";
  return v > 0 ? "#22c55e" : "#ef4444";
}

export type Verdict = "undervalued" | "overvalued" | "fair";
export interface ValuationStatus {
  verdict: Verdict;
  pct: number;
}

// Mirror of web's shared.tsx `_valuationStatus` — see its own doc comment
// for why undervalued/overvalued use two different denominators.
export function valuationStatus(fairValue: number | null, price: number | null): ValuationStatus | null {
  if (fairValue === null || fairValue <= 0 || price === null || price <= 0) return null;
  if (price > fairValue) {
    const premiumPct = ((price - fairValue) / price) * 100;
    return { verdict: premiumPct >= 5 ? "overvalued" : "fair", pct: premiumPct };
  }
  const mosPct = ((fairValue - price) / fairValue) * 100;
  return { verdict: mosPct >= 5 ? "undervalued" : "fair", pct: mosPct };
}

export const VERDICT_COLOR: Record<Verdict, string> = {
  undervalued: "#22c55e", overvalued: "#ef4444", fair: "#D4A24C",
};
export const VERDICT_EMOJI: Record<Verdict, string> = {
  undervalued: "🟢", overvalued: "🔴", fair: "🟡",
};
export const SCENARIO_COLOR: Record<"bear" | "base" | "bull", string> = {
  bear: "#DD6E63", base: "#D4A24C", bull: "#4FA695",
};

export function scoreColor(score: number | null | undefined): string {
  if (score === null || score === undefined) return "#9ca3af";
  if (score >= 80) return "#22c55e";
  if (score >= 60) return "#eab308";
  if (score >= 40) return "#f59e0b";
  return "#ef4444";
}
