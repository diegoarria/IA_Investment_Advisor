import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/loadLocalContent", () => ({
  loadLocalContent: vi.fn(async (ticker: string, category: string) => ({ ticker, category, fake: true })),
}));

import { GET } from "./route";
import { loadLocalContent } from "@/lib/loadLocalContent";

function makeRequest(url: string, init?: { cookie?: string; authorization?: string }) {
  const headers = new Headers();
  if (init?.cookie) headers.set("cookie", init.cookie);
  if (init?.authorization) headers.set("authorization", init.authorization);
  return new NextRequest(url, { headers });
}

describe("GET /api/radar-preview-content", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("returns 400 for a missing/invalid category, before any auth check", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=MSFT&category=not-real");
    const res = await GET(req);
    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(loadLocalContent).not.toHaveBeenCalled();
  });

  it("returns 400 for a missing ticker", async () => {
    const req = makeRequest("http://localhost/api/radar-preview-content?category=business");
    const res = await GET(req);
    expect(res.status).toBe(400);
  });

  it("returns 401 (anonymous visitor, no cookie and no Authorization header) without ever calling the backend", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=MSFT&category=leadership");
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(loadLocalContent).not.toHaveBeenCalled();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns 401 when the backend itself rejects the token (expired/invalid session)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=MSFT&category=leadership", {
      cookie: "access_token=some-expired-token",
    });
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(loadLocalContent).not.toHaveBeenCalled();
  });

  it("returns 403 (authenticated, but not on the admin allowlist) and never serves the fixture", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 403 })));
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=MSFT&category=leadership", {
      cookie: "access_token=some-real-non-admin-token",
    });
    const res = await GET(req);
    expect(res.status).toBe(403);
    expect(loadLocalContent).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.detail).toBe("No autorizado");
  });

  it("returns 503 (not a hard deny) when the backend admin check itself is unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=MSFT&category=leadership", {
      cookie: "access_token=some-token",
    });
    const res = await GET(req);
    expect(res.status).toBe(503);
    expect(loadLocalContent).not.toHaveBeenCalled();
  });

  it("serves the fixture (200) only once the backend confirms admin (200 from admin-latest)", async () => {
    const fetchSpy = vi.fn(async (url: string) => {
      expect(url).toContain("/api/qualitative-content/MSFT/admin-latest");
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=msft&category=leadership", {
      cookie: "access_token=real-admin-token",
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(loadLocalContent).toHaveBeenCalledWith("MSFT", "leadership");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = await res.json();
    expect(body).toEqual({ ticker: "MSFT", category: "leadership", fake: true });
  });

  it("forwards a Bearer Authorization header (mobile-style auth) instead of the cookie when present", async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer real-admin-token");
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=BRK-B&category=business", {
      authorization: "Bearer real-admin-token",
    });
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(loadLocalContent).toHaveBeenCalledWith("BRK-B", "business");
  });

  it("never caches a private response, even on success", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 200 })));
    const req = makeRequest("http://localhost/api/radar-preview-content?ticker=MSFT&category=industry", {
      cookie: "access_token=real-admin-token",
    });
    const res = await GET(req);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
