"""
Nuvos Plus — Fase 4A: the HTTP surface for the portfolio exposure engine
(app/services/portfolio_exposure/). Strictly read-only — no endpoint here
writes to user_portfolio.

Fase 8C (2026-11-12, Diego): "no Nuvos Plus subscription for now — ship
what's built as free for every authenticated user, decide monetization
later." The Fase 8B premium/admin gate (`require_premium_or_admin`) is
removed; every route below only requires a verified session
(`get_current_user`). Portfolio ownership, RLS, rate limits and the FMP
budget guard are untouched — only the commercial gate is gone."""
import logging
import re

from fastapi import APIRouter, Depends, HTTPException, Request

from app.api.deps import get_current_user
from app.core.cache import cache_get, cache_set
from app.core.database import get_supabase, run_query
from app.core.limiter import limiter
from app.services.portfolio_exposure.combiner import InvalidSimulationInputError
from app.services.portfolio_exposure.pulse_compare import compare_latest_for_portfolio
from app.services.portfolio_exposure.service import (
    PortfolioNotFoundError,
    get_etf_only_exposure,
    get_hypothetical_portfolio_correlation,
    get_portfolio_correlation,
    get_portfolio_exposure,
    simulate_etf_addition,
    simulate_portfolio_addition,
    simulate_portfolio_addition_with_history,
    simulate_real_position_buy_and_hold,
    simulate_single_asset_buy_and_hold,
)
from app.services.portfolio_exposure.strategy_simulator import (
    StrategySimulationValidationError,
    simulate_strategy,
)

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/portfolio-exposure", tags=["portfolio-exposure"])

_TICKER_RE = re.compile(r"^[A-Z]{1,6}([.\-][A-Z]{1,3})?$")
# The ETF explorer's universe also contains international exchange suffixes
# and numeric exchange symbols (for example 2800.HK). Keep the broader
# acceptance local to the read-only ETF addition simulator; other portfolio
# routes retain their existing validation contract.
_ETF_SIMULATION_TICKER_RE = re.compile(r"^[A-Z0-9]{1,12}([.\-][A-Z0-9]{1,5})?$")
_VALID_HISTORY_PERIODS = {"1y", "3y", "5y"}

# Bandas de volatilidad anualizada "típica" por perfil de riesgo declarado
# (Diego, 2026-12-30: ayudar al usuario a entender si SU estrategia
# simulada quedó dentro de lo esperable para su propio perfil, o fuera de
# él). Son bandas DESCRIPTIVAS, no un estándar regulatorio ni una promesa —
# el texto que las acompaña en el frontend debe decir exactamente eso.
_RISK_VOLATILITY_BANDS = {
    "conservative": (0.0, 10.0),
    "moderate": (8.0, 18.0),
    "aggressive": (15.0, 100.0),
}


def _risk_cohort(risk_tolerance: str | None) -> str:
    r = (risk_tolerance or "moderate").lower()
    if "conserv" in r:
        return "conservative"
    if "agres" in r or "aggres" in r:
        return "aggressive"
    return "moderate"


def _volatility_vs_profile(cohort: str, volatility_pct: float | None) -> str | None:
    if volatility_pct is None:
        return None
    low, high = _RISK_VOLATILITY_BANDS[cohort]
    if volatility_pct < low:
        return "lower_than_typical"
    if volatility_pct > high:
        return "higher_than_typical"
    return "typical"

_SIMULATION_ERROR_MESSAGES_ES = {
    "ticker_required": "Escribe un ticker para simular.",
    "ticker_invalid_format": "'{ticker}' no parece un símbolo de ticker válido.",
    "ticker_not_recognized": "No pudimos confirmar que '{ticker}' sea una acción o ETF real — no mostramos una simulación con un activo que no pudimos verificar.",
    "invalid_amount": "El monto no es un número válido.",
    "amount_must_be_positive": "El monto debe ser mayor a cero.",
    "amount_too_large": "El monto es demasiado grande para simular.",
    "portfolio_currency_unknown": "No pudimos confirmar la moneda base de tu portafolio.",
    "no_price": "No pudimos obtener el precio de '{ticker}' en este momento.",
    "no_real_position": "No tienes una posición abierta en '{ticker}' en este portafolio.",
    "ticker_not_an_etf": "'{ticker}' no es un ETF — la radiografía de ETFs solo simula agregar otros ETFs.",
}


@router.get("/{portfolio_id}")
@limiter.limit("20/minute")
async def get_portfolio_exposure_route(request: Request, portfolio_id: str = "default", user: dict = Depends(get_current_user)):
    """Returns get_portfolio_exposure()'s result for the CALLING user's own
    `portfolio_id` — ownership is enforced server-side via `user["id"]`
    from the verified session, never from a client-supplied user id. 404
    if that portfolio doesn't exist (or belongs to someone else — those
    two cases are indistinguishable on purpose, see service.py), 503 if
    the computation fails unexpectedly."""
    try:
        return await get_portfolio_exposure(user["id"], portfolio_id)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except Exception:
        logger.exception("portfolio_exposure route: get_portfolio_exposure(%s) raised unexpectedly", portfolio_id)
        raise HTTPException(status_code=503, detail="No pudimos calcular la exposición de tu portafolio en este momento. Intenta de nuevo en unos segundos.")


@router.post("/{portfolio_id}/simulate")
@limiter.limit("20/minute")
async def simulate_portfolio_addition_route(request: Request, portfolio_id: str, body: dict, user: dict = Depends(get_current_user)):
    """Fase 4C-1 — 'Antes de invertir'. Body: {"ticker": str, "amount": number}.
    Strictly read-only: never writes to user_portfolio, never modifies
    quantities/prices/transactions. 404 if the portfolio doesn't exist (or
    belongs to someone else), 422 for an invalid ticker/amount (never a
    degraded 'simulation' for either), 503 for an unexpected failure."""
    ticker = (body.get("ticker") or "").strip().upper()
    amount = body.get("amount")

    if not ticker:
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_required"])
    if not (_TICKER_RE.match(ticker) or _ETF_SIMULATION_TICKER_RE.match(ticker)):
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_invalid_format"].format(ticker=ticker))

    try:
        return await simulate_portfolio_addition(user["id"], portfolio_id, ticker, amount)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except InvalidSimulationInputError as exc:
        message = _SIMULATION_ERROR_MESSAGES_ES.get(exc.reason, "No pudimos simular esta inversión.").format(ticker=ticker)
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("portfolio_exposure route: simulate_portfolio_addition(%s, %s) raised unexpectedly", portfolio_id, ticker)
        raise HTTPException(status_code=503, detail="No pudimos generar la simulación en este momento. Intenta de nuevo en unos segundos.")


@router.get("/correlation/{portfolio_id}")
@limiter.limit("20/minute")
async def get_portfolio_correlation_route(request: Request, portfolio_id: str = "default", user: dict = Depends(get_current_user)):
    """Portfolio X-Ray (2026-12-31) — correlación + correlación en caídas
    REALES del portafolio del usuario. Reemplaza el prototipo de
    demostración; misma convención de ownership/errores que el resto de
    este router (404 si el portafolio no existe o no es del usuario, 503
    si el cálculo falla de forma inesperada — nunca un dato fabricado en
    ninguno de los dos casos)."""
    try:
        return await get_portfolio_correlation(user["id"], portfolio_id)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except Exception:
        logger.exception("portfolio_exposure route: get_portfolio_correlation(%s) raised unexpectedly", portfolio_id)
        raise HTTPException(status_code=503, detail="No pudimos calcular la correlación de tu portafolio en este momento. Intenta de nuevo en unos segundos.")


@router.post("/correlation/hypothetical")
@limiter.limit("20/minute")
async def get_hypothetical_portfolio_correlation_route(request: Request, body: dict, user: dict = Depends(get_current_user)):
    """Portfolio X-Ray — Fase 3 (2027-01-01): el mismo diagnóstico de
    correlación/riesgo/diversificación que `/correlation/{portfolio_id}`,
    pero para un portafolio HIPOTÉTICO (armado en Strategy Lab, guardado o
    no) en vez del portafolio real del usuario. Body: {"allocations":
    {ticker: weight_pct 0-100, ...}, "name": str opcional}.

    Nunca lee ni escribe `user_portfolio` — `get_hypothetical_portfolio_
    correlation` no recibe ni `user_id` ni `portfolio_id`, así que es
    estructuralmente imposible que esta ruta devuelva o modifique datos
    del patrimonio real de nadie. `user` solo se usa para exigir una
    sesión válida (mismo gate que el resto de este router), no para
    resolver ningún dato.

    Misma validación de forma que /strategy-simulation (regex de ticker,
    conversión % -> fracción en el borde) — nunca una segunda
    implementación de esa validación."""
    allocations_pct = body.get("allocations")
    if not isinstance(allocations_pct, dict) or not allocations_pct:
        raise HTTPException(status_code=422, detail="Se requiere una asignación con al menos un ticker.")
    if len(allocations_pct) > 10:
        raise HTTPException(status_code=422, detail="Máximo 10 activos en un portafolio hipotético.")

    weights: dict[str, float] = {}
    for raw_ticker, raw_weight in allocations_pct.items():
        ticker = str(raw_ticker).strip().upper()
        if not ticker or not _ETF_SIMULATION_TICKER_RE.match(ticker):
            raise HTTPException(status_code=422, detail=f"'{raw_ticker}' no parece un símbolo de ticker válido.")
        try:
            weights[ticker] = float(raw_weight) / 100.0
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail=f"Peso inválido para '{ticker}'.")

    if abs(sum(weights.values()) - 1.0) > 0.005:
        raise HTTPException(status_code=422, detail="Las ponderaciones deben sumar 100%.")

    name = body.get("name")
    name = str(name).strip()[:50] if name else None

    try:
        return await get_hypothetical_portfolio_correlation(weights, name)
    except Exception:
        logger.exception("portfolio_exposure route: get_hypothetical_portfolio_correlation raised unexpectedly")
        raise HTTPException(status_code=503, detail="No pudimos calcular la correlación de este portafolio en este momento. Intenta de nuevo en unos segundos.")


@router.get("/etf-xray/{portfolio_id}")
@limiter.limit("20/minute")
async def get_etf_only_exposure_route(request: Request, portfolio_id: str = "default", user: dict = Depends(get_current_user)):
    """ETF X-Ray (2026-12-30) — same contract as
    get_portfolio_exposure_route, but scoped to only the user's ETF
    holdings. Lives inside Explorar ETFs."""
    try:
        return await get_etf_only_exposure(user["id"], portfolio_id)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except Exception:
        logger.exception("portfolio_exposure route: get_etf_only_exposure(%s) raised unexpectedly", portfolio_id)
        raise HTTPException(status_code=503, detail="No pudimos calcular la radiografía de tus ETFs en este momento. Intenta de nuevo en unos segundos.")


@router.post("/etf-xray/{portfolio_id}/simulate")
@limiter.limit("20/minute")
async def simulate_etf_addition_route(request: Request, portfolio_id: str, body: dict, user: dict = Depends(get_current_user)):
    """'Antes de invertir', scoped to ETFs only. Body: {"ticker": str, "amount": number}.
    422 if the ticker isn't a real, classifiable ETF — this endpoint never
    simulates adding an individual stock."""
    ticker = (body.get("ticker") or "").strip().upper()
    amount = body.get("amount")

    if not ticker:
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_required"])
    if not (_TICKER_RE.match(ticker) or _ETF_SIMULATION_TICKER_RE.match(ticker)):
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_invalid_format"].format(ticker=ticker))

    try:
        return await simulate_etf_addition(user["id"], portfolio_id, ticker, amount)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except InvalidSimulationInputError as exc:
        message = _SIMULATION_ERROR_MESSAGES_ES.get(exc.reason, "No pudimos simular esta inversión.").format(ticker=ticker)
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("portfolio_exposure route: simulate_etf_addition(%s, %s) raised unexpectedly", portfolio_id, ticker)
        raise HTTPException(status_code=503, detail="No pudimos generar la simulación en este momento. Intenta de nuevo en unos segundos.")


@router.post("/{portfolio_id}/simulate-history")
@limiter.limit("10/minute")
async def simulate_portfolio_addition_history_route(request: Request, portfolio_id: str, body: dict, user: dict = Depends(get_current_user)):
    """Fase 5B/5B.1 — comparación histórica retrospectiva entre la
    composición real (A) y la hipotética (B). POST, no GET: mismo motivo
    que /simulate ya usa — el ticker y, sobre todo, el MONTO de la
    aportación son datos del usuario que no deben quedar en una URL
    (logs de acceso, historial del navegador, proxies intermedios); un
    body JSON es la alternativa ya establecida en esta misma API para
    exactamente este caso. Body: {"ticker": str, "amount": number,
    "period": "1y"|"3y"|"5y"}.

    Estrictamente de solo lectura — nunca escribe en user_portfolio, nunca
    persiste el escenario hipotético ni el resultado histórico. Un hueco
    de datos históricos (moneda no-USD, historial insuficiente, proveedor
    sin respuesta, etc.) nunca es un error HTTP: es un 200 con
    `history.available = false` y el motivo exacto — la comparación
    siempre es honesta sobre lo que no pudo construir, nunca lo oculta
    detrás de un 503."""
    ticker = (body.get("ticker") or "").strip().upper()
    amount = body.get("amount")
    period = body.get("period")

    if not ticker:
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_required"])
    if not _TICKER_RE.match(ticker):
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_invalid_format"].format(ticker=ticker))
    if period not in _VALID_HISTORY_PERIODS:
        raise HTTPException(status_code=422, detail=f"'period' debe ser uno de: {', '.join(sorted(_VALID_HISTORY_PERIODS))}.")

    try:
        return await simulate_portfolio_addition_with_history(user["id"], portfolio_id, ticker, amount, period)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except InvalidSimulationInputError as exc:
        message = _SIMULATION_ERROR_MESSAGES_ES.get(exc.reason, "No pudimos simular esta inversión.").format(ticker=ticker)
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("portfolio_exposure route: simulate_portfolio_addition_with_history(%s, %s) raised unexpectedly", portfolio_id, ticker)
        raise HTTPException(status_code=503, detail="No pudimos generar la comparación histórica en este momento. Intenta de nuevo en unos segundos.")


@router.post("/buy-and-hold-simulation")
@limiter.limit("10/minute")
async def buy_and_hold_simulation_route(request: Request, body: dict, user: dict = Depends(get_current_user)):
    """Fase 9 — 'Antes de invertir' → '¿Qué habría pasado si hubieras
    invertido?'. Ticker aislado, SIN portafolio (a diferencia de
    /simulate-history): no hay 'antes/después' de una composición real,
    solo una compra hipotética única y retención desde YTD/1y/3y/5y hasta
    ayer. POST, no GET: mismo motivo que /simulate y /simulate-history ya
    usan — el monto no debe quedar en una URL. Body: {"ticker": str,
    "amount": number}.

    El resultado siempre viene en la moneda NATIVA de cotización del
    activo (nunca convertida a la moneda del portafolio del usuario — no
    existe tipo de cambio histórico en el repo). Estrictamente de solo
    lectura. Un hueco de datos de UN periodo concreto (historial
    insuficiente, proveedor sin respuesta, etc.) nunca es un error HTTP:
    viene como `periods[period].available = false` con el motivo exacto,
    igual que /simulate-history — solo un ticker o monto inválido da
    422."""
    ticker = (body.get("ticker") or "").strip().upper()
    amount = body.get("amount")

    if not ticker:
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_required"])
    if not _TICKER_RE.match(ticker):
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_invalid_format"].format(ticker=ticker))

    try:
        return await simulate_single_asset_buy_and_hold(ticker, amount)
    except InvalidSimulationInputError as exc:
        message = _SIMULATION_ERROR_MESSAGES_ES.get(exc.reason, "No pudimos simular esta inversión.").format(ticker=ticker)
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("portfolio_exposure route: simulate_single_asset_buy_and_hold(%s) raised unexpectedly", ticker)
        raise HTTPException(status_code=503, detail="No pudimos generar la simulación histórica en este momento. Intenta de nuevo en unos segundos.")


@router.post("/strategy-simulation")
@limiter.limit("10/minute")
async def strategy_simulation_route(request: Request, body: dict, user: dict = Depends(get_current_user)):
    """Nuvos Plus — Portfolio Simulator ("Strategy Builder"). Body:
    {"allocations": {ticker: weight_pct 0-100, ...}, "initial_capital":
    number, "monthly_contribution": number (opcional, default 0),
    "period": "1y"|"3y"|"5y"|"10y", "rebalance_frequency":
    "none"|"monthly"|"quarterly"|"annual" (opcional, default "none")}.

    Estrictamente de solo lectura y sin gate de suscripción (Fase 8C,
    2026-11-12: "ship what's built as free"). Nunca gira por un
    portafolio real — solo una asignación hipotética entre ETFs/acciones
    que el usuario arma a mano. Un dato insuficiente (hueco de cobertura,
    ticker sin historial) nunca es un error HTTP: viene como
    {"status": "unavailable", "reason": ...} — solo una solicitud mal
    formada da 422."""
    allocations_pct = body.get("allocations")
    if not isinstance(allocations_pct, dict) or not allocations_pct:
        raise HTTPException(status_code=422, detail="Se requiere una asignación con al menos un ticker.")

    allocations: dict[str, float] = {}
    for raw_ticker, raw_weight in allocations_pct.items():
        ticker = str(raw_ticker).strip().upper()
        if not ticker or not _ETF_SIMULATION_TICKER_RE.match(ticker):
            raise HTTPException(status_code=422, detail=f"'{raw_ticker}' no parece un símbolo de ticker válido.")
        try:
            allocations[ticker] = float(raw_weight) / 100.0
        except (TypeError, ValueError):
            raise HTTPException(status_code=422, detail=f"Peso inválido para '{ticker}'.")

    try:
        initial_capital = float(body.get("initial_capital"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="El capital inicial no es un número válido.")
    try:
        monthly_contribution = float(body.get("monthly_contribution") or 0)
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="La aportación mensual no es un número válido.")

    period = str(body.get("period") or "")
    rebalance_frequency = str(body.get("rebalance_frequency") or "none")

    try:
        result = simulate_strategy(allocations, initial_capital, monthly_contribution, period, rebalance_frequency)
    except StrategySimulationValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception:
        logger.exception("portfolio_exposure route: simulate_strategy raised unexpectedly")
        raise HTTPException(status_code=503, detail="No pudimos generar la simulación en este momento. Intenta de nuevo en unos segundos.")

    # Personalización por perfil de riesgo (2026-12-30) — una lectura extra,
    # aparte: nunca bloquea la simulación si falla (el perfil es contexto
    # adicional, no un requisito para ver el resultado).
    risk_tolerance = None
    try:
        db = get_supabase()
        profile_res = await run_query(db.table("user_profiles").select("risk_tolerance").eq("user_id", user["id"]))
        if profile_res.data:
            risk_tolerance = profile_res.data[0].get("risk_tolerance")
    except Exception:
        logger.exception("portfolio_exposure route: risk_tolerance lookup for strategy-simulation raised unexpectedly")

    if result.get("status") == "ok":
        cohort = _risk_cohort(risk_tolerance)
        low, high = _RISK_VOLATILITY_BANDS[cohort]
        result["risk_profile"] = {
            "declared_risk_tolerance": risk_tolerance,
            "cohort": cohort,
            "typical_volatility_band_pct": {"low": low, "high": high},
            "volatility_vs_profile": _volatility_vs_profile(cohort, result["twrr"]["annualized_volatility_pct"]),
            "note_es": "Estas bandas son descriptivas, no un estándar regulatorio — una referencia de qué tan típica es esta volatilidad para alguien con tu perfil declarado, nunca una promesa ni un límite de riesgo real.",
            "note_en": "These bands are descriptive, not a regulatory standard — a reference for how typical this volatility is for someone with your declared profile, never a promise or a real risk limit.",
        }
    return result


@router.post("/{portfolio_id}/buy-and-hold-simulation/real-position")
@limiter.limit("10/minute")
async def buy_and_hold_real_position_route(request: Request, portfolio_id: str, body: dict, user: dict = Depends(get_current_user)):
    """Fase 10 (Diego, 2026-12-15) — '¿Qué habría pasado si hubieras
    invertido?' con la posición REAL del usuario, no un periodo sintético:
    usa las compras ya guardadas en Portafolio para este ticker (monto y
    fecha reales de cada una), nunca un monto o periodo elegido por el
    usuario en esta pantalla. Body: {"ticker": str}.

    Solo tiene sentido mostrarse cuando el usuario YA tiene una posición
    abierta en ese ticker en este portafolio — 422 'no_real_position' si
    no la tiene (el frontend decide si mostrar esta opción filtrando sus
    propias posiciones ya cargadas, pero el backend nunca confía en esa
    decisión del cliente: siempre vuelve a leer las posiciones reales del
    usuario autenticado). 404 si el portafolio no existe o no es del
    usuario. Estrictamente de solo lectura."""
    ticker = (body.get("ticker") or "").strip().upper()

    if not ticker:
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_required"])
    if not _TICKER_RE.match(ticker):
        raise HTTPException(status_code=422, detail=_SIMULATION_ERROR_MESSAGES_ES["ticker_invalid_format"].format(ticker=ticker))

    try:
        return await simulate_real_position_buy_and_hold(user["id"], portfolio_id, ticker)
    except PortfolioNotFoundError:
        raise HTTPException(status_code=404, detail=f"No encontramos el portafolio '{portfolio_id}'.")
    except InvalidSimulationInputError as exc:
        message = _SIMULATION_ERROR_MESSAGES_ES.get(exc.reason, "No pudimos simular esta inversión.").format(ticker=ticker)
        raise HTTPException(status_code=422, detail=message)
    except Exception:
        logger.exception("portfolio_exposure route: simulate_real_position_buy_and_hold(%s, %s) raised unexpectedly", portfolio_id, ticker)
        raise HTTPException(status_code=503, detail="No pudimos generar la simulación histórica en este momento. Intenta de nuevo en unos segundos.")


_PULSE_CACHE_TTL_S = 60  # corto a propósito -- nunca sirve una respuesta vieja por mucho tiempo tras una corrección de snapshots
_VALID_PULSE_SNAPSHOT_TYPES = {"month_end", "on_demand"}


@router.get("/{portfolio_id}/pulse")
@limiter.limit("20/minute")
async def get_portfolio_pulse_route(request: Request, portfolio_id: str, snapshot_type: str = "month_end", user: dict = Depends(get_current_user)):
    """Fase 6D — Nuvos Pulse: '¿qué cambió entre dos fotografías
    verificables de este portafolio?'. Estrictamente de solo lectura:
    reutiliza `compare_latest_for_portfolio`, que solo consulta
    `portfolio_pulse_snapshots` ya persistidos — nunca genera un snapshot
    nuevo, nunca llama a FMP, nunca modifica `user_portfolio`.

    La propiedad del portafolio se cumple por construcción: la consulta
    interna siempre filtra por `user["id"]` (de la sesión verificada) Y
    `portfolio_id` — nunca acepta un ID de fotografía de otro usuario, y
    un portafolio ajeno o inexistente es indistinguible de uno sin
    historial suficiente (ambos devuelven `insufficient_history`, nunca
    un 404 que confirme si existe).

    Siempre 200 con el contrato propio del motor (`available`,
    `insufficient_history`, `not_comparable`, etc.) — nunca un error HTTP
    para un estado que el propio comparador ya sabe explicar."""
    if snapshot_type not in _VALID_PULSE_SNAPSHOT_TYPES:
        raise HTTPException(status_code=422, detail=f"'snapshot_type' debe ser uno de: {', '.join(sorted(_VALID_PULSE_SNAPSHOT_TYPES))}.")

    cache_key = f"pulse_compare:{user['id']}:{portfolio_id}:{snapshot_type}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached

    try:
        result = await compare_latest_for_portfolio(user["id"], portfolio_id, snapshot_type)
    except Exception:
        logger.exception("portfolio_exposure route: compare_latest_for_portfolio(%s, %s) raised unexpectedly", portfolio_id, snapshot_type)
        raise HTTPException(status_code=503, detail="No pudimos calcular la comparación de Nuvos Pulse en este momento. Intenta de nuevo en unos segundos.")

    cache_set(cache_key, result, ttl=_PULSE_CACHE_TTL_S)
    return result
