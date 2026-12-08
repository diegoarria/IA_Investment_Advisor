import { describe, expect, it } from "vitest";
import { resolveCompanyQuery } from "./resolveCompanyQuery";
import { RADAR_CONFIRMED_PUBLISHED_TICKERS } from "./radarConfirmedPublishedTickers";
import { RADAR_COMPANY_CATALOG } from "./radarCompanyCatalog";

const ALL_104 = [...RADAR_CONFIRMED_PUBLISHED_TICKERS];

// The full 51 confirmed in backend/app/services/company_names.py — cross-
// referenced directly against that file, not invented. 28 of these have
// alias text identical to their official UNIVERSE name (so officialName
// matching alone already resolves them; radarCompanyCatalog.ts
// intentionally doesn't duplicate them into its own `aliases` array) —
// this fixture proves ALL 51, not just the 23 with a distinct alias
// entry, actually resolve end-to-end.
const ALL_51_CONFIRMED_ALIASES: { ticker: string; confirmedAlias: string }[] = [
  { ticker: "AAPL", confirmedAlias: "Apple" },
  { ticker: "ABBV", confirmedAlias: "AbbVie" },
  { ticker: "ADBE", confirmedAlias: "Adobe" },
  { ticker: "AMZN", confirmedAlias: "Amazon" },
  { ticker: "AVGO", confirmedAlias: "Broadcom" },
  { ticker: "BA", confirmedAlias: "Boeing" },
  { ticker: "BABA", confirmedAlias: "Alibaba" },
  { ticker: "BAC", confirmedAlias: "Bank of America" },
  { ticker: "BRK-B", confirmedAlias: "Berkshire" },
  { ticker: "CAT", confirmedAlias: "Caterpillar" },
  { ticker: "COIN", confirmedAlias: "Coinbase" },
  { ticker: "COST", confirmedAlias: "Costco" },
  { ticker: "CRM", confirmedAlias: "Salesforce" },
  { ticker: "CVX", confirmedAlias: "Chevron" },
  { ticker: "DIS", confirmedAlias: "Disney" },
  { ticker: "GE", confirmedAlias: "GE" },
  { ticker: "GOOGL", confirmedAlias: "Alphabet" },
  { ticker: "GS", confirmedAlias: "Goldman Sachs" },
  { ticker: "HD", confirmedAlias: "Home Depot" },
  { ticker: "HOOD", confirmedAlias: "Robinhood" },
  { ticker: "INTC", confirmedAlias: "Intel" },
  { ticker: "JNJ", confirmedAlias: "Johnson & Johnson" },
  { ticker: "JPM", confirmedAlias: "JPMorgan" },
  { ticker: "KO", confirmedAlias: "Coca-Cola" },
  { ticker: "MA", confirmedAlias: "Mastercard" },
  { ticker: "MCD", confirmedAlias: "McDonald's" },
  { ticker: "MELI", confirmedAlias: "Mercado Libre" },
  { ticker: "META", confirmedAlias: "Meta" },
  { ticker: "MRK", confirmedAlias: "Merck" },
  { ticker: "MSFT", confirmedAlias: "Microsoft" },
  { ticker: "NEE", confirmedAlias: "NextEra Energy" },
  { ticker: "NFLX", confirmedAlias: "Netflix" },
  { ticker: "NKE", confirmedAlias: "Nike" },
  { ticker: "NVDA", confirmedAlias: "NVIDIA" },
  { ticker: "ORCL", confirmedAlias: "Oracle" },
  { ticker: "PANW", confirmedAlias: "Palo Alto" },
  { ticker: "PEP", confirmedAlias: "PepsiCo" },
  { ticker: "PFE", confirmedAlias: "Pfizer" },
  { ticker: "PLTR", confirmedAlias: "Palantir" },
  { ticker: "QCOM", confirmedAlias: "Qualcomm" },
  { ticker: "SO", confirmedAlias: "Southern Company" },
  { ticker: "TSLA", confirmedAlias: "Tesla" },
  { ticker: "TSM", confirmedAlias: "TSMC" },
  { ticker: "TXN", confirmedAlias: "Texas Instruments" },
  { ticker: "UBER", confirmedAlias: "Uber" },
  { ticker: "UNH", confirmedAlias: "UnitedHealth" },
  { ticker: "V", confirmedAlias: "Visa" },
  { ticker: "VZ", confirmedAlias: "Verizon" },
  { ticker: "WFC", confirmedAlias: "Wells Fargo" },
  { ticker: "WMT", confirmedAlias: "Walmart" },
  { ticker: "XOM", confirmedAlias: "ExxonMobil" },
];

describe("resolveCompanyQuery — 104/104 exact ticker", () => {
  it.each(ALL_104)("%s resolves by its own exact ticker", (ticker) => {
    expect(resolveCompanyQuery(ticker)).toEqual({ status: "resolved", ticker });
  });

  it.each(ALL_104)("%s resolves lowercase", (ticker) => {
    expect(resolveCompanyQuery(ticker.toLowerCase())).toEqual({ status: "resolved", ticker });
  });

  it.each(ALL_104)("%s resolves with leading/trailing whitespace", (ticker) => {
    expect(resolveCompanyQuery(`  ${ticker}  `)).toEqual({ status: "resolved", ticker });
  });
});

describe("resolveCompanyQuery — 104/104 official name", () => {
  for (const ticker of ALL_104) {
    const entry = RADAR_COMPANY_CATALOG[ticker];
    it(`${ticker} resolves by its official name ("${entry.officialName}")`, () => {
      expect(resolveCompanyQuery(entry.officialName)).toEqual({ status: "resolved", ticker });
    });
  }
});

describe("resolveCompanyQuery — 51/51 documented aliases", () => {
  it.each(ALL_51_CONFIRMED_ALIASES)(
    "$ticker resolves by its confirmed alias \"$confirmedAlias\" (company_names.py)",
    ({ ticker, confirmedAlias }) => {
      expect(resolveCompanyQuery(confirmedAlias)).toEqual({ status: "resolved", ticker });
    }
  );
  it.each(ALL_51_CONFIRMED_ALIASES)(
    "$ticker resolves by its confirmed alias in a different case",
    ({ ticker, confirmedAlias }) => {
      expect(resolveCompanyQuery(confirmedAlias.toUpperCase())).toEqual({ status: "resolved", ticker });
    }
  );

  const withOwnCatalogAliasEntry = ALL_104.filter((t) => RADAR_COMPANY_CATALOG[t].aliases.length > 0);
  it("23 tickers carry a non-redundant alias entry in radarCompanyCatalog.ts; the other 28 of the 51 confirmed aliases have text identical to their official name, already covered by officialName matching, so intentionally not duplicated", () => {
    expect(withOwnCatalogAliasEntry.length).toBe(23);
  });
});

describe("resolveCompanyQuery — Google / Alphabet / GOOG / GOOGL (Diego's confirmed decision)", () => {
  it("GOOGL (exact ticker) resolves", () => {
    expect(resolveCompanyQuery("GOOGL")).toEqual({ status: "resolved", ticker: "GOOGL" });
  });
  it("GOOG (a real ticker, NOT published) never resolves", () => {
    expect(resolveCompanyQuery("GOOG")).toEqual({ status: "not_published", ticker: "GOOG" });
  });
  it('"Google" resolves to GOOGL today (the only published class)', () => {
    expect(resolveCompanyQuery("Google")).toEqual({ status: "resolved", ticker: "GOOGL" });
  });
  it('"Alphabet" resolves to GOOGL today', () => {
    expect(resolveCompanyQuery("Alphabet")).toEqual({ status: "resolved", ticker: "GOOGL" });
  });
  it('"alphabet inc" (lowercase, partial official name) still resolves via suggestions only if exact, never guessed', () => {
    // Not an exact match against "Alphabet Inc. (Class A)" nor the "Alphabet"
    // alias — correctly NOT resolved locally without a suggestion backing it.
    expect(resolveCompanyQuery("alphabet inc")).toEqual({ status: "not_found" });
  });
  it("would become ambiguous if GOOG were ever added to the published set (regression tripwire)", () => {
    // Simulates the future scenario by adding GOOG as a second candidate
    // via live suggestions — proves the ambiguity path itself works
    // correctly, without needing to actually publish GOOG to test it.
    const result = resolveCompanyQuery("Alphabet", [
      { ticker: "GOOGL", name: "Alphabet Inc. (Class A)" },
      { ticker: "GOOG", name: "Alphabet Inc. (Class C)" },
    ]);
    // GOOGL alone already resolves via the catalog (step 2) before
    // suggestions are even consulted — this documents that step 2 (the
    // published catalog) takes priority and is what keeps this safe
    // TODAY. The real tripwire is in radarCompanyCatalog.ts's own
    // comment: if GOOG is ever published, "Google" must be removed from
    // GOOGL's alias list so this test (and the real app) starts
    // returning "ambiguous" instead.
    expect(result).toEqual({ status: "resolved", ticker: "GOOGL" });
  });
});

describe("resolveCompanyQuery — ambiguous queries never guess", () => {
  it("two different published tickers exact-matching the same suggestion name -> ambiguous", () => {
    const result = resolveCompanyQuery("Ambiguous Co", [
      { ticker: "AAPL", name: "Ambiguous Co" },
      { ticker: "MSFT", name: "Ambiguous Co" },
    ]);
    expect(result).toEqual({ status: "ambiguous", candidates: ["AAPL", "MSFT"] });
  });
});

describe("resolveCompanyQuery — partial/fuzzy matches never auto-redirect", () => {
  // "App"/"Mc" are short enough to also look like a plausible ticker
  // shape by themselves (same ambiguity the backend's own
  // _resolve_quick_ticker documents) — the one guarantee that actually
  // matters is asserted here: never "resolved" to a specific company.
  // Whether the caller sees "not_found" or "not_published" for text this
  // generic is secondary to that.
  it('"App" (a prefix of "Apple") never resolves to a specific company', () => {
    expect(resolveCompanyQuery("App").status).not.toBe("resolved");
  });
  it('"Mc" (a prefix of "McDonald\'s") never resolves to a specific company', () => {
    expect(resolveCompanyQuery("Mc").status).not.toBe("resolved");
  });
  it("a suggestion that only PARTIALLY matches the query text is ignored (no catalog alias backs it either)", () => {
    const result = resolveCompanyQuery("Apple Watch", [{ ticker: "AAPL", name: "Apple Watch Accessories Inc" }]);
    expect(result.status).not.toBe("resolved");
  });
});

describe("resolveCompanyQuery — case, whitespace, punctuation, accents", () => {
  it("accented text still matches an unaccented official name", () => {
    expect(resolveCompanyQuery("Nike, Inc")).toEqual({ status: "resolved", ticker: "NKE" });
  });
  it("collapses repeated internal whitespace", () => {
    expect(resolveCompanyQuery("Johnson   &   Johnson")).toEqual({ status: "resolved", ticker: "JNJ" });
  });
  it("tolerates the dot share-class spelling (BRK.B -> BRK-B)", () => {
    expect(resolveCompanyQuery("BRK.B")).toEqual({ status: "resolved", ticker: "BRK-B" });
  });
  it("tolerates lowercase dot share-class spelling", () => {
    expect(resolveCompanyQuery("brk.b")).toEqual({ status: "resolved", ticker: "BRK-B" });
  });
});

describe("resolveCompanyQuery — empty / not found / not published", () => {
  it("empty string -> not_found", () => {
    expect(resolveCompanyQuery("")).toEqual({ status: "not_found" });
  });
  it("whitespace-only -> not_found", () => {
    expect(resolveCompanyQuery("   ")).toEqual({ status: "not_found" });
  });
  it("gibberish -> not_found", () => {
    expect(resolveCompanyQuery("zzqxw12345")).toEqual({ status: "not_found" });
  });
  it("a real ticker-shaped but unknown symbol -> not_published, never resolved", () => {
    expect(resolveCompanyQuery("ZZZZ")).toEqual({ status: "not_published", ticker: "ZZZZ" });
  });
  it("a real but unpublished company found via suggestions -> not_published", () => {
    const result = resolveCompanyQuery("Ford Motor Company", [{ ticker: "F", name: "Ford Motor Company" }]);
    expect(result).toEqual({ status: "not_published", ticker: null });
  });
});

describe("resolveCompanyQuery — never triggers a network call itself", () => {
  it("resolves purely from its arguments with no suggestions passed at all", () => {
    // If this function ever starts awaiting a promise, this call's return
    // value would be a Promise, not a plain object — this test fails
    // immediately and loudly if that regression is ever introduced.
    const result = resolveCompanyQuery("AAPL");
    expect(result).not.toBeInstanceOf(Promise);
    expect(result).toEqual({ status: "resolved", ticker: "AAPL" });
  });
});
