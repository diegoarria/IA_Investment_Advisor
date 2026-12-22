// Nuvos Vault, Fase D.1 — shared cursor-pagination hook.
//
// Why this is new: today this codebase has two independent, hand-rolled
// copies of "fetch a page, append, track a cursor/offset, show a Cargar
// más button" — InvestmentGraphSection.tsx (cursor-based, /api/graph/
// timeline) and vault/page.tsx (offset-based, /api/library). Fase C's 5
// new endpoints (Timeline, Decisions — the two that paginate) use the
// SAME compound `(timestamp, id)` cursor contract on the backend
// (vault_events_service.list_vault_events_page / decisions.py's
// _get_decisions_page), so this is the first real case of that pattern
// repeating 2+ times with an identical contract — the point past which
// extracting a shared hook pays for itself instead of adding an
// abstraction nobody but one caller uses.
//
// Scope: only wraps the "load first page / load more / dedupe / track
// error vs. empty vs. loading" mechanics. It does NOT know about HTTP,
// vaultApi, or any specific endpoint — the caller supplies a `fetchPage`
// function already wired to whichever endpoint, so Research/Connections
// (which don't paginate) simply never use this hook.
import { useCallback, useEffect, useRef, useState } from "react";

export interface CursorPageResult<T> {
  items: T[];
  /** Mirrors the backend's `next_cursor` — null means there is nothing
   * more to page to. */
  nextCursor: string | null;
}

export interface UseCursorPageState<T> {
  items: T[];
  /** True only for the very first load (or a reload()) — never true
   * during loadMore(), so a "Cargar más" UI can tell the two apart. */
  loading: boolean;
  loadingMore: boolean;
  /** Human-readable message for the last failed fetch, or null. Follows
   * this app's existing convention (axios's global 401-refresh
   * interceptor in src/lib/api.ts already handles auth recovery/forced
   * logout before this hook ever sees the rejected promise — this hook
   * does not re-implement that, it only surfaces whatever error survives
   * past it). */
  error: string | null;
  /** False once the backend has returned a null next_cursor — hides the
   * "Cargar más" affordance. Also false while an error is set, since
   * retrying a known-broken page makes more sense via reload(). */
  hasMore: boolean;
  /** Re-fetches from the very first page, discarding everything loaded
   * so far. Does not run automatically when `fetchPage` changes —
   * callers that filter/change tickers etc. must call this explicitly
   * (mirrors this app's existing convention: every other data-fetching
   * screen re-fetches via an explicit effect keyed on its own filter
   * state, not an implicit dependency on a fetcher closure's identity). */
  reload: () => void;
  loadMore: () => void;
}

/**
 * `idOf` extracts a stable identity per item (usually `(row) => row.id`)
 * — used only to drop an item that both a prior page and the current one
 * returned, a defense-in-depth guard against a duplicate render if a
 * caller's loadMore() somehow double-fires (e.g. a double click before
 * the button disables). The backend's compound cursor already guarantees
 * no duplicates server-side (Fase C.1); this is a client-side safety net,
 * not a workaround for a known backend gap.
 */
export function useCursorPage<T>(
  fetchPage: (before?: string) => Promise<CursorPageResult<T>>,
  idOf: (item: T) => string,
): UseCursorPageState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);

  // Refs, not state — these must be read synchronously inside load()
  // without waiting for a re-render, and must never themselves trigger
  // one (they're plumbing, not UI).
  const fetchPageRef = useRef(fetchPage);
  fetchPageRef.current = fetchPage;
  const idOfRef = useRef(idOf);
  idOfRef.current = idOf;
  const cursorRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(async (mode: "first" | "more") => {
    if (inFlightRef.current) return; // guards a double loadMore() firing concurrently
    inFlightRef.current = true;
    if (mode === "first") {
      setLoading(true);
      setError(null);
      cursorRef.current = null;
    } else {
      setLoadingMore(true);
    }
    try {
      const before = mode === "more" ? (cursorRef.current ?? undefined) : undefined;
      const result = await fetchPageRef.current(before);
      setItems((prev) => {
        if (mode === "first") return result.items;
        const seen = new Set(prev.map(idOfRef.current));
        const fresh = result.items.filter((it) => !seen.has(idOfRef.current(it)));
        return [...prev, ...fresh];
      });
      cursorRef.current = result.nextCursor;
      setHasMore(result.nextCursor !== null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo cargar la información.");
      setHasMore(false);
    } finally {
      if (mode === "first") setLoading(false);
      else setLoadingMore(false);
      inFlightRef.current = false;
    }
  }, []);

  const reload = useCallback(() => {
    load("first");
  }, [load]);

  const loadMore = useCallback(() => {
    if (!hasMore || loading || loadingMore || error) return;
    load("more");
  }, [hasMore, loading, loadingMore, error, load]);

  // Only the very first page loads automatically — intentional, see
  // `reload`'s own doc comment above.
  useEffect(() => {
    load("first");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { items, loading, loadingMore, error, hasMore, reload, loadMore };
}
