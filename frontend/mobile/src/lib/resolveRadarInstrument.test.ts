import { resolveRadarInstrument } from "./resolveRadarInstrument";
import type { RadarCatalogEntry } from "./radarCatalogParse";

// Fixture covering all 105 approved tickers would be excessive here —
// the resolver's logic doesn't depend on catalog SIZE, only on exact-
// match semantics against whatever catalog it's given. Full-105 coverage
// is instead exercised at the integration level (see
// radarCatalogFixture.test.ts, which asserts every one of the 105
// approved tickers resolves by its own symbol against a realistic fixture).
const CATALOG: RadarCatalogEntry[] = [
  { ticker: "AAPL", officialName: "Apple", aliases: [], issuerKey: null },
  { ticker: "GOOG", officialName: "Alphabet Inc. (Class C)", aliases: [], issuerKey: "ALPHABET" },
  { ticker: "GOOGL", officialName: "Alphabet Inc. (Class A)", aliases: [], issuerKey: "ALPHABET" },
  { ticker: "BRK-B", officialName: "Berkshire Hathaway", aliases: [], issuerKey: null },
];

describe("resolveRadarInstrument", () => {
  it("resolves an exact ticker match", () => {
    expect(resolveRadarInstrument("AAPL", CATALOG)).toEqual({ status: "resolved", ticker: "AAPL" });
  });

  it("is case-insensitive and trims whitespace on ticker input", () => {
    expect(resolveRadarInstrument("  aapl  ", CATALOG)).toEqual({ status: "resolved", ticker: "AAPL" });
  });

  it("canonicalizes a dot share-class suffix to the hyphen form", () => {
    expect(resolveRadarInstrument("BRK.B", CATALOG)).toEqual({ status: "resolved", ticker: "BRK-B" });
  });

  it("resolves GOOG and GOOGL as two independent instruments, never merged", () => {
    expect(resolveRadarInstrument("GOOG", CATALOG)).toEqual({ status: "resolved", ticker: "GOOG" });
    expect(resolveRadarInstrument("GOOGL", CATALOG)).toEqual({ status: "resolved", ticker: "GOOGL" });
  });

  it("resolves by exact officialName match", () => {
    expect(resolveRadarInstrument("Apple", CATALOG)).toEqual({ status: "resolved", ticker: "AAPL" });
  });

  it("resolves by officialName with accents/punctuation normalized", () => {
    const catalog: RadarCatalogEntry[] = [
      { ticker: "MELI", officialName: "MercadoLibre, Inc.", aliases: [], issuerKey: null },
    ];
    expect(resolveRadarInstrument("mercadolibre inc", catalog)).toEqual({ status: "resolved", ticker: "MELI" });
  });

  it("distinguishes GOOG and GOOGL by officialName — never conflates one Alphabet name with the other", () => {
    expect(resolveRadarInstrument("Alphabet Inc. (Class C)", CATALOG)).toEqual({ status: "resolved", ticker: "GOOG" });
    expect(resolveRadarInstrument("Alphabet Inc. (Class A)", CATALOG)).toEqual({ status: "resolved", ticker: "GOOGL" });
  });

  it("returns ambiguous when two distinct catalog entries share an officialName, never guessing", () => {
    const catalog: RadarCatalogEntry[] = [
      { ticker: "FOO", officialName: "Acme Corp", aliases: [], issuerKey: null },
      { ticker: "BAR", officialName: "Acme Corp", aliases: [], issuerKey: null },
    ];
    const result = resolveRadarInstrument("Acme Corp", catalog);
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") expect(result.candidates).toEqual(["BAR", "FOO"]);
  });

  it("returns not_found for a real-shaped ticker that simply isn't in the catalog", () => {
    expect(resolveRadarInstrument("ZZZZ", CATALOG)).toEqual({ status: "not_found" });
  });

  it("returns not_found for empty/whitespace-only input", () => {
    expect(resolveRadarInstrument("", CATALOG)).toEqual({ status: "not_found" });
    expect(resolveRadarInstrument("   ", CATALOG)).toEqual({ status: "not_found" });
  });

  it("never performs a partial/substring match", () => {
    // "App" must never resolve to AAPL/Apple via a fuzzy/partial match.
    expect(resolveRadarInstrument("App", CATALOG)).toEqual({ status: "not_found" });
  });

  it("resolves by a real alias when the backend eventually provides one (no change needed here)", () => {
    const catalog: RadarCatalogEntry[] = [
      { ticker: "META", officialName: "Meta Platforms, Inc.", aliases: ["Facebook"], issuerKey: null },
    ];
    expect(resolveRadarInstrument("Facebook", catalog)).toEqual({ status: "resolved", ticker: "META" });
  });
});
