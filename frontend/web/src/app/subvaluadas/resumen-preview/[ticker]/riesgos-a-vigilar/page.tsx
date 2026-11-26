"use client";

// Universal (ticker-agnostic) dev-only prototype route — Nuvos Radar 2.0,
// Fase 6 ("Riesgos a vigilar"), split out of the former combined Fase 5.
// NOT linked from any real navigation, NOT a production route.
//
// Editorial content: tries the real public published-only endpoint first,
// falls back to this ticker's local `previewContent/` fixture (if any)
// only when the real endpoint has nothing yet.
//
// Diego, 2026-11-18 (security pass): the local fixture is now fetched
// from the admin-gated `/api/radar-preview-content` route instead of
// being loaded directly in this client component. This whole segment is
// also gated by layout.tsx (UX only; the route is what protects the
// data, re-verifying admin on every call).

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { VigilarRiesgosPreview } from "@/components/subvaluadas/VigilarRiesgosPreview";
import { type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { fetchLocalPreviewContent } from "@/lib/radarPreviewClient";

type LocalBusiness = { business_model_summary?: string; moat?: unknown[]; risks?: unknown[] };

export default function VigilarRiesgosPreviewPage({ params }: { params: Promise<{ ticker: string }> }) {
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

    screenerApi
      .companyDiagnosticPublic(ticker, "dev-preview-local", i18n.language)
      .then((res) => {
        if (!cancelled) setData(res.data as CompanyDiagnosticData);
      })
      .catch(() => {
        if (!cancelled) setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
      });

    const loadLocalFallback = async () => {
      const local = await fetchLocalPreviewContent(ticker, "business");
      if (cancelled || !local) return;
      const l = local as LocalBusiness;
      setEditorial({
        ticker,
        review_status: "draft",
        is_current: false,
        business_model_summary: l.business_model_summary ?? "",
        moat: (l.moat ?? []) as QualitativeContentDraft["moat"],
        risks: (l.risks ?? []) as QualitativeContentDraft["risks"],
      });
    };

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
            moat: body.moat ?? [],
            risks: body.risks ?? [],
          });
        } else {
          void loadLocalFallback();
        }
      })
      .catch(() => {
        void loadLocalFallback();
      });

    return () => {
      cancelled = true;
    };
  }, [ticker, i18n.language]);

  return (
    <div className="h-screen overflow-y-auto px-4 py-8" style={{ background: "var(--bg)" }}>
      {error && <p className="text-center text-sm" style={{ color: "#ef4444" }}>{error}</p>}
      {!data && !error && (
        <div className="flex justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
        </div>
      )}
      {data && isFullDiagnostic(data) && <VigilarRiesgosPreview data={data} editorial={editorial} />}
      {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
    </div>
  );
}
