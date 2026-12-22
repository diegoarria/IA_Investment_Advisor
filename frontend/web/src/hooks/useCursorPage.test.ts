// Nuvos Vault, Fase D.1 — useCursorPage. Exercises the real hook against
// a mocked fetchPage (not a reimplementation of its logic), covering the
// explicit D.1 quality requirements: loading/error/empty states,
// cursor-based pagination, duplicate prevention across pages, and that a
// genuinely empty first page never gets mistaken for a failure.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useCursorPage } from "./useCursorPage";

afterEach(() => cleanup());

interface Row { id: string; label: string }
const idOf = (r: Row) => r.id;

describe("useCursorPage — loading / empty / error", () => {
  it("starts in a loading state before the first fetch resolves", () => {
    const fetchPage = vi.fn().mockReturnValue(new Promise(() => {})); // never resolves
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    expect(result.current.loading).toBe(true);
    expect(result.current.items).toEqual([]);
    expect(result.current.error).toBeNull();
  });

  it("a genuinely empty first page is NOT an error — items=[], error=null, hasMore=false", async () => {
    const fetchPage = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.hasMore).toBe(false);
  });

  it("a failed first fetch sets error and stops loading, never silently empty", async () => {
    const fetchPage = vi.fn().mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("network down");
    expect(result.current.hasMore).toBe(false);
  });

  it("a non-empty first page populates items and hasMore from next_cursor", async () => {
    const fetchPage = vi.fn().mockResolvedValue({
      items: [{ id: "1", label: "a" }, { id: "2", label: "b" }],
      nextCursor: "cursor-1",
    });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items).toHaveLength(2);
    expect(result.current.hasMore).toBe(true);
  });
});

describe("useCursorPage — pagination", () => {
  it("loadMore passes the previous page's next_cursor as `before`", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: "1", label: "a" }], nextCursor: "cursor-1" })
      .mockResolvedValueOnce({ items: [{ id: "2", label: "b" }], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loadingMore).toBe(false));

    expect(fetchPage).toHaveBeenNthCalledWith(2, "cursor-1");
    expect(result.current.items.map((r) => r.id)).toEqual(["1", "2"]);
    expect(result.current.hasMore).toBe(false);
  });

  it("appends across multiple loadMore calls and stops when next_cursor is null", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: "1", label: "a" }], nextCursor: "c1" })
      .mockResolvedValueOnce({ items: [{ id: "2", label: "b" }], nextCursor: "c2" })
      .mockResolvedValueOnce({ items: [{ id: "3", label: "c" }], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loadingMore).toBe(false));
    await act(async () => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loadingMore).toBe(false));

    expect(result.current.items.map((r) => r.id)).toEqual(["1", "2", "3"]);
    expect(result.current.hasMore).toBe(false);
    expect(fetchPage).toHaveBeenCalledTimes(3);
  });

  it("loadMore is a no-op once hasMore is false", async () => {
    const fetchPage = vi.fn().mockResolvedValue({ items: [{ id: "1", label: "a" }], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { result.current.loadMore(); });
    expect(fetchPage).toHaveBeenCalledTimes(1); // still just the first load
  });

  it("a second loadMore fired before the first resolves is ignored (concurrency guard)", async () => {
    let resolveFirst: (v: { items: Row[]; nextCursor: string | null }) => void = () => {};
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: "1", label: "a" }], nextCursor: "c1" })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => { result.current.loadMore(); }); // 2nd call: in flight
    act(() => { result.current.loadMore(); }); // 3rd call: must be ignored while in flight
    expect(fetchPage).toHaveBeenCalledTimes(2); // not 3

    await act(async () => { resolveFirst({ items: [{ id: "2", label: "b" }], nextCursor: null }); });
    await waitFor(() => expect(result.current.loadingMore).toBe(false));
    expect(result.current.items.map((r) => r.id)).toEqual(["1", "2"]);
  });
});

describe("useCursorPage — duplicate prevention", () => {
  it("drops an item that reappears in a later page (client-side safety net)", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: "1", label: "a" }, { id: "2", label: "b" }], nextCursor: "c1" })
      // Simulates an overlapping/late-commit-recovery re-read from the
      // backend's own Fase B.1 overlap window legitimately returning an
      // already-seen row again.
      .mockResolvedValueOnce({ items: [{ id: "2", label: "b" }, { id: "3", label: "c" }], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => { result.current.loadMore(); });
    await waitFor(() => expect(result.current.loadingMore).toBe(false));

    expect(result.current.items.map((r) => r.id)).toEqual(["1", "2", "3"]);
  });
});

describe("useCursorPage — reload", () => {
  it("reload() discards everything loaded and refetches from the first page", async () => {
    const fetchPage = vi.fn()
      .mockResolvedValueOnce({ items: [{ id: "1", label: "a" }], nextCursor: "c1" })
      .mockResolvedValueOnce({ items: [{ id: "99", label: "fresh" }], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.items.map((r) => r.id)).toEqual(["1"]);

    act(() => { result.current.reload(); });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.items.map((r) => r.id)).toEqual(["99"]);
    expect(fetchPage).toHaveBeenNthCalledWith(2, undefined);
  });

  it("reload() clears a previous error", async () => {
    const fetchPage = vi.fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ items: [{ id: "1", label: "a" }], nextCursor: null });
    const { result } = renderHook(() => useCursorPage<Row>(fetchPage, idOf));
    await waitFor(() => expect(result.current.error).toBe("boom"));

    act(() => { result.current.reload(); });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeNull();
    expect(result.current.items.map((r) => r.id)).toEqual(["1"]);
  });
});
