import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const getMock = vi.fn();
vi.mock("@/lib/api", () => ({
  qualitativeContentApi: { get: (...args: unknown[]) => getMock(...args) },
}));

import { useRadarJourneyQualifies } from "./useRadarJourneyQualifies";
import { RADAR_CONFIRMED_PUBLISHED_TICKERS } from "./radarConfirmedPublishedTickers";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// Every test below uses a ticker explicitly NOT on the static safety-net
// list (radarConfirmedPublishedTickers.ts), so it genuinely exercises the
// live qualitativeContentApi.get() path this hook falls back to for any
// ticker published more recently than that snapshot. "ZZZZ"/"NEWCO" are
// guaranteed absent — asserted below so this file breaks loudly instead
// of silently testing the wrong code path if either ever gets added to
// the real snapshot.
const LIVE_CHECK_TICKER = "ZZZZ";
const LIVE_CHECK_TICKER_2 = "NEWCO";
if (RADAR_CONFIRMED_PUBLISHED_TICKERS.has(LIVE_CHECK_TICKER) || RADAR_CONFIRMED_PUBLISHED_TICKERS.has(LIVE_CHECK_TICKER_2)) {
  throw new Error("Test fixture tickers collide with the real static safety-net list — pick different placeholders.");
}

// Diego, 2026-11-29: "NECESITO QUE ABRA AHORA PARA TODOS, PREMIUM, FREE,
// GUESTS, LO QUE SEA, PARA TODOS... ABRE SIEMPRE SIEMPRE SIEMPRE SI O SI."
// No tier check left at all — qualification is content-only, same answer
// for every visitor.
describe("useRadarJourneyQualifies (live content-check path)", () => {
  it("starts unchecked before the first response arrives", () => {
    getMock.mockReturnValue(new Promise(() => {})); // never resolves in this test
    const { result } = renderHook(() => useRadarJourneyQualifies(LIVE_CHECK_TICKER));
    expect(result.current).toEqual({ qualifies: false, checked: false, indeterminate: false });
  });

  it("is true for any visitor when the ticker has published, non-empty content", async () => {
    getMock.mockResolvedValue({ data: { business_model_summary: "Real content.", moat: [], risks: [] } });
    const { result } = renderHook(() => useRadarJourneyQualifies(LIVE_CHECK_TICKER));
    await waitFor(() => expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false }));
  });

  it("is false when the ticker has no published content (null response)", async () => {
    getMock.mockResolvedValue({ data: null });
    const { result } = renderHook(() => useRadarJourneyQualifies(LIVE_CHECK_TICKER));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: false }));
  });

  it("is false when the published row has no business_model_summary", async () => {
    getMock.mockResolvedValue({ data: { business_model_summary: "", moat: [], risks: [] } });
    const { result } = renderHook(() => useRadarJourneyQualifies(LIVE_CHECK_TICKER));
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
    const { result } = renderHook(() => useRadarJourneyQualifies(LIVE_CHECK_TICKER));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: true }));
  });

  it("re-checks when the ticker changes, reflecting whichever ticker's content just resolved", async () => {
    getMock.mockImplementation((ticker: string) =>
      Promise.resolve({ data: ticker === LIVE_CHECK_TICKER ? { business_model_summary: "Real content." } : null })
    );
    const { result, rerender } = renderHook(({ ticker }: { ticker: string }) => useRadarJourneyQualifies(ticker), {
      initialProps: { ticker: LIVE_CHECK_TICKER },
    });
    await waitFor(() => expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false }));

    rerender({ ticker: LIVE_CHECK_TICKER_2 });
    await waitFor(() => expect(result.current).toEqual({ qualifies: false, checked: true, indeterminate: false }));
  });
});

// 2026-12-05 incident: the live backend answered every content-check with
// a technically-successful 200+null — not an error, so none of the above
// retry/indeterminate machinery ever triggered, and all 104 real,
// published tickers were (correctly, per the hook's own design at the
// time) read as "not published" and bounced to the old screen. This
// static list is the fix: a ticker on it is immune to every failure mode
// the tests above cover, because it never even reaches that code path.
describe("useRadarJourneyQualifies (static safety-net path)", () => {
  it("qualifies synchronously, with zero live calls, for a ticker on the confirmed-published list", () => {
    const [aConfirmedTicker] = RADAR_CONFIRMED_PUBLISHED_TICKERS;
    const { result } = renderHook(() => useRadarJourneyQualifies(aConfirmedTicker));
    expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false });
    expect(getMock).not.toHaveBeenCalled();
  });

  it("stays qualified even if the live content-check would say otherwise — reproduces the 2026-12-05 incident", async () => {
    getMock.mockResolvedValue({ data: null }); // the exact response the live backend gave for every ticker that day
    const [aConfirmedTicker] = RADAR_CONFIRMED_PUBLISHED_TICKERS;
    const { result } = renderHook(() => useRadarJourneyQualifies(aConfirmedTicker));
    // Give any stray microtask a chance to run — there should be none.
    await new Promise((r) => setTimeout(r, 10));
    expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false });
    expect(getMock).not.toHaveBeenCalled();
  });

  it("is case-insensitive and trims whitespace, matching how a ticker can arrive from a route param", () => {
    const [aConfirmedTicker] = RADAR_CONFIRMED_PUBLISHED_TICKERS;
    const { result } = renderHook(() => useRadarJourneyQualifies(` ${aConfirmedTicker.toLowerCase()} `));
    expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false });
  });

  it("falls through to the live check for a ticker NOT on the static list", async () => {
    getMock.mockResolvedValue({ data: { business_model_summary: "Real content." } });
    const { result } = renderHook(() => useRadarJourneyQualifies(LIVE_CHECK_TICKER));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(result.current).toEqual({ qualifies: true, checked: true, indeterminate: false });
  });
});
