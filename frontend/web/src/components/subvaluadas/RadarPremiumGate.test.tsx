import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const replaceMock = vi.fn();
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: replaceMock, push: pushMock }), usePathname: () => "/subvaluadas/radar/MCD" }));

// The gate renders the app's real chrome (sidebar + ticker bar) around its
// content — stand in for both here so this test stays about this
// component's own rendering, not about re-mocking everything
// AppSidebar/MarketTickerBar pull in.
vi.mock("@/components/AppSidebar", () => ({ default: () => <div data-testid="app-sidebar" /> }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => <div data-testid="market-ticker-bar" /> }));

// The in-journey search bar's name/ticker type-ahead reuses this same
// endpoint as /subvaluadas's own search — stubbed here so these tests never
// make a real network call (the debounce only fires once a test actually
// focuses + types into the search box, which none of these tests do).
vi.mock("@/lib/api", () => ({ market: { searchTickers: vi.fn().mockResolvedValue({ data: { results: [] } }) } }));

import { RadarPremiumGate } from "./RadarPremiumGate";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// Diego, 2026-11-29: "NECESITO QUE ABRA AHORA PARA TODOS, PREMIUM, FREE,
// GUESTS, LO QUE SEA, PARA TODOS... ABRE SIEMPRE SIEMPRE SIEMPRE SI O SI."
// This component no longer makes any tier decision at all — it's just the
// journey's chrome. Whether a given ticker shows the journey is entirely
// useRadarJourneyQualifies's call (content-published check only), tested
// separately in useRadarJourneyQualifies.test.ts.
describe("RadarPremiumGate", () => {
  it("renders its children immediately, for any visitor, with no redirect", () => {
    render(<RadarPremiumGate ticker="MCD"><p>Phase content</p></RadarPremiumGate>);
    expect(screen.getByText("Phase content")).toBeInTheDocument();
    expect(replaceMock).not.toHaveBeenCalled();
    // The journey must never strand the user outside the rest of Nuvos.
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("market-ticker-bar")).toBeInTheDocument();
  });
});
