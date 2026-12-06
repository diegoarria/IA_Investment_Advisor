"use client";

// REAL production route — Nuvos Radar 2.0, Resumen (the hub of the 7-phase
// journey). Replaces the single financial-diagnostic screen for Premium
// users on tickers with published editorial content. No admin gate, no
// local previewContent/*.json fixtures — only the real public
// published-only editorial endpoint and the real auth-aware
// company-diagnostic call.

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { ResumenPreview, type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarEditorialOnlyFallback, hasEditorialContent } from "@/components/subvaluadas/RadarEditorialOnlyFallback";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { mapQualitativeContentToEditorial } from "@/lib/mapQualitativeContentToEditorial";
import { isGuestUser, getGuestId, useAuthStore } from "@/lib/store";

const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;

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
        if (!cancelled) setData(res.data as CompanyDiagnosticData);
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
  }, [ticker, i18n.language]);

  // The financial-diagnostic call failing must never hide editorial
  // content that loaded successfully in parallel — see
  // RadarEditorialOnlyFallback's own doc comment (Etapa B, 2026-11-30).
  const hasFallbackContent = hasEditorialContent(editorial) || !!leadership || !!industry;

  return (
    <RadarPremiumGate ticker={ticker}>
      <div className="px-4 py-8">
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
            active="resumen"
            basePath="/subvaluadas/radar"
          />
        )}
        {!data && error && !contentLoading && !hasFallbackContent && (
          <p className="text-center text-sm" style={{ color: "#ef4444" }}>{error}</p>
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
            basePath="/subvaluadas/radar"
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
            active="resumen"
            basePath="/subvaluadas/radar"
          />
        )}
        {data && !isFullDiagnostic(data) && !hasFallbackContent && <DegradedTickerCard data={data} ticker={ticker} active="resumen" basePath="/subvaluadas/radar" />}
      </div>
    </RadarPremiumGate>
  );
}
