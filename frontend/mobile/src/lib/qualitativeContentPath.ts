// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): the exact
// GOOG -> GOOGL read-alias Web's own qualitativeContentApi.get already
// applies client-side (frontend/web/src/lib/api.ts) — extracted to a
// pure, testable function rather than left as an inline ternary inside
// api.ts (which imports axios/expo-secure-store and can't run under
// this project's node-env jest config). Scoped to this ONE read call
// only, same as Web — never applied to market data, pricing, or any
// other endpoint.
export function qualitativeContentTickerForFetch(ticker: string): string {
  return ticker === "GOOG" ? "GOOGL" : ticker;
}
