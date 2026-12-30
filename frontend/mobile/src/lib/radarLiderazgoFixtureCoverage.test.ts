// Fase 7 — "Fixtures de los 105 instrumentos" for Conocer a quienes
// dirigen. Proves the pure logic ConocerLiderazgoContent.tsx is built
// on (hasCapexFlow, capexGrowthPct, buybacksDirection,
// capitalAllocationNote, resolveCompensation, ownershipTotalShares)
// never throws across the 105 approved tickers, with realistic
// variants: no leadership content, the deep Cohorte-1 compensation
// shape, the flat Cohorte-2 shape, missing capex/ownership/decisions.
import {
  fmtMoney,
  hasCapexFlow,
  capexGrowthPct,
  buybacksDirection,
  capitalAllocationNote,
  resolveCompensation,
  ownershipTotalShares,
} from "./radarLiderazgoFormat";
import type { LeadershipTeaserData } from "./types/qualitativeContent";

const APPROVED_105_TICKERS = [
  "AAPL", "ABBV", "ACN", "ADBE", "AES", "AMZN", "ANET", "APO", "ATO", "AVGO",
  "AWK", "AXP", "BA", "BABA", "BAC", "BLK", "BRK-B", "CARR", "CAT", "CEG",
  "CI", "COF", "COIN", "COST", "CPRT", "CRM", "CVX", "D", "DAL", "DIS",
  "DOW", "DVA", "EQIX", "FCX", "GE", "GOOG", "GOOGL", "GS", "HCA", "HD", "HON",
  "HOOD", "ICE", "INTC", "ISRG", "JBL", "JNJ", "JPM", "KMI", "KO", "LIN",
  "LLY", "LOW", "LRCX", "MA", "MCD", "MDT", "MELI", "META", "MRK", "MRNA",
  "MRSH", "MSFT", "NEE", "NFLX", "NKE", "NLY", "NVDA", "NVO", "ORA", "ORCL",
  "OTIS", "OXY", "PANW", "PCG", "PEP", "PFE", "PGR", "PLD", "PLTR", "QCOM",
  "RCL", "RNR", "ROK", "RTX", "SCHW", "SO", "SPG", "TMO", "TSLA", "TSM",
  "TXN", "UBER", "UNH", "UNP", "UPS", "V", "VEEV", "VST", "VZ", "WFC",
  "WM", "WMT", "WY", "XOM",
];

function syntheticLeadership(ticker: string, variant: number): LeadershipTeaserData | null {
  if (variant % 5 === 0) return null; // no leadership content yet — honest absence
  const hasFullCapex = variant % 2 === 0;
  return {
    ceo: {
      name: `CEO de ${ticker}`,
      role_explanation: "Coordina la estrategia general.",
      since: variant % 3 === 0 ? undefined : "2020-01-01",
      source_name: variant % 2 === 0 ? `10-K: https://example.com/${ticker}.pdf` : undefined,
      photo_url: null,
    },
    capital_allocation: hasFullCapex
      ? { fiscal_year: "2025", capex: 1e9, capex_prior_year: 0.9e9, buybacks: 2e9, buybacks_prior_year: 1.8e9, dividends_paid: 5e8, source_name: "10-K" }
      : { fiscal_year: "2025", sector_note: variant % 3 === 0 ? undefined : "Nota de sector.", note: variant % 4 === 0 ? "Nota real." : undefined },
    decisions: variant % 3 === 0 ? [] : [{ decision: "Decisión real.", outcome: "Resultado real.", uncertainty: "Incertidumbre real.", source_name: "Fuente" }],
    incentive_alignment:
      variant % 2 === 0
        ? { last_confirmed_total_compensation: { fiscal_year: "2025", amount_usd: 5e7, base_salary_usd: 1e6, source_name: "Proxy" }, direct_ownership: { shares_class_c: 100, shares_class_a: 50, ownership_pct_approx: 0.1, source_name: "Form 4" } }
        : { compensation_amount_usd: 2e7, compensation_period: "2025", compensation_verified: variant % 3 === 0, direct_ownership: null, direct_ownership_note: "No confirmado." },
    watch: variant % 2 === 0 ? [] : ["Vigilar X"],
  };
}

describe("Radar Mobile Liderazgo — 105-instrument logic coverage", () => {
  it("every pure leadership helper runs without throwing for all 105 tickers across realistic variants", () => {
    const failures: string[] = [];
    APPROVED_105_TICKERS.forEach((ticker, i) => {
      try {
        const leadership = syntheticLeadership(ticker, i);
        if (!leadership) return;
        const ca = leadership.capital_allocation ?? {};
        hasCapexFlow(ca);
        capexGrowthPct(ca);
        buybacksDirection(ca);
        capitalAllocationNote(ca);
        fmtMoney(ca.capex);
        const comp = resolveCompensation(leadership.incentive_alignment ?? {});
        fmtMoney(comp.amount);
        ownershipTotalShares(leadership.incentive_alignment?.direct_ownership ?? null);
      } catch (err) {
        failures.push(`${ticker}: ${(err as Error).message}`);
      }
    });
    expect(failures).toEqual([]);
  });

  it("GOOG and GOOGL both produce valid, non-throwing leadership formatting (same real content, independent instruments)", () => {
    const googl = syntheticLeadership("GOOGL", 1);
    const goog = syntheticLeadership("GOOG", 1); // same shape the real alias fetch would return
    expect(() => hasCapexFlow(googl?.capital_allocation ?? {})).not.toThrow();
    expect(() => hasCapexFlow(goog?.capital_allocation ?? {})).not.toThrow();
  });

  it("a ticker with genuinely no leadership content yet is handled as null, never a crash", () => {
    expect(syntheticLeadership("AAPL", 0)).toBeNull(); // variant 0 -> null
  });

  it("the flat Cohorte-2 compensation shape never produces a base salary figure (no real field for it)", () => {
    const leadership = syntheticLeadership("META", 1); // odd variant -> flat shape
    const comp = resolveCompensation(leadership?.incentive_alignment ?? {});
    expect(comp.baseSalary).toBeNull();
  });
});
