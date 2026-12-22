// Nuvos Vault — Fase D.3. Covers the contextual Connections toggle: lazy
// fetch on first open (not before), the entity:null "no additional info"
// case (never rendered as an error — that's the backend-documented
// "doesn't exist OR isn't yours" case), an empty links list, a populated
// list for both link shapes (VaultLink vs. VaultLinkReverseItem), and a
// real request failure.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const getConnectionsMock = vi.fn();
const pushMock = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${Object.values(options).join(" ")}` : key),
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: pushMock }) }));
vi.mock("@/lib/api", () => ({
  vaultApi: { getConnections: (...args: unknown[]) => getConnectionsMock(...args) },
}));

import VaultEventConnections from "./VaultEventConnections";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("VaultEventConnections", () => {
  it("does not fetch until the toggle is opened", () => {
    render(<VaultEventConnections entityType="library_item" entityId="item-1" />);
    expect(getConnectionsMock).not.toHaveBeenCalled();
  });

  it("fetches exactly once with the given entity on open, not again on a second toggle", async () => {
    getConnectionsMock.mockResolvedValueOnce({ data: { entity_type: "library_item", entity_id: "item-1", entity: null, links: [] } });
    render(<VaultEventConnections entityType="library_item" entityId="item-1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(getConnectionsMock).toHaveBeenCalledWith("library_item", "item-1"));

    await userEvent.click(screen.getByText("vault.timeline.connections.toggle")); // close
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle")); // reopen
    expect(getConnectionsMock).toHaveBeenCalledTimes(1);
  });

  it("shows a quiet 'not found' message (not an error) when entity is null", async () => {
    getConnectionsMock.mockResolvedValueOnce({ data: { entity_type: "thesis_version", entity_id: "t1", entity: null, links: [] } });
    render(<VaultEventConnections entityType="thesis_version" entityId="t1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(screen.getByText("vault.timeline.connections.notFound")).toBeInTheDocument());
    expect(screen.queryByText("vault.timeline.connections.error")).not.toBeInTheDocument();
  });

  it("shows an empty-relations message when the entity exists but has no links", async () => {
    getConnectionsMock.mockResolvedValueOnce({
      data: { entity_type: "investment_decision", entity_id: "d1", entity: { id: "d1", ticker: "AAPL", action: "buy", trigger: "manual", created_at: "2026-01-01" }, links: [] },
    });
    render(<VaultEventConnections entityType="investment_decision" entityId="d1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(screen.getByText("vault.timeline.connections.empty")).toBeInTheDocument());
  });

  it("renders a VaultLink (to_type) and a VaultLinkReverseItem (item) with their distinct descriptions", async () => {
    getConnectionsMock.mockResolvedValueOnce({
      data: {
        entity_type: "library_item", entity_id: "item-1",
        entity: { id: "item-1", item_type: "note", ticker: "AAPL", title: "Nota", created_at: "2026-01-01" },
        links: [
          { id: "l1", to_type: "thesis_version", to_ref: "th1", created_at: "2026-01-01", target: { id: "th1", ticker: "AAPL", version: 3 } },
          { id: "l2", from_item_id: "item-2", created_at: "2026-01-01", item: { id: "item-2", title: "Otra nota", item_type: "note", ticker: null } },
        ],
      },
    });
    render(<VaultEventConnections entityType="library_item" entityId="item-1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(screen.getByText(/vault.timeline.connections.thesisLink/)).toBeInTheDocument());
    expect(screen.getByText(/Otra nota/)).toBeInTheDocument();
  });

  it("shows an error message when the request fails", async () => {
    getConnectionsMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultEventConnections entityType="library_item" entityId="item-1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(screen.getByText("vault.timeline.connections.error")).toBeInTheDocument());
  });

  it("shows a link to the full Connections page only once the entity resolves, navigating with this entity's own type/id", async () => {
    getConnectionsMock.mockResolvedValueOnce({
      data: { entity_type: "library_item", entity_id: "item-1", entity: { id: "item-1", item_type: "note", ticker: null, title: "Nota", created_at: "2026-01-01" }, links: [] },
    });
    render(<VaultEventConnections entityType="library_item" entityId="item-1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(screen.getByText("vault.timeline.connections.viewFull")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.timeline.connections.viewFull"));
    expect(pushMock).toHaveBeenCalledWith("/vault/connections/library_item/item-1");
  });

  it("shows no link to the full Connections page when entity is null", async () => {
    getConnectionsMock.mockResolvedValueOnce({ data: { entity_type: "thesis_version", entity_id: "t1", entity: null, links: [] } });
    render(<VaultEventConnections entityType="thesis_version" entityId="t1" />);
    await userEvent.click(screen.getByText("vault.timeline.connections.toggle"));
    await waitFor(() => expect(screen.getByText("vault.timeline.connections.notFound")).toBeInTheDocument());
    expect(screen.queryByText("vault.timeline.connections.viewFull")).not.toBeInTheDocument();
  });
});
