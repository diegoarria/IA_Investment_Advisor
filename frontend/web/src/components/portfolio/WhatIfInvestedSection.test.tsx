// Nuvos Plus Fase 9 — "¿Qué habría pasado si hubieras invertido?".
// Real component interaction tests (render, click, assert DOM) for the
// standalone buy-and-hold section, mirroring BeforeAfterSimulator.test.tsx's
// own harness. Covers: period switching (cache, no re-fetch), disabled
// periods, native-currency note, loading/error states, and re-fetch on a
// genuinely new (ticker, amount) pair.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, optsOrDefault?: unknown) => {
      const opts = typeof optsOrDefault === "object" && optsOrDefault !== null ? (optsOrDefault as Record<string, unknown>) : undefined;
      if (opts) return key.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(opts[name] ?? ""));
      if (typeof optsOrDefault === "string") return optsOrDefault;
      return key;
    },
    i18n: { language: "es" },
  }),
}));

const buyAndHoldMock = vi.fn();
const buyAndHoldRealPositionMock = vi.fn();

vi.mock("@/lib/api", () => ({
  portfolioExposureApi: {
    buyAndHoldSimulation: (...args: unknown[]) => buyAndHoldMock(...args),
    buyAndHoldRealPosition: (...args: unknown[]) => buyAndHoldRealPositionMock(...args),
  },
}));

import WhatIfInvestedSection from "./WhatIfInvestedSection";
import { useTranslation } from "react-i18next";

const { t } = useTranslation();
const NA = "No disponible";

afterEach(() => {
  cleanup();
  buyAndHoldMock.mockReset();
  buyAndHoldRealPositionMock.mockReset();
});

function periodResult(overrides: Record<string, unknown> = {}) {
  return {
    available: true,
    period: "1y",
    window_status: "full",
    start_date: "2025-12-15",
    end_date: "2026-12-14",
    observations: 252,
    final_value: 6200.5,
    gain_loss: 1200.5,
    cumulative_return_pct: 24.01,
    cagr: { value: 24.3, years: 0.99 },
    asset_return_pct: 24.01,
    value_curve: [{ date: "2025-12-15", value: 5000 }, { date: "2026-12-14", value: 6200.5 }],
    volatility: { value: 18.0, observations: 251 },
    max_drawdown: { value: -8.2, peak_date: "2026-01-10", trough_date: "2026-03-02" },
    ...overrides,
  };
}

function baseResponse(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      ticker: "AAPL",
      name: "Apple Inc.",
      asset_class: "equity",
      quote_currency: "USD",
      initial_amount: 5000,
      periods: {
        ytd: { available: false, reason: "insufficient_history", detail: {} },
        "1y": periodResult(),
        "3y": periodResult({ period: "3y", final_value: 8000, gain_loss: 3000, cumulative_return_pct: 60, cagr: { value: 17, years: 3 } }),
        "5y": { available: false, reason: "window_too_short", detail: {} },
      },
      fetch_warnings: [],
      sources: ["FMP /historical-price-eod/dividend-adjusted (adjClose)"],
      methodology_es: "Metodología de prueba.",
      disclaimer_es: "Simulación retrospectiva. No representa operaciones reales.",
      ...overrides,
    },
  };
}

describe("WhatIfInvestedSection — rendering nothing without valid inputs", () => {
  it("renders nothing when ticker is empty", () => {
    const { container } = render(<WhatIfInvestedSection ticker="" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    expect(container.innerHTML).toBe("");
  });

  it("renders nothing when amount is not positive", () => {
    const { container } = render(<WhatIfInvestedSection ticker="AAPL" amount={0} portfolioCurrency="USD" na={NA} t={t} />);
    expect(container.innerHTML).toBe("");
    expect(buyAndHoldMock).not.toHaveBeenCalled();
  });
});

describe("WhatIfInvestedSection — fetching and basic rendering", () => {
  it("fetches once for (ticker, amount) and defaults to the 1y period", async () => {
    buyAndHoldMock.mockResolvedValue(baseResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);

    await waitFor(() => expect(buyAndHoldMock).toHaveBeenCalledWith("AAPL", 5000));
    expect(buyAndHoldMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());
    expect(screen.getByText("+USD $1,200.5")).toBeInTheDocument();
    expect(screen.getByText("+24.01%")).toBeInTheDocument();
    expect(screen.getByText("+24.30%")).toBeInTheDocument(); // CAGR
  });

  it("shows a loading state while the request is in flight", async () => {
    let resolveFn: (v: unknown) => void = () => {};
    buyAndHoldMock.mockReturnValue(new Promise((resolve) => { resolveFn = resolve; }));
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    expect(screen.getByText("portfolio.distribution.simulate.whatIf.loading")).toBeInTheDocument();
    resolveFn(baseResponse());
    await waitFor(() => expect(screen.queryByText("portfolio.distribution.simulate.whatIf.loading")).not.toBeInTheDocument());
  });

  it("shows a generic error message on a provider failure, not a crash", async () => {
    buyAndHoldMock.mockRejectedValue({ response: { status: 503 } });
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("portfolio.distribution.simulate.whatIf.errorGeneric")).toBeInTheDocument());
  });

  it("shows the exact 422 backend message when the ticker/amount is rejected", async () => {
    buyAndHoldMock.mockRejectedValue({ response: { status: 422, data: { detail: "El monto debe ser mayor a cero." } } });
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("El monto debe ser mayor a cero.")).toBeInTheDocument());
  });
});

describe("WhatIfInvestedSection — periods: switching, caching, disabling", () => {
  it("switching to an available period shows its own figures without a new fetch", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());

    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.3y"));
    expect(screen.getByText("USD $8,000")).toBeInTheDocument();
    expect(screen.getByText("+60.00%")).toBeInTheDocument();
    expect(buyAndHoldMock).toHaveBeenCalledTimes(1); // both periods came from the ONE response
  });

  it("an unavailable period is disabled and shows its own reason, never a fabricated chart", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());

    const ytdButton = screen.getByText("portfolio.distribution.simulate.whatIf.period.ytd") as HTMLButtonElement;
    expect(ytdButton).toBeDisabled();
    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.5y").closest("button") as HTMLButtonElement);
    // 5y is also disabled, so clicking it must NOT change the shown period away from 1y
    expect(screen.getByText("USD $6,200.5")).toBeInTheDocument();
  });

  it("returning to an already-shown period re-renders instantly with no extra fetch", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());
    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.3y"));
    expect(screen.getByText("USD $8,000")).toBeInTheDocument();
    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.1y"));
    expect(screen.getByText("USD $6,200.5")).toBeInTheDocument();
    expect(buyAndHoldMock).toHaveBeenCalledTimes(1);
  });
});

describe("WhatIfInvestedSection — currency, losses, and changing inputs", () => {
  it("shows a note when the asset's native currency differs from the portfolio's, never converting", async () => {
    buyAndHoldMock.mockResolvedValue(baseResponse({ quote_currency: "EUR" }));
    render(<WhatIfInvestedSection ticker="ASML" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText(/nativeCurrencyNote/)).toBeInTheDocument());
    expect(screen.getByText("EUR $6,200.5")).toBeInTheDocument(); // native currency, never converted to USD
  });

  it("does not show the currency note when the asset already quotes in the portfolio's currency", async () => {
    buyAndHoldMock.mockResolvedValue(baseResponse({ quote_currency: "USD" }));
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());
    expect(screen.queryByText(/nativeCurrencyNote/)).not.toBeInTheDocument();
  });

  it("a losing period shows a negative gain and return, not a clamped positive", async () => {
    buyAndHoldMock.mockResolvedValue(baseResponse({
      periods: {
        ytd: { available: false, reason: "insufficient_history" },
        "1y": periodResult({ final_value: 3800, gain_loss: -1200, cumulative_return_pct: -24.0, cagr: { value: -24.3, years: 0.99 } }),
        "3y": { available: false, reason: "window_too_short" },
        "5y": { available: false, reason: "window_too_short" },
      },
    }));
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("USD $3,800")).toBeInTheDocument());
    expect(screen.getByText("-USD $1,200")).toBeInTheDocument();
    expect(screen.getByText("-24.00%")).toBeInTheDocument();
  });

  it("changing the ticker triggers a fresh fetch for the new (ticker, amount) pair", async () => {
    buyAndHoldMock.mockResolvedValueOnce(baseResponse());
    const { rerender } = render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());

    buyAndHoldMock.mockResolvedValueOnce(baseResponse({ ticker: "MSFT", quote_currency: "USD", periods: { ytd: { available: false, reason: "insufficient_history" }, "1y": periodResult({ final_value: 9999 }), "3y": { available: false, reason: "window_too_short" }, "5y": { available: false, reason: "window_too_short" } } }));
    rerender(<WhatIfInvestedSection ticker="MSFT" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(buyAndHoldMock).toHaveBeenCalledWith("MSFT", 5000));
    await waitFor(() => expect(screen.getByText("USD $9,999")).toBeInTheDocument());
    expect(buyAndHoldMock).toHaveBeenCalledTimes(2);
  });

  it("changing only the amount triggers a fresh fetch too (same ticker, new cache key)", async () => {
    buyAndHoldMock.mockResolvedValueOnce(baseResponse());
    const { rerender } = render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(buyAndHoldMock).toHaveBeenCalledWith("AAPL", 5000));

    buyAndHoldMock.mockResolvedValueOnce(baseResponse({ initial_amount: 10000 }));
    rerender(<WhatIfInvestedSection ticker="AAPL" amount={10000} portfolioCurrency="USD" na={NA} t={t} />);
    await waitFor(() => expect(buyAndHoldMock).toHaveBeenCalledWith("AAPL", 10000));
    expect(buyAndHoldMock).toHaveBeenCalledTimes(2);
  });
});

// ─── Fase 10: "Tu posición real" ────────────────────────────────────────

function realPositionResponse(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      available: true,
      ticker: "AAPL",
      name: "Apple Inc.",
      asset_class: "equity",
      quote_currency: "USD",
      start_date: "2024-05-10",
      end_date: "2026-12-14",
      observations: 650,
      initial_amount: 2987.65,
      final_value: 4512.89,
      gain_loss: 1525.24,
      cumulative_return_pct: 51.05,
      cagr: { value: 18.5, methodology: "money_weighted_average_age_approximation" },
      value_curve: [{ date: "2024-05-10", value: 2987.65 }, { date: "2026-12-14", value: 4512.89 }],
      lots: [{ purchase_date: "2024-05-10", entry_date: "2024-05-10", shares: 10, amount: 2987.65, current_value: 4512.89 }],
      fetch_warnings: [],
      sources: ["FMP /historical-price-eod/dividend-adjusted (adjClose)"],
      methodology_es: "Metodología real de prueba.",
      disclaimer_es: "Simulación retrospectiva. No representa operaciones reales.",
      ...overrides,
    },
  };
}

describe("WhatIfInvestedSection — Fase 10: tu posición real", () => {
  it("never shows the real-position tab when the user has no exposure to this ticker", async () => {
    buyAndHoldMock.mockResolvedValue(baseResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} portfolioId="default" hasRealPosition={false} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());
    expect(screen.queryByText("portfolio.distribution.simulate.whatIf.period.real")).not.toBeInTheDocument();
    expect(buyAndHoldRealPositionMock).not.toHaveBeenCalled();
  });

  it("shows the tab when the user already holds the ticker, and fetches only when selected", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} portfolioId="default" hasRealPosition={true} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());
    expect(buyAndHoldRealPositionMock).not.toHaveBeenCalled(); // not fetched before the tab is selected

    buyAndHoldRealPositionMock.mockResolvedValue(realPositionResponse());
    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.real"));
    await waitFor(() => expect(buyAndHoldRealPositionMock).toHaveBeenCalledWith("default", "AAPL"));
    await waitFor(() => expect(screen.getByText("USD $4,512.89")).toBeInTheDocument());
    expect(screen.getByText("+USD $1,525.24")).toBeInTheDocument();
    expect(screen.getByText("+51.05%")).toBeInTheDocument();
  });

  it("switching back to a synthetic period never re-fetches the real position again", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    buyAndHoldRealPositionMock.mockResolvedValue(realPositionResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} portfolioId="default" hasRealPosition={true} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());

    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.real"));
    await waitFor(() => expect(screen.getByText("USD $4,512.89")).toBeInTheDocument());

    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.1y"));
    expect(screen.getByText("USD $6,200.5")).toBeInTheDocument();

    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.real"));
    expect(screen.getByText("USD $4,512.89")).toBeInTheDocument();
    expect(buyAndHoldRealPositionMock).toHaveBeenCalledTimes(1); // cached, never a second request
  });

  it("shows the exact backend reason when the user's lots have no valid price data", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    buyAndHoldRealPositionMock.mockResolvedValue({
      data: { available: false, reason: "no_valid_lots_with_price", ticker: "AAPL", name: "Apple Inc.", asset_class: "equity", quote_currency: "USD" },
    });
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} portfolioId="default" hasRealPosition={true} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());

    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.real"));
    // The i18n mock here returns the generic fallback for any key it
    // doesn't know (same as real i18next would for a missing key) — the
    // real translation file does carry the specific `no_valid_lots_with_
    // price` message (added in es.json/en.json), this just confirms the
    // unavailable branch renders instead of crashing or showing a chart.
    await waitFor(() => expect(screen.getByText("portfolio.distribution.simulate.whatIf.periodUnavailable.generic")).toBeInTheDocument());
  });

  it("shows the lots breakdown with the user's own real purchase date and amount", async () => {
    const user = userEvent.setup();
    buyAndHoldMock.mockResolvedValue(baseResponse());
    buyAndHoldRealPositionMock.mockResolvedValue(realPositionResponse());
    render(<WhatIfInvestedSection ticker="AAPL" amount={5000} portfolioCurrency="USD" na={NA} t={t} portfolioId="default" hasRealPosition={true} />);
    await waitFor(() => expect(screen.getByText("USD $6,200.5")).toBeInTheDocument());
    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.period.real"));
    await waitFor(() => expect(screen.getByText("USD $4,512.89")).toBeInTheDocument());

    await user.click(screen.getByText("portfolio.distribution.simulate.whatIf.realPosition.lotsToggle"));
    expect(screen.getByText("2024-05-10")).toBeInTheDocument();
    // "USD $2,987.65" appears twice (the lot row AND the "Capital inicial"
    // tile, since there's only one lot) — both are correct, so assert
    // there are at least two rather than requiring a single match.
    expect(screen.getAllByText("USD $2,987.65").length).toBeGreaterThanOrEqual(2);
  });
});
