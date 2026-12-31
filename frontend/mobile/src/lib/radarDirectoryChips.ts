// Nuvos Radar Mobile — search/filter screen parity fix (2026-12-29).
// Exact port of Web's frontend/web/src/app/subvaluadas/radarDirectoryChips.ts
// — same real backend payload shape (radar_directory_service.py), same
// predicates/filter logic, never re-derived. Pure, zero React Native
// imports — stays unit-testable.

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
// featured cards can show real counts ("X oportunidades") without
// re-deriving this logic inline.
export function isUndervalued(entry: RadarDirectoryEntry): boolean {
  return entry.valuation_verdict === "undervalued";
}
export function isHighQuality(entry: RadarDirectoryEntry): boolean {
  return entry.score_nuvos !== null && entry.score_nuvos >= RADAR_QUALITY_SCORE_THRESHOLD;
}

// - No sector + no criteria: nothing shown (same "pick a sector first"
//   shape the sector-chip row used before any criterion existed).
// - A sector selected: every entry in that sector, narrowed by whichever
//   criteria are active (none active = unfiltered).
// - No sector selected but at least one criterion IS active: searches
//   across all sectors — what the 2 featured cards ("Infravaloradas"/
//   "Alta calidad") need, since they're meant to surface opportunities
//   without forcing a sector pick first.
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

// Same deterministic selection as Web's RadarExploreGrid.tsx — never
// random, never fabricated: tickers with a confirmed Score Nuvos first
// (highest score first), then alphabetical for the rest, capped at a
// fixed count.
export const RADAR_EXPLORE_COUNT = 9;

export function pickRadarExploreEntries(entries: RadarDirectoryEntry[], count = RADAR_EXPLORE_COUNT): RadarDirectoryEntry[] {
  const scored = entries.filter((e) => e.score_nuvos !== null).sort((a, b) => (b.score_nuvos as number) - (a.score_nuvos as number));
  const rest = entries.filter((e) => e.score_nuvos === null).sort((a, b) => a.ticker.localeCompare(b.ticker));
  return [...scored, ...rest].slice(0, count);
}

// Same 6-sector list as Web's RadarIndustryCards.tsx (RADAR_CHIP_SECTORS)
// — never invented, must match radar_directory_service.py's real sector
// values exactly.
export const RADAR_CHIP_SECTORS: readonly { value: string; labelKey: string }[] = [
  { value: "Energy", labelKey: "energy" },
  { value: "Technology", labelKey: "technology" },
  { value: "Healthcare", labelKey: "healthcare" },
  { value: "Utilities", labelKey: "utilities" },
  { value: "Industrials", labelKey: "industrials" },
  { value: "Materials", labelKey: "materials" },
];

export function countBySector(entries: RadarDirectoryEntry[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const e of entries) {
    if (!e.sector) continue;
    counts[e.sector] = (counts[e.sector] ?? 0) + 1;
  }
  return counts;
}

// Spotlight carousel (Radar landing screen, 2026-12-30) — the real
// margin-of-safety leaders, never random/rotating/personalized. Same
// discipline as pickRadarExploreEntries: deterministic, honest, and the
// section is omitted entirely rather than padded with entries that
// don't meet the bar (see RADAR_SPOTLIGHT_MIN_RESULTS below).
export const RADAR_SPOTLIGHT_COUNT = 6;
export const RADAR_SPOTLIGHT_MIN_RESULTS = 3;

export function pickRadarSpotlightEntries(entries: RadarDirectoryEntry[], count = RADAR_SPOTLIGHT_COUNT): RadarDirectoryEntry[] {
  const eligible = entries
    .filter((e) => isUndervalued(e) && e.score_nuvos !== null && e.mos_pct !== null)
    .sort((a, b) => (b.mos_pct as number) - (a.mos_pct as number));
  if (eligible.length < RADAR_SPOTLIGHT_MIN_RESULTS) return [];
  return eligible.slice(0, count);
}
