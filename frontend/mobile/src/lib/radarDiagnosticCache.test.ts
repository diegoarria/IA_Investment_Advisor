import {
  getCachedDiagnostic,
  setCachedDiagnostic,
  clearCachedDiagnostic,
  clearAllCachedDiagnostics,
  getInFlightDiagnostic,
  setInFlightDiagnostic,
  currentGeneration,
  isGenerationCurrent,
  commitDiagnosticIfCurrent,
} from "./radarDiagnosticCache";
import type { RadarDiagnosticState } from "./radarDiagnosticState";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

const fullState = (ticker: string): RadarDiagnosticState => ({
  kind: "full",
  data: { ticker } as CompanyDiagnosticData,
});

// Fase 13 P0 (seguridad multiusuario, 2026-12-14): company-diagnostic
// varies by user AND tier (locked/AI-narrative fields) — these tests
// cover exactly the cross-contamination scenarios the audit required.
describe("radarDiagnosticCache — P0 multiusuario", () => {
  afterEach(() => {
    clearAllCachedDiagnostics();
  });

  it("returns null for a ticker never cached", () => {
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
  });

  it("returns what was set for the same identity+tier+ticker+lang", () => {
    const state = fullState("AAPL");
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, state);
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toEqual(state);
  });

  it("keys by ticker case-insensitively", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, fullState("AAPL"));
    expect(getCachedDiagnostic("user-a", "free", "aapl")).not.toBeNull();
  });

  // Escenario 1+2 del plan de pruebas: Usuario A Free (locked) y
  // Usuario B Premium abren el MISMO ticker en el MISMO dispositivo —
  // B nunca debe recibir la respuesta cacheada de A.
  it("never shares a cached response between two different users for the same ticker", () => {
    const lockedFreeState: RadarDiagnosticState = {
      kind: "full",
      data: { ticker: "AAPL", locked: true } as unknown as CompanyDiagnosticData,
    };
    setCachedDiagnostic("user-a-free", "free", "AAPL", "es", lockedFreeState);
    expect(getCachedDiagnostic("user-b-premium", "premium", "AAPL", "es")).toBeNull();
  });

  // Ronda 2: el tier es ahora parte de la clave — un cambio de tier
  // para el MISMO usuario produce una clave distinta por construcción,
  // sin depender únicamente de que la invalidación por cambio de tier
  // se haya ejecutado correctamente.
  it("never shares a cached response between the same user's two different tiers", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", "es", fullState("AAPL"));
    expect(getCachedDiagnostic("user-a", "premium", "AAPL", "es")).toBeNull();
  });

  it("keeps different langs for the same identity+tier+ticker independent", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, fullState("AAPL"));
    expect(getCachedDiagnostic("user-a", "free", "AAPL", "es")).toBeNull();
  });

  it("keeps different tickers independent", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, fullState("AAPL"));
    expect(getCachedDiagnostic("user-a", "free", "MSFT")).toBeNull();
  });

  it("never caches a loading/error/auth state — only full/degraded", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, { kind: "loading" });
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, { kind: "network_error", retryable: true });
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, { kind: "session_expired" });
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
  });

  it("caches a degraded state too", () => {
    const degraded: RadarDiagnosticState = {
      kind: "degraded",
      data: { ticker: "AAPL" } as CompanyDiagnosticData,
      reason: "valuation_only",
    };
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, degraded);
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toEqual(degraded);
  });

  it("clearCachedDiagnostic removes only the matching identity+tier+ticker+lang entry", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, fullState("AAPL"));
    setCachedDiagnostic("user-a", "free", "AAPL", "es", fullState("AAPL"));
    clearCachedDiagnostic("user-a", "free", "AAPL");
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
    expect(getCachedDiagnostic("user-a", "free", "AAPL", "es")).not.toBeNull();
  });

  it("clearAllCachedDiagnostics wipes every identity, not just one", () => {
    setCachedDiagnostic("user-a", "free", "AAPL", undefined, fullState("AAPL"));
    setCachedDiagnostic("user-b", "premium", "MSFT", undefined, fullState("MSFT"));
    clearAllCachedDiagnostics();
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
    expect(getCachedDiagnostic("user-b", "premium", "MSFT")).toBeNull();
  });

  // Escenario 10: GOOG y GOOGL mantienen claves independientes.
  it("GOOG and GOOGL never share a cache entry, even for the same user", () => {
    setCachedDiagnostic("user-a", "free", "GOOGL", undefined, fullState("GOOGL"));
    expect(getCachedDiagnostic("user-a", "free", "GOOG")).toBeNull();
  });

  it("expires after the TTL window", () => {
    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      setCachedDiagnostic("user-a", "free", "AAPL", undefined, fullState("AAPL"));
      now += 3 * 60 * 1000 + 1;
      expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
    } finally {
      Date.now = realNow;
    }
  });
});

describe("radarDiagnosticCache — in-flight de-duplication", () => {
  afterEach(() => {
    clearAllCachedDiagnostics();
  });

  it("returns null when no request is in flight", () => {
    expect(getInFlightDiagnostic("user-a", "free", "AAPL", undefined)).toBeNull();
  });

  // Escenario 7: dos componentes del MISMO usuario piden el mismo
  // ticker simultáneamente — deben compartir la misma promesa.
  it("shares the same in-flight promise for the same identity+tier+ticker+lang", () => {
    const promise = Promise.resolve(fullState("AAPL"));
    setInFlightDiagnostic("user-a", "free", "AAPL", "es", promise);
    expect(getInFlightDiagnostic("user-a", "free", "AAPL", "es")).toBe(promise);
  });

  // Escenario 6: dos usuarios DISTINTOS piden el mismo ticker
  // simultáneamente — nunca deben compartir la misma petición.
  it("never shares an in-flight promise between two different users", () => {
    const promiseA = Promise.resolve(fullState("AAPL"));
    setInFlightDiagnostic("user-a", "free", "AAPL", "es", promiseA);
    expect(getInFlightDiagnostic("user-b", "free", "AAPL", "es")).toBeNull();
  });

  it("clears itself once the promise settles successfully", async () => {
    const promise = Promise.resolve(fullState("AAPL"));
    setInFlightDiagnostic("user-a", "free", "AAPL", undefined, promise);
    await promise;
    await Promise.resolve(); // let the .then(cleanup) microtask run
    expect(getInFlightDiagnostic("user-a", "free", "AAPL", undefined)).toBeNull();
  });

  it("clears itself even if the promise settles via rejection — a failure is never treated as still pending", async () => {
    const promise = Promise.reject(new Error("boom"));
    setInFlightDiagnostic("user-a", "free", "AAPL", undefined, promise);
    await promise.catch(() => {});
    await Promise.resolve();
    expect(getInFlightDiagnostic("user-a", "free", "AAPL", undefined)).toBeNull();
  });

  it("clearAllCachedDiagnostics also clears in-flight entries", () => {
    setInFlightDiagnostic("user-a", "free", "AAPL", undefined, Promise.resolve(fullState("AAPL")).catch(() => fullState("AAPL")));
    clearAllCachedDiagnostics();
    expect(getInFlightDiagnostic("user-a", "free", "AAPL", undefined)).toBeNull();
  });

  // Requisito explícito de la ronda 2 de auditoría: una petición VIEJA
  // que se resuelve tarde nunca debe borrar la entrada in-flight de una
  // petición NUEVA que ya ocupa la misma clave.
  it("an old request's cleanup never deletes a newer in-flight entry under the same key", async () => {
    let resolveOld!: (v: RadarDiagnosticState) => void;
    const oldPromise = new Promise<RadarDiagnosticState>((res) => { resolveOld = res; });
    setInFlightDiagnostic("user-a", "free", "AAPL", undefined, oldPromise);

    // A second, newer request for the SAME key overwrites the slot
    // before the old one resolves — this is the real scenario: two
    // mounts for the same ticker, the first one slow, the second one
    // starting its own request because the first was already stale by
    // the time it checked (e.g. after a forced refresh). Still PENDING
    // at this point — settling it immediately would race its own
    // cleanup against the assertion below.
    let resolveNew!: (v: RadarDiagnosticState) => void;
    const newPromise = new Promise<RadarDiagnosticState>((res) => { resolveNew = res; });
    setInFlightDiagnostic("user-a", "free", "AAPL", undefined, newPromise);

    // The OLD request finally resolves and its cleanup runs.
    resolveOld(fullState("AAPL"));
    await oldPromise;
    await Promise.resolve();

    // Escenario obligatorio: "una petición nueva del mismo usuario
    // puede crear y conservar correctamente su propia entrada
    // in-flight" — the newer entry must still be there, untouched by
    // the older request's own cleanup.
    expect(getInFlightDiagnostic("user-a", "free", "AAPL", undefined)).toBe(newPromise);

    resolveNew(fullState("AAPL"));
    await newPromise;
  });
});

describe("radarDiagnosticCache — generación y protección contra respuestas obsoletas", () => {
  afterEach(() => {
    clearAllCachedDiagnostics();
  });

  it("isGenerationCurrent is true right after capture, before any invalidation", () => {
    const myGen = currentGeneration();
    expect(isGenerationCurrent(myGen)).toBe(true);
  });

  it("clearAllCachedDiagnostics advances the generation", () => {
    const before = currentGeneration();
    clearAllCachedDiagnostics();
    expect(currentGeneration()).toBeGreaterThan(before);
  });

  // Escenario obligatorio: "usuario A inicia una petición y cierra
  // sesión; usuario B inicia sesión" — reproducido con la secuencia
  // REAL que useRadarDiagnostic.ts ejecuta: capturar la generación,
  // simular la invalidación completa de logout+login a mitad de vuelo,
  // y solo entonces intentar comprometer el resultado.
  it("a request that started before logout+login can never write its result after the fact", () => {
    const myGen = currentGeneration(); // captured when user A's request started
    // ... user A's request is "in flight" here ...
    clearAllCachedDiagnostics(); // user A logs out (bump #1)
    clearAllCachedDiagnostics(); // user B logs in (bump #2) — same real
                                  // call site (clearAllCachedDiagnostics)
                                  // both login and logout hooks use.
    const staleResult = fullState("AAPL");
    const wrote = commitDiagnosticIfCurrent(myGen, "user-a", "free", "AAPL", undefined, staleResult);
    expect(wrote).toBe(false);
    // And it must never have landed under EITHER identity's slot.
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
    expect(getCachedDiagnostic("user-b", "free", "AAPL")).toBeNull();
  });

  // Escenario obligatorio: cambio Free → Premium con petición pendiente.
  it("a request started while Free is discarded if the user upgrades to Premium before it resolves", () => {
    const myGen = currentGeneration(); // request started as Free
    clearAllCachedDiagnostics(); // tier-change hook fires (subscriptionStore.ts)
    const staleFreeResult: RadarDiagnosticState = {
      kind: "full",
      data: { ticker: "AAPL", locked: true } as unknown as CompanyDiagnosticData,
    };
    const wrote = commitDiagnosticIfCurrent(myGen, "user-a", "free", "AAPL", undefined, staleFreeResult);
    expect(wrote).toBe(false);
    expect(getCachedDiagnostic("user-a", "premium", "AAPL")).toBeNull();
  });

  // Escenario obligatorio: cambio Premium → Free con petición pendiente.
  it("a request started while Premium is discarded if the user downgrades to Free before it resolves", () => {
    const myGen = currentGeneration();
    clearAllCachedDiagnostics();
    const stalePremiumResult = fullState("AAPL");
    const wrote = commitDiagnosticIfCurrent(myGen, "user-a", "premium", "AAPL", undefined, stalePremiumResult);
    expect(wrote).toBe(false);
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
  });

  // Escenario obligatorio: "quickAnalysis invalida mientras existe un
  // diagnóstico pendiente" — misma mecánica: quickAnalysis's api.ts
  // wrapper calls clearAllCachedDiagnostics() on settle (success OR
  // failure), which is exactly what this simulates.
  it("a diagnostic request in flight during a quickAnalysis call never commits its stale locked state", () => {
    const myGen = currentGeneration(); // diagnostic request starts
    // ... quickAnalysis resolves (or fails) concurrently and invalidates ...
    clearAllCachedDiagnostics();
    const staleLocked: RadarDiagnosticState = {
      kind: "full",
      data: { ticker: "AAPL", locked: true } as unknown as CompanyDiagnosticData,
    };
    expect(commitDiagnosticIfCurrent(myGen, "user-a", "free", "AAPL", undefined, staleLocked)).toBe(false);
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
  });

  it("a request that resolves BEFORE any invalidation commits normally", () => {
    const myGen = currentGeneration();
    const result = fullState("AAPL");
    const wrote = commitDiagnosticIfCurrent(myGen, "user-a", "free", "AAPL", undefined, result);
    expect(wrote).toBe(true);
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toEqual(result);
  });

  // Escenario obligatorio: "la respuesta antigua no escribe en caché
  // ni actualiza el estado de la sesión nueva" — confirma que, tras el
  // commit rechazado, un commit POSTERIOR y legítimo de la sesión
  // nueva sí funciona con normalidad (el gen viejo no deja el sistema
  // en un estado roto).
  it("after a stale commit is rejected, a fresh commit for the new session still works normally", () => {
    const staleGen = currentGeneration();
    clearAllCachedDiagnostics(); // session change
    expect(commitDiagnosticIfCurrent(staleGen, "user-a", "free", "AAPL", undefined, fullState("AAPL"))).toBe(false);

    const freshGen = currentGeneration();
    const freshResult = fullState("AAPL");
    expect(commitDiagnosticIfCurrent(freshGen, "user-b", "premium", "AAPL", undefined, freshResult)).toBe(true);
    expect(getCachedDiagnostic("user-b", "premium", "AAPL")).toEqual(freshResult);
    expect(getCachedDiagnostic("user-a", "free", "AAPL")).toBeNull();
  });
});
