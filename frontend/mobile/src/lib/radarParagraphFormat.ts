// Nuvos Radar — long narrative text (business summaries, moat
// explanations, etc.) used to render as one unbroken block, which
// Diego flagged as hard to read past ~5 lines. This never rewrites or
// shortens the real text — it only finds real sentence boundaries and
// groups them into paragraphs capped at an approximate line budget, so
// a long real explanation reads as several short paragraphs instead of
// one wall of text. Pure, platform-agnostic logic — same pattern
// already used by radarRiesgosFormat.ts's nextClause (a forward regex
// scan, never a lookbehind, for broad JS-engine compatibility).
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
export function splitIntoParagraphs(text: string, maxCharsPerParagraph = 260): string[] {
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
// Exact mirror of Web's frontend/web/src/lib/radarParagraphFormat.ts — same
// shapes, same functions, same behavior. See that file's own comment for
// full context: the 4 flat-prose summary fields on
// company_qualitative_content (business_model_summary, sells_summary,
// customers_summary, moat_summary — + _en twins) are being migrated from
// one unstructured TEXT blob to an array of real sections, each with its
// own subtitle and paragraphs. Every row today (and for a while after)
// still uses the legacy flat-string shape, so every consumer must keep
// handling BOTH shapes — these functions are that one shared normalization
// layer, kept byte-for-byte equivalent to Web's.

export interface QualitativeSectionSource {
  source_name?: string | null;
  source_document_date?: string | null;
  source_accessed_at?: string | null;
}

export interface QualitativeSection {
  heading: string;
  paragraphs: string[];
  sources?: QualitativeSectionSource[];
}

export type QualitativeSummaryValue = string | QualitativeSection[] | null | undefined;

function isRawSectionLike(value: unknown): value is { heading?: unknown; paragraphs?: unknown; sources?: unknown } {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Normalizes either shape into a uniform list of sections ready to
 * render. Legacy flat string -> exactly one headless section via the
 * existing sentence-boundary splitter above. New section-array shape ->
 * passed through, defensively trimmed/filtered so a malformed entry is
 * dropped rather than crashing the screen. */
export function parseQualitativeSections(value: QualitativeSummaryValue, maxCharsPerParagraph = 260): QualitativeSection[] {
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

/** True when a summary field (either shape) has any real content. */
export function hasQualitativeSummaryValue(value: QualitativeSummaryValue): boolean {
  if (!value) return false;
  if (typeof value === "string") return value.trim().length > 0;
  return parseQualitativeSections(value).length > 0;
}

/** Flattens either shape into one plain-text block (headings dropped) —
 * for lightweight surfaces that show the real prose without the richer
 * per-section heading treatment RadarParagraphText gives the main phase
 * screens. Never rewrites or summarizes — just joins the same real
 * paragraphs. */
export function flattenQualitativeText(value: QualitativeSummaryValue): string {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  return parseQualitativeSections(value).flatMap((s) => s.paragraphs).join("\n\n");
}

/** Splits either shape into a short opener (the first real paragraph)
 * and the remaining detail, in the SAME shape family so the caller can
 * render `detail` with the same component used for the opener
 * (RadarParagraphText already accepts either shape). Legacy string uses
 * the original marker-based split; the new section shape has no such
 * marker — its "detail" is every real paragraph after the very first. */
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
