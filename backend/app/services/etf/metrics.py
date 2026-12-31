"""
Derived metrics — computed ONLY from fields normalize.py already confirmed
present and real. Nothing here estimates, interpolates, or asks an LLM to
fill a gap. A metric that needs data we don't have is omitted (None), not
guessed — same discipline Nuvos Radar's own valuation engine uses for
insufficient_data cases.

Deliberately limited to what's honestly computable without the restricted
holdings endpoint (see provider.py's docstring): concentration at the
sector/country level, not the individual-holding level. "How many of your
top 10 individual positions overlap with another ETF" is explicitly OUT of
scope here — that needs /etf/holdings, which Fase 1 does not have access
to (402 under the current plan).
"""
from datetime import date, timedelta
import math


def concentration_metrics(weightings: dict) -> dict:
    """`weightings` is normalize.normalize_weightings()'s output (works
    for sector or country alike — same shape). Returns top-1 and top-3
    concentration, and a plain count of how many distinct buckets the ETF
    actually reports (a thin but real diversification signal: a sector
    ETF reporting 1 sector is maximally concentrated by construction, not
    a data gap)."""
    items = weightings.get("items") or []
    if not items:
        return {
            "top1_name": None, "top1_weight_pct": None,
            "top3_weight_pct": None,
            "bucket_count": 0,
        }
    top1 = items[0]
    top3_pct = round(sum(i["weight_pct"] for i in items[:3]), 2)
    return {
        "top1_name": top1["name"],
        "top1_weight_pct": top1["weight_pct"],
        "top3_weight_pct": top3_pct,
        "bucket_count": len(items),
    }


def cost_tier(expense_ratio_pct: float | None) -> str | None:
    """A plain-language bucket for the expense ratio — not a score, just a
    label a beginner-facing UI can show next to the raw number. Bands
    follow Morningstar's commonly published low/average/high expense-ratio
    thresholds for US ETFs, not an invented scale.

    Returns None (not a guess) when expense_ratio_pct is None."""
    if expense_ratio_pct is None:
        return None
    if expense_ratio_pct <= 0.10:
        return "muy_bajo"
    if expense_ratio_pct <= 0.30:
        return "bajo"
    if expense_ratio_pct <= 0.60:
        return "moderado"
    return "alto"


def price_returns(price_history: list[dict], requested_from_date: str | None, currency: str | None = None) -> dict:
    """YTD, 1/3/5/10-year, and "max" returns — each a simple, real
    (price_now / price_then - 1) * 100, never annualized or CAGR-estimated
    (that would imply a precision the raw close-price series alone doesn't
    honestly support without knowing exact dividend reinvestment timing).
    Each window is computed INDEPENDENTLY and returns None for ITSELF when
    there isn't a real price on or before that window's start — e.g. a
    3-year-old ETF has a real YTD/1-year but an honestly-None 5-year, never
    a guess derived from a shorter window.

    `requested_from_date` is the "from" bound service.py asked FMP for
    (ISO "YYYY-MM-DD"). "max" is the return over the oldest real price FMP
    actually returned, which is `max_start_date` — NOT necessarily the
    fund's inception. `max_is_full_history` is True only when FMP's oldest
    row is noticeably newer than `requested_from_date` (FMP ran out of real
    history before reaching what we asked for, so this genuinely is all
    there is); when the oldest row basically equals `requested_from_date`,
    there's likely more real history before our fetch window that we
    simply didn't ask for, so this is reported as a capped window, never
    implied as "since inception".

    `price_history` is normalize_price_history's output: newest-first."""
    empty = {
        "ytd_pct": None, "one_year_pct": None, "five_year_pct": None,
        "three_year_pct": None, "ten_year_pct": None,
        "ytd_start_date": None, "ytd_end_date": None,
        "one_year_start_date": None, "one_year_end_date": None,
        "three_year_start_date": None, "three_year_end_date": None,
        "five_year_start_date": None, "five_year_end_date": None,
        "ten_year_start_date": None, "ten_year_end_date": None,
        "max_pct": None, "max_start_date": None, "max_end_date": None,
        "currency": currency, "max_is_full_history": False,
    }
    if not price_history:
        return empty

    current_price = price_history[0].get("price")
    if not current_price:
        return empty

    today = date.today()

    end_date = price_history[0].get("date")

    def _return_since(cutoff: date) -> tuple[float | None, str | None]:
        cutoff_str = cutoff.isoformat()
        baseline = next((row for row in price_history if row.get("date") and row["date"] <= cutoff_str), None)
        if not baseline or not baseline.get("price"):
            return None, None
        return round((current_price / baseline["price"] - 1) * 100, 2), baseline.get("date")

    ytd_pct, ytd_start = _return_since(date(today.year, 1, 1))
    one_year_pct, one_year_start = _return_since(today - timedelta(days=365))
    three_year_pct, three_year_start = _return_since(today - timedelta(days=365 * 3))
    five_year_pct, five_year_start = _return_since(today - timedelta(days=365 * 5))
    ten_year_pct, ten_year_start = _return_since(today - timedelta(days=365 * 10))

    oldest = price_history[-1]
    max_pct = None
    if oldest.get("price"):
        max_pct = round((current_price / oldest["price"] - 1) * 100, 2)
    max_start_date = oldest.get("date")

    max_is_full_history = False
    if max_start_date and requested_from_date:
        try:
            gap_days = (date.fromisoformat(max_start_date) - date.fromisoformat(requested_from_date)).days
            max_is_full_history = gap_days > 10
        except ValueError:
            max_is_full_history = False

    return {
        "ytd_pct": ytd_pct,
        "ytd_start_date": ytd_start,
        "ytd_end_date": end_date if ytd_pct is not None else None,
        "one_year_pct": one_year_pct,
        "one_year_start_date": one_year_start,
        "one_year_end_date": end_date if one_year_pct is not None else None,
        "three_year_pct": three_year_pct,
        "three_year_start_date": three_year_start,
        "three_year_end_date": end_date if three_year_pct is not None else None,
        "five_year_pct": five_year_pct,
        "five_year_start_date": five_year_start,
        "five_year_end_date": end_date if five_year_pct is not None else None,
        "ten_year_pct": ten_year_pct,
        "ten_year_start_date": ten_year_start,
        "ten_year_end_date": end_date if ten_year_pct is not None else None,
        "max_pct": max_pct,
        "max_start_date": max_start_date,
        "max_end_date": end_date if max_pct is not None else None,
        "currency": currency,
        "max_is_full_history": max_is_full_history,
    }


_SHARPE_ASSUMED_RISK_FREE_RATE_PCT = 0.0  # Nuvos Plus (2026-12-30): sin una
# fuente de tasa libre de riesgo en vivo en el repo, se asume 0% en vez de
# inventar/hardcodear una tasa de T-bill que luego quedaría desactualizada
# — el valor de este supuesto se devuelve siempre junto al ratio para que
# la UI lo muestre explícitamente, nunca como un "Sharpe real" sin contexto.


def price_risk_metrics(price_history: list[dict], fetched_at: float | None = None, currency: str | None = None, one_year_return_pct: float | None = None) -> dict:
    """Price-only annualized volatility and maximum drawdown over a trailing
    year. Requires at least 200 valid daily closes spanning 300 calendar
    days. Dividends are excluded because this endpoint supplies closes, not
    a verified total-return series. The thresholds and methodology are
    returned with the values so the UI can disclose exactly what it shows.

    `one_year_return_pct` (price.returns' own one_year_pct, same trailing
    window) is used only to derive `sharpe_ratio_1y` here — never
    recalculated from price_history a second time, avoiding a second
    return-calculation implementation (Nuvos Plus, 2026-12-30)."""
    rows = sorted(
        (row for row in price_history if row.get("date") and row.get("price") and row["price"] > 0),
        key=lambda row: row["date"],
    )
    empty = {
        "period_days": 0,
        "observations": len(rows),
        "annualized_volatility_pct": None,
        "maximum_drawdown_pct": None,
        "sharpe_ratio_1y": None,
        "assumed_risk_free_rate_pct": _SHARPE_ASSUMED_RISK_FREE_RATE_PCT,
        "methodology": "split-adjusted daily close-to-close returns; sample standard deviation × √252; peak-to-trough drawdown; price-only, dividends excluded",
        "period_start": None,
        "period_end": rows[-1]["date"] if rows else None,
        "updated_at": fetched_at,
        "currency": currency,
        "sufficient_history": False,
    }
    if len(rows) < 2:
        return empty

    try:
        end_date = date.fromisoformat(rows[-1]["date"])
        cutoff = end_date - timedelta(days=365)
        window = [row for row in rows if date.fromisoformat(row["date"]) >= cutoff]
        start_date = date.fromisoformat(window[0]["date"]) if window else end_date
    except (TypeError, ValueError):
        return empty

    span_days = (end_date - start_date).days
    result = {**empty, "period_days": span_days, "observations": len(window),
              "period_start": start_date.isoformat(), "period_end": end_date.isoformat()}
    if span_days < 300 or len(window) < 200:
        return result

    returns = []
    peak = float(window[0]["price"])
    max_drawdown = 0.0
    previous = float(window[0]["price"])
    previous_date = date.fromisoformat(window[0]["date"])
    for row in window[1:]:
        price = float(row["price"])
        if price <= 0:
            continue
        row_date = date.fromisoformat(row["date"])
        # Weekend/holiday gaps are expected; longer gaps aren't treated as
        # daily observations because that would overstate daily volatility.
        if (row_date - previous_date).days <= 4:
            returns.append(price / previous - 1.0)
        previous = price
        previous_date = row_date
        peak = max(peak, price)
        max_drawdown = min(max_drawdown, price / peak - 1.0)

    if len(returns) < 199:
        return result
    mean = sum(returns) / len(returns)
    variance = sum((value - mean) ** 2 for value in returns) / (len(returns) - 1)
    annualized_volatility_pct = round(math.sqrt(variance) * math.sqrt(252) * 100, 2)
    sharpe_ratio_1y = (
        round((one_year_return_pct - _SHARPE_ASSUMED_RISK_FREE_RATE_PCT) / annualized_volatility_pct, 2)
        if one_year_return_pct is not None and annualized_volatility_pct > 0
        else None
    )
    return {
        **result,
        "annualized_volatility_pct": annualized_volatility_pct,
        "maximum_drawdown_pct": round(max_drawdown * 100, 2),
        "sharpe_ratio_1y": sharpe_ratio_1y,
        "sufficient_history": True,
    }
