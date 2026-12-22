// Nuvos Radar — official name + alias catalog for the 104 confirmed-
// published tickers (search-resolver audit, 2026-12-08).
//
// Single source of truth for WHICH tickers are published remains
// `radarConfirmedPublishedTickers.ts` — this file never duplicates that
// list, only adds display/alias metadata keyed by the same ticker symbols.
// `assertCatalogCoversPublishedTickers()` (called once, dev-only, from
// resolveCompanyQuery.ts) fails loudly if the two ever drift apart — a
// ticker added to the published set without a matching catalog entry is
// a real gap this function exists to catch, not something to silently
// tolerate.
//
// `officialName` for all 104 — extracted directly from the backend's own
// UNIVERSE list (`backend/app/api/routes/screener.py`), never invented.
// `aliases` — ONLY the 51 confirmed in `backend/app/services/
// company_names.py` (a real, already-shipped ticker->display-name map).
// The other 53 tickers have an empty `aliases` array on purpose: no
// colloquial alias has been confirmed for them yet (Diego, 2026-12-08:
// "No inventar alias para los otros 53"). They still resolve correctly
// by ticker and by their full official name — just not by a shorter
// commercial name until someone confirms one and adds it here.
export interface RadarCompanyCatalogEntry {
  officialName: string;
  aliases: string[];
}

export const RADAR_COMPANY_CATALOG: Record<string, RadarCompanyCatalogEntry> = {
  "AAPL": { officialName: "Apple Inc.", aliases: ["Apple"] },
  "ABBV": { officialName: "AbbVie", aliases: [] },
  "ACN": { officialName: "Accenture", aliases: [] },
  "ADBE": { officialName: "Adobe Inc.", aliases: ["Adobe"] },
  "AEP": { officialName: "American Electric Power", aliases: [] },
  "AES": { officialName: "AES Corporation", aliases: [] },
  "ALB": { officialName: "Albemarle Corporation", aliases: [] },
  "ALL": { officialName: "Allstate", aliases: [] },
  "AMAT": { officialName: "Applied Materials", aliases: [] },
  "AMGN": { officialName: "Amgen", aliases: [] },
  "AMZN": { officialName: "Amazon", aliases: [] },
  "ANET": { officialName: "Arista Networks", aliases: [] },
  "APO": { officialName: "Apollo Global Management", aliases: [] },
  "ATO": { officialName: "Atmos Energy", aliases: [] },
  "AVGO": { officialName: "Broadcom", aliases: [] },
  "AWK": { officialName: "American Water Works", aliases: [] },
  "AXP": { officialName: "American Express", aliases: [] },
  "BA": { officialName: "Boeing", aliases: [] },
  "BABA": { officialName: "Alibaba", aliases: [] },
  "BAC": { officialName: "Bank of America", aliases: [] },
  "BKNG": { officialName: "Booking Holdings Inc.", aliases: [] },
  "BLK": { officialName: "BlackRock", aliases: [] },
  "BMY": { officialName: "Bristol Myers Squibb", aliases: [] },
  "BRK-B": { officialName: "Berkshire Hathaway", aliases: ["Berkshire"] },
  "BX": { officialName: "Blackstone Inc.", aliases: [] },
  "C": { officialName: "Citigroup", aliases: [] },
  "CARR": { officialName: "Carrier Global", aliases: [] },
  "CAT": { officialName: "Caterpillar Inc.", aliases: ["Caterpillar"] },
  "CBRE": { officialName: "CBRE Group", aliases: [] },
  "CDNS": { officialName: "Cadence Design Systems", aliases: [] },
  "CEG": { officialName: "Constellation Energy", aliases: [] },
  "CI": { officialName: "Cigna", aliases: [] },
  "CL": { officialName: "Colgate-Palmolive Company", aliases: [] },
  "CMCSA": { officialName: "Comcast", aliases: [] },
  "CME": { officialName: "CME Group", aliases: [] },
  "COF": { officialName: "Capital One", aliases: [] },
  "COIN": { officialName: "Coinbase", aliases: [] },
  "COP": { officialName: "ConocoPhillips", aliases: [] },
  "COST": { officialName: "Costco", aliases: [] },
  "CPRT": { officialName: "Copart", aliases: [] },
  "CRM": { officialName: "Salesforce", aliases: [] },
  "CSCO": { officialName: "Cisco", aliases: [] },
  "CVS": { officialName: "CVS Health", aliases: [] },
  "CVX": { officialName: "Chevron Corporation", aliases: ["Chevron"] },
  "D": { officialName: "Dominion Energy", aliases: [] },
  "DAL": { officialName: "Delta Air Lines", aliases: [] },
  "DIS": { officialName: "Walt Disney Company (The)", aliases: ["Disney"] },
  "DOW": { officialName: "Dow Inc.", aliases: [] },
  "DUK": { officialName: "Duke Energy", aliases: [] },
  "DVA": { officialName: "DaVita", aliases: [] },
  "EQIX": { officialName: "Equinix", aliases: [] },
  "FCX": { officialName: "Freeport-McMoRan", aliases: [] },
  "GE": { officialName: "GE Aerospace", aliases: ["GE"] },
  "GILD": { officialName: "Gilead Sciences", aliases: [] },
  // GOOG published alongside GOOGL, 2026-12-08: as predicted in this
  // comment's earlier version, GOOGL's own entry needed no change at all —
  // adding GOOG's entry below made "Google"/"Alphabet" match two published
  // tickers, and resolveCompanyQuery's generic step-2 collision detection
  // started returning "ambiguous" for both automatically (confirmed by the
  // dedicated GOOG/GOOGL cases in resolveCompanyQuery.test.ts).
  "GOOGL": { officialName: "Alphabet Inc. (Class A)", aliases: ["Alphabet", "Google"] },
  // Alphabet Inc. Class C — same issuer as GOOGL, no ordinary voting
  // rights, economic rights otherwise equal to Class A. Real aliases, not
  // invented: Class C is Alphabet's/Google's common stock just as much as
  // Class A is. See useRadarJourneyQualifies/qualitativeContentApi.get for
  // how GOOG's business-model/leadership/industry/risk content is sourced
  // (a read-only alias to GOOGL's own real published row, never a second,
  // duplicated analysis) — this catalog entry only affects search/alias
  // resolution, not content or market data.
  "GOOG": { officialName: "Alphabet Inc. (Class C)", aliases: ["Alphabet", "Google"] },
  "GS": { officialName: "Goldman Sachs", aliases: [] },
  "HCA": { officialName: "HCA Healthcare", aliases: [] },
  "HD": { officialName: "Home Depot (The)", aliases: ["Home Depot"] },
  "HON": { officialName: "Honeywell Technologies", aliases: [] },
  "HOOD": { officialName: "Robinhood Markets", aliases: ["Robinhood"] },
  "ICE": { officialName: "Intercontinental Exchange", aliases: [] },
  "INTC": { officialName: "Intel", aliases: [] },
  "INTU": { officialName: "Intuit", aliases: [] },
  "ISRG": { officialName: "Intuitive Surgical", aliases: [] },
  "JBL": { officialName: "Jabil", aliases: [] },
  "JNJ": { officialName: "Johnson & Johnson", aliases: [] },
  "JPM": { officialName: "JPMorgan Chase", aliases: ["JPMorgan"] },
  "KMB": { officialName: "Kimberly-Clark Corporation", aliases: [] },
  "KMI": { officialName: "Kinder Morgan", aliases: [] },
  "KO": { officialName: "Coca-Cola Company (The)", aliases: ["Coca-Cola"] },
  "LIN": { officialName: "Linde plc", aliases: [] },
  "LLY": { officialName: "Lilly (Eli)", aliases: [] },
  "LOW": { officialName: "Lowe's", aliases: [] },
  "LRCX": { officialName: "Lam Research", aliases: [] },
  "LYB": { officialName: "LyondellBasell Industries N.V.", aliases: [] },
  "MA": { officialName: "Mastercard", aliases: [] },
  "MAR": { officialName: "Marriott International, Inc.", aliases: [] },
  "MCD": { officialName: "McDonald's", aliases: [] },
  "MDT": { officialName: "Medtronic", aliases: [] },
  "MELI": { officialName: "MercadoLibre", aliases: ["Mercado Libre"] },
  "META": { officialName: "Meta Platforms", aliases: ["Meta"] },
  "MLM": { officialName: "Martin Marietta Materials, Inc.", aliases: [] },
  "MPC": { officialName: "Marathon Petroleum", aliases: [] },
  "MRK": { officialName: "Merck & Co.", aliases: ["Merck"] },
  "MRNA": { officialName: "Moderna", aliases: [] },
  "MRSH": { officialName: "Marsh McLennan", aliases: [] },
  "MS": { officialName: "Morgan Stanley", aliases: [] },
  "MSFT": { officialName: "Microsoft", aliases: [] },
  "NEE": { officialName: "NextEra Energy", aliases: [] },
  "NFLX": { officialName: "Netflix", aliases: [] },
  "NKE": { officialName: "Nike, Inc.", aliases: ["Nike"] },
  "NLY": { officialName: "Annaly Capital Management Inc", aliases: [] },
  "NUE": { officialName: "Nucor Corporation", aliases: [] },
  "NVDA": { officialName: "Nvidia", aliases: ["NVIDIA"] },
  "NVO": { officialName: "Novo Nordisk", aliases: [] },
  "ORA": { officialName: "Ormat Technologies Inc", aliases: [] },
  "ORCL": { officialName: "Oracle Corporation", aliases: ["Oracle"] },
  "ORLY": { officialName: "O'Reilly Automotive, Inc.", aliases: [] },
  "OTIS": { officialName: "Otis Worldwide", aliases: [] },
  "OXY": { officialName: "Occidental Petroleum", aliases: [] },
  "PANW": { officialName: "Palo Alto Networks", aliases: ["Palo Alto"] },
  "PCG": { officialName: "PG&E Corporation", aliases: [] },
  "PEP": { officialName: "PepsiCo", aliases: [] },
  "PFE": { officialName: "Pfizer", aliases: [] },
  "PG": { officialName: "The Procter & Gamble Company", aliases: [] },
  "PGR": { officialName: "Progressive Corporation", aliases: [] },
  "PLD": { officialName: "Prologis", aliases: [] },
  "PLTR": { officialName: "Palantir Technologies", aliases: ["Palantir"] },
  "PPG": { officialName: "PPG Industries, Inc.", aliases: [] },
  "QCOM": { officialName: "Qualcomm", aliases: [] },
  "RCL": { officialName: "Royal Caribbean Group", aliases: [] },
  "REGN": { officialName: "Regeneron Pharmaceuticals", aliases: [] },
  "RNR": { officialName: "Renaissancere Holdings Ltd", aliases: [] },
  "ROK": { officialName: "Rockwell Automation", aliases: [] },
  "RTX": { officialName: "RTX Corporation", aliases: [] },
  "SBUX": { officialName: "Starbucks Corporation", aliases: [] },
  "SCHW": { officialName: "Charles Schwab Corporation", aliases: [] },
  "SHW": { officialName: "The Sherwin-Williams Company", aliases: [] },
  "SLB": { officialName: "Schlumberger", aliases: [] },
  "SNPS": { officialName: "Synopsys", aliases: [] },
  "SO": { officialName: "Southern Company", aliases: [] },
  "SPG": { officialName: "Simon Property Group", aliases: [] },
  "SRE": { officialName: "Sempra", aliases: [] },
  "T": { officialName: "AT&T", aliases: [] },
  "TGT": { officialName: "Target Corporation", aliases: [] },
  "TMO": { officialName: "Thermo Fisher Scientific", aliases: [] },
  "TMUS": { officialName: "T-Mobile US", aliases: [] },
  "TSLA": { officialName: "Tesla, Inc.", aliases: ["Tesla"] },
  "TSM": { officialName: "TSMC", aliases: [] },
  "TXN": { officialName: "Texas Instruments", aliases: [] },
  "UBER": { officialName: "Uber", aliases: [] },
  "UNH": { officialName: "UnitedHealth Group", aliases: ["UnitedHealth"] },
  "UNP": { officialName: "Union Pacific Corporation", aliases: [] },
  "UPS": { officialName: "United Parcel Service", aliases: [] },
  "USB": { officialName: "U.S. Bancorp", aliases: [] },
  "V": { officialName: "Visa Inc.", aliases: ["Visa"] },
  "VEEV": { officialName: "Veeva Systems", aliases: [] },
  "VST": { officialName: "Vistra Corp.", aliases: [] },
  "VZ": { officialName: "Verizon", aliases: [] },
  "WFC": { officialName: "Wells Fargo", aliases: [] },
  "WM": { officialName: "Waste Management", aliases: [] },
  "WMT": { officialName: "Walmart", aliases: [] },
  "WY": { officialName: "Weyerhaeuser", aliases: [] },
  "XOM": { officialName: "ExxonMobil", aliases: [] },
};

// Dev-time guard against the two catalogs drifting apart (Diego: "no
// mantener dos fuentes de verdad contradictorias"). Called once from
// resolveCompanyQuery.ts's module scope, dev-only (NODE_ENV !== "production"),
// so a ticker added to RADAR_CONFIRMED_PUBLISHED_TICKERS without a matching
// entry here fails loudly in local/CI builds — never silently in prod,
// where throwing on import would take down the whole search bar over a
// data-maintenance gap. A ticker missing a catalog entry still resolves
// correctly by its own ticker symbol either way (see resolveCompanyQuery's
// step 1) — this only protects name/official-name resolution, i.e. a
// newly-published ticker without an entry here just can't be found by
// name/alias yet until someone adds one, same as any of the current 53
// with no alias.
export function findMissingCatalogEntries(publishedTickers: Iterable<string>): string[] {
  const missing: string[] = [];
  for (const ticker of publishedTickers) {
    if (!RADAR_COMPANY_CATALOG[ticker]) missing.push(ticker);
  }
  return missing;
}

// Issuer-level ticker groups, 2026-12-08 GOOG audit fix: a UI decision
// about which ISSUER a ticker belongs to (e.g. "this is Alphabet, so show
// the ad-model explanation") must never be written as a literal comparison
// against a single class's ticker — `data.ticker === "GOOGL"` is false for
// GOOG even though GOOG is the exact same business, which is exactly the
// bug this fixes (confirmed live: GOOG's "Entender el negocio" rendered the
// generic fallback copy instead of Alphabet's real ad-model explanation).
// Scoped to Alphabet only — no other published ticker has a second class
// today, so no other entry is needed yet; add one here, not a new inline
// ticker check elsewhere, if that ever changes.
export const ALPHABET_ISSUER_TICKERS = new Set<string>(["GOOGL", "GOOG"]);

export function isAlphabetIssuer(ticker: string): boolean {
  return ALPHABET_ISSUER_TICKERS.has(ticker);
}
