// P0 audit (2026-12-09): silent tab-visibility refresh — returning from
// background/inactive to active must never show a blank screen, never
// flash the full-page loading spinner over existing data, must skip the
// network call entirely while data is still fresh, must refetch when
// stale, must survive a failed refetch by keeping the last valid data,
// must never issue duplicate concurrent requests, and must never let an
// out-of-order response (e.g. from a portfolio switch mid-flight)
// overwrite newer state.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "es" },
  }),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const getMock = vi.fn();
const simulateMock = vi.fn();
const searchMock = vi.fn();
const getPulseMock = vi.fn().mockResolvedValue({ data: { available: false, reason: "insufficient_history" } });
vi.mock("@/lib/api", () => ({
  portfolioExposureApi: {
    get: (...args: unknown[]) => getMock(...args),
    simulate: (...args: unknown[]) => simulateMock(...args),
    getPulse: (...args: unknown[]) => getPulseMock(...args),
  },
  market: { searchTickers: (...args: unknown[]) => searchMock(...args) },
  billing: { getPricing: vi.fn().mockResolvedValue({ data: {} }) },
}));

import PortfolioDistribution from "./PortfolioDistribution";

const navigateToSimulateMock = vi.fn();

function exposureWithPositionCount(n: number, totalValue: number) {
  return {
    portfolio_id: "default", portfolio_name: null, currency: "USD",
    valuation: { total_value_verified: totalValue, total_cost_basis_all_positions: totalValue, position_count: n, verified_position_count: n, unverifiable_position_count: 0, valuation_coverage_pct: 100 },
    positions: Array.from({ length: n }, (_, i) => ({
      ticker: `T${i}`, name: `Ticker ${i}`, asset_class: "equity", shares: 1, avg_price: 100, cost_basis: 100, market_value: 100, verifiable: true, unverifiable_reason: null, quote_currency: "USD", sector: "Technology", country: "US", weight_pct: 100 / n,
    })),
    composition: { equity_value: totalValue, equity_pct: 100, etf_value: 0, etf_pct: 0, unknown_asset_value_cost_basis: 0 },
    sector_exposure: { by_sector: [], coverage_pct: 100, unclassified_value: 0 },
    geographic_exposure: { by_country: [], equity_domicile_coverage_pct: 100, etf_underlying_coverage_pct: 100, note_es: "" },
    concentration: { top_positions: [], largest_single_position_pct: null },
    insights: [],
    unverifiable_positions: [],
  };
}

let now = 1_700_000_000_000;
function setVisible(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  now = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  navigateToSimulateMock.mockReset();
  getMock.mockReset();
  simulateMock.mockReset();
  searchMock.mockReset();
  getPulseMock.mockReset();
  getPulseMock.mockResolvedValue({ data: { available: false, reason: "insufficient_history" } });
});

describe("PortfolioDistribution — app-resume silent refresh", () => {
  it("fresh data: returning from background makes zero extra network calls", async () => {
    getMock.mockResolvedValue({ data: exposureWithPositionCount(2, 1000) });
    render(<PortfolioDistribution portfolioId="default" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("USD $1,000")).toBeInTheDocument());

    now += 10_000; // 10s later — still under the 60s staleness window
    setVisible("hidden");
    setVisible("visible");

    // Give any (incorrect) async refetch a tick to fire, then assert it didn't.
    await new Promise((r) => setTimeout(r, 0));
    expect(getMock).toHaveBeenCalledTimes(1);
  });

  it("stale data: returning from background refetches silently, without the loading spinner or a blank screen", async () => {
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(2, 1000) });
    render(<PortfolioDistribution portfolioId="default" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(screen.getByText("USD $1,000")).toBeInTheDocument());

    let resolveRefresh!: (v: unknown) => void;
    getMock.mockImplementationOnce(() => new Promise((res) => { resolveRefresh = res; }));
    now += 70_000; // past the 60s staleness window
    setVisible("visible");

    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));
    // The last valid data must stay on screen while the silent refresh is
    // in flight — no loading spinner, no blank screen.
    expect(screen.getByText("USD $1,000")).toBeInTheDocument();
    expect(screen.queryByText("portfolio.distribution.loading")).not.toBeInTheDocument();

    resolveRefresh({ data: exposureWithPositionCount(3, 1500) });
    await waitFor(() => expect(screen.getByText("USD $1,500")).toBeInTheDocument());
  });

  it("purchase/sell while backgrounded: the stale-triggered refetch surfaces the new position count", async () => {
    // Mirrors the backend cache-invalidation fix: once the user buys/sells,
    // the NEXT fetch (here, the stale-triggered silent refresh) returns the
    // updated portfolio — this test only proves the client-side half:
    // the silent refresh actually happens and actually applies the result.
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(2, 1000) });
    render(<PortfolioDistribution portfolioId="default" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(screen.getByText("USD $1,000")).toBeInTheDocument());

    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(3, 1800) });
    now += 70_000;
    setVisible("visible");

    await waitFor(() => expect(screen.getByText("USD $1,800")).toBeInTheDocument());
  });

  it("offline/failed refresh: keeps the last valid data on screen and allows the next trigger to retry", async () => {
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(2, 1000) });
    render(<PortfolioDistribution portfolioId="default" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(screen.getByText("USD $1,000")).toBeInTheDocument());

    getMock.mockRejectedValueOnce(new Error("Network Error"));
    now += 70_000;
    setVisible("visible");
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));

    // Failure must not blank the screen or show an error over good data.
    expect(screen.getByText("USD $1,000")).toBeInTheDocument();
    expect(screen.queryByText("portfolio.distribution.error.generic")).not.toBeInTheDocument();

    // Retry on the next trigger: lastFetchedAtRef was never updated on
    // failure, so staleness is still true and this one doesn't need its
    // own extra time advance.
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(4, 2000) });
    setVisible("hidden");
    setVisible("visible");
    await waitFor(() => expect(screen.getByText("USD $2,000")).toBeInTheDocument());
  });

  it("multiple rapid background/active transitions never cause duplicate concurrent requests", async () => {
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(2, 1000) });
    render(<PortfolioDistribution portfolioId="default" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(screen.getByText("USD $1,000")).toBeInTheDocument());

    let resolveRefresh!: (v: unknown) => void;
    getMock.mockImplementationOnce(() => new Promise((res) => { resolveRefresh = res; }));
    now += 70_000;
    setVisible("hidden");
    setVisible("visible"); // triggers the one in-flight refresh
    setVisible("hidden");
    setVisible("visible"); // must be swallowed — a refresh is already in flight
    setVisible("hidden");
    setVisible("visible");

    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));
    resolveRefresh({ data: exposureWithPositionCount(2, 1000) });
    await new Promise((r) => setTimeout(r, 0));
    expect(getMock).toHaveBeenCalledTimes(2); // still just the one refresh, not three
  });

  it("out-of-order protection: a stale in-flight refresh for the OLD portfolio never overwrites the newly-switched portfolio's data", async () => {
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(2, 1000) });
    const { rerender } = render(<PortfolioDistribution portfolioId="p1" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(screen.getByText("USD $1,000")).toBeInTheDocument());

    let resolveStaleRefresh!: (v: unknown) => void;
    getMock.mockImplementationOnce(() => new Promise((res) => { resolveStaleRefresh = res; }));
    now += 70_000;
    setVisible("visible"); // kicks off a silent refresh for p1, left pending

    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));

    // User switches portfolios WHILE that p1 refresh is still in flight.
    getMock.mockResolvedValueOnce({ data: exposureWithPositionCount(5, 9999) });
    rerender(<PortfolioDistribution portfolioId="p2" onNavigateToSimulate={navigateToSimulateMock} />);
    await waitFor(() => expect(screen.getByText("USD $9,999")).toBeInTheDocument());

    // The old p1 refresh finally resolves — it must be discarded, never
    // overwrite p2's freshly-loaded data.
    resolveStaleRefresh({ data: exposureWithPositionCount(2, 1000) });
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.getByText("USD $9,999")).toBeInTheDocument();
    expect(screen.queryByText("USD $1,000")).not.toBeInTheDocument();
  });
});
