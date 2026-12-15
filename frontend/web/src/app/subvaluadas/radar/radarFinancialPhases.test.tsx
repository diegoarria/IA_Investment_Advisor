import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

// P0 availability audit, 2026-12-01 (MSFT incident): entender-finanzas and
// entender-valuacion are deliberately NOT given an editorial-only fallback
// (see radarEditorialFallback.test.tsx's own docstring) — there is no
// honest numeric content to show without a real diagnostic, so inventing
// one would violate "sin inventar cifras". Their actual bar is narrower:
// never blank, never crash, never lose navigation (the RadarPremiumGate
// chrome — sidebar, ticker bar, search — must still render), and show a
// plain honest message instead of fabricated numbers. Neither page had ANY
// test coverage before this file — confirmed via a repo search before
// writing this.

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    use: <T,>(thenable: unknown): T => {
      if (thenable && typeof thenable === "object" && "__syncValue" in thenable) {
        return (thenable as { __syncValue: T }).__syncValue;
      }
      return actual.use(thenable as Parameters<typeof actual.use>[0]) as T;
    },
  };
});

function syncParams(ticker: string): Promise<{ ticker: string }> {
  return { __syncValue: { ticker }, then: () => {} } as unknown as Promise<{ ticker: string }>;
}

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/subvaluadas/radar/MSFT",
}));
vi.mock("@/components/AppSidebar", () => ({ default: () => <div data-testid="app-sidebar" /> }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => <div data-testid="market-ticker-bar" /> }));
vi.mock("@/lib/store", () => {
  const authState = { userId: "u1", authRestoring: false };
  const useAuthStore = ((selector: (s: typeof authState) => unknown) => selector(authState)) as unknown as {
    (selector: (s: typeof authState) => unknown): unknown;
    getState: () => typeof authState;
  };
  useAuthStore.getState = () => authState;
  // Fase 13 P0 (seguridad multiusuario, ronda 2): the 8 phase pages now
  // read the current tier for the cache key — this mock's tier never
  // changes mid-test, so every test here keeps using the same real key.
  const subState = { tier: "free" as const };
  const useSubscriptionStore = ((selector: (s: typeof subState) => unknown) => selector(subState)) as unknown as {
    (selector: (s: typeof subState) => unknown): unknown;
    getState: () => typeof subState;
  };
  useSubscriptionStore.getState = () => subState;
  return {
    isGuestUser: () => false,
    getGuestId: () => "guest-1",
    useAuthStore,
    useSubscriptionStore,
  };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ i18n: { language: "es" } }) }));

const diagnosticMock = vi.fn();
const searchTickersMock = vi.fn().mockResolvedValue({ data: { results: [] } });
vi.mock("@/lib/api", () => ({
  screenerApi: {
    companyDiagnostic: (...args: unknown[]) => diagnosticMock(...args),
    companyDiagnosticPublic: (...args: unknown[]) => diagnosticMock(...args),
  },
  market: { searchTickers: (...args: unknown[]) => searchTickersMock(...args) },
}));

vi.mock("@/components/subvaluadas/EntenderFinanzasPreview", () => ({
  EntenderFinanzasPreview: () => <div data-testid="finanzas-preview">Finanzas reales</div>,
}));
vi.mock("@/components/subvaluadas/EntenderValuacionPreview", () => ({
  EntenderValuacionPreview: () => <div data-testid="valuacion-preview">Valuación real</div>,
}));

import RadarEntenderFinanzasPage from "./[ticker]/entender-finanzas/page";
import RadarEntenderValuacionPage from "./[ticker]/entender-valuacion/page";
import { clearAllCachedCompanyDiagnostics } from "@/lib/radarDiagnosticCache";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // Fase 13 (perf) / Fase 13 P0 (seguridad multiusuario): the per-
  // identity cache is shared across the 8 phase pages in production
  // (the whole point) — but every test in this file reuses the same
  // ticker ("MSFT") and mocked identity ("u1") to test independent
  // mock sequences, so it must be cleared between tests or a later
  // test would silently reuse an earlier one's cached response.
  clearAllCachedCompanyDiagnostics();
});

function renderPage(Page: (props: { params: Promise<{ ticker: string }> }) => ReactElement) {
  render(<Page params={syncParams("MSFT")} />);
}

describe.each([
  ["Entender las finanzas", RadarEntenderFinanzasPage, "finanzas-preview", "Finanzas reales"],
  ["Entender la valuación", RadarEntenderValuacionPage, "valuacion-preview", "Valuación real"],
] as const)("%s", (_label, Page, previewTestId, previewText) => {
  it("shows the loader while the diagnostic call is in flight, never blank", () => {
    diagnosticMock.mockReturnValue(new Promise(() => {})); // never resolves
    renderPage(Page);
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument(); // navigation chrome intact
    expect(document.querySelector(".animate-spin")).not.toBeNull();
  });

  it("renders the real content on a full diagnostic", async () => {
    diagnosticMock.mockResolvedValue({
      data: { dataAvailability: undefined, ticker: "MSFT", score: 80, pillarScores: {}, valuation: {} },
    });
    renderPage(Page);
    await waitFor(() => expect(screen.getByTestId(previewTestId)).toBeInTheDocument());
    expect(screen.getByText(previewText)).toBeInTheDocument();
  });

  it("a transient diagnostic failure shows an honest message, not fabricated numbers, and keeps navigation", async () => {
    diagnosticMock.mockRejectedValue(new Error("network error"));
    renderPage(Page);
    await waitFor(() => expect(screen.getByText(/No se pudo cargar el diagnóstico financiero real de MSFT/)).toBeInTheDocument());
    expect(screen.queryByTestId(previewTestId)).not.toBeInTheDocument();
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();
  });

  it("a degraded (no-valuation) diagnostic shows the honest DegradedTickerCard state, never crashes", async () => {
    diagnosticMock.mockResolvedValue({ data: { dataAvailability: "unavailable", ticker: "MSFT" } });
    renderPage(Page);
    await waitFor(() => expect(screen.getByText(/Sin valoración disponible/)).toBeInTheDocument());
    expect(screen.queryByTestId(previewTestId)).not.toBeInTheDocument();
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();
  });

  // 2026-12-07 P0 (AAPL incident): TabNav (all 7 phases) must survive every
  // way the diagnostic can fail, same invariant as the 6 editorial-capable
  // pages in radarEditorialFallback.test.tsx — these two pages have no
  // editorial fallback, but they must still show their own structure,
  // navigation, and an honest "unavailable" state, never a blank screen.
  const ALL_7_LABELS = ["Negocio", "Finanzas", "Líderes", "Industria", "Valuación", "Riesgos", "Mi tesis"];
  const FAILURE_MODES: [string, () => void][] = [
    ["HTTP 500", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("Internal Server Error"), { response: { status: 500 } }))],
    ["HTTP 503", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("Service Unavailable"), { response: { status: 503 } }))],
    ["timeout", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("timeout of 100000ms exceeded"), { code: "ECONNABORTED" }))],
    ["network error", () => diagnosticMock.mockRejectedValue(new Error("Network Error"))],
    ["invalid/malformed JSON body", () => diagnosticMock.mockResolvedValue({ data: "not-an-object" })],
    ["empty response", () => diagnosticMock.mockResolvedValue({ data: null })],
    ["insufficient_data (resolved but degraded)", () => diagnosticMock.mockResolvedValue({ data: { ticker: "MSFT", dataAvailability: "unavailable" } })],
    ["no cache / no persisted fallback (resolved, fully empty)", () => diagnosticMock.mockResolvedValue({ data: {} })],
    ["Supabase-shaped error", () => diagnosticMock.mockRejectedValue(new Error("PGRST116: supabase query failed"))],
    ["external-provider-shaped error (FMP/Finnhub)", () => diagnosticMock.mockRejectedValue(new Error("FMP rate limit exceeded"))],
    ["expired session (401)", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("Unauthorized"), { response: { status: 401 } }))],
  ];

  it.each(FAILURE_MODES)("TabNav (all 7 phases) stays visible when the diagnostic fails with: %s", async (_mode, arrangeFailure) => {
    arrangeFailure();
    renderPage(Page);
    await waitFor(() => {
      for (const label of ALL_7_LABELS) expect(screen.getByText(label)).toBeInTheDocument();
    });
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();
    expect(screen.queryByTestId(previewTestId)).not.toBeInTheDocument();
  });

  it("clicking Reintentar actually re-fetches and can recover into real content", async () => {
    diagnosticMock.mockRejectedValueOnce(new Error("network error"));
    renderPage(Page);
    const retryButton = await screen.findByText("Reintentar");
    expect(diagnosticMock).toHaveBeenCalledTimes(1);
    diagnosticMock.mockResolvedValueOnce({
      data: { dataAvailability: undefined, ticker: "MSFT", score: 80, pillarScores: {}, valuation: {} },
    });
    retryButton.click();
    await waitFor(() => expect(diagnosticMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId(previewTestId)).toBeInTheDocument());
  });

  // P0 root-cause regression, 2026-12-16: confirmed live (Diego) — the
  // real diagnostic call succeeds, but Fase 13's generation counter
  // (radarDiagnosticCache.ts) is bumped by something else (another tab's
  // quickAnalysis settling mid-flight, a login, a tier change) while this
  // exact request is in flight. The old code discarded the result (right)
  // and just returned (wrong) — `data`/`error` both stayed null forever,
  // an indefinite spinner with no error and no "Reintentar" button.
  it("a diagnostic result arriving after the generation was invalidated triggers an automatic retry instead of hanging on the loader forever", async () => {
    let resolveFirst: (v: unknown) => void = () => {};
    const firstCall = new Promise((resolve) => { resolveFirst = resolve; });
    diagnosticMock.mockReturnValueOnce(firstCall);

    renderPage(Page);
    await waitFor(() => expect(diagnosticMock).toHaveBeenCalledTimes(1));

    // The real-world race: something else invalidates the shared cache
    // while this page's own request is still in flight.
    clearAllCachedCompanyDiagnostics();

    // Queue the retry's response before resolving the stale one — resolving
    // it can synchronously trigger the retry, which reads the next mock
    // immediately.
    diagnosticMock.mockResolvedValueOnce({
      data: { dataAvailability: undefined, ticker: "MSFT", score: 80, pillarScores: {}, valuation: {} },
    });
    resolveFirst({
      data: { dataAvailability: undefined, ticker: "MSFT", score: 80, pillarScores: {}, valuation: {} },
    });

    // Before the fix: stuck here forever. Now: the stale result is
    // correctly discarded, but the page retries once automatically under
    // the new generation, which succeeds and reaches real content.
    await waitFor(() => expect(diagnosticMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId(previewTestId)).toBeInTheDocument());
    expect(document.querySelector(".animate-spin")).toBeNull();
  });
});
