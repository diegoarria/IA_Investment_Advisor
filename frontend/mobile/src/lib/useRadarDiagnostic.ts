// Nuvos Radar Mobile — Fase 2 (parity audit, 2026-12-09): the real
// React Native hook behind each of the 8 phase screens' data fetch.
// Deliberately thin — all the actual classification logic lives in the
// tested, RN-free radarDiagnosticState.ts; this hook is just the I/O +
// lifecycle wiring on top, same split as radarCatalog.ts/
// radarCatalogParse.ts. Not unit-tested (this project's jest config is
// node-env, pure-functions-only — see jest.config.js's own comment);
// its decision logic IS tested, via classifyRadarDiagnostic.
//
// Reuses the EXISTING company-diagnostic endpoint/contract — same one
// Web's 8 phase pages and Mobile's old 4-pillar screen already call.
// No new backend endpoint, no calculation change.
//
// Fase 13 P0 fix (seguridad multiusuario, 2026-12-14; endurecido
// contra carreras, ronda 2, mismo día): the cache this hook reads/
// writes is scoped by the real user identity AND the current
// subscription tier (company-diagnostic varies by both), resolved at
// the START of each load attempt and used consistently for that whole
// attempt. A generation counter (radarDiagnosticCache.ts's
// currentGeneration()) is captured right after identity/tier resolve
// and re-checked before ANY cache write or setState — if a logout,
// login, tier change, or quickAnalysis call invalidated the cache
// while this request was in flight, its result is discarded entirely:
// never cached, never shown, no matter how late it arrives. An
// identity that fails to resolve (SecureStore read error — see
// radarCacheIdentity.ts) is treated as "unknown", never as "guest":
// that one attempt skips the cache and in-flight de-dup altogether
// rather than risk caching a personalized response under the shared
// guest bucket.
import { useCallback, useEffect, useRef, useState } from "react";
import { screenerWeeklyApi } from "./api";
import { classifyRadarDiagnostic, type RadarDiagnosticState } from "./radarDiagnosticState";
import {
  getCachedDiagnostic,
  clearCachedDiagnostic,
  getInFlightDiagnostic,
  setInFlightDiagnostic,
  currentGeneration,
  commitDiagnosticIfCurrent,
  isGenerationCurrent,
} from "./radarDiagnosticCache";
import { currentCacheIdentity } from "./radarCacheIdentity";
import { useSubscriptionStore } from "./subscriptionStore";

function fetchAndClassify(ticker: string, lang: string | undefined): Promise<RadarDiagnosticState> {
  return screenerWeeklyApi
    .companyDiagnostic(ticker, lang)
    .then((res: any) => classifyRadarDiagnostic({ loading: false, data: res?.data ?? null, error: null }))
    .catch((err: any) => {
      const status = err?.response?.status;
      return classifyRadarDiagnostic({ loading: false, data: null, error: { status } });
    });
}

export function useRadarDiagnostic(ticker: string, lang?: string) {
  const [state, setState] = useState<RadarDiagnosticState>({ kind: "loading" });
  // Monotonic request sequence — a slow in-flight request for a PREVIOUS
  // ticker (user navigated away fast) must never overwrite the state of
  // whatever ticker the screen is showing now. Same discipline as
  // index.tsx's own suggestSeq pattern elsewhere in this codebase.
  const seq = useRef(0);
  // P0 root-cause regression, 2026-12-16 (same bug class confirmed live on
  // Web's 8 phase pages): a stale generation means the result is real and
  // correct but arrived after this identity/tier's cache was invalidated —
  // discarding it is right (never show/cache data from an invalidated
  // session), but just returning used to leave `state` stuck at `loading`
  // forever, since nothing else would ever call setState again. The cache
  // for the new generation is empty either way, so a fresh attempt is safe
  // — retry once automatically (capped, so a pathological repeated-
  // invalidation storm degrades to a normal retryable error instead of
  // looping forever).
  const staleGenRetryScope = useRef<string>("");
  const staleGenRetryCount = useRef(0);

  const load = useCallback((opts: { forceRefresh?: boolean } = {}) => {
    if (!ticker) return;
    const staleGenScope = `${ticker}:${lang ?? ""}`;
    if (staleGenRetryScope.current !== staleGenScope) {
      staleGenRetryScope.current = staleGenScope;
      staleGenRetryCount.current = 0;
    }
    const mySeq = ++seq.current;

    (async () => {
      const identity = await currentCacheIdentity();
      if (mySeq !== seq.current) return; // ticker/lang changed while awaiting identity

      if (identity === null) {
        // Unresolved identity (SecureStore read failed) — never read or
        // write the cache for this attempt; just fetch fresh and show
        // it, same as if there were no cache at all. Trying to guess an
        // identity here (e.g. defaulting to "guest") risks caching a
        // personalized response under the wrong bucket.
        setState({ kind: "loading" });
        const result = await fetchAndClassify(ticker, lang);
        if (mySeq !== seq.current) return;
        setState(result);
        return;
      }

      const tier = useSubscriptionStore.getState().tier;
      // Captured AFTER identity/tier resolve, BEFORE the cache lookup —
      // this is the generation an invalidation must advance PAST for
      // this attempt's eventual result to be discarded.
      const myGen = currentGeneration();

      if (opts.forceRefresh) {
        clearCachedDiagnostic(identity, tier, ticker, lang);
      } else {
        const cached = getCachedDiagnostic(identity, tier, ticker, lang);
        if (cached) {
          setState(cached);
          return;
        }
      }

      setState({ kind: "loading" });

      // A forced refresh never joins a stale in-flight promise — it
      // always starts its own fresh request, per the explicit "un
      // error debe permitir un nuevo intento" requirement.
      let promise = opts.forceRefresh ? null : getInFlightDiagnostic(identity, tier, ticker, lang);
      const isJoiner = !!promise;
      if (!promise) {
        promise = fetchAndClassify(ticker, lang);
        setInFlightDiagnostic(identity, tier, ticker, lang, promise);
      }

      const result = await promise;
      if (mySeq !== seq.current) return;
      // The core race guard: if ANY invalidation (logout, login, tier
      // change, quickAnalysis settling) happened while this request was
      // in flight, the generation has moved on — this result belongs to
      // a session that no longer exists from the cache's point of view,
      // so it must never be cached AND must never update the screen,
      // regardless of how "correct" it looks in isolation.
      // commitDiagnosticIfCurrent is the ONE write path — a joiner
      // doesn't call it (the initiator already will), but still needs
      // its own generation check before touching setState.
      const staleGeneration = !isJoiner
        ? !commitDiagnosticIfCurrent(myGen, identity, tier, ticker, lang, result)
        : !isGenerationCurrent(myGen);
      if (staleGeneration) {
        if (staleGenRetryCount.current < 2) {
          staleGenRetryCount.current += 1;
          load({ forceRefresh: false });
        } else {
          setState({ kind: "network_error", retryable: true });
        }
        return;
      }
      setState(result);
    })();
  }, [ticker, lang]);

  useEffect(() => {
    load();
  }, [load]);

  const retry = useCallback(() => load({ forceRefresh: true }), [load]);
  return { state, retry };
}
