"use client";

// Universal (ticker-agnostic) dev-only prototype route — Nuvos Radar 2.0,
// Fase 1 ("Entender el negocio"). NOT linked from any real navigation, NOT
// a production route. Diego, 2026-11-15.
//
// Editorial content: tries the real public published-only endpoint first,
// falls back to this ticker's local `previewContent/` fixture (if any)
// only when the real endpoint has nothing yet.
//
// Diego, 2026-11-18 (security pass): the local fixture is now fetched
// from the admin-gated `/api/radar-preview-content` route instead of
// being loaded directly in this client component — the old direct call
// bundled real draft JSON into a public, unauthenticated JS chunk. This
// whole segment is also gated by layout.tsx (UX only; the route is what
// actually protects the data, re-verifying admin on every call).

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Globe, Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { EntenderNegocioPreview } from "@/components/subvaluadas/EntenderNegocioPreview";
import { type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { fetchLocalPreviewContent } from "@/lib/radarPreviewClient";
import { useLanguageStore } from "@/lib/store";

// TEMPORARY dev-only ES/EN toggle for reviewing this preview's translation
// pass — Diego, 2026-11-25. Remove once reviewed; not meant to ship.
function TempLanguageToggle() {
  const { language, setLanguage } = useLanguageStore();
  return (
    <button
      onClick={() => setLanguage(language === "es" ? "en" : "es")}
      className="fixed top-3 right-3 z-50 h-9 px-3 flex items-center justify-center gap-1.5 rounded-full border text-[11px] font-bold shadow-md"
      style={{ borderColor: "var(--border)", background: "var(--card)", color: "var(--sub)" }}
    >
      <Globe className="w-3.5 h-3.5" />
      {language === "es" ? "ES → EN" : "EN → ES"}
    </button>
  );
}

type LocalBusiness = {
  business_model_summary?: string; business_model_summary_en?: string;
  sells_summary?: string; sells_summary_en?: string;
  customers_summary?: string; customers_summary_en?: string;
  moat_summary?: string; moat_summary_en?: string;
  moat?: unknown[]; risks?: unknown[];
};

export default function EntenderNegocioPreviewPage({ params }: { params: Promise<{ ticker: string }> }) {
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
        business_model_summary_en: l.business_model_summary_en,
        sells_summary: l.sells_summary,
        sells_summary_en: l.sells_summary_en,
        customers_summary: l.customers_summary,
        customers_summary_en: l.customers_summary_en,
        moat_summary: l.moat_summary,
        moat_summary_en: l.moat_summary_en,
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
      <TempLanguageToggle />
      {error && <p className="text-center text-sm" style={{ color: "#ef4444" }}>{error}</p>}
      {!data && !error && (
        <div className="flex justify-center py-20">
          <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--muted)" }} />
        </div>
      )}
      {data && isFullDiagnostic(data) && <EntenderNegocioPreview data={data} editorial={editorial} />}
      {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
    </div>
  );
}
