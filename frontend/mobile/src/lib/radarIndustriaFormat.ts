// Nuvos Radar Mobile — Industria (Fase 5, parity audit, 2026-12-09):
// PURE logic ported from Web's EntenderIndustriaPreview.tsx. Zero
// React Native imports, stays unit-testable.
import type {
  IndustryCompetitiveStrength,
  IndustryMarketGrowth,
  IndustryMarketShare,
} from "./types/qualitativeContent";

/** Exact port of Web's `mainRival.rival ?? mainRivalRaw.vs ?? ""` —
 * Cohorte-1 research used `rival`, Cohorte-2 (MSFT/AMZN/V/META/MELI)
 * used `vs` for the exact same real fact. Never fabricates a name when
 * neither field is present. */
export function resolveRivalName(entry: IndustryCompetitiveStrength): string {
  return entry.rival ?? entry.vs ?? "";
}

export type NormalizedGrowthFinding = {
  label: string;
  finding: string;
  figure_note: string;
};

const KNOWN_META_KEYS = new Set(["findings", "cloud", "advertising", "note", "distinction_note"]);

/** Exact port of Web's inline normalization — handles all 3 real
 * shapes real research has produced: a generic `findings[]` array, the
 * legacy GOOGL-only `cloud`/`advertising` pair, and Cohorte-2's single
 * ticker-specific category key (`payments`, `latam_ecommerce`, etc.).
 * Never fabricates a label for a category that doesn't exist — a
 * generic key's own name (underscores replaced with spaces) becomes
 * its label, never a hardcoded guess. */
export function normalizeMarketGrowthFindings(mg: IndustryMarketGrowth | undefined | null): NormalizedGrowthFinding[] {
  if (!mg) return [];
  const genericCategories = Object.entries(mg)
    .filter(([key, val]) => !KNOWN_META_KEYS.has(key) && val && typeof val === "object" && "finding" in (val as Record<string, unknown>))
    .map(([key, val]) => ({ label: key.replace(/_/g, " "), ...(val as { finding: string; figure_note: string }) }));
  if (mg.findings && mg.findings.length > 0) return mg.findings;
  const legacy: (NormalizedGrowthFinding | null)[] = [
    mg.cloud ? { label: "Mercado de nube", ...mg.cloud } : null,
    mg.advertising ? { label: "Mercado publicitario", ...mg.advertising } : null,
  ];
  return [...legacy, ...genericCategories].filter((f): f is NormalizedGrowthFinding => f != null);
}

/** Real market-share entry matching a competitors[] segment — exact
 * port of Web's `marketShare?.find((m) => m.segment === row.segment)`.
 * Never cross-matches a different segment's data. */
export function findMarketShareForSegment(
  marketShare: IndustryMarketShare[] | undefined,
  segment: string,
): IndustryMarketShare | undefined {
  return marketShare?.find((m) => m.segment === segment);
}

/** Main + second rival (competitive_strength[0]/[1]), with the rival
 * name already resolved — exact port of Web's own destructuring. Null
 * when there's no real competitive_strength entry at all. */
export function pickMainAndSecondRival(
  entries: IndustryCompetitiveStrength[] | undefined,
): { main: (IndustryCompetitiveStrength & { rival: string }) | null; second: (IndustryCompetitiveStrength & { rival: string }) | null } {
  const main = entries?.[0];
  const second = entries?.[1];
  return {
    main: main ? { ...main, rival: resolveRivalName(main) } : null,
    second: second ? { ...second, rival: resolveRivalName(second) } : null,
  };
}
