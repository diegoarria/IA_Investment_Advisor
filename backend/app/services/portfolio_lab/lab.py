"""
Nuvos ETF Intelligence — Fase 2B: Portfolio Lab.

Diego, 2026-12-18: "Autorizo desarrollar Portfolio Lab utilizando
exclusivamente los datos que actualmente tenemos disponibles y que hayan
sido validados." This module computes exposure for a HYPOTHETICAL, user-
defined combination of ETFs — never the user's real portfolio, never
persisted server-side (no migration, no new table; see the Fase 2B report
for why that's a documented limitation, not an oversight).

Hard reuse constraint: every dollar/weight/sector/country number here comes
from `app.services.portfolio_exposure.combiner` — the SAME functions and
SAME honesty rules (coverage-aware, never a false zero, never merges
equity-domicile and ETF-underlying geography) that already power "Mi
portafolio" and "Antes de invertir". This module adds exactly three things
combiner.py doesn't already do: (1) accepting a list of ETFs with no real
portfolio underneath them, (2) a weighted-average expense ratio, and
(3) pairwise sector/country overlap between two ETFs' own weightings.

Nothing here estimates per-company holdings or overlap — FMP's holdings/
asset-exposure endpoints are not available on the current plan (confirmed
in app/services/etf/provider.py's _ALLOWED_PATHS). Overlap and exposure
are sector/country-level only, exactly like the rest of the ETF engine.
"""
import logging
from itertools import combinations

from app.services.asset_classification import ETF, classify_asset
from app.services.portfolio_exposure.combiner import (
    InvalidSimulationInputError,
    build_hypothetical_position,
    compute_full_exposure,
)

logger = logging.getLogger(__name__)

MIN_LAB_POSITIONS = 1
MAX_LAB_POSITIONS = 10

# A fixed virtual anchor so the existing dollar-based weight/exposure math
# (combiner.py) can run unchanged — the number itself is never shown to the
# user as real money; only the resulting weight_pct/sector/country
# percentages (which are scale-invariant) are. Diego's own portfolio
# "Antes de invertir" simulator already treats a hypothetical amount the
# same way (a number with no bank account behind it), just for one ticker
# instead of a basket.
_NOTIONAL_TOTAL = 10_000.0

# A weight tolerance of half a percentage point absorbs normal float/
# display rounding from the frontend's weight inputs without ever silently
# renormalizing a basket that doesn't actually sum to 100% — Diego: "no
# inventar valores ni completar información faltante" extends to not
# quietly fixing a user's own inconsistent weights for them.
_WEIGHT_SUM_TOLERANCE = 0.5


def validate_lab_positions(positions: list[dict]) -> list[dict]:
    """Normalizes and validates the raw request body's `positions`. Raises
    InvalidSimulationInputError (same contract the rest of the exposure
    engine already uses) for anything that isn't a clean, ETF-only,
    duplicate-free, ~100%-summing basket. Never silently drops or
    renormalizes a bad entry."""
    if not isinstance(positions, list) or not positions:
        raise InvalidSimulationInputError("positions_required")
    if len(positions) > MAX_LAB_POSITIONS:
        raise InvalidSimulationInputError("too_many_positions")

    seen: set[str] = set()
    cleaned: list[dict] = []
    weight_sum = 0.0
    for raw in positions:
        if not isinstance(raw, dict):
            raise InvalidSimulationInputError("invalid_amount")
        ticker = (raw.get("ticker") or "").strip().upper()
        weight = raw.get("weight_pct")
        if not ticker:
            raise InvalidSimulationInputError("ticker_required")
        if ticker in seen:
            raise InvalidSimulationInputError("duplicate_ticker")
        seen.add(ticker)
        if not isinstance(weight, (int, float)) or isinstance(weight, bool):
            raise InvalidSimulationInputError("invalid_amount")
        if weight <= 0:
            raise InvalidSimulationInputError("amount_must_be_positive")
        weight_sum += float(weight)
        cleaned.append({"ticker": ticker, "weight_pct": float(weight)})

    if abs(weight_sum - 100.0) > _WEIGHT_SUM_TOLERANCE:
        raise InvalidSimulationInputError("weights_must_sum_to_100")

    for p in cleaned:
        if classify_asset(p["ticker"]) != ETF:
            raise InvalidSimulationInputError("not_an_etf")

    return cleaned


def _build_lab_valued_positions(positions: list[dict]) -> list[dict]:
    """Each entry becomes a real, priced, hypothetical ETF position via
    the SAME build_hypothetical_position() the real-portfolio simulator
    uses — never a second, parallel pricing/classification path."""
    valued = []
    for p in positions:
        amount = round(p["weight_pct"] / 100.0 * _NOTIONAL_TOTAL, 2)
        valued.append(build_hypothetical_position(p["ticker"], amount, "USD"))
    return valued


def compute_weighted_expense_ratio(valued: list[dict]) -> dict:
    """Weighted by each position's REALIZED weight_pct (set by
    compute_full_exposure -> compute_weights, which runs before this is
    called), not the user's requested input weight — they can differ by
    rounding, and the realized one is what the rest of the exposure
    numbers use. An ETF with no expense_ratio_pct on file is excluded from
    the weighted average and counted in `coverage` instead of assumed to
    cost 0%."""
    covered_weight = 0.0
    weighted_sum = 0.0
    missing: list[str] = []
    rows = []
    for p in valued:
        overview = p.get("_etf_overview")
        expense_ratio = overview["costs"]["expense_ratio_pct"] if overview else None
        weight = p.get("weight_pct")
        rows.append({"ticker": p["ticker"], "name": p.get("name"), "weight_pct": weight, "expense_ratio_pct": expense_ratio})
        if expense_ratio is None or weight is None:
            missing.append(p["ticker"])
            continue
        weighted_sum += expense_ratio * weight / 100.0
        covered_weight += weight

    # `weighted_sum` is Σ(expense_ratio_i × weight_i/100) — the weighted
    # contribution in percentage points, scaled to `covered_weight` (not
    # the full 100%, when some ETF's expense ratio is missing). Dividing
    # by covered_weight/100 gives the honest weighted-average expense
    # ratio OVER THE COVERED SUBSET ONLY — never silently treating the
    # missing tickers' cost as 0%.
    weighted_avg = round(weighted_sum / (covered_weight / 100.0), 4) if covered_weight > 0 else None
    return {
        "rows": rows,
        "weighted_expense_ratio_pct": weighted_avg,
        "coverage_pct": round(covered_weight, 1) if covered_weight else 0.0,
        "tickers_missing_expense_ratio": missing,
        "fully_covered": len(missing) == 0,
    }


def _weightings_map(overview: dict | None, kind: str) -> dict[str, float] | None:
    """Returns {name: weight_pct} for an ETF's own sector or country
    weightings, or None when that ETF's coverage for this dimension isn't
    confirmed complete — same discipline compute_sector_exposure/
    compute_geographic_exposure already apply, reused here instead of
    re-decided."""
    if not overview:
        return None
    exposure = overview["exposure"]
    if kind == "sector":
        if not exposure.get("sector_weight_sum_in_expected_range"):
            return None
        items = exposure["sector_weightings"]
    else:
        if not exposure.get("country_weight_sum_in_expected_range"):
            return None
        items = exposure["country_weightings"]
    return {item["name"]: item["weight_pct"] for item in items}


def _pairwise_overlap(map_a: dict[str, float] | None, map_b: dict[str, float] | None) -> dict:
    """The standard 'overlap index' between two weighting sets: the sum,
    over every name present in BOTH, of min(weight_a, weight_b) — the
    share of each fund that could in principle be thought of as
    duplicated exposure to the same bucket. 0-100, never a guess when
    either side's coverage isn't confirmed."""
    if map_a is None or map_b is None:
        return {"computable": False, "overlap_pct": None, "shared_buckets": []}
    shared = []
    total = 0.0
    for name in sorted(set(map_a) & set(map_b)):
        overlap = min(map_a[name], map_b[name])
        if overlap <= 0:
            continue
        shared.append({"name": name, "weight_a_pct": map_a[name], "weight_b_pct": map_b[name], "overlap_pct": round(overlap, 2)})
        total += overlap
    shared.sort(key=lambda row: row["overlap_pct"], reverse=True)
    return {"computable": True, "overlap_pct": round(total, 2), "shared_buckets": shared}


def compute_overlap_matrix(valued: list[dict]) -> dict:
    """Every unique pair of ETFs in the basket, sector- and country-level
    overlap each computed independently (an ETF can have confirmed sector
    coverage but unconfirmed country coverage, or vice versa — GLD-style
    commodity funds are the known real example)."""
    pairs = []
    for a, b in combinations(valued, 2):
        sector_overlap = _pairwise_overlap(_weightings_map(a.get("_etf_overview"), "sector"), _weightings_map(b.get("_etf_overview"), "sector"))
        country_overlap = _pairwise_overlap(_weightings_map(a.get("_etf_overview"), "country"), _weightings_map(b.get("_etf_overview"), "country"))
        pairs.append({
            "ticker_a": a["ticker"], "ticker_b": b["ticker"],
            "sector_overlap": sector_overlap,
            "country_overlap": country_overlap,
        })
    return {"pairs": pairs}


def build_historical_table(valued: list[dict]) -> tuple[list[dict], bool]:
    """Per-ETF historical return/risk, read as-is from each ETF's own
    already-fetched overview — never a blended/backtested portfolio-level
    return series (that would require a real combined daily price series,
    which this app doesn't construct anywhere; fabricating one here would
    violate the same 'no inventar valores' rule as everywhere else).
    `comparable_returns`/`comparable_risk` tell the caller whether EVERY
    row shares the same quote currency, so the UI can decide whether to
    show a disclaimer instead of a false side-by-side comparison."""
    rows = []
    currencies = set()
    for p in valued:
        overview = p.get("_etf_overview")
        if not overview:
            rows.append({"ticker": p["ticker"], "name": p.get("name"), "available": False, "returns": None, "risk": None, "currency": None})
            continue
        currency = overview["identification"].get("quote_currency")
        currencies.add(currency)
        rows.append({
            "ticker": p["ticker"],
            "name": p.get("name"),
            "available": True,
            "returns": overview["price"]["returns"],
            "risk": overview["price"]["risk"],
            "currency": currency,
        })
    comparable = len(currencies) <= 1 and None not in currencies
    return rows, comparable


def analyze_hypothetical_portfolio(positions: list[dict]) -> dict:
    """The one entry point. `positions`: [{"ticker": str, "weight_pct":
    number}, ...], already validated by validate_lab_positions(). Returns
    a full, honest exposure analysis — never touches Supabase, never
    reads or writes any real portfolio, never persists the basket."""
    valued = _build_lab_valued_positions(positions)
    exposure = compute_full_exposure(valued)
    weighted_cost = compute_weighted_expense_ratio(exposure["positions"])
    overlap = compute_overlap_matrix(exposure["positions"])
    historical_rows, historical_comparable = build_historical_table(exposure["positions"])

    return {
        "notional_total": _NOTIONAL_TOTAL,
        "exposure": {
            "valuation": exposure["valuation"],
            "positions": [
                {k: v for k, v in p.items() if not k.startswith("_")}
                for p in exposure["positions"]
            ],
            "composition": exposure["composition"],
            "sector_exposure": exposure["sector_exposure"],
            "geographic_exposure": exposure["geographic_exposure"],
            "concentration": exposure["concentration"],
        },
        "weighted_cost": weighted_cost,
        "overlap": overlap,
        "historical": {"rows": historical_rows, "comparable_across_basket": historical_comparable},
    }
