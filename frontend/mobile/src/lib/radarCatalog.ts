// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): dynamic
// published-instruments catalog, consumed from the new backend endpoint
// (GET /api/radar/published-instruments, approved Fase 1 contract)
// instead of duplicating Web's manually-maintained
// radarConfirmedPublishedTickers.ts static snapshot.
//
// Design rules (same session, Fase 2 scope):
//   - Never query Supabase directly from Mobile — this module only ever
//     calls the backend endpoint via radarCatalogApi (api.ts), which
//     already retries transient failures (getWithRetry).
//   - Short in-memory cache only (module-level variable) — deliberately
//     NOT persisted to AsyncStorage, so a stale catalog can never
//     survive an app restart silently (same reasoning Fase 1's own
//     endpoint doc comment gives for not persisting it at all).
//   - A catalog fetch failure must degrade to "the catalog is
//     temporarily unavailable", never to a fabricated/partial list and
//     never by falling back to Web's static file (which doesn't exist
//     on Mobile and must not be duplicated here either).
//   - Parsing itself lives in radarCatalogParse.ts (zero RN imports, so
//     it stays unit-testable under this project's node-env jest config)
//     — this file is the thin, untested I/O + caching layer on top.
import { radarCatalogApi } from "./api";
import { parseRadarCatalogResponse, type RadarCatalogEntry } from "./radarCatalogParse";

export type { RadarCatalogEntry };

export type RadarCatalogState =
  | { status: "loading" }
  | { status: "ready"; instruments: RadarCatalogEntry[] }
  | { status: "empty" } // real response, genuinely zero instruments
  | { status: "error"; message: string };

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes — short, in-memory only, never persisted across app restarts
let _cache: { instruments: RadarCatalogEntry[]; fetchedAt: number } | null = null;

function _isCacheFresh(): boolean {
  return !!_cache && Date.now() - _cache.fetchedAt < CACHE_TTL_MS;
}

/** Clears the in-memory cache — exposed for an explicit manual
 * "reintentar" action that should never return a stale result. */
export function clearRadarCatalogCache(): void {
  _cache = null;
}

/** Fetches the dynamic published-instruments catalog (short in-memory
 * cache, no AsyncStorage). Never throws — callers get an explicit
 * RadarCatalogState instead, so "the catalog failed" is always an
 * honest, renderable state rather than an unhandled rejection. */
export async function fetchRadarCatalog(opts: { forceRefresh?: boolean } = {}): Promise<RadarCatalogState> {
  if (!opts.forceRefresh && _isCacheFresh()) {
    return _cache!.instruments.length === 0
      ? { status: "empty" }
      : { status: "ready", instruments: _cache!.instruments };
  }
  try {
    const res: any = await radarCatalogApi.getPublishedInstruments();
    const instruments = parseRadarCatalogResponse(res?.data);
    _cache = { instruments, fetchedAt: Date.now() };
    if (instruments.length === 0) return { status: "empty" };
    return { status: "ready", instruments };
  } catch (err: any) {
    const status = err?.response?.status;
    const message =
      status !== undefined
        ? `No se pudo cargar el catálogo de Nuvos Radar (código ${status}).`
        : "No se pudo cargar el catálogo de Nuvos Radar — revisa tu conexión e inténtalo de nuevo.";
    return { status: "error", message };
  }
}
