import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const replaceMock = vi.fn();
const pushMock = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: replaceMock, push: pushMock }), usePathname: () => "/subvaluadas/radar/MCD" }));

// The gate renders the app's real chrome (sidebar + ticker bar) around its
// content — stand in for both here so this test stays about the gating
// logic, not about re-mocking everything AppSidebar/MarketTickerBar pull in.
vi.mock("@/components/AppSidebar", () => ({ default: () => <div data-testid="app-sidebar" /> }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => <div data-testid="market-ticker-bar" /> }));

// The in-journey search bar's name/ticker type-ahead reuses this same
// endpoint as /subvaluadas's own search — stubbed here so these tests never
// make a real network call (the debounce only fires once a test actually
// focuses + types into the search box, which none of the gating tests do).
vi.mock("@/lib/api", () => ({ market: { searchTickers: vi.fn().mockResolvedValue({ data: { results: [] } }) } }));

let mockTier: "free" | "premium" = "free";
let mockAuthRestoring = false;
vi.mock("@/lib/store", () => ({
  useSubscriptionStore: () => ({ tier: mockTier, isTrialPremium: false, hasFetchedStatus: true }),
  hasPremiumAccess: (sub: { tier: string; isTrialPremium?: boolean; hasFetchedStatus: boolean }) =>
    sub.hasFetchedStatus ? sub.tier === "premium" || !!sub.isTrialPremium : true,
  useAuthStore: (selector: (s: { authRestoring: boolean }) => unknown) => selector({ authRestoring: mockAuthRestoring }),
}));

import { RadarPremiumGate } from "./RadarPremiumGate";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mockTier = "free";
  mockAuthRestoring = false;
});

describe("RadarPremiumGate", () => {
  it("renders its children for a Premium user", async () => {
    mockTier = "premium";
    render(<RadarPremiumGate ticker="MCD"><p>Phase content</p></RadarPremiumGate>);
    await waitFor(() => expect(screen.getByText("Phase content")).toBeInTheDocument());
    expect(replaceMock).not.toHaveBeenCalled();
    // The journey must never strand the user outside the rest of Nuvos.
    expect(screen.getByTestId("app-sidebar")).toBeInTheDocument();
  });

  it("never renders phase content and redirects a non-Premium user back to the diagnostic screen", async () => {
    mockTier = "free";
    render(<RadarPremiumGate ticker="MCD"><p>Phase content</p></RadarPremiumGate>);
    await waitFor(() => expect(replaceMock).toHaveBeenCalledWith("/subvaluadas?ticker=MCD"));
    expect(screen.queryByText("Phase content")).not.toBeInTheDocument();
  });

  it("waits for auth to finish restoring before deciding, without redirecting prematurely", () => {
    mockTier = "free";
    mockAuthRestoring = true;
    render(<RadarPremiumGate ticker="MCD"><p>Phase content</p></RadarPremiumGate>);
    expect(replaceMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Phase content")).not.toBeInTheDocument();
  });
});
