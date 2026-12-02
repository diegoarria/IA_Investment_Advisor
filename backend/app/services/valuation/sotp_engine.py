"""
Sum-of-the-Parts (SOTP) Fair Value Engine — conglomerate holdings only.

Built 2026-12-02 for Berkshire Hathaway (BRK-B), after the GQV/residual-
income engine (financial_engine.py's build_financial_fair_value) landed
BRK-B in `under_review`: `_roe_coverage_gate` requires >=3 real peers with
usable ROE in the same `industry` bucket, and BRK-B's "Multi-Sector
Holdings" industry has exactly one other member (JEF) — a true
conglomerate will essentially never clear that gate, no matter how often
it's recomputed. That gate is still correct for every OTHER financial-
sector ticker; this module exists alongside it, not instead of it.

THIS IS A COMPLEMENTARY ESTIMATE, NEVER A REPLACEMENT. It is persisted to
its own `sotp_estimate` column (migration 130), never to
`intrinsic_value_usd`/`assumptions`/`validation_status` — those stay
whatever the existing GQV/residual-income engine produced. See
persist_sotp_estimate() below.

Methodology (Berkshire Hathaway's FY2025 10-K, SEC EDGAR CIK 1067983,
accession 0001193125-26-083899 — segment figures below are a DATED
SNAPSHOT from that filing, re-verified twice during this session's
research; there is no live per-filing segment scraper yet, so these
constants need a manual refresh at the next annual filing, not an
automatic one):

    SOTP_equity = Insurance_and_Other_book_value          (fixed, all scenarios)
                + [BNSF_EBITDA * BNSF_peer_multiple - BNSF_segment_debt]
                + [BHE_EBITDA  * BHE_peer_multiple  - BHE_segment_debt]
                - Consolidated_deferred_tax_liability     (fixed, all scenarios)

Why "Insurance and Other" stays ONE undivided book-value term: Berkshire's
balance sheet (R2.htm of the same 10-K) only splits assets/liabilities two
ways — "Insurance and Other" vs. "Railroad, Utilities and Energy". A finer,
six-way split (Insurance Group / Manufacturing / Service & Retailing /
McLane / Pilot / Corporate&Eliminations) exists ONLY for GROSS identifiable
assets (R138.htm), never for liabilities — so there is no real, disclosed
way to carve Insurance's own book equity apart from Manufacturing/Retail/
McLane/Pilot's without fabricating a liability allocation. An earlier
research pass this session tried to use the gross six-way asset split as a
cross-check and got it wrong (misattributed a goodwill add-back inconsistently
across segments); independently re-verified against the real filing and
corrected before this module was written. Splitting it further here would
repeat that mistake with actual persisted numbers — don't.

Why BNSF/BHE get a real peer multiple and nothing else does: they are the
only two segments with (a) genuine, named, currently-`valid` public peers
in this system's own `company_valuations` (UNP/CSX for BNSF; SO/NEE/D for
BHE) and (b) segment-level EBITDA actually disclosed by Berkshire (pre-tax
earnings + interest expense + D&A, all per-segment, from the same 10-K's
"Additional tabular disclosures" note). Insurance has only ONE usable real
peer today (PGR; CB is `insufficient_data`) — below this codebase's
`_MIN_PEERS_FOR_BENCHMARK` of 3, and below even the relaxed 2-peer bar this
module itself requires for BNSF/BHE — so it stays at book value, not a
guessed multiple. The Manufacturing/Retail/McLane/Pilot cluster has no
clean public comp set at all. Result: ~93% of book equity carries NO
earnings-based premium, so this estimate behaves as a conservative,
book-anchored FLOOR, not a complete earnings-based valuation — see
`SOTP_METHODOLOGY_NOTE_ES` below, which must be surfaced wherever this
number is shown.

No `max(book_value, multiple_value)` anywhere in this module: that was an
earlier draft's unjustified upward-bias heuristic, explicitly rejected.
The rule is always: use a peer-derived multiple when a segment clears the
peer/data bar, otherwise book value — never both, never pick-the-bigger.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Optional

from app.core.database import get_supabase, run_query
from app.services.financial_data_service import get_company_profile_fmp, get_financials

logger = logging.getLogger(__name__)


class SotpNotEligibleError(Exception):
    """Raised when a ticker doesn't clear the conglomerate-SOTP gate —
    callers must treat this as "not applicable", never fall back to
    silently reusing another ticker's segment shape or numbers."""


# ---------------------------------------------------------------------------
# Eligibility gate
# ---------------------------------------------------------------------------

# Real, checkable classification — NOT a bare ticker hardcode gating the
# whole feature. The actual gate (`_is_conglomerate_with_real_segments`)
# requires BOTH `industry == "Multi-Sector Holdings"` (data-driven, from
# UNIVERSE) AND that the ticker's own segment disclosure be present in this
# table with >=2 real, separable, non-financial-services operating
# segments. Today there is no live segment-note scraper, so membership here
# is itself the result of a real, cited, manual filing read per ticker —
# NOT an assumption that every "Multi-Sector Holdings" ticker qualifies.
#
# JEF was checked for real (SEC EDGAR, CIK 0000096223, accession
# 0000096223-26-000009, FY2025 10-K, Note 22 "Segment Reporting", R34.htm):
# it discloses exactly two segments, "Investment Banking and Capital
# Markets" and "Asset Management" — both financial-services lines of
# business, no railroad/utility/manufacturer/retailer anywhere. JEF does
# NOT qualify and is deliberately absent from this table.
_KNOWN_CONGLOMERATE_SEGMENT_PROFILES: dict[str, dict] = {
    "BRK-B": {
        "source": "Berkshire Hathaway Inc. FY2025 10-K, SEC EDGAR CIK 1067983, "
                   "accession 0001193125-26-083899",
        "segment_data_as_of": "2025-12-31",
        "real_non_financial_segments": ["BNSF (Railroad)", "BHE (Utilities/Energy)",
                                         "Manufacturing", "Service and Retailing",
                                         "Pilot", "McLane"],
    },
}


def _is_conglomerate_with_real_segments(ticker: str, industry: Optional[str]) -> bool:
    """Real gate, not a loophole: requires the UNIVERSE-sourced `industry`
    to be exactly "Multi-Sector Holdings" AND the ticker to have a real,
    manually-verified segment profile on file with >=2 non-financial
    operating segments. A ticker sharing the industry bucket (e.g. JEF)
    but failing the segment check returns False and must fall through to
    the existing legacy_dcf_or_financial_sector/_roe_coverage_gate path
    unchanged — never inherit BRK-B's formula or numbers."""
    if industry != "Multi-Sector Holdings":
        return False
    profile = _KNOWN_CONGLOMERATE_SEGMENT_PROFILES.get(ticker.upper())
    if not profile:
        return False
    return len(profile.get("real_non_financial_segments", [])) >= 2


# ---------------------------------------------------------------------------
# BRK-B's sourced segment inputs (dated snapshot — see module docstring)
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class _SegmentFinancials:
    pretax_earnings_musd: float
    interest_expense_musd: float
    da_musd: float
    segment_debt_musd: float
    peer_tickers: tuple[str, ...]

    @property
    def ebitda_musd(self) -> float:
        return self.pretax_earnings_musd + self.interest_expense_musd + self.da_musd


# Source: Berkshire Hathaway FY2025 10-K, SEC EDGAR CIK 1067983, accession
# 0001193125-26-083899 — R136.htm ("Business segment data - Earnings data")
# and R138.htm ("Additional tabular disclosures"), independently verified
# twice via direct fetch this session. $ millions.
_BRK_B_BNSF = _SegmentFinancials(
    pretax_earnings_musd=7_175.0, interest_expense_musd=1_098.0, da_musd=2_722.0,
    segment_debt_musd=24_062.0, peer_tickers=("UNP", "CSX"),
)
_BRK_B_BHE = _SegmentFinancials(
    pretax_earnings_musd=2_342.0, interest_expense_musd=2_642.0, da_musd=4_220.0,
    segment_debt_musd=59_256.0, peer_tickers=("SO", "NEE", "D"),
)
# Balance sheet (R2.htm), same filing: Insurance & Other net assets =
# 976,000 (assets) - 305,937 (liabilities excl. deferred tax) = 670,063.
# Consolidated deferred income taxes = 86,955. Control-case tie-out already
# confirmed exact: 670,063 + 136,595 (Railroad/Utilities/Energy net assets,
# book-only) - 86,955 = 719,703 = Berkshire's real reported total
# shareholders' equity (incl. noncontrolling interests) for FY2025.
_BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD = 670_063.0
_BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD = 86_955.0
_BRK_B_SEGMENT_DATA_SOURCE = (
    "Berkshire Hathaway Inc. FY2025 10-K, SEC EDGAR CIK 1067983, "
    "accession 0001193125-26-083899 (period 2025-12-31)"
)

# Share count — most recent real, audited figure. Deliberately the Q3 2026
# 10-Q (SEC EDGAR accession 0001193125-26-452412, filed 2026-11-09, period
# 2026-09-30, cover page as of 2026-10-28), NOT the older FY2025 10-K count
# (2,157,335,139) and NOT FMP's live-implied count — confirmed this session
# that `get_company_profile_fmp("BRK-B")` has no reliable `shareOutstanding`
# for this dual-class ticker (FMP's own market-cap-implied count drifts
# ~0.9% below the real 10-Q figure in just ~5 weeks, far faster than
# Berkshire's actual disclosed buyback pace — provider imprecision for a
# dual-class stock, not a new fact).
_BRK_B_CLASS_A_SHARES = 480_476
_BRK_B_CLASS_B_SHARES = 1_403_805_594
_BRK_B_CLASS_A_TO_B_RATIO = 1_500
_BRK_B_SHARE_COUNT_SOURCE = (
    "Berkshire Hathaway Inc. Form 10-Q, SEC EDGAR CIK 1067983, "
    "accession 0001193125-26-452412, period 2026-09-30, filed 2026-11-09 "
    "(cover page as of 2026-10-28)"
)


def _class_b_equivalent_shares() -> int:
    return _BRK_B_CLASS_A_SHARES * _BRK_B_CLASS_A_TO_B_RATIO + _BRK_B_CLASS_B_SHARES


SOTP_METHODOLOGY_NOTE_ES = (
    "Esta es una estimación complementaria de 'suma de partes', anclada "
    "principalmente a valor en libros. El 93% del capital contable de "
    "Berkshire (Seguros, Manufactura, Servicios/Retail, McLane y Pilot) no "
    "tiene suficientes comparables públicos reales para aplicarle un "
    "múltiplo de ganancias, así que se valora a su valor en libros tal "
    "cual. Solo BNSF y BHE (19% del capital) reciben un múltiplo real. Por "
    "diseño, este número suele ser más conservador que una valoración "
    "basada en ganancias — no reemplaza al estimado principal, es un piso "
    "de referencia."
)


def _real_valid_peer_multiple(peer_tickers: tuple[str, ...]) -> tuple[float, float, float, list[str]]:
    """Live EV/EBITDA for each peer, from this system's own FMP-backed
    functions (get_company_profile_fmp for market cap, get_financials for
    net debt + EBITDA) — same pattern used to verify these multiples twice
    already this session. Returns (min, median, max, tickers_used).
    `get_financials`'s annual arrays are ASCENDING by period — the most
    recent year is `[-1]`, not `[0]`."""
    multiples: list[float] = []
    used: list[str] = []
    for t in peer_tickers:
        profile = get_company_profile_fmp(t)
        market_cap = profile.get("marketCapitalization") if isinstance(profile, dict) else None
        fin = get_financials(t, limit=2)
        bs_annual = (fin.get("balanceSheet") or {}).get("annual") or []
        inc_annual = (fin.get("incomeStatement") or {}).get("annual") or []
        if not market_cap or not bs_annual or not inc_annual:
            logger.warning("sotp_engine: peer %s missing real data (market_cap/balance/income) — excluded from multiple range", t)
            continue
        net_debt = bs_annual[-1].get("Net Debt")
        ebitda = inc_annual[-1].get("EBITDA")
        if net_debt is None or not ebitda:
            logger.warning("sotp_engine: peer %s missing Net Debt/EBITDA — excluded from multiple range", t)
            continue
        ev = market_cap + net_debt
        multiples.append(ev / ebitda)
        used.append(t)
    if len(multiples) < 2:
        raise SotpNotEligibleError(
            f"sotp_engine: fewer than 2 real peer multiples available ({used}) — "
            f"cannot build a peer-derived range for {peer_tickers}"
        )
    return min(multiples), (sum(multiples) / len(multiples)), max(multiples), used


def build_sotp_fair_value(ticker: str, industry: Optional[str]) -> dict:
    """Builds the 3-scenario SOTP estimate for a conglomerate ticker. Raises
    SotpNotEligibleError if the ticker doesn't clear the real segment gate
    (see _is_conglomerate_with_real_segments) — callers must never catch
    this and fall back to reusing BRK-B's formula/numbers for a ticker that
    didn't qualify on its own facts."""
    ticker_u = ticker.upper()
    if not _is_conglomerate_with_real_segments(ticker_u, industry):
        raise SotpNotEligibleError(
            f"sotp_engine: {ticker_u} (industry={industry!r}) does not qualify — "
            "requires industry=='Multi-Sector Holdings' AND a verified segment "
            "profile with >=2 real non-financial operating segments"
        )
    if ticker_u != "BRK-B":
        # Only BRK-B has sourced segment constants today — a future ticker
        # clearing the gate above would need its own constants added, not
        # a reuse of BRK-B's.
        raise SotpNotEligibleError(
            f"sotp_engine: {ticker_u} passed the eligibility gate but has no "
            "sourced segment financials in this module yet"
        )

    bnsf_min, bnsf_median, bnsf_max, bnsf_peers_used = _real_valid_peer_multiple(_BRK_B_BNSF.peer_tickers)
    bhe_min, bhe_median, bhe_max, bhe_peers_used = _real_valid_peer_multiple(_BRK_B_BHE.peer_tickers)

    def _scenario_total(bnsf_multiple: float, bhe_multiple: float) -> float:
        bnsf_equity = _BRK_B_BNSF.ebitda_musd * bnsf_multiple - _BRK_B_BNSF.segment_debt_musd
        bhe_equity = _BRK_B_BHE.ebitda_musd * bhe_multiple - _BRK_B_BHE.segment_debt_musd
        return (
            _BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD
            + bnsf_equity + bhe_equity
            - _BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD
        )

    total_bear = _scenario_total(bnsf_min, bhe_min)
    total_base = _scenario_total(bnsf_median, bhe_median)
    total_bull = _scenario_total(bnsf_max, bhe_max)

    shares = _class_b_equivalent_shares()
    per_share = lambda total_musd: round((total_musd * 1_000_000) / shares, 2)

    now_iso = datetime.now(timezone.utc).isoformat()
    return {
        "methodology": "sotp_conglomerate",
        "bear": per_share(total_bear),
        "base": per_share(total_base),
        "bull": per_share(total_bull),
        "total_equity_bear_musd": round(total_bear, 1),
        "total_equity_base_musd": round(total_base, 1),
        "total_equity_bull_musd": round(total_bull, 1),
        "shares_class_b_equivalent": shares,
        "as_of": {
            "computed_at": now_iso,
            "segment_data_as_of": "2025-12-31",
            "segment_data_source": _BRK_B_SEGMENT_DATA_SOURCE,
            "share_count_as_of": "2026-10-28",
            "share_count_source": _BRK_B_SHARE_COUNT_SOURCE,
            "peer_multiples_as_of": "live (fetched at computation time)",
        },
        "assumptions": {
            "bnsf_ebitda_musd": _BRK_B_BNSF.ebitda_musd,
            "bnsf_segment_debt_musd": _BRK_B_BNSF.segment_debt_musd,
            "bnsf_peer_multiple_min": round(bnsf_min, 2),
            "bnsf_peer_multiple_median": round(bnsf_median, 2),
            "bnsf_peer_multiple_max": round(bnsf_max, 2),
            "bnsf_peers_used": bnsf_peers_used,
            "bhe_ebitda_musd": _BRK_B_BHE.ebitda_musd,
            "bhe_segment_debt_musd": _BRK_B_BHE.segment_debt_musd,
            "bhe_peer_multiple_min": round(bhe_min, 2),
            "bhe_peer_multiple_median": round(bhe_median, 2),
            "bhe_peer_multiple_max": round(bhe_max, 2),
            "bhe_peers_used": bhe_peers_used,
            "insurance_and_other_book_musd": _BRK_B_INSURANCE_AND_OTHER_BOOK_MUSD,
            "consolidated_deferred_tax_musd": _BRK_B_CONSOLIDATED_DEFERRED_TAX_MUSD,
        },
        # "media", not "alta": ~93% of book equity (Insurance+Manufacturing+
        # Retail+McLane+Pilot) carries no earnings-based premium at all — only
        # BNSF+BHE (~19% of book) get a real peer-derived multiple. Not
        # "baja" either: every number that IS used (book equity, segment
        # EBITDA, segment debt, peer multiples) is real, sourced, and
        # independently verifiable, not estimated or fabricated.
        "confidence": "media",
        "methodology_note_es": SOTP_METHODOLOGY_NOTE_ES,
    }


# ---------------------------------------------------------------------------
# Persistence — additive only, never touches the GQV/residual-income fields
# ---------------------------------------------------------------------------

async def persist_sotp_estimate(ticker: str, sotp_result: dict, computed_by: str) -> dict:
    """Writes ONLY the `sotp_estimate` column (migration 130) on `ticker`'s
    CURRENT company_valuations row. Never touches intrinsic_value_usd,
    validation_status, assumptions, diagnostic_snapshot, or any other
    column — this is additive context alongside the existing GQV/residual-
    income estimate, never a replacement. Raises if there is no current row
    (a SOTP estimate for a ticker with no GQV row at all would be
    meaningless context with nothing to sit alongside)."""
    from app.services.company_valuation_service import normalize_ticker_symbol

    ticker_n = normalize_ticker_symbol(ticker)
    db = get_supabase()
    existing = await run_query(
        db.table("company_valuations").select("id").eq("ticker", ticker_n).eq("is_current", True).limit(1)
    )
    if not existing.data:
        raise ValueError(f"persist_sotp_estimate({ticker_n}): no current company_valuations row to attach to")
    row_id = existing.data[0]["id"]
    payload = {**sotp_result, "computed_by": computed_by}
    result = await run_query(
        db.table("company_valuations").update({"sotp_estimate": payload}).eq("id", row_id)
    )
    return (result.data or [{}])[0] if isinstance(result.data, list) else result.data
