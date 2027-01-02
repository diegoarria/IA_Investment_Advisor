// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): PURE text/
// ranking logic ported from Web's ResumenPreview.tsx and
// RadarEditorialOnlyFallback.tsx — same real rules, never re-derived.
// Zero React Native imports, stays unit-testable.
import type { QualitativeContentDraft, QualitativeRisk, FactType, Confidence } from "./types/qualitativeContent";
import { hasQualitativeSummaryValue, splitQualitativeOpener, type QualitativeSummaryValue } from "./radarParagraphFormat";

export const RISK_CATEGORY_LABEL: Record<string, string> = {
  competencia: "Competencia",
  regulacion: "Regulación",
  rentabilidad: "Rentabilidad",
  deuda_liquidez: "Deuda y liquidez",
  concentracion_clientes: "Concentración de clientes",
  tecnologia_disrupcion: "Tecnología y disrupción",
  ejecucion_operativa: "Ejecución operativa",
  riesgo_sectorial: "Riesgo del sector",
};

export const FACT_TYPE_LABEL: Record<FactType, string> = {
  hecho: "Hecho confirmado",
  interpretacion: "Interpretación",
  escenario_hipotetico: "Escenario hipotético",
};

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  alta: "Confianza alta",
  media: "Confianza media",
  baja: "Confianza baja",
};

/** Same safe fallback as Web's riskCategoryLabel — never crashes or
 * silently drops a risk for an unexpected future category. */
export function riskCategoryLabel(category: string): string {
  return RISK_CATEGORY_LABEL[category] ?? category.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

/** Whether a QualitativeContentDraft has any real content worth
 * rendering — exact port of Web's hasEditorialContent
 * (RadarEditorialOnlyFallback.tsx). */
export function hasEditorialContent(editorial: QualitativeContentDraft | null | undefined): boolean {
  if (!editorial) return false;
  return !!(
    hasQualitativeSummaryValue(editorial.business_model_summary) ||
    hasQualitativeSummaryValue(editorial.sells_summary) ||
    hasQualitativeSummaryValue(editorial.customers_summary) ||
    hasQualitativeSummaryValue(editorial.moat_summary) ||
    (editorial.moat?.length ?? 0) > 0 ||
    (editorial.risks?.length ?? 0) > 0
  );
}

/** Splits the real business_model_summary into a short plain-language
 * opener and the full financial-period detail — exact port of Web's
 * splitBusinessSummary. A TRANSFORMATION of real stored text, never
 * invented prose. Thin wrapper over the shared, shape-aware
 * splitQualitativeOpener — handles both the legacy flat-string shape
 * (marker-based split, unchanged behavior) and the new structured-
 * section shape (Radar editorial standard v1.0, 2027-01-01). */
export function splitBusinessSummary(raw: QualitativeSummaryValue): { opener: string; detail: QualitativeSummaryValue } {
  return splitQualitativeOpener(raw);
}

function parensBalanced(s: string): boolean {
  let depth = 0;
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
  }
  return depth <= 0;
}

/** Exact port of Web's summaryExcerpt — accumulates whole real
 * sentences (never mid-sentence, never a fabricated ellipsis-cut)
 * until the next one would push past softMax. Handles the "EE.UU."/
 * "Dow Inc." abbreviation edge cases Web's own fix already covers. */
export function summaryExcerpt(text: string, softMax = 250): string {
  const clean = (text ?? "").trim();
  if (!clean) return "";
  if (clean.length <= softMax) return clean;
  const sentenceRegex = /[\s\S]*?[.!?](?=\s|$)\s*/g;
  let acc = "";
  let pending = "";
  let match: RegExpExecArray | null;
  while ((match = sentenceRegex.exec(clean))) {
    pending += match[0];
    if (pending.trim().length < 20) continue;
    const candidate = acc + pending;
    if (candidate.trim().length > softMax && acc.trim().length > 0) break;
    acc = candidate;
    pending = "";
    if (acc.trim().length >= softMax) break;
  }
  return (acc || pending).trim() || clean;
}

/** Exact port of Web's riskTitleExcerpt — comma-aware, parenthesis-
 * safe, never cuts mid-word; a much shorter target than summaryExcerpt,
 * meant for a one-line risk caption. */
export function riskTitleExcerpt(text: string, softMax = 70): string {
  const clean = (text ?? "").trim();
  if (!clean) return "";
  if (clean.length <= softMax) return clean;
  const clauseRegex = /[\s\S]*?[,;:—.!?](?=\s|$)\s*/g;
  let acc = "";
  let pending = "";
  let match: RegExpExecArray | null;
  while ((match = clauseRegex.exec(clean))) {
    pending += match[0];
    if (pending.trim().length < 15) continue;
    const candidate = acc + pending;
    if (!parensBalanced(candidate)) continue;
    if (candidate.trim().length > softMax && acc.trim().length > 0) break;
    acc = candidate;
    pending = "";
    if (acc.trim().length >= softMax) break;
  }
  const result = (acc || pending).trim() || clean;
  return result.replace(/[,;:—]+$/, "").trim();
}

/** Picks the top-3 most material risks for the Resumen summary —
 * ranked by fact_type (hecho > interpretacion > escenario_hipotetico)
 * then confidence (alta > media > baja). Exact port of Web's
 * risksForSummary. The remaining risks are NOT deleted, just not shown
 * here — `deferredCount` reports how many. */
export function risksForSummary(
  risks: QualitativeRisk[],
): { shown: { risk: QualitativeRisk; index: number }[]; deferredCount: number } {
  const factRank: Record<FactType, number> = { hecho: 0, interpretacion: 1, escenario_hipotetico: 2 };
  const confRank: Record<Confidence, number> = { alta: 0, media: 1, baja: 2 };
  const ranked = risks
    .map((risk, index) => ({ risk, index }))
    .sort((a, b) => factRank[a.risk.fact_type] - factRank[b.risk.fact_type] || confRank[a.risk.confidence] - confRank[b.risk.confidence]);
  return { shown: ranked.slice(0, 3), deferredCount: Math.max(0, risks.length - 3) };
}

/** Parses a `source_name` field that embeds one or more "label: url"
 * citations separated by " ; " — exact port of Web's parseSources.
 * Renders as short labels, never a raw URL in body text. */
export function parseSources(raw: string): { label: string; url: string | null }[] {
  if (!raw) return [];
  return raw
    .split(";")
    .map((seg) => seg.trim())
    .filter(Boolean)
    .map((seg) => {
      const match = seg.match(/https?:\/\/\S+/);
      const url = match ? match[0].replace(/[),.]+$/, "") : null;
      let label = url ? seg.replace(url, "") : seg;
      label = label.replace(/[:,]\s*$/, "").trim();
      if (!label && url) {
        try {
          label = new URL(url).hostname.replace(/^www\./, "");
        } catch {
          label = "Fuente";
        }
      }
      if (label.length > 34) label = label.slice(0, 32).trim() + "…";
      return { label: label || "Fuente", url };
    });
}
