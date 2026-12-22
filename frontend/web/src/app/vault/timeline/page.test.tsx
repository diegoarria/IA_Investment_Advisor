// Nuvos Vault — Fase D.3. Covers: loading, EmptyState (filtered vs.
// unfiltered copy) vs. ErrorState with retry (never confused), day
// grouping (Hoy/Ayer/older date), the connectable-vs-not gating for the
// "Ver relaciones" affordance (financial_goal_created and watchlist_*
// events must NEVER show it — their entity_type doesn't match
// vault_connections_service's ALLOWED_ENTITY_TYPES), the filter-changes-
// reset-the-list contract (reload(), not append), and Cargar más
// accumulating without duplicates.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const getTimelineMock = vi.fn();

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
  vaultApi: { getTimeline: (...args: unknown[]) => getTimelineMock(...args) },
}));

import VaultTimelinePage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function ev(overrides: Partial<Record<string, unknown>>) {
  return {
    id: "ev-default", user_id: "u1", event_type: "vault_item_saved", title: "Evento",
    description: null, source_module: "library", entity_type: null, entity_id: null,
    ticker: null, metadata: {}, occurred_at: new Date().toISOString(),
    created_at: new Date().toISOString(), dedup_key: null,
    ...overrides,
  };
}

describe("Vault Timeline", () => {
  it("shows a loading indicator before the first response resolves", () => {
    getTimelineMock.mockReturnValue(new Promise(() => {}));
    render(<VaultTimelinePage />);
    expect(screen.getByText("vault.timeline.loading")).toBeInTheDocument();
  });

  it("shows the unfiltered empty copy when there are no events and no filters", async () => {
    getTimelineMock.mockResolvedValueOnce({ data: { events: [], next_cursor: null } });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("vault.timeline.emptyUnfiltered")).toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows ErrorState with retry on a first-load failure, distinct from an empty list", async () => {
    getTimelineMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText("vault.timeline.emptyUnfiltered")).not.toBeInTheDocument();

    getTimelineMock.mockResolvedValueOnce({ data: { events: [ev({ id: "e1" })], next_cursor: null } });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("groups events under Hoy/Ayer and an older formatted date", async () => {
    const today = new Date();
    const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
    const older = new Date("2026-01-05T12:00:00Z");
    getTimelineMock.mockResolvedValueOnce({
      data: {
        events: [
          ev({ id: "e-today", title: "De hoy", occurred_at: today.toISOString() }),
          ev({ id: "e-yesterday", title: "De ayer", occurred_at: yesterday.toISOString() }),
          ev({ id: "e-older", title: "Más viejo", occurred_at: older.toISOString() }),
        ],
        next_cursor: null,
      },
    });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("De hoy")).toBeInTheDocument());
    // The i18n mock echoes keys verbatim (no real translation table), so
    // day-group headers render as their raw i18n keys here — only the
    // grouping/order itself is under test, not the real Spanish copy.
    expect(screen.getByText("vault.timeline.today")).toBeInTheDocument();
    expect(screen.getByText("vault.timeline.yesterday")).toBeInTheDocument();
    expect(screen.getByText("De ayer")).toBeInTheDocument();
    expect(screen.getByText("Más viejo")).toBeInTheDocument();
    // The older-than-yesterday group falls back to a REAL
    // toLocaleDateString call (not through t()), so this one genuinely
    // exercises the real Spanish date formatting.
    expect(screen.getByText("5 de enero de 2026")).toBeInTheDocument();
  });

  it("only shows 'Ver relaciones' for events whose entity_type is Connections-compatible", async () => {
    getTimelineMock.mockResolvedValueOnce({
      data: {
        events: [
          ev({ id: "e-goal", event_type: "financial_goal_created", title: "Meta creada", entity_type: "financial_goal", entity_id: "g1" }),
          ev({ id: "e-watch", event_type: "watchlist_added", title: "Watchlist", entity_type: "investment_graph_event", entity_id: "w1" }),
          ev({ id: "e-item", event_type: "vault_item_saved", title: "Guardado", entity_type: "library_item", entity_id: "i1" }),
        ],
        next_cursor: null,
      },
    });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("Guardado")).toBeInTheDocument());
    // Exactly one event (library_item) is connectable — financial_goal and
    // investment_graph_event entity_types don't match the backend's
    // ALLOWED_ENTITY_TYPES and must never show the affordance.
    expect(screen.getAllByText("vault.timeline.connections.toggle")).toHaveLength(1);
  });

  it("resets the list and cursor (not appending) when a filter chip changes", async () => {
    getTimelineMock.mockResolvedValueOnce({ data: { events: [ev({ id: "e-all", title: "Sin filtro" })], next_cursor: null } });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("Sin filtro")).toBeInTheDocument());

    getTimelineMock.mockResolvedValueOnce({ data: { events: [ev({ id: "e-filtered", title: "Con filtro" })], next_cursor: null } });
    // The i18n mock echoes keys verbatim with no translation table, so
    // eventTypeLabel's "missing translation" fallback (raw event_type
    // string) is what actually renders here — not the real Spanish copy.
    await userEvent.click(screen.getByText("thesis_created"));

    await waitFor(() => expect(screen.getByText("Con filtro")).toBeInTheDocument());
    expect(screen.queryByText("Sin filtro")).not.toBeInTheDocument();
    expect(getTimelineMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ event_type: "thesis_created", before: undefined }),
    );
  });

  it("accumulates pages on 'Cargar más' without duplicating an overlapping item", async () => {
    getTimelineMock.mockResolvedValueOnce({
      data: { events: [ev({ id: "e1", title: "Primero" })], next_cursor: "cursor-1" },
    });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("Primero")).toBeInTheDocument());

    getTimelineMock.mockResolvedValueOnce({
      data: { events: [ev({ id: "e1", title: "Primero" }), ev({ id: "e2", title: "Segundo" })], next_cursor: null },
    });
    await userEvent.click(screen.getByText("vault.timeline.loadMore"));
    await waitFor(() => expect(screen.getByText("Segundo")).toBeInTheDocument());
    expect(screen.getAllByText("Primero")).toHaveLength(1);
    expect(screen.queryByText("vault.timeline.loadMore")).not.toBeInTheDocument();
  });

  it("shows a Research cross-nav link only for thesis events with a real ticker, never a fabricated one", async () => {
    getTimelineMock.mockResolvedValueOnce({
      data: {
        events: [
          ev({ id: "e-thesis", event_type: "thesis_created", title: "Tesis creada", ticker: "AAPL" }),
          ev({ id: "e-thesis-no-ticker", event_type: "thesis_reviewed", title: "Tesis revisada sin ticker", ticker: null }),
          ev({ id: "e-saved", event_type: "vault_item_saved", title: "Guardado", ticker: "MSFT" }),
        ],
        next_cursor: null,
      },
    });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("Tesis creada")).toBeInTheDocument());
    expect(screen.getAllByText("vault.timeline.crossNav.research")).toHaveLength(1);

    await userEvent.click(screen.getByText("vault.timeline.crossNav.research"));
    expect(pushMock).toHaveBeenCalledWith("/vault/research/AAPL");
  });

  it("shows a Decisions cross-nav link for an investment_decision_logged event with a ticker", async () => {
    getTimelineMock.mockResolvedValueOnce({
      data: { events: [ev({ id: "e-decision", event_type: "investment_decision_logged", title: "Decisión", ticker: "TSLA" })], next_cursor: null },
    });
    render(<VaultTimelinePage />);
    await waitFor(() => expect(screen.getByText("Decisión")).toBeInTheDocument());

    await userEvent.click(screen.getByText("vault.timeline.crossNav.decisions"));
    expect(pushMock).toHaveBeenCalledWith("/vault/decisions");
  });
});
