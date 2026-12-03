import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const getMock = vi.fn();
vi.mock("@/lib/api", () => ({
  qualitativeContentApi: { get: (...args: unknown[]) => getMock(...args) },
}));

import { useRadarJourneyQualifies } from "./useRadarJourneyQualifies";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// Diego, 2026-11-29: "NECESITO QUE ABRA AHORA PARA TODOS, PREMIUM, FREE,
// GUESTS, LO QUE SEA, PARA TODOS... ABRE SIEMPRE SIEMPRE SIEMPRE SI O SI."
// No tier check left at all — qualification is content-only, same answer
// for every visitor.
describe("useRadarJourneyQualifies", () => {
  it("starts unchecked before the first response arrives", () => {
    getMock.mockReturnValue(new Promise(() => {})); // never resolves in this test
    const { result } = renderHook(() => useRadarJourneyQualifies("MCD"));
    expect(result.current).toEqual({ qualifies: false, checked: false, indeterminate: false });
  });

  it("is true for any visitor when the ticker has published, non-empty content", async () => {
    getMock.mockResolvedValue({ data: { business_model_summary: "Real content.", moat: [], risks: [] } });
    const { result } = renderHook(() => useRadarJourneyQualifies("MCD"));
    await waitFor(() => expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false }));
  });

  it("is false when the ticker has no published content (null response)", async () => {
    getMock.mockResolvedValue({ data: null });
    const { result } = renderHook(() => useRadarJourneyQualifies("ZZZZ"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: false }));
  });

  it("is false when the published row has no business_model_summary", async () => {
    getMock.mockResolvedValue({ data: { business_model_summary: "", moat: [], risks: [] } });
    const { result } = renderHook(() => useRadarJourneyQualifies("AAPL"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: false }));
  });

  // 2026-12-03 P0 audit fix: the qualitative-content endpoint represents
  // genuine absence as a 200+null (covered above), never a thrown error —
  // so a rejection here is always indeterminate, never a confirmed
  // non-qualification. The old contract conflated the two, which could
  // silently send a real Radar-eligible ticker back to the OLD screen
  // during an outage. See useRadarJourneyQualifies.ts's own doc comment.
  it("is indeterminate (never throws, never confirms non-qualification) when the content fetch fails", async () => {
    getMock.mockRejectedValue(new Error("network error"));
    const { result } = renderHook(() => useRadarJourneyQualifies("AAPL"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: true }));
  });

  it("re-checks when the ticker changes, reflecting whichever ticker's content just resolved", async () => {
    getMock.mockImplementation((ticker: string) =>
      Promise.resolve({ data: ticker === "MCD" ? { business_model_summary: "Real content." } : null })
    );
    const { result, rerender } = renderHook(({ ticker }: { ticker: string }) => useRadarJourneyQualifies(ticker), {
      initialProps: { ticker: "MCD" },
    });
    await waitFor(() => expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false }));

    rerender({ ticker: "ZZZZ" });
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: false }));
  });
});
