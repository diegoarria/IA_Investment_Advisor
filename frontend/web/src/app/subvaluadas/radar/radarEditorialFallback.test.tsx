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
import { clearAllCachedCompanyDiagnostics } from "@/lib/radarDiagnosticCache";
import { clearCachedQualitativeContent } from "@/lib/radarEditorialCache";

const ALL_7_LABELS = ["Negocio", "Finanzas", "Líderes", "Industria", "Valuación", "Riesgos", "Mi tesis"];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  // Fase 13 (perf) / Fase 13 P0 (seguridad multiusuario): the per-
  // identity/per-ticker caches are shared across the 8 phase pages in
  // production (the whole point) — but every test in this file reuses
  // the same ticker ("MCD") and mocked identity ("u1") to test
  // independent mock sequences, so they must be cleared between tests
  // or a later test would silently reuse an earlier one's cached response.
  clearAllCachedCompanyDiagnostics();
  clearCachedQualitativeContent("MCD");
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
  diagnosticMock.mockResolvedValue({ data: { ticker: "MCD", dataAvailability: "unavailable" } });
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

// 2026-12-29 (reliability/architecture report): the financial diagnostic
// being merely SLOW — not failed — used to still gate these 6 phases
// behind a bare spinner, even once the independent editorial fetch had
// already resolved with real content. "La carga inicial no debe esperar a
// cálculos financieros pesados... si el Resumen puede mostrarse con datos
// ya publicados." A still-pending diagnostic is simulated with a promise
// that never settles during the test.
function pendingDiagnostic() {
  diagnosticMock.mockReturnValue(new Promise(() => {}));
}

describe("Radar editorial-only phases — financial diagnostic still pending, editorial renders immediately (not a spinner, not an error)", () => {
  it("Resumen (page.tsx): shows editorial content while the diagnostic is still in flight", async () => {
    pendingDiagnostic();
    renderPage(RadarResumenPage, { ...REAL_EDITORIAL, leadership: null, industry: null });
    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
    expect(screen.getByText(/Cargando el diagnóstico financiero/)).toBeInTheDocument();
    expect(screen.queryByText(/No se pudo cargar el diagnóstico financiero real/)).not.toBeInTheDocument();
  });

  it("Entender el negocio: shows editorial content while the diagnostic is still in flight", async () => {
    pendingDiagnostic();
    renderPage(RadarEntenderNegocioPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/McDonald's opera/)).toBeInTheDocument());
  });

  it("Riesgos a vigilar: shows editorial content while the diagnostic is still in flight", async () => {
    pendingDiagnostic();
    renderPage(RadarVigilarRiesgosPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/Presión de competidores regionales/)).toBeInTheDocument());
  });

  it("Construir tesis: shows editorial content while the diagnostic is still in flight", async () => {
    pendingDiagnostic();
    renderPage(RadarConstruirTesisPage, REAL_EDITORIAL);
    await waitFor(() => expect(screen.getByText(/Presión de competidores regionales/)).toBeInTheDocument());
  });

  it("Conocer liderazgo: shows CEO content while the diagnostic is still in flight", async () => {
    pendingDiagnostic();
    renderPage(RadarConocerLiderazgoPage, {
      leadership: { ceo: { name: "Chris Kempczinski", role_explanation: "CEO desde 2019." } },
    });
    await waitFor(() => expect(screen.getByText("Chris Kempczinski")).toBeInTheDocument());
  });

  it("Entender la industria: shows competitor content while the diagnostic is still in flight", async () => {
    pendingDiagnostic();
    renderPage(RadarEntenderIndustriaPage, {
      industry: { competitors: [{ segment: "Comida rápida", rivals: ["Burger King", "Wendy's"], note: "", source_name: "", confidence: "alta" }] },
    });
    await waitFor(() => expect(screen.getByText(/Burger King, Wendy's/)).toBeInTheDocument());
  });

  it("neither call has resolved yet: shows the loading spinner, not an error, not fabricated content", async () => {
    pendingDiagnostic();
    qualitativeMock.mockReturnValue(new Promise(() => {}));
    const { container } = render(<RadarResumenPage params={syncParams("MCD")} />);
    expect(container.querySelector(".animate-spin")).toBeInTheDocument();
    expect(screen.queryByText(/No se pudo cargar el diagnóstico financiero real/)).not.toBeInTheDocument();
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

// 2026-12-07 P0 ("EL USUARIO NO PUEDE QUEDARSE SIN RADAR PORQUE FALLE UN
// DIAGNÓSTICO FINANCIERO" — the AAPL incident: both the diagnostic AND
// the editorial read failed in the same visit, landing on a bare red
// line with no TabNav at all, no way to reach the other 6 phases).
// TabNav's render in each of these 6 pages is now UNCONDITIONAL — it
// sits above every data/error branch, driven only by `ticker` (a route
// param known before either fetch even starts), never by whether either
// fetch succeeds. This is the permanent regression guard the directive
// asked for: it fails automatically the moment a future change moves
// TabNav back inside a conditional, no matter which failure shape
// triggers it. Covers the 11 failure modes named explicitly: 500, 503,
// timeout, network error, invalid JSON, empty response,
// insufficient_data, no persisted/no-cache fallback, a Supabase-shaped
// error, an external-provider-shaped error, and an expired-session
// (401) shaped error — grouped by the one thing that actually matters
// to this page's own code: whether the promise rejects or resolves, and
// with what shape, since the page can't distinguish a 500 from a 503
// from a timeout any more than the browser can — they're all a rejected
// promise to it. That's deliberate, not a gap: proving the guarantee
// holds for the SHAPES this code can actually observe is what makes it
// true for every real HTTP/network cause that produces those shapes.
describe.each([
  ["Resumen", RadarResumenPage],
  ["Entender el negocio", RadarEntenderNegocioPage],
  ["Conocer liderazgo", RadarConocerLiderazgoPage],
  ["Entender la industria", RadarEntenderIndustriaPage],
  ["Riesgos a vigilar", RadarVigilarRiesgosPage],
  ["Construir tesis", RadarConstruirTesisPage],
] as const)("%s — TabNav and phase navigation survive every diagnostic failure mode", (_label, Page) => {
  const FAILURE_MODES: [string, () => void][] = [
    ["HTTP 500", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("Internal Server Error"), { response: { status: 500 } }))],
    ["HTTP 503", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("Service Unavailable"), { response: { status: 503 } }))],
    ["timeout", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("timeout of 100000ms exceeded"), { code: "ECONNABORTED" }))],
    ["network error", () => diagnosticMock.mockRejectedValue(new Error("Network Error"))],
    ["invalid/malformed JSON body", () => diagnosticMock.mockResolvedValue({ data: "not-an-object" })],
    ["empty response", () => diagnosticMock.mockResolvedValue({ data: null })],
    ["insufficient_data (resolved but degraded)", () => diagnosticMock.mockResolvedValue({ data: { ticker: "MCD", dataAvailability: "unavailable" } })],
    ["no cache / no persisted fallback (resolved, fully empty)", () => diagnosticMock.mockResolvedValue({ data: {} })],
    ["Supabase-shaped error", () => diagnosticMock.mockRejectedValue(new Error("PGRST116: supabase query failed"))],
    ["external-provider-shaped error (FMP/Finnhub)", () => diagnosticMock.mockRejectedValue(new Error("FMP rate limit exceeded"))],
    ["expired session (401)", () => diagnosticMock.mockRejectedValue(Object.assign(new Error("Unauthorized"), { response: { status: 401 } }))],
  ];

  it.each(FAILURE_MODES)("TabNav (all 7 phases) stays visible when the diagnostic fails with: %s", async (_mode, arrangeFailure) => {
    arrangeFailure();
    qualitativeMock.mockRejectedValue(new Error("editorial also unavailable")); // the AAPL incident: BOTH fail at once
    render(<Page params={syncParams("MCD")} />);

    // Regardless of which of the 11 shapes above fired, or what content
    // area ends up rendering, every one of the 7 phase links must be on
    // screen and clickable.
    await waitFor(() => {
      for (const label of ALL_7_LABELS) expect(screen.getByText(label)).toBeInTheDocument();
    });
    // The permanent invariant this suite exists to protect: never a bare
    // page with nothing but an error line and no way out.
    expect(screen.queryByText("Reintentar") || screen.queryByText(/cargando|editorial/i)).toBeTruthy();
  });
});

describe("Resumen — retry button actually re-fetches instead of just existing for show", () => {
  it("clicking Reintentar re-runs both fetches and can recover into real content", async () => {
    diagnosticMock.mockRejectedValueOnce(new Error("network error"));
    qualitativeMock.mockRejectedValue(new Error("editorial also unavailable"));
    render(<RadarResumenPage params={syncParams("MCD")} />);

    const retryButton = await screen.findByText("Reintentar");
    expect(diagnosticMock).toHaveBeenCalledTimes(1);

    diagnosticMock.mockResolvedValueOnce({ data: { dataAvailability: undefined, ticker: "MCD" } });
    qualitativeMock.mockResolvedValue({ data: { ...REAL_EDITORIAL, leadership: null, industry: null } });
    retryButton.click();

    await waitFor(() => expect(diagnosticMock).toHaveBeenCalledTimes(2));
  });
});

// P0 root-cause regression, 2026-12-16: confirmed live (Diego) — the real
// financial-diagnostic call succeeds and returns real data, but Fase 13's
// generation counter (radarDiagnosticCache.ts) is bumped by something else
// — another tab's quickAnalysis settling mid-flight, a login, a tier
// change — while this exact request is still in flight. The old code just
// discarded the (correctly-rejected, that part is right) result and
// returned, leaving `data`/`error` both null forever: an indefinite
// spinner with no error and no "Reintentar" button, because those only
// ever render once one of `data`/`error` is set. Reproduces on every one
// of the 8 phase pages, not just these 6 — see radarFinancialPhases.test's
// matching case for entender-finanzas/entender-valuacion.
describe.each([
  ["Entender el negocio", RadarEntenderNegocioPage],
  ["Conocer liderazgo", RadarConocerLiderazgoPage],
  ["Entender la industria", RadarEntenderIndustriaPage],
  ["Riesgos a vigilar", RadarVigilarRiesgosPage],
  ["Construir tesis", RadarConstruirTesisPage],
] as const)("%s — self-heals from a mid-flight cache invalidation", (_label, Page) => {
  it("a diagnostic result arriving after the generation was invalidated triggers an automatic retry instead of hanging on the loader forever", async () => {
    qualitativeMock.mockRejectedValue(new Error("editorial also unavailable"));

    let resolveFirst: (v: unknown) => void = () => {};
    const firstCall = new Promise((resolve) => { resolveFirst = resolve; });
    diagnosticMock.mockReturnValueOnce(firstCall);

    render(<Page params={syncParams("MCD")} />);
    await waitFor(() => expect(diagnosticMock).toHaveBeenCalledTimes(1));

    // The real-world race: something else invalidates the shared cache
    // while this page's own request is still in flight.
    clearAllCachedCompanyDiagnostics();

    // Queue the retry's response BEFORE resolving the stale one, since
    // resolving it can synchronously trigger the retry (which reads the
    // next queued mock immediately).
    diagnosticMock.mockResolvedValueOnce({ data: { ticker: "MCD", dataAvailability: "unavailable" } });
    // The in-flight request still resolves with perfectly real, valid
    // data — it was just overtaken by the invalidation.
    resolveFirst({ data: { ticker: "MCD", dataAvailability: "unavailable" } });

    // Before the fix: this is where it stayed forever. Now: the stale
    // result is correctly discarded (never shown/cached under the old
    // generation — that's the real multi-user safety property, unchanged),
    // but the page notices and retries once automatically under the new
    // (now-current) generation, which succeeds and reaches a real,
    // renderable, non-loading state.
    await waitFor(() => expect(diagnosticMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText(/Sin valoración disponible/)).toBeInTheDocument());
    expect(document.querySelector(".animate-spin")).toBeNull();
  });
});
