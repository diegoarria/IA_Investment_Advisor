"use client";

// REAL production route — Nuvos Radar 2.0, Fase 2 ("Entender las finanzas").
// No editorial-content dependency (same as its dev-only /resumen-preview/
// sibling) — only the real, auth-aware financial-diagnostic data.

import { use, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { screenerApi } from "@/lib/api";
import { isFullDiagnostic, isUsableDiagnosticResponse, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { EntenderFinanzasPreview } from "@/components/subvaluadas/EntenderFinanzasPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { TabNav } from "@/components/subvaluadas/ResumenPreview";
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

const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;
const BASE_PATH = "/subvaluadas/radar";

export default function RadarEntenderFinanzasPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = use(params);
  const ticker = rawTicker.toUpperCase();
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  // Fase 13's generation counter can invalidate the cache mid-flight
  // (logout, login, a tier change, or another screen's quickAnalysis
  // call settling) — see the `!genOk` branch below for why this needs
  // a bounded auto-retry instead of just discarding the result.
  const staleGenRetryScopeRef = useRef<string>("");
  const staleGenRetryCountRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const staleGenScope = `${ticker}:${i18n.language}`;
    if (staleGenRetryScopeRef.current !== staleGenScope) {
      staleGenRetryScopeRef.current = staleGenScope;
      staleGenRetryCountRef.current = 0;
    }
    setData(null);
    setError(null);

    // Fase 13 P0 (seguridad multiusuario, 2026-12-14; endurecido contra
    // carreras, ronda 2): cache + in-flight de-dup keyed by identity AND
    // tier, shared with this company's other 7 phase pages. An identity
    // that hasn't resolved yet (auth restoring) never touches the cache.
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
      return () => { cancelled = true; };
    }

    const tier = useSubscriptionStore.getState().tier;
    const myGen = currentGeneration();
    const cached = getCachedCompanyDiagnostic(identity, tier, ticker, i18n.language);
    if (cached) {
      setData(cached);
      return () => { cancelled = true; };
    }

    let diagPromise = getInFlightCompanyDiagnostic(identity, tier, ticker, i18n.language);
    const isJoiner = !!diagPromise;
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
      // belongs to a session the cache no longer considers current —
      // discard it entirely, never cache it, never show it.
      const genOk = (!isJoiner && result)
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

    return () => {
      cancelled = true;
    };
  }, [ticker, i18n.language, retryKey]);

  const retry = () => {
    const identity = currentDiagnosticIdentity();
    if (identity !== null) {
      clearCachedCompanyDiagnostic(identity, useSubscriptionStore.getState().tier, ticker, i18n.language);
    }
    setRetryKey((k) => k + 1);
  };

  return (
    <RadarPremiumGate ticker={ticker} locked={!!data?.locked} remaining={data?.remaining} active="finanzas" lang={i18n.language}>
      <div className="px-4 py-8">
        <div className="mb-4">
          <TabNav active="finanzas" ticker={ticker} basePath={BASE_PATH} lang={i18n.language} />
        </div>
        {error && (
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
        {!data && !error && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
          </div>
        )}
        {data && isFullDiagnostic(data) && <EntenderFinanzasPreview data={data} basePath={BASE_PATH} />}
        {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
      </div>
    </RadarPremiumGate>
  );
}
