import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

// These 6 pages unwrap their `params` prop with React's `use()`, which
// suspends on a real Promise until it settles on a later microtask — fine
// in the real app (Next.js resolves `params` long before the component
// mounts), but awkward to flush deterministically under RTL/jsdom without
// extra `act()` gymnastics. Since every test here only ever needs a single,
// already-known ticker, `use()` is overridden (for this test file only) to
// read a pre-computed value synchronously when given one of our own
// `syncParams(...)` objects, and to fall back to the real implementation
// otherwise — the pages under test are otherwise completely unmodified.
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

// P0 availability regression suite — Etapa B, 2026-11-30: "Si falla el
// diagnóstico financiero, el contenido editorial debe seguir apareciendo
// normalmente. No dejes que un error financiero bloquee la pantalla
// completa." Covers the 6 purely-editorial phase pages. entender-finanzas/
// entender-valuacion are deliberately NOT covered here — they have no
// editorial dependency and were not touched by this change.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/subvaluadas/radar/MCD",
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
const qualitativeMock = vi.fn();
const searchTickersMock = vi.fn().mockResolvedValue({ data: { results: [] } });
vi.mock("@/lib/api", () => ({
  screenerApi: {
    companyDiagnostic: (...args: unknown[]) => diagnosticMock(...args),
    companyDiagnosticPublic: (...args: unknown[]) => diagnosticMock(...args),
  },
  qualitativeContentApi: { get: (...args: unknown[]) => qualitativeMock(...args) },
  market: { searchTickers: (...args: unknown[]) => searchTickersMock(...args) },
}));

import RadarResumenPage from "./[ticker]/page";
import RadarEntenderNegocioPage from "./[ticker]/entender-negocio/page";
import RadarConocerLiderazgoPage from "./[ticker]/conocer-liderazgo/page";
import RadarEntenderIndustriaPage from "./[ticker]/entender-industria/page";
import RadarVigilarRiesgosPage from "./[ticker]/riesgos-a-vigilar/page";
import RadarConstruirTesisPage from "./[ticker]/construir-tesis/page";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function rejectDiagnostic() {
  diagnosticMock.mockRejectedValue(new Error("network error"));
}

// BABA, 2026-11-30: a diagnostic call that SUCCEEDS but comes back degraded
// (no valuation computed for this ticker) is a different failure mode from
// a rejected promise — isFullDiagnostic(data) is false, so these pages used
// to fall straight into DegradedTickerCard, which explicitly says editorial
// content isn't available without a full ficha. That's wrong once a ticker
// has real published editorial content (confirmed live for BABA, part of
// Lote 1) — same P0 principle as the reject-case tests above, just for the
// other way a diagnostic can come back incomplete.
function degradeDiagnostic() {
  diagnosticMock.mockResolvedValue({ data: { dataAvailability: "unavailable" } });
}

const REAL_EDITORIAL = {
  business_model_summary: "McDonald's opera y da franquicias de restaurantes de comida rápida.",
  moat: [],
  risks: [{ category: "competencia", fact_type: "hecho", explanation: "Presión de competidores regionales.", evidence: "", watch_indicator: "", uncertainty: "", source_name: "", source_document_date: null, source_accessed_at: null, confidence: "alta" }],
};

function renderPage(Page: (props: { params: Promise<{ ticker: string }> }) => ReactElement, body: unknown) {
  qualitativeMock.mockResolvedValue({ data: body });
  render(<Page params={syncParams("MCD")} />);
}

describe("Radar editorial-only phases — financial diagnostic fails, editorial still renders", () => {
  it("Resumen (page.tsx): shows editorial content, not a blank error screen", async () => {
    rejectDiagnostic();
    renderPage(RadarResumenPage, { ...REAL_EDITORIAL, leadership: null, industry: null });
    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
    expect(screen.getByText(/No se pudo cargar el diagnóstico financiero real/)).toBeInTheDocument();
  });

  it("Entender el negocio: shows editorial content when financial diagnostic fails", async () => {
    rejectDiagnostic();
    renderPage(RadarEntenderNegocioPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
  });

  it("Riesgos a vigilar: shows editorial content when financial diagnostic fails", async () => {
    rejectDiagnostic();
    renderPage(RadarVigilarRiesgosPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/Presión de competidores regionales/)).toBeInTheDocument());
  });

  it("Construir tesis: shows editorial content when financial diagnostic fails", async () => {
    rejectDiagnostic();
    renderPage(RadarConstruirTesisPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/Presión de competidores regionales/)).toBeInTheDocument());
  });

  it("Conocer liderazgo: shows CEO content when financial diagnostic fails", async () => {
    rejectDiagnostic();
    renderPage(RadarConocerLiderazgoPage, {
      leadership: { ceo: { name: "Chris Kempczinski", role_explanation: "CEO desde 2019." } },
    });
    await waitFor(() => expect(screen.getByText("Chris Kempczinski")).toBeInTheDocument());
  });

  it("Entender la industria: shows competitor content when financial diagnostic fails", async () => {
    rejectDiagnostic();
    renderPage(RadarEntenderIndustriaPage, {
      industry: { competitors: [{ segment: "Comida rápida", rivals: ["Burger King", "Wendy's"], note: "", source_name: "", confidence: "alta" }] },
    });
    await waitFor(() => expect(screen.getByText(/Burger King, Wendy's/)).toBeInTheDocument());
  });

  it("both calls fail: shows only the plain error, never fabricated content (Resumen)", async () => {
    rejectDiagnostic();
    qualitativeMock.mockRejectedValue(new Error("network error"));
    render(<RadarResumenPage params={syncParams("MCD")} />);
    await waitFor(() => expect(screen.getByText(/No se pudo cargar el diagnóstico financiero real/)).toBeInTheDocument());
    expect(screen.queryByText(/Todavía no hay contenido disponible/)).not.toBeInTheDocument();
  });
});

describe("Radar editorial-only phases — financial diagnostic succeeds but is degraded (no valuation), editorial still renders", () => {
  it("Resumen (page.tsx): shows editorial content instead of DegradedTickerCard's 'sin contenido editorial' message", async () => {
    degradeDiagnostic();
    renderPage(RadarResumenPage, { ...REAL_EDITORIAL, leadership: null, industry: null });
    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
    expect(screen.queryByText(/no disponible sin una ficha financiera completa/)).not.toBeInTheDocument();
  });

  it("Entender el negocio: shows editorial content when diagnostic is degraded", async () => {
    degradeDiagnostic();
    renderPage(RadarEntenderNegocioPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
  });

  it("Riesgos a vigilar: shows editorial content when diagnostic is degraded", async () => {
    degradeDiagnostic();
    renderPage(RadarVigilarRiesgosPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/Presión de competidores regionales/)).toBeInTheDocument());
  });

  it("Construir tesis: shows editorial content when diagnostic is degraded", async () => {
    degradeDiagnostic();
    renderPage(RadarConstruirTesisPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/Presión de competidores regionales/)).toBeInTheDocument());
  });

  it("Conocer liderazgo: shows CEO content when diagnostic is degraded", async () => {
    degradeDiagnostic();
    renderPage(RadarConocerLiderazgoPage, {
      leadership: { ceo: { name: "Chris Kempczinski", role_explanation: "CEO desde 2019." } },
    });
    await waitFor(() => expect(screen.getByText("Chris Kempczinski")).toBeInTheDocument());
  });

  it("Entender la industria: shows competitor content when diagnostic is degraded", async () => {
    degradeDiagnostic();
    renderPage(RadarEntenderIndustriaPage, {
      industry: { competitors: [{ segment: "Comida rápida", rivals: ["Burger King", "Wendy's"], note: "", source_name: "", confidence: "alta" }] },
    });
    await waitFor(() => expect(screen.getByText(/Burger King, Wendy's/)).toBeInTheDocument());
  });

  it("both degraded and no editorial content: falls back to DegradedTickerCard, never fabricated content (Resumen)", async () => {
    degradeDiagnostic();
    qualitativeMock.mockResolvedValue({ data: null });
    render(<RadarResumenPage params={syncParams("MCD")} />);
    await waitFor(() => expect(screen.getByText(/Sin valoración disponible/)).toBeInTheDocument());
    expect(screen.queryByText(/No encontramos una ficha financiera completa/)).not.toBeInTheDocument();
  });

  // 2026-12-06 (104-ticker matrix re-validation, real bug found live for
  // BA/DOW/EQIX/... on a slow backend): the diagnostic and editorial
  // fetches are two independent, differently-timed network calls fired
  // in parallel — the degraded-but-successful branch (unlike the
  // rejected-diagnostic branch right above it) never checked
  // `contentLoading` before deciding between RadarEditorialOnlyFallback
  // and DegradedTickerCard, so a diagnostic that resolves (degraded)
  // BEFORE the editorial fetch settles got exactly one render where
  // `hasFallbackContent` was still false — landing on DegradedTickerCard
  // even though real, published editorial content was moments away.
  it("degraded diagnostic resolves BEFORE editorial content does — must still end up showing the real editorial, never the premature DegradedTickerCard", async () => {
    degradeDiagnostic(); // resolves on the very next microtask
    let resolveEditorial: (v: { data: unknown }) => void;
    qualitativeMock.mockReturnValue(
      new Promise((resolve) => { resolveEditorial = resolve; }) // deliberately slower than the diagnostic
    );
    render(<RadarResumenPage params={syncParams("MCD")} />);

    // Give the (faster) diagnostic call time to resolve and render first.
    await waitFor(() => expect(diagnosticMock).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));

    // NOW the editorial content arrives.
    resolveEditorial!({ data: { ...REAL_EDITORIAL, leadership: null, industry: null } });

    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
    expect(screen.queryByText(/no disponible sin una ficha financiera completa/)).not.toBeInTheDocument();
  });
});
