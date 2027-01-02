// Nuvos Radar — long narrative text (business summaries, moat
// explanations, etc.) used to render as one unbroken block, which
// Diego flagged as hard to read past ~5 lines. This never rewrites or
// shortens the real text — it only finds real sentence boundaries and
// groups them into paragraphs capped at an approximate line budget, so
// a long real explanation reads as several short paragraphs instead of
// one wall of text. Mirrors frontend/mobile/src/lib/
// radarParagraphFormat.ts exactly (a forward regex scan, never a
// lookbehind, for broad engine compatibility — same convention as this
// session's other duplicated-pure-logic files).
const SENTENCE_END_RE = /[.!?]+(?=\s+[A-ZÁÉÍÓÚÑ¿¡"'«0-9]|\s*$)/;

function splitSentences(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    const m = rest.match(SENTENCE_END_RE);
    if (!m || m.index == null) {
      out.push(rest.trim());
      break;
    }
    const end = m.index + m[0].length;
    out.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return out.filter(Boolean);
}

/** Groups real sentences into paragraphs, never splitting a sentence in
 * half. `maxCharsPerParagraph` is a rough stand-in for "~5 wrapped
 * lines" at a given card width/font size — callers pick a value that
 * matches their own layout. Never invents or drops text: joining every
 * returned paragraph back together (with spaces) reproduces the
 * original, trimmed input. */
export function splitIntoParagraphs(text: string, maxCharsPerParagraph = 380): string[] {
  const clean = (text || "").trim();
  if (!clean) return [];
  const sentences = splitSentences(clean);
  if (sentences.length === 0) return [clean];
  const paragraphs: string[] = [];
  let current = "";
  for (const s of sentences) {
    const candidate = current ? `${current} ${s}` : s;
    if (current && candidate.length > maxCharsPerParagraph) {
      paragraphs.push(current);
      current = s;
    } else {
      current = candidate;
    }
  }
  if (current) paragraphs.push(current);
  return paragraphs;
}

// ─── Structured editorial sections (Radar editorial standard v1.0) ────────
//
// The 4 flat-prose summary fields (business_model_summary, sells_summary,
// customers_summary, moat_summary — + their _en twins) on
// company_qualitative_content are being migrated from one unstructured
// TEXT blob to an array of real sections, each with its own subtitle and
// paragraphs, per Diego's editorial-standard audit (2027-01-01): dense,
// subtitle-less blocks were flagged as the core readability problem these
// fields have, unlike moat/risks/leadership/industry which are already
// well-structured JSONB and render fine.
//
// Every row published before this migration keeps the legacy flat-string
// shape (and every draft authored before the new editorial tooling exists
// will too) — so every consumer of these 4 fields must keep handling BOTH
// shapes indefinitely, not just during a short transition. The functions
// below are that one shared, pure normalization layer: callers never
// branch on typeof themselves.

export interface QualitativeSectionSource {
  source_name?: string | null;
  source_document_date?: string | null;
  source_accessed_at?: string | null;
}

/** One real subtitled block of a structured summary field. `heading` is
 * "" (never rendered) for a section with no real subtitle — legacy
 * flat-string content normalizes to exactly one such headless section,
 * so existing rendering never changes for it. */
export interface QualitativeSection {
  heading: string;
  paragraphs: string[];
  sources?: QualitativeSectionSource[];
}

/** The two shapes a summary field can currently hold: the legacy flat
 * TEXT prose, or the new structured section array. `null`/`undefined`
 * means honestly absent (no content authored yet for that ticker), same
 * discipline as every other nullable field on this table. */
export type QualitativeSummaryValue = string | QualitativeSection[] | null | undefined;

function isRawSectionLike(value: unknown): value is { heading?: unknown; paragraphs?: unknown; sources?: unknown } {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Normalizes either shape into a uniform list of sections ready to
 * render. Legacy flat string -> exactly one headless section via the
 * existing sentence-boundary splitter above (never rewritten — same
 * real text, just grouped). New section-array shape -> passed through,
 * defensively trimmed/filtered so a malformed entry (missing
 * `paragraphs`, non-string heading) is dropped rather than crashing the
 * page — same resilience discipline as this table's other JSONB
 * validators, which reject bad entries rather than rendering them. */
export function parseQualitativeSections(value: QualitativeSummaryValue, maxCharsPerParagraph = 380): QualitativeSection[] {
  if (!value) return [];
  if (typeof value === "string") {
    const paragraphs = splitIntoParagraphs(value, maxCharsPerParagraph);
    return paragraphs.length ? [{ heading: "", paragraphs }] : [];
  }
  if (!Array.isArray(value)) return [];
  return value
    .filter(isRawSectionLike)
    .map((s) => ({
      heading: typeof s.heading === "string" ? s.heading.trim() : "",
      paragraphs: Array.isArray(s.paragraphs)
        ? s.paragraphs.filter((p): p is string => typeof p === "string").map((p) => p.trim()).filter(Boolean)
        : [],
      sources: Array.isArray(s.sources) ? (s.sources as QualitativeSectionSource[]) : undefined,
    }))
    .filter((s) => s.paragraphs.length > 0);
}

/** True when a summary field (either shape) has any real content — the
 * shape-aware replacement for the old `!!field?.trim()` check every
 * "is there anything to show" guard used before the section schema
 * existed (e.g. hasEditorialContent, TextSection). */
export function hasQualitativeSummaryValue(value: QualitativeSummaryValue): boolean {
  if (!value) return false;
  if (typeof value === "string") return value.trim().length > 0;
  return parseQualitativeSections(value).length > 0;
}

/** Flattens either shape into one plain-text block (headings dropped) —
 * for lightweight surfaces (e.g. the financial-diagnostic-failed
 * fallback card) that show the real prose without the richer
 * per-section heading treatment the main phase pages give it. Never
 * rewrites or summarizes — just joins the same real paragraphs. */
export function flattenQualitativeText(value: QualitativeSummaryValue): string {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  return parseQualitativeSections(value).flatMap((s) => s.paragraphs).join("\n\n");
}

/** Splits either shape into a short opener (the first real paragraph)
 * and the remaining detail, in the SAME shape family so the caller can
 * render `detail` with the same component used for the opener
 * (ParagraphText already accepts either shape). Legacy string uses the
 * original marker-based split some already-published
 * business_model_summary rows rely on (the point where the prose
 * switches from a plain-language opener into financial-period detail);
 * the new section shape has no such marker — its "detail" is simply
 * every real paragraph after the very first one. */
export function splitQualitativeOpener(
  value: QualitativeSummaryValue,
  marker = "Dos referencias de período"
): { opener: string; detail: QualitativeSummaryValue } {
  if (!value) return { opener: "", detail: null };
  if (typeof value === "string") {
    const idx = value.indexOf(marker);
    if (idx === -1) return { opener: value.trim(), detail: null };
    return { opener: value.slice(0, idx).trim(), detail: value.slice(idx).trim() };
  }
  const sections = parseQualitativeSections(value);
  if (sections.length === 0) return { opener: "", detail: null };
  const [firstParagraph, ...restOfFirst] = sections[0].paragraphs;
  const detailSections: QualitativeSection[] = [
    ...(restOfFirst.length ? [{ heading: sections[0].heading, paragraphs: restOfFirst, sources: sections[0].sources }] : []),
    ...sections.slice(1),
  ];
  return { opener: firstParagraph ?? "", detail: detailSections.length ? detailSections : null };
}
