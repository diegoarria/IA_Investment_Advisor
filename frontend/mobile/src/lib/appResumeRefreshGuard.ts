// P0 audit (2026-12-09): pure decision logic for "should this screen
// silently refresh when the app returns from background to active" —
// extracted so it's testable under this project's existing jest setup
// (pure functions in src/lib only, no React Native component rendering —
// see jest.config.js). Out-of-order protection for the response itself is
// a separate, already-tested concern (requestGuard.ts); this function only
// decides whether a new request should be ISSUED at all.
export function shouldSilentlyRefresh(params: {
  lastFetchedAt: number;
  now: number;
  staleMs: number;
  inFlight: boolean;
}): boolean {
  if (params.inFlight) return false; // never a duplicate concurrent request
  return params.now - params.lastFetchedAt >= params.staleMs;
}
