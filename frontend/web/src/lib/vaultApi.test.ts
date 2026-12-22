// Nuvos Vault, Fase D.1 — vaultApi. Confirms the 5 methods build the
// exact requests the Fase C/C.1 backend contract expects (path, params),
// and that a rejected request (401/other) surfaces to the caller the
// same way every other *Api object in this file already relies on —
// axios's own interceptor (registered once at module load, mocked here
// as a no-op) handles 401-refresh/forced-logout centrally; vaultApi adds
// no bespoke auth handling of its own, which this file also confirms by
// NOT finding any here.
//
// Every mocked return/implementation below uses the "Once" variants
// deliberately (mockResolvedValueOnce/mockImplementationOnce), not the
// persistent ones — a persistent mockResolvedValue/mockImplementation
// set in one test and overridden by another in the same shared mock was
// found, empirically, to trip this project's vitest/jsdom setup into
// reporting a spurious unhandled-rejection test failure even when the
// later rejection IS correctly caught (reproduced in isolation with a
// minimal repro file outside this change). The "Once" variants don't
// exhibit this. This is a test-authoring constraint for this mock, not a
// vaultApi behavior change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("axios", () => ({
  default: {
    create: () => ({
      get: mocks.get,
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    }),
  },
}));

import { vaultApi } from "./api";

beforeEach(() => mocks.get.mockReset());
afterEach(() => vi.clearAllMocks());

describe("vaultApi — request construction matches the Fase C/C.1 contract", () => {
  it("getOverview hits /api/vault/overview with no params", async () => {
    mocks.get.mockResolvedValueOnce({ data: { complete: true, degraded_sources: [] } });
    await vaultApi.getOverview();
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/overview");
  });

  it("getTimeline passes limit/before/ticker/event_type/entity_type through as params", async () => {
    mocks.get.mockResolvedValueOnce({ data: { events: [], next_cursor: null } });
    await vaultApi.getTimeline({ limit: 20, before: "2026-01-01T00:00:00Z|abc", ticker: "aapl", event_type: "thesis_created", entity_type: "thesis_version" });
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/timeline", {
      params: { limit: 20, before: "2026-01-01T00:00:00Z|abc", ticker: "aapl", event_type: "thesis_created", entity_type: "thesis_version" },
    });
  });

  it("getTimeline defaults to an empty params object when called with nothing", async () => {
    mocks.get.mockResolvedValueOnce({ data: { events: [], next_cursor: null } });
    await vaultApi.getTimeline();
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/timeline", { params: {} });
  });

  it("getResearchOverview omits `ticker` entirely — list mode", async () => {
    mocks.get.mockResolvedValueOnce({ data: { theses: [] } });
    await vaultApi.getResearchOverview(5);
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/research", { params: { limit: 5 } });
  });

  it("getResearchDetail sends `ticker`, not `limit` — detail mode", async () => {
    mocks.get.mockResolvedValueOnce({
      data: { ticker: "AAPL", my_thesis: null, thesis_history: [], thesis_history_total: 0, nuvos_draft: null, valuation: null, saved_documents: [] },
    });
    await vaultApi.getResearchDetail("aapl");
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/research", { params: { ticker: "aapl" } });
  });

  it("getDecisions passes limit/before through", async () => {
    mocks.get.mockResolvedValueOnce({ data: { decisions: [], next_cursor: null } });
    await vaultApi.getDecisions({ limit: 50, before: "2026-01-01T00:00:00Z|xyz" });
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/decisions", { params: { limit: 50, before: "2026-01-01T00:00:00Z|xyz" } });
  });

  it("getConnections sends entity_type/entity_id as query params, matching the backend's allowlist shape", async () => {
    mocks.get.mockResolvedValueOnce({ data: { entity_type: "library_item", entity_id: "id-1", entity: null, links: [] } });
    await vaultApi.getConnections("library_item", "id-1");
    expect(mocks.get).toHaveBeenCalledWith("/api/vault/connections", { params: { entity_type: "library_item", entity_id: "id-1" } });
  });
});

describe("vaultApi — error propagation (no bespoke auth handling)", () => {
  it("a rejected request propagates the rejection to the caller untouched", async () => {
    const err = Object.assign(new Error("Request failed"), { response: { status: 401 } });
    mocks.get.mockImplementationOnce(() => Promise.reject(err));
    const caught = await vaultApi.getOverview().catch((e: unknown) => e);
    expect(caught).toBe(err);
  });

  it("a 500 propagates the same way as a 401 — vaultApi does not special-case any status", async () => {
    const err = Object.assign(new Error("Server error"), { response: { status: 500 } });
    mocks.get.mockImplementationOnce(() => Promise.reject(err));
    const caught = await vaultApi.getTimeline().catch((e: unknown) => e);
    expect(caught).toBe(err);
  });
});
