// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): ticker/name
// resolver, porting the SEMANTICS of Web's resolveCompanyQuery.ts
// against the dynamic catalog (Fase 1's GET /api/radar/published-
// instruments) instead of a static file. Zero React Native imports —
// stays unit-testable under this project's node-env jest config.
//
// Design rules carried over unchanged from Web's resolver:
//   - Never redirect on a partial/fuzzy match.
//   - Never pick a result arbitrarily when more than one real,
//     published instrument matches equally well — "ambiguous", not a
//     guess.
//   - Never fabricate an alias/equivalence the backend doesn't already
//     provide — today `aliases` is always [] (Fase 1's own documented
//     limitation: no backend alias/name-catalog table exists yet), so
//     matching is ticker-exact or officialName-exact only. This
//     resolver does NOT duplicate Web's radarCompanyCatalog.ts alias
//     table — when the backend starts returning real aliases, they
//     flow through automatically with no change needed here.
//   - GOOG and GOOGL are two independent catalog entries (same as any
//     other pair of tickers) — sharing an issuerKey never merges them;
//     this resolver has no issuer-aware merging logic at all, by design.
import type { RadarCatalogEntry } from "./radarCatalogParse";

export type RadarResolverResult =
  | { status: "resolved"; ticker: string }
  | { status: "ambiguous"; candidates: string[] }
  | { status: "not_found" };

// Mirrors company_valuation_service.py's canonicalize_ticker_suffix /
// Web's resolveCompanyQuery.ts exactly — dot -> hyphen for a single
// trailing share-class letter (e.g. "BRK.B" -> "BRK-B").
function canonicalizeTickerSuffix(raw: string): string {
  return raw.trim().replace(/\.([A-Za-z])$/, "-$1");
}

function normalizeForComparison(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip combining diacritics
    .toLowerCase()
    .replace(/[.,'’-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Resolves a raw search query (ticker or company name) against the
 * dynamic catalog. Never performs a network call itself — the catalog
 * is always passed in, already fetched by the caller (same discipline
 * as Web's resolver: no fresh request triggered from inside this
 * function, so a caller's ENTER never has to wait on/race one). */
export function resolveRadarInstrument(rawQuery: string, catalog: RadarCatalogEntry[]): RadarResolverResult {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { status: "not_found" };

  const canonicalTicker = canonicalizeTickerSuffix(trimmed).toUpperCase();
  const normalizedQuery = normalizeForComparison(trimmed);

  const byTicker = new Map<string, RadarCatalogEntry>();
  for (const entry of catalog) byTicker.set(entry.ticker, entry);

  // Step 1 — exact ticker match against the published catalog.
  if (byTicker.has(canonicalTicker)) {
    return { status: "resolved", ticker: canonicalTicker };
  }

  // Step 2 — exact officialName/alias match, scoped to the catalog
  // itself (never a wider universe). Today `aliases` is always [] (see
  // module doc comment), so this is effectively officialName-only until
  // the backend starts populating real aliases — this code already
  // handles that case correctly without any change needed here.
  const nameMatches = new Set<string>();
  for (const entry of catalog) {
    const candidateNames = [entry.officialName, ...entry.aliases];
    if (candidateNames.some((name) => normalizeForComparison(name) === normalizedQuery)) {
      nameMatches.add(entry.ticker);
    }
  }
  if (nameMatches.size === 1) return { status: "resolved", ticker: [...nameMatches][0] };
  if (nameMatches.size > 1) return { status: "ambiguous", candidates: [...nameMatches].sort() };

  return { status: "not_found" };
}
