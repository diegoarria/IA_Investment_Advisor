"""
Nuvos ETF Intelligence — Fase 2C: ETF Total Ownership HTTP surface.

Strictly read-only and stateless: a deterministic cost simulation only,
never persisted, never tied to any real portfolio or transaction. Reuses
get_etf_overview()'s existing cache for each ticker's real expense_ratio
— no new FMP calls, no new provider, no new rate limiter.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import get_current_user
from app.core.limiter import limiter
from app.services.etf.total_ownership import (
    MAX_TICKERS,
    InvalidOwnershipInputError,
    simulate_total_ownership,
    validate_ownership_request,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/etf/total-ownership", tags=["etf-total-ownership"])

_ERROR_MESSAGES_ES = {
    "tickers_required": "Agrega al menos un ETF para simular.",
    "too_many_tickers": f"Puedes comparar hasta {MAX_TICKERS} ETFs a la vez.",
    "ticker_required": "Cada posición necesita un ticker.",
    "duplicate_ticker": "No puedes agregar el mismo ETF dos veces.",
    "not_an_etf": "No pudimos confirmar que uno de los símbolos sea un ETF real.",
    "invalid_initial_capital": "El capital inicial no es un número válido.",
    "invalid_monthly_contribution": "La aportación mensual no es un número válido.",
    "amount_must_be_positive": "Ingresa un capital inicial o una aportación mensual mayor a cero.",
    "invalid_annual_return": "El rendimiento hipotético no es un número válido.",
    "annual_return_out_of_range": "El rendimiento hipotético debe estar entre -20% y 30%.",
}


@router.post("/simulate")
@limiter.limit("15/minute")
async def simulate_total_ownership_route(request: Request, body: dict, user: dict = Depends(get_current_user)):
    """Body: {"tickers": [str], "initial_capital": number, "monthly_contribution": number, "annual_return_pct": number}.
    Up to MAX_TICKERS real ETFs. 422 for any invalid input, 503 for an
    unexpected failure. Never writes anything, never persists the
    simulation."""
    tickers = body.get("tickers")
    initial_capital = body.get("initial_capital")
    monthly_contribution = body.get("monthly_contribution")
    annual_return_pct = body.get("annual_return_pct")

    try:
        cleaned_tickers, initial, monthly, annual_return = validate_ownership_request(
            tickers, initial_capital, monthly_contribution, annual_return_pct
        )
        result = simulate_total_ownership(cleaned_tickers, initial, monthly, annual_return)
    except InvalidOwnershipInputError as exc:
        message = _ERROR_MESSAGES_ES.get(exc.reason, "No pudimos simular estos costos.")
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("etf_total_ownership route: simulate_total_ownership raised unexpectedly")
        raise HTTPException(status_code=503, detail="No pudimos generar la simulación en este momento. Intenta de nuevo en unos segundos.")

    return result
