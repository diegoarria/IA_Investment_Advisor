import { describe, expect, it } from "vitest";
import { loadLocalContent } from "./loadLocalContent";

describe("loadLocalContent", () => {
  it("loads real business content for a valid ticker that has a fixture", async () => {
    const content = await loadLocalContent("MSFT", "business");
    expect(content).not.toBeNull();
    expect((content as { ticker?: string }).ticker).toBe("MSFT");
  });

  it("loads real content for a hyphenated ticker (BRK-B), confirming the slug/filename convention", async () => {
    const business = await loadLocalContent("BRK-B", "business");
    const leadership = await loadLocalContent("BRK-B", "leadership");
    const industry = await loadLocalContent("BRK-B", "industry");
    expect((business as { ticker?: string })?.ticker).toBe("BRK-B");
    expect((leadership as { ticker?: string })?.ticker).toBe("BRK-B");
    expect((industry as { ticker?: string })?.ticker).toBe("BRK-B");
  });

  it("is case-insensitive on the ticker", async () => {
    const lower = await loadLocalContent("msft", "business");
    const upper = await loadLocalContent("MSFT", "business");
    expect(lower).toEqual(upper);
  });

  it("returns null for an invalid ticker (path-traversal attempt), never throwing", async () => {
    await expect(loadLocalContent("../../etc/passwd", "business")).resolves.toBeNull();
    await expect(loadLocalContent("../secret", "business")).resolves.toBeNull();
    await expect(loadLocalContent("MSFT/../../x", "business")).resolves.toBeNull();
  });

  it("returns null for an invalid ticker (disallowed characters), never throwing", async () => {
    await expect(loadLocalContent("", "business")).resolves.toBeNull();
    await expect(loadLocalContent("msft!", "business")).resolves.toBeNull();
    await expect(loadLocalContent("a b", "business")).resolves.toBeNull();
  });

  it("returns null for a well-formed ticker with no fixture file, never throwing", async () => {
    await expect(loadLocalContent("ZZZZ", "business")).resolves.toBeNull();
    await expect(loadLocalContent("ZZZZ", "leadership")).resolves.toBeNull();
    await expect(loadLocalContent("ZZZZ", "industry")).resolves.toBeNull();
  });

  it("returns null for an unrecognized category, never throwing", async () => {
    // Bypasses the TS union on purpose to exercise the runtime default branch.
    await expect(
      loadLocalContent("MSFT", "not-a-real-category" as unknown as "business")
    ).resolves.toBeNull();
  });

  it("loads leadership and industry content independently for the same ticker", async () => {
    // GOOGL's local leadership/industry files are orphaned leftovers from
    // before migration 126 — the helper itself is generic and will happily
    // resolve them. It's the route's API-first order (real endpoint tried
    // before this helper) that keeps them from ever actually being served
    // for GOOGL in practice, since GOOGL's real content is published. This
    // test only proves the helper resolves subdirectories independently.
    const leadership = await loadLocalContent("GOOGL", "leadership");
    const industry = await loadLocalContent("GOOGL", "industry");
    expect(leadership).not.toBeNull();
    expect(industry).not.toBeNull();
  });

  // Full 20-ticker pilot compatibility sweep (Diego, 2026-11-18): the 5
  // original pilots (published — never expected to need this helper in
  // production, since the real endpoint already returns their content)
  // plus the 15 draft tickers (Cohorte 2 + the 10-ticker bounded-research
  // pilot) that genuinely depend on this helper via each route's
  // API-returned-null fallback.
  const TICKERS_WITH_LOCAL_FIXTURES = [
    "MSFT", "AMZN", "V", "META", "MELI",
    "BRK-B", "NLY", "HOOD", "OXY", "LIN", "WY", "BA", "BABA", "NVO", "TSM",
    "UNH", "CI", "JNJ", "LLY", "MRNA", "ISRG", "TMO", "HCA", "DVA", "VEEV",
    "NEE", "CEG", "VST", "SO", "AES", "ATO", "AWK", "D", "PCG", "ORA",
    "GE", "HON", "RTX", "OTIS", "CARR", "UNP", "UPS", "WM", "ROK", "DAL",
    "GS", "COF", "PGR", "BLK", "APO", "ICE", "MRSH", "SCHW", "RNR", "COIN",
    "AAPL", "ORCL", "CRM", "AVGO", "LRCX", "ANET", "PANW", "ACN", "JBL", "PLTR",
    "SPG", "PLD", "EQIX", "FCX", "DOW", "KO", "VZ", "KMI", "TSLA", "RCL",
  ];

  it.each(TICKERS_WITH_LOCAL_FIXTURES)("resolves business/leadership/industry content for %s", async (ticker) => {
    const [business, leadership, industry] = await Promise.all([
      loadLocalContent(ticker, "business"),
      loadLocalContent(ticker, "leadership"),
      loadLocalContent(ticker, "industry"),
    ]);
    expect((business as { ticker?: string } | null)?.ticker).toBe(ticker);
    expect((leadership as { ticker?: string } | null)?.ticker).toBe(ticker);
    expect((industry as { ticker?: string } | null)?.ticker).toBe(ticker);
  });

});
