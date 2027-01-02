// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): mirror of
// Web's QualitativeContentDraft/QualitativeMoat/QualitativeRisk types
// (frontend/web/src/components/subvaluadas/ResumenPreview.tsx) — the
// shape GET /api/qualitative-content/{ticker}'s real response maps
// into. Separate module (not inlined into a component) so both
// mapQualitativeContentToEditorial.ts and ResumenContent.tsx can share
// it without a circular import.
import type { QualitativeSummaryValue } from "../radarParagraphFormat";

export type FactType = "hecho" | "interpretacion" | "escenario_hipotetico";
export type Confidence = "alta" | "media" | "baja";

export interface QualitativeMoat {
  type: string;
  explanation: string;
  explanation_en?: string;
  evidence: string;
  evidence_en?: string;
  weakening_factors: string;
  weakening_factors_en?: string;
  source_name: string;
  source_document_date: string | null;
  source_accessed_at: string | null;
  confidence: Confidence;
}

export interface QualitativeRisk {
  category: string;
  fact_type: FactType;
  explanation: string;
  explanation_en?: string;
  evidence: string;
  evidence_en?: string;
  watch_indicator: string;
  watch_indicator_en?: string;
  uncertainty: string;
  uncertainty_en?: string;
  source_name: string;
  source_document_date: string | null;
  source_accessed_at: string | null;
  confidence: Confidence;
}

export interface QualitativeContentDraft {
  ticker: string;
  review_status: string;
  is_current: boolean;
  // Editorial standard v1.0 (2027-01-01): these 8 fields carry EITHER the
  // legacy flat-prose TEXT shape (every row published/drafted before the
  // section schema) or the new structured-section array shape — see
  // QualitativeSummaryValue in radarParagraphFormat.ts. Exact mirror of
  // Web's own widened QualitativeContentDraft.
  business_model_summary: QualitativeSummaryValue;
  business_model_summary_en?: QualitativeSummaryValue;
  sells_summary?: QualitativeSummaryValue;
  sells_summary_en?: QualitativeSummaryValue;
  customers_summary?: QualitativeSummaryValue;
  customers_summary_en?: QualitativeSummaryValue;
  moat_summary?: QualitativeSummaryValue;
  moat_summary_en?: QualitativeSummaryValue;
  moat: QualitativeMoat[];
  risks: QualitativeRisk[];
}

// Real, minimal field shapes Resumen actually reads (same scope as
// Web's own LeadershipTeaserData/IndustryTeaserData in ResumenPreview.tsx
// — optional/nullable throughout, since most published tickers legitimately
// have neither yet).
// Fase 7 (parity audit, 2026-12-09) — widened additively from the
// Resumen-only shape above to the full real `leadership` field Web's
// ConocerLiderazgoPreview.tsx consumes (frontend/web/src/components/
// subvaluadas/ConocerLiderazgoPreview.tsx's own `LeadershipContent`
// interface). Same single real field from GET /api/qualitative-
// content/{ticker} — Resumen simply reads a SUBSET of it; this is
// additive-only and changes nothing for its existing usage (every new
// field below is optional).
export interface LeadershipCapitalAllocation {
  fiscal_year?: string;
  operating_cash_flow?: number;
  capex?: number;
  capex_prior_year?: number;
  fcf_reported_ttm?: number;
  buybacks?: number;
  buybacks_prior_year?: number;
  dividends_paid?: number;
  dividends_paid_prior_year?: number;
  dividend_per_share_quarterly?: string;
  long_term_debt_current?: number;
  long_term_debt_prior?: number;
  debt_direction?: string;
  acquisition_note?: string;
  sector_note?: string;
  note?: string;
  summary?: string;
  source_name?: string;
}

export interface LeadershipDecision {
  decision: string;
  outcome: string;
  uncertainty: string;
  source_name?: string;
}

export interface LeadershipIncentiveAlignment {
  last_confirmed_total_compensation?: {
    fiscal_year?: string;
    amount_usd: number;
    base_salary_usd?: number;
    note?: string;
    source_name?: string;
  };
  compensation_2025_verified?: boolean;
  compensation_2025_note?: string;
  pay_ratio?: { ceo_to_median_employee: string; median_employee_pay_usd?: number; source_name?: string };
  pay_structure_note?: string;
  psu_award?: { description: string; source_name?: string };
  direct_ownership?: {
    shares_class_c: number;
    shares_class_a: number;
    total_shares_outstanding_approx?: number;
    ownership_pct_approx: number;
    note?: string;
    source_name?: string;
  } | null;
  direct_ownership_note?: string;
  note?: string;
  compensation_verified?: boolean;
  compensation_amount_usd?: number;
  compensation_period?: string;
  source_name?: string;
}

export interface LeadershipTeaserData {
  ceo?: {
    name?: string;
    role_explanation?: string;
    since?: string;
    source_name?: string;
    confidence?: Confidence;
    photo_url?: string | null;
  };
  capital_allocation?: LeadershipCapitalAllocation;
  decisions?: LeadershipDecision[];
  incentive_alignment?: LeadershipIncentiveAlignment;
  watch?: string[];
}

// Fase 5 (parity audit, 2026-12-09) — widened additively from the
// Resumen-only shape above to the full real `industry` field Web's
// EntenderIndustriaPreview.tsx consumes (frontend/web/src/components/
// subvaluadas/EntenderIndustriaPreview.tsx's own `IndustryContent`
// interface). Same single real field from GET /api/qualitative-
// content/{ticker} — Resumen/Modelo de negocio simply read a SUBSET of
// it; this is additive-only and changes nothing for their existing
// usage (every field below is optional).
export interface IndustryCompetitorRow {
  segment?: string;
  rivals?: string[];
  note?: string;
  source_name?: string;
  confidence?: Confidence;
}

export interface IndustryMarketShareRow {
  name: string;
  percentage: number;
  is_company?: boolean;
  ticker?: string;
}

export interface IndustryMarketShare {
  segment?: string;
  scope?: string;
  rows?: IndustryMarketShareRow[];
  source_name?: string;
  confidence?: Confidence;
}

export interface IndustryGrowthFindingRaw {
  label: string;
  finding: string;
  figure_note: string;
  source_document_date?: string | null;
  source_accessed_at?: string;
  confidence?: Confidence;
}

export interface IndustryMarketGrowth {
  findings?: IndustryGrowthFindingRaw[];
  cloud?: Omit<IndustryGrowthFindingRaw, "label">;
  advertising?: Omit<IndustryGrowthFindingRaw, "label">;
  note?: string;
  distinction_note?: string;
  [category: string]: unknown;
}

export interface IndustryCompetitiveStrength {
  rival?: string;
  vs?: string;
  evidence: string;
  caveat: string;
  source_name?: string;
  confidence?: Confidence;
}

export interface IndustryShift {
  change: string;
  what_it_means: string;
  effect_on_company: string;
  is_prediction: boolean;
  source_name?: string;
  confidence?: Confidence;
}

export interface IndustryTeaserData {
  competitors?: IndustryCompetitorRow[];
  market_share?: IndustryMarketShare[];
  market_growth?: IndustryMarketGrowth;
  competitive_strength?: IndustryCompetitiveStrength[];
  industry_shifts?: IndustryShift[];
  watch?: string[];
}
