// Nuvos Radar Mobile — Fase 13 P0 fix (seguridad multiusuario,
// 2026-12-14; endurecido contra carreras, ronda 2, mismo día): caché
// en memoria del diagnóstico financiero de company-diagnostic,
// compartida entre las 8 vistas de Radar para el MISMO usuario — nunca
// entre usuarios distintos, y nunca con un tier equivocado.
//
// Hallazgo real que motiva esto (confirmado en backend/app/api/routes/
// screener.py:4274-4322): company-diagnostic NO es la misma respuesta
// para todos los usuarios del mismo ticker — `locked` depende del
// contador semanal de búsquedas DE ESE USUARIO, y
// investmentThesis/noiseVsReality/actionPlan solo existen (vía IA) para
// Premium. El propio docstring del backend dice "Cached per (ticker,
// lang, tier)".
//
// Ronda 2 (auditoría de carreras, 2026-12-14): además de la identidad,
// la clave ahora incluye el TIER capturado al momento de la petición —
// no se depende únicamente de limpiar la caché al detectar un cambio
// de tier (subscriptionStore.ts/store.ts siguen haciendo eso también,
// como defensa en profundidad, pero un tier distinto ya produce una
// clave distinta por construcción). Y se añade un contador de
// GENERACIÓN: cada invalidación completa (logout, login, cambio de
// tier, quickAnalysis) lo incrementa; una petición que capturó una
// generación ANTERIOR nunca puede escribir en caché después de que la
// generación avanzó, sin importar cuánto tarde en resolver.
import type { RadarDiagnosticState } from "./radarDiagnosticState";

const CACHE_TTL_MS = 3 * 60 * 1000;

let _generation = 0;

/** The current cache generation — callers capture this ONCE at the
 * start of a load attempt (after identity/tier are known) and compare
 * it again right before writing to cache or updating UI state. If it
 * no longer matches, an invalidation (logout/login/tier change/
 * quickAnalysis) happened while the request was in flight, and the
 * result must be discarded — never cached, never shown. */
export function currentGeneration(): number {
  return _generation;
}

/** True if `myGen` is still the current generation — callers use this
 * to decide whether a resolved request is still allowed to update UI
 * state, even when it has nothing to write to the cache itself (e.g.
 * an unresolved-identity attempt). */
export function isGenerationCurrent(myGen: number): boolean {
  return myGen === _generation;
}

/** The ONE function a caller uses to commit a result — atomically
 * re-checks the generation and writes to cache only if it is still
 * current, returning whether the write actually happened. Baking the
 * check into the write itself (rather than leaving callers to
 * remember "check then write" as two separate steps) is what makes
 * this testable as real production code, not a pattern merely
 * described in a comment: a caller cannot forget the guard, because
 * there is no code path that writes without it. */
export function commitDiagnosticIfCurrent(
  myGen: number, identity: string, tier: string, ticker: string, lang: string | undefined, state: RadarDiagnosticState,
): boolean {
  if (myGen !== _generation) return false;
  setCachedDiagnostic(identity, tier, ticker, lang, state);
  return true;
}

type CacheEntry = { state: RadarDiagnosticState; fetchedAt: number };
const _cache = new Map<string, CacheEntry>();

function cacheKey(identity: string, tier: string, ticker: string, lang: string | undefined): string {
  return `${identity}:${tier}:${ticker.toUpperCase()}:${lang ?? ""}`;
}

/** Only ever returns a cached "full"/"degraded" result — loading/error/
 * auth states are deliberately never cached, so a transient failure or
 * an in-flight load can never be replayed as if it were real data. */
export function getCachedDiagnostic(identity: string, tier: string, ticker: string, lang?: string): RadarDiagnosticState | null {
  const entry = _cache.get(cacheKey(identity, tier, ticker, lang));
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= CACHE_TTL_MS) return null;
  return entry.state;
}

export function setCachedDiagnostic(identity: string, tier: string, ticker: string, lang: string | undefined, state: RadarDiagnosticState): void {
  if (state.kind !== "full" && state.kind !== "degraded") return;
  _cache.set(cacheKey(identity, tier, ticker, lang), { state, fetchedAt: Date.now() });
}

/** Exposed for an explicit manual "reintentar" action, which must
 * never return a stale result. */
export function clearCachedDiagnostic(identity: string, tier: string, ticker: string, lang?: string): void {
  _cache.delete(cacheKey(identity, tier, ticker, lang));
}

/** Wipes EVERY cached diagnostic, for every identity/tier, and bumps
 * the generation counter — called on logout, login/account-switch, a
 * detected subscription-tier change, and whenever the weekly VI-search
 * counter may have changed (quickAnalysis/quickAnalysisPublic settling,
 * success OR failure — see api.ts's own comment on why failure counts
 * too). A full wipe is deliberately simpler, and safer, than trying to
 * track exactly which cached entries are now stale; over-invalidating
 * only costs an extra fetch, never a privacy or correctness problem.
 * The generation bump is what actually protects an already-in-flight
 * request from writing back into the cache after this point — clearing
 * the Map alone would NOT stop a request that resolves moments later
 * from simply re-populating the same (now-stale) entry. */
export function clearAllCachedDiagnostics(): void {
  _cache.clear();
  _inFlight.clear();
  _generation++;
}

// ── in-flight request de-duplication ────────────────────────────────
// Keyed identically to the cache itself — two components asking for
// the SAME identity+tier+ticker+lang while a request is already in
// flight share that one promise instead of firing a second HTTP call.
// Two DIFFERENT identities (or two different tiers for the same
// identity) never share an in-flight entry (different map key), so one
// user's request can never resolve into another user's — or another
// tier's — state. The promise here always RESOLVES (never rejects)
// with an already-classified RadarDiagnosticState — see
// useRadarDiagnostic.ts — so a failure can never be mistaken for a
// still-pending join.
const _inFlight = new Map<string, Promise<RadarDiagnosticState>>();

export function getInFlightDiagnostic(identity: string, tier: string, ticker: string, lang: string | undefined): Promise<RadarDiagnosticState> | null {
  return _inFlight.get(cacheKey(identity, tier, ticker, lang)) ?? null;
}

export function setInFlightDiagnostic(identity: string, tier: string, ticker: string, lang: string | undefined, promise: Promise<RadarDiagnosticState>): void {
  const key = cacheKey(identity, tier, ticker, lang);
  _inFlight.set(key, promise);
  // Cleared on settle (success OR failure) so a later request — a
  // retry, or just revisiting the ticker — is never blocked behind an
  // already-resolved promise, and a failed request is never treated as
  // a still-pending join. Attached directly to the original promise
  // (not via .finally(), which returns a second, easily-unobserved
  // promise of its own) so there is nothing left dangling to warn about.
  //
  // The `_inFlight.get(key) === promise` check is what stops an OLD
  // request's cleanup from deleting a NEWER request's in-flight entry
  // under the same key — by the time an old promise settles, a newer
  // call may have already overwritten this exact key with its own
  // promise; `get(key)` would then return that newer promise, not this
  // one, so the delete is skipped and the newer entry survives intact.
  const cleanup = () => {
    if (_inFlight.get(key) === promise) _inFlight.delete(key);
  };
  promise.then(cleanup, cleanup);
}
