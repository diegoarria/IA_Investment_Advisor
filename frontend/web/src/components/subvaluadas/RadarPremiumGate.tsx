"use client";

// Guard for the real production "Nuvos Radar" 7-phase journey
// (/subvaluadas/radar/[ticker]/...). The entry point (subvaluadas/page.tsx)
// only OFFERS this journey to qualifying Premium users with published
// editorial content — but a direct URL (typed, bookmarked, shared) must be
// stopped here too, server trust boundary aside: the backend's qualitative
// content endpoint is intentionally public (so Premium users' browsers can
// fetch it), so Premium-gating for this experience lives entirely in this
// client check, same as the rest of this screen's existing free/Premium
// gates (see subvaluadas/page.tsx's own `!isPremium` banner).
//
// Non-Premium visitors are redirected straight back to the real financial-
// diagnostic screen for the same ticker — never shown a blank/broken page,
// never silently rendered the Premium content.

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useSubscriptionStore, useAuthStore, hasPremiumAccess } from "@/lib/store";

export function RadarPremiumGate({ ticker, children }: { ticker: string; children: React.ReactNode }) {
  const sub = useSubscriptionStore();
  const isPremium = hasPremiumAccess(sub);
  const authRestoring = useAuthStore((s) => s.authRestoring);
  const router = useRouter();

  useEffect(() => {
    if (authRestoring) return;
    if (!isPremium) router.replace(`/subvaluadas?ticker=${encodeURIComponent(ticker)}`);
  }, [authRestoring, isPremium, ticker, router]);

  if (authRestoring || !isPremium) {
    return (
      <div className="flex justify-center py-20" style={{ background: "var(--bg)" }}>
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
      </div>
    );
  }

  return <>{children}</>;
}
