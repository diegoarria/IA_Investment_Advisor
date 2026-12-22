// Nuvos Vault — Fase D.2: Overview screen tests. Mocks vaultApi.getOverview
// exclusively (the only data source this page is allowed to use) and
// verifies the three states every section must distinguish per the
// Fase C/C.1 contract: available:false (UnavailableState), items:[] with
// available:true (EmptyState — genuinely empty, never confused with a
// failure), and a populated section. Also covers the whole-page error/
// retry path and the `complete:false` degraded notice.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const getOverviewMock = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "es" },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));
vi.mock("@/components/AppSidebar", () => ({ default: () => null }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => null }));
vi.mock("@/lib/store", () => ({
  useAuthStore: () => ({ isAuthenticated: true, authRestoring: false }),
}));
vi.mock("@/lib/api", () => ({
  vaultApi: { getOverview: (...args: unknown[]) => getOverviewMock(...args) },
}));

import VaultOverviewPage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const AVAILABLE_EMPTY = { items: [], available: true };

function emptyOverview(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    recent_activity: AVAILABLE_EMPTY,
    active_theses: AVAILABLE_EMPTY,
    recent_decisions: AVAILABLE_EMPTY,
    financial_goals: AVAILABLE_EMPTY,
    saved_items: AVAILABLE_EMPTY,
    complete: true,
    degraded_sources: [],
    ...overrides,
  };
}

describe("Vault Overview", () => {
  it("shows a loading indicator before the first response resolves", () => {
    getOverviewMock.mockReturnValue(new Promise(() => {}));
    render(<VaultOverviewPage />);
    expect(screen.getByText("vault.overview.loading")).toBeInTheDocument();
  });

  it("shows ErrorState with a retry affordance when the request fails, and retrying re-fetches", async () => {
    getOverviewMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    getOverviewMock.mockResolvedValueOnce({ data: emptyOverview() });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(getOverviewMock).toHaveBeenCalledTimes(2);
  });

  it("renders EmptyState (not an error) for a genuinely empty, available section", async () => {
    getOverviewMock.mockResolvedValueOnce({ data: emptyOverview() });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByText("vault.overview.sections.activity.empty")).toBeInTheDocument());
    // EmptyState uses role="status", never role="alert", for a real empty section.
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders UnavailableState, distinct from EmptyState, when a section has available:false", async () => {
    getOverviewMock.mockResolvedValueOnce({
      data: emptyOverview({ recent_activity: { items: null, available: false } }),
    });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.queryByText("vault.overview.loading")).not.toBeInTheDocument());
    // UnavailableState's own default copy — never EmptyState's "activity.empty" text for this section.
    expect(screen.getByText("No se pudo consultar esta información en este momento.")).toBeInTheDocument();
    expect(screen.queryByText("vault.overview.sections.activity.empty")).not.toBeInTheDocument();
  });

  it("shows the degraded notice only when complete is false", async () => {
    getOverviewMock.mockResolvedValueOnce({ data: emptyOverview({ complete: true }) });
    const { unmount } = render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.queryByText("vault.overview.loading")).not.toBeInTheDocument());
    expect(screen.queryByText("vault.overview.degradedNotice")).not.toBeInTheDocument();
    unmount();

    getOverviewMock.mockResolvedValueOnce({
      data: emptyOverview({ complete: false, degraded_sources: ["recent_activity"] }),
    });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByText("vault.overview.degradedNotice")).toBeInTheDocument());
  });

  it("renders populated sections without inventing fields, and never shows an empty state for them", async () => {
    getOverviewMock.mockResolvedValueOnce({
      data: emptyOverview({
        recent_activity: {
          available: true,
          items: [{
            id: "ev1", user_id: "u1", event_type: "thesis_created", title: "Tesis creada",
            description: "Nueva tesis para AAPL", source_module: "research", entity_type: null,
            entity_id: null, ticker: "AAPL", metadata: {}, occurred_at: "2026-12-01T00:00:00Z",
            created_at: "2026-12-01T00:00:00Z", dedup_key: null,
          }],
        },
        recent_decisions: {
          available: true,
          items: [{
            id: "d1", user_id: "u1", action: "buy", ticker: "MSFT", price_at_action: 420.5,
            portfolio_value_at_action: 10000, trigger: "manual", notes: null, quiz_answers: null,
            thesis: null, created_at: "2026-12-02T00:00:00Z",
          }],
        },
      }),
    });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByText("Tesis creada")).toBeInTheDocument());
    expect(screen.getByText("Nueva tesis para AAPL")).toBeInTheDocument();
    expect(screen.getAllByText("AAPL").length).toBeGreaterThan(0);
    expect(screen.getByText("MSFT")).toBeInTheDocument();
    expect(screen.getByText("$420.5")).toBeInTheDocument();
    expect(screen.queryByText("vault.overview.sections.activity.empty")).not.toBeInTheDocument();
    expect(screen.queryByText("vault.overview.sections.decisions.empty")).not.toBeInTheDocument();
  });

  it("navigates to each section's own native Vault screen from its view-all action — none to /journal", async () => {
    getOverviewMock.mockResolvedValueOnce({ data: emptyOverview() });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByText("vault.overview.sections.activity.viewAll")).toBeInTheDocument());

    // Fase D.3: Timeline now has its own native Vault screen — this
    // section's link moved off the interim /journal destination.
    await userEvent.click(screen.getByText("vault.overview.sections.activity.viewAll"));
    expect(pushMock).toHaveBeenLastCalledWith("/vault/timeline");

    // Fase D.4: Research and Decisions got their own screens too.
    await userEvent.click(screen.getByText("vault.overview.sections.theses.viewAll"));
    expect(pushMock).toHaveBeenLastCalledWith("/vault/research");

    await userEvent.click(screen.getByText("vault.overview.sections.decisions.viewAll"));
    expect(pushMock).toHaveBeenLastCalledWith("/vault/decisions");

    await userEvent.click(screen.getByText("vault.overview.sections.goals.viewAll"));
    expect(pushMock).toHaveBeenLastCalledWith("/profile/edit");

    await userEvent.click(screen.getByText("vault.overview.sections.saved.manage"));
    expect(pushMock).toHaveBeenLastCalledWith("/vault/guardados");
  });

  it("navigates to a thesis's own Research detail page when its Overview tile is clicked", async () => {
    getOverviewMock.mockResolvedValueOnce({
      data: emptyOverview({
        active_theses: {
          available: true,
          items: [{
            id: "th1", user_id: "u1", ticker: "AAPL", version: 2, parent_thesis_id: null,
            forked_from_draft_id: null, thesis_summary: "Resumen", strengths: [], critical_variables: [],
            key_risks: [], invalidation_events: [], is_current: true, created_at: "2026-01-01T00:00:00Z", edited_at: null,
          }],
        },
      }),
    });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByText("Resumen")).toBeInTheDocument());
    await userEvent.click(screen.getByText("Resumen"));
    expect(pushMock).toHaveBeenLastCalledWith("/vault/research/AAPL");
  });

  it("keeps the Guardados management link reachable even when its own preview is unavailable", async () => {
    getOverviewMock.mockResolvedValueOnce({
      data: emptyOverview({ saved_items: { items: null, available: false } }),
    });
    render(<VaultOverviewPage />);
    await waitFor(() => expect(screen.getByText("vault.overview.sections.saved.manage")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.overview.sections.saved.manage"));
    expect(pushMock).toHaveBeenLastCalledWith("/vault/guardados");
  });
});
