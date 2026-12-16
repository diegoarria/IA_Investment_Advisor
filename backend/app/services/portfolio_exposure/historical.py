"""
Nuvos Plus — Fase 5B: motor de comparación histórica entre dos
composiciones hipotéticas del portafolio.

Composición A = los pesos REALES que ya produce combiner.simulate_addition
("before"). Composición B = los pesos hipotéticos después de la aportación
("after"). Este módulo NUNCA recalcula un peso, una moneda de cotización
ni una clasificación de activo — solo consume los campos `ticker`,
`weight_pct`, `quote_currency`, `verifiable` que esas posiciones ya traen
(Diego, Fase 5B: "La comparación histórica debe usar los pesos exactos
producidos por esos servicios. No reconstruir la composición con una
segunda implementación de cálculo de pesos.").

Fuente de precios: FMP `GET /stable/historical-price-eod/dividend-adjusted`
(`adjClose`) — confirmado en la auditoría Fase 5A.1 (consultas reales
contra VOO, QQQ, GOOGL, ASML y T) como disponible en nuestra suscripción,
ajustado por splits Y dividendos. El retorno calculado a partir de esta
serie es una APROXIMACIÓN de retorno ajustado por dividendos según la
metodología del proveedor — bruta, sin comisiones ni impuestos, nunca
presentada como retorno neto real.

MVP explícito (Diego, Fase 5B §4): solo escenarios donde la moneda de
COTIZACIÓN de cada instrumento Y la moneda base del portafolio son USD.
No existe tipo de cambio histórico en el repo — cualquier instrumento o
portafolio no-USD devuelve un estado controlado "unavailable", nunca una
conversión con la tasa de HOY aplicada al pasado. La moneda de cotización
se lee del campo `quote_currency` que combiner.value_position ya
determinó (FMP `/profile`/ETF NAV currency) — nunca por domicilio/país.

Límite de 5,000 registros por solicitud (confirmado en Fase 5A.1: una
consulta amplia se corta silenciosamente en ~5,000 filas, sin error) —
manejado aquí con tramos de ~4 años, concatenados, deduplicados por
fecha y cacheados; para los períodos del MVP (1/3/5 años) un solo tramo
ya es suficiente, cumpliendo "preferir el camino sencillo cuando un solo
tramo sea suficiente."
"""
from __future__ import annotations

import logging
import math
import statistics
from datetime import date, datetime, timedelta

import requests

from app.core.cache import cache_get, cache_set
from app.core.fmp_budget import fmp_call_allowed
from app.services.financial_data_service import FMP_BASE, FMP_KEY, _REQ_HEADERS
from app.services.portfolio_exposure.combiner import InvalidSimulationInputError, _validate_amount

logger = logging.getLogger(__name__)

_CHUNK_YEARS = 4  # ~1,000 trading days/tramo — bien debajo del tope de 5,000 filas confirmado en Fase 5A.1
_MAX_FORWARD_FILL_DAYS = 3  # solo huecos aislados de UN ticker — nunca un feriado de mercado completo
_MIN_VOLATILITY_OBSERVATIONS = 30
_PERIOD_YEARS = {"1y": 1, "3y": 3, "5y": 5}
# Las cotizaciones históricas no cambian, pero "hoy" sigue moviendo el
# extremo final de la ventana en cada simulación nueva — TTL deliberadamente
# más corto que el de 30 días que usa get_historical_prices_near_dates para
# puntos fiscales fijos.
_TTL_PRICE_SERIES_S = 24 * 3600

DISCLAIMER_ES = "Simulación retrospectiva. No representa operaciones reales ni predice resultados futuros."
DISCLAIMER_EN = "Retrospective simulation. It does not represent real trades and does not predict future results."

METHODOLOGY_ES = (
    "Ambas composiciones se reindexan a un valor inicial de 100 en la misma fecha de inicio, con los pesos "
    "reales/hipotéticos fijos a partir de ese momento (compra y retención, sin rebalanceo ni aportaciones "
    "posteriores). Los precios usados están ajustados por splits y dividendos según la metodología del "
    "proveedor (FMP) — un retorno aproximado antes de comisiones e impuestos, no un retorno neto real. Esta "
    "es una comparación contrafactual con los pesos de hoy aplicados retrospectivamente: no representa el "
    "historial real de operaciones del usuario ni una estrategia necesariamente disponible con la información "
    "de la fecha de inicio."
)


class HistoricalDataUnavailableError(Exception):
    """Entrada inválida (periodo desconocido) — a diferencia de los estados
    'unavailable' (datos reales insuficientes), esto es un error de uso del
    propio llamador."""
    def __init__(self, reason: str, detail: dict | None = None):
        self.reason = reason
        self.detail = detail or {}
        super().__init__(reason)


# ─── Obtención y validación de series ──────────────────────────────────────

def _fetch_raw_chunk_once(symbol: str, start: str, end: str) -> tuple[list[dict], bool, bool]:
    """One real, budget-checked historical-price attempt for the EXACT
    `symbol` string given. Returns (rows, cacheable, retry_with_canonical_
    worthwhile):
      - cacheable: True only for a genuine 200 response (even an empty
        `rows` is a legitimate "no trading data in this date range"
        answer, worth caching) — never True for a transient/rejected
        request, so that never gets persisted as "no historical data"
        for 24h.
      - retry_with_canonical_worthwhile: True only when the failure looks
        like FMP rejecting THIS symbol string specifically (any non-200
        other than 429/5xx) — never for a rate limit or server error,
        where a different symbol string wouldn't change the outcome and
        would just waste another call for nothing."""
    if not fmp_call_allowed():
        return [], False, False
    try:
        r = requests.get(
            f"{FMP_BASE}/historical-price-eod/dividend-adjusted",
            params={"apikey": FMP_KEY, "symbol": symbol, "from": start, "to": end},
            headers=_REQ_HEADERS,
            timeout=20,
        )
    except Exception as exc:
        logger.debug("historical.py: dividend-adjusted request failed for %s [%s,%s]: %s", symbol, start, end, exc)
        return [], False, False

    if r.status_code == 200:
        try:
            rows = r.json()
        except Exception:
            return [], False, False
        if not isinstance(rows, list):
            return [], False, False
        return rows, True, False

    if r.status_code == 429 or r.status_code >= 500:
        return [], False, False  # transient — a different symbol string wouldn't fix this

    # Any other non-200 (401/402/403/404...) looks like a real rejection
    # of THIS symbol specifically — confirmed live for BRK.B: a dot-
    # suffixed dual-class ticker returns 402 "special endpoint" on this
    # endpoint, where the hyphen form ("BRK-B") works.
    return [], False, True


def _fetch_raw_chunk(ticker: str, start: str, end: str) -> list[dict]:
    if not FMP_KEY:
        return []
    ck = f"fmp:adj_hist:{ticker}:{start}:{end}"
    cached = cache_get(ck)
    if cached is not None:
        return cached

    rows, cacheable, retry_worthwhile = _fetch_raw_chunk_once(ticker, start, end)
    if retry_worthwhile:
        # Fase 8-hotfix (BRK.B): retried ONLY after a confirmed rejection
        # of the ORIGINAL symbol (never pre-emptively, so a ticker that
        # already works is never touched a second time), and ONLY when
        # canonicalize_ticker_suffix actually changes something (most
        # tickers have no dot suffix at all). The cache key above still
        # keys on the original `ticker` — the user's own ticker is never
        # rewritten, only the outgoing FMP query is.
        from app.services.company_valuation_service import canonicalize_ticker_suffix
        canonical = canonicalize_ticker_suffix(ticker)
        if canonical != ticker:
            rows, cacheable, _ = _fetch_raw_chunk_once(canonical, start, end)

    if cacheable:
        cache_set(ck, rows, ttl=_TTL_PRICE_SERIES_S)
    return rows


def _date_chunks(start: date, end: date, years: int = _CHUNK_YEARS) -> list[tuple[date, date]]:
    chunks = []
    cur = start
    span = timedelta(days=365 * years)
    while cur <= end:
        nxt = min(cur + span, end)
        chunks.append((cur, nxt))
        cur = nxt + timedelta(days=1)
    return chunks


def fetch_adjusted_price_series(ticker: str, start_date: str, end_date: str) -> dict:
    """Serie real diaria ajustada por splits y dividendos para `ticker` en
    [start_date, end_date] ("YYYY-MM-DD"), obtenida en tantos tramos de
    `_CHUNK_YEARS` como haga falta (nunca uno solo si el rango excede el
    tope real de 5,000 filas por solicitud).

    Valida: precios positivos y finitos (descartados silenciosamente si no
    — nunca propagados), fechas sin duplicados conflictivos (misma fecha,
    precio distinto entre tramos solapados → se conserva el primer valor
    real visto y se reporta como advertencia, nunca se promedia ni se
    inventa), orden cronológico garantizado por construcción.

    Returns {"series": [{"date", "adj_close"}, ...] ascendente,
    "warnings": [...]}. Nunca levanta excepción — una serie vacía es un
    resultado válido (el llamador decide si eso hace la comparación
    'unavailable')."""
    start = datetime.strptime(start_date, "%Y-%m-%d").date()
    end = datetime.strptime(end_date, "%Y-%m-%d").date()
    if start > end:
        return {"series": [], "warnings": ["invalid_range"]}

    by_date: dict[str, float] = {}
    conflicts: list[str] = []
    for c_start, c_end in _date_chunks(start, end):
        rows = _fetch_raw_chunk(ticker, c_start.isoformat(), c_end.isoformat())
        for row in rows:
            d = row.get("date")
            px = row.get("adjClose")
            if not d or isinstance(px, bool) or not isinstance(px, (int, float)):
                continue
            px = float(px)
            if not math.isfinite(px) or px <= 0:
                continue
            if d in by_date and abs(by_date[d] - px) > 1e-6:
                conflicts.append(d)
                continue
            by_date[d] = px

    series = [{"date": d, "adj_close": by_date[d]} for d in sorted(by_date)]
    warnings = [f"conflicting_duplicate_dates:{len(conflicts)}"] if conflicts else []
    return {"series": series, "warnings": warnings}


# ─── Alineación de calendarios ──────────────────────────────────────────────

def align_series(series_map: dict[str, list[dict]], max_forward_fill_days: int = _MAX_FORWARD_FILL_DAYS) -> dict:
    """Construye UN solo calendario compartido (la unión de todas las fechas
    reales vistas en cualquier serie) y, para cada ticker, rellena hacia
    adelante un hueco AISLADO de como máximo `max_forward_fill_days` días de
    negociación reales usando el último cierre real de ESE mismo ticker —
    nunca un promedio entre tickers, nunca una interpolación. Un hueco más
    largo en cualquier punto hace que ese ticker (y por lo tanto toda la
    comparación) quede 'unavailable', con las fechas exactas que no pudo
    cubrir — nunca se descarta en silencio. El primer y el último día de la
    ventana NUNCA se rellenan para ningún ticker: los dos anclas exigen un
    cierre real.

    Ambas curvas (antes/después) comparten SIEMPRE este mismo calendario —
    se construye una sola vez, antes de separar las composiciones."""
    if not series_map:
        return {"ok": False, "reason": "no_series"}

    all_dates = sorted({row["date"] for s in series_map.values() for row in s})
    if not all_dates:
        return {"ok": False, "reason": "no_dates"}

    lookups = {t: {row["date"]: row["adj_close"] for row in s} for t, s in series_map.items()}

    aligned: dict[str, list[float]] = {}
    unavailable: dict[str, list[str]] = {}
    last_idx = len(all_dates) - 1
    for t, lk in lookups.items():
        last_real = None
        gap = 0
        values: list[float | None] = []
        bad_dates: list[str] = []
        for i, d in enumerate(all_dates):
            is_anchor = i == 0 or i == last_idx
            if d in lk:
                values.append(lk[d])
                last_real = lk[d]
                gap = 0
            elif last_real is not None and not is_anchor and gap < max_forward_fill_days:
                values.append(last_real)
                gap += 1
            else:
                values.append(None)
                bad_dates.append(d)
        if bad_dates:
            unavailable[t] = bad_dates
        else:
            aligned[t] = values  # type: ignore[assignment]

    if unavailable:
        return {"ok": False, "reason": "insufficient_coverage", "unavailable": unavailable}

    return {"ok": True, "dates": all_dates, "aligned": aligned}


# ─── Reconstrucción de composiciones normalizadas ───────────────────────────

def build_normalized_index(weights: dict[str, float], dates: list[str], aligned: dict[str, list[float]]) -> list[dict]:
    """Index(t) = 100 × SUM(w_i × P_i(t)/P_i(t0)) — compra y retención, sin
    rebalanceo, pesos fijos en t0 = dates[0]. `weights` debe sumar ~1 (el
    llamador lo garantiza; ver `_weights_sum_to_one`)."""
    t0_prices = {t: aligned[t][0] for t in weights}
    out = []
    for i, d in enumerate(dates):
        value = 100.0 * sum(w * (aligned[t][i] / t0_prices[t]) for t, w in weights.items())
        out.append({"date": d, "value": round(value, 6)})
    return out


def weights_sum_to_one(weights: dict[str, float], tolerance: float = 1e-6) -> bool:
    return bool(weights) and abs(sum(weights.values()) - 1.0) <= tolerance


# ─── Métricas financieras ────────────────────────────────────────────────────

def compute_annualized_volatility(index_values: list[float], trading_days_per_year: int = 252) -> dict:
    """Desviación estándar MUESTRAL (ddof=1) de retornos diarios simples
    sobre la curva normalizada, anualizada × sqrt(252). Nunca una
    probabilidad de pérdida futura — solo una medida de dispersión
    histórica observada."""
    if len(index_values) < _MIN_VOLATILITY_OBSERVATIONS:
        return {"value": None, "reason": "insufficient_observations", "observations": max(0, len(index_values) - 1)}
    returns = [index_values[i] / index_values[i - 1] - 1 for i in range(1, len(index_values))]
    daily_std = statistics.stdev(returns)
    annualized = daily_std * math.sqrt(trading_days_per_year)
    return {
        "value": round(annualized * 100, 4),
        "observations": len(returns),
        "frequency": "daily",
        "annualization_factor": round(math.sqrt(trading_days_per_year), 4),
    }


def compute_max_drawdown(index_values: list[float], dates: list[str]) -> dict:
    """running_peak(t) = max(Index[0..t]); drawdown(t) = Index(t)/running_peak(t) - 1;
    maximum_drawdown = min(drawdown(t)). Es la máxima caída OBSERVADA en el
    periodo analizado, nunca una pérdida máxima posible."""
    if not index_values:
        return {"value": None, "reason": "no_data"}
    peak = index_values[0]
    running_peak_date = dates[0]
    max_dd = 0.0
    peak_date_at_max_dd = dates[0]
    trough_date_at_max_dd = dates[0]
    for v, d in zip(index_values, dates):
        if v > peak:
            peak = v
            running_peak_date = d
        dd = v / peak - 1
        if dd < max_dd:
            max_dd = dd
            peak_date_at_max_dd = running_peak_date
            trough_date_at_max_dd = d
    return {"value": round(max_dd * 100, 4), "peak_date": peak_date_at_max_dd, "trough_date": trough_date_at_max_dd}


# ─── Orquestación con el portafolio real y el escenario hipotético ─────────

def _weights_from_positions(positions: list[dict]) -> dict[str, float]:
    """Pesos exactos ya calculados por combiner.compute_weights (dentro de
    simulate_addition) — solo posiciones verificables con un peso real.
    Usa `_weight_fraction` (precisión completa, Fase 5B.1) en vez de
    `weight_pct` (redondeado a 2 decimales para la UI) — redondear antes
    de construir el índice histórico hacía que Index(t0) saliera en
    99.99/100.01 en vez de exactamente 100. Nunca una segunda
    implementación de este cálculo: `_weight_fraction` y `weight_pct`
    salen de la MISMA división dentro de compute_weights, una se redondea
    para mostrarse, la otra no."""
    return {
        p["ticker"]: p["_weight_fraction"]
        for p in positions
        if p.get("verifiable") and p.get("_weight_fraction") is not None
    }


def _unavailable(reason: str, detail: dict | None = None) -> dict:
    return {"available": False, "reason": reason, "detail": detail or {}}


def compare_composition_history(before_positions: list[dict], after_positions: list[dict], portfolio_currency: str, period: str) -> dict:
    """El punto de entrada. `before_positions`/`after_positions` deben ser
    EXACTAMENTE las listas `positions` de los bloques "before"/"after" que
    combiner.simulate_addition() ya produjo para este mismo escenario — este
    módulo nunca vuelve a calcular pesos, monedas de cotización ni
    clasificaciones de activo.

    MVP: solo acepta escenarios donde la moneda base del portafolio Y la
    moneda de cotización de CADA instrumento involucrado son USD —
    cualquier otro caso devuelve {"available": False, ...} con el motivo
    exacto, nunca una conversión con la tasa de cambio de hoy aplicada al
    pasado. Nunca escribe en Supabase ni modifica `before_positions`/
    `after_positions`."""
    if period not in _PERIOD_YEARS:
        raise HistoricalDataUnavailableError("invalid_period", {"period": period, "valid_periods": sorted(_PERIOD_YEARS)})

    if (portfolio_currency or "").upper() != "USD":
        return _unavailable("non_usd_portfolio_currency", {"portfolio_currency": portfolio_currency})

    weights_before = _weights_from_positions(before_positions)
    weights_after = _weights_from_positions(after_positions)
    if not weights_before or not weights_after:
        return _unavailable("no_verifiable_positions", {})
    if not weights_sum_to_one(weights_before) or not weights_sum_to_one(weights_after):
        # No debería ocurrir con datos reales de combiner — pero una
        # comparación histórica nunca se construye sobre pesos que no
        # describen el 100% de lo verificado.
        return _unavailable("weights_do_not_sum_to_one", {"before_sum": sum(weights_before.values()), "after_sum": sum(weights_after.values())})

    all_tickers = sorted(set(weights_before) | set(weights_after))

    by_ticker: dict[str, dict] = {}
    for p in before_positions + after_positions:
        by_ticker.setdefault(p["ticker"], p)

    non_usd = {t: by_ticker[t].get("quote_currency") for t in all_tickers if (by_ticker[t].get("quote_currency") or "").upper() != "USD"}
    if non_usd:
        return _unavailable("non_usd_instrument", {"tickers": non_usd})

    # "Hoy" se evita como extremo final: a mitad de sesión, adjClose de la
    # API podría reflejar una cotización intradía mezclada con cierres
    # reales. Se pide hasta AYER y el extremo final real queda definido más
    # abajo por la última fecha que la propia serie devuelta realmente
    # tiene — nunca una fecha asumida.
    request_end = date.today() - timedelta(days=1)
    requested_start = request_end - timedelta(days=365 * _PERIOD_YEARS[period])

    series_map: dict[str, list[dict]] = {}
    fetch_warnings: dict[str, list[str]] = {}
    for t in all_tickers:
        fetched = fetch_adjusted_price_series(t, requested_start.isoformat(), request_end.isoformat())
        if not fetched["series"]:
            return _unavailable("no_price_history", {"ticker": t})
        series_map[t] = fetched["series"]
        if fetched["warnings"]:
            fetch_warnings[t] = fetched["warnings"]

    # Si algún instrumento no tiene historial hasta la fecha solicitada, se
    # recorta la ventana entera (ambas curvas, el mismo recorte) a lo que SÍ
    # está disponible para TODOS — nunca un periodo distinto por escenario,
    # nunca se presenta como si fuera el periodo solicitado. Este recorte
    # ocurre ANTES de construir el calendario compartido: si no, la unión de
    # fechas incluiría tramos donde un ticker simplemente no existía aún
    # (p. ej. antes de su IPO), que align_series marcaría como cobertura
    # insuficiente en vez de como "fuera de la ventana común".
    earliest_available = max(series_map[t][0]["date"] for t in all_tickers)
    window_status = "full" if earliest_available <= requested_start.isoformat() else "partial"
    if window_status == "partial":
        series_map = {t: [row for row in s if row["date"] >= earliest_available] for t, s in series_map.items()}

    aligned = align_series(series_map)
    if not aligned["ok"]:
        return _unavailable(aligned["reason"], aligned.get("unavailable", {}))

    dates = aligned["dates"]
    aligned_values = aligned["aligned"]

    if len(dates) < 2:
        return _unavailable("window_too_short", {"observations": len(dates)})

    index_before = build_normalized_index(weights_before, dates, aligned_values)
    index_after = build_normalized_index(weights_after, dates, aligned_values)

    values_before = [row["value"] for row in index_before]
    values_after = [row["value"] for row in index_after]

    return {
        "available": True,
        "period_requested": period,
        "window_status": window_status,
        "start_date": dates[0],
        "end_date": dates[-1],
        "observations": len(dates),
        "weights_before": weights_before,
        "weights_after": weights_after,
        "index_before": index_before,
        "index_after": index_after,
        "volatility_before": compute_annualized_volatility(values_before),
        "volatility_after": compute_annualized_volatility(values_after),
        "max_drawdown_before": compute_max_drawdown(values_before, dates),
        "max_drawdown_after": compute_max_drawdown(values_after, dates),
        "fetch_warnings": fetch_warnings,
        "sources": ["FMP /historical-price-eod/dividend-adjusted (adjClose)"],
        "methodology_es": METHODOLOGY_ES,
        "disclaimer_es": DISCLAIMER_ES,
        "disclaimer_en": DISCLAIMER_EN,
    }


# ─── Simulación de compra y retención de un solo activo (sin portafolio) ───
# "¿Qué habría pasado si hubieras invertido?" — a diferencia de
# compare_composition_history, aquí no hay "antes/después" de un
# portafolio: un solo ticker, un solo monto, retenido desde YTD/1y/3y/5y
# hasta ayer. Reutiliza los mismos primitivos ya auditados arriba
# (fetch_adjusted_price_series, compute_annualized_volatility,
# compute_max_drawdown) con un índice de un solo activo (peso = 1.0) —
# nunca una segunda implementación del cálculo de retorno. A diferencia de
# compare_composition_history, NO exige moneda USD: el resultado siempre
# se expresa en la moneda NATIVA de cotización del activo (Diego: "sin
# conversión inventada; mostrar el resultado en la moneda nativa del
# activo"), nunca convertida con la tasa de cambio de hoy.

_BUY_AND_HOLD_PERIODS = ("ytd", "1y", "3y", "5y")


def _resolve_asset_identity(ticker: str) -> dict:
    """Clase de activo, nombre y moneda de cotización NATIVA del ticker —
    los mismos fetchers ya auditados que combiner.value_position usa
    (equity_profile.get_equity_profile / etf.service.get_etf_overview),
    ninguna fuente de datos nueva. A diferencia de
    combiner.build_hypothetical_position (que fuerza quote_currency =
    moneda del portafolio porque ESE flujo siempre tiene un portafolio de
    referencia), aquí no hay portafolio — se necesita la moneda real en la
    que el activo cotiza. Levanta InvalidSimulationInputError exactamente
    con los mismos `reason` que ya maneja la ruta HTTP de /simulate."""
    from app.services.asset_classification import ETF, UNKNOWN, classify_asset
    asset_class = classify_asset(ticker)
    if asset_class == UNKNOWN:
        raise InvalidSimulationInputError("ticker_not_recognized")
    if asset_class == ETF:
        from app.services.etf.service import NotAnETFError, get_etf_overview
        try:
            overview = get_etf_overview(ticker, use_cache=True, lang="es")
        except NotAnETFError:
            raise InvalidSimulationInputError("ticker_not_recognized")
        except Exception:
            logger.exception("historical.py: get_etf_overview(%s) raised unexpectedly", ticker)
            raise InvalidSimulationInputError("no_price")
        return {
            "asset_class": "etf",
            "name": overview["identification"]["name"],
            "native_currency": overview["costs"]["nav_currency"],
        }

    from app.services.portfolio_exposure import equity_profile
    profile = equity_profile.get_equity_profile(ticker)
    if not profile or not profile.get("currency"):
        raise InvalidSimulationInputError("no_price")
    return {
        "asset_class": "equity",
        "name": profile.get("company_name"),
        "native_currency": profile.get("currency"),
    }


def _cagr(start_value: float, end_value: float, start_date: str, end_date: str) -> dict:
    """CAGR = (final/inicial)^(1/años) - 1, con años = días reales/365.25.
    `reason: "window_too_short_to_annualize"` (valor None) para una
    ventana menor a 30 días — nunca una tasa anualizada extrapolada de
    unos pocos días de historial."""
    days = (datetime.strptime(end_date, "%Y-%m-%d").date() - datetime.strptime(start_date, "%Y-%m-%d").date()).days
    if days < 30 or start_value <= 0:
        return {"value": None, "reason": "window_too_short_to_annualize", "days": days}
    years = days / 365.25
    cagr = (end_value / start_value) ** (1.0 / years) - 1.0
    return {"value": round(cagr * 100, 4), "years": round(years, 4)}


def _simulate_one_period(full_series: list[dict], period: str, amount: float, request_end: date) -> dict:
    """`full_series` ya cubre, de sobra, la ventana más larga pedida (5y) —
    esta función solo recorta el tramo que corresponde a `period` y
    reconstruye el índice/valor sobre ESE tramo, nunca hace una segunda
    petición a FMP."""
    if period == "ytd":
        # Diego: "desde el último cierre bursátil del año anterior" — la
        # sesión real más cercana ANTES del 31-dic, nunca el primer día
        # hábil de enero si el 31-dic cae en fin de semana/feriado.
        anchor_max_date = f"{request_end.year - 1}-12-31"
        anchor_rows = [row for row in full_series if row["date"] <= anchor_max_date]
        if not anchor_rows:
            return _unavailable("insufficient_history", {"period": period})
        t0_date = anchor_rows[-1]["date"]
        series = [row for row in full_series if row["date"] >= t0_date]
        window_status = "full"
    else:
        years = _PERIOD_YEARS[period]
        requested_start_iso = (request_end - timedelta(days=365 * years)).isoformat()
        series = [row for row in full_series if row["date"] >= requested_start_iso]
        if not series:
            return _unavailable("insufficient_history", {"period": period})
        window_status = "full" if series[0]["date"] <= requested_start_iso else "partial"

    if len(series) < 2:
        return _unavailable("window_too_short", {"period": period, "observations": len(series)})

    dates = [row["date"] for row in series]
    prices = [row["adj_close"] for row in series]
    p0 = prices[0]
    index_values = [100.0 * (p / p0) for p in prices]
    value_curve = [{"date": d, "value": round(amount * (p / p0), 6)} for d, p in zip(dates, prices)]
    final_value = value_curve[-1]["value"]

    return {
        "available": True,
        "period": period,
        "window_status": window_status,
        "start_date": dates[0],
        "end_date": dates[-1],
        "observations": len(dates),
        "final_value": final_value,
        "gain_loss": round(final_value - amount, 6),
        "cumulative_return_pct": round((final_value / amount - 1) * 100, 4),
        "cagr": _cagr(amount, final_value, dates[0], dates[-1]),
        "asset_return_pct": round((prices[-1] / prices[0] - 1) * 100, 4),
        "value_curve": value_curve,
        "volatility": compute_annualized_volatility(index_values),
        "max_drawdown": compute_max_drawdown(index_values, dates),
    }


def _effective_entry(full_series: list[dict], purchase_date_iso: str) -> dict | None:
    """Primera sesión real con cotización EN o DESPUÉS de `purchase_date_iso`
    — misma regla de "sesión válida más cercana" que ya usan YTD/1y/3y/5y
    arriba, aplicada ahora a una fecha de compra REAL (no a un aniversario
    sintético). None si no hay ninguna sesión con cotización en o después
    de esa fecha (compra demasiado reciente para tener un cierre real
    todavía, o fecha fuera del rango obtenido)."""
    for row in full_series:
        if row["date"] >= purchase_date_iso:
            return row
    return None


def simulate_real_position_buy_and_hold(ticker: str, lots: list[dict]) -> dict:
    """'¿Qué habría pasado si hubieras invertido?' con la POSICIÓN REAL que
    el usuario ya tiene en este ticker — no un periodo sintético (YTD/1y/
    3y/5y) sino sus propias compras registradas en Portafolio, cada una
    desde su propia fecha real. `lots`: [{"shares", "avgPrice",
    "purchaseDate"}, ...] — exactamente las posiciones ABIERTAS de ese
    ticker que el llamador (service.py) ya filtró de `user_portfolio`;
    esta función no lee Supabase ni conoce `user_id`/`portfolio_id`.

    Cada lote se valora igual que un periodo sintético (`amount_i ×
    precio_hoy/precio_en_su_fecha_de_compra`), con el MISMO cierre
    ajustado por splits/dividendos que el resto de este módulo — una sola
    petición a FMP cubre todos los lotes (desde la compra más antigua
    hasta ayer). El total es la SUMA de los lotes vigentes en cada fecha,
    nunca un promedio ni un reemplazo del monto real invertido por el
    usuario.

    El CAGR es una APROXIMACIÓN money-weighted: usa la antigüedad
    promedio de cada lote, ponderada por su monto (no una TIR/XIRR exacta
    con múltiples flujos de caja) — se documenta así en el resultado
    (`cagr["methodology"]`) para no presentarlo como una tasa interna de
    retorno real.

    Nunca levanta excepción por un hueco de datos (lote demasiado
    reciente, sin cotización, etc.) — eso vuelve como
    `{"available": False, "reason": ...}`; solo levanta
    InvalidSimulationInputError si `ticker` está vacío, si `lots` llega
    vacía, o si NINGÚN lote tiene shares/avgPrice/purchaseDate válidos
    (nunca se fabrica un resultado con cero capital real)."""
    ticker = (ticker or "").strip().upper()
    if not ticker:
        raise InvalidSimulationInputError("ticker_required")
    if not lots:
        raise InvalidSimulationInputError("no_real_position")

    request_end = date.today() - timedelta(days=1)
    parsed_lots = []
    skipped = []
    for lot in lots:
        try:
            shares = float(lot["shares"])
            avg_price = float(lot["avgPrice"])
            purchase_date = datetime.strptime(lot["purchaseDate"], "%Y-%m-%d").date()
        except (KeyError, TypeError, ValueError):
            skipped.append({"reason": "malformed_lot", "lot": lot})
            continue
        if shares <= 0 or avg_price <= 0 or not math.isfinite(shares) or not math.isfinite(avg_price):
            skipped.append({"reason": "non_positive_lot", "lot": lot})
            continue
        if purchase_date > request_end:
            skipped.append({"reason": "future_purchase_date", "lot": lot})
            continue
        parsed_lots.append({"shares": shares, "amount": shares * avg_price, "purchase_date": purchase_date})

    if not parsed_lots:
        raise InvalidSimulationInputError("no_real_position")

    identity = _resolve_asset_identity(ticker)

    earliest_purchase = min(lot["purchase_date"] for lot in parsed_lots)
    fetched = fetch_adjusted_price_series(ticker, earliest_purchase.isoformat(), request_end.isoformat())

    if not fetched["series"]:
        return {
            "available": False,
            "reason": "no_price_history",
            "ticker": ticker,
            "name": identity["name"],
            "asset_class": identity["asset_class"],
            "quote_currency": identity["native_currency"],
        }

    valued_lots = []
    lot_warnings = []
    for lot in parsed_lots:
        entry = _effective_entry(fetched["series"], lot["purchase_date"].isoformat())
        if entry is None:
            lot_warnings.append({"reason": "lot_no_price_at_entry", "purchase_date": lot["purchase_date"].isoformat()})
            continue
        valued_lots.append({**lot, "entry_date": entry["date"], "entry_price": entry["adj_close"]})

    if not valued_lots:
        return {
            "available": False,
            "reason": "no_valid_lots_with_price",
            "ticker": ticker,
            "name": identity["name"],
            "asset_class": identity["asset_class"],
            "quote_currency": identity["native_currency"],
        }

    timeline_start = min(lot["entry_date"] for lot in valued_lots)
    timeline = [row for row in fetched["series"] if row["date"] >= timeline_start]
    if len(timeline) < 1:
        return {
            "available": False,
            "reason": "window_too_short",
            "ticker": ticker,
            "name": identity["name"],
            "asset_class": identity["asset_class"],
            "quote_currency": identity["native_currency"],
        }

    value_curve = []
    for row in timeline:
        total = sum(
            lot["amount"] * (row["adj_close"] / lot["entry_price"])
            for lot in valued_lots
            if row["date"] >= lot["entry_date"]
        )
        value_curve.append({"date": row["date"], "value": round(total, 6)})

    total_initial_amount = round(sum(lot["amount"] for lot in valued_lots), 6)
    final_value = value_curve[-1]["value"]
    start_date = value_curve[0]["date"]
    end_date = value_curve[-1]["date"]

    end_date_obj = datetime.strptime(end_date, "%Y-%m-%d").date()
    weighted_days = sum(
        lot["amount"] * (end_date_obj - date.fromisoformat(lot["entry_date"])).days
        for lot in valued_lots
    ) / total_initial_amount
    weighted_start_date = (datetime.strptime(end_date, "%Y-%m-%d").date() - timedelta(days=round(weighted_days))).isoformat()
    cagr = _cagr(total_initial_amount, final_value, weighted_start_date, end_date)
    cagr["methodology"] = "money_weighted_average_age_approximation"

    lots_detail = [
        {
            "purchase_date": lot["purchase_date"].isoformat(),
            "entry_date": lot["entry_date"],
            "shares": round(lot["shares"], 6),
            "amount": round(lot["amount"], 6),
            "current_value": round(lot["amount"] * (timeline[-1]["adj_close"] / lot["entry_price"]), 6),
        }
        for lot in valued_lots
    ]

    return {
        "available": True,
        "ticker": ticker,
        "name": identity["name"],
        "asset_class": identity["asset_class"],
        "quote_currency": identity["native_currency"],
        "start_date": start_date,
        "end_date": end_date,
        "observations": len(timeline),
        "initial_amount": total_initial_amount,
        "final_value": final_value,
        "gain_loss": round(final_value - total_initial_amount, 6),
        "cumulative_return_pct": round((final_value / total_initial_amount - 1) * 100, 4),
        "cagr": cagr,
        "value_curve": value_curve,
        "lots": lots_detail,
        "lot_warnings": lot_warnings,
        "skipped_lots": skipped,
        "fetch_warnings": fetched.get("warnings", []),
        "sources": ["FMP /historical-price-eod/dividend-adjusted (adjClose)"],
        "methodology_es": (
            "Cada compra registrada en tu Portafolio se valora por separado desde su propia fecha real (sesión de "
            "cotización más cercana en o después de esa fecha), con el mismo precio ajustado por splits y "
            "dividendos que el resto de esta simulación. El valor hipotético de hoy es la SUMA de todas tus "
            "compras vigentes de este ticker. El CAGR mostrado es una aproximación ponderada por el monto y la "
            "antigüedad de cada compra — no es una tasa interna de retorno (TIR/XIRR) exacta con múltiples "
            "flujos de caja."
        ),
        "disclaimer_es": DISCLAIMER_ES,
        "disclaimer_en": DISCLAIMER_EN,
    }


def simulate_buy_and_hold(ticker: str, amount) -> dict:
    """Punto de entrada de 'Antes de invertir → ¿Qué habría pasado si
    hubieras invertido?'. Calcula los 4 periodos (YTD, 1y, 3y, 5y) en una
    sola llamada (una sola petición a FMP, recortada luego en memoria por
    periodo) para que el frontend pueda deshabilitar los que no tengan
    historial suficiente sin una segunda ronda de peticiones al cambiar de
    periodo. Nunca levanta excepción por un hueco de datos de UN periodo
    — cada uno devuelve su propio {"available": False, "reason": ...}
    igual que compare_composition_history; solo levanta
    InvalidSimulationInputError para un ticker o monto inválido (422 en la
    ruta HTTP, igual que /simulate)."""
    ticker = (ticker or "").strip().upper()
    if not ticker:
        raise InvalidSimulationInputError("ticker_required")
    amount = _validate_amount(amount)

    identity = _resolve_asset_identity(ticker)

    request_end = date.today() - timedelta(days=1)
    fetch_start = min(
        date(request_end.year - 1, 12, 20),
        request_end - timedelta(days=365 * max(_PERIOD_YEARS.values())),
    )
    fetched = fetch_adjusted_price_series(ticker, fetch_start.isoformat(), request_end.isoformat())

    if not fetched["series"]:
        periods = {p: _unavailable("no_price_history", {"ticker": ticker}) for p in _BUY_AND_HOLD_PERIODS}
    else:
        periods = {p: _simulate_one_period(fetched["series"], p, amount, request_end) for p in _BUY_AND_HOLD_PERIODS}

    return {
        "ticker": ticker,
        "name": identity["name"],
        "asset_class": identity["asset_class"],
        "quote_currency": identity["native_currency"],
        "initial_amount": amount,
        "periods": periods,
        "fetch_warnings": fetched.get("warnings", []),
        "sources": ["FMP /historical-price-eod/dividend-adjusted (adjClose)"],
        "methodology_es": METHODOLOGY_ES,
        "disclaimer_es": DISCLAIMER_ES,
        "disclaimer_en": DISCLAIMER_EN,
    }
