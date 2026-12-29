"use client";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Loader2, Lock, Search, X, AlertTriangle, ArrowRight, ArrowUp, ArrowDown } from "lucide-react";
import posthog from "posthog-js";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import PaywallModal from "@/components/PaywallModal";
import StockAvatar from "@/components/StockAvatar";
import ExplainButton from "@/components/ExplainButton";
import {
  type YearlyDetailRow, type Checklist, type FairValueRangeData, type ConfidenceMeterData,
  type MarketExpectationsData, type LiquidityGate, type DcfAssumptions,
  type SensitivityMatrixData,
  type ReverseDcfSanityCheckData, type ExpectationsInvestingData,
  type NuvosFairValueData, type RelativeValuationData, type AnalystPriceTargetData,
  type NifMoatData, type NifDeteriorationData,
  GeneratedAtNote,
  FollowButton, AnalyzeButton,
  _SCENARIO_COLOR,
} from "@/components/subvaluadas/shared";
import type { GqvFairValueData } from "@/components/subvaluadas/GqvFairValuePanel";
import { CompanyDiagnosticCard } from "@/components/subvaluadas/CompanyDiagnosticCard";
import type { CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { Card } from "@/components/ui/Card";
import { resolveValuationPanelMode } from "@/lib/valuationPanelMode";
import { screenerApi, watchlist, market } from "@/lib/api";
import { clearTombstone } from "@/lib/watchlistTombstones";
import { useSubscriptionStore, useThemeStore, useAuthStore, useWatchlistStore, isGuestUser, getGuestId, hasPremiumAccess } from "@/lib/store";
import { captureFirstRadarCompleted, saveOnboardingGoal } from "@/lib/onboardingAnalytics";
import { useRadarJourneyQualifies } from "@/lib/useRadarJourneyQualifies";
import { resolveCompanyQuery } from "@/lib/resolveCompanyQuery";

// Whether to call the no-auth /public routes instead of the authenticated
// ones. isGuestUser() alone isn't enough — that flag is only ever set by
// enterGuestMode() ("Explorar sin cuenta"), so anyone who reaches this page
// without a real session AND without that flag (a stale/cleared flag, a
// direct link, any edge case that isn't the guest-mode entry flow) would
// otherwise fall through to the authenticated endpoint and get a guaranteed
// 401. The one thing that actually determines whether the authenticated
// call can possibly succeed is whether there's a real session at all.
const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;

export interface QuickAnalysisResult {
  // Diego, 2026-09-09: past the free weekly VI search limit — data is
  // still real, the diagnostic card below blurs its own content.
  locked?: boolean;
  ticker: string;
  company_name: string | null;
  sector: string | null;
  price: number | null;
  change_pct: number | null;
  exchange: string | null;
  intrinsic_value_base: number | null;
  expected_value_per_share: number | null;
  margin_of_safety_pct: number | null;
  implied_growth_pct: number | null;
  composite_score: number | null;
  fair_value_range: FairValueRangeData | null;
  confidence_meter: ConfidenceMeterData | null;
  market_expectations: MarketExpectationsData | null;
  thesis_scores: Record<string, number> | null;
  summary: string;
  checklist: Checklist | null;
  liquidity_gate: LiquidityGate | null;
  generated_at: number;
  current_fcf: number | null;
  net_cash: number | null;
  shares_outstanding: number | null;
  dcf_assumptions: DcfAssumptions | null;
  yearly_detail: YearlyDetailRow[] | null;
  pv_of_fcf_sum: number | null;
  pv_of_terminal_value: number | null;
  enterprise_value: number | null;
  total_debt: number | null;
  cash: number | null;
  // Fase 1, Incremento 4 — see /Users/diegoarria/.claude/plans/stateful-painting-flurry.md.
  // All optional/nullable: absent for financial-sector companies and REITs,
  // which don't run the standard FCF-DCF (see `sector_model_note`).
  sensitivity_matrix: SensitivityMatrixData | null;
  reverse_dcf_sanity_check: ReverseDcfSanityCheckData | null;
  expectations_investing: ExpectationsInvestingData | null;
  sector_model_note: { sector_type: string; detalle: string } | null;
  // Nuvos AI Fair Value Engine redesign — one engine, three named scenarios
  // (Bear/Base/Bull), the PRIMARY valuation since Incremento 11 (THE FLIP);
  // see FairValueScenariosPanel in shared.tsx and combine_fair_value_range
  // (fair_value_range's low/base/high now ARE these 3 values).
  nuvos_fair_value: NuvosFairValueData | null;
  // Nuvos Fair Value Engine (Growth + Quality + Value) — EXPERIMENTAL,
  // shown in its own panel while calibrated against more real tickers; not
  // yet primary. See /Users/diegoarria/.claude/plans/cosmic-munching-crown.md.
  gqv_fair_value: GqvFairValueData | null;
  // Incremento 17 (visual redesign, "otros puntos de referencia") — real,
  // independently-computed reference points, never blended into the DCF.
  relative_valuation: RelativeValuationData | null;
  analyst_price_target: AnalystPriceTargetData | null;
  // "Calidad de la valuación" (model confidence, not company quality) —
  // real signals only, see FullModelPanel's _ModelConfidenceCard.
  years_available: number | null;
  beta: number | null;
  moat_engine: NifMoatData | null;
  deterioration_engine: NifDeteriorationData | null;
}

// Gold/teal/coral is this screen's fixed brand identity (Valor Intrínseco),
// kept constant in both themes. The neutrals (--bg/--card/--raised/...),
// however, only get a custom "navy" override in dark mode — in light mode
// they're deliberately left unset so they fall through to the app's own
// [data-theme="light"] tokens (globals.css), which already give the right
// white/near-white palette. Scoped to this wrapper only — the sidebar/nav
// outside it always follows the user's normal light/dark preference.
function useViTheme(): React.CSSProperties {
  const { theme } = useThemeStore();
  return useMemo(() => ({
    ["--accent" as string]: GOLD,
    ["--accent-l" as string]: GOLD,
    ["--accent-d" as string]: "#A9793A",
    ["--up" as string]: TEAL,
    ["--down" as string]: CORAL,
    background: "var(--bg)",
    ...(theme === "dark" ? {
      ["--bg" as string]: "#0A0F1A",
      ["--card" as string]: "#111A2B",
      ["--raised" as string]: "#16223A",
      ["--card-2" as string]: "#16223A",
      ["--border" as string]: "rgba(255,255,255,0.08)",
      ["--border-s" as string]: "#1C2B47",
      ["--text" as string]: "#EBEEF5",
      ["--sub" as string]: "#8C97AD",
      ["--muted" as string]: "#5C6883",
      ["--dim" as string]: "#5C6883",
    } : {}),
  }), [theme]);
}

// Single source of truth for the brand triad — `_SCENARIO_COLOR` in
// shared.tsx (bear/base/bull) IS gold/teal/coral; this used to redefine
// the same 3 hex values locally, a real drift risk (see rediseño visual,
// stateful-painting-flurry.md).
const GOLD = _SCENARIO_COLOR.base;
const TEAL = _SCENARIO_COLOR.bull;
const CORAL = _SCENARIO_COLOR.bear;
const DEFAULT_TICKER = "AAPL";

// Nuvos Radar chips combinables (Fase 4, 2026-12-28) — replaces the old
// single-sector-browse block (/sector-roster + /undervalued, Premium-only,
// up to 2min cold-scan) with instant, free, client-side-filterable chips
// over the lightweight /api/market/radar-directory snapshot. v1 ships
// exactly these 6 sectors (Diego's explicit Fase 4 scope) — `value` must
// match screener.py's UNIVERSE sector string exactly, since that's what
// radar-directory's `sector` field carries straight through.
const RADAR_CHIP_SECTORS: { value: string; labelKey: string }[] = [
  { value: "Energy", labelKey: "energy" },
  { value: "Technology", labelKey: "technology" },
  { value: "Healthcare", labelKey: "healthcare" },
  { value: "Utilities", labelKey: "utilities" },
  { value: "Industrials", labelKey: "industrials" },
  { value: "Materials", labelKey: "materials" },
];

// Two independently-toggleable quality/valuation criteria (Diego's Fase 4
// v1 scope — dividends explicitly excluded until that data is complete).
// Both selected = union (show a ticker matching EITHER); none selected =
// show every published ticker in the chosen sector, criterion-unfiltered.
type RadarChipCriterion = "undervalued" | "highQuality";

// Mirrors radar_directory_service.py's own payload shape 1:1 — see that
// module's docstring for exactly what each null means and why.
interface RadarDirectoryEntry {
  ticker: string;
  name: string;
  sector: string | null;
  price: number | null;
  intrinsic_value_base: number | null;
  valuation_verdict: "undervalued" | "overvalued" | "fair" | null;
  mos_pct: number | null;
  score_nuvos: number | null;
}
interface RadarDirectoryPayload {
  results: RadarDirectoryEntry[];
}

const RADAR_QUALITY_SCORE_THRESHOLD = 80; // mirrors radar_directory_service.py's QUALITY_SCORE_THRESHOLD

// Pure, exported so it's unit-testable without rendering the whole page
// (see radarDirectoryChips.test.ts). No sector selected = nothing shown
// (same "pick a sector first" shape the old browse block used); no
// criteria selected = every entry in that sector, unfiltered by quality/
// valuation; both criteria selected = union, not intersection.
export function filterRadarDirectoryByChips(
  entries: RadarDirectoryEntry[],
  activeSector: string | null,
  activeCriteria: Set<RadarChipCriterion>,
): RadarDirectoryEntry[] {
  if (!activeSector) return [];
  const inSector = entries.filter((r) => r.sector === activeSector);
  if (activeCriteria.size === 0) return inSector;
  return inSector.filter((r) => {
    if (activeCriteria.has("undervalued") && r.valuation_verdict === "undervalued") return true;
    if (activeCriteria.has("highQuality") && r.score_nuvos !== null && r.score_nuvos >= RADAR_QUALITY_SCORE_THRESHOLD) return true;
    return false;
  });
}

export default function SubvaluadasPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center" style={{ background: "var(--bg)" }}><Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--accent-l)" }} /></div>}>
      <SubvaluadasPageInner />
    </Suspense>
  );
}

function SubvaluadasPageInner() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const sub = useSubscriptionStore();
  const isPremium = hasPremiumAccess(sub);
  const viTheme = useViTheme();
  // useAuthStore is a persist()-wrapped Zustand store — it rehydrates from
  // localStorage ASYNCHRONOUSLY after mount. shouldUsePublicApi() reads
  // getState().userId directly (a synchronous snapshot, not the reactive
  // hook), so on a hard refresh/direct link into this page the very first
  // fetch effect below could fire while userId is still null even for a
  // real logged-in Premium user — routing their search to the /public
  // guest endpoint, which enforces a flat 3-search limit keyed by the
  // browser's guest_id with zero premium awareness. Confirmed real
  // (Diego, 2026-08-19): a Premium account hit "ya usaste tus 3
  // búsquedas" because of exactly this race. Gating both fetch effects on
  // `!authRestoring` (same pattern home/page.tsx already uses) closes it.
  const authRestoring = useAuthStore((s) => s.authRestoring);

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);

  // 2026-11-26: real "Nuvos Radar" 7-phase journey — replaces this single
  // diagnostic screen for Premium users on tickers with published editorial
  // content (Diego's decision). Live check, not a static allowlist — see
  // useRadarJourneyQualifies's own doc comment. Redirect happens below,
  // after `ticker` is declared.

  // Marks the home checklist's "view 1 opportunity" step done — landing here
  // at all counts, since this screen's whole purpose is showing an opportunity.
  useEffect(() => { localStorage.setItem("nuvos_opportunity_viewed", "1"); }, []);

  const [query, setQuery] = useState("");
  const [ticker, setTicker] = useState(() => (searchParams.get("ticker") || DEFAULT_TICKER).toUpperCase());

  // See the comment above `paywallOpen` — qualifies iff this ticker has
  // published, complete editorial content (no tier gate — open to everyone).
  // A non-qualifying ticker simply never redirects, falling through to the
  // rest of this screen exactly as before.
  const { qualifies: qualifiesForRadarJourney, checked: radarJourneyChecked, indeterminate: radarJourneyIndeterminate } = useRadarJourneyQualifies(ticker);
  useEffect(() => {
    if (qualifiesForRadarJourney) router.replace(`/subvaluadas/radar/${encodeURIComponent(ticker)}`);
  }, [qualifiesForRadarJourney, ticker, router]);
  const [data, setData] = useState<QuickAnalysisResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [limitHit, setLimitHit] = useState(false);
  const [watchlisted, setWatchlisted] = useState(false);
  // Free users get 2 searches/week (enforced server-side) — don't burn that on
  // the default AAPL auto-load; only fetch once they've actually searched,
  // or if the URL itself names a ticker (a shared link is an explicit ask).
  const [searchTriggered, setSearchTriggered] = useState(() => !!searchParams.get("ticker"));

  // Nuvos Radar chips combinables (Fase 4): one sector chip (single-select,
  // toggle off by clicking again) + 0-2 criterion chips (independently
  // toggleable) filter a single, already-fetched directory snapshot
  // entirely client-side — no network call per click. A sector must be
  // selected to show anything (same "pick a sector first" shape the old
  // browse block used); criterion chips just refine within it.
  const [activeSectorChip, setActiveSectorChip] = useState<string | null>(null);
  const [activeCriteria, setActiveCriteria] = useState<Set<RadarChipCriterion>>(new Set());
  const [radarDirectory, setRadarDirectory] = useState<RadarDirectoryEntry[] | null>(null);
  const [radarDirectoryLoading, setRadarDirectoryLoading] = useState(false);
  const [radarDirectoryError, setRadarDirectoryError] = useState(false);

  useEffect(() => {
    if (authRestoring) return;
    let cancelled = false;
    setRadarDirectoryLoading(true);
    setRadarDirectoryError(false);
    market.radarDirectory()
      .then((res) => {
        if (cancelled) return;
        const body = res.data as RadarDirectoryPayload;
        setRadarDirectory(body.results ?? []);
      })
      .catch(() => { if (!cancelled) setRadarDirectoryError(true); })
      .finally(() => { if (!cancelled) setRadarDirectoryLoading(false); });
    return () => { cancelled = true; };
  }, [authRestoring]);

  const toggleCriterion = (c: RadarChipCriterion) => {
    setActiveCriteria((cur) => {
      const next = new Set(cur);
      if (next.has(c)) next.delete(c); else next.add(c);
      return next;
    });
  };

  const clearRadarChipFilters = () => {
    setActiveSectorChip(null);
    setActiveCriteria(new Set());
  };

  // Union semantics when both criteria are active (Diego's Fase 4 spec);
  // no criteria active = every published ticker in the chosen sector,
  // unfiltered by quality/valuation. A ticker whose relevant field is null
  // (insufficient_data/under_review/failed, or no diagnostic yet) never
  // matches either criterion — see radar_directory_service.py for why.
  const chipFilteredResults = useMemo(
    () => filterRadarDirectoryByChips(radarDirectory ?? [], activeSectorChip, activeCriteria),
    [activeSectorChip, activeCriteria, radarDirectory],
  );

  const handleSectorChipClick = (value: string) => {
    setActiveSectorChip((cur) => (cur === value ? null : value));
  };

  const openTicker = (t: string) => {
    setQuery(t);
    setWatchlisted(false);
    setSearchTriggered(true);
    setTicker(t);
  };

  useEffect(() => {
    let cancelled = false;
    const cacheKey = `vi_quick_analysis:${ticker}:${i18n.language}`;
    setLimitHit(false);
    // Apple is always the free default view (Diego: "si o si") — exempt
    // from the weekly free-search counter server-side via is_default_view,
    // so it must load unconditionally, Premium or not. Only an explicit
    // user search (searchTriggered) ever counts against that counter.
    const isDefaultView = !searchTriggered;

    // Stale-while-revalidate: paint instantly from the last cached payload
    // for this ticker+lang (localStorage) while a fresh copy loads in the
    // background — the screen's default ticker must never sit on a spinner
    // when we already know the answer from a previous visit.
    let hadCache = false;
    try {
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        setData(JSON.parse(cached));
        setError(null);
        setLoading(false);
        hadCache = true;
      }
    } catch { /* localStorage unavailable (Safari private mode, etc.) — fall through to network */ }

    if (!hadCache) { setLoading(true); setError(null); }

    // Wait for the auth store to finish rehydrating before deciding
    // guest-vs-authenticated — see the authRestoring comment above. Once
    // it flips to false this effect re-runs (authRestoring is a dep
    // below) and fires for real.
    if (authRestoring) return () => { cancelled = true; };

    // Fase 13 P0 follow-up (2026-12-16): once this ticker is confirmed to
    // qualify for the Nuvos Radar journey, the redirect effect above sends
    // the user there immediately — this screen's own quick-analysis result
    // is moot. Firing it anyway used to race the redirect: quickAnalysis's
    // `.finally(() => clearAllCachedCompanyDiagnostics())` (api.ts) could
    // settle AFTER the user had already landed on a Radar phase page and
    // started ITS OWN diagnostic fetch, invalidating that fetch's result
    // the instant it arrived — the real root cause behind all 7 Radar
    // phases getting stuck on an indefinite spinner on a fresh company
    // open. The Radar pages now self-heal from a stale generation
    // (bounded auto-retry — see their own `!genOk` handling), so this
    // guard is defense at the source, not the only thing standing between
    // that race and a stuck screen — but it closes the common, avoidable
    // case: we already know we're leaving, so just don't fire the call.
    if (qualifiesForRadarJourney) return () => { cancelled = true; };

    // This screen must always open with a real result, not a spinner stuck
    // on a transient network hiccup or a slow provider timeout — retry a
    // couple of times with backoff before surfacing an error. A definite
    // answer from the server (bad ticker, out of free searches) is never retried.
    const attempt = async (n: number): Promise<void> => {
      try {
        // A true guest has no session at all — the authenticated route
        // would just 401. Same real data, same 3/week rule either way,
        // just identified by an anonymous guest_id instead (Diego:
        // "quiero que los free y los usuarios sin cuenta puedan tener
        // acceso a sus 3 búsquedas semanales en Oportunidades").
        const res = shouldUsePublicApi()
          ? await screenerApi.quickAnalysisPublic(ticker, getGuestId(), i18n.language, isDefaultView)
          : await screenerApi.quickAnalysis(ticker, i18n.language, isDefaultView);
        if (cancelled) return;
        setData(res.data);
        setError(null);
        // "First value" for Ruta Empresa: an explicit search (not the
        // AAPL default view) that came back as a real, visible result
        // (not blurred by the free weekly-search limit).
        if (searchTriggered && !res.data.locked) captureFirstRadarCompleted();
        try { localStorage.setItem(cacheKey, JSON.stringify(res.data)); } catch { /* ignore */ }
      } catch (err: unknown) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        const isDefinitive = status !== undefined && status !== 503;
        if (!isDefinitive && n < 2) {
          await new Promise((r) => setTimeout(r, 800 * (n + 1)));
          return cancelled ? undefined : attempt(n + 1);
        }
        if (cancelled || hadCache) return; // already showing the cached result — don't rip it away
        const rawDetail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
        if (status === 429) {
          setLimitHit(true);
          setError((rawDetail as { message?: string })?.message || t("subvaluadas.freeGate.limitDesc"));
          posthog.capture("dcf_limit_reached", { ticker });
          return;
        }
        // is_etf (422) and a few other structured errors carry a specific,
        // already-translated `message` (e.g. "SPY es un ETF... búscalo en
        // el Explorador de ETFs") instead of a plain string `detail` — this
        // used to be silently discarded in favor of the generic fallback,
        // same bug class the 429 branch above already guards against.
        const objectMessage = typeof rawDetail === "object" && rawDetail !== null
          ? (rawDetail as { message?: string }).message
          : undefined;
        setError(typeof rawDetail === "string" ? rawDetail : objectMessage || t("subvaluadas.search.error"));
      }
    };

    attempt(0).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ticker, isPremium, searchTriggered, i18n.language, t, authRestoring, qualifiesForRadarJourney]);

  // CompanyDiagnosticCard's real data — Premium-only (same reasoning as
  // /nif-dashboard: called in parallel with quick-analysis for the same
  // search, gating it behind Premium instead of the free-tier weekly-search
  // counter avoids decrementing that counter twice for one search action).
  // A failure/insufficient_data here must never block the page — it just
  // falls back to the existing GqvFairValuePanel/FairValueScenariosPanel
  // path below, exactly like before this feature existed.
  const [companyDiagnostic, setCompanyDiagnostic] = useState<CompanyDiagnosticData | null>(null);
  // Premium-only, and slower than the main `data` fetch below (it's a
  // separate request) — without tracking "still in flight" separately from
  // "null", the page would render `data` first, see hasCompanyDiagnostic
  // still false, and flash the retired gqv panel for however long this
  // fetch takes before swapping to the diagnostic card. See
  // valuationPanelMode.ts's own doc comment for the full reasoning.
  const [companyDiagnosticLoading, setCompanyDiagnosticLoading] = useState(false);
  // Every failure (403 premium_required, 404 insufficient data, a 500 bug,
  // a dropped request) used to collapse into the same silent `null` →
  // "unavailable" card, with zero way to tell them apart from the UI —
  // confirmed the hard way (Aug 17) chasing a "some tickers show nothing"
  // report that turned out to need actual Railway log access to diagnose.
  // Kept minimal (status + code only, never raw error text) so the
  // "unavailable" card below can distinguish "you need Premium" from a
  // real data gap without waiting on server logs next time.
  const [companyDiagnosticError, setCompanyDiagnosticError] = useState<{ status?: number; code?: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    // Diego, 2026-09-23: "máximo 3 segundos." This fetch had NO local cache
    // at all — every single visit, even to a ticker whose diagnostic the
    // backend already had sitting in a (now 2-year) cache, sat on a full
    // network round trip before painting anything. Same stale-while-
    // revalidate pattern the quick-analysis effect above already uses:
    // paint instantly from the last real payload we have for this exact
    // ticker+lang, then quietly refresh in the background.
    const diagCacheKey = `vi_company_diagnostic:${ticker}:${i18n.language}`;
    let hadCache = false;
    try {
      const cached = localStorage.getItem(diagCacheKey);
      if (cached) {
        setCompanyDiagnostic(JSON.parse(cached));
        setCompanyDiagnosticError(null);
        setCompanyDiagnosticLoading(false);
        hadCache = true;
      }
    } catch { /* localStorage unavailable — fall through to network */ }

    // Same auth-rehydration race as the fetch effect above — wait for a
    // real session snapshot before deciding guest-vs-authenticated. Keep
    // reporting "loading" (not the default false) so resolveValuationPanelMode
    // doesn't briefly resolve to "unavailable" during this window — unless
    // we already have a real cached payload to show meanwhile.
    if (authRestoring) {
      if (!hadCache) setCompanyDiagnosticLoading(true);
      return () => { cancelled = true; };
    }
    if (!hadCache) {
      setCompanyDiagnostic(null);
      setCompanyDiagnosticError(null);
      setCompanyDiagnosticLoading(true);
    }
    // Free/guest users get the same real diagnostic Premium sees for their
    // first weekly free searches (Diego: "vamos a asustar a todos los
    // usuarios si no mostramos valor") — the backend, not isPremium, is the
    // source of truth for whether this search is still within the free
    // allowance; a 403 here means it isn't.
    // Same reasoning as the quick-analysis effect above: a fresh (uncached)
    // ticker can take 15s+ to compute (dual-track engine + AI narrative),
    // and every ticker is uncached right after a cache-key bump — a single
    // transient timeout/503 during that window must not permanently show
    // "unavailable" with no retry.
    const attempt = async (n: number): Promise<void> => {
      const req = shouldUsePublicApi()
        ? screenerApi.companyDiagnosticPublic(ticker, getGuestId(), i18n.language)
        : screenerApi.companyDiagnostic(ticker, i18n.language);
      try {
        const res = await req;
        if (cancelled) return;
        setCompanyDiagnostic(res.data);
        setCompanyDiagnosticError(null);
        try { localStorage.setItem(diagCacheKey, JSON.stringify(res.data)); } catch { /* ignore */ }
      } catch (err) {
        const status = (err as { response?: { status?: number; data?: { detail?: { code?: string } | string } } })?.response?.status;
        const isDefinitive = status !== undefined && status !== 503;
        if (!isDefinitive && n < 2) {
          await new Promise((r) => setTimeout(r, 800 * (n + 1)));
          return cancelled ? undefined : attempt(n + 1);
        }
        if (cancelled || hadCache) return; // already showing the cached result — don't rip it away
        setCompanyDiagnostic(null);
        const detail = (err as { response?: { data?: { detail?: { code?: string } | string } } })?.response?.data?.detail;
        const code = typeof detail === "object" ? detail?.code : undefined;
        setCompanyDiagnosticError({ status, code });
      }
    };
    attempt(0).finally(() => { if (!cancelled) setCompanyDiagnosticLoading(false); });
    return () => { cancelled = true; };
  }, [ticker, isPremium, searchTriggered, i18n.language, authRestoring]);

  // 2026-12-08 (search-resolver audit): ENTER used to set `ticker` to the
  // raw typed text directly — a real published company's NAME ("Google")
  // never matched useRadarJourneyQualifies's ticker-keyed check the way
  // clicking its autocomplete suggestion did (that path already resolved
  // to a real symbol first), so it silently fell back to the OLD
  // diagnostic screen even though the ticker itself (GOOGL) is one of the
  // 104 published companies. `resolveCompanyQuery` is the one function
  // both this and `pickSuggestion` below now call — see its own doc
  // comment for the exact matching rules (exact ticker/name/alias only,
  // scoped to the published catalog, never a guessed partial match).
  const handleSearch = () => {
    if (!query.trim()) return;
    const resolution = resolveCompanyQuery(query, suggestions);
    if (resolution.status === "ambiguous") {
      // 2+ published companies match equally well — never guess between
      // them. Keep the dropdown's own suggestions visible so the user
      // can pick explicitly instead of silently landing on either one.
      setSearchFocused(true);
      return;
    }
    setWatchlisted(false);
    setSearchTriggered(true);
    setSuggestions([]);
    if (resolution.status === "resolved") {
      setTicker(resolution.ticker);
      return;
    }
    // not_published / not_found — unchanged from before this fix: send
    // exactly what the user typed (never force-uppercased — see the
    // historical note this comment replaces: that previously broke every
    // plain company-name search against the OLD screen's own backend
    // resolution, _resolve_quick_ticker, which only trusts already-caps
    // input as a literal ticker).
    setTicker(query.trim());
  };

  // ── Type-ahead (Diego, 2026-09-27, same as mobile) — GET
  // /api/market/search, debounced 250ms; only the latest query's answer
  // is ever shown. Picking one analyzes that ticker straight away.
  const [suggestions, setSuggestions] = useState<{ ticker: string; name: string }[]>([]);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const suggestSeq = useRef(0);
  useEffect(() => {
    const q = query.trim();
    const seq = ++suggestSeq.current;
    if (!q || !searchFocused) { setSuggestions([]); setSuggestLoading(false); return; }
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
  }, [query, searchFocused]);
  // Point 2 of the audit's requirement: autocomplete selection must use
  // the EXACT same resolver as ENTER, not a parallel shortcut — `sym` is
  // already a concrete ticker from this specific suggestion row, so this
  // mirrors resolveCompanyQuery's own step 1 (exact ticker, scoped to the
  // published catalog) rather than trusting the caller's uppercase blindly.
  const pickSuggestion = (sym: string, name: string) => {
    suggestSeq.current++;
    const resolution = resolveCompanyQuery(sym, [{ ticker: sym, name }]);
    setSuggestions([]);
    setSuggestLoading(false);
    setSearchFocused(false);
    const resolvedTicker = resolution.status === "resolved" ? resolution.ticker : sym.toUpperCase();
    openTicker(resolvedTicker);
    setQuery("");
  };

  const suggestedG = data?.dcf_assumptions?.suggested_g ?? 7;
  const suggestedR = data?.dcf_assumptions?.suggested_r ?? 9;
  const suggestedGt = data?.dcf_assumptions?.suggested_gt ?? 3;

  // Which valuation panel renders — CompanyDiagnosticCard always first when
  // available; the retired legacy DCF/GQV panel is no longer reachable at
  // all (Diego, "siempre siempre siempre" — see resolveValuationPanelMode's
  // own doc comment).
  const valuationPanelMode = resolveValuationPanelMode(!!companyDiagnostic, companyDiagnosticLoading);

  const handleFollow = async () => {
    if (!data || watchlisted) return;
    // A guest's "Guardar en mi lista" used to call watchlist.add() straight
    // into a 401 with zero handling (the catch block below only ever
    // checked 409/403) — the button just silently did nothing, with no
    // explanation. Now it's an explicit prompt instead of a dead click.
    if (shouldUsePublicApi()) {
      saveOnboardingGoal("company");
      router.push("/?auth=1&mode=register");
      return;
    }
    try {
      clearTombstone(useAuthStore.getState().userId, data.ticker);
      await watchlist.add(data.ticker, data.company_name || undefined);
      setWatchlisted(true);
      // Diego, 2026-10-03: this screen was a 4th, disconnected watchlist
      // writer — it told the server but never the shared store, so /watchlist,
      // Patrimonio and Earnings' quick-add star could all be stale by up to
      // 30s (their own periodic resync) after following a stock here.
      useWatchlistStore.setState((s) =>
        s.items.some((i) => i.ticker === data.ticker) ? s : {
          items: [...s.items, { ticker: data.ticker, name: data.company_name || data.ticker, addedAt: Date.now() }],
        }
      );
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      const code = (err as { response?: { data?: { detail?: { code?: string } } } })?.response?.data?.detail?.code;
      if (status === 409) { setWatchlisted(true); return; } // already following — idempotent
      if (status === 403 && code === "limit_reached") setPaywallOpen(true);
    }
  };
  const handleAnalyze = () => router.push(`/chat?msg=${encodeURIComponent(t("subvaluadas.analyze.prompt", { ticker }))}&autosend=1`);

  // Diego, 2026-12-02: "SIEMPRE SIEMPRE SIEMPRE" the new 7-phase journey,
  // never the old diagnostic screen, for any qualifying ticker — not "it
  // redirects shortly after." Before this gate, the stale-while-revalidate
  // effect above could paint cached quickAnalysis data from localStorage
  // SYNCHRONOUSLY on mount, before useRadarJourneyQualifies's network
  // round-trip resolved — a qualifying ticker's OLD screen rendered first,
  // every single time, for however long that check took. Block all
  // rendering below (data for those effects may still load in the
  // background; it's simply never painted) until we know either way: if
  // still checking, or if this ticker DOES qualify (redirecting above),
  // show nothing but a neutral spinner — never the old screen's content.
  if (!radarJourneyChecked || qualifiesForRadarJourney) {
    return (
      <div className="flex h-screen items-center justify-center" style={{ background: "var(--bg)" }}>
        <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--accent-l)" }} />
      </div>
    );
  }
  // 2026-12-03 P0 audit: an indeterminate check (the qualitative-content
  // read failed even after its own retries) must NEVER fall through to the
  // old single-diagnostic screen below — we genuinely don't know if this
  // ticker is one of the published ones that should always get the new
  // journey. useRadarJourneyQualifies keeps retrying in the background
  // every 8s; this honest, retryable state is shown only while that's
  // still unresolved, never silently resolved to the old UI.
  if (radarJourneyIndeterminate) {
    return (
      <div className="flex h-screen items-center justify-center px-6" style={{ background: "var(--bg)" }}>
        <div className="flex flex-col items-center gap-3 text-center max-w-sm">
          <AlertTriangle className="w-6 h-6" style={{ color: "var(--muted)" }} />
          <p className="text-[14.5px]" style={{ color: "var(--sub)" }}>
            No pudimos confirmar la versión más reciente de esta ficha. Reintentando automáticamente…
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />
      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />

        <div className="flex-1 overflow-y-auto scrollbar-thin relative" style={viTheme}>
            {/* Ambient gold glow behind the top of the screen (mobile parity). */}
            <div className="absolute inset-x-0 top-0 h-[380px] pointer-events-none"
                 style={{ background: "linear-gradient(rgba(212,162,76,0.22), rgba(212,162,76,0.06) 50%, rgba(212,162,76,0))" }} />
            <div className="relative max-w-[1000px] mx-auto px-6 py-8 md:px-10">

              {shouldUsePublicApi() ? (
                // Explicit, inviting state for a guest — instead of nothing
                // saying they're logged out until "Guardar en mi lista"
                // quietly did nothing (see handleFollow's own comment).
                <div className="flex items-center gap-2.5 rounded-2xl px-3.5 py-3 mb-4"
                     style={{ background: "rgba(212,162,76,0.08)", border: "1px solid rgba(212,162,76,0.25)" }}>
                  <div className="w-[30px] h-[30px] rounded-[10px] flex items-center justify-center shrink-0" style={{ background: "rgba(212,162,76,0.16)" }}>
                    <Lock className="w-3.5 h-3.5" style={{ color: GOLD }} />
                  </div>
                  <span className="flex-1 text-[12.5px] leading-[17px]" style={{ color: "var(--sub)" }}>{t("subvaluadas.guestBanner.text")}</span>
                  <button onClick={() => { saveOnboardingGoal("company"); router.push("/?auth=1&mode=register"); }}
                          className="text-[12px] font-bold shrink-0" style={{ color: GOLD }}>
                    {t("subvaluadas.guestBanner.cta")}
                  </button>
                </div>
              ) : !isPremium && (
                <div className="flex items-center gap-2.5 rounded-2xl px-3.5 py-3 mb-4"
                     style={{ background: "rgba(212,162,76,0.08)", border: "1px solid rgba(212,162,76,0.25)" }}>
                  <div className="w-[30px] h-[30px] rounded-[10px] flex items-center justify-center shrink-0" style={{ background: "rgba(212,162,76,0.16)" }}>
                    <Lock className="w-3.5 h-3.5" style={{ color: GOLD }} />
                  </div>
                  <span className="flex-1 text-[12.5px] leading-[17px]" style={{ color: "var(--sub)" }}>{t("subvaluadas.freeGate.banner")}</span>
                  <button onClick={() => setPaywallOpen(true)} className="text-[12px] font-bold shrink-0" style={{ color: GOLD }}>
                    {t("subvaluadas.freeGate.bannerCta")}
                  </button>
                </div>
              )}

              {/* Search — one pill field with "Buscar" inside + type-ahead
                  dropdown (mobile parity). */}
              <div className="relative z-20 mb-8">
                <div className="h-[46px] flex items-center gap-2 rounded-full border pl-3.5 pr-[5px]"
                     style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                  <Search className="w-[17px] h-[17px] shrink-0" style={{ color: "var(--muted)" }} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSearch()}
                    onFocus={() => setSearchFocused(true)}
                    onBlur={() => setTimeout(() => setSearchFocused(false), 150)}
                    autoComplete="off"
                    placeholder={t("subvaluadas.search.placeholder")}
                    className="flex-1 min-w-0 text-sm bg-transparent outline-none"
                    style={{ color: "var(--text)" }}
                  />
                  {query && (
                    <button onClick={() => setQuery("")} aria-label="clear">
                      <X className="w-4 h-4" style={{ color: "var(--muted)" }} />
                    </button>
                  )}
                  <button onClick={handleSearch} disabled={!query.trim()}
                          className="h-9 px-3.5 rounded-full text-[12.5px] font-extrabold disabled:opacity-45 shrink-0"
                          style={{ background: "var(--brand-green)", color: "#0A0F1A" }}>
                    {t("subvaluadas.search.button")}
                  </button>
                </div>
                {searchFocused && query.trim().length > 0 && (suggestions.length > 0 || suggestLoading) && (
                  <div className="absolute left-0 right-0 top-[54px] rounded-[20px] overflow-hidden border"
                       style={{ background: "var(--card)", borderColor: "var(--border)", boxShadow: "0 18px 40px -10px rgba(0,0,0,0.55)" }}>
                    {suggestions.length === 0 ? (
                      <div className="py-4 flex justify-center"><Loader2 className="w-5 h-5 animate-spin" style={{ color: GOLD }} /></div>
                    ) : (
                      <div className="max-h-[360px] overflow-y-auto">
                        {suggestions.map((sug, i) => (
                          <button
                            key={sug.ticker}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => pickSuggestion(sug.ticker, sug.name)}
                            className="w-full flex items-center gap-3 px-3.5 py-[11px] text-left hover:bg-white/5 transition-colors"
                            style={{ borderTop: i ? "1px solid var(--border)" : "none" }}
                          >
                            <StockAvatar ticker={sug.ticker} px={34} />
                            <div className="flex-1 min-w-0">
                              <p className="text-[14.5px] font-black truncate" style={{ color: "var(--text)" }}>{sug.ticker}</p>
                              <p className="text-xs truncate mt-px" style={{ color: "var(--muted)" }}>{sug.name}</p>
                            </div>
                            <ArrowRight className="w-4 h-4 shrink-0" style={{ color: "var(--muted)" }} />
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Criterion chips (0-2 active, independently toggleable) */}
              <div className="flex gap-2.5 mb-2.5 -mx-1 px-1">
                {([
                  ["undervalued", "subvaluadas.chips.criterionUndervalued"],
                  ["highQuality", "subvaluadas.chips.criterionHighQuality"],
                ] as [RadarChipCriterion, string][]).map(([c, labelKey]) => {
                  const active = activeCriteria.has(c);
                  return (
                    <button
                      key={c}
                      onClick={() => toggleCriterion(c)}
                      className="shrink-0 px-4 py-2 rounded-full text-sm font-bold border transition-colors"
                      style={active
                        ? { background: GOLD, borderColor: GOLD, color: "#0A0F1A" }
                        : { background: "var(--card)", borderColor: "var(--border)", color: "var(--sub)" }}
                    >
                      {t(labelKey)}
                    </button>
                  );
                })}
              </div>

              {/* Sector chips (single-select, toggle off by clicking again) */}
              <div className="flex gap-2.5 overflow-x-auto pb-2 mb-3 -mx-1 px-1" style={{ scrollbarWidth: "thin" }}>
                {RADAR_CHIP_SECTORS.map((s) => {
                  const active = activeSectorChip === s.value;
                  return (
                    <button
                      key={s.value}
                      onClick={() => handleSectorChipClick(s.value)}
                      className="shrink-0 px-4 py-2 rounded-full text-sm font-bold border transition-colors"
                      style={active
                        ? { background: "var(--brand-green)", borderColor: "var(--brand-green)", color: "#0A0F1A" }
                        : { background: "var(--card)", borderColor: "var(--border)", color: "var(--sub)" }}
                    >
                      {t(`subvaluadas.sectors.${s.labelKey}`)}
                    </button>
                  );
                })}
              </div>

              {(activeSectorChip || activeCriteria.size > 0) && (
                <div className="flex flex-wrap items-center gap-2 mb-6">
                  <span className="text-xs font-bold" style={{ color: "var(--muted)" }}>{t("subvaluadas.chips.activeFilters")}</span>
                  {activeSectorChip && (
                    <span className="text-xs font-bold px-2.5 py-1 rounded-full" style={{ background: "rgba(45,212,191,0.12)", color: TEAL }}>
                      {t(`subvaluadas.sectors.${RADAR_CHIP_SECTORS.find((s) => s.value === activeSectorChip)?.labelKey}`)}
                    </span>
                  )}
                  {Array.from(activeCriteria).map((c) => (
                    <span key={c} className="text-xs font-bold px-2.5 py-1 rounded-full" style={{ background: "rgba(212,162,76,0.12)", color: GOLD }}>
                      {t(c === "undervalued" ? "subvaluadas.chips.criterionUndervalued" : "subvaluadas.chips.criterionHighQuality")}
                    </span>
                  ))}
                  <button onClick={clearRadarChipFilters} className="text-xs font-bold underline ml-1" style={{ color: "var(--muted)" }}>
                    {t("subvaluadas.chips.clearFilters")}
                  </button>
                </div>
              )}

              {activeSectorChip ? (
                <div className="mb-10">
                  {radarDirectoryLoading ? (
                    <div className="flex items-center justify-center py-16"><Loader2 className="w-7 h-7 animate-spin" style={{ color: GOLD }} /></div>
                  ) : radarDirectoryError ? (
                    <div className="rounded-2xl border p-6 text-center" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                      <p className="text-sm" style={{ color: "var(--muted)" }}>{t("subvaluadas.chips.loadError")}</p>
                    </div>
                  ) : chipFilteredResults.length === 0 ? (
                    <div className="rounded-2xl border p-8 text-center" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                      <p className="text-base font-semibold" style={{ color: "var(--sub)" }}>
                        {t("subvaluadas.chips.empty", { sector: t(`subvaluadas.sectors.${RADAR_CHIP_SECTORS.find((s) => s.value === activeSectorChip)?.labelKey}`) })}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {chipFilteredResults.map((r) => (
                        <button
                          key={r.ticker}
                          onClick={() => openTicker(r.ticker)}
                          className="w-full flex items-center gap-4 rounded-2xl border p-4 text-left hover:opacity-90 hover:-translate-y-0.5 transition-all"
                          style={{ borderColor: "var(--border)", background: "var(--card)" }}
                        >
                          <div style={{ width: 44, height: 44 }} className="shrink-0"><StockAvatar ticker={r.ticker} size="md" /></div>
                          <div className="flex-1 min-w-0">
                            <p className="text-base font-black tracking-tight" style={{ color: "var(--text)" }}>{r.ticker}</p>
                            <p className="text-[13px] truncate" style={{ color: "var(--muted)" }}>{r.name}</p>
                          </div>
                          <div className="flex items-center gap-5 shrink-0">
                            <div className="text-right">
                              <p className="text-[10px] font-bold uppercase tracking-wide mb-0.5" style={{ color: "var(--dim)" }}>{t("subvaluadas.chips.priceLabel")}</p>
                              <p className="text-lg font-black tabular-nums" style={{ color: "var(--text)" }}>
                                {r.price !== null ? `$${r.price.toFixed(2)}` : "—"}
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="text-[10px] font-bold uppercase tracking-wide mb-0.5" style={{ color: "var(--dim)" }}>{t("subvaluadas.chips.scoreLabel")}</p>
                              <p className="text-lg font-black tabular-nums" style={{ color: r.score_nuvos !== null ? GOLD : "var(--muted)" }}>
                                {r.score_nuvos !== null ? r.score_nuvos : "—"}
                              </p>
                            </div>
                            {r.valuation_verdict === "undervalued" && r.mos_pct !== null && (
                              <span
                                className="text-[13px] font-black px-2.5 py-1.5 rounded-xl tabular-nums shrink-0"
                                style={{ background: "rgba(45,212,191,0.12)", color: TEAL }}
                              >
                                +{r.mos_pct.toFixed(0)}%
                              </span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : !radarDirectoryLoading && (
                <p className="text-sm text-center py-6 mb-4" style={{ color: "var(--muted)" }}>{t("subvaluadas.chips.sectorPrompt")}</p>
              )}

              {!activeSectorChip && (loading ? (
                <div className="flex items-center justify-center py-24"><Loader2 className="w-8 h-8 animate-spin" style={{ color: GOLD }} /></div>
              ) : limitHit ? (
                <div className="max-w-xl mx-auto rounded-2xl border p-8 text-center" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                  <div className="w-14 h-14 rounded-2xl flex items-center justify-center mx-auto mb-4" style={{ background: "rgba(212,162,76,0.12)" }}>
                    <Lock className="w-7 h-7" style={{ color: GOLD }} />
                  </div>
                  <h2 className="font-bold text-base mb-2" style={{ color: "var(--text)" }}>{t("subvaluadas.freeGate.limitTitle")}</h2>
                  <p className="text-sm mb-5 max-w-sm mx-auto" style={{ color: "var(--muted)" }}>{error || t("subvaluadas.freeGate.limitDesc")}</p>
                  <button onClick={() => setPaywallOpen(true)} className="px-6 py-2.5 rounded-xl text-sm font-bold" style={{ background: GOLD, color: "#0A0F1A" }}>
                    {t("subvaluadas.freeGate.cta")}
                  </button>
                </div>
              ) : error || !data ? (
                <div className="rounded-2xl border p-8 text-center" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
                  <p className="text-sm" style={{ color: "var(--muted)" }}>{error || t("subvaluadas.search.error")}</p>
                </div>
              ) : (
                <>
                  {/* Company hero — no box: big logo in a glowing ring, name,
                      ticker chip + sector · exchange, and the price as the
                      headline number (mobile parity). The diagnostic below
                      no longer repeats name/sector. */}
                  <div className="flex flex-col items-center pt-2.5 pb-6 px-2 text-center">
                    <div className="p-1 rounded-full mb-3.5" style={{ background: "rgba(212,162,76,0.18)", border: "1px solid rgba(212,162,76,0.45)" }}>
                      <StockAvatar ticker={data.ticker} px={72} />
                    </div>
                    <h1 className="w-full text-2xl sm:text-[28px] font-black tracking-tight leading-tight line-clamp-2" style={{ color: "var(--text)" }}>{data.company_name}</h1>
                    <div className="flex items-center justify-center gap-2 mt-2 max-w-full">
                      <span className="px-[9px] py-1 rounded-lg text-xs font-black tracking-[0.5px] shrink-0" style={{ color: GOLD, background: "rgba(212,162,76,0.16)" }}>{data.ticker}</span>
                      <span className="text-[12.5px] leading-[17px] line-clamp-2" style={{ color: "var(--sub)" }}>
                        {data.sector}{data.exchange ? ` · ${data.exchange}` : ""}
                      </span>
                    </div>
                    {data.price !== null && (
                      <div className="flex flex-col items-center mt-[18px]">
                        <span className="text-[44px] leading-[50px] font-black tabular-nums tracking-[-1.5px]" style={{ color: "var(--text)" }}>${data.price.toFixed(2)}</span>
                        {data.change_pct !== null && (
                          <span className="flex items-center gap-1 mt-1.5 rounded-full px-3 py-1.5 text-[13px] font-extrabold tabular-nums"
                                style={{ color: data.change_pct >= 0 ? TEAL : CORAL, background: data.change_pct >= 0 ? "rgba(79,166,149,0.18)" : "rgba(221,110,99,0.18)" }}>
                            {data.change_pct >= 0 ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
                            {data.change_pct >= 0 ? "+" : ""}{data.change_pct.toFixed(2)}% {t("subvaluadas.detail.today")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* CompanyDiagnosticCard — LA ÚNICA tarjeta de valoración
                      de esta pantalla (Diego, "siempre siempre siempre").
                      El viejo panel GQV/DCF y todo su detalle en cascada
                      (FollowAlertPanel legacy, Supuestos, Reverse DCF,
                      Sensibilidad, Modelo Completo, Checklist) quedaron
                      retirados por completo — nunca vuelven a ser
                      alcanzables, ni siquiera como fallback. Cuando el
                      diagnóstico real no está disponible (Premium-only,
                      cargando, o datos insuficientes) se muestra un estado
                      honesto en su lugar, nunca el diseño antiguo. */}
                  {valuationPanelMode === "diagnostic" ? (
                    <CompanyDiagnosticCard
                      data={companyDiagnostic!}
                      locked={!!companyDiagnostic!.locked}
                      onUnlock={() => setPaywallOpen(true)}
                    />
                  ) : valuationPanelMode === "loading" ? (
                    <Card padding="p-10">
                      <div className="flex items-center justify-center">
                        <Loader2 className="w-6 h-6 animate-spin" style={{ color: GOLD }} />
                      </div>
                    </Card>
                  ) : companyDiagnosticError?.status === 403 ? (
                    <Card padding="p-6">
                      <div className="flex items-start gap-3">
                        <Lock className="w-5 h-5 shrink-0 mt-0.5" style={{ color: GOLD }} />
                        <div>
                          <p className="text-[14px] font-bold" style={{ color: "var(--text)" }}>
                            {t("subvaluadas.premiumGate.title")}
                          </p>
                          <p className="text-[13px] mt-1" style={{ color: "var(--sub)" }}>
                            {t("subvaluadas.premiumGate.desc")}
                          </p>
                        </div>
                      </div>
                    </Card>
                  ) : (
                    <Card padding="p-6">
                      <div className="flex items-start gap-3">
                        <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" style={{ color: "var(--muted)" }} />
                        <div>
                          <p className="text-[14px] font-bold" style={{ color: "var(--text)" }}>
                            {t("subvaluadas.valuationUnavailable.title")}
                          </p>
                          <p className="text-[13px] mt-1" style={{ color: "var(--sub)" }}>
                            {t("subvaluadas.valuationUnavailable.subtitle")}
                          </p>
                          {companyDiagnosticError && (
                            <p className="text-[11px] mt-2" style={{ color: "var(--dim)" }}>
                              {t("subvaluadas.valuationUnavailable.debug", {
                                status: companyDiagnosticError.status ?? "?",
                                code: companyDiagnosticError.code ?? "unknown",
                              })}
                            </p>
                          )}
                        </div>
                      </div>
                    </Card>
                  )}

                  <div className="mt-5 flex justify-center">
                    <GeneratedAtNote generatedAt={data.generated_at} />
                  </div>
                  <div className="flex gap-2.5 mt-3">
                    <FollowButton ticker={data.ticker} watchlisted={watchlisted} onFollow={handleFollow} />
                    <AnalyzeButton onAnalyze={handleAnalyze} />
                  </div>
                </>
              ))}

            </div>
          </div>
      </div>

      <ExplainButton
        screen={data ? "oportunidades_resultado" : "oportunidades_intro"}
        context={
          data
            ? {
                ticker: data.ticker,
                company_name: data.company_name,
                price: data.price,
                fair_value_low: data.fair_value_range?.low ?? null,
                fair_value_high: data.fair_value_range?.high ?? null,
                margin_of_safety_pct: data.margin_of_safety_pct,
                intrinsic_value_per_share: data.expected_value_per_share ?? data.intrinsic_value_base,
                wacc_pct: suggestedR,
                growth_pct: suggestedG,
                terminal_growth_pct: suggestedGt,
                summary: data.summary,
              }
            : {
                screen_purpose:
                  "This screen shows whether a stock is cheap or expensive by comparing its " +
                  "current price to its real value, estimated from the company's expected " +
                  "future cash flows (a method called DCF — discounted cash flow). It helps " +
                  "the user decide whether now looks like a good time to buy, letting them " +
                  "adjust their own assumptions for growth and risk (WACC).",
              }
        }
      />

      <PaywallModal visible={paywallOpen} onClose={() => setPaywallOpen(false)} reason={t("subvaluadas.premiumGate.paywallReason")} />
    </div>
  );
}
