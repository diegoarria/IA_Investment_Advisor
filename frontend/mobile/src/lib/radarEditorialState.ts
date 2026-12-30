// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): PURE
// classification for the SECOND, independent fetch (qualitative-
// content) behind Resumen's leadership/industry/risk-source sections.
// Deliberately separate from radarDiagnosticState.ts — the two
// endpoints are independent per this phase's explicit requirement
// ("los dos endpoints deben funcionar independientemente"), so a
// failure here must never be conflated with, or block, the financial
// diagnostic's own state machine.
import { mapQualitativeContentToEditorial } from "./mapQualitativeContentToEditorial";
import { hasEditorialContent as hasEditorialDraftContent } from "./radarEditorialFormat";
import type { QualitativeContentDraft, LeadershipTeaserData, IndustryTeaserData } from "./types/qualitativeContent";

export type RadarEditorialState =
  | { kind: "loading" }
  // A successful read — editorial/leadership/industry are each
  // independently null when this ticker genuinely has none yet (never
  // an error, never fabricated). Callers check each field's own
  // presence, same discipline as Web's page.tsx.
  | { kind: "ready"; editorial: QualitativeContentDraft | null; leadership: LeadershipTeaserData | null; industry: IndustryTeaserData | null }
  // The read itself failed (network/5xx/etc.) — distinct from "ready
  // with nothing", since a caller may want a retry affordance only in
  // THIS case, never for a genuinely-empty ticker.
  | { kind: "unavailable" };

export interface ClassifyEditorialInput {
  loading: boolean;
  ticker: string;
  data: unknown;
  error: unknown | null;
}

// RadarEditorialOnlyFallback gap (parity fix, 2026-12-29): the
// financial-diagnostic call failing (or still being in flight) must
// never hide editorial content that resolved successfully in
// parallel — exact same principle, and same field checks, as Web's
// page.tsx `hasFallbackContent` (RadarEditorialOnlyFallback.tsx's own
// doc comment, Etapa B, 2026-11-30).
export function hasEditorialFallbackContent(state: RadarEditorialState): boolean {
  if (state.kind !== "ready") return false;
  return hasEditorialDraftContent(state.editorial) || !!state.leadership || !!state.industry;
}

export function classifyRadarEditorial(input: ClassifyEditorialInput): RadarEditorialState {
  if (input.loading) return { kind: "loading" };
  if (input.error) return { kind: "unavailable" };

  const body = (input.data ?? null) as { leadership?: unknown; industry?: unknown } | null;
  const editorial = mapQualitativeContentToEditorial(input.ticker, input.data as any);
  const leadership = (body?.leadership ?? null) as LeadershipTeaserData | null;
  const industry = (body?.industry ?? null) as IndustryTeaserData | null;
  return { kind: "ready", editorial, leadership, industry };
}
