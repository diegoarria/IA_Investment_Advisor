import { decideRadarEntry } from "./radarEntryRouting";
import type { RadarCatalogEntry } from "./radarCatalogParse";

const CATALOG: RadarCatalogEntry[] = [
  { ticker: "AAPL", officialName: "Apple", aliases: [], issuerKey: null },
  { ticker: "GOOG", officialName: "Alphabet Inc. (Class C)", aliases: [], issuerKey: "ALPHABET" },
  { ticker: "GOOGL", officialName: "Alphabet Inc. (Class A)", aliases: [], issuerKey: "ALPHABET" },
];

describe("decideRadarEntry", () => {
  it("returns loading while the catalog is still loading, regardless of the ticker param", () => {
    expect(decideRadarEntry({ tickerParam: "AAPL", catalogState: { status: "loading" } })).toEqual({ kind: "loading" });
    expect(decideRadarEntry({ tickerParam: null, catalogState: { status: "loading" } })).toEqual({ kind: "loading" });
  });

  it("returns catalog_error on a catalog fetch failure — NEVER falls back to legacy, with or without a ticker param", () => {
    const error = { status: "error" as const, message: "No se pudo cargar el catálogo." };
    expect(decideRadarEntry({ tickerParam: null, catalogState: error })).toEqual({ kind: "catalog_error", message: error.message });
    expect(decideRadarEntry({ tickerParam: "AAPL", catalogState: error })).toEqual({ kind: "catalog_error", message: error.message });
  });

  it("returns the catalog list when there is no ticker param and the catalog loaded successfully", () => {
    const result = decideRadarEntry({ tickerParam: null, catalogState: { status: "ready", instruments: CATALOG } });
    expect(result).toEqual({ kind: "catalog", instruments: CATALOG });
  });

  it("fail-closed, 2026-12-10: an unexpected EMPTY catalog response is 'catalog_unavailable', never a normal empty browse list, with or without a ticker param", () => {
    expect(decideRadarEntry({ tickerParam: null, catalogState: { status: "empty" } })).toEqual({ kind: "catalog_unavailable" });
    expect(decideRadarEntry({ tickerParam: "AAPL", catalogState: { status: "empty" } })).toEqual({ kind: "catalog_unavailable" });
  });

  it("fail-closed: a 'ready' state that somehow carries zero instruments is ALSO treated as catalog_unavailable (defensive, never relies on that invariant holding elsewhere)", () => {
    const result = decideRadarEntry({ tickerParam: "AAPL", catalogState: { status: "ready", instruments: [] } });
    expect(result).toEqual({ kind: "catalog_unavailable" });
  });

  it("redirects to the new Radar when the ticker param resolves to a published instrument", () => {
    const result = decideRadarEntry({ tickerParam: "AAPL", catalogState: { status: "ready", instruments: CATALOG } });
    expect(result).toEqual({ kind: "redirect", ticker: "AAPL" });
  });

  it("resolves GOOG and GOOGL to their own independent redirect, never to each other", () => {
    expect(decideRadarEntry({ tickerParam: "GOOG", catalogState: { status: "ready", instruments: CATALOG } })).toEqual({ kind: "redirect", ticker: "GOOG" });
    expect(decideRadarEntry({ tickerParam: "GOOGL", catalogState: { status: "ready", instruments: CATALOG } })).toEqual({ kind: "redirect", ticker: "GOOGL" });
  });

  it("falls back to legacy for a real ticker that the (successfully loaded) catalog simply doesn't contain", () => {
    const result = decideRadarEntry({ tickerParam: "TSLA", catalogState: { status: "ready", instruments: CATALOG } });
    expect(result).toEqual({ kind: "legacy", ticker: "TSLA" });
  });

  it("fail-closed: legacy is reached ONLY when the catalog genuinely loaded real instruments and this specific ticker isn't among them — never when the catalog itself is empty/failed", () => {
    // Real, non-empty catalog, ticker genuinely absent -> legacy (fine).
    expect(decideRadarEntry({ tickerParam: "TSLA", catalogState: { status: "ready", instruments: CATALOG } }).kind).toBe("legacy");
    // Empty catalog -> never legacy, regardless of which ticker was asked for.
    expect(decideRadarEntry({ tickerParam: "AAPL", catalogState: { status: "empty" } }).kind).not.toBe("legacy");
    expect(decideRadarEntry({ tickerParam: "TSLA", catalogState: { status: "empty" } }).kind).not.toBe("legacy");
  });

  it("normalizes/uppercases the legacy-fallback ticker, same as the old screen already did", () => {
    const result = decideRadarEntry({ tickerParam: "tsla", catalogState: { status: "ready", instruments: CATALOG } });
    expect(result).toEqual({ kind: "legacy", ticker: "TSLA" });
  });

  it("treats a whitespace-only ticker param as absent (shows the catalog, not a legacy fallback for '')", () => {
    const result = decideRadarEntry({ tickerParam: "   ", catalogState: { status: "ready", instruments: CATALOG } });
    expect(result).toEqual({ kind: "catalog", instruments: CATALOG });
  });
});
