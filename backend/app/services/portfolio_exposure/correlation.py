"""
Nuvos Plus — Portfolio X-Ray: motor REAL de correlación y correlación en
caídas (2026-12-31). Reemplaza el prototipo 100% de demostración que
existía en el frontend (web/mobile) hasta ahora — esta es la única
implementación de este cálculo en todo el repo; los frontends consumen
el resultado, nunca lo recalculan (Diego: "no duplicar lógica financiera",
"no dejar diferencias de cálculo entre Web y Mobile").

Metodología fijada en docs/NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md —
este módulo implementa exactamente esa definición, no una alternativa:

- Correlación completa: Pearson estándar entre los retornos MENSUALES de
  cada par de activos del portafolio, sobre todo el periodo disponible.
- Correlación en caídas ("downside correlation"): Pearson entre los
  retornos mensuales de un par, restringido a los meses en que el
  retorno del ÍNDICE DE REFERENCIA (S&P 500, mismo benchmark que ya usa
  Strategy Lab — una sola convención en toda la app, nunca una segunda)
  fue negativo. Mínimo 6 meses calificados por par; por debajo de eso,
  ese par se marca `insufficient_data` en vez de mostrar un número poco
  confiable. El promedio general exige al menos un par válido, si no
  también queda `insufficient_data`.

Esta es la definición "condicionada al mercado", no "ambos activos
negativos a la vez" — esa segunda variante fue descartada explícitamente
en el documento de metodología por ser demasiado sensible al tamaño de
muestra en portafolios con pocos años de historial.

Reutiliza SIN modificar: fetch_adjusted_price_series/align_series/
compute_annualized_volatility/compute_max_drawdown (historical.py) para
precios, alineación y riesgo general; get_beta (financial_data_service.py)
para el beta ponderado — ninguna fórmula se reimplementa aquí."""
from __future__ import annotations

import logging
import math
import statistics
from datetime import date, timedelta

from app.services.portfolio_exposure.historical import (
    align_series,
    compute_annualized_volatility,
    compute_max_drawdown,
    fetch_adjusted_price_series,
)

logger = logging.getLogger(__name__)

_REFERENCE_INDEX = "^GSPC"  # S&P 500 — mismo benchmark por defecto que Strategy Lab
_MIN_DOWNSIDE_MONTHS = 6
_YEARS_HISTORY = 5  # ventana real disponible más larga que el repo ya pide en otros flujos de este motor


def _monthly_returns(dates: list[str], values: list[float]) -> list[tuple[str, float]]:
    """Retorno simple mes a mes a partir de una serie diaria ya alineada:
    toma el ÚLTIMO valor real de cada mes calendario (el cierre de fin de
    mes, no un promedio ni un valor sintético) y calcula el retorno contra
    el cierre de fin de mes anterior. Devuelve [(year_month, retorno), ...]
    ascendente. Un mes con un solo día de datos dentro de la ventana no
    puede producir el "cierre de fin de mes" real — se omite, nunca se
    aproxima con el único dato disponible."""
    by_month: dict[str, tuple[str, float]] = {}
    for d, v in zip(dates, values):
        ym = d[:7]
        # como `dates` ya viene ascendente, el último valor visto para cada
        # `ym` es, por construcción, el cierre más reciente de ese mes.
        by_month[ym] = (d, v)
    ordered = sorted(by_month.items())
    out: list[tuple[str, float]] = []
    for i in range(1, len(ordered)):
        prev_val = ordered[i - 1][1][1]
        _, (d, v) = ordered[i]
        if prev_val > 0:
            out.append((ordered[i][0], v / prev_val - 1))
    return out


def _pearson(xs: list[float], ys: list[float]) -> float | None:
    """Correlación de Pearson estándar. None (nunca 0.0) si no hay varianza
    en alguna de las dos series — una serie constante no tiene una
    correlación definida, y 0.0 fingiría "sin relación" en vez de
    "indefinida"."""
    if len(xs) < 2 or len(xs) != len(ys):
        return None
    try:
        if statistics.pstdev(xs) == 0 or statistics.pstdev(ys) == 0:
            return None
        return statistics.correlation(xs, ys)
    except statistics.StatisticsError:
        return None


def compute_full_correlation(monthly_returns: dict[str, dict[str, float]]) -> dict[str, dict[str, float | None]]:
    """Matriz Pearson par a par sobre los meses que AMBOS activos del par
    tienen en común (intersección por `year_month`, nunca forward-fill
    entre activos distintos — eso sería inventar un retorno). `monthly_returns`:
    {ticker: {year_month: retorno}}. Diagonal = None (la correlación de un
    activo consigo mismo no aporta información y el frontend ya la trata
    como celda vacía)."""
    tickers = sorted(monthly_returns)
    matrix: dict[str, dict[str, float | None]] = {t: {} for t in tickers}
    for i, a in enumerate(tickers):
        for b in tickers:
            if a == b:
                matrix[a][b] = None
                continue
            common = sorted(set(monthly_returns[a]) & set(monthly_returns[b]))
            xs = [monthly_returns[a][m] for m in common]
            ys = [monthly_returns[b][m] for m in common]
            matrix[a][b] = _pearson(xs, ys)
    return matrix


def compute_downside_correlation(
    monthly_returns: dict[str, dict[str, float]],
    reference_monthly_returns: dict[str, float],
    min_months: int = _MIN_DOWNSIDE_MONTHS,
) -> dict:
    """Pearson par a par restringido a los meses donde
    `reference_monthly_returns` (S&P 500) fue negativo. Cada par exige
    `min_months` observaciones calificadas; si no las alcanza, se marca
    `insufficient_data` en vez de devolver un valor con una muestra
    frágil. El promedio general solo se calcula sobre los pares SIN
    `insufficient_data`; si ninguno califica, el promedio también queda
    `insufficient_data`."""
    negative_months = {m for m, r in reference_monthly_returns.items() if r < 0}
    tickers = sorted(monthly_returns)
    pairs = []
    valid_values = []
    for i, a in enumerate(tickers):
        for b in tickers[i + 1:]:
            common = sorted((set(monthly_returns[a]) & set(monthly_returns[b])) & negative_months)
            n = len(common)
            if n < min_months:
                pairs.append({"a": a, "b": b, "value": None, "insufficient_data": True, "n_months": n})
                continue
            xs = [monthly_returns[a][m] for m in common]
            ys = [monthly_returns[b][m] for m in common]
            value = _pearson(xs, ys)
            pairs.append({"a": a, "b": b, "value": value, "insufficient_data": value is None, "n_months": n})
            if value is not None:
                valid_values.append(value)

    if valid_values:
        average = round(sum(valid_values) / len(valid_values), 4)
        return {"pairs": pairs, "average": average, "insufficient_data": False}
    return {"pairs": pairs, "average": None, "insufficient_data": True}


def compute_weighted_beta(weights: dict[str, float], betas: dict[str, float | None]) -> dict:
    """Beta ponderado = SUM(peso_i × beta_i), solo sobre los activos que
    SÍ tienen un beta real de FMP — un activo sin beta reduce el peso
    cubierto, nunca se le asume beta=1.0 ni se descarta todo el cálculo.
    `coverage_pct` deja explícito cuánto del portafolio entró al número."""
    covered_weight = 0.0
    weighted_sum = 0.0
    for t, w in weights.items():
        b = betas.get(t)
        if isinstance(b, (int, float)) and math.isfinite(b):
            weighted_sum += w * b
            covered_weight += w
    if covered_weight <= 0:
        return {"value": None, "reason": "no_beta_coverage", "coverage_pct": 0.0}
    return {
        "value": round(weighted_sum / covered_weight, 4),
        "coverage_pct": round(covered_weight * 100, 2),
    }


def build_diversification_diagnosis(
    full_avg: float | None,
    downside_avg: float | None,
    concentration_top_pct: float | None,
) -> dict | None:
    """Genera las 4 partes que pide Diego (hallazgo, evidencia, interpretación,
    implicación) como una función REAL de los números recibidos — nunca una
    plantilla fija. None si no hay suficiente información (menos de 2
    activos con correlación calculable) en vez de un diagnóstico fabricado.
    Mismo criterio y mismos 3 tramos de brecha que la versión de demostración
    que Diego ya vio y aprobó en el frontend (ahora retirada de ahí — esta es
    la única copia de esta lógica)."""
    if full_avg is None or downside_avg is None:
        return None
    gap = downside_avg - full_avg
    full_txt = f"{full_avg:.2f}"
    down_txt = f"{downside_avg:.2f}"

    if gap > 0.15:
        finding = "Tus activos están más correlacionados durante las caídas del mercado que en promedio."
        interpretation = (
            "En promedio tus activos no están muy correlacionados, pero tienden a moverse juntos en los meses en "
            "que el mercado cae. Eso significa que parte de la protección que esperas de la diversificación puede "
            "desaparecer justo cuando más la necesitas."
        )
        implication = "Considera revisar si tus posiciones principales comparten el mismo sector o factor de riesgo."
    elif gap > 0.02:
        finding = "La correlación de tus activos sube de forma moderada durante las caídas del mercado."
        interpretation = (
            "Tus activos muestran una correlación algo mayor en caídas que en promedio — una diferencia moderada, "
            "consistente con lo que suele pasar en mercados bajistas."
        )
        implication = "No es una señal de alarma por sí sola, pero vale la pena monitorearla con el tiempo."
    else:
        finding = "La correlación de tus activos se mantiene estable incluso en las caídas del mercado."
        interpretation = (
            "La correlación entre tus activos se mantiene relativamente estable tanto en promedio como en los "
            "meses de caída del mercado — no hay señales de que tu diversificación se debilite justo cuando el "
            "mercado cae."
        )
        implication = "Tu portafolio conserva el beneficio de diversificación incluso en escenarios de estrés."

    evidence = f"Correlación promedio: {full_txt}. Correlación promedio en caídas: {down_txt}."
    if concentration_top_pct is not None and concentration_top_pct >= 40:
        evidence += f" Tu posición más grande representa {concentration_top_pct:.0f}% del portafolio."

    return {"finding": finding, "evidence": evidence, "interpretation": interpretation, "implication": implication}


async def compute_portfolio_correlation(weights: dict[str, float]) -> dict:
    """Punto de entrada. `weights`: {ticker: fracción}, ya calculados por
    combiner.compute_weights (mismo helper que historical.py reutiliza —
    nunca una segunda implementación de pesos). No lee Supabase ni conoce
    `user_id`/`portfolio_id` — el llamador (service.py) ya resolvió eso,
    igual que el resto de este motor."""
    tickers = sorted(weights)
    if len(tickers) < 2:
        return {
            "status": "insufficient_assets",
            "tickers": tickers,
            "weights": weights,
            "full_correlation": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True},
            "diagnosis": None,
            "risk": {"annualized_volatility_pct": None, "max_drawdown_pct": None, "weighted_beta": None, "status": "insufficient_data"},
        }

    request_end = date.today() - timedelta(days=1)
    requested_start = request_end - timedelta(days=365 * _YEARS_HISTORY)

    import asyncio

    async def _fetch(t: str) -> tuple[str, dict]:
        return t, await asyncio.to_thread(fetch_adjusted_price_series, t, requested_start.isoformat(), request_end.isoformat())

    fetched = dict(await asyncio.gather(*(_fetch(t) for t in tickers + [_REFERENCE_INDEX])))

    missing = [t for t in tickers if not fetched[t]["series"]]
    if missing or not fetched[_REFERENCE_INDEX]["series"]:
        return {
            "status": "insufficient_data",
            "tickers": tickers,
            "weights": weights,
            "full_correlation": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True},
            "diagnosis": None,
            "risk": {"annualized_volatility_pct": None, "max_drawdown_pct": None, "weighted_beta": None, "status": "insufficient_data"},
            "detail": {"missing_price_history": missing},
        }

    # Ventana de traslape REAL, no la ventana de 5 años solicitada: una
    # posición comprada/listada más recientemente (IPO reciente, activo
    # agregado hace poco) simplemente tiene menos historial, nunca debería
    # tumbar el cálculo para TODO el portafolio con "insufficient_data" —
    # el portafolio real del usuario SIEMPRE debe poder leerse (Diego,
    # 2026-12-31, bug en producción: el requested_start fijo de 5 años
    # exigía que CADA ticker tuviera un precio real exactamente en ese
    # ancla, y align_series nunca rellena los anclas — una sola posición
    # más nueva que la ventana bastaba para marcar todo el portafolio como
    # sin datos suficientes, aunque el resto sí tuviera años de traslape).
    # Se recorta cada serie al traslape máximo realmente disponible entre
    # TODOS los tickers del portafolio antes de alinear, en vez de exigir
    # que todos alcancen el mismo inicio fijo.
    first_dates = {t: fetched[t]["series"][0]["date"] for t in tickers}
    last_dates = {t: fetched[t]["series"][-1]["date"] for t in tickers}
    effective_start = max(first_dates.values())
    effective_end = min(last_dates.values())

    if effective_start >= effective_end:
        newest_ticker = max(first_dates, key=lambda t: first_dates[t])
        return {
            "status": "insufficient_data",
            "tickers": tickers,
            "weights": weights,
            "full_correlation": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True},
            "diagnosis": None,
            "risk": {"annualized_volatility_pct": None, "max_drawdown_pct": None, "weighted_beta": None, "status": "insufficient_data"},
            "detail": {"reason": "no_overlapping_history", "newest_ticker": newest_ticker},
        }

    series_map = {
        t: [row for row in fetched[t]["series"] if effective_start <= row["date"] <= effective_end]
        for t in tickers
    }
    aligned = align_series(series_map)
    if not aligned["ok"]:
        return {
            "status": "insufficient_data",
            "tickers": tickers,
            "weights": weights,
            "full_correlation": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True},
            "diagnosis": None,
            "risk": {"annualized_volatility_pct": None, "max_drawdown_pct": None, "weighted_beta": None, "status": "insufficient_data"},
            "detail": {"reason": aligned["reason"]},
        }

    # Traslape real pero demasiado corto para que un retorno mensual o una
    # correlación signifiquen algo (p. ej. una posición comprada hace 3
    # semanas) — degradar con honestidad en vez de mostrar un número
    # calculado sobre 1-2 observaciones.
    if len(aligned["dates"]) < 60:
        newest_ticker = max(first_dates, key=lambda t: first_dates[t])
        return {
            "status": "insufficient_data",
            "tickers": tickers,
            "weights": weights,
            "full_correlation": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True},
            "diagnosis": None,
            "risk": {"annualized_volatility_pct": None, "max_drawdown_pct": None, "weighted_beta": None, "status": "insufficient_data"},
            "detail": {"reason": "overlap_too_short", "newest_ticker": newest_ticker, "trading_days": len(aligned["dates"])},
        }

    dates = aligned["dates"]
    monthly_returns = {t: dict(_monthly_returns(dates, aligned["aligned"][t])) for t in tickers}

    # El índice de referencia se alinea por separado con su propio
    # calendario — solo necesitamos SU serie de retornos mensuales, no
    # forzarlo al mismo calendario recortado por huecos de los activos del
    # usuario (eso podría descartar al S&P 500 solo por un hueco de un
    # ticker del portafolio que no tiene nada que ver con el benchmark).
    ref_dates = [row["date"] for row in fetched[_REFERENCE_INDEX]["series"]]
    ref_values = [row["adj_close"] for row in fetched[_REFERENCE_INDEX]["series"]]
    reference_monthly = dict(_monthly_returns(ref_dates, ref_values))

    full_correlation = compute_full_correlation(monthly_returns)
    downside_correlation = compute_downside_correlation(monthly_returns, reference_monthly)

    full_values = [v for row in full_correlation.values() for v in row.values() if v is not None]
    full_avg = round(sum(full_values) / len(full_values), 4) if full_values else None

    top_weight_pct = round(max(weights.values()) * 100, 2) if weights else None
    diagnosis = build_diversification_diagnosis(full_avg, downside_correlation["average"], top_weight_pct)

    # Riesgo general: curva combinada del portafolio real (pesos fijos en
    # t0, buy-and-hold — mismo principio que build_normalized_index en
    # historical.py, pero aquí no se reimporta esa función porque ya
    # tenemos `aligned` con el calendario correcto y queremos reutilizar
    # exactamente los mismos pesos recibidos, no reconstruirlos).
    t0_prices = {t: aligned["aligned"][t][0] for t in tickers}
    combined_index = [
        100.0 * sum(weights[t] * (aligned["aligned"][t][i] / t0_prices[t]) for t in tickers)
        for i in range(len(dates))
    ]
    volatility = compute_annualized_volatility(combined_index)
    max_drawdown = compute_max_drawdown(combined_index, dates)

    from app.services.financial_data_service import get_beta

    async def _beta(t: str) -> tuple[str, float | None]:
        return t, await asyncio.to_thread(get_beta, t)

    betas = dict(await asyncio.gather(*(_beta(t) for t in tickers)))
    weighted_beta = compute_weighted_beta(weights, betas)

    risk_status = "ok" if volatility.get("value") is not None and max_drawdown.get("value") is not None else "insufficient_data"

    return {
        "status": "ok",
        "tickers": tickers,
        "weights": weights,
        "full_correlation": full_correlation,
        "downside_correlation": downside_correlation,
        "diagnosis": diagnosis,
        "risk": {
            "annualized_volatility_pct": volatility.get("value"),
            "max_drawdown_pct": max_drawdown.get("value"),
            "weighted_beta": weighted_beta.get("value"),
            "weighted_beta_coverage_pct": weighted_beta.get("coverage_pct"),
            "status": risk_status,
        },
        "reference_index": _REFERENCE_INDEX,
        "start_date": dates[0],
        "end_date": dates[-1],
        "observations": len(dates),
    }
