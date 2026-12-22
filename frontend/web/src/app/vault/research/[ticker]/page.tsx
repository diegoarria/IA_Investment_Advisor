"use client";

// Nuvos Vault — Fase D.4: Research (detail). Consumes GET /api/vault/
// research?ticker=... via `vaultApi.getResearchDetail()` — the full
// per-ticker contract (my_thesis/thesis_history/thesis_history_total,
// kept under personal keys, vs. nuvos_draft/valuation, kept under global
// keys). "Mi tesis" and "Análisis de Nuvos" are rendered as two visually
// distinct blocks (different border/background treatment) and NEVER
// merged — a global draft or valuation is never presented as the user's
// own opinion. Each is independently available/empty: a missing personal
// thesis never hides an available global valuation, and vice versa.
//
// Guardados here is a read-only preview of saved_documents (VaultItem[]
// already scoped to this ticker by the backend) with a link out to the
// full, unmodified CRUD at /vault/guardados — never a second management
// surface for library_items.

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft, BookOpen, Sparkles, Archive, Loader2, ExternalLink, ChevronDown, ChevronUp, Link2,
} from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState } from "@/components/ui";
import VaultClaimsList from "@/components/vault/VaultClaimsList";
import { useAuthStore } from "@/lib/store";
import { vaultApi, type VaultResearchDetailResponse } from "@/lib/api";

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

const CONFIDENCE_TONE: Record<string, "positive" | "warning" | "neutral"> = {
  high: "positive", medium: "warning", low: "neutral",
};

export default function VaultResearchDetailPage() {
  const params = useParams<{ ticker: string }>();
  const ticker = (params?.ticker || "").toString().toUpperCase();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState<VaultResearchDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const fetchDetail = () => {
    setLoading(true);
    setError(false);
    vaultApi.getResearchDetail(ticker)
      .then((res) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (authRestoring || !isAuthenticated) return;
    fetchDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authRestoring, isAuthenticated, ticker]);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

  if (authRestoring) return null;
  if (!isAuthenticated) return null;

  const olderVersions = data?.thesis_history.filter((v) => v.id !== data.my_thesis?.id) ?? [];
  const hiddenVersions = data ? Math.max(0, data.thesis_history_total - data.thesis_history.length) : 0;

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />

      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />

        <main className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 py-8 space-y-5">

            <button
              onClick={() => router.push("/vault/research")}
              className="flex items-center gap-1 text-[11.5px] font-semibold"
              style={{ color: "var(--muted)" }}
            >
              <ArrowLeft className="w-3 h-3" /> {t("vault.research.title")}
            </button>

            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2.5">
                <BookOpen className="w-5 h-5" style={{ color: "var(--brand-green-l)" }} />
                <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{ticker}</h1>
              </div>
              <button
                onClick={() => router.push("/vault/decisions")}
                className="text-[11.5px] font-semibold"
                style={{ color: "var(--brand-green-l)" }}
              >
                {t("vault.research.detail.decisionsLink")}
              </button>
            </div>

            {loading ? (
              <div className="flex items-center gap-2 py-10 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.research.detail.loading")}</span>
              </div>
            ) : error || !data ? (
              <ErrorState description={t("vault.research.detail.loadError")} onRetry={fetchDetail} />
            ) : (
              <>
                {/* ── Mi tesis — personal, prominent treatment ── */}
                <Card padding="p-4" className="space-y-3">
                  <h2 className="text-[13.5px] font-bold" style={{ color: "var(--text)" }}>
                    {t("vault.research.detail.myThesis.title")}
                  </h2>

                  {!data.my_thesis ? (
                    <EmptyState
                      title={t("vault.research.detail.myThesis.empty", { ticker })}
                      className="p-5"
                      action={{
                        label: t("vault.research.detail.myThesis.createCta"),
                        onClick: () => router.push(`/subvaluadas/radar/${encodeURIComponent(ticker)}/construir-tesis`),
                      }}
                    />
                  ) : (
                    <div className="space-y-3">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Badge tone="accent">v{data.my_thesis.version}</Badge>
                        <Badge tone="positive">{t("vault.research.detail.myThesis.current")}</Badge>
                      </div>
                      <p className="text-[13px] leading-relaxed" style={{ color: "var(--text)" }}>
                        {data.my_thesis.thesis_summary}
                      </p>
                      <p className="text-[10.5px]" style={{ color: "var(--muted)" }}>
                        {data.my_thesis.edited_at
                          ? t("vault.research.detail.myThesis.updatedAt", { date: formatDate(data.my_thesis.edited_at, i18n.language) })
                          : t("vault.research.detail.myThesis.createdAt", { date: formatDate(data.my_thesis.created_at, i18n.language) })}
                      </p>
                      <button
                        onClick={() => router.push(`/vault/connections/thesis_version/${encodeURIComponent(data.my_thesis!.id)}`)}
                        className="flex items-center gap-1 text-[10.5px] font-semibold"
                        style={{ color: "var(--brand-green-l)" }}
                      >
                        <Link2 className="w-2.5 h-2.5" />
                        {t("vault.research.detail.myThesis.viewConnections")}
                      </button>

                      {data.my_thesis.strengths.length > 0 && (
                        <div>
                          <p className="text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                            {t("vault.research.detail.myThesis.strengths")}
                          </p>
                          <VaultClaimsList claims={data.my_thesis.strengths} />
                        </div>
                      )}
                      {data.my_thesis.key_risks.length > 0 && (
                        <div>
                          <p className="text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                            {t("vault.research.detail.myThesis.risks")}
                          </p>
                          <VaultClaimsList claims={data.my_thesis.key_risks} />
                        </div>
                      )}
                      {data.my_thesis.critical_variables.length > 0 && (
                        <div>
                          <p className="text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                            {t("vault.research.detail.myThesis.criticalVariables")}
                          </p>
                          <VaultClaimsList claims={data.my_thesis.critical_variables} />
                        </div>
                      )}
                      {data.my_thesis.invalidation_events.length > 0 && (
                        <div>
                          <p className="text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                            {t("vault.research.detail.myThesis.invalidation")}
                          </p>
                          <VaultClaimsList claims={data.my_thesis.invalidation_events} />
                        </div>
                      )}
                    </div>
                  )}

                  {olderVersions.length > 0 && (
                    <div className="pt-2 border-t" style={{ borderColor: "var(--border)" }}>
                      <button
                        onClick={() => setHistoryOpen((v) => !v)}
                        className="flex items-center gap-1 text-[11.5px] font-semibold"
                        style={{ color: "var(--brand-green-l)" }}
                      >
                        {t("vault.research.detail.myThesis.history")}
                        {historyOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>
                      {historyOpen && (
                        <div className="mt-2 space-y-2">
                          {olderVersions.map((v) => (
                            <div key={v.id} className="rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
                              <div className="flex items-center gap-1.5 mb-1">
                                <Badge tone="neutral">v{v.version}</Badge>
                                <span className="text-[10.5px]" style={{ color: "var(--muted)" }}>
                                  {formatDate(v.edited_at ?? v.created_at, i18n.language)}
                                </span>
                              </div>
                              <p className="text-[12px] leading-snug line-clamp-2" style={{ color: "var(--sub)" }}>{v.thesis_summary}</p>
                            </div>
                          ))}
                          {hiddenVersions > 0 && (
                            <p className="text-[11px]" style={{ color: "var(--muted)" }}>
                              {t("vault.research.detail.myThesis.moreVersions", { count: hiddenVersions })}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </Card>

                {/* ── Análisis de Nuvos — global, visually distinct, read-only ── */}
                <Card padding="p-4" className="space-y-3" style={{ borderColor: "var(--border-s)" }}>
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4" style={{ color: "var(--accent-l)" }} />
                    <h2 className="text-[13.5px] font-bold" style={{ color: "var(--text)" }}>
                      {t("vault.research.detail.nuvos.title")}
                    </h2>
                  </div>
                  <p className="text-[11px] italic" style={{ color: "var(--muted)" }}>
                    {t("vault.research.detail.nuvos.disclaimer")}
                  </p>

                  {!data.nuvos_draft ? (
                    <EmptyState title={t("vault.research.detail.nuvos.draftEmpty", { ticker })} className="p-5" />
                  ) : (
                    <div className="space-y-2.5 rounded-lg p-3" style={{ background: "var(--raised)" }}>
                      <div className="flex items-center gap-1.5">
                        <Badge tone={CONFIDENCE_TONE[data.nuvos_draft.confidence] ?? "neutral"}>
                          {t("vault.research.detail.nuvos.confidence", { level: data.nuvos_draft.confidence })}
                        </Badge>
                      </div>
                      <p className="text-[13px] leading-relaxed" style={{ color: "var(--text)" }}>{data.nuvos_draft.thesis_summary}</p>
                      <p className="text-[10.5px]" style={{ color: "var(--muted)" }}>
                        {t("vault.research.detail.nuvos.generatedAt", { date: formatDate(data.nuvos_draft.generated_at, i18n.language) })}
                      </p>
                      {data.nuvos_draft.key_risks.length > 0 && (
                        <div>
                          <p className="text-[11px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--muted)" }}>
                            {t("vault.research.detail.myThesis.risks")}
                          </p>
                          <VaultClaimsList claims={data.nuvos_draft.key_risks} />
                        </div>
                      )}
                    </div>
                  )}

                  {!data.valuation ? (
                    <EmptyState title={t("vault.research.detail.nuvos.valuationEmpty", { ticker })} className="p-5" />
                  ) : data.valuation.validation_status !== "valid" ? (
                    <EmptyState
                      title={
                        data.valuation.validation_status === "insufficient_data"
                          ? t("vault.research.detail.nuvos.valuationInsufficient")
                          : t("vault.research.detail.nuvos.valuationFailed")
                      }
                      description={data.valuation.error_detail ?? undefined}
                      className="p-5"
                    />
                  ) : (
                    <div className="rounded-lg p-3 flex items-center justify-between gap-3" style={{ background: "var(--raised)" }}>
                      <div>
                        <p className="text-lg font-black" style={{ color: "var(--text)" }}>
                          {data.valuation.intrinsic_value_usd != null
                            ? `$${data.valuation.intrinsic_value_usd.toLocaleString("en-US")} ${data.valuation.currency}`
                            : "—"}
                        </p>
                        <p className="text-[10.5px]" style={{ color: "var(--muted)" }}>
                          {t("vault.research.detail.nuvos.methodology", { method: data.valuation.methodology })}
                        </p>
                      </div>
                      <p className="text-[10.5px] shrink-0" style={{ color: "var(--muted)" }}>
                        {t("vault.research.detail.nuvos.computedAt", { date: formatDate(data.valuation.computed_at, i18n.language) })}
                      </p>
                    </div>
                  )}
                </Card>

                {/* ── Guardados — read-only preview, links to the real CRUD ── */}
                <Card padding="p-4" className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Archive className="w-4 h-4" style={{ color: "var(--brand-green-l)" }} />
                      <h2 className="text-[13.5px] font-bold" style={{ color: "var(--text)" }}>
                        {t("vault.research.detail.saved.title")}
                      </h2>
                    </div>
                    <button
                      onClick={() => router.push(`/vault/guardados?ticker=${encodeURIComponent(ticker)}`)}
                      className="flex items-center gap-1 text-[11.5px] font-semibold shrink-0"
                      style={{ color: "var(--brand-green-l)" }}
                    >
                      {t("vault.research.detail.saved.manage")} <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>

                  {data.saved_documents.length === 0 ? (
                    <EmptyState title={t("vault.research.detail.saved.empty", { ticker })} className="p-5" />
                  ) : (
                    <div className="space-y-2">
                      {data.saved_documents.map((doc) => (
                        <div key={doc.id} className="flex items-center gap-2 rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
                          <Badge tone="neutral">{t(`vault.itemTypes.${doc.item_type}`)}</Badge>
                          <span className="text-[12.5px] truncate" style={{ color: "var(--text)" }}>{doc.title}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}
