"""
Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership.

Diego, 2026-12-18: "Desarrollar una primera versión basada en información
verificable" — expense ratio, costos acumulados en distintos horizontes,
impacto de los gastos sobre el capital, simulaciones con capital inicial,
aportaciones, horizonte y rendimiento hipotético, comparación de costos
entre ETFs. Tracking difference, tracking error, bid-ask spread, liquidez
y fiscalidad avanzada quedan EXPLÍCITAMENTE fuera — no hay fuente de datos
confiable para ellos en el repo hoy (confirmado en la auditoría de
Fase 1: cero menciones en todo el motor de ETFs).

Every number here is a DETERMINISTIC, documented compound-interest
simulation — never a prediction, never a real-world projection. The
hypothetical annual return is always the CALLER's own assumption, echoed
back verbatim in the response so the UI can never present it as if Nuvos
were forecasting or recommending a return (same "Arthur nunca prescribe"
discipline as the rest of the app). The only REAL, verified input is each
ETF's own expense_ratio_pct, read from the same cached get_etf_overview()
every other ETF route already uses — no new FMP calls, no new provider.
"""
import logging
import math

from app.services.asset_classification import ETF, classify_asset

logger = logging.getLogger(__name__)

MIN_TICKERS = 1
MAX_TICKERS = 4

HORIZONS_YEARS = (1, 5, 10, 20, 30)

_MIN_AMOUNT = 0.0
_MAX_AMOUNT = 100_000_000.0
_MIN_RETURN_PCT = -20.0
_MAX_RETURN_PCT = 30.0


class InvalidOwnershipInputError(Exception):
    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


def validate_ownership_request(tickers: list, initial_capital, monthly_contribution, annual_return_pct) -> tuple[list[str], float, float, float]:
    """Raises InvalidOwnershipInputError for anything malformed — never a
    degraded simulation. Returns the cleaned (tickers, initial_capital,
    monthly_contribution, annual_return_pct)."""
    if not isinstance(tickers, list) or not tickers:
        raise InvalidOwnershipInputError("tickers_required")
    if len(tickers) > MAX_TICKERS:
        raise InvalidOwnershipInputError("too_many_tickers")

    cleaned: list[str] = []
    seen: set[str] = set()
    for raw in tickers:
        ticker = (str(raw) if raw is not None else "").strip().upper()
        if not ticker:
            raise InvalidOwnershipInputError("ticker_required")
        if ticker in seen:
            raise InvalidOwnershipInputError("duplicate_ticker")
        seen.add(ticker)
        cleaned.append(ticker)

    for ticker in cleaned:
        if classify_asset(ticker) != ETF:
            raise InvalidOwnershipInputError("not_an_etf")

    def _num(value, reason_invalid: str) -> float:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise InvalidOwnershipInputError(reason_invalid)
        if not math.isfinite(value):
            raise InvalidOwnershipInputError(reason_invalid)
        return float(value)

    initial = _num(initial_capital, "invalid_initial_capital")
    if initial < _MIN_AMOUNT or initial > _MAX_AMOUNT:
        raise InvalidOwnershipInputError("invalid_initial_capital")

    monthly = _num(monthly_contribution, "invalid_monthly_contribution")
    if monthly < _MIN_AMOUNT or monthly > _MAX_AMOUNT:
        raise InvalidOwnershipInputError("invalid_monthly_contribution")

    if initial <= 0 and monthly <= 0:
        raise InvalidOwnershipInputError("amount_must_be_positive")

    annual_return = _num(annual_return_pct, "invalid_annual_return")
    if annual_return < _MIN_RETURN_PCT or annual_return > _MAX_RETURN_PCT:
        raise InvalidOwnershipInputError("annual_return_out_of_range")

    return cleaned, initial, monthly, annual_return


def _simulate_balance(initial: float, monthly_contribution: float, annual_return_pct: float, annual_fee_pct: float, months: int) -> tuple[float, float]:
    """Month-by-month deterministic compounding: contribute, grow at the
    hypothetical gross return, then deduct the fee drag for that month.
    Returns (final_balance, total_contributed). annual_fee_pct == 0.0 is
    the honest zero-cost counterfactual used to isolate the fee's own
    impact — never a real "if this ETF had no cost" claim about the fund
    itself, just the arithmetic baseline needed to show the cost's own
    effect in isolation."""
    monthly_return = (1 + annual_return_pct / 100) ** (1 / 12) - 1
    monthly_fee = annual_fee_pct / 100 / 12
    balance = initial
    total_contributed = initial
    for _ in range(months):
        balance += monthly_contribution
        total_contributed += monthly_contribution
        balance *= (1 + monthly_return)
        balance *= (1 - monthly_fee)
    return round(balance, 2), round(total_contributed, 2)


def _simulate_one_ticker(expense_ratio_pct: float | None, initial: float, monthly: float, annual_return_pct: float) -> dict:
    if expense_ratio_pct is None:
        return {
            "available": False,
            "expense_ratio_pct": None,
            "horizons": [],
        }
    horizons = []
    for years in HORIZONS_YEARS:
        months = years * 12
        with_fee, total_contributed = _simulate_balance(initial, monthly, annual_return_pct, expense_ratio_pct, months)
        zero_fee, _ = _simulate_balance(initial, monthly, annual_return_pct, 0.0, months)
        cost_impact = round(zero_fee - with_fee, 2)
        horizons.append({
            "years": years,
            "final_value_with_fee": with_fee,
            "final_value_zero_fee": zero_fee,
            "total_contributed": total_contributed,
            "cost_impact": cost_impact,
            "cost_impact_pct_of_zero_fee": round(cost_impact / zero_fee * 100, 2) if zero_fee > 0 else None,
        })
    return {"available": True, "expense_ratio_pct": expense_ratio_pct, "horizons": horizons}


def simulate_total_ownership(tickers: list[str], initial_capital: float, monthly_contribution: float, annual_return_pct: float) -> dict:
    """The one entry point. Fetches each ticker's REAL expense_ratio_pct
    from the already-cached ETF overview (zero new FMP calls beyond the
    existing 24h cache) and runs the SAME deterministic simulation for
    every ticker, so any difference between them is attributable ONLY to
    their real cost difference — never to a different assumption being
    silently applied per ticker."""
    from app.services.etf.service import NotAnETFError, get_etf_overview

    rows = []
    for ticker in tickers:
        try:
            overview = get_etf_overview(ticker, use_cache=True, lang="es")
            expense_ratio = overview["costs"]["expense_ratio_pct"]
            name = overview["identification"]["name"]
        except NotAnETFError:
            expense_ratio = None
            name = None
        except Exception:
            logger.exception("total_ownership: get_etf_overview(%s) raised unexpectedly", ticker)
            expense_ratio = None
            name = None

        result = _simulate_one_ticker(expense_ratio, initial_capital, monthly_contribution, annual_return_pct)
        rows.append({"ticker": ticker, "name": name, **result})

    return {
        "assumptions": {
            "initial_capital": initial_capital,
            "monthly_contribution": monthly_contribution,
            "annual_return_pct_hypothetical": annual_return_pct,
            "methodology_es": (
                "Simulación mensual determinista: cada mes se agrega tu aportación, "
                "se aplica el rendimiento hipotético que elegiste, y luego se descuenta "
                "la comisión anual del fondo (prorrateada por mes). El rendimiento es un "
                "supuesto tuyo para comparar costos — no es una predicción ni una "
                "recomendación de Nuvos sobre el rendimiento real de ningún ETF."
            ),
        },
        "tickers": rows,
    }
