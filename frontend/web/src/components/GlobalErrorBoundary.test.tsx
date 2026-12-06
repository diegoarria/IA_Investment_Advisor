import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import GlobalErrorBoundary from "./GlobalErrorBoundary";

// 2026-12-06 (Nuvos Radar cross-browser resilience P0 re-validation):
// "verifica que la recuperación de chunks obsoletos no genera bucles de
// recarga" — these tests exercise the actual guard logic (sessionStorage
// one-shot key), not just read the code and assume it works.

function Thrower({ message }: { message: string }): never {
  throw new Error(message);
}

function freshSessionStorage() {
  sessionStorage.clear();
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  freshSessionStorage();
});

describe("GlobalErrorBoundary — stale chunk auto-reload", () => {
  it("reloads exactly once for a stale-chunk-shaped error", () => {
    const reloadSpy = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ reload: reloadSpy } as unknown as Location);
    // Suppress React's own error-boundary console noise for this expected throw.
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <GlobalErrorBoundary>
        <Thrower message="Loading chunk 42 failed." />
      </GlobalErrorBoundary>
    );

    expect(reloadSpy).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("nuvos_chunk_reload_attempted")).toBe("1");
  });

  it("does NOT reload again for a second stale-chunk error before a clean remount — no infinite loop", () => {
    const reloadSpy = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ reload: reloadSpy } as unknown as Location);
    vi.spyOn(console, "error").mockImplementation(() => {});

    // Simulate the guard already being set from a PRIOR attempt in this
    // same tab session (the real scenario: reload() doesn't synchronously
    // tear the JS context down in a test environment, so without this
    // guard a persistently-broken chunk would reload on every single
    // subsequent render — this is exactly the loop the guard exists to
    // prevent).
    sessionStorage.setItem("nuvos_chunk_reload_attempted", "1");

    render(
      <GlobalErrorBoundary>
        <Thrower message="Loading chunk 7 failed." />
      </GlobalErrorBoundary>
    );

    expect(reloadSpy).not.toHaveBeenCalled();
  });

  it("clears the guard on a clean mount, so a LATER real incident still gets one fresh reload attempt", () => {
    sessionStorage.setItem("nuvos_chunk_reload_attempted", "1");
    render(
      <GlobalErrorBoundary>
        <div>healthy content</div>
      </GlobalErrorBoundary>
    );
    expect(sessionStorage.getItem("nuvos_chunk_reload_attempted")).toBeNull();
  });

  it("does NOT auto-reload for an ordinary (non-chunk-shaped) render error — shows the fallback message instead", () => {
    const reloadSpy = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({ reload: reloadSpy } as unknown as Location);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { getByText } = render(
      <GlobalErrorBoundary>
        <Thrower message="TypeError: cannot read properties of undefined" />
      </GlobalErrorBoundary>
    );

    expect(reloadSpy).not.toHaveBeenCalled();
    expect(getByText("Algo salió mal. Por favor recarga la página.")).toBeTruthy();
  });
});
