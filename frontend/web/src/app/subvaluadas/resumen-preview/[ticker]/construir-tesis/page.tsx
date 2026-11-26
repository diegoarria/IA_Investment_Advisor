"use client";

// Universal (ticker-agnostic) dev-only prototype route — Nuvos Radar 2.0,
// Fase 7 ("Mi tesis" guiada). NOT linked from any real navigation, NOT a
// production route. Distinct from the existing main "Mi tesis" tab's own
// route (`/mi-tesis`), which stays untouched.
//
// Diego, 2026-11-18 (security pass): this route is a REAL personalized
// feature for normal users ("Mi tesis" guiada) and must stay open to
// everyone — it is deliberately NOT behind any admin gate, unlike the
// other 4 phases + Resumen. It previously statically imported 5 tickers'
// draft JSON directly into this client component, which bundled their
// real content (names, real figures) into a public, unauthenticated JS
// chunk — the same bug found and fixed on those other routes, just
// missed here in that pass. Fixed the same way: the local-fixture
// fallback now goes through `fetchLocalPreviewContent()`, which calls
// the admin-gated `/api/radar-preview-content` route. A normal user's
// call to that route is denied server-side (401/403) and the helper
// returns null — indistinguishable, from this component's point of
// view, from "nothing published yet" (the honest empty state below
// handles both the same way). Only an authenticated admin actually gets
// real draft content back. No UI check decides this — the server route
// does, on every call.

import { use, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { screenerApi, qualitativeContentApi } from "@/lib/api";
import { isFullDiagnostic, type CompanyDiagnosticData } from "@/lib/types/companyDiagnostic";
import { ConstruirTesisPreview } from "@/components/subvaluadas/ConstruirTesisPreview";
import { type QualitativeContentDraft } from "@/components/subvaluadas/ResumenPreview";
import { DegradedTickerCard } from "@/components/subvaluadas/DegradedTickerCard";
import { fetchLocalPreviewContent } from "@/lib/radarPreviewClient";

type LocalBusiness = { business_model_summary?: string; moat?: unknown[]; risks?: unknown[] };


export default function ConstruirTesisPreviewPage({ params }: { params: Promise<{ ticker: string }> }) {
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
      // Non-admins are denied server-side (401/403) and get null back —
      // identical, from here, to "nothing published yet". Only an
      // authenticated admin actually receives real draft content.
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
      {data && isFullDiagnostic(data) && <ConstruirTesisPreview data={data} editorial={editorial} />}
      {data && !isFullDiagnostic(data) && <DegradedTickerCard data={data} ticker={ticker} />}
    </div>
  );
}
