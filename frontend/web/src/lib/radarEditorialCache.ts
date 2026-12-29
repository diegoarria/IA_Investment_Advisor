// Nuvos Radar Web — Fase 13 (optimización de rendimiento, 2026-12-14):
// caché en memoria, por ticker, de la respuesta cruda de
// qualitative-content — compartida entre las 6 páginas de fase que la
// consumen (Resumen, Modelo de negocio, Industria, Riesgos, Liderazgo,
// Tesis; Finanzas y Valuación no la necesitan, igual que en Mobile).
//
// Se cachea la respuesta CRUDA (`res.data`), no una forma derivada —
// cada página sigue haciendo su propio mapeo (mapQualitativeContentToEditorial,
// o leer body.leadership/body.industry directamente) exactamente como
// antes; esto solo evita repetir la llamada de red en sí.
const CACHE_TTL_MS = 3 * 60 * 1000;

type CacheEntry = { data: unknown; fetchedAt: number };
const _cache = new Map<string, CacheEntry>();

export function getCachedQualitativeContent(ticker: string): unknown | null {
  const entry = _cache.get(ticker.toUpperCase());
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= CACHE_TTL_MS) return null;
  return entry.data;
}

export function setCachedQualitativeContent(ticker: string, data: unknown): void {
  _cache.set(ticker.toUpperCase(), { data, fetchedAt: Date.now() });
}

/** Exposed for an explicit manual "Reintentar" action, which must
 * never return a stale result.
 *
 * Diego, 2026-12-29 (reliability/architecture report): also drops this
 * ticker's in-flight entry, not just its cache — a request that never
 * settles (a genuinely stuck network call, not just a slow one) used to
 * leave its promise registered here forever, since nothing ever resolves
 * it to trigger the normal on-settle cleanup below. Every later page/
 * retry for that SAME ticker would silently join that same dead promise
 * instead of firing a new request — "Reintentar" is the one action that
 * must always actually retry, never get stuck rejoining a call that will
 * never come back. */
export function clearCachedQualitativeContent(ticker: string): void {
  _cache.delete(ticker.toUpperCase());
  _inFlight.delete(ticker.toUpperCase());
}

// ── in-flight request de-duplication (Fase 13 P0, 2026-12-14) ─────────
// Shared across ALL callers regardless of identity — correct here
// specifically because this content is confirmed user-independent
// (unlike radarDiagnosticCache.ts's in-flight map, which IS scoped per
// identity). Two components for the same ticker share one promise;
// different tickers never do.
const _inFlight = new Map<string, Promise<unknown>>();

export function getInFlightQualitativeContent(ticker: string): Promise<unknown> | null {
  return _inFlight.get(ticker.toUpperCase()) ?? null;
}

export function setInFlightQualitativeContent(ticker: string, promise: Promise<unknown>): void {
  const key = ticker.toUpperCase();
  _inFlight.set(key, promise);
  const cleanup = () => {
    if (_inFlight.get(key) === promise) _inFlight.delete(key);
  };
  promise.then(cleanup, cleanup);
}
