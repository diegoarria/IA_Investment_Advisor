// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): exact port
// of frontend/web/src/lib/mapQualitativeContentToEditorial.ts — same
// field list, same defensive `??` reads, so a published row that
// predates the 7 summary-field migration maps identically on both
// platforms. Zero React Native imports, stays unit-testable.
import type { QualitativeContentDraft } from "./types/qualitativeContent";

type QualitativeContentApiBody = {
  business_model_summary?: string | null;
  business_model_summary_en?: string | null;
  sells_summary?: string | null;
  sells_summary_en?: string | null;
  customers_summary?: string | null;
  customers_summary_en?: string | null;
  moat_summary?: string | null;
  moat_summary_en?: string | null;
  moat?: unknown[] | null;
  risks?: unknown[] | null;
} | null | undefined;

export function mapQualitativeContentToEditorial(
  ticker: string,
  body: QualitativeContentApiBody,
): QualitativeContentDraft | null {
  if (!body) return null;
  return {
    ticker,
    review_status: "published",
    is_current: true,
    business_model_summary: body.business_model_summary ?? "",
    business_model_summary_en: body.business_model_summary_en ?? undefined,
    sells_summary: body.sells_summary ?? undefined,
    sells_summary_en: body.sells_summary_en ?? undefined,
    customers_summary: body.customers_summary ?? undefined,
    customers_summary_en: body.customers_summary_en ?? undefined,
    moat_summary: body.moat_summary ?? undefined,
    moat_summary_en: body.moat_summary_en ?? undefined,
    moat: (body.moat ?? []) as QualitativeContentDraft["moat"],
    risks: (body.risks ?? []) as QualitativeContentDraft["risks"],
  };
}
