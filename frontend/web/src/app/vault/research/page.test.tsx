// Nuvos Vault — Fase D.4. Research overview. Covers: loading, ErrorState
// with retry vs. the genuinely-empty EmptyState (never confused), the
// no-pagination contract (one-shot fetch, client-side ticker search over
// the already-fetched list, not a second fake backend filter), and
// per-thesis navigation to the detail route.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const getResearchOverviewMock = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${Object.values(options).join(" ")}` : key),
    i18n: { language: "es" },
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: pushMock }) }));
vi.mock("@/components/AppSidebar", () => ({ default: () => null }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => null }));
vi.mock("@/lib/store", () => ({
  useAuthStore: () => ({ isAuthenticated: true, authRestoring: false }),
}));
vi.mock("@/lib/api", () => ({
  vaultApi: { getResearchOverview: (...args: unknown[]) => getResearchOverviewMock(...args) },
}));

import VaultResearchPage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function thesis(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "th-default", user_id: "u1", ticker: "AAPL", version: 1, parent_thesis_id: null,
    forked_from_draft_id: null, thesis_summary: "Resumen de la tesis.", strengths: [],
    critical_variables: [], key_risks: [], invalidation_events: [], is_current: true,
    created_at: "2026-01-01T00:00:00Z", edited_at: null,
    ...overrides,
  };
}

describe("Vault Research overview", () => {
  it("shows a loading indicator before the first response resolves", () => {
    getResearchOverviewMock.mockReturnValue(new Promise(() => {}));
    render(<VaultResearchPage />);
    expect(screen.getByText("vault.research.loading")).toBeInTheDocument();
  });

  it("shows ErrorState with retry on failure, distinct from an empty list", async () => {
    getResearchOverviewMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultResearchPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText("vault.research.empty")).not.toBeInTheDocument();

    getResearchOverviewMock.mockResolvedValueOnce({ data: { theses: [thesis()] } });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows the empty state when no ticker has a personal thesis", async () => {
    getResearchOverviewMock.mockResolvedValueOnce({ data: { theses: [] } });
    render(<VaultResearchPage />);
    await waitFor(() => expect(screen.getByText("vault.research.empty")).toBeInTheDocument());
  });

  it("filters the already-fetched list client-side by ticker, without a second fetch", async () => {
    getResearchOverviewMock.mockResolvedValueOnce({
      data: { theses: [thesis({ id: "th-aapl", ticker: "AAPL" }), thesis({ id: "th-msft", ticker: "MSFT" })] },
    });
    render(<VaultResearchPage />);
    await waitFor(() => expect(screen.getByText("AAPL")).toBeInTheDocument());
    expect(screen.getByText("MSFT")).toBeInTheDocument();

    await userEvent.type(screen.getByPlaceholderText("vault.research.searchPlaceholder"), "msf");
    await waitFor(() => expect(screen.queryByText("AAPL")).not.toBeInTheDocument());
    expect(screen.getByText("MSFT")).toBeInTheDocument();
    expect(getResearchOverviewMock).toHaveBeenCalledTimes(1);
  });

  it("shows the empty-search copy, not the unfiltered empty copy, when a search matches nothing", async () => {
    getResearchOverviewMock.mockResolvedValueOnce({ data: { theses: [thesis({ ticker: "AAPL" })] } });
    render(<VaultResearchPage />);
    await waitFor(() => expect(screen.getByText("AAPL")).toBeInTheDocument());

    await userEvent.type(screen.getByPlaceholderText("vault.research.searchPlaceholder"), "zzz");
    await waitFor(() => expect(screen.getByText("vault.research.emptySearch")).toBeInTheDocument());
    expect(screen.queryByText("vault.research.empty")).not.toBeInTheDocument();
  });

  it("navigates to a ticker's own Research detail page when its card is clicked", async () => {
    getResearchOverviewMock.mockResolvedValueOnce({ data: { theses: [thesis({ ticker: "AAPL" })] } });
    render(<VaultResearchPage />);
    await waitFor(() => expect(screen.getByText("AAPL")).toBeInTheDocument());

    await userEvent.click(screen.getByText("Resumen de la tesis."));
    expect(pushMock).toHaveBeenCalledWith("/vault/research/AAPL");
  });
});
