"use client";

// REAL production route — Nuvos Radar 2.0, Fase 2 ("Entender las finanzas").
// No editorial-content dependency (same as its dev-only /resumen-preview/
// sibling) — only the real, auth-aware financial-diagnostic data.

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { EntenderFinanzasPreview } from "@/components/subvaluadas/EntenderFinanzasPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { isGuestUser, getGuestId, useAuthStore } from "@/lib/store";

const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;

export default function RadarEntenderFinanzasPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = use(params);
  const ticker = rawTicker.toUpperCase();
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);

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

    return () => {
      cancelled = true;
    };
  }, [ticker, i18n.language]);

  return (
    <RadarPremiumGate ticker={ticker}>
      <div className="h-screen overflow-y-auto px-4 py-8" style={{ background: "var(--bg)" }}>
        {error && <p className="text-center text-sm" style={{ color: "#ef4444" }}>{error}</p>}
        {!data && !error && (
          <div className="flex justify-center py-20">
            <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
          </div>
        )}
        {data && isFullDiagnostic(data) && <EntenderFinanzasPreview data={data} basePath="/subvaluadas/radar" />}
        {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
      </div>
    </RadarPremiumGate>
  );
}
