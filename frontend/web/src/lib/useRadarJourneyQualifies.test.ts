import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";

const getMock = vi.fn();
vi.mock("@/lib/api", () => ({
  qualitativeContentApi: { get: (...args: unknown[]) => getMock(...args) },
}));

let mockTier: "free" | "premium" = "free";
let mockIsTrialPremium = false;
vi.mock("@/lib/store", () => ({
  useSubscriptionStore: () => ({ tier: mockTier, isTrialPremium: mockIsTrialPremium, hasFetchedStatus: true }),
  hasPremiumAccess: (sub: { tier: string; isTrialPremium?: boolean; hasFetchedStatus: boolean }) =>
    sub.hasFetchedStatus ? sub.tier === "premium" || !!sub.isTrialPremium : true,
}));

import { useRadarJourneyQualifies } from "./useRadarJourneyQualifies";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockTier = "free";
  mockIsTrialPremium = false;
});

describe("useRadarJourneyQualifies", () => {
  it("is false for a non-Premium user even when the ticker has published content", async () => {
    mockTier = "free";
    getMock.mockResolvedValue({ data: { business_model_summary: "Real content." } });
    const { result } = renderHook(() => useRadarJourneyQualifies("MCD"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("is true for a Premium user when the ticker has published, non-empty content", async () => {
    mockTier = "premium";
    getMock.mockResolvedValue({ data: { business_model_summary: "Real content.", moat: [], risks: [] } });
    const { result } = renderHook(() => useRadarJourneyQualifies("MCD"));
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("is false for a Premium user when the ticker has no published content (null response)", async () => {
    mockTier = "premium";
    getMock.mockResolvedValue({ data: null });
    const { result } = renderHook(() => useRadarJourneyQualifies("ZZZZ"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("is false for a Premium user when the published row has no business_model_summary", async () => {
    mockTier = "premium";
    getMock.mockResolvedValue({ data: { business_model_summary: "", moat: [], risks: [] } });
    const { result } = renderHook(() => useRadarJourneyQualifies("AAPL"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("is false (never throws) when the content fetch fails", async () => {
    mockTier = "premium";
    getMock.mockRejectedValue(new Error("network error"));
    const { result } = renderHook(() => useRadarJourneyQualifies("AAPL"));
    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(result.current).toBe(false);
  });

  it("is a Premium trial user treated the same as Premium", async () => {
    mockTier = "free";
    mockIsTrialPremium = true;
    getMock.mockResolvedValue({ data: { business_model_summary: "Real content." } });
    const { result } = renderHook(() => useRadarJourneyQualifies("MCD"));
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("re-checks when the ticker changes, reflecting whichever ticker's content just resolved", async () => {
    mockTier = "premium";
    getMock.mockImplementation((ticker: string) =>
      Promise.resolve({ data: ticker === "MCD" ? { business_model_summary: "Real content." } : null })
    );
    const { result, rerender } = renderHook(({ ticker }: { ticker: string }) => useRadarJourneyQualifies(ticker), {
      initialProps: { ticker: "MCD" },
    });
    await waitFor(() => expect(result.current).toBe(true));

    rerender({ ticker: "ZZZZ" });
    await waitFor(() => expect(result.current).toBe(false));
  });
});
