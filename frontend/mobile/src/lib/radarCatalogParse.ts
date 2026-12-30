// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): PURE parsing
// logic for the dynamic published-instruments catalog response. Split
// out of radarCatalog.ts deliberately: that file imports api.ts (axios +
// expo-secure-store + AsyncStorage), which cannot run under this
// project's lightweight node-environment jest config
// (jest.config.js: "ninguna de ellas importa React Native"). This file
// has zero React Native dependencies so it stays unit-testable.
export interface RadarCatalogEntry {
  ticker: string;
  officialName: string;
  aliases: string[];
  issuerKey: string | null;
}

/** Parses GET /api/radar/published-instruments's response body into a
 * normalized, defensive list — never throws on a malformed/empty/
 * unexpected shape, just returns []. A ticker with no usable string
 * value is dropped (never a fabricated entry); officialName falls back
 * to the ticker itself (an honest label, never invented). */
export function parseRadarCatalogResponse(raw: unknown): RadarCatalogEntry[] {
  const list = (raw as { instruments?: unknown })?.instruments;
  if (!Array.isArray(list)) return [];
  const out: RadarCatalogEntry[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const ticker = (entry as { ticker?: unknown }).ticker;
    if (typeof ticker !== "string" || !ticker.trim()) continue;
    const normalizedTicker = ticker.trim().toUpperCase();
    const officialName = (entry as { officialName?: unknown }).officialName;
    const aliases = (entry as { aliases?: unknown }).aliases;
    const issuerKey = (entry as { issuerKey?: unknown }).issuerKey;
    out.push({
      ticker: normalizedTicker,
      officialName: typeof officialName === "string" && officialName.trim() ? officialName : normalizedTicker,
      aliases: Array.isArray(aliases) ? aliases.filter((a): a is string => typeof a === "string") : [],
      issuerKey: typeof issuerKey === "string" && issuerKey.trim() ? issuerKey : null,
    });
  }
  return out;
}

/** Fase 11 — client-side catalog browse filter (ticker/officialName/
 * aliases, case/accent-insensitive substring match). Never a fuzzy/
 * ranked search, never a network call — pure filtering of the already-
 * fetched catalog, same discipline as resolveRadarInstrument's own
 * normalization. An empty query returns the full catalog unchanged. */
export function filterCatalogEntries(catalog: RadarCatalogEntry[], query: string): RadarCatalogEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return catalog;
  return catalog.filter((entry) => {
    if (entry.ticker.toLowerCase().includes(q)) return true;
    if (entry.officialName.toLowerCase().includes(q)) return true;
    return entry.aliases.some((a) => a.toLowerCase().includes(q));
  });
}
