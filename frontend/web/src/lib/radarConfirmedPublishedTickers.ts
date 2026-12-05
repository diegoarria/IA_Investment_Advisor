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
export const RADAR_CONFIRMED_PUBLISHED_TICKERS = new Set<string>([
  "AAPL", "ABBV", "ACN", "ADBE", "AES", "AMZN", "ANET", "APO", "ATO", "AVGO",
  "AWK", "AXP", "BA", "BABA", "BAC", "BLK", "BRK-B", "CARR", "CAT", "CEG",
  "CI", "COF", "COIN", "COST", "CPRT", "CRM", "CVX", "D", "DAL", "DIS",
  "DOW", "DVA", "EQIX", "FCX", "GE", "GOOGL", "GS", "HCA", "HD", "HON",
  "HOOD", "ICE", "INTC", "ISRG", "JBL", "JNJ", "JPM", "KMI", "KO", "LIN",
  "LLY", "LOW", "LRCX", "MA", "MCD", "MDT", "MELI", "META", "MRK", "MRNA",
  "MRSH", "MSFT", "NEE", "NFLX", "NKE", "NLY", "NVDA", "NVO", "ORA", "ORCL",
  "OTIS", "OXY", "PANW", "PCG", "PEP", "PFE", "PGR", "PLD", "PLTR", "QCOM",
  "RCL", "RNR", "ROK", "RTX", "SCHW", "SO", "SPG", "TMO", "TSLA", "TSM",
  "TXN", "UBER", "UNH", "UNP", "UPS", "V", "VEEV", "VST", "VZ", "WFC",
  "WM", "WMT", "WY", "XOM",
]);

export function isConfirmedPublishedTicker(ticker: string | null): boolean {
  if (!ticker) return false;
  return RADAR_CONFIRMED_PUBLISHED_TICKERS.has(ticker.trim().toUpperCase());
}
