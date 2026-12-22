"use client";

// Nuvos Vault — Fase D.4: Decisions. Consumes GET /api/vault/decisions via
// `vaultApi.getDecisions()` + `useCursorPage<T>` (Fase D.1), over the same
// `investment_decisions` table /journal's DiarioDecisionesCard reads —
// this is a second READ surface over it, never a second write/delete path
// (POST/PATCH/DELETE for decisions stay exclusively under /api/decisions).
//
// Backend limitation, confirmed by reading app/api/routes/vault.py's own
// route: GET /api/vault/decisions accepts ONLY `limit`/`before` — no
// ticker/action/trigger filter param exists server-side. No filter UI is
// built here as a result (a client-only filter over one fetched page
// would silently misrepresent itself as real server-side filtering, and
// would break as soon as "Cargar más" pulled in more unfiltered data) —
// this is a documented backend limitation, not an oversight. See the D.4
// closing report's "Limitaciones del backend" section.
//
// `decision.thesis` — when present — is a free-form JSONB blob; the ONLY
// keys ever written to it (per decisions.py's own _log_decision comment)
// are motivo/expectativa/horizonte/conviccion/invalidaria_la_tesis. Those
// five are rendered by name below; nothing else is inferred from this
// field's shape.

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  ArrowLeft, ListChecks, Loader2, ChevronDown, ChevronUp, BookOpen, Link2,
} from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState } from "@/components/ui";
import { useCursorPage } from "@/hooks/useCursorPage";
import { useAuthStore } from "@/lib/store";
import { vaultApi, type VaultDecision } from "@/lib/api";

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function getActionLabel(t: TFunction, action: string): string {
  const labels: Record<string, string> = {
    buy: t("diarioDecisiones.actions.buy"),
    sell: t("diarioDecisiones.actions.sell"),
    hold: t("diarioDecisiones.actions.hold"),
    ignored_alert: t("diarioDecisiones.actions.ignoredAlert"),
    acted_on_alert: t("diarioDecisiones.actions.actedOnAlert"),
  };
  return labels[action] ?? action;
}

function getTriggerLabel(t: TFunction, trigger: string): string {
  const labels: Record<string, string> = {
    manual: t("diarioDecisiones.triggers.manual"),
    alert: t("diarioDecisiones.triggers.alert"),
    mentor: t("diarioDecisiones.triggers.mentor"),
    fomo: t("diarioDecisiones.triggers.fomo"),
    panic: t("diarioDecisiones.triggers.panic"),
    research: t("diarioDecisiones.triggers.research"),
    auto_sync: t("diarioDecisiones.triggers.autoSync"),
  };
  return labels[trigger] ?? trigger;
}

const THESIS_NOTE_KEYS = ["motivo", "expectativa", "horizonte", "conviccion", "invalidaria_la_tesis"] as const;

function DecisionThesisNote({ thesis, t }: { thesis: Record<string, unknown>; t: TFunction }) {
  const [open, setOpen] = useState(false);
  const entries = THESIS_NOTE_KEYS
    .map((key) => [key, thesis[key]] as const)
    .filter((entry): entry is [typeof THESIS_NOTE_KEYS[number], string] => typeof entry[1] === "string" && entry[1].trim() !== "");

  if (entries.length === 0) return null;

  return (
    <div className="mt-1.5">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 text-[10.5px] font-semibold"
        style={{ color: "var(--brand-green-l)" }}
      >
        {t("vault.decisions.reasoning.toggle")}
        {open ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
      </button>
      {open && (
        <div className="mt-1.5 pl-3 border-l-2 space-y-1" style={{ borderColor: "var(--border)" }}>
          {entries.map(([key, value]) => (
            <p key={key} className="text-[11.5px]" style={{ color: "var(--sub)" }}>
              <span className="font-semibold" style={{ color: "var(--muted)" }}>{t(`vault.decisions.reasoning.${key}`)}: </span>
              {value}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export default function VaultDecisionsPage() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, authRestoring } = useAuthStore();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const fetchPage = useCallback((before?: string) =>
    vaultApi.getDecisions({ limit: 30, before }).then((res) => ({ items: res.data.decisions, nextCursor: res.data.next_cursor })),
    [],
  );
  const idOf = useCallback((d: VaultDecision) => d.id, []);
  const { items, loading, loadingMore, error, hasMore, reload, loadMore } = useCursorPage<VaultDecision>(fetchPage, idOf);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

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
              <ListChecks className="w-5 h-5" style={{ color: "var(--brand-green-l)" }} />
              <div>
                <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{t("vault.decisions.title")}</h1>
                <p className="text-sm" style={{ color: "var(--muted)" }}>{t("vault.decisions.subtitle")}</p>
              </div>
            </div>

            {loading ? (
              <div className="flex items-center gap-2 py-10 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.decisions.loading")}</span>
              </div>
            ) : error && items.length === 0 ? (
              <ErrorState description={t("vault.decisions.loadError")} onRetry={reload} />
            ) : items.length === 0 ? (
              <EmptyState title={t("vault.decisions.empty")} />
            ) : (
              <div className="space-y-2.5">
                {items.map((d) => {
                  const tone = d.action === "buy" ? "positive" : d.action === "sell" ? "negative" : "neutral";
                  return (
                    <div key={d.id} className="rounded-xl border p-3.5" style={{ borderColor: "var(--border)", background: "var(--raised)" }}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap mb-1">
                            <Badge tone={tone}>{getActionLabel(t, d.action)}</Badge>
                            <Badge tone="accent">{d.ticker}</Badge>
                            <Badge tone="neutral">{getTriggerLabel(t, d.trigger)}</Badge>
                          </div>
                          <div className="flex items-center gap-2.5 flex-wrap mt-1">
                            {d.price_at_action != null && (
                              <span className="text-[12px] font-semibold" style={{ color: "var(--text)" }}>
                                ${d.price_at_action.toLocaleString("en-US")}
                              </span>
                            )}
                            {d.portfolio_value_at_action != null && (
                              <span className="text-[11px]" style={{ color: "var(--muted)" }}>
                                {t("vault.decisions.portfolioValue", { value: d.portfolio_value_at_action.toLocaleString("en-US") })}
                              </span>
                            )}
                          </div>
                          {d.notes && (
                            <p className="text-[12px] italic mt-1.5 leading-relaxed" style={{ color: "var(--sub)" }}>
                              &ldquo;{d.notes}&rdquo;
                            </p>
                          )}
                          {d.thesis && <DecisionThesisNote thesis={d.thesis} t={t} />}
                          <div className="flex items-center gap-3 mt-1.5 flex-wrap">
                            <button
                              onClick={() => router.push(`/vault/research/${encodeURIComponent(d.ticker)}`)}
                              className="flex items-center gap-1 text-[10.5px] font-semibold"
                              style={{ color: "var(--brand-green-l)" }}
                            >
                              <BookOpen className="w-2.5 h-2.5" />
                              {t("vault.decisions.researchLink", { ticker: d.ticker })}
                            </button>
                            <button
                              onClick={() => router.push(`/vault/connections/investment_decision/${encodeURIComponent(d.id)}`)}
                              className="flex items-center gap-1 text-[10.5px] font-semibold"
                              style={{ color: "var(--brand-green-l)" }}
                            >
                              <Link2 className="w-2.5 h-2.5" />
                              {t("vault.decisions.viewConnections")}
                            </button>
                          </div>
                        </div>
                        <span className="text-[10.5px] shrink-0" style={{ color: "var(--muted)" }}>
                          {formatDate(d.created_at, i18n.language)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {error && items.length > 0 && (
              <ErrorState description={t("vault.decisions.loadMoreError")} onRetry={reload} />
            )}

            {!error && hasMore && !loading && (
              <div className="flex justify-center pt-1">
                <button
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="text-[12px] font-semibold disabled:opacity-40"
                  style={{ color: "var(--brand-green-l)" }}
                >
                  {loadingMore ? t("vault.decisions.loadingMore") : t("vault.decisions.loadMore")}
                </button>
              </div>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}
