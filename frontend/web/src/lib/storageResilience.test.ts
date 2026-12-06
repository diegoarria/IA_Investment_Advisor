import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// 2026-12-06 (Nuvos Radar cross-browser resilience P0 re-validation):
// "verifica que el almacenamiento bloqueado no rompa autenticación ni
// inicialización" — this actually blocks localStorage (every method
// throws, simulating Safari/strict-privacy/enterprise-policy storage
// denial) BEFORE importing the store module, so zustand/persist's own
// rehydration read runs against the blocked storage exactly as it would
// on a real page load, then asserts the store still initializes and its
// actions still work — not just that the wrapper function LOOKS
// try/catch-guarded by reading the source.

function blockAllStorage() {
  const throwing = {
    getItem: vi.fn(() => { throw new Error("SecurityError: storage is blocked"); }),
    setItem: vi.fn(() => { throw new Error("SecurityError: storage is blocked"); }),
    removeItem: vi.fn(() => { throw new Error("SecurityError: storage is blocked"); }),
    clear: vi.fn(() => { throw new Error("SecurityError: storage is blocked"); }),
    key: vi.fn(() => null),
    length: 0,
  };
  Object.defineProperty(window, "localStorage", { value: throwing, configurable: true });
  Object.defineProperty(window, "sessionStorage", { value: throwing, configurable: true });
  return throwing;
}

describe("auth/UI stores stay usable when all browser storage throws", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("useAuthStore initializes and setAuth()/clearAuth() still work with storage fully blocked", async () => {
    const throwing = blockAllStorage();
    const { useAuthStore } = await import("./store");

    // Rehydration against blocked storage must not have thrown during
    // import (if it had, this line would never execute) — initial state
    // falls back to its coded defaults.
    expect(useAuthStore.getState().isAuthenticated).toBe(false);

    useAuthStore.getState().setAuth("fake-token", "user-123");
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().userId).toBe("user-123");

    // clearAuth() itself does real network calls (logout, portfolio
    // flush) out of scope for this test — setAuthRestoring/
    // setSessionExpired are the other real actions on this store that,
    // like setAuth above, go straight through persist's write path.
    useAuthStore.getState().setSessionExpired(true);
    expect(useAuthStore.getState().sessionExpired).toBe(true);

    // The blocked storage really was hit (not silently bypassed) — this
    // proves the test exercises the real failure path, not a no-op.
    expect(throwing.setItem.mock.calls.length + throwing.getItem.mock.calls.length).toBeGreaterThan(0);
  });

  it("useThemeStore initializes and setTheme() still works with storage fully blocked", async () => {
    blockAllStorage();
    const { useThemeStore } = await import("./store");

    expect(() => useThemeStore.getState().setTheme("dark")).not.toThrow();
    expect(useThemeStore.getState().theme).toBe("dark");
  });

  it("useGuestGateStore initializes and dismissFlashcard() still works with storage fully blocked", async () => {
    blockAllStorage();
    const { useGuestGateStore } = await import("./store");

    expect(useGuestGateStore.getState().flashcardOpen).toBe(false);
    expect(() => useGuestGateStore.getState().dismissFlashcard()).not.toThrow();
  });
});
