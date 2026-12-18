// Nuvos ETF Intelligence — Fase 2B: Portfolio Lab component smoke test.
// Mocks etfApi.search and portfolioLabApi.analyze — never a real network
// call. Exercises the real basket-building flow: search, add an ETF
// (weight auto-fills to 100%), debounced auto-analyze fires, and the
// result renders without claiming more than the backend actually
// returned (e.g. the "missing expense ratio" coverage note). Uses REAL
// timers (not vi.useFakeTimers) — faking timers alongside userEvent's own
// internal timers caused a deadlock; the debounces here are short enough
// (350ms search + 500ms analyze) that a generous waitFor/findBy timeout
// is simpler and more robust than fighting two independent fake-timer
// consumers.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, optsOrDefault?: unknown) => {
      const opts = typeof optsOrDefault === "object" && optsOrDefault !== null ? (optsOrDefault as Record<string, unknown>) : undefined;
      if (opts) return key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(opts[name] ?? ""));
      return key;
    },
  }),
}));

const searchMock = vi.fn();
const analyzeMock = vi.fn();
vi.mock("@/lib/api", () => ({
  etfApi: { search: (...args: unknown[]) => searchMock(...args) },
  portfolioLabApi: { analyze: (...args: unknown[]) => analyzeMock(...args) },
}));

vi.mock("@/components/StockAvatar", () => ({ default: ({ ticker }: { ticker: string }) => <span>{ticker}-avatar</span> }));

import PortfolioLabScreen from "./PortfolioLabScreen";

afterEach(() => {
  cleanup();
  searchMock.mockReset();
  analyzeMock.mockReset();
});

function analyzeResponse(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      notional_total: 10000,
      exposure: {
        valuation: { total_value_verified: 10000 },
        positions: [{ ticker: "VOO", weight_pct: 100 }],
        composition: {},
        sector_exposure: { by_sector: [{ sector: "Tecnología", value: 3000, pct_of_verified_total: 30 }] },
        geographic_exposure: { by_country: [{ country: "Estados Unidos", value: 10000, pct_of_asset_class_value: 100 }] },
        concentration: { largest_single_position_pct: 100 },
      },
      weighted_cost: { weighted_expense_ratio_pct: 0.03, fully_covered: true, tickers_missing_expense_ratio: [] },
      overlap: { pairs: [] },
      historical: { rows: [{ ticker: "VOO", available: true, returns: { one_year_pct: 18.5 }, currency: "USD" }], comparable_across_basket: true },
      ...overrides,
    },
  };
}

async function addEtfViaSearch(user: ReturnType<typeof userEvent.setup>) {
  searchMock.mockResolvedValue({ data: { results: [{ symbol: "VOO", name: "Vanguard S&P 500 ETF" }] } });
  const input = screen.getByPlaceholderText("etf.lab.addEtfPlaceholder");
  await user.type(input, "voo");
  const option = await screen.findByText("VOO", {}, { timeout: 2000 });
  await user.click(option);
}

describe("PortfolioLabScreen", () => {
  it("adding one ETF sets its weight to 100% and triggers an analysis", async () => {
    const user = userEvent.setup();
    analyzeMock.mockResolvedValue(analyzeResponse());
    render(<PortfolioLabScreen />);

    await addEtfViaSearch(user);

    expect(screen.getByText("VOO-avatar")).toBeInTheDocument();
    await waitFor(() => expect(analyzeMock).toHaveBeenCalledWith([{ ticker: "VOO", weight_pct: 100 }]), { timeout: 3000 });
    await waitFor(() => expect(screen.getByText("0.03%")).toBeInTheDocument(), { timeout: 3000 });
  }, 10000);

  it("shows the coverage note instead of a fabricated weighted cost when an ETF's expense ratio is missing", async () => {
    const user = userEvent.setup();
    analyzeMock.mockResolvedValue(analyzeResponse({
      weighted_cost: { weighted_expense_ratio_pct: 0.03, fully_covered: false, tickers_missing_expense_ratio: ["GLD"] },
    }));
    render(<PortfolioLabScreen />);

    await addEtfViaSearch(user);

    await waitFor(() => expect(screen.getByText("etf.lab.costCoverageNote")).toBeInTheDocument(), { timeout: 3000 });
  }, 10000);

  it("removing the only position clears the weight-sum warning state back to empty", async () => {
    const user = userEvent.setup();
    render(<PortfolioLabScreen />);
    await addEtfViaSearch(user);
    expect(screen.getByText("VOO-avatar")).toBeInTheDocument();

    await user.click(screen.getByLabelText("remove"));
    expect(screen.getByText("etf.lab.emptyBasket")).toBeInTheDocument();
  }, 10000);
});
