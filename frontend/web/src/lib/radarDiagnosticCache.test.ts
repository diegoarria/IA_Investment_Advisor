import { describe, expect, it, vi, afterEach } from "vitest";
import {
  getCachedCompanyDiagnostic,
  setCachedCompanyDiagnostic,
  clearCachedCompanyDiagnostic,
  clearAllCachedCompanyDiagnostics,
  getInFlightCompanyDiagnostic,
  setInFlightCompanyDiagnostic,
  currentGeneration,
  isGenerationCurrent,
  commitCompanyDiagnosticIfCurrent,
} from "./radarDiagnosticCache";
import type { CompanyDiagnosticData } from "./types/companyDiagnostic";

const fakeData = (ticker: string) => ({ ticker } as CompanyDiagnosticData);

// Fase 13 P0 (seguridad multiusuario, 2026-12-14): company-diagnostic
// varies by user/guest AND tier (locked/AI-narrative fields) — these
// tests cover exactly the cross-contamination scenarios the audit
// required.
describe("radarDiagnosticCache — P0 multiusuario", () => {
  afterEach(() => {
    clearAllCachedCompanyDiagnostics();
  });

  it("returns null for a ticker never cached", () => {
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
  });

  it("returns what was set for the same identity+tier+ticker+lang", () => {
    const data = fakeData("AAPL");
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", data);
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toEqual(data);
  });

  it("keys by ticker case-insensitively", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
    expect(getCachedCompanyDiagnostic("user:u1", "free", "aapl", "es")).not.toBeNull();
  });

  // Escenario 1+2 del plan de pruebas P0: Usuario A Free (locked) y
  // Usuario B Premium abren el MISMO ticker en el MISMO navegador — B
  // nunca debe recibir la respuesta cacheada de A.
  it("never shares a cached response between two different logged-in users for the same ticker", () => {
    const lockedFreeResponse = { ...fakeData("AAPL"), locked: true } as unknown as CompanyDiagnosticData;
    setCachedCompanyDiagnostic("user:free-user-a", "free", "AAPL", "es", lockedFreeResponse);
    expect(getCachedCompanyDiagnostic("user:premium-user-b", "premium", "AAPL", "es")).toBeNull();
  });

  it("never shares a cached response between a guest and a logged-in user", () => {
    setCachedCompanyDiagnostic("guest:g1", "free", "AAPL", "es", fakeData("AAPL"));
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
  });

  it("never shares a cached response between two different guests", () => {
    setCachedCompanyDiagnostic("guest:g1", "free", "AAPL", "es", fakeData("AAPL"));
    expect(getCachedCompanyDiagnostic("guest:g2", "free", "AAPL", "es")).toBeNull();
  });

  // Ronda 2: el tier es ahora parte de la clave — un cambio de tier
  // para el MISMO usuario produce una clave distinta por construcción,
  // sin depender únicamente de que la invalidación por cambio de tier
  // se haya ejecutado correctamente.
  it("never shares a cached response between the same user's two different tiers", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
    expect(getCachedCompanyDiagnostic("user:u1", "premium", "AAPL", "es")).toBeNull();
  });

  it("keeps different langs for the same identity+tier+ticker independent", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "en")).toBeNull();
  });

  it("keeps different tickers independent", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
    expect(getCachedCompanyDiagnostic("user:u1", "free", "MSFT", "es")).toBeNull();
  });

  it("clearCachedCompanyDiagnostic removes only the matching identity+tier+ticker+lang entry", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "en", fakeData("AAPL"));
    clearCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es");
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "en")).not.toBeNull();
  });

  it("clearAllCachedCompanyDiagnostics wipes every identity, not just one", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
    setCachedCompanyDiagnostic("guest:g1", "free", "MSFT", "es", fakeData("MSFT"));
    clearAllCachedCompanyDiagnostics();
    expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
    expect(getCachedCompanyDiagnostic("guest:g1", "free", "MSFT", "es")).toBeNull();
  });

  // Escenario 10: GOOG y GOOGL mantienen claves independientes.
  it("GOOG and GOOGL never share a cache entry, even for the same user", () => {
    setCachedCompanyDiagnostic("user:u1", "free", "GOOGL", "es", fakeData("GOOGL"));
    expect(getCachedCompanyDiagnostic("user:u1", "free", "GOOG", "es")).toBeNull();
  });

  it("expires after the TTL window", () => {
    const spy = vi.spyOn(Date, "now");
    try {
      let now = 1_000_000;
      spy.mockImplementation(() => now);
      setCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es", fakeData("AAPL"));
      now += 3 * 60 * 1000 + 1;
      expect(getCachedCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

describe("radarDiagnosticCache — in-flight de-duplication", () => {
  afterEach(() => {
    clearAllCachedCompanyDiagnostics();
  });

  it("returns null when no request is in flight", () => {
    expect(getInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
  });

  // Escenario 7: dos componentes del MISMO usuario piden el mismo
  // ticker simultáneamente — deben compartir la misma promesa.
  it("shares the same in-flight promise for the same identity+tier+ticker+lang", () => {
    const promise = Promise.resolve(fakeData("AAPL"));
    setInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es", promise);
    expect(getInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBe(promise);
  });

  // Escenario 6: dos usuarios DISTINTOS piden el mismo ticker
  // simultáneamente — nunca deben compartir la misma petición.
  it("never shares an in-flight promise between two different users", () => {
    const promiseA = Promise.resolve(fakeData("AAPL"));
    setInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es", promiseA);
    expect(getInFlightCompanyDiagnostic("user:u2", "free", "AAPL", "es")).toBeNull();
  });

  it("never shares an in-flight promise between a guest and a logged-in user", () => {
    const promiseA = Promise.resolve(fakeData("AAPL"));
    setInFlightCompanyDiagnostic("guest:g1", "free", "AAPL", "es", promiseA);
    expect(getInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
  });

  it("clears itself once the promise settles", async () => {
    const promise = Promise.resolve(fakeData("AAPL"));
    setInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es", promise);
    await promise;
    await Promise.resolve();
    expect(getInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
  });

  it("clearAllCachedCompanyDiagnostics also clears in-flight entries", () => {
    setInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es", Promise.resolve(fakeData("AAPL")));
    clearAllCachedCompanyDiagnostics();
    expect(getInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBeNull();
  });

  // Requisito explícito de la ronda 2 de auditoría: una petición VIEJA
  // que se resuelve tarde nunca debe borrar la entrada in-flight de una
  // petición NUEVA que ya ocupa la misma clave.
  it("an old request's cleanup never deletes a newer in-flight entry under the same key", async () => {
    let resolveOld!: (v: CompanyDiagnosticData | null) => void;
    const oldPromise = new Promise<CompanyDiagnosticData | null>((res) => { resolveOld = res; });
    setInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es", oldPromise);

    let resolveNew!: (v: CompanyDiagnosticData | null) => void;
    const newPromise = new Promise<CompanyDiagnosticData | null>((res) => { resolveNew = res; });
    setInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es", newPromise);

    resolveOld(fakeData("AAPL"));
    await oldPromise;
    await Promise.resolve();

    // Escenario obligatorio: "una petición nueva del mismo usuario
    // puede crear y conservar correctamente su propia entrada
    // in-flight" — must still be there, untouched by the older
    // request's own cleanup.
    expect(getInFlightCompanyDiagnostic("user:u1", "free", "AAPL", "es")).toBe(newPromise);

    resolveNew(fakeData("AAPL"));
    await newPromise;
  });
});

describe("radarDiagnosticCache — generación y protección contra respuestas obsoletas", () => {
  afterEach(() => {
    clearAllCachedCompanyDiagnostics();
  });

  it("isGenerationCurrent is true right after capture, before any invalidation", () => {
    const myGen = currentGeneration();
    expect(isGenerationCurrent(myGen)).toBe(true);
  });

  it("clearAllCachedCompanyDiagnostics advances the generation", () => {
    const before = currentGeneration();
    clearAllCachedCompanyDiagnostics();
    expect(currentGeneration()).toBeGreaterThan(before);
  });

  // Escenario obligatorio: "usuario A inicia una petición y cierra
  // sesión; usuario B inicia sesión" — reproducido con la secuencia
  // REAL que cada página de fase ejecuta: capturar la generación,
  // simular la invalidación completa de logout+login a mitad de vuelo,
  // y solo entonces intentar comprometer el resultado.
  it("a request that started before logout+login can never write its result after the fact", () => {
    const myGen = currentGeneration(); // captured when user A's request started
    clearAllCachedCompanyDiagnostics(); // user A logs out (bump #1, store.ts's clearAuth)
    clearAllCachedCompanyDiagnostics(); // user B logs in (bump #2, store.ts's setAuth)
    const staleResult = fakeData("AAPL");
    const wrote = commitCompanyDiagnosticIfCurrent(myGen, "user:a", "free", "AAPL", "es", staleResult);
    expect(wrote).toBe(false);
    expect(getCachedCompanyDiagnostic("user:a", "free", "AAPL", "es")).toBeNull();
    expect(getCachedCompanyDiagnostic("user:b", "free", "AAPL", "es")).toBeNull();
  });

  // Escenario obligatorio: cambio Free → Premium con petición pendiente.
  it("a request started while Free is discarded if the user upgrades to Premium before it resolves", () => {
    const myGen = currentGeneration();
    clearAllCachedCompanyDiagnostics(); // store.ts's fetchStatus tier-change hook
    const staleFreeResult = { ...fakeData("AAPL"), locked: true } as unknown as CompanyDiagnosticData;
    const wrote = commitCompanyDiagnosticIfCurrent(myGen, "user:a", "free", "AAPL", "es", staleFreeResult);
    expect(wrote).toBe(false);
    expect(getCachedCompanyDiagnostic("user:a", "premium", "AAPL", "es")).toBeNull();
  });

  // Escenario obligatorio: cambio Premium → Free con petición pendiente.
  it("a request started while Premium is discarded if the user downgrades to Free before it resolves", () => {
    const myGen = currentGeneration();
    clearAllCachedCompanyDiagnostics();
    const stalePremiumResult = fakeData("AAPL");
    const wrote = commitCompanyDiagnosticIfCurrent(myGen, "user:a", "premium", "AAPL", "es", stalePremiumResult);
    expect(wrote).toBe(false);
    expect(getCachedCompanyDiagnostic("user:a", "free", "AAPL", "es")).toBeNull();
  });

  // Escenario obligatorio: "quickAnalysis invalida mientras existe un
  // diagnóstico pendiente".
  it("a diagnostic request in flight during a quickAnalysis call never commits its stale locked state", () => {
    const myGen = currentGeneration();
    clearAllCachedCompanyDiagnostics(); // api.ts's quickAnalysis .finally() hook
    const staleLocked = { ...fakeData("AAPL"), locked: true } as unknown as CompanyDiagnosticData;
    expect(commitCompanyDiagnosticIfCurrent(myGen, "user:a", "free", "AAPL", "es", staleLocked)).toBe(false);
    expect(getCachedCompanyDiagnostic("user:a", "free", "AAPL", "es")).toBeNull();
  });

  it("a request that resolves BEFORE any invalidation commits normally", () => {
    const myGen = currentGeneration();
    const result = fakeData("AAPL");
    const wrote = commitCompanyDiagnosticIfCurrent(myGen, "user:a", "free", "AAPL", "es", result);
    expect(wrote).toBe(true);
    expect(getCachedCompanyDiagnostic("user:a", "free", "AAPL", "es")).toEqual(result);
  });

  // Escenario obligatorio: "la respuesta antigua no escribe en caché
  // ni actualiza el estado de la sesión nueva" — tras el commit
  // rechazado, un commit POSTERIOR y legítimo de la sesión nueva sí
  // funciona con normalidad.
  it("after a stale commit is rejected, a fresh commit for the new session still works normally", () => {
    const staleGen = currentGeneration();
    clearAllCachedCompanyDiagnostics();
    expect(commitCompanyDiagnosticIfCurrent(staleGen, "user:a", "free", "AAPL", "es", fakeData("AAPL"))).toBe(false);

    const freshGen = currentGeneration();
    const freshResult = fakeData("AAPL");
    expect(commitCompanyDiagnosticIfCurrent(freshGen, "user:b", "premium", "AAPL", "es", freshResult)).toBe(true);
    expect(getCachedCompanyDiagnostic("user:b", "premium", "AAPL", "es")).toEqual(freshResult);
    expect(getCachedCompanyDiagnostic("user:a", "free", "AAPL", "es")).toBeNull();
  });
});
