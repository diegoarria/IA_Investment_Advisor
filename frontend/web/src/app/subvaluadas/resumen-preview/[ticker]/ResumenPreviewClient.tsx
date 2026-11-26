"use client";

// The actual "Resumen" preview UI — split out of page.tsx so that file
// can become a Server Component that runs the admin gate first (see
// src/lib/radarPreviewAdminGate.tsx) without needing a segment-level
// layout.tsx (which would also catch sibling routes like
// construir-tesis/, wrongly admin-gating that personalized user feature
// too). Everything below is unchanged from before this split.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { ResumenPreview, type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { fetchLocalPreviewContent } from "@/lib/radarPreviewClient";

type LocalBusiness = { business_model_summary?: string; moat?: unknown[]; risks?: unknown[] };

export default function ResumenPreviewClient({ ticker }: { ticker: string }) {
  const { i18n } = useTranslation();
  const [data, setData] = useState<CompanyDiagnosticData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editorial, setEditorial] = useState<QualitativeContentDraft | null>(null);
  const [leadership, setLeadership] = useState<unknown | null>(null);
  const [industry, setIndustry] = useState<unknown | null>(null);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError(null);
    setEditorial(null);
    setLeadership(null);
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
      const [local, localLeadership, localIndustry] = await Promise.all([
        fetchLocalPreviewContent(ticker, "business"),
        fetchLocalPreviewContent(ticker, "leadership"),
        fetchLocalPreviewContent(ticker, "industry"),
      ]);
      if (cancelled) return;
      if (local) {
        const l = local as LocalBusiness;
        setEditorial({
          ticker,
          review_status: "draft",
          is_current: false,
          business_model_summary: l.business_model_summary ?? "",
          moat: (l.moat ?? []) as QualitativeContentDraft["moat"],
          risks: (l.risks ?? []) as QualitativeContentDraft["risks"],
        });
      }
      if (localLeadership) setLeadership(localLeadership);
      if (localIndustry) setIndustry(localIndustry);
    };

    qualitativeContentApi
      .get(ticker)
      .then((res) => {
        if (cancelled) return;
        const body = res.data as { business_model_summary?: string; moat?: unknown[]; risks?: unknown[]; leadership?: unknown; industry?: unknown } | null;
        if (body) {
          setEditorial({
            ticker,
            review_status: "published",
            is_current: true,
            business_model_summary: body.business_model_summary ?? "",
            moat: (body.moat ?? []) as QualitativeContentDraft["moat"],
            risks: (body.risks ?? []) as QualitativeContentDraft["risks"],
          });
          if (body.leadership) setLeadership(body.leadership);
          if (body.industry) setIndustry(body.industry);
        } else {
          void loadLocalFallback();
        }
      })
      .catch(() => {
        /* Real editorial read failure never blocks the financial ficha —
           same resilience discipline as the rest of this codebase. Still
           worth trying the local fixture before giving up entirely. */
        void loadLocalFallback();
      });

    return () => {
      cancelled = true;
    };
  }, [ticker, i18n.language]);

  return (
    <div className="h-screen overflow-y-auto px-4 py-8" style={{ background: "var(--bg)" }}>
      <div className="max-w-[1180px] mx-auto mb-4 text-center">
        <p className="text-[11px] font-black uppercase tracking-wide" style={{ color: "var(--muted)" }}>
          Prototipo interno — Nuevo Resumen de Nuvos Radar
        </p>
      </div>
      {error && <p className="text-center text-sm" style={{ color: "#ef4444" }}>{error}</p>}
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
        />
      )}
      {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
    </div>
  );
}
