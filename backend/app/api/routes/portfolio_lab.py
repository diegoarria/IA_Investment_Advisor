"""
Nuvos ETF Intelligence — Fase 2B: Portfolio Lab HTTP surface.

Strictly read-only and stateless: nothing here reads or writes
user_portfolio, nothing persists the hypothetical basket server-side (see
app/services/portfolio_lab/lab.py's module docstring for why — no new
Supabase table, no migration, per the explicit Fase 2 restrictions). Every
call re-validates its own `positions` body; ownership/auth is still
required (`get_current_user`) only so the same per-user rate limits and
FMP budget discipline as every other ETF route apply, not because the
basket itself belongs to anyone.
"""
import logging

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import get_current_user
from app.core.limiter import limiter
from app.services.portfolio_exposure.combiner import InvalidSimulationInputError
from app.services.portfolio_lab.lab import (
    MAX_LAB_POSITIONS,
    analyze_hypothetical_portfolio,
    validate_lab_positions,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/portfolio-lab", tags=["portfolio-lab"])

_ERROR_MESSAGES_ES = {
    "positions_required": "Agrega al menos un ETF para analizar.",
    "too_many_positions": f"Puedes combinar hasta {MAX_LAB_POSITIONS} ETFs en una misma cartera hipotética.",
    "ticker_required": "Cada posición necesita un ticker.",
    "duplicate_ticker": "No puedes agregar el mismo ETF dos veces en la misma cartera.",
    "invalid_amount": "Cada ponderación debe ser un número.",
    "amount_must_be_positive": "Cada ponderación debe ser mayor a cero.",
    "weights_must_sum_to_100": "Las ponderaciones de tu cartera hipotética deben sumar 100%.",
    "not_an_etf": "No pudimos confirmar que uno de los símbolos sea un ETF real — Portfolio Lab solo combina ETFs verificados.",
    "ticker_not_recognized": "No pudimos confirmar uno de los símbolos como un ETF real.",
    "portfolio_currency_unknown": "No pudimos preparar el análisis en este momento.",
}


@router.post("/analyze")
@limiter.limit("15/minute")
async def analyze_portfolio_lab_route(request: Request, body: dict, user: dict = Depends(get_current_user)):
    """Body: {"positions": [{"ticker": str, "weight_pct": number}, ...]}.
    Up to MAX_LAB_POSITIONS real, verified ETFs, weights summing to ~100%.
    422 for any invalid/unverifiable basket (never a degraded analysis),
    503 for an unexpected failure. Never writes anything, never persists
    the basket — the frontend keeps the hypothetical portfolio definition
    in its own local state and resubmits it on every edit."""
    positions = body.get("positions")
    try:
        cleaned = validate_lab_positions(positions)
        result = analyze_hypothetical_portfolio(cleaned)
    except InvalidSimulationInputError as exc:
        message = _ERROR_MESSAGES_ES.get(exc.reason, "No pudimos analizar esta cartera hipotética.")
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("portfolio_lab route: analyze_hypothetical_portfolio raised unexpectedly")
        raise HTTPException(status_code=503, detail="No pudimos generar el análisis en este momento. Intenta de nuevo en unos segundos.")

    return result
