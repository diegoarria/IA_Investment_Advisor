// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): exact port
// of frontend/web/src/lib/mapQualitativeContentToEditorial.ts — same
// field list, same defensive `??` reads, so a published row that
// predates the 7 summary-field migration maps identically on both
// platforms. Zero React Native imports, stays unit-testable.
import type { QualitativeContentDraft } from "./types/qualitativeContent";
import type { QualitativeSummaryValue } from "./radarParagraphFormat";

// Each of the 8 summary fields can now carry EITHER the legacy flat-prose
// string every row has today, or the new structured-section array (Radar
// editorial standard v1.0, 2027-01-01). No real row uses the new shape
// yet — this only keeps the type in sync with what the backend is now
// prepared to eventually send, exact mirror of Web's own widened type.
type QualitativeContentApiBody = {
  business_model_summary?: QualitativeSummaryValue;
  business_model_summary_en?: QualitativeSummaryValue;
  sells_summary?: QualitativeSummaryValue;
  sells_summary_en?: QualitativeSummaryValue;
  customers_summary?: QualitativeSummaryValue;
  customers_summary_en?: QualitativeSummaryValue;
  moat_summary?: QualitativeSummaryValue;
  moat_summary_en?: QualitativeSummaryValue;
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
