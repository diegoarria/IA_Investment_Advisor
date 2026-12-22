"use client";

// Nuvos Vault — Financial Intelligence Graph, Fase 2B (Web UI). Backend
// contract: docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE2A.md. This is the
// first real Web writer for `library_items` — until now only mobile's
// notes screen (item_type='note' only) ever wrote to this table. Here the
// user can save/search/filter/edit/delete any of the six item_types, with
// entity_refs (extra related tickers) wired to the Fase 1 contract.
//
// Fase 2D adds vault_links on top of this: each item can now be linked to
// one of the user's own thesis versions or financial goals, resolved and
// shown inline (see VaultLinksSection below). The picker only ever offers
// real content the user already has (their own thesis history, their own
// goals) — never a fabricated/empty chooser.
//
// Fase D.2 moved this screen from /vault to /vault/guardados — unchanged
// otherwise (same CRUD, same components) — so /vault could become the new
// Vault Overview landing page while this full management screen stays
// fully reachable. VaultRelatedPanel.tsx's deep link was updated to match.

import { Suspense, useEffect, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import {
  Archive, ArrowLeft, Loader2, Plus, Search, Trash2, Pencil, X, ChevronDown, Link2, ExternalLink,
} from "lucide-react";
import AppSidebar from "@/components/AppSidebar";
import MarketTickerBar from "@/components/MarketTickerBar";
import { Card } from "@/components/ui/Card";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, ErrorState } from "@/components/ui";
import { useAuthStore } from "@/lib/store";
import {
  libraryApi, vaultLinksApi, financialProfileApi, researchEngineApi,
  type VaultItem, type VaultItemType, type VaultLink, type FinancialGoal,
} from "@/lib/api";

const ITEM_TYPES: VaultItemType[] = ["analysis", "note", "thesis", "earnings_summary", "upload", "bookmark"];
const PAGE_SIZE = 20;

function formatDate(iso: string, locale: string): string {
  try {
    return new Date(iso).toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return iso;
  }
}

function parseEntityRefsInput(raw: string): { type: "ticker"; value: string }[] {
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ).map((value) => ({ type: "ticker" as const, value }));
}

function CreateOrEditForm({
  initial, onCancel, onSaved,
}: {
  initial: VaultItem | null;
  onCancel: () => void;
  onSaved: (item: VaultItem, isNew: boolean) => void;
}) {
  const { t } = useTranslation();
  const isEdit = !!initial;
  const [itemType, setItemType] = useState<VaultItemType>(initial?.item_type ?? "note");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [ticker, setTicker] = useState(initial?.ticker ?? "");
  const [entityRefsRaw, setEntityRefsRaw] = useState(
    (initial?.entity_refs ?? []).map((r) => r.value).join(", "),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError(t("vault.titleRequired"));
      return;
    }
    setSaving(true);
    setError(null);
    const entityRefs = parseEntityRefsInput(entityRefsRaw);
    try {
      if (isEdit && initial) {
        await libraryApi.update(initial.id, {
          title: title.trim(),
          body: body.trim() || null,
          entity_refs: entityRefs,
        });
        onSaved(
          { ...initial, title: title.trim(), body: body.trim() || null, entity_refs: entityRefs },
          false,
        );
      } else {
        const res = await libraryApi.create({
          item_type: itemType,
          title: title.trim(),
          body: body.trim() || undefined,
          ticker: ticker.trim() || undefined,
          entity_refs: entityRefs,
        });
        onSaved(
          {
            id: res.data.id,
            item_type: itemType,
            title: title.trim(),
            body: body.trim() || null,
            ticker: ticker.trim() ? ticker.trim().toUpperCase() : null,
            source: "user",
            file_url: null,
            metadata: {},
            entity_refs: entityRefs,
            created_at: new Date().toISOString(),
          },
          true,
        );
      }
    } catch {
      setError(t("vault.saveError"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <form onSubmit={handleSubmit} className="space-y-2.5">
        {!isEdit && (
          <div>
            <label className="text-[11px] font-semibold block mb-1" style={{ color: "var(--muted)" }}>
              {t("vault.create.typeLabel")}
            </label>
            <select
              value={itemType}
              onChange={(e) => setItemType(e.target.value as VaultItemType)}
              className="w-full text-[13px] rounded-lg px-2.5 py-1.5 border bg-transparent"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              {ITEM_TYPES.map((it) => (
                <option key={it} value={it} style={{ background: "var(--card)" }}>
                  {t(`vault.itemTypes.${it}`)}
                </option>
              ))}
            </select>
          </div>
        )}

        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={160}
          placeholder={t("vault.create.titlePlaceholder")}
          className="w-full text-[13px] rounded-lg px-2.5 py-1.5 border bg-transparent"
          style={{ borderColor: "var(--border)", color: "var(--text)" }}
        />

        <textarea
          value={body ?? ""}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          maxLength={20000}
          placeholder={t("vault.create.bodyPlaceholder")}
          className="w-full text-[13px] rounded-lg px-2.5 py-1.5 border bg-transparent resize-none"
          style={{ borderColor: "var(--border)", color: "var(--text)" }}
        />

        {!isEdit && (
          <input
            value={ticker}
            onChange={(e) => setTicker(e.target.value)}
            maxLength={12}
            placeholder={t("vault.create.tickerPlaceholder")}
            className="w-full text-[13px] rounded-lg px-2.5 py-1.5 border bg-transparent"
            style={{ borderColor: "var(--border)", color: "var(--text)" }}
          />
        )}

        <div>
          <input
            value={entityRefsRaw}
            onChange={(e) => setEntityRefsRaw(e.target.value)}
            placeholder={t("vault.create.entityRefsPlaceholder")}
            className="w-full text-[13px] rounded-lg px-2.5 py-1.5 border bg-transparent"
            style={{ borderColor: "var(--border)", color: "var(--text)" }}
          />
          <p className="text-[10.5px] mt-1" style={{ color: "var(--muted)" }}>
            {t("vault.create.entityRefsHelp")}
          </p>
        </div>

        {error && <p className="text-[11.5px]" style={{ color: "#ef4444" }}>{error}</p>}

        <div className="flex items-center gap-2 pt-1">
          <button
            type="submit"
            disabled={saving || !title.trim()}
            className="text-[12px] font-semibold rounded-lg px-3.5 py-1.5 disabled:opacity-40"
            style={{ background: "var(--accent-l)", color: "#0a0a0a" }}
          >
            {saving
              ? isEdit ? t("vault.edit.saving") : t("vault.create.saving")
              : isEdit ? t("vault.edit.save") : t("vault.create.save")}
          </button>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="text-[12px] font-semibold"
            style={{ color: "var(--muted)" }}
          >
            {isEdit ? t("vault.edit.cancel") : t("vault.create.cancel")}
          </button>
        </div>
      </form>
    </Card>
  );
}

interface ThesisVersionRow {
  id: string;
  version: number;
  thesis_summary: string;
  is_current: boolean;
}

// Fase 2D — relations UI for one Vault item: view/delete its existing
// vault_links, and create a new one against the user's own real thesis
// versions or financial goals (never a fabricated chooser). Collapsed by
// default so most items (which have no relations) stay visually quiet.
function VaultLinksSection({ item }: { item: VaultItem }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [links, setLinks] = useState<VaultLink[]>([]);
  const [adding, setAdding] = useState(false);
  const [linkType, setLinkType] = useState<"thesis_version" | "goal">("thesis_version");
  const [thesisTicker, setThesisTicker] = useState(item.ticker || "");
  const [thesisVersions, setThesisVersions] = useState<ThesisVersionRow[] | null>(null);
  const [goals, setGoals] = useState<FinancialGoal[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadLinks = () => {
    vaultLinksApi.listByItem(item.id)
      .then((res) => setLinks(res.data.links))
      .catch(() => {})
      .finally(() => setLoaded(true));
  };

  useEffect(() => { if (open && !loaded) loadLinks(); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSearchTheses = async () => {
    if (!thesisTicker.trim()) return;
    setBusy(true); setError(null);
    try {
      const res = await researchEngineApi.getThesisHistory(thesisTicker.trim().toUpperCase());
      setThesisVersions(res.data.versions || []);
    } catch {
      setError(t("vault.links.searchError"));
    } finally {
      setBusy(false);
    }
  };

  const handlePickType = (type: "thesis_version" | "goal") => {
    setLinkType(type);
    setError(null);
    if (type === "goal" && goals === null) {
      setBusy(true);
      financialProfileApi.getGoals()
        .then((res) => setGoals(res.data.goals || []))
        .catch(() => setError(t("vault.links.searchError")))
        .finally(() => setBusy(false));
    }
  };

  const handleCreateLink = async (toRef: string) => {
    setBusy(true); setError(null);
    try {
      await vaultLinksApi.create({ from_item_id: item.id, to_type: linkType, to_ref: toRef });
      setAdding(false);
      loadLinks();
    } catch {
      setError(t("vault.links.saveError"));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteLink = async (linkId: string) => {
    try {
      await vaultLinksApi.remove(linkId);
      setLinks((prev) => prev.filter((l) => l.id !== linkId));
    } catch {
      setError(t("vault.links.deleteError"));
    }
  };

  return (
    <div className="mt-2.5 pt-2.5 border-t" style={{ borderColor: "var(--border)" }}>
      <div className="flex items-center gap-3">
        <button
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 text-[11px] font-semibold"
          style={{ color: "var(--accent-l)" }}
        >
          <Link2 className="w-3 h-3" />
          {t("vault.links.sectionTitle")}{links.length > 0 && ` (${links.length})`}
        </button>
        <button
          onClick={() => router.push(`/vault/connections/library_item/${encodeURIComponent(item.id)}`)}
          className="flex items-center gap-1 text-[10.5px] font-semibold"
          style={{ color: "var(--muted)" }}
        >
          <ExternalLink className="w-2.5 h-2.5" />
          {t("vault.connections.title")}
        </button>
      </div>

      {open && (
        <div className="mt-2 space-y-1.5">
          {!loaded ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: "var(--muted)" }} />
          ) : links.length === 0 && !adding ? (
            <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("vault.links.empty")}</p>
          ) : (
            links.map((l) => (
              <div key={l.id} className="flex items-center justify-between gap-2">
                <p className="text-[11.5px]" style={{ color: "var(--sub)" }}>
                  {l.to_type === "thesis_version"
                    ? t("vault.links.thesisLabel", { ticker: l.target?.ticker ?? "?", version: l.target?.version ?? "?" })
                    : (l.target?.label || t("vault.links.goalFallback"))}
                </p>
                <button onClick={() => handleDeleteLink(l.id)} aria-label={t("vault.links.cancel")}>
                  <X className="w-3 h-3" style={{ color: "var(--muted)" }} />
                </button>
              </div>
            ))
          )}

          {!adding ? (
            <button onClick={() => setAdding(true)} className="text-[11px] font-semibold" style={{ color: "var(--accent-l)" }}>
              {t("vault.links.addButton")}
            </button>
          ) : (
            <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: "var(--border)" }}>
              <div className="flex gap-2 pt-1.5">
                {(["thesis_version", "goal"] as const).map((type) => (
                  <button
                    key={type}
                    onClick={() => handlePickType(type)}
                    className="text-[10.5px] font-semibold px-2 py-1 rounded-md"
                    style={{
                      background: linkType === type ? "var(--accent-l)" : "transparent",
                      color: linkType === type ? "#0a0a0a" : "var(--muted)",
                      border: linkType === type ? "none" : "1px solid var(--border)",
                    }}
                  >
                    {type === "thesis_version" ? t("vault.links.typeThesis") : t("vault.links.typeGoal")}
                  </button>
                ))}
              </div>

              {linkType === "thesis_version" ? (
                <>
                  <div className="flex gap-1.5">
                    <input
                      value={thesisTicker}
                      onChange={(e) => setThesisTicker(e.target.value.toUpperCase())}
                      maxLength={12}
                      placeholder={t("vault.links.tickerPlaceholder")}
                      className="flex-1 text-[12px] rounded-lg px-2 py-1 border bg-transparent"
                      style={{ borderColor: "var(--border)", color: "var(--text)" }}
                    />
                    <button
                      onClick={handleSearchTheses}
                      disabled={busy || !thesisTicker.trim()}
                      className="text-[11px] font-semibold disabled:opacity-40"
                      style={{ color: "var(--accent-l)" }}
                    >
                      {t("vault.links.search")}
                    </button>
                  </div>
                  {thesisVersions !== null && (
                    thesisVersions.length === 0 ? (
                      <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("vault.links.noVersions")}</p>
                    ) : (
                      thesisVersions.map((v) => (
                        <button
                          key={v.id}
                          onClick={() => handleCreateLink(v.id)}
                          disabled={busy}
                          className="block w-full text-left text-[11.5px] rounded-md px-2 py-1 disabled:opacity-40"
                          style={{ background: "var(--card)", color: "var(--text)" }}
                        >
                          {t("vault.links.thesisOption", { version: v.version })} — {v.thesis_summary.slice(0, 60)}
                        </button>
                      ))
                    )
                  )}
                </>
              ) : (
                goals !== null && (
                  goals.length === 0 ? (
                    <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("vault.links.noGoals")}</p>
                  ) : (
                    goals.map((g) => (
                      <button
                        key={g.id}
                        onClick={() => handleCreateLink(g.id)}
                        disabled={busy}
                        className="block w-full text-left text-[11.5px] rounded-md px-2 py-1 disabled:opacity-40"
                        style={{ background: "var(--card)", color: "var(--text)" }}
                      >
                        {g.label || g.goal_type}
                      </button>
                    ))
                  )
                )
              )}

              {error && <p className="text-[11px]" style={{ color: "#ef4444" }}>{error}</p>}

              <button onClick={() => setAdding(false)} className="text-[11px]" style={{ color: "var(--muted)" }}>
                {t("vault.links.cancel")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function VaultItemCard({
  item, onEdit, onDeleted,
}: {
  item: VaultItem;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      await libraryApi.remove(item.id);
      onDeleted();
    } catch {
      setError(t("vault.deleteError"));
      setDeleting(false);
      setConfirming(false);
    }
  };

  const extraTickers = item.entity_refs.filter((r) => r.value !== item.ticker);

  return (
    <div className="rounded-xl border p-3.5" style={{ borderColor: "var(--border)", background: "var(--raised)" }}>
      <div className="flex items-start justify-between gap-3 mb-1.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 flex-wrap mb-1">
            <Badge tone="accent">{t(`vault.itemTypes.${item.item_type}`)}</Badge>
            {item.ticker && <Badge tone="neutral">{item.ticker}</Badge>}
            {extraTickers.map((r) => (
              <Badge key={r.value} tone="neutral">{r.value}</Badge>
            ))}
          </div>
          <p className="text-[14px] font-bold leading-snug" style={{ color: "var(--text)" }}>{item.title}</p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button onClick={onEdit} aria-label={t("vault.edit.button")}>
            <Pencil className="w-3.5 h-3.5" style={{ color: "var(--muted)" }} />
          </button>
          <button onClick={() => setConfirming(true)} aria-label={t("vault.delete.button")}>
            <Trash2 className="w-3.5 h-3.5" style={{ color: "var(--muted)" }} />
          </button>
        </div>
      </div>

      {item.body && (
        <p className="text-[12px] leading-relaxed whitespace-pre-wrap mt-1.5" style={{ color: "var(--sub)" }}>
          {item.body}
        </p>
      )}

      <p className="text-[10px] mt-2" style={{ color: "var(--muted)" }}>
        {formatDate(item.created_at, i18n.language)}
      </p>

      <VaultLinksSection item={item} />

      {error && <p className="text-[11px] mt-1.5" style={{ color: "#ef4444" }}>{error}</p>}

      {confirming && (
        <div className="mt-2.5 pt-2.5 border-t flex items-center justify-between gap-3" style={{ borderColor: "var(--border)" }}>
          <p className="text-[11.5px]" style={{ color: "var(--sub)" }}>{t("vault.delete.confirm")}</p>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={handleDelete}
              disabled={deleting}
              className="text-[11.5px] font-semibold disabled:opacity-40"
              style={{ color: "#ef4444" }}
            >
              {deleting ? t("vault.delete.deleting") : t("vault.delete.button")}
            </button>
            <button onClick={() => setConfirming(false)} disabled={deleting} className="text-[11.5px]" style={{ color: "var(--muted)" }}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function VaultPage() {
  return (
    <Suspense fallback={null}>
      <VaultPageContent />
    </Suspense>
  );
}

// useSearchParams() (for the ?ticker= deep link from Portfolio/Radar,
// Fase 2D) requires a Suspense boundary around it in the app router — same
// pattern already used by etf/compare/page.tsx.
function VaultPageContent() {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isAuthenticated, authRestoring } = useAuthStore();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [items, setItems] = useState<VaultItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [typeFilter, setTypeFilter] = useState<string | null>(null);
  // Fase 2D — Portfolio/Radar link here with ?ticker=X (see
  // VaultRelatedPanel), so the filter they expect to land on must already
  // be applied on first render, not just available to pick from a chip.
  const [tickerFilter, setTickerFilter] = useState<string | null>(() => searchParams.get("ticker"));
  const [facets, setFacets] = useState<{
    item_types: { value: string; count: number }[];
    tickers: { value: string; count: number }[];
  }>({ item_types: [], tickers: [] });
  const [tickerMenuOpen, setTickerMenuOpen] = useState(false);

  const [creating, setCreating] = useState(false);
  const [editingItem, setEditingItem] = useState<VaultItem | null>(null);

  useEffect(() => {
    if (!authRestoring && !isAuthenticated) { router.push("/login"); return; }
  }, [isAuthenticated, authRestoring, router]);

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(handle);
  }, [q]);

  const fetchPage = async (offset: number, append: boolean) => {
    setLoading(true);
    setLoadError(false);
    try {
      const res = await libraryApi.list({
        ticker: tickerFilter ?? undefined,
        item_type: typeFilter ?? undefined,
        q: debouncedQ || undefined,
        limit: PAGE_SIZE,
        offset,
      });
      setItems((prev) => (append ? [...prev, ...res.data.items] : res.data.items));
      setTotal(res.data.total);
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (authRestoring || !isAuthenticated) return;
    fetchPage(0, false);
    libraryApi.facets().then((res) => setFacets(res.data)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authRestoring, isAuthenticated, debouncedQ, typeFilter, tickerFilter]);

  if (authRestoring) return null;
  if (!isAuthenticated) return null;

  const hasFilters = !!(debouncedQ || typeFilter || tickerFilter);
  const canLoadMore = items.length < total;

  const refreshFacets = () => {
    libraryApi.facets().then((res) => setFacets(res.data)).catch(() => {});
  };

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

            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Archive className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
                <div>
                  <h1 className="text-2xl font-black" style={{ color: "var(--text)" }}>{t("vault.title")}</h1>
                  <p className="text-sm" style={{ color: "var(--muted)" }}>{t("vault.subtitle")}</p>
                </div>
              </div>
              {!creating && !editingItem && (
                <button
                  onClick={() => setCreating(true)}
                  className="flex items-center gap-1.5 text-[12.5px] font-semibold rounded-lg px-3 py-2 shrink-0"
                  style={{ background: "var(--accent-l)", color: "#0a0a0a" }}
                >
                  <Plus className="w-4 h-4" /> {t("vault.create.button")}
                </button>
              )}
            </div>

            {creating && (
              <CreateOrEditForm
                initial={null}
                onCancel={() => setCreating(false)}
                onSaved={(item) => {
                  setItems((prev) => [item, ...prev]);
                  setTotal((n) => n + 1);
                  setCreating(false);
                  refreshFacets();
                }}
              />
            )}

            {editingItem && (
              <CreateOrEditForm
                initial={editingItem}
                onCancel={() => setEditingItem(null)}
                onSaved={(item) => {
                  setItems((prev) => prev.map((it) => (it.id === item.id ? item : it)));
                  setEditingItem(null);
                  refreshFacets();
                }}
              />
            )}

            <Card padding="p-3">
              <div className="flex items-center gap-2 mb-2.5">
                <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder={t("vault.searchPlaceholder")}
                  className="w-full text-[13px] bg-transparent outline-none"
                  style={{ color: "var(--text)" }}
                />
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setTypeFilter(null)}
                  className="text-[11px] font-semibold px-2 py-1 rounded-md"
                  style={{
                    background: typeFilter === null ? "var(--accent-l)" : "transparent",
                    color: typeFilter === null ? "#0a0a0a" : "var(--muted)",
                    border: typeFilter === null ? "none" : "1px solid var(--border)",
                  }}
                >
                  {t("vault.filters.allTypes")}
                </button>
                {facets.item_types.map((ft) => (
                  <button
                    key={ft.value}
                    onClick={() => setTypeFilter(ft.value === typeFilter ? null : ft.value)}
                    className="text-[11px] font-semibold px-2 py-1 rounded-md"
                    style={{
                      background: typeFilter === ft.value ? "var(--accent-l)" : "transparent",
                      color: typeFilter === ft.value ? "#0a0a0a" : "var(--muted)",
                      border: typeFilter === ft.value ? "none" : "1px solid var(--border)",
                    }}
                  >
                    {t(`vault.itemTypes.${ft.value}`)} ({ft.count})
                  </button>
                ))}

                {facets.tickers.length > 0 && (
                  <div className="relative">
                    <button
                      onClick={() => setTickerMenuOpen((v) => !v)}
                      className="flex items-center gap-1 text-[11px] font-semibold px-2 py-1 rounded-md"
                      style={{
                        background: tickerFilter ? "var(--accent-l)" : "transparent",
                        color: tickerFilter ? "#0a0a0a" : "var(--muted)",
                        border: tickerFilter ? "none" : "1px solid var(--border)",
                      }}
                    >
                      {tickerFilter ?? t("vault.filters.allTickers")} <ChevronDown className="w-3 h-3" />
                    </button>
                    {tickerMenuOpen && (
                      <div
                        className="absolute left-0 top-full mt-1 rounded-lg border py-1 z-10 max-h-56 overflow-y-auto min-w-[140px]"
                        style={{ background: "var(--card)", borderColor: "var(--border)" }}
                      >
                        <button
                          onClick={() => { setTickerFilter(null); setTickerMenuOpen(false); }}
                          className="w-full text-left text-[11.5px] px-3 py-1.5"
                          style={{ color: "var(--muted)" }}
                        >
                          {t("vault.filters.allTickers")}
                        </button>
                        {facets.tickers.map((ft) => (
                          <button
                            key={ft.value}
                            onClick={() => { setTickerFilter(ft.value); setTickerMenuOpen(false); }}
                            className="w-full text-left text-[11.5px] px-3 py-1.5"
                            style={{ color: "var(--text)" }}
                          >
                            {ft.value} ({ft.count})
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {hasFilters && (
                  <button
                    onClick={() => { setQ(""); setTypeFilter(null); setTickerFilter(null); }}
                    className="text-[11px] font-semibold"
                    style={{ color: "var(--accent-l)" }}
                  >
                    {t("vault.filters.clear")}
                  </button>
                )}
              </div>
            </Card>

            <SectionHeader
              title={t("vault.itemCount", { count: total })}
            />

            {loading && items.length === 0 ? (
              <div className="flex items-center gap-2 py-6 justify-center">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>{t("vault.loading")}</span>
              </div>
            ) : loadError ? (
              <ErrorState description={t("vault.loadError")} onRetry={() => fetchPage(0, false)} />
            ) : items.length === 0 ? (
              <EmptyState title={hasFilters ? t("vault.emptyFiltered") : t("vault.empty")} />
            ) : (
              <div className="space-y-2.5">
                {items.map((item) => (
                  <VaultItemCard
                    key={item.id}
                    item={item}
                    onEdit={() => setEditingItem(item)}
                    onDeleted={() => {
                      setItems((prev) => prev.filter((it) => it.id !== item.id));
                      setTotal((n) => Math.max(0, n - 1));
                      refreshFacets();
                    }}
                  />
                ))}
              </div>
            )}

            {canLoadMore && !loading && (
              <div className="flex justify-center pt-1">
                <button
                  onClick={() => fetchPage(items.length, true)}
                  className="text-[12px] font-semibold"
                  style={{ color: "var(--accent-l)" }}
                >
                  {t("vault.loadMore")}
                </button>
              </div>
            )}
            {loading && items.length > 0 && (
              <div className="flex justify-center py-2">
                <Loader2 className="w-4 h-4 animate-spin" style={{ color: "var(--muted)" }} />
              </div>
            )}

          </div>
        </main>
      </div>
    </div>
  );
}
