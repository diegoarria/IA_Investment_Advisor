// Nuvos Vault — Fase D.2 moved the full library_items CRUD screen from
// /vault to /vault/guardados (see app/vault/guardados/page.tsx and
// app/vault/page.tsx's own header comments). This is the one place that
// deep-links into it with a ?ticker= filter from outside Vault
// (Portfolio/Radar) — this test guards that the link was updated to match,
// so the move didn't silently break an existing, working link.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => (options ? `${key} ${Object.values(options).join(" ")}` : key) }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: pushMock }) }));
vi.mock("@/lib/api", () => ({
  libraryApi: { list: vi.fn().mockResolvedValue({ data: { total: 2, items: [{ id: "i1", title: "Nota AAPL" }] } }) },
  researchEngineApi: { getThesisHistory: vi.fn().mockResolvedValue({ data: { versions: [] } }) },
}));

import VaultRelatedPanel from "./VaultRelatedPanel";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("VaultRelatedPanel", () => {
  it("deep-links into /vault/guardados (not the old /vault) with the ticker filter", async () => {
    render(<VaultRelatedPanel ticker="AAPL" />);
    await waitFor(() => expect(screen.getByText("vault.relatedPanel.viewAll")).toBeInTheDocument());
    await userEvent.click(screen.getByText("vault.relatedPanel.viewAll"));
    expect(pushMock).toHaveBeenCalledWith("/vault/guardados?ticker=AAPL");
  });
});
