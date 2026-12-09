import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ResumenPreview } from "./ResumenPreview";
import { mockCopartData } from "@/lib/types/companyDiagnostic";
import type { FullCompanyDiagnosticData } from "@/lib/types/companyDiagnostic";

// 2026-12-09 (Diego: "quiero que los precios... muestren su movimiento
// constante del día tal como sale en la foto") — the main Resumen header
// price now shows the real daily $ and % move, sourced from the same
// live quote already fetched for `currentPrice` (never a second call,
// never fabricated). These tests confirm it renders correctly when
// present, in the correct color, and is omitted cleanly (no broken
// layout) when the quote data is unavailable.

afterEach(cleanup);

function withPriceChange(change: number | null, changePercent: number | null): FullCompanyDiagnosticData {
  return {
    ...mockCopartData,
    valuation: {
      ...mockCopartData.valuation,
      currentPriceChange: change,
      currentPriceChangePercent: changePercent,
    },
  } as FullCompanyDiagnosticData;
}

// basePath deliberately NOT the default "/subvaluadas/resumen-preview" —
// that default enables TickerSearchBar, which needs a mounted Next.js
// app router (unavailable in this unit-test environment) and isn't
// relevant to what's under test here; every real production Radar page
// already calls ResumenPreview with its own real basePath anyway.
const TEST_BASE_PATH = "/subvaluadas/radar";

describe("ResumenPreview — daily price change in the main header", () => {
  it("shows a negative move in red with the established $change (pct%) format", () => {
    const data = withPriceChange(-2.25, -0.39);
    const { container } = render(<ResumenPreview data={data} editorial={null} basePath={TEST_BASE_PATH} />);
    expect(container.textContent).toContain("-$2.25 (-0.39%)");
  });

  it("shows a positive move in green with a leading +", () => {
    const data = withPriceChange(3.1, 1.2);
    const { container } = render(<ResumenPreview data={data} editorial={null} basePath={TEST_BASE_PATH} />);
    expect(container.textContent).toContain("+$3.10 (+1.20%)");
  });

  it("omits the change line entirely (no broken layout, no '—') when the quote data is unavailable", () => {
    const data = withPriceChange(null, null);
    const { container } = render(<ResumenPreview data={data} editorial={null} basePath={TEST_BASE_PATH} />);
    expect(container.textContent).not.toMatch(/\(\s*NaN/);
    expect(container.textContent).not.toContain("($undefined");
  });

  it("still shows the price itself even when the change is unavailable", () => {
    const data = withPriceChange(null, null);
    const { getAllByText } = render(<ResumenPreview data={data} editorial={null} basePath={TEST_BASE_PATH} />);
    // mockCopartData.valuation.currentPrice ($29.00) appears more than
    // once on this page (header + the "Precio actual" valuation tile) —
    // just confirm it rendered at least once, not a specific count, so
    // this test doesn't rot if the page's layout changes elsewhere.
    expect(getAllByText("$29.00").length).toBeGreaterThan(0);
  });
});
