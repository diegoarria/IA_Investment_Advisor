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

// Pure, exported so it's unit-testable without rendering the whole page
// (see radarDirectoryChips.test.ts). No sector selected = nothing shown
// (same "pick a sector first" shape the old browse block used); no
// criteria selected = every entry in that sector, unfiltered by quality/
// valuation; both criteria selected = union, not intersection.
export function filterRadarDirectoryByChips(
  entries: RadarDirectoryEntry[],
  activeSector: string | null,
  activeCriteria: Set<RadarChipCriterion>,
): RadarDirectoryEntry[] {
  if (!activeSector) return [];
  const inSector = entries.filter((r) => r.sector === activeSector);
  if (activeCriteria.size === 0) return inSector;
  return inSector.filter((r) => {
    if (activeCriteria.has("undervalued") && r.valuation_verdict === "undervalued") return true;
    if (activeCriteria.has("highQuality") && r.score_nuvos !== null && r.score_nuvos >= RADAR_QUALITY_SCORE_THRESHOLD) return true;
    return false;
  });
}
