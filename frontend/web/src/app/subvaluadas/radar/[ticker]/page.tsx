"use client";

// REAL production route — Nuvos Radar 2.0, Resumen (the hub of the 7-phase
// journey). Replaces the single financial-diagnostic screen for Premium
// users on tickers with published editorial content. No admin gate, no
// local previewContent/*.json fixtures — only the real public
// published-only editorial endpoint and the real auth-aware
// company-diagnostic call.

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2, RefreshCw } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, isUsableDiagnosticResponse, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { ResumenPreview, TabNav, type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarEditorialOnlyFallback, hasEditorialContent } from "@/components/subvaluadas/RadarEditorialOnlyFallback";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { mapQualitativeContentToEditorial } from "@/lib/mapQualitativeContentToEditorial";
import { isGuestUser, getGuestId, useAuthStore } from "@/lib/store";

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

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    setEditorial(null);
    setLeadership(null);
    setIndustry(null);
    setContentLoading(true);

    const diagReq = shouldUsePublicApi()
      ? screenerApi.companyDiagnosticPublic(ticker, getGuestId(), i18n.language)
      : screenerApi.companyDiagnostic(ticker, i18n.language);
    diagReq
      .then((res) => {
        if (cancelled) return;
        // A 200 with a null/empty/malformed body is a failure too — treat it
        // the same way a rejected request is treated, so it can never fall
        // into a no-data/no-error state (an infinite spinner with no retry).
        if (isUsableDiagnosticResponse(res.data)) setData(res.data);
        else setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
      })
      .catch(() => {
        if (!cancelled) setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
      });

    qualitativeContentApi
      .get(ticker)
      .then((res) => {
        if (cancelled) return;
        const body = res.data as { leadership?: unknown; industry?: unknown } | null;
        const editorial = mapQualitativeContentToEditorial(ticker, res.data);
        if (editorial) setEditorial(editorial);
        if (body?.leadership) setLeadership(body.leadership);
        if (body?.industry) setIndustry(body.industry);
      })
      .catch(() => { /* editorial read failure never blocks the financial ficha */ })
      .finally(() => { if (!cancelled) setContentLoading(false); });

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
    <RadarPremiumGate ticker={ticker}>
      <div className="px-4 py-8">
        <div className="mb-4">
          <TabNav active="resumen" ticker={ticker} basePath={BASE_PATH} />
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
              onClick={() => setRetryKey((k) => k + 1)}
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
