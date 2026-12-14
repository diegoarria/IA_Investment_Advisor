// Nuvos Radar Mobile — Fase 13 (optimización de rendimiento,
// 2026-12-14; deduplicación añadida en el fix P0 de seguridad
// multiusuario, mismo día): caché en memoria, por ticker, del
// contenido editorial (qualitative-content) — compartida entre todas
// las vistas que lo consumen (Resumen, Modelo de negocio, Industria,
// Riesgos, Liderazgo, Tesis).
//
// A diferencia de radarDiagnosticCache.ts, esta caché NO se escapa por
// identidad de usuario — confirmado en la auditoría P0 (backend/app/
// api/routes/qualitative_content.py:88-93): GET /api/qualitative-
// content/{ticker} no toma `user_id`, no tiene variante pública/
// privada, y es idéntica para cualquier usuario o visitante. Cachear
// solo por ticker sigue siendo correcto — no se introduce aislamiento
// innecesario aquí (instrucción explícita de la Fase 13 P0).
//
// Solo se cachea el estado "ready" (nunca "unavailable", para que un
// fallo transitorio no se repita como si fuera real).
import type { RadarEditorialState } from "./radarEditorialState";

const CACHE_TTL_MS = 3 * 60 * 1000;

type CacheEntry = { state: Extract<RadarEditorialState, { kind: "ready" }>; fetchedAt: number };
const _cache = new Map<string, CacheEntry>();

export function getCachedEditorial(ticker: string): RadarEditorialState | null {
  const entry = _cache.get(ticker.toUpperCase());
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= CACHE_TTL_MS) return null;
  return entry.state;
}

export function setCachedEditorial(ticker: string, state: RadarEditorialState): void {
  if (state.kind !== "ready") return;
  _cache.set(ticker.toUpperCase(), { state, fetchedAt: Date.now() });
}

/** Exposed for an explicit manual "reintentar" action, which must
 * never return a stale result. */
export function clearCachedEditorial(ticker: string): void {
  _cache.delete(ticker.toUpperCase());
}

// ── in-flight request de-duplication ────────────────────────────────
// Shared across ALL callers regardless of identity — correct here
// specifically because this content is confirmed user-independent
// (unlike radarDiagnosticCache.ts's in-flight map, which is scoped per
// identity). Two components for the same ticker share one promise;
// different tickers never do.
const _inFlight = new Map<string, Promise<RadarEditorialState>>();

export function getInFlightEditorial(ticker: string): Promise<RadarEditorialState> | null {
  return _inFlight.get(ticker.toUpperCase()) ?? null;
}

export function setInFlightEditorial(ticker: string, promise: Promise<RadarEditorialState>): void {
  const key = ticker.toUpperCase();
  _inFlight.set(key, promise);
  const cleanup = () => {
    if (_inFlight.get(key) === promise) _inFlight.delete(key);
  };
  promise.then(cleanup, cleanup);
}
