// Nuvos Radar Mobile — Mi tesis / Tesis de inversión (Fase 8, parity
// audit, 2026-12-09): PURE logic ported from Web's REAL production
// component ConstruirTesisPreview.tsx — the guided, one-question-at-a-
// time wizard that helps the user organize their OWN opinion, never a
// Nuvos-authored thesis. Zero React Native imports, stays unit-
// testable.
//
// Scope decision (Diego, 2026-12-09, after reviewing a real conflict
// found during inspection — ConstruirTesisPreview.tsx is ENTIRELY this
// wizard, with no separate "editorial thesis" content to extract, and
// it already calls the forbidden `radarThesisApi` in production):
// replicate the wizard's questions/navigation/dynamic options exactly,
// but NEVER call radarThesisApi, NEVER persist answers anywhere
// (memory, AsyncStorage, Supabase) — answers live only in this
// screen's own React state for the current visit and are lost on
// navigating away, with an explicit, honest "no se guarda todavía"
// message instead of Web's real (but currently broken — migration 127
// not applied to production) save flow.
import type { QualitativeMoat, QualitativeRisk } from "./types/qualitativeContent";

// Exact same clause-boundary extraction Web duplicates locally in this
// file (and Fase 6 already ported as `nextClause` for a different
// phase file) — never a fabricated short label, always a real prefix
// of the real stored text.
const CLAUSE_BOUNDARY_RE = /[:;—]|\.(?=\s+[A-ZÁÉÍÓÚÑ]|\s*$)/;
export function headlineOf(text: string): string {
  const clean = (text || "").trim();
  if (!clean) return "";
  const m = clean.match(CLAUSE_BOUNDARY_RE);
  if (!m || m.index == null) return clean;
  const h = clean.slice(0, m.index).trim();
  return h || clean;
}

export const NO_SE = "__no_se__";
export const OTRO = "__otro__";

export type Q1 = "bueno" | "dudas" | "no_convence" | typeof NO_SE | null;
export type Q4 = "razonable" | "elevado" | "no_info" | null;
export type Q6 = "corto" | "medio" | "largo" | typeof NO_SE | null;

export interface ThesisAnswers {
  q1: Q1;
  q2: string[];
  q3: string[];
  q4: Q4;
  q5: string[];
  q5Own: string;
  q6: Q6;
}

export const EMPTY_ANSWERS: ThesisAnswers = { q1: null, q2: [], q3: [], q4: null, q5: [], q5Own: "", q6: null };

export const Q2_OPTIONS = [
  { key: "ventaja", label: "Ventaja competitiva" },
  { key: "crecimiento", label: "Crecimiento" },
  { key: "rentabilidad", label: "Rentabilidad" },
  { key: "efectivo", label: "Generación de efectivo" },
  { key: OTRO, label: "Otro motivo" },
];

export const Q6_OPTIONS: { key: Q6; label: string }[] = [
  { key: "corto", label: "Menos de 3 años" },
  { key: "medio", label: "De 3 a 5 años" },
  { key: "largo", label: "Más de 5 años" },
  { key: NO_SE, label: "Todavía no lo sé" },
];

export function toggleInList(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export interface RiskOption {
  headline: string;
  category: string;
}

/** Real risk headlines usable as Q3 options — exact port of Web's
 * `riskOptions`. Never a fabricated risk; options come only from the
 * ticker's own real published risks. */
export function buildRiskOptions(risks: QualitativeRisk[]): RiskOption[] {
  return risks.map((r) => ({ headline: headlineOf(r.explanation), category: r.category }));
}

/** Real moat "weakening_factors" headlines, used as Q5 options
 * alongside risk headlines — exact port of Web's `moatConcerns`. */
export function buildMoatConcerns(moat: QualitativeMoat[]): string[] {
  return moat.map((m) => headlineOf(m.weakening_factors)).filter((h) => h.length > 0);
}

/** Up to 6 de-duplicated real options for "qué podría cambiar tu
 * opinión" (Q5) — exact port of Web's `q5Options`. */
export function buildQ5Options(riskOptions: RiskOption[], moatConcerns: string[]): string[] {
  return Array.from(new Set([...riskOptions.map((r) => r.headline), ...moatConcerns])).slice(0, 6);
}

/** Whether the user's Q3 selections touch a competencia/tecnologia_
 * disrupcion risk — exact port of Web's `concernedAboutCompetition`,
 * used only to show a real cross-link into Fase "Entender la
 * industria", never to change any data/valuation. */
export function isConcernedAboutCompetition(q3: string[], riskOptions: RiskOption[]): boolean {
  return q3.some((h) => {
    const r = riskOptions.find((o) => o.headline === h);
    return r?.category === "competencia" || r?.category === "tecnologia_disrupcion";
  });
}

export function q1Label(v: Q1): string {
  if (v === "bueno") return "Me parece un buen negocio";
  if (v === "dudas") return "Todavía tengo dudas";
  if (v === "no_convence") return "No me convence";
  if (v === NO_SE) return "No lo sé todavía";
  return "";
}
export function q4Label(v: Q4): string {
  if (v === "razonable") return "Me parece razonable";
  if (v === "elevado") return "Me parece elevado";
  if (v === "no_info") return "No tengo suficiente información";
  return "";
}
export function q6Label(v: Q6): string {
  const found = Q6_OPTIONS.find((o) => o.key === v);
  return found ? found.label : "";
}
export function listLabel(keys: string[], options: { key: string; label: string }[]): string {
  return keys.map((k) => options.find((o) => o.key === k)?.label ?? k).join(" · ");
}
