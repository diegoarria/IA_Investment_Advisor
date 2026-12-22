// Nuvos Radar — confirmed-published safety net (2026-12-05 incident).
//
// Root cause of the incident this exists to close: on 2026-12-05, the
// live backend's shared Supabase client went stale (same class of bug as
// the earlier Railway stale-process RLS incident) and the public
// `/api/qualitative-content/{ticker}` endpoint started answering every
// request with a technically-successful HTTP 200 + an empty body — not
// an error, so getWithRetry's retry logic never triggered, and
// useRadarJourneyQualifies (correctly, by its own design) read that as
// "this ticker genuinely has no published content" for EVERY ticker,
// including all 104 real, confirmed-published ones. The gate did exactly
// what it was built to do; the data source lied to it. A Railway redeploy
// fixed the live symptom, but nothing stopped that exact failure mode
// from recurring and silently sending all 104 tickers back to the old
// single-diagnostic screen again the next time the backend's Supabase
// client goes stale.
//
// This is the second, independent line of defense: a snapshot of tickers
// CONFIRMED published as of the date below. useRadarJourneyQualifies
// checks this list FIRST — if a ticker is on it, the Radar journey is
// guaranteed regardless of what the live content-check call does. A
// ticker here can never again be bounced to the old screen by a content-
// check outage, a stale backend process, a rate limit, or any other live-
// call failure — only a real code change to this file removes that
// guarantee, never a runtime condition. A ticker published AFTER this
// snapshot and not yet listed here still works exactly as before (the
// live check alone) until the next time this list is refreshed.
//
// Maintenance: after publishing new tickers (or unpublishing any), update
// this list to match the real current state of company_qualitative_content
// (ticker, review_status='published', is_current=true, non-empty
// business_model_summary). It intentionally does NOT update itself at
// runtime — that would reintroduce the same single-point-of-failure this
// file exists to eliminate.
//
// Snapshot taken: 2026-12-05, re-verified directly against production
// Supabase immediately before being committed. 104 tickers.
// Refreshed 2026-12-16: added the 6 Materials-batch tickers published this
// session (ALB, LYB, MLM, NUE, PPG, SHW) — confirmed published/is_current
// in production via the admin publish flow immediately before this update.
// Refreshed again 2026-12-16: added the 4 Consumer Staples-batch tickers
// (CL, KMB, PG, TGT) — confirmed published/is_current in production
// immediately before this update.
// Refreshed again 2026-12-16: added the 4 Consumer Discretionary-batch
// tickers (BKNG, MAR, ORLY, SBUX) — confirmed published/is_current in
// production immediately before this update.
// Refreshed again 2026-12-22: added the 6 Financials-batch tickers
// (MS, C, USB, CME, BX, ALL) — confirmed published/is_current in
// production immediately before this update.
// Refreshed again 2026-12-22: added the 5 Technology-batch tickers
// (CSCO, AMAT, INTU, SNPS, CDNS) — confirmed published/is_current in
// production immediately before this update.
// Refreshed again 2026-12-22: added the 5 Healthcare-batch tickers
// (AMGN, GILD, REGN, BMY, CVS) — confirmed published/is_current in
// production immediately before this update.
// Refreshed again 2026-12-22: added the 3 Energy-batch tickers
// (COP, SLB, MPC) — confirmed published/is_current in production
// immediately before this update.
// Refreshed again 2026-12-22: added the 3 Communication Services-batch
// tickers (CMCSA, T, TMUS) — confirmed published/is_current in production
// immediately before this update.
// Refreshed again 2026-12-22: added the 3 Utilities-batch tickers
// (DUK, AEP, SRE) — confirmed published/is_current in production
// immediately before this update.
// Refreshed again 2026-12-22: added the 1 Real Estate-batch ticker
// (CBRE) — confirmed published/is_current in production immediately
// before this update.
// 144 tickers total (104 + 6 + 4 + 4 + 6 + 5 + 5 + 3 + 3 + 3 + 1; GOOG below
// is an additional entry via alias, see its own note).
// GOOG (Alphabet Class C), added 2026-12-08: unlike the other 104, GOOG has
// no row of its own in `company_qualitative_content` — it doesn't need one.
// `qualitativeContentApi.get` (src/lib/api.ts) reads GOOGL's real published
// row for GOOG by design (same issuer, same business/leadership/industry/
// risk research — Diego: "no dupliques artificialmente el análisis de
// Alphabet"), so GOOG satisfies this list's real qualification criterion
// (a real, published, non-empty business_model_summary reachable for this
// ticker) exactly as the other 104 do, just via that one documented alias
// instead of its own row. Listing it here gives GOOG the same resilience
// guarantee against a content-endpoint outage that GOOGL and the other 103
// already have — removing it would only reintroduce that single point of
// failure for GOOG, never change what data it shows.
export const RADAR_CONFIRMED_PUBLISHED_TICKERS = new Set<string>([
  "AAPL", "ABBV", "ACN", "ADBE", "AEP", "AES", "ALB", "ALL", "AMAT", "AMGN", "AMZN", "ANET", "APO", "ATO", "AVGO",
  "AWK", "AXP", "BA", "BABA", "BAC", "BKNG", "BLK", "BMY", "BRK-B", "BX", "C", "CARR", "CAT", "CBRE", "CDNS", "CEG",
  "CI", "CL", "CMCSA", "CME", "COF", "COIN", "COP", "COST", "CPRT", "CRM", "CSCO", "CVS", "CVX", "D", "DAL", "DIS",
  "DOW", "DUK", "DVA", "EQIX", "FCX", "GE", "GILD", "GOOG", "GOOGL", "GS", "HCA", "HD", "HON",
  "HOOD", "ICE", "INTC", "INTU", "ISRG", "JBL", "JNJ", "JPM", "KMB", "KMI", "KO", "LIN",
  "LLY", "LOW", "LRCX", "LYB", "MA", "MAR", "MCD", "MDT", "MELI", "META", "MLM", "MPC", "MRK", "MRNA",
  "MRSH", "MS", "MSFT", "NEE", "NFLX", "NKE", "NLY", "NUE", "NVDA", "NVO", "ORA", "ORCL", "ORLY",
  "OTIS", "OXY", "PANW", "PCG", "PEP", "PFE", "PG", "PGR", "PLD", "PLTR", "PPG", "QCOM",
  "RCL", "REGN", "RNR", "ROK", "RTX", "SBUX", "SCHW", "SHW", "SLB", "SNPS", "SO", "SPG", "SRE", "T", "TGT", "TMO", "TMUS", "TSLA", "TSM",
  "TXN", "UBER", "UNH", "UNP", "UPS", "USB", "V", "VEEV", "VST", "VZ", "WFC",
  "WM", "WMT", "WY", "XOM",
]);

export function isConfirmedPublishedTicker(ticker: string | null): boolean {
  if (!ticker) return false;
  return RADAR_CONFIRMED_PUBLISHED_TICKERS.has(ticker.trim().toUpperCase());
}
