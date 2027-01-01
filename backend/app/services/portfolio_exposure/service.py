"""
Nuvos Plus — Fase 4A/4C: orchestrator. Two entry points the routes call:

  - get_portfolio_exposure(user_id, portfolio_id) — today's real exposure.
  - simulate_portfolio_addition(user_id, portfolio_id, ticker, amount) —
    Fase 4C-1's "Antes de invertir": before/after exposure for a
    hypothetical new-money contribution.

Both read the EXISTING `user_portfolio` table (same query shape as
app.api.routes.sync.get_portfolio — no second storage system), fan out
valuation across positions with bounded concurrency (same discipline as
app.api.routes.etf's card-fetch semaphore), and share the exact same
`_build_valued_positions` fetch + `combiner.compute_full_exposure` math —
there is no second implementation of valuation/weighting/sector/country
formulas for the simulator.

A third entry point, simulate_portfolio_addition_with_history (Fase 5B/
5B.1), adds the retrospective historical comparison — it calls
_build_valued_positions exactly ONCE, same as the other two, so the
"before" and "after" historical curves are built from the SAME price/FX/
classification snapshot, never a second live fetch for either half.

Strictly read-only: this module contains no INSERT/UPDATE/DELETE against
user_portfolio anywhere, and never will — the simulator in particular must
never accidentally touch real positions (see combiner.py's docstring)."""
import asyncio
import logging
import time

from app.api.routes.sync import _parse_portfolio
from app.core.cache import cache_get, cache_set
from app.core.database import run_query_verified_nonempty
from app.services.asset_classification import ETF
from app.services.portfolio_exposure import combiner
from app.services.portfolio_exposure.insights import build_insights

logger = logging.getLogger(__name__)

_VALUATION_CONCURRENCY = 4
_TTL_RESPONSE_S = 60  # matches get_fmp_quote_price's own 60s quote cache — no point caching longer

_EMPTY_EXPOSURE = {
    "valuation": {"total_value_verified": None, "total_cost_basis_all_positions": 0.0, "position_count": 0, "verified_position_count": 0, "unverifiable_position_count": 0, "valuation_coverage_pct": None},
    "positions": [],
    "composition": {"equity_value": 0.0, "equity_pct": None, "etf_value": 0.0, "etf_pct": None, "unknown_asset_value_cost_basis": 0.0},
    "sector_exposure": {"by_sector": [], "coverage_pct": None, "unclassified_value": 0.0, "non_equity_style_value": 0.0, "eligible_for_sector_value": 0.0},
    "geographic_exposure": {"by_country": [], "equity_domicile_coverage_pct": None, "etf_underlying_coverage_pct": None, "etf_non_applicable_value": 0.0, "note_es": ""},
    "concentration": {"top_positions": [], "largest_single_position_pct": None},
}


class PortfolioNotFoundError(Exception):
    """Raised when `portfolio_id` doesn't belong to `user_id` (or doesn't
    exist at all) — the route turns this into 404, never a 500, and never
    leaks whether the portfolio_id exists for a DIFFERENT user."""


async def _read_portfolio(user_id: str, portfolio_id: str) -> dict:
    result = await run_query_verified_nonempty(
        lambda db: db.table("user_portfolio")
        .select("positions, portfolio_name, updated_at")
        .eq("user_id", user_id)
        .eq("portfolio_id", portfolio_id)
    )
    if not result.data:
        raise PortfolioNotFoundError(portfolio_id)
    parsed = _parse_portfolio(result.data[0]["positions"])
    return {**parsed, "portfolio_name": result.data[0]["portfolio_name"]}


def _strip_internal_fields(position: dict) -> dict:
    return {k: v for k, v in position.items() if not k.startswith("_")}


async def _build_valued_positions(user_id: str, portfolio_id: str, use_cache: bool) -> tuple[list[dict], str, dict]:
    """The ONE fetch of a user's real positions — reused identically by
    get_portfolio_exposure (today's exposure) and
    simulate_portfolio_addition (the "before" half of a simulation), so
    the two can never drift onto different snapshots of the same
    portfolio. Returns (valued_positions, portfolio_currency, portfolio).
    `valued_positions` is empty (never None) for a portfolio with no
    positions — callers branch on that, not on an exception."""
    portfolio = await _read_portfolio(user_id, portfolio_id)
    raw_positions = portfolio["positions"]
    portfolio_currency = portfolio.get("currency") or "USD"

    if not raw_positions:
        return [], portfolio_currency, portfolio

    agg = combiner.aggregate_and_classify(raw_positions)
    semaphore = asyncio.Semaphore(_VALUATION_CONCURRENCY)

    async def _value_one(position: dict) -> dict:
        async with semaphore:
            return await asyncio.to_thread(combiner.value_position, position, portfolio_currency)

    valued = list(await asyncio.gather(*(_value_one(p) for p in agg)))
    return valued, portfolio_currency, portfolio


async def get_portfolio_exposure(user_id: str, portfolio_id: str = "default", use_cache: bool = True) -> dict:
    """Ownership is enforced by construction — `user_id` comes from
    `get_current_user_id` (JWT-derived) at the route layer, never from a
    client-supplied field, and the Supabase query itself filters by it.
    A portfolio_id that exists but belongs to someone else is
    indistinguishable here from one that doesn't exist at all (both raise
    PortfolioNotFoundError) — no information about other users' portfolios
    is ever observable through this function."""
    cache_key = f"portfolio_exposure:{user_id}:{portfolio_id}"
    if use_cache:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

    valued, portfolio_currency, portfolio = await _build_valued_positions(user_id, portfolio_id, use_cache)

    if not valued:
        result = {
            "portfolio_id": portfolio_id,
            "portfolio_name": portfolio.get("portfolio_name"),
            "currency": portfolio_currency,
            "generated_at": time.time(),
            "insights": [],
            "unverifiable_positions": [],
            **_EMPTY_EXPOSURE,
        }
        return result

    exposure = combiner.compute_full_exposure(valued)
    insights = build_insights(valued, exposure["sector_exposure"], exposure["concentration"], exposure["valuation"])
    unverifiable_positions = [{"ticker": p["ticker"], "reason": p["unverifiable_reason"]} for p in valued if not p["verifiable"]]

    result = {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("portfolio_name"),
        "currency": portfolio_currency,
        "generated_at": time.time(),
        "valuation": exposure["valuation"],
        "positions": [_strip_internal_fields(p) for p in exposure["positions"]],
        "composition": exposure["composition"],
        "sector_exposure": exposure["sector_exposure"],
        "geographic_exposure": exposure["geographic_exposure"],
        "concentration": exposure["concentration"],
        "insights": insights,
        "unverifiable_positions": unverifiable_positions,
    }

    if exposure["valuation"]["verified_position_count"] > 0:
        cache_set(cache_key, result, ttl=_TTL_RESPONSE_S)
    return result


def _serialize_exposure_block(block: dict) -> dict:
    """Same `_strip_internal_fields` treatment compute_full_exposure's
    "positions" list needs before crossing the API boundary — shared by
    both the "before" and "after" blocks of a simulation response."""
    return {**block, "positions": [_strip_internal_fields(p) for p in block["positions"]]}


async def simulate_portfolio_addition(user_id: str, portfolio_id: str, ticker: str, amount, use_cache: bool = True) -> dict:
    """Fase 4C-1: 'Antes de invertir'. Fetches the user's REAL positions
    exactly once (same `_build_valued_positions` as get_portfolio_exposure
    — same snapshot, same prices, same FX rates, same classifications),
    builds the one hypothetical position, and hands both to
    combiner.simulate_addition — which is where every before/after number
    actually gets computed, using the exact same formulas as today's real
    exposure. This function does no math of its own.

    Raises PortfolioNotFoundError (404) or
    combiner.InvalidSimulationInputError (422, bad ticker/amount) — never
    silently degrades either into a misleading result."""
    valued, portfolio_currency, portfolio = await _build_valued_positions(user_id, portfolio_id, use_cache)

    hypothetical = await asyncio.to_thread(combiner.build_hypothetical_position, ticker, amount, portfolio_currency)
    sim = combiner.simulate_addition(valued, hypothetical)

    return {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("portfolio_name"),
        "currency": portfolio_currency,
        "generated_at": time.time(),
        "amount": sim["amount"],
        "hypothetical_ticker": sim["hypothetical_ticker"],
        "hypothetical_asset_class": sim["hypothetical_asset_class"],
        "before_had_no_verified_positions": sim["before_had_no_verified_positions"],
        "before": _serialize_exposure_block(sim["before"]),
        "after": _serialize_exposure_block(sim["after"]),
        "sector_deltas": sim["sector_deltas"],
        "country_deltas": sim["country_deltas"],
        "note_es": (
            "Esta es una simulación por importe — no representa una orden de compra, no ejecuta ninguna transacción "
            "y no modifica tu portafolio real. No incluye comisiones, impuestos ni la disponibilidad de compra de "
            "fracciones de título."
        ),
        "note_en": (
            "This is an amount-based simulation — it is not a purchase order, executes no transaction, and does not "
            "modify your real portfolio. It does not account for fees, taxes, or fractional-share availability."
        ),
    }


async def simulate_portfolio_addition_with_history(user_id: str, portfolio_id: str, ticker: str, amount, period: str, use_cache: bool = True) -> dict:
    """Fase 5B/5B.1 — the retrospective historical comparison on top of
    'Antes de invertir'. Fetches the user's REAL positions exactly ONCE
    (same `_build_valued_positions` as the other two entry points — one
    snapshot, never a second live fetch for the 'after' half), builds the
    one hypothetical position, and hands both to combiner.simulate_addition
    for the SAME before/after weights the plain simulator already uses.
    historical.compare_composition_history then reads those weights'
    full-precision `_weight_fraction` (never the rounded, display-only
    `weight_pct`) to build both retrospective curves.

    Raises PortfolioNotFoundError (404) or
    combiner.InvalidSimulationInputError (422) exactly like
    simulate_portfolio_addition. Never raises for a historical-data gap —
    that always comes back as history={"available": False, "reason": ...}
    inside a normal 200 response, per historical.py's own contract."""
    from app.services.portfolio_exposure import historical

    valued, portfolio_currency, portfolio = await _build_valued_positions(user_id, portfolio_id, use_cache)

    hypothetical = await asyncio.to_thread(combiner.build_hypothetical_position, ticker, amount, portfolio_currency)
    sim = combiner.simulate_addition(valued, hypothetical)

    history = await asyncio.to_thread(
        historical.compare_composition_history,
        sim["before"]["positions"],
        sim["after"]["positions"],
        portfolio_currency,
        period,
    )

    return {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("portfolio_name"),
        "currency": portfolio_currency,
        "generated_at": time.time(),
        "amount": sim["amount"],
        "hypothetical_ticker": sim["hypothetical_ticker"],
        "hypothetical_asset_class": sim["hypothetical_asset_class"],
        "before_had_no_verified_positions": sim["before_had_no_verified_positions"],
        "history": history,
        "note_es": (
            "Esta es una simulación retrospectiva por importe — no representa una orden de compra, no ejecuta "
            "ninguna transacción, no modifica tu portafolio real y no predice resultados futuros. Los pesos "
            "aplicados al pasado son los de hoy; no representan el historial real de operaciones del usuario."
        ),
        "note_en": (
            "This is a retrospective amount-based simulation — it is not a purchase order, executes no transaction, "
            "does not modify your real portfolio, and does not predict future results. The weights applied to the "
            "past are today's; they do not represent the user's real trading history."
        ),
    }


async def simulate_single_asset_buy_and_hold(ticker: str, amount) -> dict:
    """'Antes de invertir → ¿Qué habría pasado si hubieras invertido?'
    (Fase 9) — ticker aislado, SIN portafolio: a diferencia de
    simulate_portfolio_addition_with_history, no hay 'antes/después' de
    una composición real, solo una compra hipotética única y retención.
    Única llamada I/O, en un hilo aparte (igual que
    simulate_portfolio_addition_with_history ya hace para
    historical.compare_composition_history — ambas funciones hacen
    requests síncronas a FMP).

    Levanta combiner.InvalidSimulationInputError (422, ticker/monto
    inválido) — nunca para un hueco de datos histórico de un periodo
    concreto, que siempre viene como periods[period].available = False
    dentro de un 200 normal."""
    from app.services.portfolio_exposure import historical
    return await asyncio.to_thread(historical.simulate_buy_and_hold, ticker, amount)


async def simulate_real_position_buy_and_hold(user_id: str, portfolio_id: str, ticker: str) -> dict:
    """'Antes de invertir → ¿Qué habría pasado si hubieras invertido?' con
    la posición REAL del usuario en `ticker` (Diego, 2026-12-15): a
    diferencia de simulate_single_asset_buy_and_hold (monto hipotético,
    periodos sintéticos YTD/1y/3y/5y), aquí no hay monto ni periodo que
    elegir — se usan las compras REALES ya guardadas en `user_portfolio`
    para este ticker, cada una con su propio monto y fecha real.

    Reutiliza `_read_portfolio` (la MISMA lectura de Supabase que
    get_portfolio_exposure/simulate_portfolio_addition ya usan — ningún
    segundo acceso a `user_portfolio`) y filtra sus posiciones ABIERTAS
    por ticker; las posiciones cerradas (`closed_positions`) nunca entran
    aquí, porque esto responde '¿cuánto valdría HOY lo que todavía tengo
    invertido en esta empresa?', no un historial de todo lo que alguna
    vez compró y ya vendió.

    Levanta PortfolioNotFoundError (404, igual que el resto de este
    módulo) o combiner.InvalidSimulationInputError con reason
    'no_real_position' si el usuario no tiene ninguna posición abierta en
    ese ticker (el llamador HTTP debe usar esto para decidir si mostrar
    la pestaña — nunca se fabrica un resultado con capital cero)."""
    from app.services.portfolio_exposure import historical

    portfolio = await _read_portfolio(user_id, portfolio_id)
    raw_positions = portfolio["positions"]
    ticker_norm = (ticker or "").strip().upper()
    lots = [p for p in raw_positions if (p.get("ticker") or "").strip().upper() == ticker_norm]

    if not lots:
        raise combiner.InvalidSimulationInputError("no_real_position")

    return await asyncio.to_thread(historical.simulate_real_position_buy_and_hold, ticker_norm, lots)


async def get_etf_only_exposure(user_id: str, portfolio_id: str = "default", use_cache: bool = True) -> dict:
    """ETF X-Ray (2026-12-30, Diego: 'que se hable SOLO de ETFs') — the
    exact same exposure math as get_portfolio_exposure, but computed on
    the subset of the user's REAL positions whose `asset_class == ETF`
    (via combiner.aggregate_and_classify, same single
    `_build_valued_positions` fetch, same prices/FX/classification
    snapshot). Equity/unknown positions are excluded from the input
    entirely — never shown, never counted in totals — rather than
    labeled 'non-ETF' inside an otherwise-mixed view. Lives inside
    Explorar ETFs, not the full-portfolio Distribución tab."""
    cache_key = f"portfolio_exposure:etf_only:{user_id}:{portfolio_id}"
    if use_cache:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

    valued, portfolio_currency, portfolio = await _build_valued_positions(user_id, portfolio_id, use_cache)
    etf_only = [p for p in valued if p["asset_class"] == ETF]

    if not etf_only:
        result = {
            "portfolio_id": portfolio_id,
            "portfolio_name": portfolio.get("portfolio_name"),
            "currency": portfolio_currency,
            "generated_at": time.time(),
            "has_other_assets": bool(valued),
            "insights": [],
            "unverifiable_positions": [],
            **_EMPTY_EXPOSURE,
        }
        return result

    exposure = combiner.compute_full_exposure(etf_only)
    insights = build_insights(etf_only, exposure["sector_exposure"], exposure["concentration"], exposure["valuation"])
    unverifiable_positions = [{"ticker": p["ticker"], "reason": p["unverifiable_reason"]} for p in etf_only if not p["verifiable"]]

    result = {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("portfolio_name"),
        "currency": portfolio_currency,
        "generated_at": time.time(),
        "has_other_assets": len(etf_only) < len(valued),
        "valuation": exposure["valuation"],
        "positions": [_strip_internal_fields(p) for p in exposure["positions"]],
        "composition": exposure["composition"],
        "sector_exposure": exposure["sector_exposure"],
        "geographic_exposure": exposure["geographic_exposure"],
        "concentration": exposure["concentration"],
        "insights": insights,
        "unverifiable_positions": unverifiable_positions,
    }

    if exposure["valuation"]["verified_position_count"] > 0:
        cache_set(cache_key, result, ttl=_TTL_RESPONSE_S)
    return result


async def simulate_etf_addition(user_id: str, portfolio_id: str, ticker: str, amount, use_cache: bool = True) -> dict:
    """'Antes de invertir' scoped to ETFs only (2026-12-30) — same
    before/after math as simulate_portfolio_addition, but the 'before'
    side is the user's ETF-only holdings (see get_etf_only_exposure), and
    the hypothetical addition is REJECTED up front if it isn't itself a
    real, classifiable ETF — this screen never lets a user simulate
    adding an individual stock, since the whole point is 'qué pasaría si
    agrego otro ETF, de otro sector o índice, a mi portafolio de ETFs'."""
    valued, portfolio_currency, portfolio = await _build_valued_positions(user_id, portfolio_id, use_cache)
    etf_only = [p for p in valued if p["asset_class"] == ETF]

    hypothetical = await asyncio.to_thread(combiner.build_hypothetical_position, ticker, amount, portfolio_currency)
    if hypothetical["asset_class"] != ETF:
        raise combiner.InvalidSimulationInputError("ticker_not_an_etf")

    sim = combiner.simulate_addition(etf_only, hypothetical)

    return {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("portfolio_name"),
        "currency": portfolio_currency,
        "generated_at": time.time(),
        "amount": sim["amount"],
        "hypothetical_ticker": sim["hypothetical_ticker"],
        "hypothetical_asset_class": sim["hypothetical_asset_class"],
        "before_had_no_verified_positions": sim["before_had_no_verified_positions"],
        "before": _serialize_exposure_block(sim["before"]),
        "after": _serialize_exposure_block(sim["after"]),
        "sector_deltas": sim["sector_deltas"],
        "country_deltas": sim["country_deltas"],
        "note_es": (
            "Esta es una simulación por importe sobre tus ETFs — no representa una orden de compra, no ejecuta "
            "ninguna transacción y no modifica tu portafolio real. No incluye comisiones, impuestos ni la "
            "disponibilidad de compra de fracciones de título."
        ),
        "note_en": (
            "This is an amount-based simulation over your ETF holdings — it is not a purchase order, executes no "
            "transaction, and does not modify your real portfolio. It does not account for fees, taxes, or "
            "fractional-share availability."
        ),
    }


async def get_portfolio_correlation(user_id: str, portfolio_id: str = "default", use_cache: bool = True) -> dict:
    """Portfolio X-Ray — capa de portafolio SIEMPRE presente + análisis
    cuantitativo con disponibilidad independiente por bloque (rediseño
    2026-12-31, segundo incidente en producción). Diego: "Portfolio
    X-Ray SIEMPRE debe mostrar el portafolio real del usuario,
    independientemente de cuándo haya comprado sus activos" — por eso
    `positions`/`total_value`/`position_count` en esta respuesta vienen
    de la MISMA exposición ya calculada aquí (combiner.compute_full_exposure,
    la misma que usa get_portfolio_exposure — nunca una segunda
    implementación de valuación/pesos) y NUNCA dependen de que el
    análisis de correlación/riesgo tenga suficiente historial. Solo los
    activos VERIFICABLES entran al cálculo de correlación/riesgo, igual
    que historical.py._weights_from_positions ya exige para la
    comparación histórica — pero incluso 0 o 1 activo verificable sigue
    devolviendo el portafolio completo, con `correlation`/`risk` en su
    propio estado `insufficient_assets`, nunca bloqueando la página."""
    cache_key = f"portfolio_correlation:{user_id}:{portfolio_id}"
    if use_cache:
        cached = cache_get(cache_key)
        if cached is not None:
            return cached

    from app.services.portfolio_exposure.correlation import build_reference_scale, compute_portfolio_correlation, describe_beta, describe_drawdown, describe_volatility
    from app.services.portfolio_exposure.historical import _weights_from_positions

    valued, portfolio_currency, portfolio = await _build_valued_positions(user_id, portfolio_id, use_cache)
    if not valued:
        result = {
            "portfolio_id": portfolio_id,
            "portfolio_name": portfolio.get("portfolio_name"),
            "currency": portfolio_currency,
            "generated_at": time.time(),
            "positions": [],
            "total_value": None,
            "position_count": 0,
            "status": "insufficient_assets",
            "tickers": [],
            "weights": {},
            "data_coverage": {},
            "full_correlation": {},
            "full_correlation_coverage": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True, "preliminary": False, "computed_pairs": 0, "total_pairs": 0, "insufficient_pairs": 0},
            "diagnosis": None,
            "concentrated_exposure": [],
            "risk_contributions": None,
            "correlation_insights": None,
            "analysis_period": None,
            "correlation_education": {"reference_scale": build_reference_scale()},
            "risk": {
                "status": "insufficient_data", "annualized_volatility_pct": None, "max_drawdown_pct": None,
                "weighted_beta": None, "weighted_beta_coverage_pct": None,
                "volatility_explanation": describe_volatility(None), "drawdown_explanation": describe_drawdown(None), "beta_explanation": describe_beta(None),
            },
            "reference_index": "SPY",
        }
        return result

    exposure = combiner.compute_full_exposure(valued)
    weights = _weights_from_positions(exposure["positions"])

    correlation = await compute_portfolio_correlation(weights)

    result = {
        "portfolio_id": portfolio_id,
        "portfolio_name": portfolio.get("portfolio_name"),
        "currency": portfolio_currency,
        "generated_at": time.time(),
        "positions": [_strip_internal_fields(p) for p in exposure["positions"]],
        "total_value": exposure["valuation"]["total_value_verified"],
        "position_count": exposure["valuation"]["position_count"],
        **correlation,
    }

    if correlation["status"] == "ok":
        cache_set(cache_key, result, ttl=_TTL_RESPONSE_S)
    return result


async def get_hypothetical_portfolio_correlation(weights: dict[str, float], name: str | None = None) -> dict:
    """Portfolio X-Ray — Fase 3 (2027-01-01): análisis de correlación/riesgo
    para un portafolio HIPOTÉTICO (construido en Strategy Lab, guardado o
    no). Nunca lee `user_portfolio` — no tiene ni necesita `user_id`, lo
    que por construcción hace imposible que esta función devuelva o toque
    datos del portafolio real de nadie.

    Reutiliza `compute_portfolio_correlation(weights)` SIN cambios — la
    misma función pura que ya usa `get_portfolio_correlation` arriba — así
    que un activo con la misma correlación/peso produce exactamente el
    mismo número sin importar si la canasta es real o hipotética. Lo único
    que esta función agrega es una versión simplificada de `positions`
    (solo nombre + peso; sin acciones/valor de mercado, que no existen
    para una canasta que no es una tenencia real) y `total_value: None`
    (nunca un número de patrimonio fabricado para una simulación)."""
    from app.services.company_names import company_name
    from app.services.portfolio_exposure.correlation import compute_portfolio_correlation

    tickers = sorted(weights)

    async def _name(ticker: str) -> tuple[str, str]:
        return ticker, await asyncio.to_thread(company_name, ticker)

    names = dict(await asyncio.gather(*(_name(t) for t in tickers))) if tickers else {}

    correlation = await compute_portfolio_correlation(weights)

    positions = [
        {
            "ticker": t,
            "name": names.get(t, t),
            "shares": None,
            "market_value": None,
            "weight_pct": round(weights[t] * 100, 4),
            "verifiable": True,
            "unverifiable_reason": None,
        }
        for t in tickers
    ]

    return {
        "source": "hypothetical",
        "portfolio_name": name,
        "currency": "USD",
        "generated_at": time.time(),
        "positions": positions,
        "total_value": None,
        "position_count": len(tickers),
        **correlation,
    }
