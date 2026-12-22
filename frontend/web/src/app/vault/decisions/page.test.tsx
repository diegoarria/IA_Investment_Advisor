// Nuvos Vault — Fase D.4. Decisions. Covers: loading, ErrorState with
// retry vs. the genuinely-empty EmptyState, decisions with vs. without
// optional fields (price/portfolio value/notes/thesis reasoning) never
// inventing content for an absent one, the `decision.thesis` free-form
// blob only ever rendering its 5 known keys (nothing else), pagination
// via "Cargar más" accumulating without duplicates, and navigation to a
// decision's own Research page by its real ticker.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const getDecisionsMock = vi.fn();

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
  vaultApi: { getDecisions: (...args: unknown[]) => getDecisionsMock(...args) },
}));

import VaultDecisionsPage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function decision(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "d-default", user_id: "u1", action: "buy", ticker: "AAPL", price_at_action: null,
    portfolio_value_at_action: null, trigger: "manual", notes: null, quiz_answers: null,
    thesis: null, created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("Vault Decisions", () => {
  it("shows a loading indicator before the first response resolves", () => {
    getDecisionsMock.mockReturnValue(new Promise(() => {}));
    render(<VaultDecisionsPage />);
    expect(screen.getByText("vault.decisions.loading")).toBeInTheDocument();
  });

  it("shows ErrorState with retry on a first-load failure, distinct from an empty list", async () => {
    getDecisionsMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText("vault.decisions.empty")).not.toBeInTheDocument();

    getDecisionsMock.mockResolvedValueOnce({ data: { decisions: [decision({ id: "d1" })], next_cursor: null } });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows the empty state when there are no logged decisions", async () => {
    getDecisionsMock.mockResolvedValueOnce({ data: { decisions: [], next_cursor: null } });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("vault.decisions.empty")).toBeInTheDocument());
  });

  it("renders optional fields only when present, inventing nothing for an absent one", async () => {
    getDecisionsMock.mockResolvedValueOnce({
      data: {
        decisions: [
          decision({ id: "d-full", price_at_action: 150, portfolio_value_at_action: 20000, notes: "Mi nota real." }),
          decision({ id: "d-bare", ticker: "MSFT" }),
        ],
        next_cursor: null,
      },
    });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("$150")).toBeInTheDocument());
    expect(screen.getByText("vault.decisions.portfolioValue 20,000")).toBeInTheDocument();
    expect(screen.getByText("“Mi nota real.”")).toBeInTheDocument();
    // The bare decision (MSFT) has none of these — nothing invented.
    expect(screen.queryByText("$undefined")).not.toBeInTheDocument();
  });

  it("renders only the 5 known thesis keys behind a toggle, ignoring unknown keys", async () => {
    getDecisionsMock.mockResolvedValueOnce({
      data: {
        decisions: [
          decision({
            id: "d-thesis",
            thesis: { motivo: "Resultados sólidos", unknown_field: "no debería aparecer" },
          }),
        ],
        next_cursor: null,
      },
    });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("vault.decisions.reasoning.toggle")).toBeInTheDocument());
    expect(screen.queryByText("Resultados sólidos")).not.toBeInTheDocument();

    await userEvent.click(screen.getByText("vault.decisions.reasoning.toggle"));
    await waitFor(() => expect(screen.getByText(/Resultados sólidos/)).toBeInTheDocument());
    expect(screen.queryByText(/no debería aparecer/)).not.toBeInTheDocument();
  });

  it("renders no reasoning toggle when thesis is null or has no known keys", async () => {
    getDecisionsMock.mockResolvedValueOnce({
      data: { decisions: [decision({ id: "d-empty-thesis", thesis: { not_a_real_key: "x" } })], next_cursor: null },
    });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("AAPL")).toBeInTheDocument());
    expect(screen.queryByText("vault.decisions.reasoning.toggle")).not.toBeInTheDocument();
  });

  it("navigates to the decision's own Research page using its real ticker", async () => {
    getDecisionsMock.mockResolvedValueOnce({ data: { decisions: [decision({ ticker: "TSLA" })], next_cursor: null } });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("vault.decisions.researchLink TSLA")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.decisions.researchLink TSLA"));
    expect(pushMock).toHaveBeenCalledWith("/vault/research/TSLA");
  });

  it("navigates to the decision's own Connections page using its real id", async () => {
    getDecisionsMock.mockResolvedValueOnce({ data: { decisions: [decision({ id: "d-real-id" })], next_cursor: null } });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("vault.decisions.viewConnections")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.decisions.viewConnections"));
    expect(pushMock).toHaveBeenCalledWith("/vault/connections/investment_decision/d-real-id");
  });

  it("accumulates pages on 'Cargar más' without duplicating an overlapping item", async () => {
    getDecisionsMock.mockResolvedValueOnce({
      data: { decisions: [decision({ id: "d1", ticker: "AAA" })], next_cursor: "cursor-1" },
    });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("AAA")).toBeInTheDocument());

    getDecisionsMock.mockResolvedValueOnce({
      data: {
        decisions: [decision({ id: "d1", ticker: "AAA" }), decision({ id: "d2", ticker: "BBB" })],
        next_cursor: null,
      },
    });
    await userEvent.click(screen.getByText("vault.decisions.loadMore"));
    await waitFor(() => expect(screen.getByText("BBB")).toBeInTheDocument());
    expect(screen.getAllByText("AAA")).toHaveLength(1);
    expect(screen.queryByText("vault.decisions.loadMore")).not.toBeInTheDocument();
  });

  it("shows an inline ErrorState (keeping loaded items) when loadMore itself fails", async () => {
    getDecisionsMock.mockResolvedValueOnce({
      data: { decisions: [decision({ id: "d1", ticker: "AAA" })], next_cursor: "cursor-1" },
    });
    render(<VaultDecisionsPage />);
    await waitFor(() => expect(screen.getByText("AAA")).toBeInTheDocument());

    getDecisionsMock.mockRejectedValueOnce(new Error("network"));
    await userEvent.click(screen.getByText("vault.decisions.loadMore"));
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.getByText("AAA")).toBeInTheDocument();
  });
});
