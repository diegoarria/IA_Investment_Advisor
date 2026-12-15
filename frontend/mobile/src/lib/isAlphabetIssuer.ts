// Nuvos Radar Mobile — Fase 4 (parity audit, 2026-12-09): exact port of
// Web's ALPHABET_ISSUER_TICKERS/isAlphabetIssuer
// (frontend/web/src/lib/radarCompanyCatalog.ts) — the real, already-
// documented exception used to gate Alphabet's real two-sided ad-model
// business explanation (frontend/web/src/components/subvaluadas/
// EntenderNegocioPreview.tsx). Recognizes the WHOLE issuer, not one
// share class's ticker (the 2026-12-08 GOOG audit fix this mirrors) —
// never guessed, never extended beyond this one documented pair.
export const ALPHABET_ISSUER_TICKERS = new Set<string>(["GOOGL", "GOOG"]);

export function isAlphabetIssuer(ticker: string): boolean {
  return ALPHABET_ISSUER_TICKERS.has(ticker.toUpperCase());
}
