"use client";

// Nuvos ETF Explorer — Fase 2B redesign.
//
// Fase 8C: free for every authenticated user, no admin gate left on the
// backend. Reuses the full Nuvos visual system: AppSidebar (real in-app
// navigation, not a standalone screen anymore), GlowCard/radarUi, and the
// EtfCard/useEnrichedCards for progressive, capped-at-6-per-request
// enrichment — no mass FMP calls across the 7,463-ETF universe.

import { useEffect, useRef, useState, type ComponentType, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Search, Loader2, AlertTriangle, ChevronRight, ChevronLeft, ShieldCheck, Cpu, HeartPulse, Globe2, Landmark, ShoppingCart, Scale, Beaker, Wallet, TrendingUp, PieChart } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { GlowCard, Eyebrow, IconSquare } from "@/components/subvaluadas/radarUi";
// Fase 7.2 (Diego, captura real): verde de marca de la plataforma, no
// el dorado de Radar. Hex literal (no `var(--accent-l)`) porque esta
// página concatena un sufijo de alfa (`${GOLD}55`).
const GOLD = "#00e887";
import { EtfCard, EtfCardSkeleton } from "@/components/etf/EtfCard";
import { useEnrichedCards } from "@/components/etf/useEnrichedCards";
import { etfApi } from "@/lib/api";
import { captureFirstEtfViewed, saveOnboardingGoal } from "@/lib/onboardingAnalytics";
import { useAuthStore } from "@/lib/store";

type SearchResult = { symbol: string; name: string };
type Category = { key: string; label: string; etfs: { ticker: string; label: string }[] };

const DEBOUNCE_MS = 350;
const SEARCH_PAGE_SIZE = 30;
const DISCOVERY_TICKERS = ["VOO", "QQQ", "VXUS"];

const CATEGORY_ICON: Record<string, ComponentType<{ className?: string; style?: CSSProperties }>> = {
  mercado_amplio: ShieldCheck,
  tecnologia: Cpu,
  salud: HeartPulse,
  mercados_internacionales: Globe2,
  financiero_y_energia: Landmark,
  consumo_e_industria: ShoppingCart,
};

function LoadMoreRow({ hasMore, loading, onClick, label, loadingLabel }: { hasMore: boolean; loading: boolean; onClick: () => void; label: string; loadingLabel: string }) {
  if (!hasMore) return null;
  return (
    <button
      onClick={onClick}
      disabled={loading}
      className="w-full rounded-2xl py-3 text-sm font-semibold flex items-center justify-center gap-2"
      style={{ background: "var(--card)", border: "1px solid var(--border)", color: GOLD }}
    >
      {loading ? <><Loader2 className="w-3.5 h-3.5 animate-spin" />{loadingLabel}</> : label}
    </button>
  );
}

function CardGrid({ tickers, keepLoadedOnAppend = false, scopeKey = "" }: { tickers: string[]; keepLoadedOnAppend?: boolean; scopeKey?: string }) {
  const { t } = useTranslation();
  const { cards, loading, error, hasMore, loadMore, loadedCount } = useEnrichedCards(tickers, keepLoadedOnAppend, scopeKey);
  // "First value" for Ruta ETF: a real ficha actually loaded and rendered
  // (discovery row, a category, or a search result all count — any of
  // them is a real ETF, not a placeholder).
  useEffect(() => { if (cards.length > 0) captureFirstEtfViewed(); }, [cards.length]);
  return (
    <div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-3">
        {cards.map((c) => <EtfCard key={c.ticker} card={c} />)}
        {loading && loadedCount === 0 && Array.from({ length: Math.min(3, tickers.length) }).map((_, i) => <EtfCardSkeleton key={i} />)}
      </div>
      {error && (
        <p className="text-sm text-center py-3" style={{ color: "var(--sub)" }}>{t("etf.explorer.searchError")}</p>
      )}
      <LoadMoreRow hasMore={hasMore} loading={loading && loadedCount > 0} onClick={loadMore} label={t("etf.explorer.loadMore")} loadingLabel={t("etf.explorer.loadingMore")} />
    </div>
  );
}

export default function EtfExplorerPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Every /api/etf/* route requires a real session (confirmed in backend —
  // there's no guest/public counterpart, unlike Radar's quick-analysis).
  // Before this guard, a guest landing here (e.g. the sidebar's "Explorar
  // ETFs" link, always visible regardless of auth) saw this screen quietly
  // 401 into a generic "no se pudieron cargar las categorías" error —
  // indistinguishable from an actual outage. Now it's an explicit,
  // friendly invitation to create an account instead.
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingMoreResults, setLoadingMoreResults] = useState(false);
  const [searchOffset, setSearchOffset] = useState(0);
  const [hasMoreResults, setHasMoreResults] = useState(false);
  const [searchError, setSearchError] = useState(false);

  const [categories, setCategories] = useState<Category[] | null>(null);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [categoriesError, setCategoriesError] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<Category | null>(null);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (authRestoring) return;
    if (!isAuthenticated) { setCategoriesLoading(false); return; }
    etfApi.getCategories()
      .then((res) => setCategories(res.data?.categories ?? []))
      .catch(() => setCategoriesError(true))
      .finally(() => setCategoriesLoading(false));
  }, [authRestoring, isAuthenticated]);

  useEffect(() => {
    if (authRestoring || !isAuthenticated) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    let cancelled = false;
    const q = query.trim();
    setResults(null);
    setSearchError(false);
    setSearchOffset(0);
    setHasMoreResults(false);
    if (!q) {
      return;
    }
    debounceRef.current = setTimeout(() => {
      setSearching(true);
      etfApi.search(q, SEARCH_PAGE_SIZE, 0)
        .then((res) => {
          if (cancelled) return;
          const found = res.data?.results ?? [];
          setResults(found);
          setSearchOffset(found.length);
          setHasMoreResults(Boolean(res.data?.has_more));
        })
        .catch(() => { if (!cancelled) setSearchError(true); })
        .finally(() => { if (!cancelled) setSearching(false); });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, authRestoring, isAuthenticated]);

  const loadMoreSearchResults = async () => {
    const q = query.trim();
    if (!q || loadingMoreResults || !hasMoreResults) return;
    setLoadingMoreResults(true);
    try {
      const res = await etfApi.search(q, SEARCH_PAGE_SIZE, searchOffset);
      if (query.trim() !== q) return;
      const next = res.data?.results ?? [];
      setResults((current) => [...(current ?? []), ...next]);
      setSearchOffset((current) => current + next.length);
      setHasMoreResults(Boolean(res.data?.has_more));
    } catch {
      setSearchError(true);
    } finally {
      setLoadingMoreResults(false);
    }
  };

  const showingSearch = query.trim().length > 0;
  const searchTickers = (results ?? []).map((r) => r.symbol);

  if (authRestoring) {
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: "var(--bg)" }}>
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: GOLD }} />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
        <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="text-center max-w-[360px]">
            <div className="w-14 h-14 rounded-2xl mx-auto mb-5 flex items-center justify-center"
                 style={{ background: `${GOLD}1a`, border: `1px solid ${GOLD}40` }}>
              <Scale className="w-6 h-6" style={{ color: GOLD }} />
            </div>
            <h1 className="text-xl font-black tracking-tight mb-2" style={{ color: "var(--text)" }}>
              {t("etf.explorer.guestTitle")}
            </h1>
            <p className="text-sm mb-6" style={{ color: "var(--sub)" }}>
              {t("etf.explorer.guestSubtitle")}
            </p>
            <button
              onClick={() => { saveOnboardingGoal("etf"); router.push("/?auth=1&mode=register"); }}
              className="btn-primary w-full"
            >
              {t("etf.explorer.guestCta")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />
        <div className="flex-1 overflow-y-auto scrollbar-thin relative">
          <div className="absolute inset-x-0 top-0 h-[460px] pointer-events-none"
               style={{ background: "radial-gradient(ellipse at 18% 0%, rgba(0,232,135,0.14), transparent 55%), linear-gradient(180deg, rgba(0,232,135,0.035), transparent 75%)" }} />
          <div className="relative max-w-[1180px] mx-auto px-5 sm:px-7 lg:px-10 py-7 sm:py-10">

            <section className="relative overflow-hidden rounded-[28px] p-6 sm:p-9 mb-7 sm:mb-9"
              style={{ background: "linear-gradient(115deg, rgba(0,232,135,0.105), rgba(11,19,31,0.95) 52%, rgba(12,20,33,0.92))", border: "1px solid rgba(0,232,135,0.22)", boxShadow: "0 24px 70px rgba(0,0,0,0.20)" }}>
              <div className="absolute -right-16 -top-24 w-72 h-72 rounded-full pointer-events-none" style={{ background: "radial-gradient(circle, rgba(0,232,135,0.13), transparent 68%)" }} />
              <div className="relative flex items-start justify-between gap-5 flex-wrap">
              <div className="max-w-3xl">
                <Eyebrow color={GOLD}>{t("etf.explorer.heroEyebrow")}</Eyebrow>
                <h1 className="text-[30px] sm:text-[42px] leading-[1.08] font-black tracking-tight mb-3" style={{ color: "var(--text)" }}>{t("etf.explorer.heroTitle")}</h1>
                <p className="text-[15px] sm:text-[17px] leading-relaxed max-w-2xl" style={{ color: "var(--sub)" }}>{t("etf.explorer.heroSubtitle")}</p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => router.push("/etf/xray?tab=lab")}
                  className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-transform hover:-translate-y-0.5"
                  style={{ background: "rgba(0,232,135,0.12)", border: `1px solid ${GOLD}66`, color: GOLD }}
                >
                  <Beaker className="w-4 h-4" />{t("etf.explorer.labCta")}
                </button>
                <button
                  onClick={() => router.push("/etf/compare")}
                  className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-transform hover:-translate-y-0.5"
                  style={{ background: "rgba(0,232,135,0.12)", border: `1px solid ${GOLD}66`, color: GOLD }}
                >
                  <Scale className="w-4 h-4" />{t("etf.explorer.compareCta")}
                </button>
                <button
                  onClick={() => router.push("/etf/ownership")}
                  className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-transform hover:-translate-y-0.5"
                  style={{ background: "rgba(0,232,135,0.12)", border: `1px solid ${GOLD}66`, color: GOLD }}
                >
                  <Wallet className="w-4 h-4" />{t("etf.explorer.ownershipCta")}
                </button>
                <button
                  onClick={() => router.push("/plus/simulator")}
                  className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-transform hover:-translate-y-0.5"
                  style={{ background: "rgba(0,232,135,0.12)", border: `1px solid ${GOLD}66`, color: GOLD }}
                >
                  <TrendingUp className="w-4 h-4" />{t("etf.explorer.simulatorCta")}
                </button>
                <button
                  onClick={() => router.push("/etf/xray")}
                  className="flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-bold transition-transform hover:-translate-y-0.5"
                  style={{ background: "rgba(0,232,135,0.12)", border: `1px solid ${GOLD}66`, color: GOLD }}
                >
                  <PieChart className="w-4 h-4" />{t("etf.explorer.xrayCta")}
                </button>
              </div>
            </div>
              <div className="relative mt-6 grid grid-cols-1 sm:grid-cols-3 gap-2.5 max-w-3xl">
                {(["etf.explorer.value.costs", "etf.explorer.value.exposure", "etf.explorer.value.risk"] as const).map((key, index) => (
                  <div key={key} className="flex items-center gap-2.5 rounded-xl px-3.5 py-3" style={{ background: "rgba(4,10,20,0.48)", border: "1px solid rgba(255,255,255,0.07)" }}>
                    <span className="flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-black" style={{ color: GOLD, background: "rgba(0,232,135,0.12)" }}>{index + 1}</span>
                    <span className="text-[12px] font-semibold" style={{ color: "var(--text)" }}>{t(key)}</span>
                  </div>
                ))}
              </div>
            </section>

            {/* Búsqueda destacada */}
            <div className="relative mb-9">
              <Search className="w-5 h-5 absolute left-5 top-1/2 -translate-y-1/2" style={{ color: GOLD }} />
              <input
                value={query}
                onChange={(e) => { setQuery(e.target.value); setSelectedCategory(null); }}
                placeholder={t("etf.explorer.searchPlaceholder")}
                className="w-full rounded-2xl pl-14 pr-5 py-4 sm:py-[18px] text-[15px] outline-none transition-shadow focus:ring-2"
                style={{ background: "var(--card)", border: "1px solid var(--border)", color: "var(--text)", boxShadow: "0 12px 40px rgba(0,0,0,0.16)", ['--tw-ring-color' as string]: `${GOLD}55` } as CSSProperties}
              />
            </div>

            {showingSearch ? (
              <div>
                <p className="text-[11px] font-black uppercase tracking-wide mb-2.5" style={{ color: "var(--muted)" }}>{t("etf.explorer.resultsTitle")}</p>
                {searching && (
                  <div className="flex items-center gap-2 py-6 justify-center">
                    <Loader2 className="w-4 h-4 animate-spin" style={{ color: GOLD }} />
                    <p className="text-sm" style={{ color: "var(--sub)" }}>{t("etf.explorer.searchLoading")}</p>
                  </div>
                )}
                {!searching && searchError && (
                  <GlowCard tint="#E05252" className="text-center py-6">
                    <AlertTriangle className="w-6 h-6 mx-auto mb-2" style={{ color: "#E05252" }} />
                    <p className="text-sm" style={{ color: "var(--sub)" }}>{t("etf.explorer.searchError")}</p>
                  </GlowCard>
                )}
                {!searching && !searchError && results && results.length === 0 && (
                  <p className="text-sm text-center py-6" style={{ color: "var(--sub)" }}>{t("etf.explorer.searchEmpty", { query })}</p>
                )}
                {!searching && !searchError && results && results.length > 0 && (
                  <>
                    <CardGrid tickers={searchTickers} keepLoadedOnAppend scopeKey={query.trim().toLowerCase()} />
                    <LoadMoreRow hasMore={hasMoreResults} loading={loadingMoreResults} onClick={loadMoreSearchResults} label={t("etf.explorer.moreSearchResults")} loadingLabel={t("etf.explorer.loadingSearchResults")} />
                  </>
                )}
              </div>
            ) : selectedCategory ? (
              <div>
                <button onClick={() => setSelectedCategory(null)} className="flex items-center gap-1 mb-3 text-sm font-semibold" style={{ color: "var(--sub)" }}>
                  <ChevronLeft className="w-4 h-4" /> {t("etf.explorer.backToCategories")}
                </button>
                <p className="text-lg font-bold mb-1" style={{ color: "var(--text)" }}>{t(`etf.explorer.categories.${selectedCategory.key}`, selectedCategory.label)}</p>
                <p className="text-[12px] mb-4" style={{ color: "var(--sub)" }}>{t("etf.explorer.categoryCuratedNote")}</p>
                <CardGrid tickers={selectedCategory.etfs.map((e) => e.ticker)} />
              </div>
            ) : (
              <div className="space-y-10">
                {/* Categorías como intereses */}
                <div>
                  <p className="text-xl sm:text-2xl font-black tracking-tight mb-1" style={{ color: "var(--text)" }}>{t("etf.explorer.categoriesTitle")}</p>
                  {/* Diego, 2026-11 (rediseño): aclarar ANTES de entrar a
                      una categoría que son agrupaciones curadas para
                      explorar, no una clasificación GICS formal — ya
                      existía esta nota dentro de cada categoría
                      (`categoryCuratedNote`), ahora también aquí. */}
                  <p className="text-[12px] mb-3" style={{ color: "var(--sub)" }}>{t("etf.explorer.categoriesEducationalNote")}</p>
                  {categoriesLoading && (
                    <div className="flex items-center gap-2 py-6 justify-center">
                      <Loader2 className="w-4 h-4 animate-spin" style={{ color: GOLD }} />
                      <p className="text-sm" style={{ color: "var(--sub)" }}>{t("etf.explorer.categoriesLoading")}</p>
                    </div>
                  )}
                  {!categoriesLoading && categoriesError && (
                    <GlowCard tint="#E05252" className="text-center py-6">
                      <AlertTriangle className="w-6 h-6 mx-auto mb-2" style={{ color: "#E05252" }} />
                      <p className="text-sm" style={{ color: "var(--sub)" }}>{t("etf.explorer.categoriesError")}</p>
                    </GlowCard>
                  )}
                  {!categoriesLoading && !categoriesError && categories && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                      {categories.filter((c) => c.etfs.length > 0).map((cat) => {
                        const Icon = CATEGORY_ICON[cat.key] || ShieldCheck;
                        return (
                          <button
                            key={cat.key}
                            onClick={() => setSelectedCategory(cat)}
                            className="text-left"
                          >
                            <GlowCard tint={GOLD} className="min-h-[112px] flex items-center gap-4 hover:-translate-y-0.5 hover:shadow-lg transition-all">
                              <IconSquare color={GOLD} size={40}><Icon className="w-5 h-5" style={{ color: GOLD }} /></IconSquare>
                              <div className="min-w-0 flex-1">
                                <p className="text-[15px] font-bold" style={{ color: "var(--text)" }}>{t(`etf.explorer.categories.${cat.key}`, cat.label)}</p>
                                <p className="text-[12px]" style={{ color: "var(--muted)" }}>{cat.etfs.length} {t("etf.explorer.resultsTitle").toLowerCase()}</p>
                              </div>
                              <ChevronRight className="w-4 h-4 shrink-0 mt-1" style={{ color: "var(--muted)" }} />
                            </GlowCard>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Descubrimiento educativo */}
                <div>
                  <p className="text-xl sm:text-2xl font-black tracking-tight mb-1" style={{ color: "var(--text)" }}>{t("etf.explorer.discoveryTitle")}</p>
                  <p className="text-[12px] mb-3" style={{ color: "var(--sub)" }}>{t("etf.explorer.discoveryNote")}</p>
                  <CardGrid tickers={DISCOVERY_TICKERS} />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
