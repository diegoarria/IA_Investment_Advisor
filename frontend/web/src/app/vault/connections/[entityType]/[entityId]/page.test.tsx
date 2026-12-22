// Nuvos Vault — Fase D.5: Connections (standalone screen). Covers: an
// entity_type outside ALLOWED_ENTITY_TYPES is rejected client-side
// (never sent to the backend), loading, ErrorState with retry, the
// entity:null "unavailable" case (never an error, never revealing
// whether it doesn't exist or belongs to someone else), an entity with
// real relations rendered for both link shapes (VaultLink vs.
// VaultLinkReverseItem), an entity with zero relations (genuine
// EmptyState, including investment_decision's always-[] contract), and
// contextual navigation out to Research/Guardados/edit-goals.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const getConnectionsMock = vi.fn();
const paramsMock = vi.fn(() => ({ entityType: "library_item", entityId: "item-1" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${Object.values(options).join(" ")}` : key),
    i18n: { language: "es" },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useParams: () => paramsMock(),
}));
vi.mock("@/components/AppSidebar", () => ({ default: () => null }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => null }));
vi.mock("@/lib/store", () => ({
  useAuthStore: () => ({ isAuthenticated: true, authRestoring: false }),
}));
vi.mock("@/lib/api", () => ({
  vaultApi: { getConnections: (...args: unknown[]) => getConnectionsMock(...args) },
}));

import VaultConnectionsPage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("Vault Connections (standalone)", () => {
  it("rejects an entity_type outside the real backend allowlist without ever calling the API", () => {
    paramsMock.mockReturnValue({ entityType: "fabricated_type", entityId: "x1" });
    render(<VaultConnectionsPage />);
    expect(screen.getByText("vault.connections.invalidType")).toBeInTheDocument();
    expect(getConnectionsMock).not.toHaveBeenCalled();
  });

  it("shows a loading indicator before the first response resolves", () => {
    paramsMock.mockReturnValue({ entityType: "library_item", entityId: "item-1" });
    getConnectionsMock.mockReturnValue(new Promise(() => {}));
    render(<VaultConnectionsPage />);
    expect(screen.getByText("vault.connections.loading")).toBeInTheDocument();
  });

  it("shows ErrorState with retry on a request failure", async () => {
    paramsMock.mockReturnValue({ entityType: "library_item", entityId: "item-1" });
    getConnectionsMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    getConnectionsMock.mockResolvedValueOnce({
      data: { entity_type: "library_item", entity_id: "item-1", entity: null, links: [] },
    });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("shows a quiet 'unavailable' state (not an error) when entity is null", async () => {
    paramsMock.mockReturnValue({ entityType: "thesis_version", entityId: "t1" });
    getConnectionsMock.mockResolvedValueOnce({
      data: { entity_type: "thesis_version", entity_id: "t1", entity: null, links: [] },
    });
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByText("vault.connections.notFound")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a real EmptyState (not an error) for an investment_decision, which always has zero links", async () => {
    paramsMock.mockReturnValue({ entityType: "investment_decision", entityId: "d1" });
    getConnectionsMock.mockResolvedValueOnce({
      data: {
        entity_type: "investment_decision", entity_id: "d1",
        entity: { id: "d1", ticker: "AAPL", action: "buy", trigger: "manual", created_at: "2026-01-01T00:00:00Z" },
        links: [],
      },
    });
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByText("AAPL")).toBeInTheDocument());
    expect(screen.getByText("vault.connections.noRelations")).toBeInTheDocument();
  });

  it("renders real relations for a library_item entity (VaultLink shape) and navigates to Research by the linked ticker", async () => {
    paramsMock.mockReturnValue({ entityType: "library_item", entityId: "item-1" });
    getConnectionsMock.mockResolvedValueOnce({
      data: {
        entity_type: "library_item", entity_id: "item-1",
        entity: { id: "item-1", item_type: "note", ticker: "AAPL", title: "Mi nota", created_at: "2026-01-01T00:00:00Z" },
        links: [
          { id: "l1", to_type: "thesis_version", to_ref: "th1", created_at: "2026-01-01T00:00:00Z", target: { id: "th1", ticker: "AAPL", version: 3 } },
        ],
      },
    });
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByText("Mi nota")).toBeInTheDocument());
    const link = screen.getByText(/vault.timeline.connections.thesisLink/);
    await userEvent.click(link);
    expect(pushMock).toHaveBeenCalledWith("/vault/research/AAPL");
  });

  it("renders real relations for a thesis_version entity (VaultLinkReverseItem shape) and navigates to Guardados by the item's ticker", async () => {
    paramsMock.mockReturnValue({ entityType: "thesis_version", entityId: "th1" });
    getConnectionsMock.mockResolvedValueOnce({
      data: {
        entity_type: "thesis_version", entity_id: "th1",
        entity: { id: "th1", ticker: "AAPL", version: 2, thesis_summary: "Resumen.", is_current: true, created_at: "2026-01-01T00:00:00Z" },
        links: [
          { id: "l2", from_item_id: "item-2", created_at: "2026-01-01T00:00:00Z", item: { id: "item-2", title: "Nota vinculada", item_type: "note", ticker: "AAPL" } },
        ],
      },
    });
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByText("Nota vinculada")).toBeInTheDocument());
    await userEvent.click(screen.getByText("Nota vinculada"));
    expect(pushMock).toHaveBeenCalledWith("/vault/guardados?ticker=AAPL");
  });

  it("navigates to Guardados filtered by ticker (or unfiltered when the item has none) from a library_item entity's own card", async () => {
    paramsMock.mockReturnValue({ entityType: "library_item", entityId: "item-1" });
    getConnectionsMock.mockResolvedValueOnce({
      data: {
        entity_type: "library_item", entity_id: "item-1",
        entity: { id: "item-1", item_type: "note", ticker: null, title: "Nota sin ticker", created_at: "2026-01-01T00:00:00Z" },
        links: [],
      },
    });
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByText("Nota sin ticker")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.connections.viewInGuardados"));
    expect(pushMock).toHaveBeenCalledWith("/vault/guardados");
  });

  it("navigates to the edit-goals screen for a goal entity (no dedicated Vault goals screen exists)", async () => {
    paramsMock.mockReturnValue({ entityType: "goal", entityId: "g1" });
    getConnectionsMock.mockResolvedValueOnce({
      data: {
        entity_type: "goal", entity_id: "g1",
        entity: { id: "g1", goal_type: "retirement", label: "Mi meta", target_usd: 100000, created_at: "2026-01-01T00:00:00Z" },
        links: [],
      },
    });
    render(<VaultConnectionsPage />);
    await waitFor(() => expect(screen.getByText("Mi meta")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.connections.editGoals"));
    expect(pushMock).toHaveBeenCalledWith("/profile/edit");
  });
});
