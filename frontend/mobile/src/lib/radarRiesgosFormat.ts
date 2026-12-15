// Nuvos Radar Mobile — Riesgos a vigilar (Fase 6, parity audit,
// 2026-12-09): PURE logic ported from Web's REAL production component
// VigilarRiesgosPreview.tsx (NOT RiesgosPreview.tsx — that one is
// dev-only/orphaned, confirmed in the Fase-0 parity audit and
// explicitly excluded by this phase's own instruction). Zero React
// Native imports, stays unit-testable.
//
// The materiality ranking (fact_type then confidence) is NOT
// duplicated here — it's the exact same real rule already ported in
// radarEditorialFormat.ts's risksForSummary (used by Resumen's own
// teaser), reused as-is so both screens show the same top risks in the
// same order, never two different orderings of the same real data.

// Clause boundary: ":", ";", "—", or a period that really closes a
// sentence (followed by whitespace+uppercase or end of text) — never a
// period inside an abbreviation like "EE.UU.". Exact port of Web's
// CLAUSE_BOUNDARY_RE/nextClause — real risk text is often one long
// compound sentence with internal ";"/"—" not followed by a capital
// letter, so clause-only splitting (not just sentence splitting) is
// needed to produce a short headline.
const CLAUSE_BOUNDARY_RE = /[:;—]|\.(?=\s+[A-ZÁÉÍÓÚÑ]|\s*$)/;

export function nextClause(text: string): { clause: string; rest: string } | null {
  const m = text.match(CLAUSE_BOUNDARY_RE);
  if (!m || m.index == null) return null;
  const clause = text.slice(0, m.index).trim();
  if (!clause) return null;
  return { clause, rest: text.slice(m.index + m[0].length).trim() };
}

/** Splits a risk's real `explanation` into a short headline (always
 * shown), an optional one-clause summary (shown only when short enough
 * — SHORT=170), and whatever real text remains as `detail` (shown only
 * inside the expand). Exact port of Web's splitExplanation — a
 * TRANSFORMATION of the real stored sentence, never invented text, and
 * never a risk hidden just because it doesn't split cleanly (falls
 * back to the whole clean text as the headline). */
export function splitExplanation(text: string): { headline: string; summary: string | null; detail: string | null } {
  const clean = (text || "").trim();
  if (!clean) return { headline: "", summary: null, detail: null };
  const first = nextClause(clean);
  if (!first) return { headline: clean, summary: null, detail: null };
  const SHORT = 170;
  const second = first.rest ? nextClause(first.rest) : null;
  if (second && second.clause.length <= SHORT) {
    return { headline: first.clause, summary: second.clause, detail: second.rest || null };
  }
  return { headline: first.clause, summary: null, detail: first.rest || null };
}
