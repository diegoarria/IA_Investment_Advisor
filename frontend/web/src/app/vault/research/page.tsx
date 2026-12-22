"use client";

// Nuvos Vault — Fase D.4: Research (overview). Consumes
// GET /api/vault/research with no `ticker` via `vaultApi.getResearchOverview()`
// — every ticker with a CURRENT personal thesis, server-capped at 50
// (vault.py's own clamp). This list has no cursor pagination at all (no
// `next_cursor` in its contract) — a personal thesis history is
// realistically small, per vault_research_service.py's own comment — so
// the search box below filters the already-fetched list client-side; it
// is not a second, fake "backend filter".
//
// No company name field exists anywhere in this contract (VaultUserThesis
// only has ticker, not a name) — never invented here.

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { ArrowLeft, BookOpen, ChevronRight, Loader2, Search } from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState } from "@/components/ui";
import { useAuthStore } from "@/lib/store";
import { vaultApi, type VaultUserThesis } from "@/lib/api";

const OVERVIEW_LIMIT = 50;

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

export default function VaultResearchPage() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [theses, setTheses] = useState<VaultUserThesis[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");

  const fetchOverview = () => {
    setLoading(true);
    setError(false);
    vaultApi.getResearchOverview(OVERVIEW_LIMIT)
      .then((res) => setTheses(res.data.theses))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (authRestoring || !isAuthenticated) return;
    fetchOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authRestoring, isAuthenticated]);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

  const filtered = useMemo(() => {
    if (!theses) return [];
    const q = query.trim().toUpperCase();
    if (!q) return theses;
    return theses.filter((th) => th.ticker.includes(q));
  }, [theses, query]);

  if (authRestoring) return null;
  if (!isAuthenticated) return null;

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />

      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />

        <main className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 py-8 space-y-5">

            <button
              onClick={() => router.push("/vault")}
              className="flex items-center gap-1 text-[11.5px] font-semibold"
              style={{ color: "var(--muted)" }}
            >
              <ArrowLeft className="w-3 h-3" /> {t("vault.overview.title")}
            </button>

            <div className="flex items-center gap-2.5">
              <BookOpen className="w-5 h-5" style={{ color: "var(--brand-green-l)" }} />
              <div>
                <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{t("vault.research.title")}</h1>
                <p className="text-sm" style={{ color: "var(--muted)" }}>{t("vault.research.subtitle")}</p>
              </div>
            </div>

            {theses && theses.length > 0 && (
              <Card padding="p-3">
                <div className="flex items-center gap-2">
                  <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("vault.research.searchPlaceholder")}
                    className="w-full text-[13px] bg-transparent outline-none"
                    style={{ color: "var(--text)" }}
                  />
                </div>
              </Card>
            )}

            {loading ? (
              <div className="flex items-center gap-2 py-10 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.research.loading")}</span>
              </div>
            ) : error ? (
              <ErrorState description={t("vault.research.loadError")} onRetry={fetchOverview} />
            ) : !theses || theses.length === 0 ? (
              <EmptyState title={t("vault.research.empty")} />
            ) : filtered.length === 0 ? (
              <EmptyState title={t("vault.research.emptySearch")} />
            ) : (
              <div className="space-y-2">
                {filtered.map((th) => (
                  <button
                    key={th.id}
                    onClick={() => router.push(`/vault/research/${encodeURIComponent(th.ticker)}`)}
                    className="w-full text-left rounded-xl border p-3.5 flex items-start justify-between gap-3 transition-colors hover:border-[var(--brand-green-l)]"
                    style={{ borderColor: "var(--border)", background: "var(--raised)" }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 mb-1.5">
                        <Badge tone="accent">{th.ticker}</Badge>
                        <Badge tone="neutral">v{th.version}</Badge>
                      </div>
                      <p className="text-[13px] leading-snug line-clamp-2" style={{ color: "var(--sub)" }}>{th.thesis_summary}</p>
                      <p className="text-[10.5px] mt-1.5" style={{ color: "var(--muted)" }}>
                        {formatDate(th.edited_at ?? th.created_at, i18n.language)}
                      </p>
                    </div>
                    <ChevronRight className="w-4 h-4 shrink-0 mt-1" style={{ color: "var(--muted)" }} />
                  </button>
                ))}
              </div>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}
