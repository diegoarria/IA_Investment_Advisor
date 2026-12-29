"use client";

// Shell for the real production "Nuvos Radar" 7-phase journey
// (/subvaluadas/radar/[ticker]/...) — gives it the app's chrome (sidebar +
// ticker bar) and the in-journey search bar. Open to EVERYONE: Premium,
// Free, trial, guests, no tier gate. Diego, 2026-11-29: "NECESITO QUE ABRA
// AHORA PARA TODOS, PREMIUM, FREE, GUESTS, LO QUE SEA, PARA TODOS, SIN
// ERRORES, SIN BUGS, SIN FALLAS, ABRE SIEMPRE SIEMPRE SIEMPRE SI O SI." The
// only thing that ever decided whether a ticker shows this journey at all
// is useRadarJourneyQualifies (published editorial content, same for every
// visitor) — this component used to ALSO require Premium on top of that;
// that extra tier check is gone, kept only as this history note. The name
// `RadarPremiumGate` is now stale (no longer a Premium gate) but left as-is
// to avoid a mechanical rename across all 8 phase pages that import it.

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Loader2, Lock, Search } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import StockAvatar from "@/components/StockAvatar";
import PaywallModal from "@/components/PaywallModal";
import { market } from "@/lib/api";
import { resolveCompanyQuery } from "@/lib/resolveCompanyQuery";
import { isGuestUser } from "@/lib/store";
import { TabNav } from "@/components/subvaluadas/ResumenPreview";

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

  // 2026-12-08 (search-resolver audit — discovered while E2E-testing the
  // /subvaluadas search fix: THIS search bar, not that one, is what a
  // user actually types into while already inside a Radar journey, and
  // it had the exact same bug independently — a company NAME typed here
  // and submitted went straight to `/subvaluadas?ticker=<raw text>`,
  // which then round-tripped through that page's own initial-ticker
  // uppercasing (never real name resolution) and silently landed on the
  // OLD diagnostic screen instead of redirecting into the new Radar.
  // Both this bar and /subvaluadas/page.tsx's now call the SAME
  // `resolveCompanyQuery` — see its own doc comment for the exact rules.
  const goToTicker = (sym: string, name: string) => {
    suggestSeq.current++;
    setSuggestions([]);
    setSuggestLoading(false);
    setFocused(false);
    setValue("");
    const resolution = resolveCompanyQuery(sym, [{ ticker: sym, name }]);
    if (resolution.status === "resolved") {
      router.push(`/subvaluadas/radar/${encodeURIComponent(resolution.ticker)}`);
      return;
    }
    // Not one of the published 104 (or, defensively, not resolved for any
    // other reason) — unchanged fallback: the real /subvaluadas screen's
    // own backend-backed resolution handles the rest exactly as before.
    router.push(`/subvaluadas?ticker=${encodeURIComponent(sym.toUpperCase())}`);
  };

  const go = () => {
    const query = value.trim();
    if (!query) return;
    suggestSeq.current++;
    const resolution = resolveCompanyQuery(query, suggestions);
    if (resolution.status === "ambiguous") {
      // Never guess between 2+ published companies — keep the dropdown's
      // own suggestions open so the user picks explicitly.
      setFocused(true);
      return;
    }
    setSuggestions([]);
    setFocused(false);
    if (resolution.status === "resolved") {
      router.push(`/subvaluadas/radar/${encodeURIComponent(resolution.ticker)}`);
      setValue("");
      return;
    }
    // not_published / not_found — unchanged from before this fix: send
    // exactly what the user typed (never uppercased — see this
    // component's own historical doc comment above on why).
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
                  onClick={() => goToTicker(sug.ticker, sug.name)}
                  className="w-full flex items-center gap-2.5 px-3 py-2 text-left hover:bg-white/5 transition-colors"
                  style={{ borderTop: i ? "1px solid var(--border)" : "none" }}
                >
                  <StockAvatar ticker={sug.ticker} px={28} />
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

// A generic, content-free skeleton — never real numbers/text, since a
// locked ticker's own `children` may itself carry the degraded/fallback
// UI (RadarEditorialOnlyFallback, DegradedTickerCard) built from the
// Freemium gate's own minimal teaser response (ticker/name/sector/
// locked/remaining only, see radar_access_service.py). Blurring THAT
// would just blur blank/error messaging, not a convincing "there's real
// content here" preview. This mock shape is pure decoration, identical
// for every ticker, exactly so there is nothing underneath the blur that
// could ever be mistaken for (or leak) real protected data.
function RadarLockedSkeleton() {
  return (
    <div aria-hidden className="px-4 py-8 select-none" style={{ filter: "blur(6px)", opacity: 0.5 }}>
      <div className="h-7 w-48 rounded-lg mb-6" style={{ background: "var(--raised)" }} />
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 mb-6">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 rounded-2xl" style={{ background: "var(--card)", border: "1px solid var(--border)" }} />
        ))}
      </div>
      <div className="h-48 rounded-2xl mb-6" style={{ background: "var(--card)", border: "1px solid var(--border)" }} />
      <div className="space-y-2.5">
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-4 rounded" style={{ background: "var(--raised)", width: `${85 - i * 15}%` }} />
        ))}
      </div>
    </div>
  );
}

// Nuvos Radar Freemium gate (Fase 3, Diego 2026-12-29): `locked`/
// `remaining` come straight from the SAME company-diagnostic/qualitative-
// content responses each phase page already fetches (Fase 2's backend
// gate — see radar_access_service.py) — no new request, no new service.
// A locked ficha never shows its own (data-free) children as-is; it
// shows the generic blurred skeleton above plus this centered card, and
// auto-opens the existing PaywallModal 2s after mount — Diego's
// "dos segundos después de entrar a una empresa bloqueada debe abrirse
// automáticamente el paywall Premium." Reuses PaywallModal exactly as
// every other locked-feature interrupt in the app does (subvaluadas/
// page.tsx, chat, portfolio, watchlist...) — not PricingModal, which is
// the heavier /productos comparison page.
function RadarLockedOverlay({
  ticker, active, basePath, lang,
}: { ticker: string; active?: Parameters<typeof TabNav>[0]["active"]; basePath?: string; lang?: string }) {
  const { t } = useTranslation();
  const [paywallOpen, setPaywallOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setPaywallOpen(true), 2000);
    return () => clearTimeout(timer);
    // Deliberately keyed only on mount (ticker never changes without a
    // full remount of this component, since each phase is its own route)
    // — re-arming on every render would reopen the modal the instant a
    // user closes it and nothing else changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const guest = isGuestUser();

  return (
    <div className="relative">
      {/* Diego, 2026-12-29 (critical regression report): locking content
          must never remove the 7-section navigation chrome or change
          where a ticker lands — this renders the exact same TabNav every
          unlocked page shows, so a locked user can still see/open every
          phase (each independently re-checks access on its own fetch). */}
      {active && (
        <div className="px-4 pt-4">
          <TabNav active={active} ticker={ticker} basePath={basePath} lang={lang} />
        </div>
      )}
      <RadarLockedSkeleton />
      <div className="absolute inset-0 flex items-start justify-center pt-16 px-4">
        <div
          className="w-full max-w-md rounded-2xl p-6 text-center"
          style={{ background: "var(--card)", border: "1px solid var(--border)", boxShadow: "0 24px 60px -15px rgba(0,0,0,0.6)" }}
        >
          <div
            className="w-12 h-12 rounded-xl flex items-center justify-center mx-auto mb-4"
            style={{ background: "rgba(212,162,76,0.14)" }}
          >
            <Lock className="w-5 h-5" style={{ color: GOLD }} />
          </div>
          <p className="text-lg font-black mb-2" style={{ color: "var(--text)" }}>{t("subvaluadas.radarLock.title")}</p>
          <p className="text-[13px] leading-snug mb-5" style={{ color: "var(--muted)" }}>
            {t(guest ? "subvaluadas.radarLock.descGuest" : "subvaluadas.radarLock.desc")}
          </p>
          <button
            type="button"
            onClick={() => setPaywallOpen(true)}
            className="w-full rounded-xl px-5 py-2.5 text-sm font-bold"
            style={{ background: GOLD, color: "#0A0F1A" }}
          >
            {t("subvaluadas.radarLock.cta")}
          </button>
        </div>
      </div>
      <PaywallModal
        visible={paywallOpen}
        onClose={() => setPaywallOpen(false)}
        reason={t("subvaluadas.radarLock.paywallReason")}
      />
    </div>
  );
}

// Every /subvaluadas/radar/[ticker]/* page wraps its content in this gate,
// so this is also the one place that gives the whole 7-phase journey the
// app's normal chrome (sidebar + ticker bar) — without it, these pages
// render as a standalone full-screen view with no way back into the rest
// of Nuvos, since they were adapted from the dev-only /resumen-preview/
// prototype that never had this chrome. Diego, 2026-11-26.
//
// `locked`/`remaining` (Fase 3, 2026-12-29): optional, default undefined
// — every existing call site that doesn't pass them renders `children`
// exactly as it always has, zero behavior change. A caller that DOES
// pass `locked={true}` gets the blurred skeleton + paywall overlay
// instead of `children`.
export function RadarPremiumGate({
  ticker: _ticker, children, locked, remaining: _remaining, active, lang,
}: {
  ticker: string;
  children: React.ReactNode;
  locked?: boolean;
  remaining?: number;
  active?: Parameters<typeof TabNav>[0]["active"];
  lang?: string;
}) {
  const [sidebarOpen, setSidebarOpen] = useState(false);

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto">
          <div className="px-4 pt-4"><RadarTickerSearchBar /></div>
          {locked ? <RadarLockedOverlay ticker={_ticker} active={active} basePath="/subvaluadas/radar" lang={lang} /> : children}
        </div>
      </div>
    </div>
  );
}
