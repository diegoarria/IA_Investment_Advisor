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
// Refreshed again 2026-12-25: added the 47 tickers published this session
// as part of the Nuvos Radar 200 Fase 2C rollout (Healthcare: ABT, IDXX,
// SYK, VRTX; Technology: ADI, ASML, CRWD, FTNT, KLAC, MRVL, MU, NXPI,
// SNDK; Financials: AON, FISV, ITUB, MSCI, NU, SPGI; Industrials &
// Aerospace: CSX, ETN, HEI, LHX, PWR, TDG; Energy/Materials/Infra: APD,
// CCJ, ENB, OKE, SCCO, VALE, WMB; Media/Entertainment/Consumer: FOXA, OMC,
// PM, SPOT, TTWO; Consumer & Retail: BURL, CMG, DRI, EBAY, KR, ROST, TJX;
// Real Estate/International: BCO, DEO, INFY) — confirmed published/
// is_current in production immediately before this update, each with
// exactly 2 rows (v1 draft superseded, v2 published/is_current=true), no
// anomalies. ABB, YUM, and INVH were explicitly excluded from this batch
// (real, confirmed technical blockers — data staleness, zero valuation
// rows, and no REIT/FFO-AFFO model respectively) and have zero rows in
// company_qualitative_content; they must NOT be added here until those
// are resolved and a separate publish is authorized.
// Refreshed again 2026-12-25: added YUM. Its zero-rows blocker was
// root-caused (never reached by the paused 927-ticker backfill, not a
// silent pipeline failure) and resolved — a real valuation was computed
// and persisted (validation_status=valid, intrinsic_value_usd=287.39),
// then its qualitative content went through create_draft -> mark_reviewed
// -> publish_version (v1 reviewed superseded, v2 published/is_current=
// true) — confirmed published/is_current in production immediately
// before this update. ABB and INVH remain excluded (ABB: data-provider
// staleness, unfixable now; INVH: no REIT/FFO-AFFO model, future
// initiative) — do NOT add them here.
// Refreshed again 2026-12-26: added the final 7 tickers (ABNB, GM, LULU,
// ADP, DE, PNC, HSY) picked to close out the Nuvos Radar 200 target.
// ABNB/GM/LULU/ADP/PNC/HSY were published this session (draft -> reviewed
// -> published, v2, is_current=true, confirmed via mark_reviewed/
// publish_version's own return values immediately before this update).
// DE was already published (v2, is_current=true) from an earlier session
// but had never been added to this list or to radarCompanyCatalog.ts —
// both gaps closed now. All 7 already had a real, valid persisted
// valuation (company_valuations, validation_status=valid) before their
// editorial content was authorized, same ordering discipline as prior
// batches. 200 tickers total (193 + 7 new - 0 removed).
// Refreshed again 2026-12-26: added 21 tickers from the Radar 200 -> 300
// expansion's Lote 1 Tecnología (ADSK, APP, CDW, DBX, DELL, DOCU, DT, DUOL,
// FFIV, GRMN, MSI, PINS, PTC, RDDT, ROKU, SNAP, SMCI, TTD, WDAY, ZBRA,
// ZETA) — each independently re-verified directly against production
// Supabase (version=2, review_status='published', is_current=true,
// non-empty business_model_summary) immediately before this update, not
// inferred from the earlier editorial-review approval alone. WDAY and
// APP's full 6-file editorial dossiers additionally received explicit
// human review before this list was touched. 221 tickers total (200 + 21
// new - 0 removed).
// Refreshed again 2026-12-26: added 23 tickers from the Radar 200 -> 300
// expansion's Lote 2 Salud/Farma/Biotech (AZN, BAX, BDX, BIIB, BMRN, BSX,
// CRL, DGX, DHR, DXCM, ELV, EW, GEHC, HQY, HUM, ILMN, INCY, IQV, LH, MCK,
// PODD, RMD, RVTY) — each independently re-verified directly against
// production Supabase (version=2, review_status='published', is_current=
// true, non-empty business_model_summary) immediately before this update,
// not inferred from the earlier editorial-review approval alone. KVUE was
// deliberately EXCLUDED from this lote and is NOT added here: Kenvue was
// acquired by Kimberly-Clark and delisted 2026-11-02, so it is no longer a
// tradable/researchable ticker (Diego's own decision, 2026-12-26). 244
// tickers total (221 + 23 new - 0 removed).
// Refreshed again 2026-12-27: added 16 tickers from the Radar 200 -> 300
// expansion's Lote 3 Consumo Parte A (AZO, BBY, CASY, CELH, CHD, CLX,
// CROX, DECK, DG, DKS, DLTR, DPZ, EL, ELF, EXPE, FND) — each independently
// re-verified directly against production Supabase (version=2,
// review_status='published', is_current=true, non-empty
// business_model_summary) immediately before this update, not inferred
// from the earlier editorial-review approval alone. 260 tickers total
// (244 + 16 new - 0 removed).
// Refreshed again 2026-12-27: added 16 tickers from the Radar 200 -> 300
// expansion's Lote 4 Consumo Parte B (GIS, HRL, KDP, LVS, LYV, MGM, MNST,
// MO, POST, RL, SAM, STZ, SYY, TPR, WSM, WYNN) — each independently
// re-verified directly against production Supabase (version=2,
// review_status='published', is_current=true, non-empty
// business_model_summary) immediately before this update, not inferred
// from the earlier editorial-review approval alone. 276 tickers total
// (260 + 16 new - 0 removed).
// Refreshed again 2026-12-27: added 12 tickers from the Radar 200 -> 300
// expansion's Lote 5 Industriales/Aeroespacial (AME, AOS, APTV, CMI, CTAS,
// CW, HII, HWM, JCI, LII, TDY, TXT) — each independently re-verified
// directly against production Supabase (version=2, review_status=
// 'published', is_current=true, non-empty business_model_summary)
// immediately before this update, not inferred from the earlier
// editorial-review approval alone. GD, LMT, and NOC were part of Lote 5's
// original 15-ticker research list but were found to already be published
// from an earlier Radar batch, before this expansion plan started, and
// were never added to this list or to radarCompanyCatalog.ts — that is a
// separate, pre-existing gap out of this lote's scope, not something this
// refresh touches. 288 tickers total (276 + 12 new - 0 removed).
// Refreshed again 2026-12-28: added 21 tickers from the Radar 200 -> 300
// expansion's Lote 6 Financieras (AIG, ALLY, AMP, ARES, BEN, BR, CBOE, CFG,
// CG, EVR, FDS, GL, IVZ, MCO, MTB, NTRS, STT, SYF, TFC, TROW, UBS) — each
// independently re-verified directly against production Supabase
// (review_status='published', is_current=true, non-empty
// business_model_summary) immediately before this update, not inferred
// from the earlier editorial-review approval alone. Published version
// numbers vary per ticker (v3 for 12 of them, v4 for the other 9) because
// a substantive content-accuracy review caught real factual errors in 10
// of the 21 (wrong dates, conflated figures, an overstated litigation
// claim, etc.) that were fixed and re-synced before publishing, and
// because a review agent briefly, erroneously wrote unauthorized stray
// draft versions for 9 tickers directly to Supabase — those stray
// versions were never reviewed or published and are superseded by the
// versions actually published here. 309 tickers total (288 + 21 new - 0
// removed).
// Refreshed again 2026-12-28: added 11 tickers from the Radar 200 -> 300
// expansion's Lote 7 Energía (APA, DVN, EOG, EQT, FANG, HAL, OVV, PSX, PR,
// TRGP, VLO) — each independently re-verified directly against production
// Supabase (v1 reviewed superseded, v2 published/is_current=true,
// non-empty business_model_summary) immediately before this update, not
// inferred from the earlier editorial-review approval alone. 320 tickers
// total (309 + 11 new - 0 removed).
// Refreshed again 2026-12-28: added 26 tickers from the Radar 200 -> 300
// expansion's Lote 8 Utilities (EIX, ES, ETR, EVRG, EXC, FE, LNT, PEG,
// PPL, WEC, NRG, AEE, CMS, CNP, DTE, ED, NI, PNW, XEL, BKH, IDA, NFG,
// NJR, NWE, OGE, OGS) — each independently re-verified directly against
// production Supabase (v1 reviewed superseded, v2 published/is_current=
// true, non-empty business_model_summary) immediately before this
// update, not inferred from the earlier editorial-review approval
// alone. BKH and NWE's shared pending-merger narrative was cross-
// checked between their two stored rows and confirmed consistent. 346
// tickers total (320 + 26 new - 0 removed).
// Refreshed again 2026-12-28: added 10 tickers from the Radar 200 -> 300
// expansion's Lote 9 Materiales (AVY, BALL, CCK, ECL, EXP, NEM, RS, RPM,
// STLD, VMC). X (United States Steel) was permanently excluded from this
// lote and never added here: Nippon Steel completed its acquisition and
// the ticker was delisted from NYSE in June 2025, so it is no longer a
// publicly traded company this list can point to. Each of the 10 added
// tickers was independently re-verified directly against production
// Supabase (v1 reviewed superseded, v2 published/is_current=true,
// non-empty business_model_summary) immediately before this update. 356
// tickers total (346 + 10 new - 0 removed).
// Refreshed again 2026-12-28: added 10 tickers from the Radar 200 -> 300
// expansion's Lote 10 Real Estate + Media + Viajes (DHI, LEN, NVR, PHM,
// FOX, NWSA, NYT, CCL, HGV, TNL) — the final lote of this expansion
// round. WBD (Warner Bros. Discovery) was permanently excluded and
// never added here: Paramount Skydance completed its acquisition and
// WBD was delisted from Nasdaq on October 6, 2026; the combined entity
// trades as Skydance Corporation (ticker SKYD), a different company not
// covered by this list. Each of the 10 added tickers was independently
// re-verified directly against production Supabase (v1 reviewed
// superseded, v2 published/is_current=true, non-empty
// business_model_summary) immediately before this update. 366 tickers
// total (356 + 10 new - 0 removed).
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
  "AAPL", "ABBV", "ABNB", "ABT", "ACN", "ADBE", "ADI", "ADP", "ADSK", "AEE", "AEP", "AES", "AIG", "ALB", "ALL",
  "ALLY", "AMAT", "AME", "AMGN", "AMP", "AMZN", "ANET", "AON", "AOS", "APA", "APD", "APO", "APP", "APTV", "ARES",
  "ASML", "ATO", "AVGO", "AVY", "AWK", "AXP", "AZN", "AZO", "BA", "BABA", "BAC", "BALL", "BAX", "BBY", "BCO",
  "BDX", "BEN", "BIIB", "BKH", "BKNG", "BLK", "BMRN", "BMY", "BR", "BRK-B", "BSX", "BURL", "BX", "C", "CARR",
  "CASY", "CAT", "CBOE", "CBRE", "CCJ", "CCK", "CCL", "CDNS", "CDW", "CEG", "CELH", "CFG", "CG", "CHD", "CI",
  "CL", "CLX", "CMCSA", "CME", "CMG", "CMI", "CMS", "CNP", "COF", "COIN", "COP", "COST", "CPRT", "CRL", "CRM",
  "CROX", "CRWD", "CSCO", "CSX", "CTAS", "CVS", "CVX", "CW", "D", "DAL", "DBX", "DE", "DECK", "DELL", "DEO",
  "DG", "DGX", "DHI", "DHR", "DIS", "DKS", "DLTR", "DOCU", "DOW", "DPZ", "DRI", "DT", "DTE", "DUK", "DUOL",
  "DVA", "DVN", "DXCM", "EBAY", "ECL", "ED", "EIX", "EL", "ELF", "ELV", "ENB", "EOG", "EQIX", "EQT", "ES",
  "ETN", "ETR", "EVR", "EVRG", "EW", "EXC", "EXP", "EXPE", "FANG", "FCX", "FDS", "FE", "FFIV", "FISV", "FND",
  "FOX", "FOXA", "FTNT", "GE", "GEHC", "GILD", "GIS", "GL", "GM", "GOOG", "GOOGL", "GRMN", "GS", "HAL", "HCA",
  "HD", "HEI", "HGV", "HII", "HON", "HOOD", "HQY", "HRL", "HSY", "HUM", "HWM", "ICE", "IDA", "IDXX", "ILMN",
  "INCY", "INFY", "INTC", "INTU", "IQV", "ISRG", "ITUB", "IVZ", "JBL", "JCI", "JNJ", "JPM", "KDP", "KLAC", "KMB",
  "KMI", "KO", "KR", "LEN", "LH", "LHX", "LII", "LIN", "LLY", "LNT", "LOW", "LRCX", "LULU", "LVS", "LYB",
  "LYV", "MA", "MAR", "MCD", "MCK", "MCO", "MDT", "MELI", "META", "MGM", "MLM", "MNST", "MO", "MPC", "MRK",
  "MRNA", "MRSH", "MRVL", "MS", "MSCI", "MSFT", "MSI", "MTB", "MU", "NEE", "NEM", "NFG", "NFLX", "NI", "NJR",
  "NKE", "NLY", "NRG", "NTRS", "NU", "NUE", "NVDA", "NVO", "NVR", "NWE", "NWSA", "NXPI", "NYT", "OGE", "OGS",
  "OKE", "OMC", "ORA", "ORCL", "ORLY", "OTIS", "OVV", "OXY", "PANW", "PCG", "PEG", "PEP", "PFE", "PG", "PGR",
  "PHM", "PINS", "PLD", "PLTR", "PM", "PNC", "PNW", "PODD", "POST", "PPG", "PPL", "PR", "PSX", "PTC", "PWR",
  "QCOM", "RCL", "RDDT", "REGN", "RL", "RMD", "RNR", "ROK", "ROKU", "ROST", "RPM", "RS", "RTX", "RVTY", "SAM",
  "SBUX", "SCCO", "SCHW", "SHW", "SLB", "SMCI", "SNAP", "SNDK", "SNPS", "SO", "SPG", "SPGI", "SPOT", "SRE", "STLD",
  "STT", "STZ", "SYF", "SYK", "SYY", "T", "TDG", "TDY", "TFC", "TGT", "TJX", "TMO", "TMUS", "TNL", "TPR",
  "TRGP", "TROW", "TSLA", "TSM", "TTD", "TTWO", "TXN", "TXT", "UBER", "UBS", "UNH", "UNP", "UPS", "USB", "V",
  "VALE", "VEEV", "VLO", "VMC", "VRTX", "VST", "VZ", "WDAY", "WEC", "WFC", "WM", "WMB", "WMT", "WSM", "WY",
  "WYNN", "XEL", "XOM", "YUM", "ZBRA", "ZETA",
]);

export function isConfirmedPublishedTicker(ticker: string | null): boolean {
  if (!ticker) return false;
  return RADAR_CONFIRMED_PUBLISHED_TICKERS.has(ticker.trim().toUpperCase());
}
