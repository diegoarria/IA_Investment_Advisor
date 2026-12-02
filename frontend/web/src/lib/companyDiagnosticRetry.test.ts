import { beforeEach, describe, expect, it, vi } from "vitest";

// P0, 2026-12-01 (Radar availability audit, MSFT incident): screenerApi.
// companyDiagnostic/companyDiagnosticPublic used to call axios directly —
// a transient 5xx or dropped connection (a Railway redeploy swap, a
// momentary network blip) surfaced immediately as "No se pudo cargar el
// diagnóstico financiero real" on Radar's Resumen screen, even though the
// underlying persisted valuation was perfectly valid (confirmed live for
// MSFT: a long-published, fully-valid ticker with no malformed snapshot and
// no rate-limit trip anywhere near the incident). These two calls are
// read-only and idempotent, same contract getWithRetry already serves for
// chat/market reads — wiring them through it means a transient failure
// retries with backoff instead of failing the whole screen on the first
// hiccup. A real 4xx (404 no profile, 422 ETF, 400 blank query) is a real
// answer, not a transient failure, and must still pass straight through
// with no retry delay.

const getMock = vi.fn();
vi.mock("axios", () => ({
  default: {
    create: vi.fn(() => ({
      get: getMock,
      post: getMock,
      interceptors: { response: { use: vi.fn() } },
    })),
  },
}));

describe("screenerApi.companyDiagnostic / companyDiagnosticPublic retry behavior", () => {
  beforeEach(() => {
    getMock.mockReset();
  });

  it("retries a transient 503 and resolves once the retry succeeds", async () => {
    vi.useFakeTimers();
    const { screenerApi } = await import("./api");
    const err = { response: { status: 503 } };
    getMock.mockRejectedValueOnce(err).mockResolvedValueOnce({ data: { ok: true } });

    const promise = screenerApi.companyDiagnostic("MSFT", "es");
    await vi.advanceTimersByTimeAsync(1000);
    const res = await promise;

    expect(res).toEqual({ data: { ok: true } });
    expect(getMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("retries a dropped connection (no response status) on the public endpoint", async () => {
    vi.useFakeTimers();
    const { screenerApi } = await import("./api");
    const networkErr = {};
    getMock.mockRejectedValueOnce(networkErr).mockResolvedValueOnce({ data: { ok: true } });

    const promise = screenerApi.companyDiagnosticPublic("MSFT", "guest-1", "es");
    await vi.advanceTimersByTimeAsync(1000);
    const res = await promise;

    expect(res).toEqual({ data: { ok: true } });
    expect(getMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does NOT retry a real 404 — passes it straight through", async () => {
    const { screenerApi } = await import("./api");
    const err = { response: { status: 404 } };
    getMock.mockRejectedValueOnce(err);

    await expect(screenerApi.companyDiagnostic("ZZZZ", "es")).rejects.toBe(err);
    expect(getMock).toHaveBeenCalledTimes(1);
  });
});
