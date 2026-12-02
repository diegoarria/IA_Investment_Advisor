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
vi.mock("@/lib/store", () => ({
  isGuestUser: () => false,
  getGuestId: () => "guest-1",
  useAuthStore: { getState: () => ({ userId: "u1", authRestoring: false }) },
}));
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

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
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
    diagnosticMock.mockResolvedValue({ data: { dataAvailability: undefined, ticker: "MSFT" } });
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
});
