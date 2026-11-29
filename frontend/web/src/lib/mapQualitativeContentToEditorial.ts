// Shared mapping from GET /api/qualitative-content/{ticker}'s response body
// into the `QualitativeContentDraft` shape the 7-phase journey's preview
// components already render (see ResumenPreview.tsx's own interface — it
// already declares all 7 summary fields, left over from the dev-preview
// prototype; it was each page's own fetch handler that only ever copied 3
// of them over). One helper, used by every phase page that fetches
// editorial content, so the field list can only drift out of sync in one
// place instead of up to 8. Diego, 2026-11-29/30: extending the pipeline
// so the ~80-ticker catalog's full ES/EN content (not just
// business_model_summary/moat/risks) survives end to end.
//
// Deliberately permissive input typing (the API client itself types this
// response as untyped JSON) — every field is read defensively with `??`
// the same way each page already did for the original 3, so a published
// row that predates these 7 columns (every row today, since the migration
// adding them hasn't been applied anywhere yet) maps to the exact same
// QualitativeContentDraft it always did, undefined fields and all.

import { type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";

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
  body: QualitativeContentApiBody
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
