"use client";

// Nuvos Vault — Fase D.3: Timeline. Consumes GET /api/vault/timeline
// (NOT /api/graph/timeline — that's the older, separate Bitácora/
// investment_graph_events surface at /journal, left untouched) via
// `vaultApi.getTimeline()` + the Fase D.1 `useCursorPage<T>` hook, over
// vault_events (migration 135). Groups by day (Hoy/Ayer/date) client-
// side — the backend's own ordering (occurred_at desc, id desc) already
// makes same-day rows contiguous, so grouping never re-sorts anything.
//
// The 8 real event_type values this table's writers actually emit —
// confirmed by grep across the backend, not assumed — are the only ones
// offered as a filter chip or given a dedicated icon/label below; any
// other value still renders (fallback label = the raw string), since the
// backend's own filter params accept anything, but nothing is invented
// for it. Same discipline for entity_type.

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import {
  Archive, ArrowLeft, Loader2, LineChart, BookOpen, RefreshCw, Target,
  ListChecks, Eye, EyeOff, Activity as ActivityIcon, type LucideIcon,
} from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState } from "@/components/ui";
import VaultEventConnections from "@/components/vault/VaultEventConnections";
import { useCursorPage } from "@/hooks/useCursorPage";
import { useAuthStore } from "@/lib/store";
import {
  vaultApi, type VaultEvent, type VaultConnectionEntityType,
} from "@/lib/api";

// Real event_type values — confirmed via grep of every log_vault_event()
// call site in the backend (profile_financial.py, vault_reconciliation_
// service.py, research/thesis_engine.py). Order here is the order they
// appear as filter chips.
const EVENT_TYPES = [
  "thesis_created", "thesis_reviewed", "valuation_viewed",
  "investment_decision_logged", "financial_goal_created",
  "watchlist_added", "watchlist_removed", "vault_item_saved",
] as const;

const EVENT_TYPE_ICON: Record<string, LucideIcon> = {
  thesis_created: BookOpen,
  thesis_reviewed: RefreshCw,
  valuation_viewed: LineChart,
  investment_decision_logged: ListChecks,
  financial_goal_created: Target,
  watchlist_added: Eye,
  watchlist_removed: EyeOff,
  vault_item_saved: Archive,
};

function eventTypeLabel(t: TFunction, eventType: string): string {
  const key = `vault.timeline.eventTypes.${eventType}`;
  const translated = t(key);
  return translated === key ? eventType : translated;
}

// Real entity_type values vault_events rows actually carry (confirmed via
// grep of every `entity_type=` argument at each log_vault_event() call
// site) — NOT the same list as vault_connections_service's
// ALLOWED_ENTITY_TYPES (see CONNECTABLE_ENTITY_TYPES below).
const ENTITY_TYPES = [
  "library_item", "thesis_version", "investment_decision",
  "financial_goal", "investment_graph_event",
] as const;

function entityTypeLabel(t: TFunction, entityType: string): string {
  const key = `vault.timeline.entityTypes.${entityType}`;
  const translated = t(key);
  return translated === key ? entityType : translated;
}

// Only these three of the five real entity_type values above are also in
// vault_connections_service.ALLOWED_ENTITY_TYPES ("library_item",
// "thesis_version", "goal", "investment_decision") — "financial_goal"
// (not "goal") and "investment_graph_event" never match, so Connections
// would reject them with a 400. The contextual "Ver relaciones" link is
// therefore only ever shown for these three — never invented/forced for
// the other two, per "compatible con el backend".
const CONNECTABLE_ENTITY_TYPES = new Set<VaultConnectionEntityType>([
  "library_item", "thesis_version", "investment_decision",
]);

function isConnectable(ev: VaultEvent): { entityType: VaultConnectionEntityType; entityId: string } | null {
  if (!ev.entity_type || !ev.entity_id) return null;
  if (!CONNECTABLE_ENTITY_TYPES.has(ev.entity_type as VaultConnectionEntityType)) return null;
  return { entityType: ev.entity_type as VaultConnectionEntityType, entityId: ev.entity_id };
}

// Fase D.4 cross-navigation (Timeline -> Research / Decisions): only ever
// built from the event's own real `ticker` field — never a fabricated
// relation. A thesis event with no ticker gets no link (never falls back
// to the generic Research/Decisions list, which would misrepresent a
// missing reference as a valid one).
function crossNavTarget(ev: VaultEvent): { label: string; href: string } | null {
  if (!ev.ticker) return null;
  if (ev.event_type === "thesis_created" || ev.event_type === "thesis_reviewed") {
    return { label: "research", href: `/vault/research/${encodeURIComponent(ev.ticker)}` };
  }
  if (ev.event_type === "investment_decision_logged") {
    return { label: "decisions", href: "/vault/decisions" };
  }
  return null;
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function dayLabel(iso: string, t: TFunction, locale: string): string {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (isSameDay(d, today)) return t("vault.timeline.today");
  if (isSameDay(d, yesterday)) return t("vault.timeline.yesterday");
  try {
    return d.toLocaleDateString(locale, { year: "numeric", month: "long", day: "numeric" });
  } catch {
    return iso;
  }
}

function timeLabel(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

interface DayGroup { label: string; events: VaultEvent[] }

function groupByDay(events: VaultEvent[], t: TFunction, locale: string): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const ev of events) {
    const label = dayLabel(ev.occurred_at, t, locale);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.events.push(ev);
    else groups.push({ label, events: [ev] });
  }
  return groups;
}

export default function VaultTimelinePage() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [tickerInput, setTickerInput] = useState("");
  const [debouncedTicker, setDebouncedTicker] = useState("");
  const [eventType, setEventType] = useState<string | null>(null);
  const [entityType, setEntityType] = useState<string | null>(null);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedTicker(tickerInput.trim().toUpperCase()), 300);
    return () => clearTimeout(handle);
  }, [tickerInput]);

  const fetchPage = useCallback((before?: string) =>
    vaultApi.getTimeline({
      limit: 30,
      before,
      ticker: debouncedTicker || undefined,
      event_type: eventType || undefined,
      entity_type: entityType || undefined,
    }).then((res) => ({ items: res.data.events, nextCursor: res.data.next_cursor })),
    [debouncedTicker, eventType, entityType],
  );
  const idOf = useCallback((ev: VaultEvent) => ev.id, []);
  const { items, loading, loadingMore, error, hasMore, reload, loadMore } = useCursorPage<VaultEvent>(fetchPage, idOf);

  // Filters must restart the list/cursor from scratch, not append onto
  // stale results — useCursorPage never auto-reloads on a new fetchPage
  // identity (D.1's own documented, deliberate behavior), so every filter
  // change calls reload() explicitly. Skipped on mount: the hook already
  // loads page one itself.
  const mountedRef = useRef(false);
  useEffect(() => {
    if (!mountedRef.current) { mountedRef.current = true; return; }
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedTicker, eventType, entityType]);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

  if (authRestoring) return null;
  if (!isAuthenticated) return null;

  const hasFilters = !!(debouncedTicker || eventType || entityType);
  const clearFilters = () => { setTickerInput(""); setEventType(null); setEntityType(null); };
  const groups = groupByDay(items, t, i18n.language);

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
              <ActivityIcon className="w-5 h-5" style={{ color: "var(--brand-green-l)" }} />
              <div>
                <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{t("vault.timeline.title")}</h1>
                <p className="text-sm" style={{ color: "var(--muted)" }}>{t("vault.timeline.subtitle")}</p>
              </div>
            </div>

            <Card padding="p-3" className="space-y-2.5">
              <input
                value={tickerInput}
                onChange={(e) => setTickerInput(e.target.value)}
                placeholder={t("vault.timeline.filters.tickerPlaceholder")}
                className="w-full text-[13px] rounded-lg px-2.5 py-1.5 border bg-transparent"
                style={{ borderColor: "var(--border)", color: "var(--text)" }}
              />

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setEventType(null)}
                  className="text-[11px] font-semibold px-2 py-1 rounded-md"
                  style={{
                    background: eventType === null ? "var(--brand-green-l)" : "transparent",
                    color: eventType === null ? "var(--bg)" : "var(--muted)",
                    border: eventType === null ? "none" : "1px solid var(--border)",
                  }}
                >
                  {t("vault.timeline.filters.allEventTypes")}
                </button>
                {EVENT_TYPES.map((et) => (
                  <button
                    key={et}
                    onClick={() => setEventType(et === eventType ? null : et)}
                    className="text-[11px] font-semibold px-2 py-1 rounded-md"
                    style={{
                      background: eventType === et ? "var(--brand-green-l)" : "transparent",
                      color: eventType === et ? "var(--bg)" : "var(--muted)",
                      border: eventType === et ? "none" : "1px solid var(--border)",
                    }}
                  >
                    {eventTypeLabel(t, et)}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-1 flex-wrap">
                <label className="text-[11px] font-semibold" style={{ color: "var(--muted)" }}>
                  {t("vault.timeline.filters.entityTypeLabel")}
                </label>
                <select
                  value={entityType ?? ""}
                  onChange={(e) => setEntityType(e.target.value || null)}
                  className="text-[11.5px] rounded-md px-2 py-1 border bg-transparent"
                  style={{ borderColor: "var(--border)", color: "var(--text)" }}
                >
                  <option value="" style={{ background: "var(--card)" }}>{t("vault.timeline.filters.allEntityTypes")}</option>
                  {ENTITY_TYPES.map((en) => (
                    <option key={en} value={en} style={{ background: "var(--card)" }}>{entityTypeLabel(t, en)}</option>
                  ))}
                </select>

                {hasFilters && (
                  <button onClick={clearFilters} className="text-[11px] font-semibold ml-auto" style={{ color: "var(--brand-green-l)" }}>
                    {t("vault.filters.clear")}
                  </button>
                )}
              </div>
            </Card>

            {loading ? (
              <div className="flex items-center gap-2 py-10 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.timeline.loading")}</span>
              </div>
            ) : error && items.length === 0 ? (
              <ErrorState description={t("vault.timeline.loadError")} onRetry={reload} />
            ) : items.length === 0 ? (
              <EmptyState title={hasFilters ? t("vault.timeline.empty") : t("vault.timeline.emptyUnfiltered")} />
            ) : (
              <div className="space-y-5">
                {groups.map((group) => (
                  <div key={group.label} className="space-y-2">
                    <p className="text-[11px] font-bold uppercase tracking-wide" style={{ color: "var(--muted)" }}>
                      {group.label}
                    </p>
                    <div className="space-y-2">
                      {group.events.map((ev) => {
                        const Icon = EVENT_TYPE_ICON[ev.event_type] ?? ActivityIcon;
                        const connectable = isConnectable(ev);
                        const crossNav = crossNavTarget(ev);
                        return (
                          <div key={ev.id} className="rounded-xl border p-3" style={{ borderColor: "var(--border)", background: "var(--raised)" }}>
                            <div className="flex items-start gap-2.5">
                              <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0" style={{ background: "var(--card)" }}>
                                <Icon className="w-3.5 h-3.5" style={{ color: "var(--brand-green-l)" }} />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-start justify-between gap-2">
                                  <p className="text-[13px] font-semibold leading-snug" style={{ color: "var(--text)" }}>{ev.title}</p>
                                  <span className="text-[10.5px] shrink-0" style={{ color: "var(--muted)" }}>{timeLabel(ev.occurred_at, i18n.language)}</span>
                                </div>
                                {ev.description && (
                                  <p className="text-[12px] mt-1 leading-relaxed" style={{ color: "var(--sub)" }}>{ev.description}</p>
                                )}
                                <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                                  <Badge tone="neutral">{eventTypeLabel(t, ev.event_type)}</Badge>
                                  {ev.ticker && <Badge tone="accent">{ev.ticker}</Badge>}
                                </div>
                                {connectable && (
                                  <VaultEventConnections entityType={connectable.entityType} entityId={connectable.entityId} />
                                )}
                                {crossNav && (
                                  <button
                                    onClick={() => router.push(crossNav.href)}
                                    className="flex items-center gap-1 mt-1.5 text-[11px] font-medium"
                                    style={{ color: "var(--brand-green-l)" }}
                                  >
                                    {crossNav.label === "research" ? (
                                      <BookOpen className="w-3 h-3" />
                                    ) : (
                                      <ListChecks className="w-3 h-3" />
                                    )}
                                    {t(`vault.timeline.crossNav.${crossNav.label}`)}
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {error && items.length > 0 && (
              <ErrorState description={t("vault.timeline.loadMoreError")} onRetry={reload} />
            )}

            {!error && hasMore && !loading && (
              <div className="flex justify-center pt-1">
                <button
                  onClick={loadMore}
                  disabled={loadingMore}
                  className="text-[12px] font-semibold disabled:opacity-40"
                  style={{ color: "var(--brand-green-l)" }}
                >
                  {loadingMore ? t("vault.timeline.loadingMore") : t("vault.timeline.loadMore")}
                </button>
              </div>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}
