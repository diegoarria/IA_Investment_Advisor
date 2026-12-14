// Nuvos Radar Web — Fase 13 P0 fix (seguridad multiusuario,
// 2026-12-14; endurecido contra carreras, ronda 2, mismo día): caché
// en memoria del diagnóstico financiero de company-diagnostic,
// compartida entre las 8 páginas de fase para el MISMO usuario —
// nunca entre usuarios distintos, y nunca con un tier equivocado.
//
// Hallazgo real que motiva esto (confirmado en backend/app/api/routes/
// screener.py:4274-4332): company-diagnostic NO es la misma respuesta
// para todos los usuarios/visitantes del mismo ticker — `locked`
// depende del contador semanal de búsquedas DE ESE usuario/invitado
// específico, y investmentThesis/noiseVsReality/actionPlan solo
// existen (vía IA) para Premium. El propio docstring del backend dice
// "Cached per (ticker, lang, tier)".
//
// Ronda 2 (auditoría de carreras, 2026-12-14): además de la identidad,
// la clave ahora incluye el TIER capturado al momento de la petición —
// no se depende únicamente de limpiar la caché al detectar un cambio
// de tier (store.ts sigue haciendo eso también, como defensa en
// profundidad, pero un tier distinto ya produce una clave distinta por
// construcción). Y se añade un contador de GENERACIÓN: cada
// invalidación completa (logout, login, cambio de tier, quickAnalysis)
// lo incrementa; una petición que capturó una generación ANTERIOR
// nunca puede escribir en caché después de que la generación avanzó,
// sin importar cuánto tarde en resolver.
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

const CACHE_TTL_MS = 3 * 60 * 1000;

let _generation = 0;

/** The current cache generation — callers capture this ONCE at the
 * start of a load attempt (after identity/tier are known) and compare
 * it again right before writing to cache or updating UI state. */
export function currentGeneration(): number {
  return _generation;
}

/** True if `myGen` is still the current generation. */
export function isGenerationCurrent(myGen: number): boolean {
  return myGen === _generation;
}

type CacheEntry = { data: CompanyDiagnosticData; fetchedAt: number };
const _cache = new Map<string, CacheEntry>();

function cacheKey(identity: string, tier: string, ticker: string, lang: string): string {
  return `${identity}:${tier}:${ticker.toUpperCase()}:${lang}`;
}

export function getCachedCompanyDiagnostic(identity: string, tier: string, ticker: string, lang: string): CompanyDiagnosticData | null {
  const entry = _cache.get(cacheKey(identity, tier, ticker, lang));
  if (!entry) return null;
  if (Date.now() - entry.fetchedAt >= CACHE_TTL_MS) return null;
  return entry.data;
}

export function setCachedCompanyDiagnostic(identity: string, tier: string, ticker: string, lang: string, data: CompanyDiagnosticData): void {
  _cache.set(cacheKey(identity, tier, ticker, lang), { data, fetchedAt: Date.now() });
}

/** Exposed for an explicit manual "Reintentar" action, which must
 * never return a stale result. */
export function clearCachedCompanyDiagnostic(identity: string, tier: string, ticker: string, lang: string): void {
  _cache.delete(cacheKey(identity, tier, ticker, lang));
}

/** The ONE function a caller uses to commit a result — atomically
 * re-checks the generation and writes to cache only if it is still
 * current, returning whether the write actually happened. Baking the
 * check into the write itself (rather than leaving callers to
 * remember "check then write" as two separate steps) is what makes
 * this testable as real production code, not a pattern merely
 * described in a comment. */
export function commitCompanyDiagnosticIfCurrent(
  myGen: number, identity: string, tier: string, ticker: string, lang: string, data: CompanyDiagnosticData,
): boolean {
  if (myGen !== _generation) return false;
  setCachedCompanyDiagnostic(identity, tier, ticker, lang, data);
  return true;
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
export function clearAllCachedCompanyDiagnostics(): void {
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
// user's/guest's request can never resolve into another one's — or
// another tier's — state. The promise here always RESOLVES (never
// rejects) with either real data or null — see the 8 phase pages — so
// a failure can never be mistaken for a still-pending join.
const _inFlight = new Map<string, Promise<CompanyDiagnosticData | null>>();

export function getInFlightCompanyDiagnostic(identity: string, tier: string, ticker: string, lang: string): Promise<CompanyDiagnosticData | null> | null {
  return _inFlight.get(cacheKey(identity, tier, ticker, lang)) ?? null;
}

export function setInFlightCompanyDiagnostic(identity: string, tier: string, ticker: string, lang: string, promise: Promise<CompanyDiagnosticData | null>): void {
  const key = cacheKey(identity, tier, ticker, lang);
  _inFlight.set(key, promise);
  // Cleared on settle (success OR failure) — attached directly to the
  // original promise (not via .finally(), which returns a second,
  // easily-unobserved promise of its own) so nothing is left dangling.
  // The `_inFlight.get(key) === promise` check is what stops an OLD
  // request's cleanup from deleting a NEWER request's in-flight entry
  // under the same key.
  const cleanup = () => {
    if (_inFlight.get(key) === promise) _inFlight.delete(key);
  };
  promise.then(cleanup, cleanup);
}
