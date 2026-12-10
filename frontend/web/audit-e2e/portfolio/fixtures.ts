// P0 cross-browser audit (2026-12-09) — shared fixtures + network-mocking
// helper for Portafolio → Distribución / Antes de invertir.
//
// SAFETY: every request under /api/** on this page is intercepted and
// answered locally — nothing here ever reaches the real backend, Supabase,
// or production. This is deliberate: it makes the suite deterministic,
// lets it simulate every resilience scenario (401/422/429/5xx/timeout/
// stale-empty) on demand, and needs no real test account or credentials.
// It is a cross-browser + resilience test of the FRONTEND code running in
// real Chromium/WebKit engines — not a live end-to-end production check.
import type { Page, BrowserContext } from "@playwright/test";

export const PORTFOLIO_ID = "default";

export function exposureFixture(overrides: Record<string, unknown> = {}) {
  return {
    portfolio_id: PORTFOLIO_ID,
    portfolio_name: "Mi portafolio",
    currency: "USD",
    generated_at: Date.now() / 1000,
    valuation: { total_value_verified: 16250.5, total_cost_basis_all_positions: 15000, position_count: 3, verified_position_count: 3, unverifiable_position_count: 0, valuation_coverage_pct: 100 },
    positions: [
      { ticker: "VOO", name: "Vanguard S&P 500 ETF", asset_class: "etf", shares: 10, avg_price: 400, cost_basis: 4000, market_value: 5000, verifiable: true, unverifiable_reason: null, quote_currency: "USD", sector: null, country: null, weight_pct: 30.8 },
      { ticker: "AAPL", name: "Apple Inc.", asset_class: "equity", shares: 20, avg_price: 180, cost_basis: 3600, market_value: 4250.5, verifiable: true, unverifiable_reason: null, quote_currency: "USD", sector: "Technology", country: "US", weight_pct: 26.2 },
      { ticker: "BRK-B", name: "Berkshire Hathaway", asset_class: "equity", shares: 15, avg_price: 466.67, cost_basis: 7000, market_value: 7000, verifiable: true, unverifiable_reason: null, quote_currency: "USD", sector: "Financial Services", country: "US", weight_pct: 43.0 },
    ],
    composition: { equity_value: 11250.5, equity_pct: 69.2, etf_value: 5000, etf_pct: 30.8, unknown_asset_value_cost_basis: 0 },
    sector_exposure: { by_sector: [{ sector: "Technology", value: 4250.5, pct_of_verified_total: 26.2 }, { sector: "Financial Services", value: 7000, pct_of_verified_total: 43.0 }], coverage_pct: 100, unclassified_value: 0, non_equity_style_value: 0, eligible_for_sector_value: 11250.5 },
    geographic_exposure: { by_country: [{ country: "Estados Unidos", value: 4950, pct_of_asset_class_value: 99.0, asset_class_total_value: 5000, methodology: "etf_underlying" }], equity_domicile_coverage_pct: 100, etf_underlying_coverage_pct: 100, note_es: "" },
    concentration: { top_positions: [{ ticker: "BRK-B", name: "Berkshire Hathaway", weight_pct: 43.0 }], largest_single_position_pct: 43.0 },
    insights: [{ category: "dominant_sector", text: "El sector Financial Services representa el 43% de tu portafolio.", supporting_data: {} }],
    unverifiable_positions: [],
    ...overrides,
  };
}

// Real shape (SimulationExposureBlock, lib/simulationInsights.ts): every
// nested block's arrays/sub-objects must exist (even empty), never a bare
// "{}" — confirmed live: _sectorShiftInsight's `.sector_exposure.by_sector
// .find(...)` throws on an empty object, crashing the whole page to the
// GlobalErrorBoundary (found via this very audit, see report).
function _exposureBlock(overrides: Record<string, unknown> = {}) {
  return {
    valuation: { total_value_verified: 17250.5, valuation_coverage_pct: 100 },
    positions: [],
    composition: { equity_value: 0, equity_pct: null, etf_value: 0, etf_pct: null, unknown_asset_value_cost_basis: 0 },
    sector_exposure: { by_sector: [{ sector: "Technology", value: 4250.5, pct_of_verified_total: 26.2 }], coverage_pct: 100 },
    geographic_exposure: { by_country: [], equity_domicile_coverage_pct: 100, etf_underlying_coverage_pct: 100, note_es: "" },
    concentration: { top_positions: [], largest_single_position_pct: null },
    ...overrides,
  };
}

export function simulateFixture(overrides: Record<string, unknown> = {}) {
  return {
    portfolio_id: PORTFOLIO_ID,
    portfolio_name: "Mi portafolio",
    currency: "USD",
    generated_at: Date.now() / 1000,
    amount: 1000,
    hypothetical_ticker: "MSFT",
    hypothetical_asset_class: "equity",
    before_had_no_verified_positions: false,
    before: _exposureBlock({ valuation: { total_value_verified: 16250.5, valuation_coverage_pct: 100 } }),
    after: _exposureBlock({ valuation: { total_value_verified: 17250.5, valuation_coverage_pct: 100 }, sector_exposure: { by_sector: [{ sector: "Technology", value: 5250.5, pct_of_verified_total: 30.0 }], coverage_pct: 100 } }),
    sector_deltas: [{ sector: "Technology", pct_before: 26.2, pct_after: 30.0, delta_pct_points: 3.8 }],
    country_deltas: [{ country: "Estados Unidos", methodology: "equity_domicile", pct_before: 99.0, pct_after: 99.2, delta_pct_points: 0.2 }],
    note_es: "Simulación por importe — no representa una orden de compra.",
    note_en: "Amount-based simulation — not a purchase order.",
    ...overrides,
  };
}

export function searchFixture(q: string) {
  const all = [
    { ticker: "MSFT", name: "Microsoft Corporation" },
    { ticker: "BRK-B", name: "Berkshire Hathaway Inc." },
    { ticker: "AAPL", name: "Apple Inc." },
  ];
  const needle = q.toUpperCase();
  return { results: all.filter((r) => r.ticker.includes(needle) || r.name.toUpperCase().includes(needle)) };
}

export function syncPortfoliosFixture(positionCount = 3) {
  return {
    portfolios: [
      {
        portfolio_id: PORTFOLIO_ID,
        portfolio_name: "Mi portafolio",
        positions: Array.from({ length: positionCount }, (_, i) => ({ ticker: `T${i}`, shares: 1, avgPrice: 100, purchaseDate: "2026-01-01" })),
        closed_positions: [],
        inception_date: "2026-01-01",
        currency: "USD",
        updated_at: new Date().toISOString(),
      },
    ],
  };
}

type MockOptions = {
  exposure?: unknown | (() => unknown);
  exposureStatus?: number;
  exposureDelayMs?: number;
  simulateStatus?: number;
  simulate?: unknown;
  historyStatus?: number;
};

// Fulfils EVERY /api/** request this page can issue. Specific handlers
// (exposure/simulate/history/search/sync) are registered AFTER the
// catch-all, so Playwright tries them first (most-recently-added route
// runs first) and only unmatched URLs fall through to the generic 200.
export async function mockBackend(page: Page, opts: MockOptions = {}) {
  await page.route("**/api/**", (route) => route.fulfill({ status: 200, contentType: "application/json", body: "{}" }));

  await page.route("**/api/sync/portfolios", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(syncPortfoliosFixture()) }));
  // Out of this audit's scope (watchlist widget, not Distribución/Antes de
  // invertir) — mocked only to stop it rendering with malformed/empty data
  // that produces unrelated React key warnings and muddies this suite's
  // console-error assertions.
  await page.route("**/api/watchlist", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }));

  await page.route(`**/api/portfolio-exposure/${PORTFOLIO_ID}`, async (route) => {
    if (opts.exposureDelayMs) await new Promise((r) => setTimeout(r, opts.exposureDelayMs));
    const status = opts.exposureStatus ?? 200;
    if (status !== 200) {
      return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ detail: `mocked ${status}` }) });
    }
    const body = typeof opts.exposure === "function" ? (opts.exposure as () => unknown)() : (opts.exposure ?? exposureFixture());
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });

  await page.route(`**/api/portfolio-exposure/${PORTFOLIO_ID}/simulate`, async (route) => {
    const status = opts.simulateStatus ?? 200;
    if (status !== 200) {
      return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ detail: `mocked ${status}` }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(opts.simulate ?? simulateFixture()) });
  });

  await page.route(`**/api/portfolio-exposure/${PORTFOLIO_ID}/simulate-history`, async (route) => {
    const status = opts.historyStatus ?? 200;
    if (status !== 200) {
      return route.fulfill({ status, contentType: "application/json", body: JSON.stringify({ detail: `mocked ${status}` }) });
    }
    // Real shape (BeforeAfterSimulator.tsx's HistoryAvailable type) — NOT
    // {before:{dates,values_normalized}}; found live via this audit: the
    // wrong shape's missing index_before/index_after crashed the whole
    // page the moment a user opened "Historia" (confirmed in both engines,
    // once actually reached — see report).
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        history: {
          available: true,
          period_requested: "1y",
          window_status: "full",
          start_date: "2025-01-01", end_date: "2026-01-01", observations: 2,
          index_before: [{ date: "2025-01-01", value: 100 }, { date: "2026-01-01", value: 110 }],
          index_after: [{ date: "2025-01-01", value: 100 }, { date: "2026-01-01", value: 112 }],
          volatility_before: { value: 12.5 }, volatility_after: { value: 13.1 },
          max_drawdown_before: { value: -8.2, peak_date: "2025-03-01", trough_date: "2025-04-01" },
          max_drawdown_after: { value: -8.9, peak_date: "2025-03-01", trough_date: "2025-04-01" },
          sources: ["FMP"], methodology_es: "Metodología de prueba.",
        },
      }),
    });
  });

  // page.tsx's chart rendering does `chartData && chartData.history.length`
  // with no optional chaining on `.history` itself — the blanket "{}" above
  // is NOT a safe default for this one endpoint (confirmed live: it crashes
  // the whole page to the GlobalErrorBoundary). Real shape, from page.tsx's
  // own `type ChartData = { history: ChartPoint[]; period_pct; period_amount; spy_pct? }`.
  await page.route("**/api/market/portfolio-chart", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({
      history: [
        { date: "2026-11-01", pct: 0, value: 15000 },
        { date: "2026-12-01", pct: 8.3, value: 16250.5 },
      ],
      period_pct: 8.3, period_amount: 1250.5, spy_pct: 5.1,
    }),
  }));

  await page.route("**/api/market/search**", (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get("q") ?? "";
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(searchFixture(q)) });
  });
}

export async function fakeLogin(context: BrowserContext, page: Page) {
  await context.addCookies([
    { name: "access_token", value: "e2e-mock-token", domain: "localhost", path: "/" },
    { name: "refresh_token", value: "e2e-mock-refresh", domain: "localhost", path: "/" },
  ]);
  await page.addInitScript(() => {
    window.localStorage.setItem("auth-store", JSON.stringify({ state: { userId: "e2e-test-user", isAuthenticated: true }, version: 0 }));
  });
}

export async function openDistribucion(page: import("@playwright/test").Page) {
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "Distribución", exact: true }).click();
}

export async function openAntesDeInvertir(page: import("@playwright/test").Page) {
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "Antes de invertir", exact: true }).click();
}
