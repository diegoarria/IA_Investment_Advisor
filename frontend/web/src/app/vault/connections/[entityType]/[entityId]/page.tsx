"use client";

// Nuvos Vault — Fase D.5: Connections as a standalone, contextual screen.
// Consumes the EXISTING GET /api/vault/connections via `vaultApi.
// getConnections()` (Fase C) — no new backend/contract. Reuses D.3's own
// gating discipline (`VaultConnectionEntityType`, `ALLOWED_ENTITY_TYPES`)
// rather than re-deriving it: the four entity types below are exactly
// `vault_connections_service.ALLOWED_ENTITY_TYPES`, read directly from
// that file, not guessed.
//
// This is a navigation/url-param surface, not a new data model — it never
// infers a relation vault_links/vault_connections_service didn't already
// resolve. In particular:
//   - entity_type=library_item -> links is VaultLink[] (this item's own
//     outgoing links to a thesis version or a goal).
//   - entity_type=thesis_version|goal -> links is VaultLinkReverseItem[]
//     (every library_item THIS user has pointed at this target).
//   - entity_type=investment_decision -> links is ALWAYS [] — vault_links
//     has never modeled a relation for decisions (confirmed by reading
//     vault_connections_service.get_connections's own docstring) — this
//     renders as a real, honest EmptyState, never a fabricated "no
//     relations modeled yet" dead end disguised as something else.
//
// `entity: null` means "doesn't exist OR belongs to another user" by
// backend design (same indistinguishable-by-design contract D.3's
// VaultEventConnections already relies on) — rendered as a quiet
// "unavailable" state, never as an error and never guessing which case it
// is.

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import {
  ArrowLeft, Link2, Loader2, BookOpen, ListChecks, Archive, Target, ExternalLink,
} from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState } from "@/components/ui";
import { useAuthStore } from "@/lib/store";
import {
  vaultApi,
  type VaultConnectionEntityType, type VaultConnectionsResponse,
} from "@/lib/api";

// Read directly from vault_connections_service.ALLOWED_ENTITY_TYPES —
// the client never offers or accepts a 5th value, so an arbitrary
// entityType in the URL is caught here, before any request is made, not
// left to surface as a raw backend 400.
const ALLOWED_ENTITY_TYPES: readonly VaultConnectionEntityType[] = [
  "library_item", "thesis_version", "goal", "investment_decision",
];

function isAllowedEntityType(value: string): value is VaultConnectionEntityType {
  return (ALLOWED_ENTITY_TYPES as readonly string[]).includes(value);
}

const ENTITY_ICON: Record<VaultConnectionEntityType, typeof Archive> = {
  library_item: Archive,
  thesis_version: BookOpen,
  goal: Target,
  investment_decision: ListChecks,
};

type AnyLink = VaultConnectionsResponse["links"][number];

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

// Same label map vault/decisions/page.tsx already uses for
// investment_decisions.action — kept as a small local copy rather than an
// import, matching this codebase's existing convention of one local
// helper per screen (see Overview's getDecisionActionLabel) instead of a
// shared util for a 5-entry lookup.
function getActionLabel(t: (k: string) => string, action: string): string {
  const labels: Record<string, string> = {
    buy: t("diarioDecisiones.actions.buy"),
    sell: t("diarioDecisiones.actions.sell"),
    hold: t("diarioDecisiones.actions.hold"),
    ignored_alert: t("diarioDecisiones.actions.ignoredAlert"),
    acted_on_alert: t("diarioDecisiones.actions.actedOnAlert"),
  };
  return labels[action] ?? action;
}

export default function VaultConnectionsPage() {
  const params = useParams<{ entityType: string; entityId: string }>();
  const rawEntityType = (params?.entityType || "").toString();
  const entityId = (params?.entityId || "").toString();
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [data, setData] = useState<VaultConnectionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const entityType = isAllowedEntityType(rawEntityType) ? rawEntityType : null;

  const fetchConnections = () => {
    if (!entityType) return;
    setLoading(true);
    setError(false);
    vaultApi.getConnections(entityType, entityId)
      .then((res) => setData(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (authRestoring || !isAuthenticated || !entityType) return;
    fetchConnections();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authRestoring, isAuthenticated, entityType, entityId]);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

  if (authRestoring) return null;
  if (!isAuthenticated) return null;

  const Icon = entityType ? ENTITY_ICON[entityType] : Link2;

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
              <Icon className="w-5 h-5" style={{ color: "var(--brand-green-l)" }} />
              <div>
                <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{t("vault.connections.title")}</h1>
                <p className="text-sm" style={{ color: "var(--muted)" }}>{t("vault.connections.subtitle")}</p>
              </div>
            </div>

            {!entityType ? (
              <ErrorState title={t("vault.connections.invalidType")} />
            ) : loading ? (
              <div className="flex items-center gap-2 py-10 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.connections.loading")}</span>
              </div>
            ) : error ? (
              <ErrorState description={t("vault.connections.loadError")} onRetry={fetchConnections} />
            ) : !data || !data.entity ? (
              <EmptyState title={t("vault.connections.notFound")} description={t("vault.connections.notFoundDescription")} />
            ) : (
              <>
                <Card padding="p-4" className="space-y-2">
                  <Badge tone="neutral">{t(`vault.timeline.entityTypes.${entityType === "goal" ? "financial_goal" : entityType}`)}</Badge>

                  {entityType === "library_item" && "item_type" in data.entity && (() => {
                    const itemEntity = data.entity;
                    return (
                      <>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge tone="accent">{t(`vault.itemTypes.${itemEntity.item_type}`)}</Badge>
                          {itemEntity.ticker && <Badge tone="accent">{itemEntity.ticker}</Badge>}
                        </div>
                        <p className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>{itemEntity.title}</p>
                        <p className="text-[10.5px]" style={{ color: "var(--muted)" }}>{formatDate(itemEntity.created_at, i18n.language)}</p>
                        <button
                          onClick={() => router.push(itemEntity.ticker
                            ? `/vault/guardados?ticker=${encodeURIComponent(itemEntity.ticker)}`
                            : "/vault/guardados")}
                          className="flex items-center gap-1 text-[11.5px] font-semibold pt-1"
                          style={{ color: "var(--brand-green-l)" }}
                        >
                          {t("vault.connections.viewInGuardados")} <ExternalLink className="w-3 h-3" />
                        </button>
                      </>
                    );
                  })()}

                  {entityType === "thesis_version" && "version" in data.entity && (() => {
                    const thesisEntity = data.entity;
                    return (
                      <>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge tone="accent">{thesisEntity.ticker}</Badge>
                          <Badge tone="neutral">v{thesisEntity.version}</Badge>
                          {thesisEntity.is_current && <Badge tone="positive">{t("vault.research.detail.myThesis.current")}</Badge>}
                        </div>
                        <p className="text-[13px] leading-relaxed" style={{ color: "var(--text)" }}>{thesisEntity.thesis_summary}</p>
                        <button
                          onClick={() => router.push(`/vault/research/${encodeURIComponent(thesisEntity.ticker)}`)}
                          className="flex items-center gap-1 text-[11.5px] font-semibold pt-1"
                          style={{ color: "var(--brand-green-l)" }}
                        >
                          {t("vault.connections.viewInResearch")} <ExternalLink className="w-3 h-3" />
                        </button>
                      </>
                    );
                  })()}

                  {entityType === "goal" && "goal_type" in data.entity && (
                    <>
                      <p className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>
                        {data.entity.label || data.entity.goal_type}
                      </p>
                      {data.entity.target_usd != null && (
                        <p className="text-[12.5px]" style={{ color: "var(--sub)" }}>
                          ${data.entity.target_usd.toLocaleString("en-US")}
                        </p>
                      )}
                      <button
                        onClick={() => router.push("/profile/edit")}
                        className="flex items-center gap-1 text-[11.5px] font-semibold pt-1"
                        style={{ color: "var(--brand-green-l)" }}
                      >
                        {t("vault.connections.editGoals")} <ExternalLink className="w-3 h-3" />
                      </button>
                    </>
                  )}

                  {entityType === "investment_decision" && "action" in data.entity && (() => {
                    const decisionEntity = data.entity;
                    return (
                      <>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <Badge tone={decisionEntity.action === "buy" ? "positive" : decisionEntity.action === "sell" ? "negative" : "neutral"}>
                            {getActionLabel(t, decisionEntity.action)}
                          </Badge>
                          <Badge tone="accent">{decisionEntity.ticker}</Badge>
                        </div>
                        <p className="text-[10.5px]" style={{ color: "var(--muted)" }}>{formatDate(decisionEntity.created_at, i18n.language)}</p>
                        <button
                          onClick={() => router.push(`/vault/research/${encodeURIComponent(decisionEntity.ticker)}`)}
                          className="flex items-center gap-1 text-[11.5px] font-semibold pt-1"
                          style={{ color: "var(--brand-green-l)" }}
                        >
                          {t("vault.connections.viewInResearch")} <ExternalLink className="w-3 h-3" />
                        </button>
                      </>
                    );
                  })()}
                </Card>

                <Card padding="p-4" className="space-y-3">
                  <h2 className="text-[13.5px] font-bold" style={{ color: "var(--text)" }}>
                    {t("vault.connections.relatedTitle")}
                  </h2>

                  {data.links.length === 0 ? (
                    <EmptyState title={t("vault.connections.noRelations")} className="p-5" />
                  ) : (
                    <div className="space-y-2">
                      {data.links.map((link) => (
                        <ConnectionLinkRow key={link.id} link={link} router={router} t={t} />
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

function ConnectionLinkRow({
  link, router, t,
}: {
  link: AnyLink;
  router: ReturnType<typeof useRouter>;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  if ("to_type" in link) {
    // VaultLink — the viewed entity (a library_item) points AT a thesis
    // version or a goal.
    if (link.to_type === "thesis_version" && link.target) {
      return (
        <button
          onClick={() => router.push(`/vault/research/${encodeURIComponent(link.target?.ticker ?? "")}`)}
          className="w-full text-left flex items-center justify-between gap-2 rounded-lg px-2.5 py-2"
          style={{ background: "var(--raised)" }}
        >
          <span className="text-[12px]" style={{ color: "var(--text)" }}>
            {t("vault.timeline.connections.thesisLink", { ticker: link.target.ticker, version: link.target.version })}
          </span>
          <ExternalLink className="w-3 h-3 shrink-0" style={{ color: "var(--muted)" }} />
        </button>
      );
    }
    return (
      <div className="rounded-lg px-2.5 py-2" style={{ background: "var(--raised)" }}>
        <span className="text-[12px]" style={{ color: "var(--sub)" }}>
          {link.target?.label || t("vault.timeline.connections.goalFallback")}
        </span>
      </div>
    );
  }
  // VaultLinkReverseItem — a library_item this user owns points AT the
  // viewed entity.
  const ticker = link.item?.ticker;
  return (
    <button
      onClick={() => router.push(ticker ? `/vault/guardados?ticker=${encodeURIComponent(ticker)}` : "/vault/guardados")}
      className="w-full text-left flex items-center justify-between gap-2 rounded-lg px-2.5 py-2"
      style={{ background: "var(--raised)" }}
      disabled={!link.item}
    >
      <span className="text-[12px] truncate" style={{ color: "var(--text)" }}>
        {link.item?.title ?? t("vault.timeline.connections.itemFallback")}
      </span>
      {link.item && <ExternalLink className="w-3 h-3 shrink-0" style={{ color: "var(--muted)" }} />}
    </button>
  );
}
