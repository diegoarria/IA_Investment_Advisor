// Nuvos Vault — Fase D.5 pulido. This CRUD screen predates the Vault
// redesign (Fase 2B, Financial Intelligence Graph) and had no test
// coverage at all. Scope here is deliberately limited to what D.5 itself
// touched — the load-error/empty states swapped from bare <p> tags to the
// shared EmptyState/ErrorState components (with a real retry), and the
// new "Ver conexiones" contextual link per item — not a full backfill of
// the pre-existing CRUD's own test suite, which was out of scope for this
// phase and already exercised in production.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const listMock = vi.fn();
const facetsMock = vi.fn();
const listByItemMock = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${Object.values(options).join(" ")}` : key),
    i18n: { language: "es" },
  }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/AppSidebar", () => ({ default: () => null }));
vi.mock("@/components/MarketTickerBar", () => ({ default: () => null }));
vi.mock("@/lib/store", () => ({
  useAuthStore: () => ({ isAuthenticated: true, authRestoring: false }),
}));
vi.mock("@/lib/api", () => ({
  libraryApi: {
    list: (...args: unknown[]) => listMock(...args),
    facets: (...args: unknown[]) => facetsMock(...args),
  },
  vaultLinksApi: {
    listByItem: (...args: unknown[]) => listByItemMock(...args),
  },
  financialProfileApi: { getGoals: () => Promise.resolve({ data: { goals: [] } }) },
  researchEngineApi: { getThesisHistory: () => Promise.resolve({ data: { versions: [] } }) },
}));

import VaultPage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function item(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "item-default", item_type: "note", ticker: "AAPL", title: "Nota de ejemplo",
    body: null, source: "user", file_url: null, metadata: {}, entity_refs: [],
    created_at: "2026-01-01T00:00:00Z", updated_at: undefined,
    ...overrides,
  };
}

describe("Vault Guardados", () => {
  it("shows ErrorState with a working retry on a load failure, distinct from the empty state", async () => {
    facetsMock.mockResolvedValue({ data: { item_types: [], tickers: [] } });
    listMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText("vault.empty")).not.toBeInTheDocument();

    listMock.mockResolvedValueOnce({ data: { items: [item()], total: 1, limit: 20, offset: 0 } });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByText("Nota de ejemplo")).toBeInTheDocument();
  });

  it("shows the real EmptyState component when there are no items", async () => {
    facetsMock.mockResolvedValue({ data: { item_types: [], tickers: [] } });
    listMock.mockResolvedValueOnce({ data: { items: [], total: 0, limit: 20, offset: 0 } });
    render(<VaultPage />);
    await waitFor(() => expect(screen.getByText("vault.empty")).toBeInTheDocument());
    expect(screen.getByRole("status", { name: "" })).toBeInTheDocument();
  });

  it("navigates to an item's own Connections page by its real id, without loading relations first", async () => {
    facetsMock.mockResolvedValue({ data: { item_types: [], tickers: [] } });
    listMock.mockResolvedValueOnce({ data: { items: [item({ id: "item-real-id" })], total: 1, limit: 20, offset: 0 } });
    render(<VaultPage />);
    await waitFor(() => expect(screen.getByText("Nota de ejemplo")).toBeInTheDocument());

    await userEvent.click(screen.getByText("vault.connections.title"));
    expect(pushMock).toHaveBeenCalledWith("/vault/connections/library_item/item-real-id");
    expect(listByItemMock).not.toHaveBeenCalled();
  });
});
