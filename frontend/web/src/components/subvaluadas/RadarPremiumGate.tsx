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

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Search } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { market } from "@/lib/api";
import { useSubscriptionStore, useAuthStore, hasPremiumAccess } from "@/lib/store";

const GOLD = "#D4A24C";

// Direct-entry search — jumps back to the real /subvaluadas screen, which
// already knows how to handle any ticker: redirects straight back into a
// 7-phase journey if it qualifies (Premium + published content), otherwise
// shows the normal financial-diagnostic screen. Without this, a Premium
// user inside one company's journey had no way to look at another company
// except leaving the journey first — this keeps them one search away from
// "whatever company I want" the whole time.
//
// Same type-ahead-by-name-or-ticker behavior as /subvaluadas's own search
// (page.tsx), reusing the same GET /api/market/search + 250ms debounce —
// most people know "Amazon", not "AMZN", so searching by company name must
// work exactly as well as searching by ticker. Diego, 2026-11-26: "buscar
// por el nombre de la empresa debe ser una experiencia igual que con el
// ticker." Critically, the raw query is never uppercased before either the
// suggestions fetch or a plain Enter/"Ir" submit — the backend's
// _resolve_quick_ticker only treats same-case input as a literal ticker,
// so forcing uppercase here would silently break name search the same way
// it once did on /subvaluadas (see that page's handleSearch comment).
function RadarTickerSearchBar() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [suggestions, setSuggestions] = useState<{ ticker: string; name: string }[]>([]);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [focused, setFocused] = useState(false);
  const suggestSeq = useRef(0);

  useEffect(() => {
    const q = value.trim();
    const seq = ++suggestSeq.current;
    if (!q || !focused) { setSuggestions([]); setSuggestLoading(false); return; }
    setSuggestLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await market.searchTickers(q);
        if (seq === suggestSeq.current) setSuggestions(res.data?.results ?? []);
      } catch {
        if (seq === suggestSeq.current) setSuggestions([]);
      } finally {
        if (seq === suggestSeq.current) setSuggestLoading(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [value, focused]);

  const goToTicker = (sym: string) => {
    suggestSeq.current++;
    setSuggestions([]);
    setSuggestLoading(false);
    setFocused(false);
    setValue("");
    router.push(`/subvaluadas?ticker=${encodeURIComponent(sym.toUpperCase())}`);
  };

  const go = () => {
    const query = value.trim();
    if (!query) return;
    suggestSeq.current++;
    setSuggestions([]);
    setFocused(false);
    router.push(`/subvaluadas?ticker=${encodeURIComponent(query)}`);
    setValue("");
  };

  return (
    <div className="relative z-20 w-fit">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
        className="flex items-center gap-2 rounded-full pl-3 pr-1.5 py-1.5 w-fit"
        style={{ background: "var(--raised)", border: "1px solid var(--border)" }}
      >
        <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--sub)" }} />
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 150)}
          autoComplete="off"
          placeholder="Buscar otra empresa o ticker…"
          className="text-[12.5px] bg-transparent outline-none w-44 sm:w-56"
          style={{ color: "var(--text)" }}
        />
        <button
          type="submit"
          className="text-[11px] font-bold rounded-full px-3 py-1 shrink-0"
          style={{ background: "rgba(212,162,76,0.15)", color: GOLD }}
        >
          Ir
        </button>
      </form>
      {focused && value.trim().length > 0 && (suggestions.length > 0 || suggestLoading) && (
        <div
          className="absolute left-0 right-0 top-[42px] rounded-2xl overflow-hidden border"
          style={{ background: "var(--card)", borderColor: "var(--border)", boxShadow: "0 18px 40px -10px rgba(0,0,0,0.55)" }}
        >
          {suggestions.length === 0 ? (
            <div className="py-3 flex justify-center"><Loader2 className="w-4 h-4 animate-spin" style={{ color: GOLD }} /></div>
          ) : (
            <div className="max-h-[300px] overflow-y-auto">
              {suggestions.map((sug, i) => (
                <button
                  key={sug.ticker}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => goToTicker(sug.ticker)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-white/5 transition-colors"
                  style={{ borderTop: i ? "1px solid var(--border)" : "none" }}
                >
                  <div className="flex-1 min-w-0">
                    <p className="text-[13px] font-black truncate" style={{ color: "var(--text)" }}>{sug.ticker}</p>
                    <p className="text-[11px] truncate" style={{ color: "var(--muted)" }}>{sug.name}</p>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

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
            <>
              <div className="px-4 pt-4"><RadarTickerSearchBar /></div>
              {children}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
