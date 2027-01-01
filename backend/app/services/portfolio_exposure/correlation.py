"""
Nuvos Plus — Portfolio X-Ray: motor REAL de correlación y correlación en
caídas. Esta es la única implementación de este cálculo en todo el repo;
los frontends consumen el resultado, nunca lo recalculan (Diego: "no
duplicar lógica financiera", "no dejar diferencias de cálculo entre Web y
Mobile").

Metodología fijada en docs/NUVOS_PLUS_STRATEGY_LAB_XRAY_METHODOLOGY.md —
este módulo implementa exactamente esa definición, no una alternativa:

- Correlación completa: Pearson estándar entre los retornos MENSUALES de
  cada par de activos del portafolio, sobre la intersección de meses que
  AMBOS activos del par tienen disponibles.
- Correlación en caídas ("downside correlation"): Pearson entre los
  retornos mensuales de un par, restringido a los meses en que el
  retorno del ÍNDICE DE REFERENCIA (S&P 500 vía SPY, mismo benchmark y
  mismo ticker que ya usa Strategy Lab — una sola convención en toda la
  app, nunca una segunda) fue negativo. Un par necesita al menos 2 meses
  calificados para tener un Pearson matemáticamente definido; por debajo
  de eso, `insufficient_data`. El promedio se calcula sobre TODOS los
  pares con un valor real, priorizando los de 6+ meses (confianza alta)
  si existen — ver `compute_downside_correlation` para el detalle
  completo de esta regla (2026-12-31, ver incidente #4 abajo).

CAUSA RAÍZ DEL INCIDENTE #4 (2026-12-31, "Promedio" siempre en blanco
pese a que la matriz de correlación completa sí mostraba datos): el
índice de referencia estaba fijado a `"^GSPC"` — el símbolo del índice
puro del S&P 500. `fetch_adjusted_price_series` llama al endpoint
`dividend-adjusted` de FMP, que NO tiene datos para índices puros (solo
para acciones/ETFs reales) — `^GSPC` devolvía SIEMPRE una serie vacía,
silenciosamente (nunca un error). Sin datos del benchmark,
`reference_monthly` quedaba vacío y la correlación en caídas completa
nunca llegaba a ejecutarse — independientemente de cuántos meses de
historial real tuvieran los activos del usuario entre sí (por eso la
matriz de correlación completa, que NO depende del benchmark, sí
funcionaba). Ningún rediseño anterior de este módulo pudo arreglar esto
porque el bug estaba upstream de toda esa lógica. Fix: usar `"SPY"` (el
ETF real que Strategy Lab ya usa como proxy del S&P 500, confirmado con
datos reales vía el mismo endpoint) en vez del símbolo de índice.

REDISEÑO ARQUITECTÓNICO (2026-12-31, segundo incidente en producción):
los dos primeros intentos de corrección seguían exigiendo que TODOS los
tickers del portafolio compartieran un único calendario diario alineado
antes de calcular NADA — incluida la correlación, que matemáticamente no
lo necesita. Un portafolio de solo 2 posiciones donde una es reciente
volvía a caer en "insufficient_data" total, aunque la otra posición
tuviera años de historial. Diego, 2026-12-31 (segundo incidente): "SIEMPRE
SIEMPRE SIEMPRE TIENE QUE ABRIR BIEN" — el portafolio real del usuario
nunca puede depender de la antigüedad de sus posiciones para mostrarse.

Separación de responsabilidades, ahora real:

1. Las posiciones/pesos del portafolio (qué tiene el usuario y cuánto
   pesa cada cosa) NO viven en este módulo — las sirve
   GET /api/portfolio-exposure/{portfolio_id} (service.get_portfolio_exposure),
   que ya es independiente de cualquier historial de precios (solo
   necesita una cotización ACTUAL). Los frontends cargan esa capa
   SIEMPRE, sin esperar a este módulo.
2. Correlación completa y correlación en caídas: cada PAR de activos usa
   su propia intersección de meses — nunca un calendario diario
   compartido entre todos los tickers. Un activo con 5 horas o 1 día de
   historial simplemente no aporta ningún mes todavía; sus pares quedan
   `insufficient_data` SIN bloquear los demás pares de la matriz.
3. Riesgo general (volatilidad/drawdown de una curva combinada) SÍ
   necesita una alineación diaria compartida — pero solo entre los
   activos que puedan alinearse realmente, excluyendo uno a la vez (el de
   historial más reciente primero) hasta encontrar un subconjunto
   alineable, incluso si ese subconjunto es un solo activo. Sin un piso
   arbitrario de días: el piso estadístico real (ej. 30 observaciones
   para que la volatilidad anualizada tenga sentido) ya vive en
   compute_annualized_volatility — este módulo no inventa un segundo.
4. Beta ponderado no necesita alineación de precios en absoluto — se
   mantiene igual, sobre el portafolio completo.

Reutiliza SIN modificar: fetch_adjusted_price_series/align_series/
compute_annualized_volatility/compute_max_drawdown (historical.py) para
precios, alineación y riesgo general; get_beta (financial_data_service.py)
para el beta ponderado — ninguna fórmula se reimplementa aquí."""
from __future__ import annotations

import asyncio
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

_REFERENCE_INDEX = "SPY"  # S&P 500 vía SPY — mismo ticker-proxy que ya usa Strategy Lab; el símbolo de índice puro ("^GSPC") no tiene datos en el endpoint dividend-adjusted de FMP (ver incidente #4 arriba)
_MIN_DOWNSIDE_MONTHS = 6
_YEARS_HISTORY = 5  # ventana real disponible más larga que el repo ya pide en otros flujos de este motor


def _monthly_returns(dates: list[str], values: list[float]) -> list[tuple[str, float]]:
    """Retorno simple mes a mes a partir de una serie diaria de UN activo
    (no requiere alineación con ningún otro): toma el ÚLTIMO valor real de
    cada mes calendario (el cierre de fin de mes, no un promedio ni un
    valor sintético) y calcula el retorno contra el cierre de fin de mes
    anterior. Devuelve [(year_month, retorno), ...] ascendente. Un mes con
    un solo día de datos dentro de la ventana no puede producir el "cierre
    de fin de mes" real — se omite, nunca se aproxima con el único dato
    disponible."""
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
    {ticker: {year_month: retorno}} — cada ticker aporta lo que tenga, SIN
    exigir que todos compartan el mismo calendario. Un ticker sin ningún
    mes todavía simplemente produce `None` en todos sus pares, nunca
    bloquea los pares de los demás. `monthly_returns`: {ticker: {year_month:
    retorno}}. Diagonal = None (la correlación de un activo consigo mismo
    no aporta información y el frontend ya la trata como celda vacía)."""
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


def compute_full_correlation_coverage(monthly_returns: dict[str, dict[str, float]]) -> dict[str, dict[str, int]]:
    """Mismo recorrido par a par que compute_full_correlation, pero
    reporta CUÁNTOS meses en común respalda cada celda — el indicador de
    cobertura de datos que el frontend muestra junto a cada correlación
    (Diego: "qué tan completo es su análisis"), nunca una segunda
    implementación de la fórmula de correlación."""
    tickers = sorted(monthly_returns)
    coverage: dict[str, dict[str, int]] = {t: {} for t in tickers}
    for a in tickers:
        for b in tickers:
            if a == b:
                coverage[a][b] = 0
                continue
            coverage[a][b] = len(set(monthly_returns[a]) & set(monthly_returns[b]))
    return coverage


def compute_downside_correlation(
    monthly_returns: dict[str, dict[str, float]],
    reference_monthly_returns: dict[str, float],
    min_months: int = _MIN_DOWNSIDE_MONTHS,
) -> dict:
    """Pearson par a par restringido a los meses donde
    `reference_monthly_returns` (S&P 500) fue negativo.

    Diego, 2026-12-31 (tras ver "Promedio" en blanco con un portafolio
    real): el promedio SIEMPRE debe analizar el portafolio real del
    usuario, nunca quedar vacío solo porque la muestra es más corta que
    un umbral arbitrario. `min_months` (histórico: 6) ya NO es una
    compuerta de todo-o-nada — es solo el límite de "confianza alta":
    - Un par con MENOS de 2 meses negativos en común no tiene un Pearson
      matemáticamente definido → `value: None`, `insufficient_data: True`
      (esto sigue siendo un límite real, no uno inventado).
    - Un par con 2+ meses pero menos de `min_months` SÍ se calcula y se
      muestra (`insufficient_data: False`), marcado `low_confidence: True`
      para que el frontend pueda señalar que la muestra es más corta de
      lo ideal, sin ocultar el número.
    - El promedio general se calcula sobre TODOS los pares con un valor
      real, priorizando los de confianza alta si existen; si ninguno
      llega a `min_months`, se promedia igual con los de muestra corta y
      se marca `preliminary: True` — nunca `insufficient_data` mientras
      exista al menos un par calculable. Solo queda `insufficient_data`
      si NINGÚN par del portafolio tiene ni siquiera 2 meses negativos en
      común (el único caso en que de verdad no hay nada que analizar)."""
    negative_months = {m for m, r in reference_monthly_returns.items() if r < 0}
    tickers = sorted(monthly_returns)
    pairs = []
    all_values = []
    reliable_values = []
    for i, a in enumerate(tickers):
        for b in tickers[i + 1:]:
            common = sorted((set(monthly_returns[a]) & set(monthly_returns[b])) & negative_months)
            n = len(common)
            if n < 2:
                pairs.append({"a": a, "b": b, "value": None, "insufficient_data": True, "low_confidence": False, "n_months": n})
                continue
            xs = [monthly_returns[a][m] for m in common]
            ys = [monthly_returns[b][m] for m in common]
            value = _pearson(xs, ys)
            low_confidence = n < min_months
            pairs.append({"a": a, "b": b, "value": value, "insufficient_data": value is None, "low_confidence": low_confidence, "n_months": n})
            if value is not None:
                all_values.append(value)
                if not low_confidence:
                    reliable_values.append(value)

    computed_pairs = len(all_values)
    total_pairs = len(pairs)
    insufficient_pairs = total_pairs - computed_pairs

    if reliable_values:
        average = round(sum(reliable_values) / len(reliable_values), 4)
        return {"pairs": pairs, "average": average, "insufficient_data": False, "preliminary": False, "computed_pairs": computed_pairs, "total_pairs": total_pairs, "insufficient_pairs": insufficient_pairs}
    if all_values:
        average = round(sum(all_values) / len(all_values), 4)
        return {"pairs": pairs, "average": average, "insufficient_data": False, "preliminary": True, "computed_pairs": computed_pairs, "total_pairs": total_pairs, "insufficient_pairs": insufficient_pairs}
    return {"pairs": pairs, "average": None, "insufficient_data": True, "preliminary": False, "computed_pairs": 0, "total_pairs": total_pairs, "insufficient_pairs": total_pairs}


def compute_weighted_beta(weights: dict[str, float], betas: dict[str, float | None]) -> dict:
    """Beta ponderado = SUM(peso_i × beta_i), solo sobre los activos que
    SÍ tienen un beta real de FMP — un activo sin beta reduce el peso
    cubierto, nunca se le asume beta=1.0 ni se descarta todo el cálculo.
    No requiere ninguna alineación de precios — funciona siempre, sin
    importar la antigüedad de ninguna posición. `coverage_pct` deja
    explícito cuánto del portafolio entró al número."""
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


_DIAGNOSIS_LIMITATIONS_TEXT = (
    "Este diagnóstico se basa en datos históricos reales de tu portafolio — no garantiza que la misma relación se "
    "mantenga en el futuro, no es una predicción de rendimiento, y una correlación alta entre dos activos no "
    "implica necesariamente que vayan a generar una pérdida conjunta, ni una baja garantiza protección ante ella."
)


def find_concentrated_correlated_exposure(
    full_correlation: dict[str, dict[str, float | None]],
    weights: dict[str, float],
    high_corr_threshold: float = 0.70,
    combined_weight_threshold: float = 0.25,
) -> list[dict]:
    """Sección 3 (Diego, 2026-12-31): "exposición conjunta a activos
    altamente correlacionados" — pares con una correlación real alta Y una
    ponderación combinada relevante, usando los pesos REALES del
    portafolio (nunca un ranking por correlación sola, que ignoraría si
    esas posiciones en realidad pesan algo). Ordenado por peso combinado
    descendente — el más relevante primero."""
    tickers = sorted(weights)
    flagged = []
    for i, a in enumerate(tickers):
        for b in tickers[i + 1:]:
            value = full_correlation.get(a, {}).get(b)
            if value is None or value < high_corr_threshold:
                continue
            combined = weights.get(a, 0.0) + weights.get(b, 0.0)
            if combined < combined_weight_threshold:
                continue
            flagged.append({"a": a, "b": b, "value": value, "combined_weight_pct": round(combined * 100, 1)})
    return sorted(flagged, key=lambda p: -p["combined_weight_pct"])


def compute_monthly_return_volatility(monthly_returns: dict[str, dict[str, float]]) -> dict[str, float | None]:
    """Desviación estándar de los retornos MENSUALES propios de cada
    activo — insumo para aproximar su varianza/covarianza sin exigir un
    calendario diario compartido con nadie más (mismo principio que el
    resto de este módulo). `None` (nunca 0.0 fingido) si el activo tiene
    menos de 2 meses de historial todavía."""
    result = {}
    for t, returns in monthly_returns.items():
        values = list(returns.values())
        result[t] = statistics.pstdev(values) if len(values) >= 2 else None
    return result


def compute_risk_contributions(
    monthly_returns: dict[str, dict[str, float]],
    weights: dict[str, float],
    full_correlation: dict[str, dict[str, float | None]],
) -> dict | None:
    """Sección 3 (Diego, 2026-12-31): "incorporar medidas de riesgo
    ponderadas mediante la matriz de covarianza y las ponderaciones
    reales" — NO solo el promedio de correlaciones. Covarianza por par:
    Cov(i,j) = correlación(i,j) × σ(i) × σ(j), con σ de
    `compute_monthly_return_volatility` (cada una de su propia serie, sin
    alineación compartida). Varianza del portafolio = Σ pesos_i × pesos_j ×
    Cov(i,j) sobre TODOS los pares con covarianza conocida — un par sin
    correlación o sin volatilidad calculable simplemente no aporta a la
    suma (nunca se le asume covarianza 0 como si fuera un hecho, por eso
    se reporta `covered_pairs`/`total_pairs`). Devuelve la contribución
    porcentual de cada activo a esa varianza — una medida real de riesgo
    agregado, distinta de su peso nominal y distinta de la correlación
    promedio. `None` si la varianza resultante no es calculable o no es
    positiva (nunca una contribución fabricada)."""
    tickers = sorted(weights)
    stdevs = compute_monthly_return_volatility(monthly_returns)

    def covariance(a: str, b: str) -> float | None:
        if a == b:
            sa = stdevs.get(a)
            return sa ** 2 if sa is not None else None
        corr = full_correlation.get(a, {}).get(b)
        sa, sb = stdevs.get(a), stdevs.get(b)
        if corr is None or sa is None or sb is None:
            return None
        return corr * sa * sb

    contributions: dict[str, float] = {}
    covered_pairs = 0
    total_pairs = 0
    for i, a in enumerate(tickers):
        acc = 0.0
        for b in tickers:
            if a < b:
                total_pairs += 1
            cov = covariance(a, b)
            if cov is None:
                continue
            if a != b and a < b:
                covered_pairs += 1
            acc += weights.get(a, 0.0) * weights.get(b, 0.0) * cov
        contributions[a] = acc

    portfolio_variance = sum(contributions.values())
    if portfolio_variance <= 0:
        return None

    return {
        "contributions_pct": {t: round(v / portfolio_variance * 100, 2) for t, v in contributions.items()},
        "portfolio_monthly_volatility_pct": round(math.sqrt(portfolio_variance) * 100, 2),
        "covered_pairs": covered_pairs,
        "total_pairs": total_pairs,
    }


def build_diversification_diagnosis(
    full_avg: float | None,
    downside_avg: float | None,
    concentration_top_pct: float | None,
    concentrated_exposure: list[dict] | None = None,
    risk_contributions: dict | None = None,
) -> dict | None:
    """Genera las 4 partes que pide Diego (hallazgo, evidencia,
    interpretación/significado, limitaciones) como una función REAL de
    los números recibidos — nunca una plantilla fija, y nunca un "score"
    de diversificación inventado. None si no hay suficiente información
    (menos de 2 activos con correlación calculable) en vez de un
    diagnóstico fabricado.

    Prioridad del hallazgo principal (Diego, 2026-12-31: "no utilizar
    únicamente el promedio simple... distinguir correlación promedio de
    concentración de posiciones y riesgo agregado"): si existe una
    exposición conjunta real a activos altamente correlacionados Y con
    peso relevante (`concentrated_exposure`), ESE es el hallazgo más
    accionable — antes que la brecha promedio/en-caídas, que por sí sola
    ignora si esas posiciones correlacionadas en realidad pesan algo en el
    portafolio."""
    if full_avg is None or downside_avg is None:
        return None
    gap = downside_avg - full_avg
    full_txt = f"{full_avg:.2f}"
    down_txt = f"{downside_avg:.2f}"
    concentrated_exposure = concentrated_exposure or []

    if concentrated_exposure:
        top = concentrated_exposure[0]
        finding = (
            f"{top['a']} y {top['b']} concentran {top['combined_weight_pct']:.0f}% de tu portafolio con una "
            f"correlación de {top['value']:.2f} — una exposición conjunta relevante a activos que se mueven de "
            "forma muy parecida."
        )
        interpretation = (
            "Cuando dos posiciones que pesan mucho en tu portafolio están altamente correlacionadas, gran parte de "
            "tu capital depende, en la práctica, de un solo factor de riesgo compartido — aunque en papel tengas "
            "varias posiciones distintas."
        )
        implication = "Considera si esa concentración conjunta es intencional o si vale la pena diversificar hacia activos con menor relación entre sí."
    elif gap > 0.15:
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
    if risk_contributions:
        top_contributor = max(risk_contributions["contributions_pct"].items(), key=lambda kv: kv[1])
        evidence += f" {top_contributor[0]} aporta {top_contributor[1]:.0f}% del riesgo combinado estimado del portafolio — una medida distinta de su peso nominal."

    return {
        "finding": finding,
        "evidence": evidence,
        "interpretation": interpretation,
        "implication": implication,
        "limitations": _DIAGNOSIS_LIMITATIONS_TEXT,
    }


_PAIR_CONSIDERATIONS_TEXT = (
    "Esta correlación es histórica: describe cómo se han movido estos dos activos "
    "en el pasado, no garantiza que mantengan la misma relación en el futuro. "
    "Correlación no es lo mismo que causalidad — que dos activos se muevan juntos "
    "no significa que uno cause los movimientos del otro, ni que estén protegidos "
    "de pérdidas simultáneas."
)


def interpret_correlation_value(value: float | None) -> dict:
    """Traduce un coeficiente de Pearson a una escala educativa (Diego,
    2026-12-31: "el usuario ve +0.34, +0.80... pero no entiende qué
    significan"). Los rangos son orientativos y viven en un solo lugar —
    nunca se presentan como un estándar estadístico universal, y el
    frontend nunca los reimplementa.

    Umbrales (sobre el valor absoluto, el signo solo decide la dirección):
    >=0.85 muy alta · >=0.60 alta · >=0.30 moderada · <0.30 poca o ninguna."""
    if value is None:
        return {
            "bucket": "undefined",
            "label": "Correlación no definida",
            "explanation": "No hay suficientes meses de historial en común entre estos dos activos para calcular una correlación.",
        }
    abs_v = abs(value)
    if abs_v >= 0.85:
        strength = "muy alta"
    elif abs_v >= 0.60:
        strength = "alta"
    elif abs_v >= 0.30:
        strength = "moderada"
    else:
        strength = "poca o ninguna"

    if strength == "poca o ninguna":
        return {
            "bucket": "low",
            "label": "Poca o ninguna relación lineal",
            "explanation": "No se observa una relación lineal apreciable entre los movimientos de estos dos activos.",
        }

    sign = "positiva" if value > 0 else "negativa"
    direction = "en la misma dirección" if sign == "positiva" else "en direcciones opuestas"
    bucket = f"{sign}_{strength.replace(' ', '_')}"
    label = f"Correlación {sign} {strength}"
    explanation = f"Los activos tienden a moverse {direction} de manera {strength}."
    return {"bucket": bucket, "label": label, "explanation": explanation}


def describe_pair_observation(ticker_a: str, ticker_b: str, value: float | None, n_months: int) -> str:
    """Sección C ("¿Qué observamos?") — cómo se han relacionado
    históricamente los movimientos de este par concreto, en lenguaje
    simple, nunca una plantilla genérica sin los datos reales del par."""
    if value is None:
        return (
            f"{ticker_a} y {ticker_b} no tienen suficientes meses de historial en común "
            f"({n_months} de al menos 2 necesarios) para calcular cómo se han relacionado sus movimientos."
        )
    interp = interpret_correlation_value(value)
    return (
        f"En los últimos {n_months} meses con datos en común, {ticker_a} y {ticker_b} muestran una "
        f"correlación de {value:+.2f}. {interp['explanation']}"
    )


def describe_pair_portfolio_impact(
    ticker_a: str,
    ticker_b: str,
    value: float | None,
    weight_a: float | None,
    weight_b: float | None,
) -> str | None:
    """Sección D ("¿Cómo afecta a tu portafolio?") — usa las ponderaciones
    REALES de ambas posiciones para contextualizar la relación. Diego:
    "no mostrar diagnósticos personalizados si faltan datos necesarios" —
    None (nunca un texto fabricado) si falta el valor o cualquiera de los
    dos pesos. Nunca afirma que la correlación causa una pérdida conjunta
    ni confunde correlación con contribución al riesgo (eso requiere
    volatilidades/covarianzas, que este texto no calcula ni insinúa)."""
    if value is None or weight_a is None or weight_b is None:
        return None
    wa_pct = round(weight_a * 100, 1)
    wb_pct = round(weight_b * 100, 1)
    combined_pct = round((weight_a + weight_b) * 100, 1)
    interp = interpret_correlation_value(value)
    if value >= 0.60:
        tail = "por lo que parte de tu exposición podría comportarse de manera similar durante determinados periodos."
    elif value <= -0.60:
        tail = "por lo que, en algunos periodos, el movimiento de uno podría compensar parcialmente el del otro — sin que esto sea una garantía."
    else:
        tail = "una relación de esta magnitud no permite asumir que se mueven igual, ni que uno protege al otro frente a pérdidas."
    return (
        f"{ticker_a} representa {wa_pct}% de tu portafolio y {ticker_b} representa {wb_pct}% "
        f"(juntos, {combined_pct}%). Su correlación histórica es de {value:+.2f} — {interp['label'].lower()} — {tail}"
    )


def summarize_correlation_matrix(tickers: list[str], full_correlation: dict[str, dict[str, float | None]]) -> dict | None:
    """Sección 4 (interpretación del portafolio completo): pares con
    mayor/menor correlación, pares negativos, promedio y cobertura —
    SIEMPRE sobre pares únicos (a, b) una sola vez, nunca contando cada
    par dos veces como hace la matriz simétrica. None (nunca un resumen
    fabricado) si ningún par tiene un valor calculable."""
    pairs = [
        {"a": a, "b": b, "value": full_correlation.get(a, {}).get(b)}
        for i, a in enumerate(tickers)
        for b in tickers[i + 1:]
    ]
    total_pairs = len(pairs)
    valid = [p for p in pairs if p["value"] is not None]
    if not valid:
        return None
    average = round(sum(p["value"] for p in valid) / len(valid), 4)
    highest = max(valid, key=lambda p: p["value"])
    lowest = min(valid, key=lambda p: p["value"])
    negative_pairs = sorted((p for p in valid if p["value"] < 0), key=lambda p: p["value"])
    return {
        "average": average,
        "analyzed_pairs": len(valid),
        "total_pairs": total_pairs,
        "coverage_pct": round(len(valid) / total_pairs * 100, 1) if total_pairs else 0.0,
        "highest_pair": dict(highest),
        "lowest_pair": dict(lowest),
        "negative_pairs": [dict(p) for p in negative_pairs],
    }


def build_correlation_insights(
    tickers: list[str],
    full_correlation: dict[str, dict[str, float | None]],
    full_correlation_coverage: dict[str, dict[str, int]],
    weights: dict[str, float],
) -> dict | None:
    """Ensambla, por cada par único (a, b), toda la interpretación que pide
    Diego (escala educativa, observación histórica, impacto ponderado en
    el portafolio real) — una sola vez aquí, nunca reimplementada en Web
    o Mobile. None si no hay al menos 2 tickers (nada que interpretar)."""
    if len(tickers) < 2:
        return None
    pairs = []
    for i, a in enumerate(tickers):
        for b in tickers[i + 1:]:
            value = full_correlation.get(a, {}).get(b)
            n_months = full_correlation_coverage.get(a, {}).get(b, 0)
            pairs.append({
                "a": a,
                "b": b,
                "value": value,
                "n_months": n_months,
                **interpret_correlation_value(value),
                "observation": describe_pair_observation(a, b, value, n_months),
                "portfolio_impact": describe_pair_portfolio_impact(a, b, value, weights.get(a), weights.get(b)),
            })
    return {
        "pairs": pairs,
        "summary": summarize_correlation_matrix(tickers, full_correlation),
        "considerations": _PAIR_CONSIDERATIONS_TEXT,
    }


_REFERENCE_SCALE_VALUES = [1.0, 0.80, 0.34, 0.0, -0.34, -0.80, -1.0]


def describe_diversification_implication(value: float | None) -> str:
    """Qué puede implicar un coeficiente de esta magnitud para la
    diversificación — en lenguaje simple, nunca afirmando que una
    correlación alta garantiza pérdidas conjuntas ni que una baja
    garantiza protección (Diego: "no confundir correlación con
    contribución al riesgo")."""
    if value is None:
        return "Sin suficientes datos, no es posible evaluar su efecto en la diversificación."
    if value >= 0.60:
        return "Una correlación de esta magnitud reduce el beneficio de diversificación entre el par: tienden a comportarse de forma parecida, sin que esto sea una garantía de pérdidas conjuntas."
    if value <= -0.60:
        return "Una correlación negativa de esta magnitud puede suavizar el comportamiento conjunto del par — no garantiza protección ante pérdidas."
    if abs(value) < 0.30:
        return "Una relación tan baja sugiere que estos activos aportan fuentes de riesgo distintas entre sí."
    return "Una relación de esta magnitud es parcial: ni asegura que se muevan igual, ni que uno compense al otro."


def build_reference_scale() -> list[dict]:
    """Módulo 02 ("Interpreta los números") de Correlation Intelligence:
    7 coeficientes de ejemplo ya interpretados por la misma función que
    usa cada par real de la matriz — nunca una tabla estática
    reimplementada en Web o Mobile. No depende del portafolio del
    usuario (siempre disponible, incluso sin posiciones verificables)."""
    return [
        {"value": v, **interpret_correlation_value(v), "diversification_implication": describe_diversification_implication(v)}
        for v in _REFERENCE_SCALE_VALUES
    ]


def describe_volatility(value_pct: float | None) -> str:
    """Explicación adaptativa (Diego, 2026-12-31: "cada explicación debe
    adaptarse al resultado real") para la tarjeta "Riesgo anualizado" —
    nunca el mismo texto genérico sin importar el número."""
    if value_pct is None:
        return "No hay suficiente historial de precios todavía para calcular la volatilidad de tu portafolio combinado."
    if value_pct < 10:
        tier = "baja"
    elif value_pct < 20:
        tier = "moderada"
    elif value_pct < 35:
        tier = "alta"
    else:
        tier = "muy alta"
    return (
        f"Tu portafolio combinado ha tenido una volatilidad histórica {tier} ({value_pct:.1f}% anualizado). "
        "Esto describe qué tanto ha fluctuado en el pasado, no cuánto va a subir o bajar en el futuro."
    )


def describe_drawdown(value_pct: float | None) -> str:
    """Explicación adaptativa para "Máxima caída histórica". `value_pct`
    llega como un número negativo (ej. -29.5)."""
    if value_pct is None:
        return "No hay suficiente historial de precios todavía para calcular la máxima caída de tu portafolio combinado."
    magnitude = abs(value_pct)
    if magnitude < 10:
        tier = "leve"
    elif magnitude < 25:
        tier = "moderada"
    elif magnitude < 45:
        tier = "severa"
    else:
        tier = "extrema"
    return (
        f"En el periodo analizado, tu portafolio combinado llegó a caer {magnitude:.1f}% desde un máximo — una "
        f"caída {tier}. Una caída futura podría ser distinta en magnitud y duración."
    )


def describe_beta(value: float | None) -> str:
    """Explicación adaptativa para "Beta ponderado" — ejemplo exacto que
    pidió Diego para 1.36 ("Esto no significa que siempre vaya a subir o
    bajar un 36% más"), generalizado a cualquier valor real."""
    if value is None:
        return "No hay suficientes activos con beta disponible para estimar la sensibilidad de tu portafolio al mercado de referencia."
    diff_pct = round(abs(value - 1) * 100)
    if value > 1.05:
        return (
            f"Históricamente, tu portafolio ha mostrado una sensibilidad mayor a los movimientos del mercado de "
            f"referencia (~{diff_pct}% más). Esto no significa que siempre vaya a subir o bajar un {diff_pct}% "
            "más — es una tendencia histórica, no una garantía."
        )
    if value < 0.95:
        return (
            f"Históricamente, tu portafolio ha mostrado una sensibilidad menor a los movimientos del mercado de "
            f"referencia (~{diff_pct}% menos). Esto no significa que siempre vaya a subir o bajar un {diff_pct}% "
            "menos — es una tendencia histórica, no una garantía."
        )
    return "Tu portafolio se ha movido, históricamente, de forma muy similar al mercado de referencia."


def _empty_risk() -> dict:
    return {
        "status": "insufficient_data",
        "annualized_volatility_pct": None,
        "max_drawdown_pct": None,
        "weighted_beta": None,
        "weighted_beta_coverage_pct": None,
        "volatility_explanation": describe_volatility(None),
        "drawdown_explanation": describe_drawdown(None),
        "beta_explanation": describe_beta(None),
    }


def _compute_risk_block(tickers: list[str], weights: dict[str, float], fetched: dict[str, dict], betas: dict[str, float | None]) -> dict:
    """Curva de riesgo combinada — el ÚNICO bloque que sigue necesitando un
    calendario diario compartido (volatilidad/drawdown se miden sobre una
    sola curva, no par a par). Usa, para cada activo, la ventana de
    traslape REAL con el resto (nunca un piso de días propio — ni
    siquiera un mínimo de observaciones: el único piso estadístico que se
    respeta es el de compute_annualized_volatility, que ya existe y no se
    duplica aquí). Un activo recién comprado participa normalmente — su
    ventana de traslape es simplemente corta, no motivo de exclusión.

    Solo se excluye un activo cuando `align_series` reporta un hueco REAL
    e irrellenable dentro de esa ventana (más de `_MAX_FORWARD_FILL_DAYS`
    días de negociación sin precio) — y en ese caso se excluye
    EXACTAMENTE el/los ticker(s) que `align_series` señaló como
    responsables, nunca una suposición de "el más nuevo". Si el traslape
    entre TODOS los elegibles está vacío (dos activos sin ningún día en
    común), se descarta el de historial disponible más reciente y se
    reintenta, hasta quedar con un único activo si hace falta — la
    volatilidad/drawdown de un solo activo son resultados válidos."""
    weighted_beta = compute_weighted_beta(weights, betas)
    if not tickers:
        return {**_empty_risk(), "weighted_beta": weighted_beta.get("value"), "weighted_beta_coverage_pct": weighted_beta.get("coverage_pct"), "beta_explanation": describe_beta(weighted_beta.get("value"))}

    first_dates = {t: fetched[t]["series"][0]["date"] for t in tickers if fetched[t]["series"]}
    last_dates = {t: fetched[t]["series"][-1]["date"] for t in tickers if fetched[t]["series"]}
    eligible = sorted(first_dates, key=lambda t: first_dates[t])  # oldest history first

    aligned = None
    while eligible:
        if len(eligible) == 1:
            t = eligible[0]
            series_map = {t: fetched[t]["series"]}
        else:
            effective_start = max(first_dates[t] for t in eligible)
            effective_end = min(last_dates[t] for t in eligible)
            series_map = {
                t: [row for row in fetched[t]["series"] if effective_start <= row["date"] <= effective_end]
                for t in eligible
            }
        candidate = align_series(series_map)
        if candidate["ok"]:
            aligned = candidate
            break
        blockers = [t for t in candidate.get("unavailable", {}) if t in eligible]
        if blockers:
            # align_series ya identificó EXACTAMENTE qué ticker(s) tienen
            # un hueco real e irrellenable — se excluyen esos, nunca un
            # tercero que sí tenía datos completos.
            for t in blockers:
                eligible.remove(t)
        else:
            # Traslape vacío entre todos los elegibles (ningún día en
            # común) — el de historial disponible más reciente es el que
            # menos aporta a un traslape más amplio; se descarta y se
            # reintenta con el resto.
            newest = max(eligible, key=lambda t: first_dates[t])
            eligible.remove(newest)

    if aligned is None:
        return {**_empty_risk(), "weighted_beta": weighted_beta.get("value"), "weighted_beta_coverage_pct": weighted_beta.get("coverage_pct"), "beta_explanation": describe_beta(weighted_beta.get("value"))}

    excluded = [t for t in tickers if t not in eligible]
    dates = aligned["dates"]
    eligible_weight_sum = sum(weights.get(t, 0.0) for t in eligible)
    if eligible_weight_sum <= 0:
        return {**_empty_risk(), "weighted_beta": weighted_beta.get("value"), "weighted_beta_coverage_pct": weighted_beta.get("coverage_pct"), "beta_explanation": describe_beta(weighted_beta.get("value"))}

    t0_prices = {t: aligned["aligned"][t][0] for t in eligible}
    combined_index = [
        100.0 * sum((weights.get(t, 0.0) / eligible_weight_sum) * (aligned["aligned"][t][i] / t0_prices[t]) for t in eligible)
        for i in range(len(dates))
    ]
    volatility = compute_annualized_volatility(combined_index)
    max_drawdown = compute_max_drawdown(combined_index, dates)

    # max_drawdown siempre produce un valor (hasta con 1 observación,
    # donde la caída máxima observada es honestamente 0) — eso basta para
    # marcar el bloque "ok"; volatilidad respeta su propio piso
    # estadístico (30 observaciones) y puede quedar en None aun con
    # risk.status == "ok".
    result = {
        "status": "ok" if max_drawdown.get("value") is not None else "insufficient_data",
        "annualized_volatility_pct": volatility.get("value"),
        "max_drawdown_pct": max_drawdown.get("value"),
        "weighted_beta": weighted_beta.get("value"),
        "weighted_beta_coverage_pct": weighted_beta.get("coverage_pct"),
        "volatility_explanation": describe_volatility(volatility.get("value")),
        "drawdown_explanation": describe_drawdown(max_drawdown.get("value")),
        "beta_explanation": describe_beta(weighted_beta.get("value")),
    }
    if excluded:
        result["excluded_tickers"] = excluded
    return result


async def compute_portfolio_correlation(weights: dict[str, float]) -> dict:
    """Punto de entrada. `weights`: {ticker: fracción}, ya calculados por
    combiner.compute_weights (mismo helper que historical.py reutiliza —
    nunca una segunda implementación de pesos). No lee Supabase ni conoce
    `user_id`/`portfolio_id` — el llamador (service.py) ya resolvió eso.

    Nunca devuelve un fallo total por antigüedad de posiciones: cada
    bloque (correlación completa, correlación en caídas, riesgo general)
    tiene su propio estado de disponibilidad, y uno insuficiente nunca
    bloquea a los demás. `status` en la raíz solo describe si HAY
    suficientes activos verificables para intentar algo en absoluto
    (0 o 1 → no hay par que correlacionar), no si el historial alcanza."""
    tickers = sorted(weights)

    if len(tickers) == 0:
        return {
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
            "risk": _empty_risk(),
            "reference_index": _REFERENCE_INDEX,
        }

    request_end = date.today() - timedelta(days=1)
    requested_start = request_end - timedelta(days=365 * _YEARS_HISTORY)

    async def _fetch(t: str) -> tuple[str, dict]:
        return t, await asyncio.to_thread(fetch_adjusted_price_series, t, requested_start.isoformat(), request_end.isoformat())

    fetched = dict(await asyncio.gather(*(_fetch(t) for t in tickers + [_REFERENCE_INDEX])))

    from app.services.financial_data_service import get_beta

    async def _beta(t: str) -> tuple[str, float | None]:
        return t, await asyncio.to_thread(get_beta, t)

    betas = dict(await asyncio.gather(*(_beta(t) for t in tickers)))

    # Cada ticker aporta sus PROPIOS retornos mensuales, calculados
    # directamente de su propia serie — sin exigir un calendario diario
    # compartido con nadie más. Un activo con 5 horas o 1 día de
    # historial simplemente no produce ningún mes todavía (lista vacía),
    # pero NO impide que los demás activos del portafolio se analicen
    # entre sí, ni que este mismo activo aparezca en "Tu portafolio"
    # (esa sección ya no depende de este módulo en absoluto).
    monthly_returns = {
        t: dict(_monthly_returns([row["date"] for row in fetched[t]["series"]], [row["adj_close"] for row in fetched[t]["series"]]))
        for t in tickers
    }
    data_coverage = {
        t: {
            "first_date": fetched[t]["series"][0]["date"] if fetched[t]["series"] else None,
            "last_date": fetched[t]["series"][-1]["date"] if fetched[t]["series"] else None,
            "trading_days": len(fetched[t]["series"]),
            "monthly_returns": len(monthly_returns[t]),
        }
        for t in tickers
    }

    if len(tickers) == 1:
        risk = _compute_risk_block(tickers, weights, fetched, betas)
        return {
            "status": "insufficient_assets",  # la correlación necesita >=2 activos por definición
            "tickers": tickers,
            "weights": weights,
            "data_coverage": data_coverage,
            "full_correlation": {},
            "full_correlation_coverage": {},
            "downside_correlation": {"pairs": [], "average": None, "insufficient_data": True, "preliminary": False, "computed_pairs": 0, "total_pairs": 0, "insufficient_pairs": 0},
            "diagnosis": None,
            "concentrated_exposure": [],
            "risk_contributions": None,
            "correlation_insights": None,
            "analysis_period": {"start": requested_start.isoformat(), "end": request_end.isoformat()},
            "correlation_education": {"reference_scale": build_reference_scale()},
            "risk": risk,
            "reference_index": _REFERENCE_INDEX,
        }

    ref_series = fetched[_REFERENCE_INDEX]["series"]
    reference_monthly = dict(_monthly_returns([row["date"] for row in ref_series], [row["adj_close"] for row in ref_series])) if ref_series else {}

    full_correlation = compute_full_correlation(monthly_returns)
    full_correlation_coverage = compute_full_correlation_coverage(monthly_returns)
    downside_correlation = (
        compute_downside_correlation(monthly_returns, reference_monthly)
        if reference_monthly
        else {"pairs": [], "average": None, "insufficient_data": True, "preliminary": False, "computed_pairs": 0, "total_pairs": 0, "insufficient_pairs": 0}
    )

    full_values = [v for row in full_correlation.values() for v in row.values() if v is not None]
    full_avg = round(sum(full_values) / len(full_values), 4) if full_values else None
    correlation_status = "ok" if full_values else "insufficient_data"

    top_weight_pct = round(max(weights.values()) * 100, 2) if weights else None
    concentrated_exposure = find_concentrated_correlated_exposure(full_correlation, weights)
    risk_contributions = compute_risk_contributions(monthly_returns, weights, full_correlation)
    diagnosis = build_diversification_diagnosis(
        full_avg, downside_correlation["average"], top_weight_pct,
        concentrated_exposure=concentrated_exposure, risk_contributions=risk_contributions,
    )
    correlation_insights = build_correlation_insights(tickers, full_correlation, full_correlation_coverage, weights)

    risk = _compute_risk_block(tickers, weights, fetched, betas)

    return {
        "status": "ok",
        "correlation_status": correlation_status,
        "tickers": tickers,
        "weights": weights,
        "data_coverage": data_coverage,
        "full_correlation": full_correlation,
        "full_correlation_coverage": full_correlation_coverage,
        "downside_correlation": downside_correlation,
        "diagnosis": diagnosis,
        "concentrated_exposure": concentrated_exposure,
        "risk_contributions": risk_contributions,
        "correlation_insights": correlation_insights,
        "analysis_period": {"start": requested_start.isoformat(), "end": request_end.isoformat()},
        "correlation_education": {"reference_scale": build_reference_scale()},
        "risk": risk,
        "reference_index": _REFERENCE_INDEX,
    }
