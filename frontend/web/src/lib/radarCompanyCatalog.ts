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
  // ETN/ABB/LHX/TDG/CSX/PWR/HEI, 2026-12-24 (Nuvos Radar 200, Fase 2A,
  // Lote 5 Industrials & Aerospace). ABB and HEI are NOT in UNIVERSE —
  // ABB for a real, confirmed data-staleness reason (Nuvos's own FMP
  // feed has no ABB balance-sheet data newer than 2023-06-30, see its
  // previewContent dossier), HEI for a pure curation gap (fresh data
  // confirmed available). None of these 7 are in
  // radarConfirmedPublishedTickers.ts yet.
  "ABB": { officialName: "ABB Ltd", aliases: [] },
  "ABBV": { officialName: "AbbVie", aliases: [] },
  // ABNB/GM/LULU/ADP/DE/PNC/HSY, 2026-12-26 (Nuvos Radar 200 — final 7
  // tickers to reach 200 published companies). DE was already published
  // (v2, is_current=true) from an earlier session but never added here —
  // added now alongside the other 6 to close that gap. officialName
  // taken directly from each company's own 10-K cover page / SEC EDGAR
  // filer name. ABNB's "Airbnb" alias is confirmed in backend's
  // company_names.py; the other 6 are NOT in that file, so they get an
  // empty aliases array per the same "no inventar alias" policy as the
  // other unconfirmed-alias tickers.
  "ABNB": { officialName: "Airbnb, Inc.", aliases: ["Airbnb"] },
  // VRTX/ABT/SYK/IDXX, 2026-12-24 (Nuvos Radar 200, Fase 2A): officialName
  // taken directly from backend's UNIVERSE (screener.py); empty aliases,
  // same "no inventar alias" policy as the other 53 without a confirmed
  // one. Added here ONLY — these 4 are NOT in
  // radarConfirmedPublishedTickers.ts yet and must not be added there
  // until this lote is actually approved/published; this entry alone
  // does not make them resolvable as published (findMissingCatalogEntries
  // only flags missing entries for tickers already in that other file).
  "ABT": { officialName: "Abbott Laboratories", aliases: [] },
  "ACN": { officialName: "Accenture", aliases: [] },
  "ADBE": { officialName: "Adobe Inc.", aliases: ["Adobe"] },
  // MU/ASML/NXPI/ADI/MRVL/KLAC/CRWD/SNDK/FTNT, 2026-12-24 (Nuvos Radar
  // 200, Fase 2A, Lote 2 Technology & Semiconductors): same discipline
  // as the VRTX/ABT/SYK/IDXX entries above — officialName from
  // screener.py UNIVERSE where present, no invented aliases. ASML is
  // the one exception: it is NOT in UNIVERSE (documented gap, see its
  // previewContent dossier), so its officialName here is sourced
  // independently (ASML's own legal name) rather than from that file.
  // None of these 9 are in radarConfirmedPublishedTickers.ts yet.
  "ADI": { officialName: "Analog Devices", aliases: [] },
  "ADP": { officialName: "Automatic Data Processing, Inc.", aliases: [] },
  // Nuvos Radar 200 -> 300 expansion, Lote 1 Tecnología, 2026-12-26 (21
  // tickers: ADSK, APP, CDW, DBX, DELL, DOCU, DT, DUOL, FFIV, GRMN, MSI,
  // PINS, PTC, RDDT, ROKU, SNAP, SMCI, TTD, WDAY, ZBRA, ZETA). officialName
  // taken directly from backend's own UNIVERSE (screener.py) — all 21 are
  // present there, so no SEC EDGAR fallback was needed. aliases are empty
  // for all 21 except SMCI, whose "Super Micro" alias is confirmed in
  // backend's company_names.py (same "no inventar alias" policy as the
  // rest of this catalog). WDAY and APP's editorial dossiers (6 files:
  // main+leadership+industry each) received explicit human review before
  // this integration step, per Diego's own instruction.
  "ADSK": { officialName: "Autodesk", aliases: [] },
  // Nuvos Radar 200 -> 300 expansion, Lote 8 Utilities, 2026-12-28 (26
  // tickers: EIX, ES, ETR, EVRG, EXC, FE, LNT, PEG, PPL, WEC, NRG, AEE,
  // CMS, CNP, DTE, ED, NI, PNW, XEL, BKH, IDA, NFG, NJR, NWE, OGE, OGS).
  // officialName taken directly from backend's own UNIVERSE (screener.py)
  // for all 26 -- no SEC EDGAR fallback needed. None have a confirmed
  // alias in company_names.py, so all get an empty aliases array per the
  // same "no inventar alias" policy as the rest of this catalog.
  "AEE": { officialName: "Ameren", aliases: [] },
  "AEP": { officialName: "American Electric Power", aliases: [] },
  "AES": { officialName: "AES Corporation", aliases: [] },
  // Nuvos Radar 200 -> 300 expansion, Lote 6 Financieras, 2026-12-27 (21
  // tickers: AIG, ALLY, AMP, ARES, BEN, BR, CBOE, CFG, CG, EVR, FDS, GL,
  // IVZ, MCO, MTB, NTRS, STT, SYF, TFC, TROW, UBS). officialName for 20 of
  // the 21 taken directly from backend's own UNIVERSE (screener.py); UBS is
  // NOT in UNIVERSE (foreign-domiciled, same documented gap as ASML/NU/
  // ITUB/CCJ/SCCO/ENB/VALE), so its officialName here is sourced
  // independently (UBS Group AG's own legal name). None of these 21 have a
  // confirmed alias in company_names.py, so all get an empty aliases array
  // per the same "no inventar alias" policy as the rest of this catalog.
  "AIG": { officialName: "American International Group", aliases: [] },
  "ALB": { officialName: "Albemarle Corporation", aliases: [] },
  "ALL": { officialName: "Allstate", aliases: [] },
  "ALLY": { officialName: "Ally Financial Inc", aliases: [] },
  // AME/AOS/APTV/CMI/CTAS/CW/HII/HWM/JCI/LII/TDY/TXT, Radar 200 -> 300
  // expansion Lote 5 (Industriales/Aeroespacial), 2026-12-27. All 12
  // present in screener.py's UNIVERSE; none have a confirmed alias in
  // company_names.py, so all get an empty aliases array per the same "no
  // inventar alias" policy as the rest of this catalog. GD, LMT, and NOC
  // were part of Lote 5's original 15-ticker research list but were found
  // to already be published from an earlier Radar batch (not part of this
  // expansion) — they are deliberately NOT added here or to
  // radarConfirmedPublishedTickers.ts as part of this lote; adding their
  // own missing catalog entries is a separate, pre-existing gap out of
  // this lote's scope.
  "AMAT": { officialName: "Applied Materials", aliases: [] },
  "AME": { officialName: "AMETEK, Inc.", aliases: [] },
  "AMGN": { officialName: "Amgen", aliases: [] },
  "AMP": { officialName: "Ameriprise Financial", aliases: [] },
  "AMZN": { officialName: "Amazon", aliases: [] },
  "ANET": { officialName: "Arista Networks", aliases: [] },
  // NU/FISV/SPGI/MSCI/AON/ITUB, 2026-12-24 (Nuvos Radar 200, Fase 2A,
  // Lote 3 Financials): same discipline as the prior two lotes. NU and
  // ITUB are NOT in UNIVERSE (same documented gap as ASML) — their
  // officialName here is sourced independently. None of these 6 are in
  // radarConfirmedPublishedTickers.ts yet.
  "AON": { officialName: "Aon plc", aliases: [] },
  "AOS": { officialName: "A. O. Smith Corporation", aliases: [] },
  // CCJ/SCCO/WMB/ENB/APD/VALE/OKE, 2026-12-25 (Nuvos Radar 200, Fase
  // 2A, Lote 6 Energy, Materials & Infrastructure). CCJ, SCCO, ENB, and
  // VALE are NOT in UNIVERSE (foreign-domiciled, same documented gap as
  // ASML/NU/ITUB/ABB) — officialName sourced independently. OKE already
  // had an editorial Fase 13 "APPROVED WITH DISCLOSURE" verdict that
  // never produced real persisted content (same SYK/IDXX pattern).
  // None of these 7 are in radarConfirmedPublishedTickers.ts yet.
  // Nuvos Radar 200 -> 300 expansion, Lote 7 Energía, 2026-12-28 (11
  // tickers: APA, DVN, EOG, EQT, FANG, HAL, OVV, PSX, PR, TRGP, VLO).
  // officialName taken directly from backend's own UNIVERSE
  // (screener.py) for all 11 — no SEC EDGAR fallback needed. None have
  // a confirmed alias in company_names.py, so all get an empty aliases
  // array per the same "no inventar alias" policy as the rest of this
  // catalog.
  "APA": { officialName: "APA Corporation", aliases: [] },
  "APD": { officialName: "Air Products", aliases: [] },
  "APO": { officialName: "Apollo Global Management", aliases: [] },
  "APP": { officialName: "AppLovin", aliases: [] },
  "APTV": { officialName: "Aptiv PLC", aliases: [] },
  "ARES": { officialName: "Ares Management", aliases: [] },
  "ASML": { officialName: "ASML Holding N.V.", aliases: [] },
  "ATO": { officialName: "Atmos Energy", aliases: [] },
  "AVGO": { officialName: "Broadcom", aliases: [] },
  "AWK": { officialName: "American Water Works", aliases: [] },
  // Lote 10 Real Estate + Media + Viajes, Radar 200 -> 300 expansion,
  // 2026-12-28 (10 tickers: DHI, LEN, NVR, PHM, FOX, NWSA, NYT, CCL, HGV,
  // TNL — WBD/Warner Bros. Discovery permanently excluded from this
  // lote, delisted from Nasdaq after the Paramount Skydance acquisition
  // closed October 6, 2026; the combined entity trades as Skydance
  // Corporation, ticker SKYD, not covered here):
  // Lote 9 Materiales, Radar 200 -> 300 expansion, 2026-12-28 (10 tickers:
  // AVY, BALL, CCK, ECL, EXP, NEM, RS, RPM, STLD, VMC — X/United States
  // Steel permanently excluded from this lote, delisted from NYSE after
  // the Nippon Steel acquisition closed June 2025):
  "AVY": { officialName: "Avery Dennison", aliases: [] },
  "AXP": { officialName: "American Express", aliases: [] },
  // Nuvos Radar 200 -> 300 expansion, Lote 2 Salud/Farma/Biotech, 2026-12-26
  // (23 tickers: AZN, BAX, BDX, BIIB, BMRN, BSX, CRL, DGX, DHR, DXCM, ELV,
  // EW, GEHC, HQY, HUM, ILMN, INCY, IQV, LH, MCK, PODD, RMD, RVTY).
  // officialName taken directly from backend's own UNIVERSE (screener.py)
  // — all 23 are present there. aliases are empty for all 23: none of them
  // has a confirmed entry in backend's company_names.py, so no alias was
  // invented, same "no inventar alias" policy as the rest of this catalog.
  // KVUE was deliberately EXCLUDED from this lote and is NOT added here:
  // Kenvue was acquired by Kimberly-Clark and delisted 2026-11-02, so it
  // is no longer a tradable/researchable ticker (Diego's own decision).
  "AZN": { officialName: "AstraZeneca", aliases: [] },
  // AZO/BBY/CASY/CELH/CHD/CLX/CROX/DECK/DG/DKS/DLTR/DPZ/EL/ELF/EXPE/FND,
  // Radar 200 -> 300 expansion Lote 3 (Consumo Parte A), 2026-12-27. All
  // 16 present in screener.py's UNIVERSE; none have a confirmed alias in
  // company_names.py, so all get an empty aliases array per the same "no
  // inventar alias" policy as the rest of this catalog.
  "AZO": { officialName: "AutoZone, Inc.", aliases: [] },
  "BA": { officialName: "Boeing", aliases: [] },
  "BABA": { officialName: "Alibaba", aliases: [] },
  "BAC": { officialName: "Bank of America", aliases: [] },
  "BALL": { officialName: "Ball Corporation", aliases: [] },
  "BAX": { officialName: "Baxter International", aliases: [] },
  "BBY": { officialName: "Best Buy Co., Inc.", aliases: [] },
  // Lote 8 Real Estate, International & Other, Fase 2A, 2026-12-25
  // (INVH, INFY, BCO, DEO) — FINAL lote of the 50-company plan. INVH
  // and BCO present in screener.py's UNIVERSE; INFY and DEO absent
  // (curation gap only). INVH's zero-rows REIT/FFO-AFFO gap is a
  // confirmed structural engineering limitation, not a bug.
  "BCO": { officialName: "Brinks Co", aliases: [] },
  "BDX": { officialName: "Becton Dickinson", aliases: [] },
  "BEN": { officialName: "Franklin Resources", aliases: [] },
  "BIIB": { officialName: "Biogen", aliases: [] },
  "BKH": { officialName: "Black Hills Corp", aliases: [] },
  "BKNG": { officialName: "Booking Holdings Inc.", aliases: [] },
  "BLK": { officialName: "BlackRock", aliases: [] },
  "BMRN": { officialName: "BioMarin Pharmaceutical Inc", aliases: [] },
  "BMY": { officialName: "Bristol Myers Squibb", aliases: [] },
  "BR": { officialName: "Broadridge Financial Solutions", aliases: [] },
  "BRK-B": { officialName: "Berkshire Hathaway", aliases: ["Berkshire"] },
  "BSX": { officialName: "Boston Scientific", aliases: [] },
  // Lote 1 Consumer & Retail, Fase 2A, 2026-12-25 (ROST, TJX, YUM, CMG,
  // EBAY, KR, BURL, DRI): all 8 present in screener.py's UNIVERSE, no
  // identity-sourcing caveat needed. YUM is a documented special case —
  // zero rows ever in company_valuations (see its dossier/tests).
  "BURL": { officialName: "Burlington Stores Inc", aliases: [] },
  "BX": { officialName: "Blackstone Inc.", aliases: [] },
  "C": { officialName: "Citigroup", aliases: [] },
  "CARR": { officialName: "Carrier Global", aliases: [] },
  "CASY": { officialName: "Casey's General Stores, Inc.", aliases: [] },
  "CAT": { officialName: "Caterpillar Inc.", aliases: ["Caterpillar"] },
  "CBOE": { officialName: "Cboe Global Markets", aliases: [] },
  "CBRE": { officialName: "CBRE Group", aliases: [] },
  "CCJ": { officialName: "Cameco Corporation", aliases: [] },
  "CCK": { officialName: "Crown Holdings Inc", aliases: [] },
  "CCL": { officialName: "Carnival Corporation", aliases: [] },
  "CDNS": { officialName: "Cadence Design Systems", aliases: [] },
  "CDW": { officialName: "CDW Corporation", aliases: [] },
  "CEG": { officialName: "Constellation Energy", aliases: [] },
  "CELH": { officialName: "Celsius Holdings, Inc.", aliases: [] },
  "CFG": { officialName: "Citizens Financial Group", aliases: [] },
  "CG": { officialName: "Carlyle Group Inc", aliases: [] },
  "CHD": { officialName: "Church & Dwight Co., Inc.", aliases: [] },
  "CI": { officialName: "Cigna", aliases: [] },
  "CL": { officialName: "Colgate-Palmolive Company", aliases: [] },
  "CLX": { officialName: "The Clorox Company", aliases: [] },
  "CMCSA": { officialName: "Comcast", aliases: [] },
  "CME": { officialName: "CME Group", aliases: [] },
  "CMG": { officialName: "Chipotle Mexican Grill", aliases: [] },
  "CMS": { officialName: "CMS Energy", aliases: [] },
  "CMI": { officialName: "Cummins Inc.", aliases: [] },
  "CNP": { officialName: "CenterPoint Energy", aliases: [] },
  "COF": { officialName: "Capital One", aliases: [] },
  "COIN": { officialName: "Coinbase", aliases: [] },
  "COP": { officialName: "ConocoPhillips", aliases: [] },
  "COST": { officialName: "Costco", aliases: [] },
  "CPRT": { officialName: "Copart", aliases: [] },
  "CRL": { officialName: "Charles River Laboratories", aliases: [] },
  "CRM": { officialName: "Salesforce", aliases: [] },
  "CROX": { officialName: "Crocs, Inc.", aliases: [] },
  "CRWD": { officialName: "CrowdStrike", aliases: [] },
  "CSCO": { officialName: "Cisco", aliases: [] },
  "CSX": { officialName: "CSX Corporation", aliases: [] },
  "CTAS": { officialName: "Cintas Corporation", aliases: [] },
  "CVS": { officialName: "CVS Health", aliases: [] },
  "CVX": { officialName: "Chevron Corporation", aliases: ["Chevron"] },
  "CW": { officialName: "Curtiss-Wright Corporation", aliases: [] },
  "D": { officialName: "Dominion Energy", aliases: [] },
  "DAL": { officialName: "Delta Air Lines", aliases: [] },
  "DBX": { officialName: "Dropbox Inc", aliases: [] },
  "DE": { officialName: "Deere & Company", aliases: [] },
  "DECK": { officialName: "Deckers Outdoor Corporation", aliases: [] },
  "DELL": { officialName: "Dell Technologies", aliases: [] },
  "DEO": { officialName: "Diageo plc", aliases: [] },
  "DG": { officialName: "Dollar General Corporation", aliases: [] },
  "DGX": { officialName: "Quest Diagnostics", aliases: [] },
  "DHI": { officialName: "D. R. Horton", aliases: [] },
  "DHR": { officialName: "Danaher Corporation", aliases: [] },
  "DIS": { officialName: "Walt Disney Company (The)", aliases: ["Disney"] },
  "DKS": { officialName: "DICK'S Sporting Goods, Inc.", aliases: [] },
  "DLTR": { officialName: "Dollar Tree, Inc.", aliases: [] },
  "DOCU": { officialName: "DocuSign Inc", aliases: [] },
  "DOW": { officialName: "Dow Inc.", aliases: [] },
  "DPZ": { officialName: "Domino's Pizza, Inc.", aliases: [] },
  "DRI": { officialName: "Darden Restaurants", aliases: [] },
  "DT": { officialName: "Dynatrace Inc", aliases: [] },
  "DTE": { officialName: "DTE Energy", aliases: [] },
  "DUK": { officialName: "Duke Energy", aliases: [] },
  "DUOL": { officialName: "Duolingo", aliases: [] },
  "DVA": { officialName: "DaVita", aliases: [] },
  "DVN": { officialName: "Devon Energy", aliases: [] },
  "DXCM": { officialName: "Dexcom", aliases: [] },
  "EBAY": { officialName: "eBay Inc.", aliases: [] },
  "ECL": { officialName: "Ecolab", aliases: [] },
  "ED": { officialName: "Consolidated Edison", aliases: [] },
  "EIX": { officialName: "Edison International", aliases: [] },
  "EL": { officialName: "The Estée Lauder Companies Inc.", aliases: [] },
  "ELF": { officialName: "e.l.f. Beauty, Inc.", aliases: [] },
  "ELV": { officialName: "Elevance Health", aliases: [] },
  "ENB": { officialName: "Enbridge Inc.", aliases: [] },
  "EOG": { officialName: "EOG Resources", aliases: [] },
  "EQIX": { officialName: "Equinix", aliases: [] },
  "EQT": { officialName: "EQT Corporation", aliases: [] },
  "ES": { officialName: "Eversource Energy", aliases: [] },
  "ETN": { officialName: "Eaton Corporation", aliases: [] },
  "ETR": { officialName: "Entergy", aliases: [] },
  "EVR": { officialName: "Evercore Inc", aliases: [] },
  "EVRG": { officialName: "Evergy", aliases: [] },
  "EW": { officialName: "Edwards Lifesciences", aliases: [] },
  "EXC": { officialName: "Exelon", aliases: [] },
  "EXP": { officialName: "Eagle Materials Inc", aliases: [] },
  "EXPE": { officialName: "Expedia Group, Inc.", aliases: [] },
  "FANG": { officialName: "Diamondback Energy", aliases: [] },
  "FCX": { officialName: "Freeport-McMoRan", aliases: [] },
  "FDS": { officialName: "FactSet", aliases: [] },
  "FE": { officialName: "FirstEnergy", aliases: [] },
  "FFIV": { officialName: "F5, Inc.", aliases: [] },
  "FISV": { officialName: "Fiserv", aliases: [] },
  "FND": { officialName: "Floor & Decor Holdings, Inc.", aliases: [] },
  "FOX": { officialName: "Fox Corporation (Class B)", aliases: [] },
  // Lote 7 Media, Entertainment & Consumer, Fase 2A, 2026-12-25
  // (SPOT, OMC, FOXA, TTWO, PM): all 5 present in screener.py's
  // UNIVERSE, no identity-sourcing caveat needed for any of them.
  "FOXA": { officialName: "Fox Corporation (Class A)", aliases: [] },
  "FTNT": { officialName: "Fortinet", aliases: [] },
  "GE": { officialName: "GE Aerospace", aliases: ["GE"] },
  "GEHC": { officialName: "GE HealthCare", aliases: [] },
  "GILD": { officialName: "Gilead Sciences", aliases: [] },
  // GIS/HRL/KDP/LVS/LYV/MGM/MNST/MO/POST/RL/SAM/STZ/SYY/TPR/WSM/WYNN,
  // Radar 200 -> 300 expansion Lote 4 (Consumo Parte B), 2026-12-27. All
  // 16 present in screener.py's UNIVERSE; none have a confirmed alias in
  // company_names.py, so all get an empty aliases array per the same "no
  // inventar alias" policy as the rest of this catalog.
  "GIS": { officialName: "General Mills, Inc.", aliases: [] },
  "GL": { officialName: "Globe Life", aliases: [] },
  "GM": { officialName: "General Motors Company", aliases: [] },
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
  "GRMN": { officialName: "Garmin", aliases: [] },
  "GS": { officialName: "Goldman Sachs", aliases: [] },
  "HAL": { officialName: "Halliburton", aliases: [] },
  "HCA": { officialName: "HCA Healthcare", aliases: [] },
  "HD": { officialName: "Home Depot (The)", aliases: ["Home Depot"] },
  "HEI": { officialName: "HEICO Corporation", aliases: [] },
  "HGV": { officialName: "Hilton Grand Vacations Inc", aliases: [] },
  "HII": { officialName: "Huntington Ingalls Industries, Inc.", aliases: [] },
  "HON": { officialName: "Honeywell Technologies", aliases: [] },
  "HOOD": { officialName: "Robinhood Markets", aliases: ["Robinhood"] },
  "HQY": { officialName: "Healthequity Inc", aliases: [] },
  "HRL": { officialName: "Hormel Foods Corporation", aliases: [] },
  "HSY": { officialName: "The Hershey Company", aliases: [] },
  "HUM": { officialName: "Humana", aliases: [] },
  "HWM": { officialName: "Howmet Aerospace Inc.", aliases: [] },
  "ICE": { officialName: "Intercontinental Exchange", aliases: [] },
  "IDA": { officialName: "Idacorp Inc", aliases: [] },
  "IDXX": { officialName: "Idexx Laboratories", aliases: [] },
  "ILMN": { officialName: "Illumina Inc", aliases: [] },
  "INCY": { officialName: "Incyte", aliases: [] },
  "INFY": { officialName: "Infosys Limited", aliases: [] },
  "INTC": { officialName: "Intel", aliases: [] },
  "INTU": { officialName: "Intuit", aliases: [] },
  "INVH": { officialName: "Invitation Homes", aliases: [] },
  "IQV": { officialName: "IQVIA", aliases: [] },
  "ISRG": { officialName: "Intuitive Surgical", aliases: [] },
  "ITUB": { officialName: "Itaú Unibanco Holding", aliases: [] },
  "IVZ": { officialName: "Invesco", aliases: [] },
  "JBL": { officialName: "Jabil", aliases: [] },
  "JCI": { officialName: "Johnson Controls International plc", aliases: [] },
  "JNJ": { officialName: "Johnson & Johnson", aliases: [] },
  "JPM": { officialName: "JPMorgan Chase", aliases: ["JPMorgan"] },
  "KDP": { officialName: "Keurig Dr Pepper Inc.", aliases: [] },
  "KLAC": { officialName: "KLA Corporation", aliases: [] },
  "KMB": { officialName: "Kimberly-Clark Corporation", aliases: [] },
  "KMI": { officialName: "Kinder Morgan", aliases: [] },
  "KO": { officialName: "Coca-Cola Company (The)", aliases: ["Coca-Cola"] },
  "KR": { officialName: "Kroger", aliases: [] },
  "LEN": { officialName: "Lennar", aliases: [] },
  "LH": { officialName: "Labcorp", aliases: [] },
  "LHX": { officialName: "L3Harris Technologies", aliases: [] },
  "LII": { officialName: "Lennox International Inc.", aliases: [] },
  "LIN": { officialName: "Linde plc", aliases: [] },
  "LLY": { officialName: "Lilly (Eli)", aliases: [] },
  "LNT": { officialName: "Alliant Energy", aliases: [] },
  "LOW": { officialName: "Lowe's", aliases: [] },
  "LULU": { officialName: "lululemon athletica inc.", aliases: [] },
  "LRCX": { officialName: "Lam Research", aliases: [] },
  "LVS": { officialName: "Las Vegas Sands Corp.", aliases: [] },
  "LYB": { officialName: "LyondellBasell Industries N.V.", aliases: [] },
  "LYV": { officialName: "Live Nation Entertainment, Inc.", aliases: [] },
  "MA": { officialName: "Mastercard", aliases: [] },
  "MAR": { officialName: "Marriott International, Inc.", aliases: [] },
  "MCD": { officialName: "McDonald's", aliases: [] },
  "MCK": { officialName: "McKesson Corporation", aliases: [] },
  "MCO": { officialName: "Moody's Corporation", aliases: [] },
  "MDT": { officialName: "Medtronic", aliases: [] },
  "MELI": { officialName: "MercadoLibre", aliases: ["Mercado Libre"] },
  "META": { officialName: "Meta Platforms", aliases: ["Meta"] },
  "MGM": { officialName: "MGM Resorts International", aliases: [] },
  "MLM": { officialName: "Martin Marietta Materials, Inc.", aliases: [] },
  "MNST": { officialName: "Monster Beverage Corporation", aliases: [] },
  "MO": { officialName: "Altria Group, Inc.", aliases: [] },
  "MPC": { officialName: "Marathon Petroleum", aliases: [] },
  "MRK": { officialName: "Merck & Co.", aliases: ["Merck"] },
  "MRNA": { officialName: "Moderna", aliases: [] },
  "MRSH": { officialName: "Marsh McLennan", aliases: [] },
  "MRVL": { officialName: "Marvell Technology", aliases: [] },
  "MS": { officialName: "Morgan Stanley", aliases: [] },
  "MSCI": { officialName: "MSCI Inc.", aliases: [] },
  "MSFT": { officialName: "Microsoft", aliases: [] },
  "MSI": { officialName: "Motorola Solutions", aliases: [] },
  "MTB": { officialName: "M&T Bank", aliases: [] },
  "MU": { officialName: "Micron Technology", aliases: [] },
  "NEE": { officialName: "NextEra Energy", aliases: [] },
  "NEM": { officialName: "Newmont", aliases: [] },
  "NFG": { officialName: "National Fuel Gas Co", aliases: [] },
  "NFLX": { officialName: "Netflix", aliases: [] },
  "NI": { officialName: "NiSource", aliases: [] },
  "NJR": { officialName: "New Jersey Resources Corp", aliases: [] },
  "NKE": { officialName: "Nike, Inc.", aliases: ["Nike"] },
  "NLY": { officialName: "Annaly Capital Management Inc", aliases: [] },
  "NRG": { officialName: "NRG Energy", aliases: [] },
  "NTRS": { officialName: "Northern Trust", aliases: [] },
  "NU": { officialName: "Nu Holdings Ltd.", aliases: [] },
  "NUE": { officialName: "Nucor Corporation", aliases: [] },
  "NVDA": { officialName: "Nvidia", aliases: ["NVIDIA"] },
  "NVO": { officialName: "Novo Nordisk", aliases: [] },
  "NVR": { officialName: "NVR, Inc.", aliases: [] },
  "NWE": { officialName: "NorthWestern Energy Group Inc", aliases: [] },
  "NWSA": { officialName: "News Corp (Class A)", aliases: [] },
  "NXPI": { officialName: "NXP Semiconductors", aliases: [] },
  "NYT": { officialName: "New York Times Co", aliases: [] },
  "OGE": { officialName: "OGE Energy Corp", aliases: [] },
  "OGS": { officialName: "ONE Gas Inc", aliases: [] },
  "OKE": { officialName: "Oneok", aliases: [] },
  "OMC": { officialName: "Omnicom Group", aliases: [] },
  "ORA": { officialName: "Ormat Technologies Inc", aliases: [] },
  "ORCL": { officialName: "Oracle Corporation", aliases: ["Oracle"] },
  "ORLY": { officialName: "O'Reilly Automotive, Inc.", aliases: [] },
  "OTIS": { officialName: "Otis Worldwide", aliases: [] },
  "OVV": { officialName: "Ovintiv Inc", aliases: [] },
  "OXY": { officialName: "Occidental Petroleum", aliases: [] },
  "PANW": { officialName: "Palo Alto Networks", aliases: ["Palo Alto"] },
  "PCG": { officialName: "PG&E Corporation", aliases: [] },
  "PEG": { officialName: "Public Service Enterprise Group", aliases: [] },
  "PEP": { officialName: "PepsiCo", aliases: [] },
  "PFE": { officialName: "Pfizer", aliases: [] },
  "PG": { officialName: "The Procter & Gamble Company", aliases: [] },
  "PGR": { officialName: "Progressive Corporation", aliases: [] },
  "PHM": { officialName: "PulteGroup", aliases: [] },
  "PINS": { officialName: "Pinterest", aliases: [] },
  "PNC": { officialName: "The PNC Financial Services Group, Inc.", aliases: [] },
  "PNW": { officialName: "Pinnacle West Capital", aliases: [] },
  "PM": { officialName: "Philip Morris International", aliases: [] },
  "PLD": { officialName: "Prologis", aliases: [] },
  "PLTR": { officialName: "Palantir Technologies", aliases: ["Palantir"] },
  "PODD": { officialName: "Insulet Corporation", aliases: [] },
  "POST": { officialName: "Post Holdings, Inc.", aliases: [] },
  "PPG": { officialName: "PPG Industries, Inc.", aliases: [] },
  "PPL": { officialName: "PPL Corporation", aliases: [] },
  "PR": { officialName: "Permian Resources Corp", aliases: [] },
  "PSX": { officialName: "Phillips 66", aliases: [] },
  "PTC": { officialName: "PTC Inc.", aliases: [] },
  "PWR": { officialName: "Quanta Services", aliases: [] },
  "QCOM": { officialName: "Qualcomm", aliases: [] },
  "RCL": { officialName: "Royal Caribbean Group", aliases: [] },
  "RDDT": { officialName: "Reddit", aliases: [] },
  "REGN": { officialName: "Regeneron Pharmaceuticals", aliases: [] },
  "RL": { officialName: "Ralph Lauren Corporation", aliases: [] },
  "RMD": { officialName: "ResMed", aliases: [] },
  "RNR": { officialName: "Renaissancere Holdings Ltd", aliases: [] },
  "ROK": { officialName: "Rockwell Automation", aliases: [] },
  "ROKU": { officialName: "Roku Inc", aliases: [] },
  "ROST": { officialName: "Ross Stores", aliases: [] },
  "RPM": { officialName: "RPM International Inc", aliases: [] },
  "RS": { officialName: "Reliance Inc", aliases: [] },
  "RTX": { officialName: "RTX Corporation", aliases: [] },
  "RVTY": { officialName: "Revvity", aliases: [] },
  "SAM": { officialName: "The Boston Beer Company, Inc.", aliases: [] },
  "SBUX": { officialName: "Starbucks Corporation", aliases: [] },
  "SCCO": { officialName: "Southern Copper Corporation", aliases: [] },
  "SCHW": { officialName: "Charles Schwab Corporation", aliases: [] },
  "SHW": { officialName: "The Sherwin-Williams Company", aliases: [] },
  "SLB": { officialName: "Schlumberger", aliases: [] },
  "SMCI": { officialName: "Supermicro", aliases: ["Super Micro"] },
  "SNAP": { officialName: "Snap", aliases: [] },
  "SNDK": { officialName: "Sandisk", aliases: [] },
  "SNPS": { officialName: "Synopsys", aliases: [] },
  "SO": { officialName: "Southern Company", aliases: [] },
  "SPG": { officialName: "Simon Property Group", aliases: [] },
  "SPGI": { officialName: "S&P Global", aliases: [] },
  "SPOT": { officialName: "Spotify", aliases: [] },
  "SRE": { officialName: "Sempra", aliases: [] },
  "STLD": { officialName: "Steel Dynamics", aliases: [] },
  "STT": { officialName: "State Street Corporation", aliases: [] },
  "STZ": { officialName: "Constellation Brands, Inc.", aliases: [] },
  "SYF": { officialName: "Synchrony Financial", aliases: [] },
  "SYK": { officialName: "Stryker Corporation", aliases: [] },
  "SYY": { officialName: "Sysco Corporation", aliases: [] },
  "T": { officialName: "AT&T", aliases: [] },
  "TDG": { officialName: "TransDigm Group", aliases: [] },
  "TDY": { officialName: "Teledyne Technologies Incorporated", aliases: [] },
  "TFC": { officialName: "Truist Financial", aliases: [] },
  "TGT": { officialName: "Target Corporation", aliases: [] },
  "TJX": { officialName: "TJX Companies", aliases: [] },
  "TMO": { officialName: "Thermo Fisher Scientific", aliases: [] },
  "TMUS": { officialName: "T-Mobile US", aliases: [] },
  "TNL": { officialName: "Travel + Leisure Co", aliases: [] },
  "TPR": { officialName: "Tapestry, Inc.", aliases: [] },
  "TRGP": { officialName: "Targa Resources", aliases: [] },
  "TROW": { officialName: "T. Rowe Price", aliases: [] },
  "TSLA": { officialName: "Tesla, Inc.", aliases: ["Tesla"] },
  "TSM": { officialName: "TSMC", aliases: [] },
  "TTD": { officialName: "Trade Desk (The)", aliases: [] },
  "TTWO": { officialName: "Take-Two Interactive", aliases: [] },
  "TXN": { officialName: "Texas Instruments", aliases: [] },
  "TXT": { officialName: "Textron Inc.", aliases: [] },
  "UBER": { officialName: "Uber", aliases: [] },
  "UBS": { officialName: "UBS Group AG", aliases: [] },
  "UNH": { officialName: "UnitedHealth Group", aliases: ["UnitedHealth"] },
  "UNP": { officialName: "Union Pacific Corporation", aliases: [] },
  "UPS": { officialName: "United Parcel Service", aliases: [] },
  "USB": { officialName: "U.S. Bancorp", aliases: [] },
  "V": { officialName: "Visa Inc.", aliases: ["Visa"] },
  "VALE": { officialName: "Vale S.A.", aliases: [] },
  "VEEV": { officialName: "Veeva Systems", aliases: [] },
  "VLO": { officialName: "Valero Energy", aliases: [] },
  "VMC": { officialName: "Vulcan Materials Company", aliases: [] },
  "VRTX": { officialName: "Vertex Pharmaceuticals", aliases: [] },
  "VST": { officialName: "Vistra Corp.", aliases: [] },
  "VZ": { officialName: "Verizon", aliases: [] },
  "WDAY": { officialName: "Workday, Inc.", aliases: [] },
  "WEC": { officialName: "WEC Energy Group", aliases: [] },
  "WFC": { officialName: "Wells Fargo", aliases: [] },
  "WM": { officialName: "Waste Management", aliases: [] },
  "WMB": { officialName: "Williams Companies", aliases: [] },
  "WMT": { officialName: "Walmart", aliases: [] },
  "WSM": { officialName: "Williams-Sonoma, Inc.", aliases: [] },
  "WY": { officialName: "Weyerhaeuser", aliases: [] },
  "WYNN": { officialName: "Wynn Resorts, Limited", aliases: [] },
  "XEL": { officialName: "Xcel Energy", aliases: [] },
  "XOM": { officialName: "ExxonMobil", aliases: [] },
  "YUM": { officialName: "Yum! Brands", aliases: [] },
  "ZBRA": { officialName: "Zebra Technologies", aliases: [] },
  "ZETA": { officialName: "Zeta Global Holdings Corp", aliases: [] },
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
