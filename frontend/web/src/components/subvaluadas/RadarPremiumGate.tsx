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

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { useSubscriptionStore, useAuthStore, hasPremiumAccess } from "@/lib/store";

// Every /subvaluadas/radar/[ticker]/* page wraps its content in this gate,
// so this is also the one place that gives the whole 7-phase journey the
// app's normal chrome (sidebar + ticker bar) — without it, these pages
// render as a standalone full-screen view with no way back into the rest
// of Nuvos, since they were adapted from the dev-only /resumen-preview/
// prototype that never had this chrome. Diego, 2026-11-26.
export function RadarPremiumGate({ ticker, children }: { ticker: string; children: React.ReactNode }) {
  const sub = useSubscriptionStore();
  const isPremium = hasPremiumAccess(sub);
  const authRestoring = useAuthStore((s) => s.authRestoring);
  const router = useRouter();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  useEffect(() => {
    if (authRestoring) return;
    if (!isPremium) router.replace(`/subvaluadas?ticker=${encodeURIComponent(ticker)}`);
  }, [authRestoring, isPremium, ticker, router]);

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto">
          {authRestoring || !isPremium ? (
            <div className="flex justify-center py-20">
              <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
            </div>
          ) : (
            children
          )}
        </div>
      </div>
    </div>
  );
}
