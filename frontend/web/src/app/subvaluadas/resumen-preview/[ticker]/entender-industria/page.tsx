"use client";

// Universal (ticker-agnostic) dev-only prototype route — Nuvos Radar 2.0,
// Fase 4 ("Entender la industria"). NOT linked from any real navigation,
// NOT a production route. Diego, 2026-11-15.
//
// Industry content: tries the real public published-only endpoint first,
// falls back to this ticker's local `previewContent/industry/` fixture
// (if any) only when the real endpoint has nothing yet.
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
import { EntenderIndustriaPreview } from "@/components/subvaluadas/EntenderIndustriaPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { fetchLocalPreviewContent } from "@/lib/radarPreviewClient";

export default function EntenderIndustriaPreviewPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = use(params);
  const ticker = rawTicker.toUpperCase();
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [industry, setIndustry] = useState<unknown | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    setIndustry(null);

    screenerApi
      .companyDiagnosticPublic(ticker, "dev-preview-local", i18n.language)
      .then((res) => {
        if (!cancelled) setData(res.data as CompanyDiagnosticData);
      })
      .catch(() => {
        if (!cancelled) setError(`No se pudo cargar el diagnóstico financiero real de ${ticker}.`);
      });

    const loadLocalFallback = async () => {
      const local = await fetchLocalPreviewContent(ticker, "industry");
      if (!cancelled && local) setIndustry(local);
    };

    qualitativeContentApi
      .get(ticker)
      .then((res) => {
        if (cancelled) return;
        const body = res.data as { industry?: unknown } | null;
        if (body?.industry) {
          setIndustry(body.industry);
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
      {data && isFullDiagnostic(data) && (
        <EntenderIndustriaPreview data={data} industry={industry as Parameters<typeof EntenderIndustriaPreview>[0]["industry"]} />
      )}
      {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
    </div>
  );
}
