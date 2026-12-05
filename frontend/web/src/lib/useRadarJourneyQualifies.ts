"use client";

// Decides whether a ticker qualifies for the real production 7-phase
// "Nuvos Radar" journey (replacing the single financial-diagnostic screen)
// — a published, complete qualitative-content row exists. Live, not a
// static allowlist: as more tickers get published this check naturally
// includes them with no code change (Diego's own instruction, 2026-11-26).
//
// Open to EVERYONE — Premium, Free, trial, guests — with no tier gate at
// all. Diego, 2026-11-29: "NECESITO QUE ABRA AHORA PARA TODOS, PREMIUM,
// FREE, GUESTS, LO QUE SEA, PARA TODOS, SIN ERRORES, SIN BUGS... ABRE
// SIEMPRE SIEMPRE SIEMPRE SI O SI." The qualitative-content endpoint this
// hook calls was already public (see RadarPremiumGate's own history), so
// there was never a server-side reason for a tier gate here — it was a
// deliberate client choice for a controlled launch, now explicitly lifted.
//
// "Complete" here means the one field every phase actually depends on to
// render anything meaningful — business_model_summary. moat/risks/
// leadership/industry are allowed to be individually empty (a ticker can
// legitimately have editorial content but no leadership research yet; each
// phase component already renders an honest "not researched yet" state for
// that, same discipline as everywhere else in this codebase) — but a row
// with no business_model_summary at all isn't a real Fase 1, so it doesn't
// qualify for the replacement experience; that ticker keeps showing the
// current diagnostic-only screen instead.

import { useEffect, useState } from "react";
import { qualitativeContentApi } from "@/lib/api";
import { isConfirmedPublishedTicker } from "@/lib/radarConfirmedPublishedTickers";

export interface RadarJourneyQualification {
  // Content-only qualification result — see the module doc comment above.
  qualifies: boolean;
  // Diego, 2026-12-02: "SIEMPRE SIEMPRE SIEMPRE" the new journey for any
  // ticker that qualifies — not just eventually, via a client-side redirect
  // racing a synchronous stale-cache paint of the OLD screen. `checked`
  // lets a caller (subvaluadas/page.tsx) hold off rendering ANYTHING from
  // the old diagnostic screen until this settles, so a qualifying ticker's
  // old screen never paints even for a single frame. False only for the
  // brief window before the first response (success OR failure) arrives.
  checked: boolean;
  // 2026-12-03 P0 audit (Diego: "las 64 empresas SIEMPRE resuelven a la
  // versión nueva... ningún fallo de API puede recuperar la versión
  // antigua"). The public qualitative-content endpoint represents "this
  // ticker genuinely has no content" as a 200 with a null body (handled in
  // the .then() branch below) — it is NEVER a thrown error. So every
  // rejection reaching .catch() (even after getWithRetry's own 4 attempts)
  // is, by construction, an indeterminate failure, not a confirmed "this
  // ticker doesn't qualify". The old code treated that failure exactly
  // like a confirmed non-qualification, silently sending a real
  // Radar-eligible ticker back to the OLD single-diagnostic screen during
  // any sufficiently long qualitative-content outage — precisely the
  // "fallback recovers the old version" failure mode this audit exists to
  // close. `indeterminate` lets the caller show an honest "couldn't
  // confirm, retry" state instead of ever falling back to the old screen.
  indeterminate: boolean;
}

export function useRadarJourneyQualifies(ticker: string | null): RadarJourneyQualification {
  // 2026-12-05 incident (see radarConfirmedPublishedTickers.ts's own doc
  // comment for the full story): a live backend hiccup made the content-
  // check below answer "no content" for literally every ticker, including
  // all 104 real, published ones — a 200+null response, never an error,
  // so none of getWithRetry's or this hook's own retry logic ever
  // triggered. A ticker on this static, independently-maintained snapshot
  // is guaranteed to qualify, full stop, with no live call at all — it
  // can never again be sent back to the old screen by any failure mode of
  // the network call below, however it fails. A ticker published more
  // recently than the snapshot still falls through to the live check
  // exactly as before.
  const [state, setState] = useState<RadarJourneyQualification>(() =>
    isConfirmedPublishedTicker(ticker)
      ? { qualifies: true, checked: true, indeterminate: false }
      : { qualifies: false, checked: false, indeterminate: false }
  );

  useEffect(() => {
    if (isConfirmedPublishedTicker(ticker)) {
      setState({ qualifies: true, checked: true, indeterminate: false });
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setState({ qualifies: false, checked: false, indeterminate: false });
    if (!ticker) {
      setState({ qualifies: false, checked: true, indeterminate: false });
      return;
    }

    // 2026-12-03 P0 audit: beyond getWithRetry's own 4 attempts inside a
    // single call, this keeps retrying in the background every 8s while
    // indeterminate — an outage long enough to exhaust those 4 attempts
    // should still self-heal into the real answer once the endpoint
    // recovers, rather than leaving this ticker stuck on "indeterminate"
    // (and the caller's honest retry state) for the rest of the visit.
    const attempt = () => {
      qualitativeContentApi
        .get(ticker)
        .then((res) => {
          if (cancelled) return;
          const body = res.data as { business_model_summary?: string | null } | null;
          setState({ qualifies: !!body?.business_model_summary, checked: true, indeterminate: false });
        })
        .catch(() => {
          if (cancelled) return;
          setState({ qualifies: false, checked: true, indeterminate: true });
          retryTimer = setTimeout(attempt, 8000);
        });
    };
    attempt();

    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [ticker]);

  return state;
}
