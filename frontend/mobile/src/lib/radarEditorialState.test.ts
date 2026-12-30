import { classifyRadarEditorial } from "./radarEditorialState";

describe("classifyRadarEditorial", () => {
  it("returns loading while a request is in flight, regardless of stale data/error", () => {
    expect(classifyRadarEditorial({ loading: true, ticker: "AAPL", data: { business_model_summary: "x" }, error: null })).toEqual({ kind: "loading" });
  });

  it("classifies a successful read with full content", () => {
    const result = classifyRadarEditorial({
      loading: false, ticker: "AAPL", error: null,
      data: { business_model_summary: "Real summary.", moat: [], risks: [], leadership: { ceo: { name: "Tim" } }, industry: { competitors: [] } },
    });
    expect(result.kind).toBe("ready");
    if (result.kind === "ready") {
      expect(result.editorial?.business_model_summary).toBe("Real summary.");
      expect(result.leadership).toEqual({ ceo: { name: "Tim" } });
      expect(result.industry).toEqual({ competitors: [] });
    }
  });

  it("classifies a successful read with a null body as ready-but-empty, never an error", () => {
    const result = classifyRadarEditorial({ loading: false, ticker: "AAPL", error: null, data: null });
    expect(result).toEqual({ kind: "ready", editorial: null, leadership: null, industry: null });
  });

  it("classifies partial content (editorial present, no leadership/industry) honestly — each field independent", () => {
    const result = classifyRadarEditorial({
      loading: false, ticker: "AAPL", error: null,
      data: { business_model_summary: "Real summary.", moat: [], risks: [] },
    });
    expect(result.kind).toBe("ready");
    if (result.kind === "ready") {
      expect(result.editorial?.business_model_summary).toBe("Real summary.");
      expect(result.leadership).toBeNull();
      expect(result.industry).toBeNull();
    }
  });

  it("classifies any fetch error as unavailable — distinct from a genuinely-empty ticker", () => {
    expect(classifyRadarEditorial({ loading: false, ticker: "AAPL", error: new Error("network"), data: null })).toEqual({ kind: "unavailable" });
  });

  it("an error always wins over any stale leftover data", () => {
    const result = classifyRadarEditorial({
      loading: false, ticker: "AAPL", error: { status: 500 },
      data: { business_model_summary: "stale data that must not be shown as fresh" },
    });
    expect(result).toEqual({ kind: "unavailable" });
  });
});
