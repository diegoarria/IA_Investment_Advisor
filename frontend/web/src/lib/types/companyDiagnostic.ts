// ─── CompanyDiagnosticCard types ──────────────────────────────────────────────
// Presentational data shape for CompanyDiagnosticCard — NOT wired to a real
// backend endpoint yet. The Nuvos backend's `dcf`/`gqv_fair_value` responses
// don't produce this shape today (competitor comparison, moat bullet points,
// and noiseVsReality narrative aren't real computed fields anywhere) — this
// type + mockCopartData exist purely to build and verify the component
// against a known-good fixture before a future task maps real data onto it.

export interface CompetitorComparison {
  metricName: string;
  targetCompanyValue: string;
  competitorValue: string;
  competitorName: string;
  nuvosAdvantageNote: string;
}

// "Vs. tu sector" — Diego's request (2026-08-21): compare against the real
// MEDIAN of several same-industry peers (not one named competitor like
// CompetitorComparison above), so a raw number like "ROIC 39.7%" has real
// context instead of sitting alone. `delta`/`deltaLabel` are precomputed
// server-side (company_diagnostic_service._sector_delta) — never derived
// client-side from the formatted strings, which would be fragile.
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
  // 2026-12-09 (Diego: "quiero que los precios... muestren su movimiento
  // constante del día") — the day's dollar/percent move vs. the prior
  // close, sourced from the SAME live quote call already made for
  // `currentPrice` (fh_quote already returns `change`/`change_pct`/
  // `prev_close`, previously fetched but discarded). Optional: absent
  // whenever the live quote itself failed/was unavailable for this
  // response (same "never fabricate" discipline as the rest of this
  // type) — never defaults to 0, which would misrepresent "no data" as
  // "flat/unchanged".
  currentPriceChange?: number | null;
  currentPriceChangePercent?: number | null;
  marginOfSafetyPercent: number;
  // Distinct metric from marginOfSafetyPercent — denominator is price, not
  // intrinsic value ("how much could this re-rate" vs. "how big is my
  // cushion"). Never substitute one for the other (2026-10-27 audit —
  // a loose, uncommitted backend edit had briefly conflated the two under
  // the margin-of-safety name).
  // Optional (not set on the degraded "valuation_only" fallback shape,
  // which reuses this same interface for its own partial `data.valuation`
  // — only the full live/backfill build path populates these).
  upsidePotentialPercent?: number | null;
  // 2026-10-27 (AXON backfill-pilot audit): a completed, non-failing
  // valuation can still be untrustworthy (e.g. an operating-margin anchor
  // built from a thin mixed-regime trend). "under_review" means the
  // numbers above are real and traceable but must NOT be presented as a
  // validated conclusion — render a warning, never hide the card.
  validationStatus?: "valid" | "under_review";
  reviewReason?: string | null;
  // 2026-10-20: nullable now — the "valuation_only" degraded state
  // (CompanyDiagnosticData.dataAvailability) never has a fresh EPS/P/E
  // computation, only the persisted intrinsic value + a live price.
  peCurrent: number | null;
  // Real historical P/E is legitimately missing for plenty of real tickers
  // (confirmed live for CPRT/JPM/AAPL) — never gated server-side, so this
  // must stay nullable here too.
  peHistoricalAvg: number | null;
  // Structurally inapplicable to banks/financials (no traditional
  // operating-company FCF) — confirmed live for GS/WFC. Not gated
  // server-side, so nullable here too.
  evFcf: number | null;
  // Methodology-audit transparency (see /Users/diegoarria/.claude/plans/
  // cosmic-munching-crown.md) — only present on the GQV valuation path
  // (null on the legacy DCF fallback, which has no equivalent).
  fcfAssumptions: {
    fcf_reported: number | null;
    fcf_normalized: number | null;
    maintenance_capex_estimate: number | null;
    growth_capex_estimate: number | null;
    methodology_note: string;
  } | null;
  // Diego, 2026-08-31 — expanded from {method, wacc_pct} to the full real
  // CAPM build-up (beta -> cost of equity, cost of debt, weighted) already
  // computed by _calc_wacc (fundamental_analysis_service.py) and already
  // flowing through unchanged — just wasn't in the type before. All the
  // CAPM-specific fields are null when method is the sector-fallback
  // (no real beta/risk-free rate was available).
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
  // Diego, 2026-11-12 — dual-track blend transparency ("Ver cómo llegamos a
  // este valor"). Mirrors the persisted `assumptions.dual_track` shape
  // exactly (company_valuation_service._dual_track_assumptions) — same
  // real computation, same additive-only null-when-absent discipline. Null
  // whenever the shadow dual-track blend didn't run or didn't produce a
  // usable result (REIT sector, legacy/financial-engine ticker, no FCF
  // track) — never fabricated. Also null today for any response served
  // from an existing diagnostic_snapshot taken before this field existed
  // (e.g. GOOGL) — it only appears on a fresh computation going forward.
  dualTrack: {
    earnings_track_value: number | null;
    earnings_track_weight_pct: number | null;
    fcf_track_value: number | null;
    fcf_track_weight_pct: number | null;
    blended_fair_value: number | null;
    version: string;
  } | null;
  // Diego, 2026-08-31 — real sell-side analyst consensus (fh_price_target)
  // — a different question than our own fair value (where analysts expect
  // the price to go vs. what the cash flows are worth today), shown as a
  // separate reference point. Null for tickers with no analyst coverage,
  // and currently always null in this environment (Finnhub's price-target
  // endpoint 403s on the free-tier API key) — degrade gracefully.
  analystTarget: {
    target_high: number | null;
    target_low: number | null;
    target_mean: number | null;
    target_median: number | null;
  } | null;
  // Diego, 2026-08-31 — "¿está cara vs. su propia historia?" + qué pasó
  // después de valoraciones como la de hoy. Real DAILY granularity (~1,000
  // real trading days, same kind of claim AlphaSpread makes) — see
  // price_history_context_service.py's own module docstring. Null when
  // the ticker doesn't have ~1 real trading year of daily price +
  // quarterly TTM EPS depth.
  priceHistoryContext: {
    percentileCheaperThan: number;
    daysUsed: number;
    todayBucket: "cheap" | "normal" | "expensive";
    buckets: Record<
      "cheap" | "normal" | "expensive",
      { daysCount: number; timesHigherLater: number; medianReturnPct: number } | null
    >;
  } | null;
  // Diego, 2026-09-03 — real "precio real vs. valor razonable" line chart
  // (~5 real years, same window as priceHistoryContext above). The
  // fairValue line uses a constant EFFECTIVE multiple (today's real
  // baseFairValue ÷ today's real TTM EPS) applied to each real historical
  // day's own real TTM EPS — see company_diagnostic_service.py /
  // price_history_context_service.compute_fair_value_chart_series's own
  // docstring. Null under the same real-data-depth conditions
  // priceHistoryContext already documents.
  fairValueChart: {
    points: { date: string; price: number; fairValue: number }[];
    effectiveMultiple: number;
    currentTtmEps: number;
  } | null;
  // Methodology audit round 2 — real forward P/E (Yahoo, when the live
  // fetch succeeds) and P/E on earnings-state-normalized EPS, shown
  // alongside peCurrent (raw GAAP), never replacing it. Both nullable —
  // forward P/E can genuinely be unavailable, and peNormalized only
  // differs from peCurrent when the latest year was flagged as distorted.
  peForward: number | null;
  peNormalized: number | null;
  // Diego, 2026-08-30 — "por qué este P/E y no otro": the real step-by-step
  // build-up (sector base multiple + each of the 6 named adjustments with
  // its real point value and reason, then the blend with historical-own/
  // peer P/E anchors). Null on the legacy DCF fallback path (no GQV Fair
  // P/E computed there).
  fairPeBreakdown: {
    fair_pe: number;
    band: [number, number];
    primary_anchor: string;
    base_multiple: number | null;
    adjustments: { factor: string; points: number; reason: string }[];
    factors: { name: string; value: number | null; weight: number | null; reason: string }[];
  } | null;
  // Diego, 2026-08-31 — real Peter Lynch classification (classification.py)
  // and the per-scenario EPS/fair-P/E build-up (not just the 3 final
  // Bear/Base/Bull prices above). Both null on the legacy DCF fallback path.
  classification: {
    category: string;
    confidence: number;
    secondary_category: string | null;
    reason: string;
    factors: string[];
    method: string;
  } | null;
  scenarioBreakdown: {
    bear: { eps: number | null; fair_pe: number; fair_value_per_share: number | null };
    base: { eps: number | null; fair_pe: number; fair_value_per_share: number | null };
    bull: { eps: number | null; fair_pe: number; fair_value_per_share: number | null };
  } | null;
  // Pure EPS x P/E multiplication of the real numbers above — see
  // company_diagnostic_service._build_sensitivity_grid's own docstring.
  sensitivityGrid: {
    rows: {
      epsLabel: string;
      eps: number;
      values: { peLabel: string; pe: number; fairValue: number }[];
    }[];
  } | null;
  // Diego, 2026-09-03 — a second, independent fair-value estimate
  // (earnings x fair P/E, blended with an FCF/DCF track) shown as an
  // ADDITIONAL perspective — see /Users/diegoarria/.claude/plans/
  // dapper-scribbling-honey.md. NEVER used for baseFairValue/
  // marginOfSafetyPercent/fairPeBreakdown above, which stay the real
  // production number. `applicable: false` means this second estimate
  // couldn't be computed for this ticker (e.g. a REIT, or missing data)
  // — `note` explains why in the UI's own language; render nothing more
  // than that note in that case, no numeric fields are present.
  shadowDualTrack: ShadowDualTrack | null;
  // Diego, 2026-12-02 — complementary Sum-of-the-Parts estimate for true
  // conglomerates (BRK-B today — see sotp_engine.py). Persisted in its own
  // `company_valuations.sotp_estimate` column (migration 130), completely
  // separate from conservative/baseFairValue/optimistic above — NEVER
  // read as a replacement for those. Optional/undefined on every response
  // today (the backend read-through for this column isn't wired into the
  // live diagnostic-build path yet, and the migration itself hasn't been
  // applied to production) — this field exists so the UI can render it
  // the moment it does start arriving, with zero effect on any ticker
  // until then.
  sotpEstimate?: {
    methodology: "sotp_conglomerate";
    bear: number;
    base: number;
    bull: number;
    confidence: "alta" | "media" | "baja";
    methodologyNoteEs: string;
    asOf: { segmentDataAsOf: string; shareCountAsOf: string };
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
  // search limit — the data itself is still real (never fabricated), the
  // frontend just blurs everything but name/logo/price and shows an
  // upgrade CTA instead of the backend hard-blocking the search entirely.
  locked?: boolean;
  // Nuvos Radar Freemium (Fase 2, 2026-12-29): only ever present on a
  // LOCKED response, and only ever the Radar-specific weekly-unlock
  // allowance (0 when the gate is what locked this ticker — a Free
  // user's 3/week spent, or a guest on a non-exempt ticker). Absent on
  // every other response, including the pre-existing vi_search-based
  // `locked: true` responses, which never carried this field.
  remaining?: number;
  // Diego, 2026-09-23: "esta pantalla NUNCA debe fallar, SIEMPRE debe
  // abrir" — set when every real financial-data provider (FMP/Fiscal.ai/
  // yfinance) was simultaneously unavailable and the backend served the
  // last real, previously-computed diagnostic for this ticker instead of
  // a hard failure. Still 100% real data, never fabricated — just not
  // necessarily reflecting the most recent reported quarter.
  // staleAsOf carries the fiscal period ("2026-Q2") that data reflects.
  stale?: boolean;
  staleAsOf?: string | null;
  // 2026-10-20: set only in the two degraded states — every real
  // provider is down right now AND there's no fresh/stale Redis cache
  // either. "valuation_only" means Supabase's durable company_valuations
  // table (migrations/114) had a real, previously-computed value to fall
  // back on (shown with `valuationAsOf`, its real computed_at date);
  // "unavailable" means that table has never had one either — a genuine
  // "no hay valoración todavía" state, never a fabricated placeholder.
  // Absent (undefined) is the normal case: a full, real diagnostic.
  dataAvailability?: "valuation_only" | "unavailable";
  valuationAsOf?: string | null;
  ticker: string;
  companyName: string;
  sector: string;
  exchange: string;
  // Absent in both degraded states above — never a fabricated 0/"" score
  // standing in for "we don't actually know this right now."
  score?: number; // 0-100
  scoreLabel?: string;
  pillarScores?: {
    quality: number; // 0-100
    trust: number; // 0-100
    value: number; // 0-100
    simplicity: number; // 0-100
  };
  badges?: string[];
  oneLinerPitch?: string;
  // Real, on-demand AI narrative — null when the underlying model call
  // failed (never a fabricated placeholder; see ai_service.generate_
  // company_diagnostic_narrative's own docstring).
  investmentThesis: string | null;
  revenueBreakdown?: { category: string; percentage: number }[];
  moatPoints?: string[];
  // Optional: omitted when no real peer could be found for this ticker
  // (a pre-existing sector/industry-taxonomy gap upstream, not fabricated
  // as "no competitor exists") — see company_diagnostic_service.py.
  competitorComparison: {
    competitorName: string;
    rows: CompetitorComparison[];
    conclusion: string;
  } | null;
  // Optional: omitted below _MIN_SECTOR_PEERS (5) real peers with usable
  // data — same discipline as competitorComparison above, never a
  // fabricated "sector average."
  sectorComparison: SectorComparison | null;
  financialHealth?: {
    longTermDebt: string;
    netCash: string;
    roic: string;
    operatingMargin: string;
    netMargin: string;
    operatingCashFlow: string;
  };
  // Radar 2.0 Fase 2 ("Entender las finanzas"), 2026-11-15 — real per-year
  // arrays, oldest->newest, same length, index-aligned (company_diagnostic_
  // service._company_diagnostic_result's own comment has the full
  // provenance). `operatingCashFlow`/`capex` are the raw real reported
  // figures (NOT netted); `fcfReported` is OCF-|capex| as actually
  // reported; `fcfNormalized` is Nuvos's own maintenance/growth-capex
  // adjustment — keep these two visually and textually distinct, never
  // show `fcfNormalized` as if it were the real reported figure.
  // `totalDebt`/`netCash` are single latest-period real values, not series.
  // Null/absent when this ticker has too few years of real statements.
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
    // Internal backend freshness signal (screener.py's recomputation-skip
    // check) — a real "YYYY-MM-DD" when Finnhub confirmed this is the
    // latest reported fiscal period, `null` when it couldn't, absent on
    // legacy rows predating this field. Never assume confirmed without it.
    _earningsPeriodAsOf?: string | null;
  } | null;
  // Methodology audit round 3 (see /Users/diegoarria/.claude/plans/cosmic-
  // munching-crown.md) — true when buybacks compressed Stockholders Equity
  // enough that ROIC's denominator switched to operating invested capital
  // (Total Assets - Current Liabilities) instead of the standard one.
  roicAdjustedForBuybacks?: boolean;
  // Absent only in the "unavailable" state — "valuation_only" still has a
  // real (partial) one; see ValuationScenarios' own 2026-10-20 note.
  valuation?: ValuationScenarios | null;
  // Real, computed caution about the valuation method itself — e.g. a
  // financial-sector implied P/B too far from real/peer multiples. Shown
  // right below the verdict, alongside the real number, never in place of it.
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

// 2026-10-20: the narrow, pre-10-20 shape — every field the "full" card
// always had, none of it optional. All the deep-dive sub-components
// (Hero, the 4 pillars, ValuationTabs, CompetitorTable) declare their own
// `data` prop as THIS type, not CompanyDiagnosticData, specifically so
// their bodies can keep reading `data.valuation.baseFairValue` etc.
// directly, with no new null-checks scattered through them — CompanyDiagnosticCard.tsx
// is the ONLY place that sees the broader, possibly-degraded
// CompanyDiagnosticData, and isFullDiagnostic() below is what lets it
// prove to TypeScript (not just assume) that only a true full diagnostic
// ever reaches those sub-components.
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

// Must check real presence of the fields every sub-component destructures
// unconditionally (valuation, pillarScores, score), not just the absence of
// `dataAvailability` — an empty/malformed diagnostic body ({} with no
// `dataAvailability` flag, e.g. a bad-JSON or empty-response failure mode)
// used to pass this guard and then crash deep inside ResumenPreview on
// `data.valuation.baseFairValue`, taking the whole page down with it.
// A diagnostic request can "succeed" (resolve, HTTP 200) while still
// carrying a useless body — `null`, `{}`, a non-object, or JSON missing the
// one field every real diagnostic always has. Without this check, those
// cases used to fall into the no-data/no-error loading branch forever (an
// infinite spinner the P0 fix explicitly forbids) instead of being treated
// as the failure they are.
export function isUsableDiagnosticResponse(data: unknown): data is CompanyDiagnosticData {
  return !!data && typeof data === "object" && typeof (data as { ticker?: unknown }).ticker === "string";
}

export function isFullDiagnostic(data: CompanyDiagnosticData): data is FullCompanyDiagnosticData {
  const d = data as Partial<FullCompanyDiagnosticData>;
  return (
    !data.dataAvailability &&
    typeof d.score === "number" &&
    !!d.pillarScores &&
    !!d.valuation
  );
}

export const mockCopartData: CompanyDiagnosticData = {
  ticker: "CPRT",
  companyName: "Copart, Inc.",
  sector: "Technology / Industrial",
  exchange: "NASDAQ",
  score: 88,
  scoreLabel: "Calidad Máxima + Descuento",
  pillarScores: { quality: 95, trust: 98, value: 80, simplicity: 85 },
  badges: ["Moat Impenetrable", "Cero Deuda", "Líder Indiscutible"],
  oneLinerPitch: "El gigante de las subastas de vehículos en EE. UU., con $3,400M en caja y sin deuda, cotizando a su múltiplo más bajo en una década por un ajuste temporal del sector.",
  investmentThesis: "Copart mantiene un monopolio virtual (duopolio) con un profundo foso competitivo basado en el efecto de red de su plataforma global y la propiedad masiva de terrenos estratégicos, beneficiándose de tendencias estructurales como la creciente complejidad vehicular y tasas más altas de pérdida total; con un crecimiento de ingresos del 9.7%, márgenes netos superiores al 33%, cero deuda a largo plazo y cerca de $2.8 mil millones en caja líquida, la empresa representa una máquina compounding de alta calidad, resistente a recesiones y con un balance impenetrable capaz de financiar su expansión futura sin dilución.",
  revenueBreakdown: [
    { category: "Servicios de Subasta (VB3)", percentage: 85 },
    { category: "Venta Directa de Vehículos", percentage: 15 },
  ],
  moatPoints: [
    "Monopolio Físico: Red de +280 patios globales. Leyes NIMBY impiden réplicas de competidores.",
    "Efecto de Red Global: Compradores de +170 países elevan precios de remate para aseguradoras.",
    "Viento a Favor Estructural: Autos más tecnológicos = Reparaciones más caras = Más pérdidas totales.",
  ],
  competitorComparison: {
    competitorName: "RB Global / IAA (RBA)",
    conclusion: "Mientras RB Global depende de terrenos alquilados y carga con alta deuda, Copart es dueña de su tierra, no tiene deuda y genera el doble de margen. Es la única con fortaleza absoluta.",
    rows: [
      {
        metricName: "Modelo de Terrenos",
        targetCompanyValue: "Propietario (~80%)",
        competitorValue: "Arrendatario (Alquiler)",
        competitorName: "RB Global",
        nuvosAdvantageNote: "Copart: Mayor margen y blindaje de costos a largo plazo.",
      },
      {
        metricName: "Deuda Financiera",
        targetCompanyValue: "$0 USD (Caja +$3.4B)",
        competitorValue: "~$2,800M - $3,200M",
        competitorName: "RB Global",
        nuvosAdvantageNote: "Copart: Balance impenetrable vs. riesgo financiero.",
      },
      {
        metricName: "Margen Operativo",
        targetCompanyValue: "~36.5%",
        competitorValue: "~14% - 18%",
        competitorName: "RB Global",
        nuvosAdvantageNote: "Copart: Más del doble de rentabilidad sobre ingresos.",
      },
      {
        metricName: "Fondo de Comercio (Goodwill)",
        targetCompanyValue: "Bajo (~4%)",
        competitorValue: "Muy Alto (~35-40%)",
        competitorName: "RB Global",
        nuvosAdvantageNote: "Copart: Asignación de capital orgánica sin sobreprecios.",
      },
      {
        metricName: "ROIC",
        targetCompanyValue: ">20%",
        competitorValue: "~6% - 8%",
        competitorName: "RB Global",
        nuvosAdvantageNote: "Copart: Máquina de generar valor compuesto.",
      },
    ],
  },
  sectorComparison: {
    sector: "Industrials",
    peerCount: 7,
    peerTickers: ["RBA", "URI", "GWW", "FAST", "PWR", "WM", "RSG"],
    rows: [
      { metricName: "ROIC", companyValue: "22.4%", sectorValue: "9.1%", delta: "up", deltaLabel: "▲ 2.5x" },
      { metricName: "Margen Operativo", companyValue: "36.5%", sectorValue: "16.8%", delta: "up", deltaLabel: "▲ 2.2x" },
      { metricName: "Crecimiento de Ingresos", companyValue: "12.3%", sectorValue: "6.7%", delta: "up", deltaLabel: "▲ 1.8x" },
      { metricName: "P/E", companyValue: "33.1x", sectorValue: "24.6x", delta: "flat", deltaLabel: "≈" },
    ],
    insight: "El ROIC de COPART (22.4%) es 2.5 veces el de un competidor típico del sector (9.1%) — genera muchas más ganancias por cada dólar invertido en el negocio, señal de una ventaja competitiva real, no solo tamaño.",
  },
  financialHealth: {
    longTermDebt: "$0 USD",
    netCash: "~$3,400 M USD (>12% mkt cap)",
    roic: ">20% sostenido",
    operatingMargin: "36.5%",
    netMargin: "33.4%",
    operatingCashFlow: "~$1,800 M USD",
  },
  roicAdjustedForBuybacks: false,
  sectorModelNote: null,
  valuation: {
    currentPrice: 29.00,
    conservative: 34.50,
    baseFairValue: 42.50,
    optimistic: 50.50,
    marginOfSafetyPercent: 31.7,
    peCurrent: 17.5,
    peHistoricalAvg: 32.5,
    evFcf: 16.0,
    fcfAssumptions: {
      fcf_reported: 1_800_000_000,
      fcf_normalized: 1_950_000_000,
      maintenance_capex_estimate: 220_000_000,
      growth_capex_estimate: 40_000_000,
      methodology_note: "CapEx de mantenimiento estimado como el menor entre el CapEx total y la Depreciación y Amortización — una heurística estándar, no un dato reportado directamente por la empresa.",
    },
    waccDetails: {
      method: "capm",
      wacc_pct: 9.2,
      beta: 1.1,
      risk_free_rate_pct: 4.4,
      equity_risk_premium_pct: 4.6,
      cost_of_equity_pct: 9.5,
      cost_of_debt_pct: 5.8,
      tax_rate_pct: 21.0,
      equity_weight_pct: 92.0,
      debt_weight_pct: 8.0,
    },
    dualTrack: null,
    analystTarget: { target_high: 48.0, target_low: 36.0, target_mean: 41.5, target_median: 42.0 },
    priceHistoryContext: {
      percentileCheaperThan: 22,
      daysUsed: 6,
      todayBucket: "expensive",
      buckets: {
        cheap: { daysCount: 2, timesHigherLater: 2, medianReturnPct: 24.5 },
        normal: { daysCount: 2, timesHigherLater: 1, medianReturnPct: 6.0 },
        expensive: { daysCount: 2, timesHigherLater: 1, medianReturnPct: -3.5 },
      },
    },
    fairValueChart: {
      points: [
        { date: "2021-07-01", price: 20.1, fairValue: 24.8 },
        { date: "2022-01-03", price: 16.4, fairValue: 22.1 },
        { date: "2022-07-01", price: 14.2, fairValue: 21.0 },
        { date: "2023-01-03", price: 15.8, fairValue: 23.5 },
        { date: "2023-07-03", price: 21.6, fairValue: 27.2 },
        { date: "2024-01-02", price: 25.9, fairValue: 31.0 },
        { date: "2024-07-01", price: 27.4, fairValue: 35.6 },
        { date: "2025-01-02", price: 31.2, fairValue: 38.9 },
        { date: "2025-07-01", price: 33.5, fairValue: 41.4 },
        { date: "2026-01-02", price: 30.1, fairValue: 42.0 },
        { date: "2026-09-03", price: 29.0, fairValue: 42.5 },
      ],
      effectiveMultiple: 24.3,
      currentTtmEps: 1.75,
    },
    peForward: 16.8,
    peNormalized: 17.5,
    fairPeBreakdown: {
      fair_pe: 19.5,
      band: [16.6, 22.3],
      primary_anchor: "growth_based",
      base_multiple: 17.0,
      adjustments: [
        { factor: "growth", points: -0.4, reason: "Crecimiento esperado 3.8% vs. 5% base → -0.4x" },
        { factor: "quality", points: 2.1, reason: "ROIC 17.0% vs. costo de capital 8.5% (spread +8.5pp) → +2.1x" },
        { factor: "fcf_margin", points: 0.8, reason: "Margen de FCF 15.3% vs. 10% base → +0.8x" },
        { factor: "leverage", points: 0.0, reason: "Apalancamiento saludable o datos no disponibles — sin penalización." },
        { factor: "dividend", points: 0.6, reason: "Dividend yield real 2.8% → +0.6x" },
        { factor: "moat_management", points: 0.3, reason: "Moat/calidad 55/100 → +0.3x" },
      ],
      factors: [
        { name: "growth_based_multiple", value: 20.4, weight: 0.4, reason: "Múltiplo justificado por crecimiento/calidad (base sectorial 17.0x + ajustes)." },
        { name: "historical_own_pe", value: 18.2, weight: 0.35, reason: "P/E mediano histórico real de la propia empresa." },
        { name: "peer_pe", value: 18.8, weight: 0.25, reason: "P/E mediano real de comparables/pares." },
      ],
    },
    classification: {
      category: "stalwart",
      confidence: 68,
      secondary_category: null,
      reason: "Crecimiento moderado con ROIC muy por encima del costo de capital, comparado contra pares reales del sector — clasificado como Stalwart.",
      factors: [
        "CAGR de ingresos 3 años = 3.8% (crecimiento moderado, típico de Stalwart).",
        "ROIC 17.0% vs. mediana de pares reales 9.8% → mejor que pares.",
        "Volatilidad de EPS baja (coeficiente de variación 0.15) → ganancias estables.",
      ],
      method: "peer_relative",
    },
    scenarioBreakdown: {
      bear: { eps: 2.02, fair_pe: 16.6, fair_value_per_share: 34.50 },
      base: { eps: 2.18, fair_pe: 19.5, fair_value_per_share: 42.50 },
      bull: { eps: 2.35, fair_pe: 22.3, fair_value_per_share: 50.50 },
    },
    sensitivityGrid: {
      rows: [
        { epsLabel: "eps_low", eps: 2.02, values: [
          { peLabel: "bear_pe", pe: 16.6, fairValue: 33.53 },
          { peLabel: "fair_pe", pe: 19.5, fairValue: 39.39 },
          { peLabel: "bull_pe", pe: 22.3, fairValue: 45.05 },
        ] },
        { epsLabel: "eps_base", eps: 2.18, values: [
          { peLabel: "bear_pe", pe: 16.6, fairValue: 36.19 },
          { peLabel: "fair_pe", pe: 19.5, fairValue: 42.51 },
          { peLabel: "bull_pe", pe: 22.3, fairValue: 48.61 },
        ] },
        { epsLabel: "eps_high", eps: 2.35, values: [
          { peLabel: "bear_pe", pe: 16.6, fairValue: 39.01 },
          { peLabel: "fair_pe", pe: 19.5, fairValue: 45.83 },
          { peLabel: "bull_pe", pe: 22.3, fairValue: 52.41 },
        ] },
      ],
    },
    shadowDualTrack: {
      applicable: true,
      earningsTrackValue: 41.20,
      earningsTrackMultiple: 18.9,
      multipleNote: null,
      epsUsed: 2.18,
      epsNote: null,
      epsFlaggedQuarters: [],
      fcfTrackValue: 45.80,
      fcfTrackNote: "Gordon de un solo período (sin súper-ciclo de capex detectado)",
      capexSupercycleDetected: false,
      normalizedFcfMarginPct: 12.4,
      blendedFairValue: 43.10,
      earningsTrackWeightPct: 55.0,
      fcfTrackWeightPct: 45.0,
    },
  },
  noiseVsReality: {
    marketSaw: "Caída temporal en los volúmenes asignados por aseguradoras debido a primas de seguro récord y ajustes en precios de autos usados.",
    nuvosReality: "Es un bache cíclico, no estructural. El foso competitivo, la caja neta y la tendencia de pérdida total permanecen intactos.",
  },
  actionPlan: {
    profile: "Core Compounding / Value (Horizonte 3 - 5 años)",
    strategy: "Compra escalonada en 2 tramos (DCA) para mitigar volatilidad de corto plazo.",
  },
};
