import { getCachedEditorial, setCachedEditorial, clearCachedEditorial, getInFlightEditorial, setInFlightEditorial } from "./radarEditorialCache";
import type { RadarEditorialState } from "./radarEditorialState";

const readyState: RadarEditorialState = { kind: "ready", editorial: null, leadership: null, industry: null };

describe("radarEditorialCache", () => {
  afterEach(() => {
    clearCachedEditorial("AAPL");
    clearCachedEditorial("MSFT");
  });

  it("returns null for a ticker never cached", () => {
    expect(getCachedEditorial("AAPL")).toBeNull();
  });

  it("returns what was set for the same ticker", () => {
    setCachedEditorial("AAPL", readyState);
    expect(getCachedEditorial("AAPL")).toEqual(readyState);
  });

  it("keys by ticker case-insensitively", () => {
    setCachedEditorial("AAPL", readyState);
    expect(getCachedEditorial("aapl")).not.toBeNull();
  });

  it("keeps different tickers independent", () => {
    setCachedEditorial("AAPL", readyState);
    expect(getCachedEditorial("MSFT")).toBeNull();
  });

  it("never caches an unavailable state — only ready", () => {
    setCachedEditorial("AAPL", { kind: "unavailable" });
    expect(getCachedEditorial("AAPL")).toBeNull();
  });

  it("clearCachedEditorial removes the cached entry", () => {
    setCachedEditorial("AAPL", readyState);
    clearCachedEditorial("AAPL");
    expect(getCachedEditorial("AAPL")).toBeNull();
  });

  it("expires after the TTL window", () => {
    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      setCachedEditorial("AAPL", readyState);
      now += 3 * 60 * 1000 + 1;
      expect(getCachedEditorial("AAPL")).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });
});

// Escenario 11 del plan de pruebas P0 (2026-12-14): la caché editorial
// sigue siendo deliberadamente compartida — qualitative-content no
// depende del usuario (confirmado en el backend: GET /api/qualitative-
// content/{ticker} no toma user_id), así que su in-flight dedup NUNCA
// se escapa por identidad, a diferencia de radarDiagnosticCache.
describe("radarEditorialCache — in-flight de-duplication (compartida, sin aislamiento)", () => {
  afterEach(() => {
    clearCachedEditorial("AAPL");
  });

  it("returns null when no request is in flight", () => {
    expect(getInFlightEditorial("AAPL")).toBeNull();
  });

  it("shares the same in-flight promise across any concurrent caller, by design", () => {
    const promise = Promise.resolve(readyState);
    setInFlightEditorial("AAPL", promise);
    expect(getInFlightEditorial("AAPL")).toBe(promise);
  });

  it("clears itself once the promise settles, success or failure", async () => {
    const ok = Promise.resolve(readyState);
    setInFlightEditorial("AAPL", ok);
    await ok;
    await Promise.resolve();
    expect(getInFlightEditorial("AAPL")).toBeNull();
  });
});
