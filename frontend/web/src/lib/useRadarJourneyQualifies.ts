"use client";

// Decides whether a ticker qualifies for the real production 7-phase
// "Nuvos Radar" journey (replacing the single financial-diagnostic screen)
// — Premium AND a published, complete qualitative-content row exists.
// Live, not a static allowlist: as more tickers get published this check
// naturally includes them with no code change (Diego's own instruction,
// 2026-11-26).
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
import { useSubscriptionStore, hasPremiumAccess } from "@/lib/store";

export function useRadarJourneyQualifies(ticker: string | null): boolean {
  const sub = useSubscriptionStore();
  const isPremium = hasPremiumAccess(sub);
  const [hasContent, setHasContent] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setHasContent(false);
    if (!ticker) return;
    qualitativeContentApi
      .get(ticker)
      .then((res) => {
        if (cancelled) return;
        const body = res.data as { business_model_summary?: string | null } | null;
        setHasContent(!!body?.business_model_summary);
      })
      .catch(() => {
        if (!cancelled) setHasContent(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ticker]);

  return isPremium && hasContent;
}
