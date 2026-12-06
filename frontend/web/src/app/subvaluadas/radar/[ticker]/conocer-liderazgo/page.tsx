"use client";

// REAL production route — Nuvos Radar 2.0, Fase 3 ("Conocer a quienes
// dirigen"). Leadership content from the real public published-only
// endpoint only — no local fixture fallback (production has none).

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { ConocerLiderazgoPreview } from "@/components/subvaluadas/ConocerLiderazgoPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarEditorialOnlyFallback } from "@/components/subvaluadas/RadarEditorialOnlyFallback";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { isGuestUser, getGuestId, useAuthStore } from "@/lib/store";

const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;

export default function RadarConocerLiderazgoPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = use(params);
  const ticker = rawTicker.toUpperCase();
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leadership, setLeadership] = useState<unknown | null>(null);
  const [contentLoading, setContentLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    setLeadership(null);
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
        const body = res.data as { leadership?: unknown } | null;
        if (body?.leadership) setLeadership(body.leadership);
      })
      .catch(() => { /* ignore */ })
      .finally(() => { if (!cancelled) setContentLoading(false); });

    return () => {
      cancelled = true;
    };
  }, [ticker, i18n.language]);

  return (
    <RadarPremiumGate ticker={ticker}>
      <div className="px-4 py-8">
        {!data && error && contentLoading && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
          </div>
        )}
        {!data && error && !contentLoading && !!leadership && (
          <RadarEditorialOnlyFallback ticker={ticker} diagnosticErrorNote={error} leadership={leadership} active="lideres" basePath="/subvaluadas/radar" />
        )}
        {!data && error && !contentLoading && !leadership && (
          <p className="text-center text-sm" style={{ color: "#ef4444" }}>{error}</p>
        )}
        {!data && !error && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
          </div>
        )}
        {data && isFullDiagnostic(data) && (
          <ConocerLiderazgoPreview
            data={data}
            leadership={leadership as Parameters<typeof ConocerLiderazgoPreview>[0]["leadership"]}
            basePath="/subvaluadas/radar"
          />
        )}
        {/* A "degraded-but-successful" diagnostic (no valuation computed) must
            not hide real published leadership content either — same P0
            availability principle as the reject-case branch above, just for
            the other way a diagnostic can come back incomplete. */}
        {data && !isFullDiagnostic(data) && !!leadership && (
          <RadarEditorialOnlyFallback
            ticker={ticker}
            diagnosticErrorNote={`No encontramos una ficha financiera completa para ${ticker} en este momento.`}
            leadership={leadership}
            active="lideres"
            basePath="/subvaluadas/radar"
          />
        )}
        {data && !isFullDiagnostic(data) && !leadership && <DegradedTickerCard data={data} ticker={ticker} active="lideres" basePath="/subvaluadas/radar" />}
      </div>
    </RadarPremiumGate>
  );
}
