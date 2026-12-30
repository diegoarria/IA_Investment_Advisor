import { parseRadarCatalogResponse, filterCatalogEntries } from "./radarCatalogParse";
import type { RadarCatalogEntry } from "./radarCatalogParse";

describe("parseRadarCatalogResponse", () => {
  it("parses a well-formed response", () => {
    const result = parseRadarCatalogResponse({
      instruments: [
        { ticker: "aapl", officialName: "Apple", aliases: [], issuerKey: null },
        { ticker: "GOOG", officialName: "Alphabet Inc. (Class C)", aliases: [], issuerKey: "ALPHABET" },
      ],
    });
    expect(result).toEqual([
      { ticker: "AAPL", officialName: "Apple", aliases: [], issuerKey: null },
      { ticker: "GOOG", officialName: "Alphabet Inc. (Class C)", aliases: [], issuerKey: "ALPHABET" },
    ]);
  });

  it("falls back officialName to the bare ticker when missing, never fabricating a name", () => {
    const result = parseRadarCatalogResponse({ instruments: [{ ticker: "AAPL" }] });
    expect(result).toEqual([{ ticker: "AAPL", officialName: "AAPL", aliases: [], issuerKey: null }]);
  });

  it("drops entries with no usable ticker string", () => {
    const result = parseRadarCatalogResponse({
      instruments: [{ ticker: "" }, { ticker: "   " }, { officialName: "no ticker at all" }, null, 42],
    });
    expect(result).toEqual([]);
  });

  it("normalizes ticker case and trims whitespace", () => {
    const result = parseRadarCatalogResponse({ instruments: [{ ticker: "  brk-b  " }] });
    expect(result).toEqual([{ ticker: "BRK-B", officialName: "BRK-B", aliases: [], issuerKey: null }]);
  });

  it("never throws on malformed top-level shapes", () => {
    expect(parseRadarCatalogResponse(undefined)).toEqual([]);
    expect(parseRadarCatalogResponse(null)).toEqual([]);
    expect(parseRadarCatalogResponse({})).toEqual([]);
    expect(parseRadarCatalogResponse({ instruments: "not an array" })).toEqual([]);
    expect(parseRadarCatalogResponse("a bare string")).toEqual([]);
  });

  it("filters non-string aliases defensively instead of crashing", () => {
    const result = parseRadarCatalogResponse({
      instruments: [{ ticker: "AAPL", officialName: "Apple", aliases: ["Apple Inc.", 42, null], issuerKey: null }],
    });
    expect(result).toEqual([{ ticker: "AAPL", officialName: "Apple", aliases: ["Apple Inc."], issuerKey: null }]);
  });

  it("treats a non-string issuerKey as absent rather than fabricating one", () => {
    const result = parseRadarCatalogResponse({
      instruments: [{ ticker: "AAPL", officialName: "Apple", aliases: [], issuerKey: 123 }],
    });
    expect(result[0].issuerKey).toBeNull();
  });
});

describe("filterCatalogEntries", () => {
  const CATALOG: RadarCatalogEntry[] = [
    { ticker: "AAPL", officialName: "Apple", aliases: [], issuerKey: null },
    { ticker: "GOOGL", officialName: "Alphabet Inc. (Class A)", aliases: ["Google"], issuerKey: "ALPHABET" },
    { ticker: "BRK-B", officialName: "Berkshire Hathaway", aliases: [], issuerKey: null },
  ];

  it("returns the full catalog unchanged for an empty query", () => {
    expect(filterCatalogEntries(CATALOG, "")).toBe(CATALOG);
    expect(filterCatalogEntries(CATALOG, "   ")).toBe(CATALOG);
  });

  it("matches by ticker substring, case-insensitively", () => {
    expect(filterCatalogEntries(CATALOG, "aap")).toEqual([CATALOG[0]]);
  });

  it("matches by officialName substring", () => {
    expect(filterCatalogEntries(CATALOG, "berkshire")).toEqual([CATALOG[2]]);
  });

  it("matches by a real alias", () => {
    expect(filterCatalogEntries(CATALOG, "google")).toEqual([CATALOG[1]]);
  });

  it("returns [] for a query matching nothing real — never a fabricated result", () => {
    expect(filterCatalogEntries(CATALOG, "zzz_not_real")).toEqual([]);
  });
});
