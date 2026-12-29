"use client";

// REAL production route — Nuvos Radar 2.0, Resumen (the hub of the 7-phase
// journey). Replaces the single financial-diagnostic screen for Premium
// users on tickers with published editorial content. No admin gate, no
// local previewContent/*.json fixtures — only the real public
// published-only editorial endpoint and the real auth-aware
// company-diagnostic call.

import { use, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, isUsableDiagnosticResponse, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { ResumenPreview, TabNav, type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarEditorialOnlyFallback, hasEditorialContent } from "@/components/subvaluadas/RadarEditorialOnlyFallback";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { mapQualitativeContentToEditorial } from "@/lib/mapQualitativeContentToEditorial";
import { isGuestUser, getGuestId, useAuthStore, useSubscriptionStore } from "@/lib/store";
import { currentDiagnosticIdentity } from "@/lib/radarCacheIdentity";
import {
  getCachedCompanyDiagnostic,
  clearCachedCompanyDiagnostic,
  getInFlightCompanyDiagnostic,
  setInFlightCompanyDiagnostic,
  currentGeneration,
  commitCompanyDiagnosticIfCurrent,
  isGenerationCurrent,
} from "@/lib/radarDiagnosticCache";
import {
  getCachedQualitativeContent,
  setCachedQualitativeContent,
  clearCachedQualitativeContent,
  getInFlightQualitativeContent,
  setInFlightQualitativeContent,
} from "@/lib/radarEditorialCache";

const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;
const BASE_PATH = "/subvaluadas/radar";

export default function RadarResumenPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = use(params);
  const ticker = rawTicker.toUpperCase();
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorial, setEditorial] = useState<QualitativeContentDraft | null>(null);
  const [leadership, setLeadership] = useState<unknown | null>(null);
  const [industry, setIndustry] = useState<unknown | null>(null);
  const [contentLoading, setContentLoading] = useState(true);
  // 2026-12-07 P0 ("el usuario puede quedarse sin Radar porque falle un
  // diagnóstico financiero" — unacceptable): a manual retry re-runs both
  // independent fetches without a full page reload. Bumping this is the
  // effect's own re-trigger — see its dependency array below.
  const [retryKey, setRetryKey] = useState(0);
  // Fase 13's generation counter can invalidate the cache mid-flight
  // (logout, login, a tier change, or another screen's quickAnalysis
  // call settling) — see the `!genOk` branch below for why this needs
  // a bounded auto-retry instead of just discarding the result.
  const staleGenRetryScopeRef = useRef<string>("");
  const staleGenRetryCountRef = useRef(0);

  // Fase 13 P0 (seguridad multiusuario, 2026-12-14): an explicit
  // "Reintentar" must never replay a cached hit for THIS identity —
  // clear both entries first, THEN bump retryKey.
  const retry = () => {
    const identity = currentDiagnosticIdentity();
    if (identity !== null) {
      clearCachedCompanyDiagnostic(identity, useSubscriptionStore.getState().tier, ticker, i18n.language);
    }
    clearCachedQualitativeContent(ticker);
    setRetryKey((k) => k + 1);
  };

  useEffect(() => {
    let cancelled = false;
    const staleGenScope = `${ticker}:${i18n.language}`;
    if (staleGenRetryScopeRef.current !== staleGenScope) {
      staleGenRetryScopeRef.current = staleGenScope;
      staleGenRetryCountRef.current = 0;
    }
    setData(null);
    setError(null);
    setEditorial(null);
    setLeadership(null);
    setIndustry(null);
    setContentLoading(true);

    // Fase 13 P0 (seguridad multiusuario, 2026-12-14; endurecido contra
    // carreras, ronda 2, mismo día): the cache (and its in-flight de-
    // dup) is keyed by the real user/guest identity AND the current
    // tier — company-diagnostic's `locked`/AI-narrative fields vary by
    // both (see radarDiagnosticCache.ts's own docstring). An identity
    // that hasn't resolved yet (auth restoration still in flight) is
    // NEVER treated as "guest" — this one attempt just skips the cache
    // entirely rather than risk caching a personalized response under
    // the wrong bucket.
    const identity = currentDiagnosticIdentity();
    if (identity === null) {
      const apiMode = shouldUsePublicApi() ? "public" : "private";
      const diagReq = apiMode === "public"
        ? screenerApi.companyDiagnosticPublic(ticker, getGuestId(), i18n.language)
        : screenerApi.companyDiagnostic(ticker, i18n.language);
      diagReq
        .then((res) => {
          if (cancelled) return;
          if (isUsableDiagnosticResponse(res.data)) setData(res.data);
          else setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
        })
        .catch(() => {
          if (!cancelled) setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
        });
    } else {
      const tier = useSubscriptionStore.getState().tier;
      // Captured right after identity/tier resolve — any invalidation
      // (logout, login, tier change, quickAnalysis) that happens while
      // this request is in flight advances the generation past this
      // value, and commitCompanyDiagnosticIfCurrent below will refuse
      // to write a result captured under it, no matter how late it
      // arrives.
      const myGen = currentGeneration();
      const cachedDiag = getCachedCompanyDiagnostic(identity, tier, ticker, i18n.language);
      if (cachedDiag) {
        setData(cachedDiag);
      } else {
        let diagPromise = getInFlightCompanyDiagnostic(identity, tier, ticker, i18n.language);
        const isDiagJoiner = !!diagPromise;
        if (!diagPromise) {
          const apiMode = shouldUsePublicApi() ? "public" : "private";
          const diagReq = apiMode === "public"
            ? screenerApi.companyDiagnosticPublic(ticker, getGuestId(), i18n.language)
            : screenerApi.companyDiagnostic(ticker, i18n.language);
          diagPromise = diagReq
            .then((res) => (isUsableDiagnosticResponse(res.data) ? res.data : null))
            .catch(() => null);
          setInFlightCompanyDiagnostic(identity, tier, ticker, i18n.language, diagPromise);
        }
        diagPromise.then((result) => {
          if (cancelled) return;
          // The core race guard: a stale generation means this result
          // belongs to a session the cache no longer considers current
          // — discard it entirely, never cache it, never show it.
          const genOk = (!isDiagJoiner && result)
            ? commitCompanyDiagnosticIfCurrent(myGen, identity, tier, ticker, i18n.language, result)
            : isGenerationCurrent(myGen);
          if (!genOk) {
            // The result is real and correct, but arrived after this
            // identity/tier's cache was invalidated — it must never be
            // shown or cached (that's exactly the cross-user/cross-tier
            // leak this generation counter exists to prevent). The cache
            // for the CURRENT generation is empty either way, so a fresh
            // fetch is now safe — retry once automatically (capped, so a
            // pathological repeated-invalidation storm degrades to a
            // normal retryable error instead of looping forever) rather
            // than leaving data/error both null forever (an indefinite
            // spinner with no error and no way to recover).
            if (staleGenRetryCountRef.current < 2) {
              staleGenRetryCountRef.current += 1;
              setRetryKey((k) => k + 1);
            } else {
              setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
            }
            return;
          }
          // A 200 with a null/empty/malformed body is a failure too — treat it
          // the same way a rejected request is treated, so it can never fall
          // into a no-data/no-error state (an infinite spinner with no retry).
          if (result) setData(result);
          else setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
        });
      }
    }

    const cachedEditorial = getCachedQualitativeContent(ticker);
    if (cachedEditorial !== null) {
      const body = cachedEditorial as { leadership?: unknown; industry?: unknown } | null;
      const editorial = mapQualitativeContentToEditorial(ticker, cachedEditorial);
      if (editorial) setEditorial(editorial);
      if (body?.leadership) setLeadership(body.leadership);
      if (body?.industry) setIndustry(body.industry);
      setContentLoading(false);
    } else {
      let editPromise = getInFlightQualitativeContent(ticker) as Promise<{ ok: boolean; data: unknown }> | null;
      const isEditJoiner = !!editPromise;
      if (!editPromise) {
        // `ok` distinguishes "fetched successfully, genuinely no content
        // yet" (data: null, SAFE to cache) from "the fetch itself failed"
        // (never cached — a transient failure must retry on next visit,
        // never be frozen in as if it were a real empty result).
        editPromise = qualitativeContentApi.get(ticker)
          .then((res) => ({ ok: true, data: res.data }))
          .catch(() => ({ ok: false, data: null }));
        setInFlightQualitativeContent(ticker, editPromise);
      }
      editPromise
        .then(({ ok, data }) => {
          if (cancelled) return;
          if (ok && !isEditJoiner) setCachedQualitativeContent(ticker, data);
          const body = data as { leadership?: unknown; industry?: unknown } | null;
          const editorial = mapQualitativeContentToEditorial(ticker, data as Parameters<typeof mapQualitativeContentToEditorial>[1]);
          if (editorial) setEditorial(editorial);
          if (body?.leadership) setLeadership(body.leadership);
          if (body?.industry) setIndustry(body.industry);
        })
        .finally(() => { if (!cancelled) setContentLoading(false); });
    }

    return () => {
      cancelled = true;
    };
  }, [ticker, i18n.language, retryKey]);

  // The financial-diagnostic call failing must never hide editorial
  // content that loaded successfully in parallel — see
  // RadarEditorialOnlyFallback's own doc comment (Etapa B, 2026-11-30).
  const hasFallbackContent = hasEditorialContent(editorial) || !!leadership || !!industry;

  // 2026-12-07 P0 (AAPL incident — both the diagnostic AND the editorial
  // read failed in the same visit, landing on a bare red line with no
  // TabNav, no Resumen shell, nothing else): `ticker` is a route param,
  // known synchronously before either fetch even starts — TabNav's own
  // render has NEVER actually depended on `data`/`editorial` succeeding,
  // only on where it happened to be CALLED FROM inside this file's
  // conditionals, which is exactly the bug-prone pattern this closes.
  // Rendered here ONCE, unconditionally, outside every branch below, so
  // there is no longer a code path in this page that can omit it — the
  // 8 success/fallback components below no longer render their own
  // (removed in this same pass; see ResumenPreview.tsx's own history).
  return (
    <RadarPremiumGate ticker={ticker} locked={!!data?.locked} remaining={data?.remaining} active="resumen" lang={i18n.language}>
      <div className="px-4 py-8">
        <div className="mb-4">
          <TabNav active="resumen" ticker={ticker} basePath={BASE_PATH} lang={i18n.language} />
        </div>
        {!data && error && contentLoading && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
          </div>
        )}
        {!data && error && !contentLoading && hasFallbackContent && (
          <RadarEditorialOnlyFallback
            ticker={ticker}
            diagnosticErrorNote={error}
            editorial={editorial}
            leadership={leadership}
            industry={industry}
          />
        )}
        {!data && error && !contentLoading && !hasFallbackContent && (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <p className="text-sm" style={{ color: "#ef4444" }}>{error}</p>
            <p className="text-[12.5px] max-w-sm" style={{ color: "var(--sub)" }}>
              Puedes reintentar, o abrir cualquiera de las otras fases arriba — cada una carga sus propios datos de forma independiente.
            </p>
            <button
              type="button"
              onClick={retry}
              className="flex items-center gap-1.5 rounded-full px-4 py-2 text-[12.5px] font-bold"
              style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}
            >
              <RefreshCw className="w-3.5 h-3.5" /> Reintentar
            </button>
          </div>
        )}
        {!data && !error && !contentLoading && hasFallbackContent && (
          <RadarEditorialOnlyFallback
            ticker={ticker}
            editorial={editorial}
            leadership={leadership}
            industry={industry}
          />
        )}
        {!data && !error && (contentLoading || !hasFallbackContent) && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
          </div>
        )}
        {data && isFullDiagnostic(data) && (
          <ResumenPreview
            data={data}
            editorial={editorial}
            leadership={leadership as Parameters<typeof ResumenPreview>[0]["leadership"]}
            industry={industry as Parameters<typeof ResumenPreview>[0]["industry"]}
            basePath={BASE_PATH}
          />
        )}
        {/* A "degraded-but-successful" diagnostic (no valuation computed) must
            not hide real published editorial content either — same P0
            availability principle as the reject-case branch above, just for
            the other way a diagnostic can come back incomplete. */}
        {data && !isFullDiagnostic(data) && hasFallbackContent && (
          <RadarEditorialOnlyFallback
            ticker={ticker}
            diagnosticErrorNote={`No encontramos una ficha financiera completa para ${ticker} en este momento.`}
            editorial={editorial}
            leadership={leadership}
            industry={industry}
          />
        )}
        {data && !isFullDiagnostic(data) && !hasFallbackContent && <DegradedTickerCard data={data} ticker={ticker} />}
      </div>
    </RadarPremiumGate>
  );
}
