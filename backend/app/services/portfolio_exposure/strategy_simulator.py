"""
Nuvos Plus — Portfolio Simulator ("Strategy Builder"): backtest de una
composición hipotética de ETFs con capital inicial, aportaciones
mensuales opcionales y rebalanceo periódico opcional.

Reutiliza por completo la infraestructura de historical.py — misma
fuente de precios (FMP dividend-adjusted EOD), mismo `align_series`
estricto (si cualquier ticker tiene un hueco real de cobertura en la
ventana pedida, la simulación entera es 'unavailable', nunca se rellena
con un promedio ni se recorta en silencio), mismas `compute_
annualized_volatility`/`compute_max_drawdown`. Este módulo NO repite
ninguna de esas implementaciones — solo agrega la lógica nueva que
historical.py no tenía: aportaciones periódicas y rebalanceo.

Dos series se calculan, con metodologías deliberadamente distintas:

1. `twrr_index` — Time-Weighted Return: compra-y-retención con pesos
   fijos en t0, exactamente como `build_normalized_index` ya lo hace
   para "Antes de invertir". CAGR/volatilidad/drawdown/Sharpe se
   calculan SOLO sobre esta curva — es la métrica correcta para
   comparar la ESTRATEGIA en sí (su asignación/rebalanceo), sin que el
   momento de las aportaciones la distorsione.
2. `money_weighted` — el valor real del dinero invertido, con
   aportaciones mensuales y rebalanceo aplicados. Se reporta como
   crecimiento simple (valor final vs. total aportado), NUNCA como un
   "CAGR" — un CAGR calculado ingenuamente sobre capital que entra en
   momentos distintos sería un número fabricado/engañoso (ver regla de
   "nunca una métrica inventada" del resto del repo).

MVP explícito, mismo que historical.py: todos los tickers deben cotizar
en USD y el capital se trata en USD — no hay tipo de cambio histórico en
el repo. Sin acceso a holdings (ver provider.py), así que esto simula
asignaciones de ETFs completos, nunca "qué hay dentro" de cada uno.
"""
from __future__ import annotations

from datetime import date, datetime, timedelta

from app.services.etf.metrics import _SHARPE_ASSUMED_RISK_FREE_RATE_PCT
from app.services.portfolio_exposure.historical import (
    _cagr,
    align_series,
    build_normalized_index,
    compute_annualized_volatility,
    compute_max_drawdown,
    fetch_adjusted_price_series,
    weights_sum_to_one,
)

_SIMULATOR_PERIOD_YEARS = {"1y": 1, "3y": 3, "5y": 5, "10y": 10}
_REBALANCE_FREQUENCIES = {"none", "monthly", "quarterly", "annual"}
_MAX_ALLOCATIONS = 10  # paridad con MAX_LAB_POSITIONS (app/services/portfolio_lab/lab.py)

# Benchmarks (2026-12-30) — comparación honesta de "tu estrategia" contra dos
# referencias ampliamente conocidas, sobre la EXACTA misma ventana [start,
# end] que el usuario pidió (nunca una ventana distinta que infle o reduzca
# artificialmente la comparación). SPY (S&P 500 total) y un clásico 60/40
# acciones/bonos (SPY/BND) — ambos ETFs reales, mismo motor de precios, cero
# lógica nueva de valuación.
_BENCHMARKS: dict[str, dict[str, float]] = {
    "sp500": {"SPY": 1.0},
    "classic_60_40": {"SPY": 0.6, "BND": 0.4},
}

# Pruebas de estrés (2026-12-30) — ventanas históricas REALES y curadas, no
# simuladas ni hipotéticas, sobre la asignación del propio usuario. Un
# "escenario" aquí es siempre un hecho verificable del pasado (qué le habría
# pasado a ESTA combinación de ETFs durante ESTA crisis real), nunca una
# proyección ni una probabilidad futura.
_STRESS_WINDOWS: dict[str, dict[str, str]] = {
    "covid_crash_2020": {"start": "2020-02-19", "end": "2020-03-23", "label_es": "Crash COVID (feb–mar 2020)", "label_en": "COVID crash (Feb–Mar 2020)"},
    "bear_market_2022": {"start": "2022-01-03", "end": "2022-10-12", "label_es": "Mercado bajista 2022 (tasas de interés)", "label_en": "2022 bear market (rate hikes)"},
}


class StrategySimulationValidationError(Exception):
    """Problema de forma de la solicitud — siempre 400 en la capa de ruta."""


def _validate_inputs(allocations: dict[str, float], initial_capital: float, monthly_contribution: float, period: str, rebalance_frequency: str) -> None:
    if not allocations or len(allocations) > _MAX_ALLOCATIONS:
        raise StrategySimulationValidationError(f"Se requiere entre 1 y {_MAX_ALLOCATIONS} ETFs en la estrategia.")
    if len(set(allocations)) != len(allocations):
        raise StrategySimulationValidationError("Tickers duplicados en la estrategia.")
    if not weights_sum_to_one(allocations):
        raise StrategySimulationValidationError("Los pesos de la estrategia deben sumar 100%.")
    if initial_capital <= 0:
        raise StrategySimulationValidationError("El capital inicial debe ser mayor a 0.")
    if monthly_contribution < 0:
        raise StrategySimulationValidationError("La aportación mensual no puede ser negativa.")
    if period not in _SIMULATOR_PERIOD_YEARS:
        raise StrategySimulationValidationError(f"Periodo inválido — válidos: {sorted(_SIMULATOR_PERIOD_YEARS)}.")
    if rebalance_frequency not in _REBALANCE_FREQUENCIES:
        raise StrategySimulationValidationError(f"Frecuencia de rebalanceo inválida — válidas: {sorted(_REBALANCE_FREQUENCIES)}.")


def _month_key(iso_date: str) -> tuple[int, int]:
    d = date.fromisoformat(iso_date)
    return (d.year, d.month)


def _rebalance_boundary(prev_iso: str, cur_iso: str, frequency: str) -> bool:
    prev, cur = date.fromisoformat(prev_iso), date.fromisoformat(cur_iso)
    if frequency == "monthly":
        return (prev.year, prev.month) != (cur.year, cur.month)
    if frequency == "quarterly":
        return (prev.year, (prev.month - 1) // 3) != (cur.year, (cur.month - 1) // 3)
    if frequency == "annual":
        return prev.year != cur.year
    return False


def _fetch_and_align(weights: dict[str, float], start_date: str, end_date: str, *, price_cache: dict | None = None) -> dict:
    """Shared fetch+align step — used for the user's own strategy, each
    benchmark, and each stress window alike. Returns {"ok": True, "dates":
    [...], "aligned": {...}} or {"ok": False, "reason": ..., "ticker"?: ...,
    "detail"?: ...} — never raises for a real-world data gap.

    `price_cache` is an optional in-request memo keyed by (ticker, start,
    end) — e.g. SPY is shared by both "sp500" and "classic_60_40" over the
    exact same window, so the caller passes one shared dict across both
    calls to avoid fetching it twice from FMP (cost + latency, never a new
    retry per app.core.fmp_budget's "no agregues reintentos" rule)."""
    series_map: dict[str, list[dict]] = {}
    for ticker in weights:
        cache_key = (ticker, start_date, end_date)
        if price_cache is not None and cache_key in price_cache:
            series = price_cache[cache_key]
        else:
            fetched = fetch_adjusted_price_series(ticker, start_date, end_date)
            series = fetched["series"]
            if price_cache is not None:
                price_cache[cache_key] = series
        if not series:
            return {"ok": False, "reason": "no_price_data", "ticker": ticker}
        series_map[ticker] = series

    aligned_result = align_series(series_map)
    if not aligned_result.get("ok"):
        return {"ok": False, "reason": aligned_result.get("reason", "insufficient_coverage"), "detail": aligned_result.get("unavailable")}
    return aligned_result


def _twrr_stats(weights: dict[str, float], dates: list[str], aligned: dict[str, list[float]], *, include_index: bool) -> dict:
    """Compra-y-retención, pesos fijos en t0 — la MISMA fórmula para la
    estrategia del usuario y para cada benchmark, nunca una segunda
    implementación. `include_index` solo controla si se serializa la curva
    completa (el usuario sí la necesita para graficar; cada benchmark en
    la comparación lateral no, para no triplicar el payload)."""
    index = build_normalized_index(weights, dates, aligned)
    values = [row["value"] for row in index]
    volatility = compute_annualized_volatility(values)
    max_drawdown = compute_max_drawdown(values, dates)
    cagr = _cagr(values[0], values[-1], dates[0], dates[-1])
    sharpe_ratio = (
        round((cagr["value"] - _SHARPE_ASSUMED_RISK_FREE_RATE_PCT) / volatility["value"], 2)
        if cagr.get("value") is not None and volatility.get("value") not in (None, 0)
        else None
    )
    out = {
        "status": "ok",
        "cagr_pct": cagr.get("value"),
        "annualized_volatility_pct": volatility.get("value"),
        "maximum_drawdown_pct": max_drawdown.get("value"),
        "sharpe_ratio": sharpe_ratio,
        "assumed_risk_free_rate_pct": _SHARPE_ASSUMED_RISK_FREE_RATE_PCT,
    }
    if include_index:
        out["index"] = index
    return out


def _compute_benchmarks(start_date: str, end_date: str) -> dict:
    """Cada benchmark se calcula sobre su PROPIA ventana alineada — SPY/BND
    no comparten necesariamente los mismos huecos de cobertura que los
    tickers de la estrategia del usuario, así que nunca se reutiliza el
    `aligned` de la estrategia para esto. Un benchmark individual puede
    quedar 'unavailable' sin tumbar la simulación completa."""
    out: dict[str, dict] = {}
    price_cache: dict = {}
    for key, weights in _BENCHMARKS.items():
        aligned_result = _fetch_and_align(weights, start_date, end_date, price_cache=price_cache)
        if not aligned_result.get("ok"):
            out[key] = {"status": "unavailable", "reason": aligned_result.get("reason", "insufficient_coverage")}
            continue
        # include_index=True: el frontend grafica las 3 curvas (estrategia +
        # ambos benchmarks) normalizadas en el mismo chart — sin la curva no
        # hay comparación visual honesta, solo números sueltos.
        out[key] = _twrr_stats(weights, aligned_result["dates"], aligned_result["aligned"], include_index=True)
    return out


def _compute_stress_tests(weights: dict[str, float]) -> dict:
    """Ventanas históricas reales (ver _STRESS_WINDOWS) — un ETF que no
    cotizaba todavía en esa fecha (p. ej. lanzado después de 2022) hace que
    ESA prueba puntual quede 'unavailable', nunca las demás ni la
    simulación completa."""
    out: dict[str, dict] = {}
    for key, window in _STRESS_WINDOWS.items():
        aligned_result = _fetch_and_align(weights, window["start"], window["end"])
        if not aligned_result.get("ok"):
            out[key] = {"status": "unavailable", "reason": aligned_result.get("reason", "insufficient_coverage"), "label_es": window["label_es"], "label_en": window["label_en"]}
            continue
        dates, aligned = aligned_result["dates"], aligned_result["aligned"]
        index = build_normalized_index(weights, dates, aligned)
        values = [row["value"] for row in index]
        max_drawdown = compute_max_drawdown(values, dates)
        out[key] = {
            "status": "ok",
            "label_es": window["label_es"],
            "label_en": window["label_en"],
            "start_date": dates[0],
            "end_date": dates[-1],
            "return_pct": round(values[-1] / values[0] * 100 - 100, 2),
            "maximum_drawdown_pct": max_drawdown.get("value"),
        }
    return out


def simulate_strategy(
    allocations: dict[str, float],
    initial_capital: float,
    monthly_contribution: float,
    period: str,
    rebalance_frequency: str,
) -> dict:
    _validate_inputs(allocations, initial_capital, monthly_contribution, period, rebalance_frequency)

    years = _SIMULATOR_PERIOD_YEARS[period]
    request_end = date.today()
    start_date = (request_end - timedelta(days=365 * years)).isoformat()
    end_date = request_end.isoformat()

    aligned_result = _fetch_and_align(allocations, start_date, end_date)
    if not aligned_result.get("ok"):
        return {"status": "unavailable", "reason": aligned_result.get("reason", "insufficient_coverage"), "ticker": aligned_result.get("ticker"), "detail": aligned_result.get("detail")}

    dates: list[str] = aligned_result["dates"]
    aligned: dict[str, list[float]] = aligned_result["aligned"]

    # ── 1) Time-weighted return (pesos fijos, sin aportaciones) ──
    twrr_stats = _twrr_stats(allocations, dates, aligned, include_index=True)
    twrr_index = twrr_stats.pop("index")
    cagr = {"value": twrr_stats["cagr_pct"]}
    volatility = {"value": twrr_stats["annualized_volatility_pct"]}
    max_drawdown = {"value": twrr_stats["maximum_drawdown_pct"]}
    sharpe_ratio = twrr_stats["sharpe_ratio"]

    # ── 1b) Benchmarks (misma ventana) y pruebas de estrés (ventanas fijas) ──
    # Enriquecimiento secundario: el resultado principal del usuario (arriba)
    # ya está calculado — un fallo inesperado aquí (bug, forma de dato no
    # prevista) nunca debe tumbar la simulación completa, solo degradar
    # estas 2 secciones a "unavailable" (Nuvos nunca falla al abrir).
    try:
        benchmarks = _compute_benchmarks(dates[0], dates[-1])
    except Exception:
        benchmarks = {key: {"status": "unavailable", "reason": "unexpected_error"} for key in _BENCHMARKS}
    try:
        stress_tests = _compute_stress_tests(allocations)
    except Exception:
        stress_tests = {
            key: {"status": "unavailable", "reason": "unexpected_error", "label_es": window["label_es"], "label_en": window["label_en"]}
            for key, window in _STRESS_WINDOWS.items()
        }

    # ── 2) Money-weighted real simulation (aportaciones + rebalanceo) ──
    values: dict[str, float] = {t: w * initial_capital for t, w in allocations.items()}
    total_contributed = initial_capital
    money_series: list[dict] = [{"date": dates[0], "value": round(sum(values.values()), 2)}]
    for i in range(1, len(dates)):
        for t in allocations:
            values[t] *= aligned[t][i] / aligned[t][i - 1]

        if monthly_contribution > 0 and _month_key(dates[i]) != _month_key(dates[i - 1]):
            total_contributed += monthly_contribution
            for t, w in allocations.items():
                values[t] += monthly_contribution * w

        if _rebalance_boundary(dates[i - 1], dates[i], rebalance_frequency):
            total = sum(values.values())
            values = {t: total * w for t, w in allocations.items()}

        money_series.append({"date": dates[i], "value": round(sum(values.values()), 2)})

    final_value = money_series[-1]["value"]
    total_growth_pct = round((final_value / total_contributed - 1) * 100, 2) if total_contributed > 0 else None

    return {
        "status": "ok",
        "period": period,
        "start_date": dates[0],
        "end_date": dates[-1],
        "allocations": allocations,
        "rebalance_frequency": rebalance_frequency,
        "twrr": {
            "index": twrr_index,
            "cagr_pct": cagr.get("value"),
            "annualized_volatility_pct": volatility.get("value"),
            "maximum_drawdown_pct": max_drawdown.get("value"),
            "sharpe_ratio": sharpe_ratio,
            "assumed_risk_free_rate_pct": _SHARPE_ASSUMED_RISK_FREE_RATE_PCT,
            "methodology": "Compra-y-retención con pesos fijos en t0 (sin aportaciones ni rebalanceo) — mide la estrategia en sí, no el efecto de cuándo entró el dinero.",
        },
        "money_weighted": {
            "series": money_series,
            "initial_capital": initial_capital,
            "monthly_contribution": monthly_contribution,
            "total_contributed": round(total_contributed, 2),
            "final_value": final_value,
            "total_growth_pct": total_growth_pct,
            "methodology": "Valor real del dinero con aportaciones mensuales y rebalanceo aplicados — un crecimiento simple (final vs. aportado), nunca una tasa anualizada: el momento de cada aportación distorsionaría un CAGR calculado sobre esto.",
        },
        "benchmarks": benchmarks,
        "stress_tests": stress_tests,
    }
