import { describe, expect, it, vi } from "vitest";

// P0, 2026-11-30 (Radar availability audit): qualitativeContentApi.get had
// NO per-request timeout, and the shared `api` axios instance sets none by
// default either — a hang on this read (stuck Supabase query, cold start)
// never settled the promise at all. The 6 editorial Radar pages gate their
// entire fallback decision on this call's .finally() (`contentLoading`),
// so an unsettled promise here left those pages spinning forever even once
// the financial-diagnostic call had already failed or degraded (neither
// Etapa B's reject-handling nor its degraded-handling fallback could ever
// run, because contentLoading never flipped to false). This test proves
// the fix at the one place that actually matters — the real axios call
// config — rather than through a page-level mock, which bypasses axios
// entirely and can't prove a real timeout exists.
//
// Once this call's promise is guaranteed to settle within a bound, the
// existing reject-path suite (radarEditorialFallback.test.tsx) already
// proves every one of the 8 pages reaches a correct, non-blank terminal
// state from a settled rejection — that part was never the gap.

const getMock = vi.fn().mockResolvedValue({ data: null });
vi.mock("axios", () => ({
  default: {
    create: vi.fn(() => ({
      get: getMock,
      post: getMock,
      interceptors: { response: { use: vi.fn() } },
    })),
  },
}));

describe("qualitativeContentApi.get", () => {
  it("passes a bounded request timeout to axios, so a hung request always eventually rejects", async () => {
    const { qualitativeContentApi } = await import("./api");
    await qualitativeContentApi.get("AAPL");
    expect(getMock).toHaveBeenCalledWith("/api/qualitative-content/AAPL", expect.objectContaining({ timeout: 20000 }));
  });
});
