import { shouldSilentlyRefresh } from "./appResumeRefreshGuard";

describe("shouldSilentlyRefresh", () => {
  it("fresh data: returning from background should NOT trigger a refetch", () => {
    expect(shouldSilentlyRefresh({ lastFetchedAt: 1000, now: 1000 + 10_000, staleMs: 60_000, inFlight: false })).toBe(false);
  });

  it("stale data: returning from background SHOULD trigger a refetch", () => {
    expect(shouldSilentlyRefresh({ lastFetchedAt: 1000, now: 1000 + 70_000, staleMs: 60_000, inFlight: false })).toBe(true);
  });

  it("exactly at the staleness boundary counts as stale (inclusive)", () => {
    expect(shouldSilentlyRefresh({ lastFetchedAt: 0, now: 60_000, staleMs: 60_000, inFlight: false })).toBe(true);
  });

  it("never issues a duplicate concurrent request, even when data is stale", () => {
    expect(shouldSilentlyRefresh({ lastFetchedAt: 0, now: 999_999, staleMs: 60_000, inFlight: true })).toBe(false);
  });

  it("multiple rapid background/active transitions while a refresh is in flight stay false every time", () => {
    const params = { lastFetchedAt: 0, now: 100_000, staleMs: 60_000, inFlight: true };
    expect(shouldSilentlyRefresh(params)).toBe(false);
    expect(shouldSilentlyRefresh(params)).toBe(false);
    expect(shouldSilentlyRefresh(params)).toBe(false);
  });

  it("never-fetched (lastFetchedAt = 0) is treated as stale once staleMs has elapsed since epoch", () => {
    expect(shouldSilentlyRefresh({ lastFetchedAt: 0, now: 60_000, staleMs: 60_000, inFlight: false })).toBe(true);
  });
});
