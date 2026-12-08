// Nuvos Radar — centralized company-query resolver (2026-12-08 search
// audit). The single function ENTER and autocomplete-selection must both
// call, so they can never again disagree about which company a piece of
// text means.
//
// Root cause this closes: `subvaluadas/page.tsx`'s ENTER handler used to
// set the raw typed text as `ticker` directly, while clicking a
// suggestion set an already-resolved ticker symbol — two different code
// paths reaching the SAME `useRadarJourneyQualifies(ticker)` gate with
// very different inputs. A real company name/alias typed and submitted
// with ENTER (e.g. "Google") never matched the published-tickers set
// (which only has symbols), so it silently fell back to the OLD
// diagnostic screen even for one of the 104 published companies.
//
// Design rules (Diego, 2026-12-08):
//   - Never redirect on a partial/fuzzy match.
//   - Never pick the first result of a live search call arbitrarily.
//   - Never trigger a NEW network call from this function itself — only
//     reason over suggestions the caller already has in hand, so ENTER
//     never has to wait on, or race, a fresh request.
//   - An ambiguous or unresolved query must never silently fall through
//     to the Radar's redirect gate with a guessed ticker.
import { RADAR_CONFIRMED_PUBLISHED_TICKERS } from "./radarConfirmedPublishedTickers";
import { RADAR_COMPANY_CATALOG, findMissingCatalogEntries } from "./radarCompanyCatalog";

// Dev-only drift guard (never throws in production — a data-maintenance
// gap must never take down the whole search bar). Whoever next publishes
// ticker #105 and forgets to add it to radarCompanyCatalog.ts sees this
// immediately in their own dev console/CI, not from a user report weeks
// later — exactly the "sin mantener dos fuentes de verdad contradictorias"
// requirement.
if (process.env.NODE_ENV !== "production") {
  const missing = findMissingCatalogEntries(RADAR_CONFIRMED_PUBLISHED_TICKERS);
  if (missing.length > 0) {
    // eslint-disable-next-line no-console
    console.error(
      `[resolveCompanyQuery] ${missing.length} published ticker(s) have no radarCompanyCatalog.ts entry — ` +
        `they still resolve by their own ticker symbol, but not by name/alias: ${missing.join(", ")}`
    );
  }
}

export interface CompanySearchSuggestion {
  ticker: string;
  name: string;
}

export type CompanyResolverResult =
  | { status: "resolved"; ticker: string }
  // 2+ published companies match equally well (e.g. "Alphabet" the day
  // GOOG is ALSO published, not just GOOGL) — never guess between them.
  | { status: "ambiguous"; candidates: string[] }
  // A real, recognizable ticker/company, just not one of the 104 — must
  // never redirect to the new Radar, but is a different, more honest
  // signal than "not_found" for a caller that wants to say so.
  | { status: "not_published"; ticker: string | null }
  | { status: "not_found" };

// Mirrors backend/app/services/company_valuation_service.py's own
// canonicalize_ticker_suffix exactly (dot -> hyphen for a single trailing
// share-class letter, e.g. "BRK.B" -> "BRK-B") — this codebase's published
// set and every downstream consumer key on the hyphen form, never the dot.
function canonicalizeTickerSuffix(raw: string): string {
  return raw.trim().replace(/\.([A-Za-z])$/, "-$1");
}

// Lowercase, accent-folded, punctuation-collapsed comparison key — "so a
// user typing accents, extra spaces, or a stray apostrophe/comma still
// matches the exact same official name/alias" (audit Fase 2, point 1).
function normalizeForComparison(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // strip combining diacritics
    .toLowerCase()
    .replace(/[.,'’\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function looksLikeTickerShape(candidate: string): boolean {
  return /^[A-Z]{1,5}(-[A-Z])?$/.test(candidate);
}

export function resolveCompanyQuery(
  rawQuery: string,
  liveSuggestions: CompanySearchSuggestion[] = []
): CompanyResolverResult {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { status: "not_found" };

  const canonicalTicker = canonicalizeTickerSuffix(trimmed).toUpperCase();
  const normalizedQuery = normalizeForComparison(trimmed);

  // Step 1 — exact ticker match against the PUBLISHED set. Case, leading/
  // trailing spaces, and the dot/hyphen share-class spelling are all
  // normalized away; nothing else is. This never needs the catalog, so a
  // ticker added to the published set with no catalog entry yet still
  // resolves correctly by its own symbol.
  if (RADAR_CONFIRMED_PUBLISHED_TICKERS.has(canonicalTicker)) {
    return { status: "resolved", ticker: canonicalTicker };
  }

  // Step 2 — exact official-name / alias match, scoped to ONLY the
  // published tickers (never the full backend universe) — this is what
  // makes "Google"/"Alphabet" resolve unambiguously to GOOGL today: GOOG
  // is a real ticker but isn't published, so it was never a candidate in
  // the first place. The day GOOG is also published, both become
  // candidates and this correctly returns "ambiguous" instead of guessing.
  const nameMatches = new Set<string>();
  for (const ticker of RADAR_CONFIRMED_PUBLISHED_TICKERS) {
    const entry = RADAR_COMPANY_CATALOG[ticker];
    if (!entry) continue;
    const candidateNames = [entry.officialName, ...entry.aliases];
    if (candidateNames.some((name) => normalizeForComparison(name) === normalizedQuery)) {
      nameMatches.add(ticker);
    }
  }
  if (nameMatches.size === 1) return { status: "resolved", ticker: [...nameMatches][0] };
  if (nameMatches.size > 1) return { status: "ambiguous", candidates: [...nameMatches].sort() };

  // Step 3 — looks like a real ticker symbol (shape-wise) but isn't
  // published: a known, different signal from "we have no idea what this
  // is" — e.g. "GOOG" itself, a real company, correctly never redirected.
  if (looksLikeTickerShape(canonicalTicker)) {
    return { status: "not_published", ticker: canonicalTicker };
  }

  // Step 4 — fall back to whatever suggestions the caller already has on
  // screen (never a fresh network call triggered here). Only an EXACT
  // ticker or name match counts; multiple distinct published tickers
  // matching exactly is ambiguous, and a partial/substring match is
  // never enough to redirect automatically.
  const exactPublishedMatches = new Set<string>();
  let sawAnyExactMatchAtAll = false;
  for (const suggestion of liveSuggestions) {
    const suggestionTicker = suggestion.ticker.toUpperCase();
    const isExactMatch =
      suggestionTicker === canonicalTicker || normalizeForComparison(suggestion.name) === normalizedQuery;
    if (!isExactMatch) continue;
    sawAnyExactMatchAtAll = true;
    if (RADAR_CONFIRMED_PUBLISHED_TICKERS.has(suggestionTicker)) {
      exactPublishedMatches.add(suggestionTicker);
    }
  }
  if (exactPublishedMatches.size === 1) return { status: "resolved", ticker: [...exactPublishedMatches][0] };
  if (exactPublishedMatches.size > 1) return { status: "ambiguous", candidates: [...exactPublishedMatches].sort() };
  // An exact match exists, but for a real company that isn't published.
  if (sawAnyExactMatchAtAll) return { status: "not_published", ticker: null };

  return { status: "not_found" };
}
