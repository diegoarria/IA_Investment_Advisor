# Perfil — Rendimientos anuales del usuario.
# SQL: ver backend/migrations/131_user_annual_returns.sql.
#
# get_fresh_supabase() (nunca el singleton get_supabase() compartido) —
# mismo motivo que radar_thesis_service.py: esta ruta corre después de
# Depends(get_current_user_id), que resuelve el token del request; usar
# el singleton compartido aquí arriesgaría la misma contaminación de
# sesión entre usuarios ya encontrada y corregida en
# qualitative_content_service.py. .eq("user_id", user_id) explícito en
# cada consulta es la defensa principal; la RLS de la migración 131 es
# la segunda capa.

import asyncio
import bisect
from datetime import datetime, timezone

from fastapi import HTTPException

from app.core.database import get_fresh_supabase, run_query

_MIN_YEAR = 1950
_MAX_RETURN_PCT = 100_000.0   # generous ceiling — rejects obvious fat-finger/garbage input
_MIN_RETURN_PCT = -100.0      # a position can't lose more than 100% of its value

_BENCHMARK_TICKER = "SPY"
_BENCHMARK_LABEL = "S&P 500"


def current_year() -> int:
    return datetime.now(timezone.utc).year


def _validate_year(year: int) -> int:
    try:
        y = int(year)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Año inválido")
    if y < _MIN_YEAR or y > current_year():
        raise HTTPException(status_code=400, detail=f"El año debe estar entre {_MIN_YEAR} y {current_year()}")
    return y


def _validate_return_pct(return_pct: float) -> float:
    try:
        r = float(return_pct)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Rendimiento inválido")
    if r != r or r in (float("inf"), float("-inf")):  # NaN/inf guard
        raise HTTPException(status_code=400, detail="Rendimiento inválido")
    if r < _MIN_RETURN_PCT or r > _MAX_RETURN_PCT:
        raise HTTPException(status_code=400, detail=f"El rendimiento debe estar entre {_MIN_RETURN_PCT}% y {_MAX_RETURN_PCT}%")
    return round(r, 3)


def _validate_note(note: str | None) -> str | None:
    if note is None:
        return None
    note = note.strip()
    if not note:
        return None
    return note[:280]


async def list_returns(user_id: str) -> list[dict]:
    db = get_fresh_supabase()
    res = await run_query(
        db.table("user_annual_returns").select("*").eq("user_id", user_id).order("year", desc=False)
    )
    return res.data or []


async def _open_positions(user_id: str) -> list:
    from app.api.routes.sync import _parse_portfolio

    db = get_fresh_supabase()
    res = await run_query(
        db.table("user_portfolio").select("portfolio_id, positions").eq("user_id", user_id)
    )
    positions: list = []
    for row in (res.data or []):
        positions.extend(_parse_portfolio(row["positions"])["positions"])
    return positions


async def get_live_ytd_return(user_id: str) -> float | None:
    """The user's real, market-price-based YTD return for the CURRENT
    calendar year — the exact same number /portfolio's "Rendimiento" stat
    and Nuvos Wrapped's growth_pct already show (reuses wrapped.py's
    `_real_ytd_return`, which itself reuses market.py's
    `_compute_portfolio_chart(positions, "ytd")` — real Yahoo/Finnhub
    prices, Jan-1-to-today window, mid-year-purchase cost-phasing).
    Computed fresh on every call, never cached or stored — so it keeps
    moving as the year goes on instead of freezing at whatever it was
    the first time the user opened this card. Returns None when the
    user has no open position yet (nothing to compute a return from)."""
    from app.api.routes.wrapped import _real_ytd_return

    positions = await _open_positions(user_id)
    if not positions:
        return None
    try:
        return await _real_ytd_return(positions)
    except Exception:
        return None


async def _historical_year_return(positions: list, year: int) -> float | None:
    """The user's real return for a FULLY ELAPSED past calendar year
    (Jan 1 -> Dec 31 of `year`) that was never manually saved — used by
    the automatic year-rollover in `list_returns_with_live` below, so a
    year's value doesn't just vanish the instant the calendar flips
    (Diego, 2027-01-01: "no se guardó el rendimiento YTD del 2026, cuando
    cambie de año, debe guardarse aquí"). Reuses the exact same real-price
    engine as `get_live_ytd_return` — market.py's `_compute_portfolio_chart`
    — but with an explicit Jan 1 -> Dec 31 window instead of "today";
    that function already supports this via custom_start/custom_end
    (added for Monthly Report) and already avoids overwriting a closed
    window's real closing value with a live quote.

    Same known limitation as the live YTD: only currently-OPEN positions
    are considered, so a position fully sold before `year` ended is
    missing from the reconstruction — an honest approximation, not a
    perfect one, consistent with the rest of this feature. Both
    `custom_start`/`custom_end` must be naive datetimes (no tzinfo) —
    `_compute_portfolio_chart` compares them against a naive
    `datetime.now()` internally."""
    from app.api.routes.market import _compute_portfolio_chart, _PortfolioReturnsItem

    items = [
        _PortfolioReturnsItem(
            ticker=p.get("ticker", ""),
            shares=float(p.get("shares", 0) or 0),
            purchase_date=p.get("purchaseDate"),
            avg_price=float(p.get("avgPrice", 0) or 0) or None,
        )
        for p in positions if p.get("ticker")
    ]
    if not items:
        return None
    try:
        result = await asyncio.to_thread(
            _compute_portfolio_chart, items, "ytd",
            datetime(year, 1, 1), datetime(year, 12, 31, 23, 59, 59),
        )
        return result.get("period_pct")
    except Exception:
        return None


async def _backfill_prior_year_if_missing(user_id: str, rows: list[dict]) -> list[dict]:
    """Auto-saves the just-elapsed calendar year into `user_annual_returns`
    the first time anyone asks for this user's returns after the year
    flips — otherwise that year's live YTD (never persisted by design, see
    `get_live_ytd_return`) simply disappears once it stops being "current".
    Runs on every call when the prior year is still missing (cheap: a
    no-op the instant the user has no open positions, and self-healing if
    a price fetch fails — it'll just retry next call), but only ever
    writes once a row actually exists for that year."""
    prior_year = current_year() - 1
    if any(int(r["year"]) == prior_year for r in rows):
        return rows
    positions = await _open_positions(user_id)
    if not positions:
        return rows
    pct = await _historical_year_return(positions, prior_year)
    if pct is None:
        return rows
    saved = await upsert_return(user_id, prior_year, pct, note=None)
    return rows + [saved]


async def list_returns_with_live(user_id: str) -> list[dict]:
    """What every route in this file actually returns: the user's manual
    past-year rows PLUS, when computable, a live auto-updating entry for
    the current year — never the manual row for the current year (see
    upsert_return's guard in annual_returns.py, which blocks saving one
    once a live value exists, so the two can never silently disagree).
    Also backfills the prior year into the table the first time it's
    asked for after the calendar flips — see `_backfill_prior_year_if_missing`."""
    rows = await list_returns(user_id)
    rows = await _backfill_prior_year_if_missing(user_id, rows)
    year = current_year()
    rows = [r for r in rows if int(r["year"]) != year]
    live_pct = await get_live_ytd_return(user_id)
    if live_pct is not None:
        rows.append({
            "year": year, "return_pct": round(live_pct, 3), "note": None,
            "updated_at": None, "source": "live",
        })
    return sorted(rows, key=lambda r: int(r["year"]))


def _price_on_or_after(series: list[dict], target_date: str) -> float | None:
    dates = [row["date"] for row in series]
    idx = bisect.bisect_left(dates, target_date)
    if idx >= len(series):
        return None
    return series[idx]["adj_close"]


def _price_on_or_before(series: list[dict], target_date: str) -> float | None:
    dates = [row["date"] for row in series]
    idx = bisect.bisect_right(dates, target_date) - 1
    if idx < 0:
        return None
    return series[idx]["adj_close"]


async def get_benchmark_returns(years: list[int]) -> dict[int, float | None]:
    """S&P 500 (SPY, dividend-adjusted) return for each requested calendar
    year — so the user's own annual return can sit next to an honest
    "vs S&P 500" number for THAT SAME year, whatever years they happen to
    track. Reuses portfolio_exposure.historical.fetch_adjusted_price_series
    (the same provider/series the existing buy-and-hold simulation already
    uses for SPY) — never a second, independently-sourced number for the
    same ticker.

    Year window mirrors market.py's own "ytd"/calendar-year chart
    convention: start = first trading day on/after Jan 1, end = last
    trading day on/before Dec 31 — or, for the CURRENT year, the latest
    available close, so it covers the identical elapsed window as the
    user's own live YTD (get_live_ytd_return) rather than a stale Dec 31
    anchor. A year with no usable price data (provider/budget failure,
    or before SPY's own trading history) maps to None rather than being
    silently omitted — the caller decides how to show that."""
    if not years:
        return {}
    from app.services.portfolio_exposure.historical import fetch_adjusted_price_series

    min_year = min(years)
    today = datetime.now(timezone.utc).date()
    result = await asyncio.to_thread(
        fetch_adjusted_price_series, _BENCHMARK_TICKER, f"{min_year}-01-01", today.isoformat()
    )
    series = result.get("series") or []
    if not series:
        return {y: None for y in years}

    out: dict[int, float | None] = {}
    for y in years:
        start_px = _price_on_or_after(series, f"{y}-01-01")
        end_date = today.isoformat() if y == today.year else f"{y}-12-31"
        end_px = _price_on_or_before(series, end_date)
        if start_px is None or end_px is None or start_px <= 0:
            out[y] = None
        else:
            out[y] = round((end_px / start_px - 1.0) * 100.0, 3)
    return out


def compute_benchmark_stats(benchmark_by_year: dict[int, float | None]) -> dict:
    """Same `compute_stats` math (simple avg, CAGR, best/worst year, total
    compounded growth), applied to the benchmark's own per-year returns —
    years with no usable price data are dropped before computing, never
    treated as a 0% year."""
    rows = [{"year": y, "return_pct": pct} for y, pct in benchmark_by_year.items() if pct is not None]
    return compute_stats(rows)


async def upsert_return(user_id: str, year: int, return_pct: float, note: str | None) -> dict:
    y = _validate_year(year)
    r = _validate_return_pct(return_pct)
    n = _validate_note(note)
    db = get_fresh_supabase()
    now = datetime.now(timezone.utc).isoformat()

    existing = await run_query(
        db.table("user_annual_returns").select("id").eq("user_id", user_id).eq("year", y).limit(1)
    )
    if existing.data:
        res = await run_query(
            db.table("user_annual_returns")
            .update({"return_pct": r, "note": n, "updated_at": now})
            .eq("user_id", user_id).eq("year", y)
        )
    else:
        res = await run_query(
            db.table("user_annual_returns").insert({
                "user_id": user_id, "year": y, "return_pct": r, "note": n,
                "created_at": now, "updated_at": now,
            })
        )
    rows = res.data or []
    if not rows:
        # Upsert race, or an UPDATE/INSERT whose RETURNING didn't come back —
        # re-read instead of trusting an empty response.
        reread = await run_query(
            db.table("user_annual_returns").select("*").eq("user_id", user_id).eq("year", y).limit(1)
        )
        if reread.data:
            return reread.data[0]
        raise HTTPException(status_code=500, detail="No se pudo guardar el rendimiento")
    return rows[0]


async def delete_return(user_id: str, year: int) -> None:
    y = _validate_year(year)
    db = get_fresh_supabase()
    await run_query(
        db.table("user_annual_returns").delete().eq("user_id", user_id).eq("year", y)
    )


def compute_stats(rows: list[dict]) -> dict:
    """Pure math over already-validated rows — no DB access. Reports BOTH
    the simple arithmetic average (what most people mean colloquially by
    "promedio") and the geometric mean / CAGR-equivalent (the honest
    answer to "what annual rate actually compounded my money over this
    period" — always <= the arithmetic mean whenever returns vary).
    Advisors consider the geometric mean the correct one to compound
    forward; surfacing both avoids silently picking a side."""
    if not rows:
        return {
            "count": 0, "first_year": None, "last_year": None, "years_span": 0,
            "simple_average_pct": None, "geometric_average_pct": None,
            "best_year": None, "worst_year": None, "total_compounded_growth_pct": None,
            "positive_years": 0, "negative_years": 0,
        }

    years = [int(r["year"]) for r in rows]
    pcts = [float(r["return_pct"]) for r in rows]

    simple_avg = sum(pcts) / len(pcts)

    growth_product = 1.0
    for p in pcts:
        growth_product *= (1.0 + p / 100.0)
    # growth_product can't go negative in practice since return_pct is
    # clamped to >= -100 (i.e. each factor is >= 0), but a 0 factor (a
    # -100% year) makes the geometric mean undefined past that point —
    # report it as None rather than crashing on a negative base to a
    # fractional power.
    n = len(pcts)
    if growth_product <= 0:
        geometric_avg = None
    else:
        geometric_avg = (growth_product ** (1.0 / n) - 1.0) * 100.0

    best = max(rows, key=lambda r: float(r["return_pct"]))
    worst = min(rows, key=lambda r: float(r["return_pct"]))

    return {
        "count": n,
        "first_year": min(years),
        "last_year": max(years),
        "years_span": max(years) - min(years) + 1,
        "simple_average_pct": round(simple_avg, 3),
        "geometric_average_pct": round(geometric_avg, 3) if geometric_avg is not None else None,
        "best_year": {"year": int(best["year"]), "return_pct": float(best["return_pct"])},
        "worst_year": {"year": int(worst["year"]), "return_pct": float(worst["return_pct"])},
        "total_compounded_growth_pct": round((growth_product - 1.0) * 100.0, 3) if growth_product > 0 else None,
        "positive_years": sum(1 for p in pcts if p > 0),
        "negative_years": sum(1 for p in pcts if p < 0),
    }
