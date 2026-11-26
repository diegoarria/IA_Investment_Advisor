"use client";

// REAL production route — Nuvos Radar 2.0, Fase 1 ("Entender el negocio").
// Replaces the single financial-diagnostic screen for Premium users on
// tickers with published editorial content (see
// src/lib/useRadarJourneyQualifies.ts — that's the entry-point check;
// RadarPremiumGate below is the direct-URL safeguard). Unlike the dev-only
// /resumen-preview/ sibling this was adapted from, this route: (a) has no
// admin gate, (b) never reads local previewContent/*.json fixtures — only
// the real public published-content endpoint, (c) uses the real
// auth-aware company-diagnostic call (guest vs. logged-in), not a hardcoded
// "dev-preview-local" guest id.

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { EntenderNegocioPreview } from "@/components/subvaluadas/EntenderNegocioPreview";
import { type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { RadarPremiumGate } from "@/components/subvaluadas/RadarPremiumGate";
import { isGuestUser, getGuestId, useAuthStore } from "@/lib/store";

const shouldUsePublicApi = () => isGuestUser() || !useAuthStore.getState().userId;

export default function RadarEntenderNegocioPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = use(params);
  const ticker = rawTicker.toUpperCase();
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorial, setEditorial] = useState<QualitativeContentDraft | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    setEditorial(null);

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
        const body = res.data;
        if (body) {
          setEditorial({
            ticker,
            review_status: "published",
            is_current: true,
            business_model_summary: body.business_model_summary ?? "",
            moat: (body.moat ?? []) as QualitativeContentDraft["moat"],
            risks: (body.risks ?? []) as QualitativeContentDraft["risks"],
          });
        }
      })
      .catch(() => { /* editorial read failure never blocks the financial ficha */ });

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
        {data && isFullDiagnostic(data) && (
          <EntenderNegocioPreview data={data} editorial={editorial} basePath="/subvaluadas/radar" />
        )}
        {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
      </div>
    </RadarPremiumGate>
  );
}
