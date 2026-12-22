"use client";

// Nuvos Vault — Fase D.2: Overview & Navigation. First real screen of the
// redesigned Vault — the user's personal financial memory. Consumes
// GET /api/vault/overview (Fase C/C.1) exclusively via `vaultApi`, reusing
// the Fase D.1 shared status components (EmptyState/ErrorState/
// UnavailableState) and never inventing fields the backend doesn't return.
//
// Fase D.3 gave Timeline its own native Vault screen (/vault/timeline).
// Fase D.4 did the same for Research (/vault/research) and Decisions
// (/vault/decisions) — every section here now links to its own native
// Vault screen, none to /journal anymore.
//
// Guardados (library_items) keeps its full, unmodified CRUD — moved from
// this exact path to /vault/guardados (see that file's own header
// comment) so this page could become the new landing Overview. This page
// only shows a preview of saved_items and a link to the full screen.

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Archive, Activity, BookOpen, ListChecks, Target, Star, ChevronRight, Loader2,
} from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState, UnavailableState } from "@/components/ui";
import { useAuthStore } from "@/lib/store";
import {
  vaultApi,
  type VaultOverviewResponse, type VaultOverviewSection,
  type VaultEvent, type VaultUserThesis, type VaultDecision,
  type VaultOverviewGoal, type VaultOverviewSavedItem,
} from "@/lib/api";

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function getDecisionActionLabel(t: TFunction, action: string): string {
  const labels: Record<string, string> = {
    buy: t("diarioDecisiones.actions.buy"),
    sell: t("diarioDecisiones.actions.sell"),
    hold: t("diarioDecisiones.actions.hold"),
    ignored_alert: t("diarioDecisiones.actions.ignoredAlert"),
    acted_on_alert: t("diarioDecisiones.actions.actedOnAlert"),
  };
  return labels[action] ?? action;
}

const MAX_ITEMS = 5;

/** One Overview section card. Handles the available/empty/populated
 * three-way split from the backend's VaultOverviewSection<T> contract
 * uniformly — callers only supply their own icon/title/copy/renderer.
 * `onViewAll` (when provided) always renders, regardless of the
 * section's own available/empty state — e.g. Guardados' management link
 * must stay reachable even if its Overview preview failed to load. */
function OverviewSectionCard<T>({
  icon, title, section, emptyTitle, viewAllLabel, onViewAll, renderItem,
}: {
  icon: ReactNode;
  title: string;
  section: VaultOverviewSection<T>;
  emptyTitle: string;
  viewAllLabel?: string;
  onViewAll?: () => void;
  renderItem: (item: T) => ReactNode;
}) {
  return (
    <Card padding="p-4" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{ background: "var(--raised)" }}>
            {icon}
          </div>
          <h2 className="text-[13.5px] font-bold" style={{ color: "var(--text)" }}>{title}</h2>
        </div>
        {viewAllLabel && onViewAll && (
          <button
            onClick={onViewAll}
            className="flex items-center gap-0.5 text-[11.5px] font-semibold shrink-0"
            style={{ color: "var(--brand-green-l)" }}
          >
            {viewAllLabel} <ChevronRight className="w-3 h-3" />
          </button>
        )}
      </div>

      {!section.available ? (
        <UnavailableState />
      ) : !section.items || section.items.length === 0 ? (
        <EmptyState title={emptyTitle} className="p-5" />
      ) : (
        <div className="space-y-2">
          {section.items.slice(0, MAX_ITEMS).map((item, i) => (
            <div key={i}>{renderItem(item)}</div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function VaultOverviewPage() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState<VaultOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const fetchOverview = useCallback(() => {
    setLoading(true);
    setError(false);
    vaultApi.getOverview()
      .then((res) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

  useEffect(() => {
    if (authRestoring || !isAuthenticated) return;
    fetchOverview();
  }, [authRestoring, isAuthenticated, fetchOverview]);

  if (authRestoring) return null;
  if (!isAuthenticated) return null;

  // Fase D.3/D.4: Timeline, Research and Decisions all now have their own
  // native Vault screens — none of Overview's sections link to /journal
  // anymore (Research/Decisions still don't have a Connections tab here;
  // that's D.5).
  const goToTimeline = () => router.push("/vault/timeline");
  const goToResearch = () => router.push("/vault/research");
  const goToDecisions = () => router.push("/vault/decisions");

  return (
    <div className="flex h-screen overflow-hidden" style={{ background: "var(--bg)" }}>
      <AppSidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} onOpen={() => setSidebarOpen(true)} />

      <div className="flex-1 flex flex-col overflow-hidden">
        <MarketTickerBar />

        <main className="flex-1 overflow-y-auto">
          <div className="max-w-3xl mx-auto px-4 py-8 space-y-5">

            <div className="flex items-center gap-2.5">
              <Archive className="w-5 h-5" style={{ color: "var(--brand-green-l)" }} />
              <div>
                <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{t("vault.overview.title")}</h1>
                <p className="text-sm" style={{ color: "var(--muted)" }}>{t("vault.overview.subtitle")}</p>
              </div>
            </div>

            {loading ? (
              <div className="flex items-center gap-2 py-10 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.overview.loading")}</span>
              </div>
            ) : error || !data ? (
              <ErrorState description={t("vault.overview.loadError")} onRetry={fetchOverview} />
            ) : (
              <>
                {!data.complete && (
                  <div
                    className="rounded-xl border px-3.5 py-2.5 text-[12px]"
                    style={{ borderColor: "var(--border-s)", background: "var(--raised)", color: "var(--sub)" }}
                  >
                    {t("vault.overview.degradedNotice")}
                  </div>
                )}

                <OverviewSectionCard<VaultEvent>
                  icon={<Activity className="w-3.5 h-3.5" style={{ color: "var(--brand-green-l)" }} />}
                  title={t("vault.overview.sections.activity.title")}
                  section={data.recent_activity}
                  emptyTitle={t("vault.overview.sections.activity.empty")}
                  viewAllLabel={t("vault.overview.sections.activity.viewAll")}
                  onViewAll={goToTimeline}
                  renderItem={(ev) => (
                    <div className="flex items-start justify-between gap-3 rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold truncate" style={{ color: "var(--text)" }}>{ev.title}</p>
                        {ev.description && (
                          <p className="text-[11.5px] mt-0.5 line-clamp-2" style={{ color: "var(--sub)" }}>{ev.description}</p>
                        )}
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          <Badge tone="neutral">{ev.source_module}</Badge>
                          {ev.ticker && <Badge tone="accent">{ev.ticker}</Badge>}
                        </div>
                      </div>
                      <span className="text-[10.5px] shrink-0" style={{ color: "var(--muted)" }}>
                        {formatDate(ev.occurred_at, i18n.language)}
                      </span>
                    </div>
                  )}
                />

                <OverviewSectionCard<VaultUserThesis>
                  icon={<BookOpen className="w-3.5 h-3.5" style={{ color: "var(--brand-green-l)" }} />}
                  title={t("vault.overview.sections.theses.title")}
                  section={data.active_theses}
                  emptyTitle={t("vault.overview.sections.theses.empty")}
                  viewAllLabel={t("vault.overview.sections.theses.viewAll")}
                  onViewAll={goToResearch}
                  renderItem={(th) => (
                    <button
                      onClick={() => router.push(`/vault/research/${encodeURIComponent(th.ticker)}`)}
                      className="w-full text-left rounded-lg px-2.5 py-2 transition-colors hover:brightness-110"
                      style={{ background: "var(--raised)" }}
                    >
                      <div className="flex items-center gap-1.5 mb-1">
                        <Badge tone="accent">{th.ticker}</Badge>
                        <Badge tone="neutral">v{th.version}</Badge>
                      </div>
                      <p className="text-[12px] leading-snug line-clamp-2" style={{ color: "var(--sub)" }}>{th.thesis_summary}</p>
                    </button>
                  )}
                />

                <OverviewSectionCard<VaultDecision>
                  icon={<ListChecks className="w-3.5 h-3.5" style={{ color: "var(--brand-green-l)" }} />}
                  title={t("vault.overview.sections.decisions.title")}
                  section={data.recent_decisions}
                  emptyTitle={t("vault.overview.sections.decisions.empty")}
                  viewAllLabel={t("vault.overview.sections.decisions.viewAll")}
                  onViewAll={goToDecisions}
                  renderItem={(d) => (
                    <div className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Badge tone={d.action === "buy" ? "positive" : d.action === "sell" ? "negative" : "neutral"}>
                          {getDecisionActionLabel(t, d.action)}
                        </Badge>
                        <span className="text-[12px] font-semibold truncate" style={{ color: "var(--text)" }}>{d.ticker}</span>
                        {d.price_at_action != null && (
                          <span className="text-[11px]" style={{ color: "var(--muted)" }}>
                            ${d.price_at_action.toLocaleString("en-US")}
                          </span>
                        )}
                      </div>
                      <span className="text-[10.5px] shrink-0" style={{ color: "var(--muted)" }}>
                        {formatDate(d.created_at, i18n.language)}
                      </span>
                    </div>
                  )}
                />

                <OverviewSectionCard<VaultOverviewGoal>
                  icon={<Target className="w-3.5 h-3.5" style={{ color: "var(--brand-green-l)" }} />}
                  title={t("vault.overview.sections.goals.title")}
                  section={data.financial_goals}
                  emptyTitle={t("vault.overview.sections.goals.empty")}
                  viewAllLabel={t("vault.overview.sections.goals.viewAll")}
                  onViewAll={() => router.push("/profile/edit")}
                  renderItem={(g) => (
                    <div className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[12.5px] font-semibold truncate" style={{ color: "var(--text)" }}>
                          {g.label ?? g.goal_type}
                        </span>
                        {g.is_primary && <Badge tone="accent">{t("vault.overview.sections.goals.primary")}</Badge>}
                      </div>
                      {g.target_usd != null && (
                        <span className="text-[11.5px] font-semibold shrink-0" style={{ color: "var(--sub)" }}>
                          ${g.target_usd.toLocaleString("en-US")}
                        </span>
                      )}
                    </div>
                  )}
                />

                <OverviewSectionCard<VaultOverviewSavedItem>
                  icon={<Archive className="w-3.5 h-3.5" style={{ color: "var(--brand-green-l)" }} />}
                  title={t("vault.overview.sections.saved.title")}
                  section={data.saved_items}
                  emptyTitle={t("vault.overview.sections.saved.empty")}
                  viewAllLabel={t("vault.overview.sections.saved.manage")}
                  onViewAll={() => router.push("/vault/guardados")}
                  renderItem={(it) => (
                    <div className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Badge tone="neutral">{t(`vault.itemTypes.${it.item_type}`)}</Badge>
                        {it.ticker && <Badge tone="accent">{it.ticker}</Badge>}
                        <span className="text-[12.5px] truncate" style={{ color: "var(--text)" }}>{it.title}</span>
                      </div>
                      {it.is_favorite && (
                        <Star className="w-3 h-3 shrink-0" style={{ color: "var(--brand-green-l)" }} fill="var(--brand-green-l)" />
                      )}
                    </div>
                  )}
                />
              </>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}
