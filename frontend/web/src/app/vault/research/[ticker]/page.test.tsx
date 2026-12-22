// Nuvos Vault — Fase D.4. Research detail. Covers: loading, ErrorState
// with retry, personal-vs-global separation ("Mi tesis" never shows
// nuvos_draft/valuation content and vice versa), a company without a
// personal thesis (empty + create CTA, while the global draft/valuation
// stay independently visible), version history present vs. absent, and
// navigation to Guardados/Decisions.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const getResearchDetailMock = vi.fn();
const paramsMock = vi.fn(() => ({ ticker: "AAPL" }));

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
  vaultApi: { getResearchDetail: (...args: unknown[]) => getResearchDetailMock(...args) },
}));

import VaultResearchDetailPage from "./page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

function thesis(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "th-1", user_id: "u1", ticker: "AAPL", version: 2, parent_thesis_id: "th-0",
    forked_from_draft_id: null, thesis_summary: "Mi tesis personal sobre AAPL.",
    strengths: [], critical_variables: [], key_risks: [], invalidation_events: [],
    is_current: true, created_at: "2026-01-01T00:00:00Z", edited_at: "2026-02-01T00:00:00Z",
    ...overrides,
  };
}

function detail(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    ticker: "AAPL",
    my_thesis: thesis(),
    thesis_history: [thesis()],
    thesis_history_total: 1,
    nuvos_draft: null,
    valuation: null,
    saved_documents: [],
    ...overrides,
  };
}

describe("Vault Research detail", () => {
  it("shows a loading indicator before the first response resolves", () => {
    getResearchDetailMock.mockReturnValue(new Promise(() => {}));
    render(<VaultResearchDetailPage />);
    expect(screen.getByText("vault.research.detail.loading")).toBeInTheDocument();
  });

  it("shows ErrorState with retry on failure", async () => {
    getResearchDetailMock.mockRejectedValueOnce(new Error("network"));
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());

    getResearchDetailMock.mockResolvedValueOnce({ data: detail() });
    await userEvent.click(screen.getByText("Reintentar"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("never confuses the personal thesis with Nuvos's global draft", async () => {
    getResearchDetailMock.mockResolvedValueOnce({
      data: detail({
        my_thesis: thesis({ thesis_summary: "MI tesis propia." }),
        nuvos_draft: {
          id: "draft-1", ticker: "AAPL", generated_at: "2026-01-10T00:00:00Z",
          based_on_snapshot_id: null, thesis_summary: "Borrador GLOBAL de Nuvos.",
          strengths: [], critical_variables: [], key_risks: [], invalidation_events: [],
          confidence: "medium",
        },
      }),
    });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText("MI tesis propia.")).toBeInTheDocument());
    expect(screen.getByText("Borrador GLOBAL de Nuvos.")).toBeInTheDocument();
    // Both render, from clearly separate keys — neither replaces the other.
    expect(screen.getByText("vault.research.detail.myThesis.title")).toBeInTheDocument();
    expect(screen.getByText("vault.research.detail.nuvos.title")).toBeInTheDocument();
  });

  it("shows the empty+create-CTA state for a company without a personal thesis, without hiding an available global valuation", async () => {
    getResearchDetailMock.mockResolvedValueOnce({
      data: detail({
        my_thesis: null,
        thesis_history: [],
        thesis_history_total: 0,
        valuation: {
          id: "val-1", ticker: "AAPL", intrinsic_value_usd: 150, currency: "USD",
          methodology: "dual_track", model_version: "v1", financial_report_period: null,
          computed_at: "2026-01-15T00:00:00Z", assumptions: null, validation_status: "valid",
          error_detail: null, is_current: true, created_at: "2026-01-15T00:00:00Z",
        },
      }),
    });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText(/myThesis.empty/)).toBeInTheDocument());
    expect(screen.getByText("vault.research.detail.myThesis.createCta")).toBeInTheDocument();
    // The global valuation stays visible even with no personal thesis.
    expect(screen.getByText("$150 USD")).toBeInTheDocument();
  });

  it("navigates to the thesis-authoring flow when the create-thesis CTA is clicked", async () => {
    getResearchDetailMock.mockResolvedValueOnce({ data: detail({ my_thesis: null, thesis_history: [], thesis_history_total: 0 }) });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText("vault.research.detail.myThesis.createCta")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.research.detail.myThesis.createCta"));
    expect(pushMock).toHaveBeenCalledWith("/subvaluadas/radar/AAPL/construir-tesis");
  });

  it("shows older versions (excluding the current one) only when history exists, behind a toggle", async () => {
    getResearchDetailMock.mockResolvedValueOnce({
      data: detail({
        my_thesis: thesis({ id: "th-current", version: 3, thesis_summary: "Versión actual." }),
        thesis_history: [
          thesis({ id: "th-current", version: 3, thesis_summary: "Versión actual." }),
          thesis({ id: "th-old", version: 2, thesis_summary: "Versión anterior." }),
        ],
        thesis_history_total: 2,
      }),
    });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText("Versión actual.")).toBeInTheDocument());
    expect(screen.queryByText("Versión anterior.")).not.toBeInTheDocument();

    await userEvent.click(screen.getByText("vault.research.detail.myThesis.history"));
    await waitFor(() => expect(screen.getByText("Versión anterior.")).toBeInTheDocument());
  });

  it("renders no history toggle when thesis_history has only the current version", async () => {
    getResearchDetailMock.mockResolvedValueOnce({ data: detail() });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText("Mi tesis personal sobre AAPL.")).toBeInTheDocument());
    expect(screen.queryByText("vault.research.detail.myThesis.history")).not.toBeInTheDocument();
  });

  it("navigates to Decisions and to the Guardados CRUD with the ticker preset", async () => {
    getResearchDetailMock.mockResolvedValueOnce({ data: detail() });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText("vault.research.detail.decisionsLink")).toBeInTheDocument());

    await userEvent.click(screen.getByText("vault.research.detail.decisionsLink"));
    expect(pushMock).toHaveBeenCalledWith("/vault/decisions");

    await userEvent.click(screen.getByText("vault.research.detail.saved.manage"));
    expect(pushMock).toHaveBeenCalledWith("/vault/guardados?ticker=AAPL");
  });

  it("navigates to the current thesis version's own Connections page using its real id", async () => {
    getResearchDetailMock.mockResolvedValueOnce({ data: detail({ my_thesis: thesis({ id: "th-real-id" }) }) });
    render(<VaultResearchDetailPage />);
    await waitFor(() => expect(screen.getByText("vault.research.detail.myThesis.viewConnections")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.research.detail.myThesis.viewConnections"));
    expect(pushMock).toHaveBeenCalledWith("/vault/connections/thesis_version/th-real-id");
  });
});
