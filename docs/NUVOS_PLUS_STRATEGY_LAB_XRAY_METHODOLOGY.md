# Nuvos Plus — Strategy Lab & Portfolio X-Ray: metodología de indicadores

Este documento fija la definición estadística de cada indicador ANTES de implementar
el cálculo real (Fase 4 del plan es solo prototipo con datos de demostración; el
cálculo definitivo se conecta después, contra este documento). Ningún cálculo aquí
descrito está implementado todavía contra datos reales — ver
`docs/NUVOS_RADAR_FFO_AFFO_REIT_ENGINE_PLAN.md` y el resto de motores existentes para
el patrón de "nunca falla / degrada con honestidad" que este motor también debe seguir
cuando se implemente.

Todos los cálculos (cuando se implementen) deben vivir en el backend, compartidos
entre Web y Mobile — ningún cliente debe recalcular estas métricas por su cuenta
(regla explícita de Diego, igual que el resto de métricas financieras de Nuvos).

## Insumos comunes

- **Serie de precios**: precios ajustados por dividendos, frecuencia mensual
  (resample desde datos diarios si la fuente los da diarios), reutilizando
  `fetch_adjusted_price_series`/`align_series`
  (`backend/app/services/portfolio_exposure/historical.py`) — ya es agnóstico al
  tipo de activo.
- **Retorno mensual simple** de un activo en el mes _t_: `r_t = P_t / P_{t-1} - 1`.
- **Tasa libre de riesgo (Rf)**: configurable por el usuario (valor por defecto =
  el último dato publicado de la T-bill/Cetes a 3 meses según el mercado del
  usuario — a confirmar con Diego cuál serie usar en producción; en el prototipo es
  un input editable con un valor demo de referencia, nunca un valor inventado
  presentado como real).

## Métricas de Strategy Lab

- **Retorno anualizado**: CAGR sobre el periodo seleccionado — reutiliza `_cagr`.
- **Riesgo (desviación estándar anualizada)**: reutiliza
  `compute_annualized_volatility` (stdev muestral de retornos mensuales × √12).
- **Retorno ajustado a riesgo (estilo Sharpe)**:
  `(Retorno anualizado − Rf) / Riesgo anualizado`. Nunca se le llama "Sharpe Ratio"
  en la interfaz (todo el copy va en español simple), pero la fórmula es el Sharpe
  ratio estándar.
- **Beta**: beta ya provisto por FMP por activo individual (reutilizado del pipeline
  DCF/WACC existente) frente al benchmark elegido. Para una estrategia combinada:
  beta ponderado por peso de cada activo (suma de `peso_i × beta_i`).
- **Retorno mínimo / máximo mensual**: mín. y máx. de la serie de retornos
  mensuales en el periodo seleccionado.
- **Comparación vs. benchmark ("X veces más fuerte")**:
  `retorno_ajustado_a_riesgo(estrategia) / retorno_ajustado_a_riesgo(benchmark)`.
  Se muestra solo si el denominador es positivo y no cercano a cero (si no, se
  omite el dato en vez de mostrar un múltiplo absurdo — mismo principio de
  "degradar con honestidad" que el resto del motor financiero).
- **Distribución de retornos mensuales (histograma)**: binning estándar de los
  retornos mensuales del periodo seleccionado, por activo y para el benchmark.

## Métricas de Portfolio X-Ray

- **Matriz de correlación completa**: correlación de Pearson estándar entre los
  retornos mensuales de cada par de activos del portafolio, sobre todo el periodo
  disponible (sin filtrar por signo).

- **Correlación en caídas ("downside correlation") — definición estadística
  explícita, fijada antes de implementar**:
  Para cada par de activos (A, B):
  1. Se define el **retorno del mercado de referencia** en el mes _t_ como el
     retorno del benchmark elegido (o, si no hay benchmark explícito, el retorno
     del portafolio combinado ponderado por pesos reales del usuario).
  2. Se seleccionan únicamente los meses _t_ en los que ese retorno de referencia
     fue **negativo** (`r_benchmark,t < 0`).
  3. Sobre ese subconjunto de meses, se calcula la correlación de Pearson estándar
     entre los retornos mensuales de A y B.
  - Esta es la definición estándar de "downside correlation" condicionada al
    mercado (no "ambos activos negativos a la vez", que es una variante distinta y
    más frágil con pocos datos — descartada por reducir demasiado el tamaño de
    muestra en portafolios con pocos años de historia).
  - **Tamaño mínimo de muestra (actualizado 2026-12-31, Diego: "el promedio debe
    salir sí o sí, analizando el portafolio real")**: un par solo queda
    "datos insuficientes" cuando matemáticamente no se puede calcular un Pearson
    (menos de 2 meses con retorno de mercado negativo en común — límite real, no
    arbitrario). Un par con 2+ meses pero menos de 6 SÍ se calcula y se muestra,
    marcado `low_confidence: true` (confianza baja, no inválido).
  - **Promedio general**: se calcula sobre todos los pares con un valor real,
    priorizando los que alcanzan los 6 meses de confianza alta si existe al menos
    uno; si ninguno los alcanza, se promedia igual con los pares de muestra corta
    y la respuesta queda marcada `preliminary: true` (nunca oculto). Solo queda
    `insufficient_data` si NINGÚN par del portafolio tiene ni siquiera 2 meses de
    mercado negativo en común — el único caso en que de verdad no hay nada que
    analizar.

- **Diagnóstico de diversificación**: texto generado combinando correlación
  completa promedio vs. correlación en caídas promedio (ej. "en promedio tus
  activos no están muy correlacionados, pero tienden a moverse juntos en los
  meses de caída del mercado"). Cuando se implemente, este texto debe seguir la
  regla editorial existente: materialidad real, no plantilla fija por umbral
  arbitrario sin evidencia.

- **Riesgo general del portafolio**: volatilidad anualizada del portafolio
  combinado (reutiliza `compute_annualized_volatility` sobre la serie combinada),
  máximo drawdown histórico (reutiliza `compute_max_drawdown`), beta ponderado
  (suma de `peso_i × beta_i`).

## Fuera de alcance en esta fase

Clasificación de bonos/commodities/índices como clases de activo propias (hoy solo
alcanzables como proxies ETF), y la tasa libre de riesgo "oficial" de producción,
quedan pendientes de una decisión de producto aparte antes de la implementación
financiera definitiva — no bloquean el prototipo visual.

## Addendum (2026-12-31) — implementación real de Portfolio X-Ray

El cálculo de correlación/correlación en caídas descrito arriba ya está
implementado (`backend/app/services/portfolio_exposure/correlation.py`,
endpoint `GET /api/portfolio-exposure/correlation/{portfolio_id}`), reemplazando
el prototipo 100% de demostración que existía en el frontend. Esta sección
documenta las decisiones concretas tomadas al implementarlo:

- **Índice de referencia para "mercado en caída"**: S&P 500, vía el ETF `SPY`
  — el mismo proxy que ya usa Strategy Lab (`_BENCHMARKS` en
  `strategy_simulator.py`). Una sola convención en toda la app; ningún otro
  índice se usa para definir "mes negativo".
  - **Causa raíz del incidente #4 (2026-12-31)**: este campo estaba fijado al
    símbolo de índice puro `^GSPC`. `fetch_adjusted_price_series` llama al
    endpoint `dividend-adjusted` de FMP, que no tiene datos para índices puros
    (solo para acciones/ETFs reales) — `^GSPC` devolvía siempre una serie
    vacía, sin error. Sin datos del benchmark, `reference_monthly` quedaba
    vacío y `compute_downside_correlation` nunca llegaba a ejecutarse,
    independientemente de cuántos meses de historial real tuvieran los
    activos del usuario entre sí. Por eso la matriz de correlación completa
    (que no depende del benchmark) sí mostraba datos reales mientras
    "Correlación en caídas → Promedio" quedaba siempre en blanco. Fix:
    usar `SPY` (confirmado con datos reales vía el mismo endpoint) en vez
    del símbolo de índice.
- **Retorno mensual**: se toma el último cierre real (ajustado por splits y
  dividendos) de cada mes calendario dentro de la ventana alineada — nunca un
  promedio del mes ni un valor sintético. Un mes con una sola observación en la
  ventana no puede producir un "cierre de fin de mes" real y se omite.
- **Correlación completa**: Pearson estándar por par, sobre la intersección de
  meses que ambos activos tienen en común (nunca forward-fill entre activos
  distintos). La diagonal es `None`, no una celda con valor fabricado.
- **Correlación en caídas**: ya descrita arriba (condicionada a que el S&P 500
  haya sido negativo ese mes), con el mínimo de 6 meses por par ya fijado.
  El promedio nunca exige que TODOS los pares tengan datos suficientes: se
  calcula sobre los pares con `n >= 6` meses si existe al menos uno
  (`preliminary: false`); si ninguno llega a 6 pero sí existe algún par con
  `n >= 2` (el mínimo matemático para un Pearson), el promedio se calcula
  sobre esos pares y se marca `preliminary: true`; solo es `insufficient_data:
  true` cuando CERO pares del portafolio tienen `n >= 2`. La respuesta
  siempre incluye `computed_pairs`/`total_pairs`/`insufficient_pairs` para
  que la UI muestre cuántos pares entraron al promedio y cuántos no.
- **Interpretación educativa de la matriz** (2026-12-31, Diego: "el usuario ve
  +0.34, +0.80... pero no entiende qué significan"): `build_correlation_insights`
  genera, por cada par único, una escala orientativa (`interpret_correlation_value`
  — `>=0.85` muy alta, `>=0.60` alta, `>=0.30` moderada, por debajo poca o
  ninguna; nunca presentada como un estándar universal), una observación en
  lenguaje simple (`describe_pair_observation`) y el impacto en el portafolio
  REAL usando las ponderaciones de ambas posiciones (`describe_pair_portfolio_impact`
  — `None`, nunca un texto fabricado, si falta el valor o cualquiera de los dos
  pesos; nunca afirma que la correlación causa una pérdida conjunta ni la
  confunde con contribución al riesgo). `summarize_correlation_matrix` agrega
  el par con mayor/menor correlación, los pares negativos, el promedio y la
  cobertura — sin usar solo el promedio para calificar la diversificación.
  Todo esto vive EXCLUSIVAMENTE en el backend (`correlation_insights` en la
  respuesta); Web y Mobile solo lo presentan, nunca lo recalculan.
- **"Correlation Intelligence"** (2026-12-31, experiencia educativa de 4
  módulos): `build_reference_scale` expone 7 coeficientes de ejemplo
  (1.0, 0.80, 0.34, 0.0, -0.34, -0.80, -1.0) ya interpretados por
  `interpret_correlation_value` + `describe_diversification_implication`
  — la misma función que interpreta cada par real de la matriz, nunca una
  tabla estática duplicada en Web/Mobile. Vive en `correlation_education.
  reference_scale`, disponible siempre (incluso con 0/1 activos
  verificables, porque los módulos 01-03 son puramente educativos y no
  dependen del portafolio del usuario). El módulo 04 ("¿Qué significa para
  tu portafolio?") sí usa datos reales cuando existen (`correlation_insights.
  pairs`); si el portafolio no tiene al menos 2 activos analizables, el
  frontend muestra un ejemplo ilustrativo marcado como tal — nunca lo pide
  al backend como si fuera real. El Módulo 03 (dispersión positiva/nula/
  negativa) usa datos 100% sintéticos generados en el cliente, rotulados
  "ilustrativos" en todo momento — no pasa por este motor porque no
  describe ningún activo real.
- **Beta ponderado**: `SUM(peso_i × beta_i)` solo sobre los activos que tienen
  un beta real de FMP (reutilizado del pipeline DCF/WACC existente,
  `financial_data_service.get_beta`) — un activo sin beta reduce el peso
  cubierto (`coverage_pct` en la respuesta), nunca se le asume beta=1.0.
- **Diagnóstico de diversificación**: función real de 3 insumos (correlación
  promedio completa, correlación promedio en caídas, concentración de la
  posición más grande), con 3 ramas según el tamaño de la brecha entre
  correlación completa y en caídas — nunca una plantilla fija sin relación con
  los números reales. Devuelve `None` (nunca un diagnóstico fabricado) si no
  hay al menos 2 activos con correlación calculable. Esta lógica vive
  EXCLUSIVAMENTE en el backend — ni web ni mobile deben reimplementarla.
- **Portafolios de 0-1 activos verificables**: `status: "insufficient_assets"`,
  nunca una matriz o un diagnóstico inventados.
- **Riesgo general**: volatilidad anualizada y máximo drawdown sobre la curva
  combinada del portafolio real (pesos fijos en t0, compra y retención —
  mismo principio que `build_normalized_index`), reutilizando
  `compute_annualized_volatility`/`compute_max_drawdown` sin modificarlos.

## Addendum (2027-01-01) — refinamiento final de Portfolio X-Ray

- **Exposición conjunta a activos correlacionados**: `find_concentrated_correlated_exposure`
  recorre la matriz completa y marca cada par con correlación `>= 0.70` Y peso
  combinado `>= 0.25` (ambos umbrales explícitos, no mágicos, pasados como
  parámetros con esos valores por defecto). Usa las ponderaciones reales del
  usuario, nunca solo el ranking de correlación — un par muy correlacionado pero
  con peso combinado bajo no se marca. Ordenado por peso combinado descendente.
  Cuando hay al menos un par marcado, pasa a ser el hallazgo principal del
  diagnóstico (más accionable que la brecha correlación completa vs. en caídas).

- **Contribución de riesgo vía matriz de covarianza**: `compute_monthly_return_volatility`
  calcula la desviación estándar de los retornos mensuales de cada activo
  (`None` si tiene menos de 2 observaciones). `compute_risk_contributions` arma
  la covarianza por par (`Cov(i,j) = corr(i,j) × σ(i) × σ(j)`), la varianza del
  portafolio (`Σ w_i·w_j·Cov(i,j)` sobre todos los pares con covarianza
  conocida) y el % de contribución de cada activo
  (`Σ_j w_i·w_j·Cov(i,j) / varianza_portafolio`). Devuelve `None` si la
  varianza resultante es `<= 0` (nunca un número de riesgo fabricado o
  negativo). Reporta `covered_pairs`/`total_pairs` para transparencia sobre
  cuánta de la matriz real se pudo usar — esto es lo que cumple el pedido de
  Diego de "no usar solo el promedio simple de correlación para calificar la
  diversificación" incorporando ponderaciones reales y riesgo agregado, sin
  inventar un índice de diversificación propio presentado como métrica
  validada.

- **Diagnóstico de diversificación — `limitations` siempre presente**:
  `build_diversification_diagnosis` ahora devuelve un cuarto campo constante
  (`_DIAGNOSIS_LIMITATIONS_TEXT`) recordando que es una lectura histórica, no
  una garantía futura. La evidencia (`evidence`) se enriquece con el % del
  principal contribuyente de riesgo cuando `risk_contributions` está
  disponible. La rama de 3 casos por brecha (correlación completa vs. en
  caídas) se mantiene exactamente igual cuando no hay exposición concentrada
  que reportar (compatibilidad hacia atrás verificada con test de regresión).

- **Explicaciones adaptativas de riesgo general**: `describe_volatility`,
  `describe_drawdown` y `describe_beta` generan un texto que se adapta a la
  magnitud real de cada indicador (p. ej. beta 1.36 → "tu portafolio ha
  mostrado una sensibilidad mayor... (~36% más). Esto no significa que
  siempre vaya a subir o bajar un 36% más — es una tendencia histórica, no
  una garantía."), nunca un texto genérico fijo. Expuestas como
  `volatility_explanation`/`drawdown_explanation`/`beta_explanation` dentro de
  `risk`, calculadas una sola vez en el backend y solo renderizadas en
  Web/Mobile.

- **Escala cromática divergente de la matriz (solo frontend)**: el mapa de
  colores de la matriz de correlación pasó de una rampa secuencial única
  (un solo tono para todo el rango -1..+1, que hacía ver igual de "oscuro" un
  valor muy negativo y uno moderadamente positivo) a una escala divergente real
  — rojo para negativos, verde para positivos, gris neutral exactamente en 0 —
  sin tocar ningún cálculo backend, solo la función de color en Web/Mobile.

- **Explorador de correlación en caídas (solo frontend)**: la lista ya no
  muestra todos los pares sin jerarquía. Se muestra primero el promedio, la
  cobertura (`computed_pairs`/`total_pairs`) y hasta 3 pares destacados (mayor
  positiva, más negativa, más cercana a cero — elegidos por max/min simple
  sobre los pares ya calculados, no es un cálculo financiero nuevo). El resto
  queda disponible en un panel "Explorar todas las correlaciones" con
  búsqueda por ticker, orden (mayor→menor / menor→mayor) y filtro
  (positiva/negativa/cercana a cero) — los filtros solo cambian qué se
  muestra, nunca eliminan pares del conjunto subyacente.
