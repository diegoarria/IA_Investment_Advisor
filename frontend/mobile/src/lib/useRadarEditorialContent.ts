// Nuvos Radar Mobile — Fase 3B (parity audit, 2026-12-09): the real
// React Native hook behind Resumen's leadership/industry/risk-source
// sections. Deliberately independent of useRadarDiagnostic.ts — its
// own fetch, its own state, its own retry — so a failure here can
// never block or crash the financial content, and vice versa (this
// phase's explicit requirement). Not unit-tested itself (same split as
// useRadarDiagnostic.ts); its decision logic IS tested, via
// classifyRadarEditorial.
//
// Fase 13 (perf) added a per-ticker cache; the P0 security fix (same
// day) added in-flight de-duplication — this content is confirmed
// user-independent (see radarEditorialCache.ts's own docstring), so,
// unlike the diagnostic cache, no per-identity scoping is needed here.
import { useCallback, useEffect, useRef, useState } from "react";
import { qualitativeContentApi } from "./api";
import { classifyRadarEditorial, type RadarEditorialState } from "./radarEditorialState";
import {
  getCachedEditorial,
  setCachedEditorial,
  clearCachedEditorial,
  getInFlightEditorial,
  setInFlightEditorial,
} from "./radarEditorialCache";

export function useRadarEditorialContent(ticker: string) {
  const [state, setState] = useState<RadarEditorialState>(
    () => (ticker && getCachedEditorial(ticker)) || { kind: "loading" },
  );
  const seq = useRef(0);

  const load = useCallback((opts: { forceRefresh?: boolean } = {}) => {
    if (!ticker) return;
    const mySeq = ++seq.current;

    if (opts.forceRefresh) {
      clearCachedEditorial(ticker);
    } else {
      const cached = getCachedEditorial(ticker);
      if (cached) {
        setState(cached);
        return;
      }
    }

    setState({ kind: "loading" });

    let promise = opts.forceRefresh ? null : getInFlightEditorial(ticker);
    const isJoiner = !!promise;
    if (!promise) {
      promise = qualitativeContentApi
        .get(ticker)
        .then((res: any) => classifyRadarEditorial({ loading: false, ticker, data: res?.data ?? null, error: null }))
        .catch((err: any) => classifyRadarEditorial({ loading: false, ticker, data: null, error: err }));
      setInFlightEditorial(ticker, promise);
    }

    promise.then((result) => {
      if (mySeq !== seq.current) return;
      if (!isJoiner) setCachedEditorial(ticker, result);
      setState(result);
    });
  }, [ticker]);

  useEffect(() => {
    load();
  }, [load]);

  const retry = useCallback(() => load({ forceRefresh: true }), [load]);
  return { state, retry };
}
