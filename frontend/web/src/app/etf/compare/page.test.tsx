import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const compareMock = vi.fn();
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (options) return `${key} ${Object.values(options).join(" ")}`;
      return key;
    },
    i18n: { language: "es" },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  useSearchParams: () => new URLSearchParams("tickers=VUSA.L,VWCE.AS"),
}));
vi.mock("@/components/AppSidebar", () => ({ default: () => null }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => null }));
vi.mock("@/components/subvaluadas/radarUi", () => ({
  GlowCard: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
  Eyebrow: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  IconSquare: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  RaisedTile: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/lib/portfolioStore", () => ({
  usePortfolioStore: (selector: (state: { activePortfolioId: string; portfolioCurrency: string }) => unknown) =>
    selector({ activePortfolioId: "main", portfolioCurrency: "USD" }),
}));
vi.mock("@/lib/api", () => ({
  etfApi: { search: vi.fn(), compare: (...args: unknown[]) => compareMock(...args) },
  portfolioExposureApi: { simulate: vi.fn() },
}));

import EtfComparePage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function internationalComparison() {
  const makeEtf = (ticker: string, currency: string, ytd: number) => ({
    ticker,
    identification: { name: ticker, etf_company: "Issuer", description: null, has_editorial_description: false, inception_date: null, domicile: "IE", exchange: "Exchange", isin: null, quote_currency: currency },
    costs: { expense_ratio_pct: 0.2, cost_tier: "bajo", aum_usd: 1_000_000, nav: 100, nav_currency: "USD" },
    exposure: { sector_weightings: [], sector_weight_sum_in_expected_range: true, country_weightings: [], country_weight_sum_in_expected_range: true, holdings_count: 100 },
    diversification: { by_sector: { top1_name: null, top1_weight_pct: null, bucket_count: 0 }, by_country: { top1_name: null, top1_weight_pct: null, bucket_count: 0 } },
    performance: {
      ytd_pct: ytd, ytd_start_date: "2025-12-31", ytd_end_date: "2026-12-15",
      one_year_pct: ytd, one_year_start_date: "2025-12-15", one_year_end_date: "2026-12-15",
      three_year_pct: null, three_year_start_date: null, three_year_end_date: null,
      five_year_pct: null, five_year_start_date: null, five_year_end_date: null,
      ten_year_pct: null, ten_year_start_date: null, ten_year_end_date: null,
      max_pct: ytd, max_start_date: "2020-01-01", max_end_date: "2026-12-15", max_is_full_history: false, currency,
    },
    risk: null,
    data_quality: { missing_fields: [], provider_errors: {}, structural_fetched_at: 1_700_000_000, price_fetched_at: 1_700_000_100 },
  });
  const uncomparable = { comparable: false, reason: "currency_mismatch", currency: null, start_date: null, end_date: null, spread_pct_points: null };
  return {
    tickers: ["VUSA.L", "VWCE.AS"], etfs: [makeEtf("VUSA.L", "GBP", 8), makeEtf("VWCE.AS", "EUR", 10)],
    unavailable: [], comparison_ready: true, exposure_comparison: { sectors: [], countries: [] },
    comparison_summary: null, comparison_insights: [], performance_note: "Price returns only.",
    performance_comparisons: { ytd_pct: uncomparable, one_year_pct: uncomparable, three_year_pct: uncomparable, five_year_pct: uncomparable, ten_year_pct: uncomparable },
  };
}

describe("ETF compare page — international performance", () => {
  it("keeps each return and its currency/date, but never renders a spread for different currencies", async () => {
    compareMock.mockResolvedValue({ data: internationalComparison() });
    render(<EtfComparePage />);
    await waitFor(() => expect(screen.getAllByText("etf.compare.performance.reason.currency_mismatch")).toHaveLength(5));
    expect(screen.getAllByText("VUSA.L").length).toBeGreaterThan(0);
    expect(screen.getAllByText("VWCE.AS").length).toBeGreaterThan(0);
    expect(screen.getByText(/GBP · 2025-12-31 – 2026-12-15/)).toBeInTheDocument();
    expect(screen.getByText(/EUR · 2025-12-31 – 2026-12-15/)).toBeInTheDocument();
    expect(screen.queryByText(/etf\.compare\.performance\.range/)).not.toBeInTheDocument();
  });
});
