// Nuvos Radar chips combinables (Fase 4, 2026-12-28) — pure types/logic
// split out of page.tsx into its own module. Next.js' page-type checker
// rejects any named export on a page.tsx file other than the handful it
// recognizes (default, metadata, generateStaticParams, ...) — this file
// is what `filterRadarDirectoryByChips` and friends moved into after that
// broke the production build (Vercel: "is not a valid Page export field").

// Two independently-toggleable quality/valuation criteria (Diego's Fase 4
// v1 scope — dividends explicitly excluded until that data is complete).
// Both selected = union (show a ticker matching EITHER); none selected =
// show every published ticker in the chosen sector, criterion-unfiltered.
export type RadarChipCriterion = "undervalued" | "highQuality";

// Mirrors radar_directory_service.py's own payload shape 1:1 — see that
// module's docstring for exactly what each null means and why.
export interface RadarDirectoryEntry {
  ticker: string;
  name: string;
  sector: string | null;
  price: number | null;
  intrinsic_value_base: number | null;
  valuation_verdict: "undervalued" | "overvalued" | "fair" | null;
  mos_pct: number | null;
  score_nuvos: number | null;
}
export interface RadarDirectoryPayload {
  results: RadarDirectoryEntry[];
}

export const RADAR_QUALITY_SCORE_THRESHOLD = 80; // mirrors radar_directory_service.py's QUALITY_SCORE_THRESHOLD

// Single source of truth for each criterion's predicate — exported so the
// Radar landing page's featured cards (Fase 5, 2026-12-29) can show real
// counts ("X oportunidades") without re-deriving this logic inline.
export function isUndervalued(entry: RadarDirectoryEntry): boolean {
  return entry.valuation_verdict === "undervalued";
}
export function isHighQuality(entry: RadarDirectoryEntry): boolean {
  return entry.score_nuvos !== null && entry.score_nuvos >= RADAR_QUALITY_SCORE_THRESHOLD;
}

// Pure, exported so it's unit-testable without rendering the whole page
// (see radarDirectoryChips.test.ts).
//
// - No sector + no criteria: nothing shown (same "pick a sector first"
//   shape the sector-chip row used before any criterion existed).
// - A sector selected: every entry in that sector, narrowed by whichever
//   criteria are active (none active = unfiltered).
// - Fase 5 (2026-12-29) extension: NO sector selected but at least one
//   criterion IS active now searches across all sectors — this is what
//   the Radar landing page's two featured cards ("Infravaloradas"/"Alta
//   calidad") need, since they're meant to surface opportunities without
//   forcing a sector pick first. This only changes behavior for a
//   previously-impossible UI state (no sector + a criterion); the plain
//   6-sector chip row never produces that combination on its own, so its
//   existing behavior (pick a sector first) is unchanged.
export function filterRadarDirectoryByChips(
  entries: RadarDirectoryEntry[],
  activeSector: string | null,
  activeCriteria: Set<RadarChipCriterion>,
): RadarDirectoryEntry[] {
  if (!activeSector) {
    if (activeCriteria.size === 0) return [];
    return entries.filter((r) => _matchesCriteria(r, activeCriteria));
  }
  const inSector = entries.filter((r) => r.sector === activeSector);
  if (activeCriteria.size === 0) return inSector;
  return inSector.filter((r) => _matchesCriteria(r, activeCriteria));
}

function _matchesCriteria(entry: RadarDirectoryEntry, activeCriteria: Set<RadarChipCriterion>): boolean {
  if (activeCriteria.has("undervalued") && isUndervalued(entry)) return true;
  if (activeCriteria.has("highQuality") && isHighQuality(entry)) return true;
  return false;
}
