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
