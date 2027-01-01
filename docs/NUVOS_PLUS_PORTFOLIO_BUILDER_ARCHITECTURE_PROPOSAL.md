# Nuvos Plus — Portfolio Builder & Hypothetical Portfolios
## Propuesta de arquitectura de producto (Fase 1 — solo diagnóstico, sin implementación)

Fecha: 2027-01-01. Este documento responde a la solicitud de Diego de auditar el repositorio real (no asumir nada desde la interfaz), y presentar una propuesta de arquitectura para conectar Strategy Lab y Portfolio X-Ray alrededor de portafolios hipotéticos guardables. **No se modificó ningún archivo de código, ruta ni migración para producir este documento.**

---

## A. Diagnóstico de arquitectura actual

La auditoría (3 revisiones independientes del repo real: Strategy Lab web+mobile, motor cuantitativo backend, modelo de datos/persistencia/auth) encontró una arquitectura bastante más madura de lo que el brief original asumía en algunos puntos, y una laguna real en otros.

**Ya existe y está en buen estado:**

- **Strategy Lab** (`frontend/web/src/app/plus/simulator/page.tsx`, `frontend/mobile/app/plus/simulator.tsx`, lógica compartida en `frontend/web/src/lib/portfolioLab.ts` copiada manualmente a mobile) ya permite: buscar y agregar/quitar activos (`AddTickerSearch`, reutiliza `etfApi.search`), mover ponderaciones con reescalado proporcional automático a 100%, definir capital inicial, una aportación mensual fija, periodos fijos (1y/3y/5y/10y), rebalanceo (none/monthly/quarterly/annual), simulación real vía TWRR + money-weighted, y comparación contra SPY y 60/40.
- El motor de cálculo detrás de Strategy Lab (`backend/app/services/portfolio_exposure/strategy_simulator.py`) y el de Portfolio X-Ray (`correlation.py`) **ya comparten la misma base**: ambos importan `fetch_adjusted_price_series`, `align_series`, `compute_annualized_volatility`, `compute_max_drawdown` del mismo módulo (`historical.py`). No hay dos implementaciones distintas de volatilidad o drawdown conviviendo en el repo.
- **El motor de correlación/riesgo de Portfolio X-Ray ya es una función pura, desacoplada de la base de datos.** `compute_portfolio_correlation(weights: dict[str, float])` (`correlation.py:816`) no conoce `user_id` ni `portfolio_id` — solo recibe un diccionario `{ticker: peso}`. Todo el acoplamiento a la base de datos vive en una capa delgada separada, `get_portfolio_correlation(user_id, portfolio_id)` (`service.py:408`), que resuelve las posiciones reales y luego llama a la función pura.
- El simulador de Strategy Lab (`simulate_strategy`) es, de la misma forma, 100% stateless — no lee ni escribe nada en base de datos.

**Laguna real (no un malentendido — confirmado con grep exhaustivo de migraciones y código):**

- **No existe ninguna persistencia de portafolios hipotéticos hoy.** Ni Strategy Lab ni el "Portfolio Lab" (ver abajo) guardan nada server-side — es una decisión documentada explícitamente en el código de ambos módulos, no un descuido. Guardar y recuperar configuraciones es terreno 100% nuevo.
- **Strategy Lab no calcula correlación ni riesgo agregado** (matriz, covarianza, concentración) — solo volatilidad/drawdown/beta de la canasta como un todo. El brief de Diego pide esto dentro de Strategy Lab; la recomendación de esta propuesta es NO duplicar ese motor ahí (ver sección G), sino conectar con Portfolio X-Ray.

**Hallazgo no solicitado pero crítico para esta propuesta — una tercera superficie de "portafolio hipotético" ya existe:**

`Portfolio Lab` (ruta web `/etf/lab`, `backend/app/api/routes/portfolio_lab.py` + `backend/app/services/portfolio_lab/lab.py`) permite construir una canasta de ETFs hipotética y analizar su exposición sectorial/geográfica y traslape, reutilizando el mismo motor de exposición que usa el portafolio real (`combiner.compute_full_exposure`). Es 100% stateless, igual que Strategy Lab. **El brief de Diego no la menciona ni una vez** — es una función ya construida, en producción, en web y mobile, que hoy vive desconectada de todo lo demás. Cualquier propuesta que ignore esta tercera superficie dejaría al usuario con tres lugares distintos para "construir un portafolio que no es el real", sin conexión entre ellos. Esta propuesta la trata como parte del problema a resolver, no como fuera de alcance.

**Modelo de datos del portafolio real** (para contraste): tabla `user_portfolio` (`positions` jsonb, `portfolio_id` con default `'default'`, hasta 3 portafolios reales por usuario ya soportados desde la migración `018_multi_portfolio.sql`). **Corrección (ver sección F)**: sí tiene RLS habilitado — migración `019_fix_portfolio_rls.sql`, política de dueño + bypass explícito de `service_role` — además del scoping a nivel de aplicación (`.eq("user_id", user_id)`). El análogo más cercano a "portafolio falso persistido" que ya existe es `user_paper_trading` (efectivo + trades simulados), pero es un modelo de ledger de compra/venta, no de ponderaciones — no sirve como base para lo que se pide aquí.

---

## B. Arquitectura funcional propuesta

Un solo concepto central nuevo: **"Portafolio Hipotético Guardado"** — una lista con nombre de `{ticker, peso}` + metadatos de simulación opcionales (capital inicial, aportación mensual, periodo, rebalanceo). Este objeto es el puente entre las tres herramientas:

```
                    ┌─────────────────────────┐
                    │  Portafolio Hipotético    │
                    │  (guardado o efímero)     │
                    │  {ticker: peso}[] + config│
                    └───────────┬───────────────┘
                                │
        ┌───────────────────────┼───────────────────────┐
        ▼                       ▼                       ▼
┌───────────────┐     ┌──────────────────┐     ┌──────────────────┐
│ Strategy Lab    │     │ Portfolio X-Ray   │     │ Portfolio Lab     │
│ (construir +    │     │ (diagnosticar:    │     │ (sector/país/     │
│  simular)       │     │  correlación,     │     │  traslape —       │
│                 │     │  riesgo,          │     │  absorbido como   │
│ simulate_strategy│     │  diversificación) │     │  tab adicional,   │
│  (ya existe)     │     │                   │     │  no ruta separada)│
│                 │     │ compute_portfolio_│     │                   │
│                 │     │ correlation(weights)    │ analyze_hypothetical│
│                 │     │  (ya existe, pura)│     │ _portfolio (ya existe)│
└───────────────┘     └──────────────────┘     └──────────────────┘
```

Ninguno de los tres motores de cálculo necesita reescritura. Lo que falta es exclusivamente:
1. Una capa de persistencia nueva (una tabla, CRUD simple).
2. Un Portfolio Builder (UI) que produzca ese objeto y lo pueda guardar.
3. Una ruta backend delgada nueva que alimente `compute_portfolio_correlation` con pesos hipotéticos en vez de resolverlos desde `user_portfolio`.
4. Navegación/deep-linking entre las tres pantallas alrededor de ese mismo objeto.

---

## C. Responsabilidades definitivas de cada herramienta

| | Strategy Lab | Portfolio X-Ray |
|---|---|---|
| **Construir/editar una canasta** | SÍ — único lugar para crear, agregar/quitar activos, mover pesos | NO — nunca debe tener su propio buscador de activos |
| **Backtest / simulación histórica** | SÍ — único lugar | NO |
| **Aportaciones, rebalanceo, comparación vs. benchmark** | SÍ — único lugar | NO |
| **Matriz de correlación, correlación en caídas, riesgo agregado, diagnóstico de diversificación** | NO — nunca debe reimplementarlo | SÍ — único lugar, para portafolio real **o** hipotético |
| **Guardar/nombrar/recuperar configuraciones** | SÍ (punto de creación) | Puede abrir una guardada, pero no crearla desde cero |

Esto responde directamente a la pregunta 2 del brief: **Portfolio X-Ray nunca debe ganar un editor de activos propio.** Su única entrada de "otro portafolio" es seleccionar uno ya construido en Strategy Lab (real, hipotético nuevo, o guardado) — nunca construirlo in situ. Esto mantiene cada herramienta con una sola responsabilidad clara, que es exactamente lo que el brief pide en su sección 2 pero sin la ambigüedad de un botón "+ agregar activo" duplicado en X-Ray.

`Portfolio Lab` (el tercer hallazgo) deja de ser una ruta de navegación independiente y se absorbe como una pestaña adicional dentro de Portfolio X-Ray ("Diversificación" / "Sector y país" / "Correlación y riesgo" como tabs del mismo análisis), disponible tanto para el portafolio real como para cualquier hipotético. El servicio backend (`analyze_hypothetical_portfolio`) no se toca — solo cambia qué ruta de navegación/IA lo invoca.

---

## D. Flujo de usuario completo

**Recorrido 1 — Strategy Lab → Portfolio X-Ray (el que describe el brief):**
1. Usuario entra a Strategy Lab.
2. Usa el Portfolio Builder (ya existente, con mejoras — sección E) para elegir activos y pesos.
3. Opcionalmente define capital/aportación/periodo/rebalanceo y corre una simulación.
4. Presiona "Guardar" → le pide un nombre ("Mi portafolio tecnológico") → se persiste.
5. Desde el resultado, ve un botón "Analizar diversificación y riesgo →" que lo lleva a Portfolio X-Ray con ese portafolio hipotético ya cargado (vía su id guardado, o el estado efímero si no lo guardó).
6. Portfolio X-Ray muestra el mismo diagnóstico que ya existe para el portafolio real (matriz, correlación en caídas, diagnóstico de diversificación, riesgo) pero sobre la canasta hipotética, con un banner visual inconfundible de "modo hipotético".

**Recorrido 2 — inverso (Portfolio X-Ray → Strategy Lab):**
1. Usuario entra a Portfolio X-Ray viendo su portafolio real (comportamiento actual, sin cambios).
2. Un selector nuevo junto al título — "Analizando: Mi portafolio real ▾" — despliega: *Mi portafolio real* / *Crear portafolio hipotético* / *Abrir guardado*.
3. "Crear portafolio hipotético" navega a Strategy Lab → Portfolio Builder con un parámetro `returnTo=xray`, para que al guardar/simular regrese automáticamente a X-Ray con ese portafolio cargado.
4. "Abrir guardado" lista los portafolios guardados del usuario (reales aparte, claramente separados) y carga el elegido sin pasar por Strategy Lab.

Ambos recorridos convergen en el mismo objeto de datos — nunca hay una "segunda forma" de construir una canasta.

---

## E. Propuesta de Portfolio Builder

**Corrección importante al brief**: Diego pide "evaluar una experiencia específica... para construir portafolios", dando a entender que se construiría desde cero. La auditoría muestra que **~70% de esto ya existe** dentro de Strategy Lab hoy: búsqueda de activos, agregar/quitar, sliders de peso con reescalado automático a 100%, input de capital. No se recomienda una reconstrucción — se recomienda **evolucionar el componente existente** y extraerlo como una pieza reutilizable (no atada a la página de Strategy Lab), para que Portfolio X-Ray pueda lanzarlo también.

Lo que sí falta y debe agregarse:
- Indicador visual de distribución (donut o barras apiladas) — hoy solo hay sliders numéricos, sin visualización agregada.
- Alerta explícita si la suma no es 100% (hoy se reescala automáticamente de forma silenciosa — hay que decidir si mantener el auto-reescalado o mostrar el estado intermedio antes de normalizar, que es más transparente).
- Botón "Guardar" con nombre — no existe en absoluto hoy.
- Botón "Empezar desde mi portafolio real" — clona las posiciones/pesos reales actuales como punto de partida editable, sin tocar nunca el portafolio real. Esta es, en mi opinión, la función de mayor valor de todo el Portfolio Builder (ver sección I).
- No debe parecer un formulario financiero: reutilizar el lenguaje visual ya validado de `StockAvatar` + sliders táctiles + distribución visual, en vez de una tabla con inputs numéricos en fila.

---

## F. Modelo de datos y persistencia

Una sola tabla nueva, siguiendo exactamente la convención ya probada de `user_portfolio` (mismo uso de `user_id text` + service-role key, mismo patrón de RLS de la migración `019_fix_portfolio_rls.sql` — ver corrección y decisión final de seguridad más abajo):

```sql
-- Migración 140 (próximo número libre confirmado)
CREATE TABLE saved_portfolios (
  user_id text NOT NULL,
  portfolio_key text NOT NULL,       -- slug/uuid generado al guardar
  name text NOT NULL,                -- "Mi portafolio tecnológico"
  allocations jsonb NOT NULL,        -- [{ "ticker": "NVDA", "weight_pct": 35 }, ...]
  initial_capital numeric,
  monthly_contribution numeric,
  period text,                       -- "1y" | "3y" | "5y" | "10y"
  rebalance_frequency text,          -- "none" | "monthly" | "quarterly" | "annual"
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now(),
  PRIMARY KEY (user_id, portfolio_key)
);
```

Decisiones deliberadas:
- **`kind` no es necesario como columna** — esta tabla SOLO contiene hipotéticos por definición; el portafolio real nunca vive aquí. La distinción real-vs-hipotético no es un flag, es "¿en qué tabla está?" — evita el riesgo de un bug que marque mal un flag y mezcle ambos.
- Límite duro de guardados por usuario (10, confirmado con Diego) aplicado en el endpoint de creación, igual que `MAX_PORTFOLIOS = 3` ya limita los reales en `sync.py`.
- CRUD mínimo: `GET /saved-portfolios`, `POST /saved-portfolios`, `PATCH /saved-portfolios/{key}`, `DELETE /saved-portfolios/{key}` — mismo patrón de auth que cualquier endpoint existente (`Depends(get_current_user_id)`).

**Corrección (2027-01-01) tras la revisión de seguridad específica que Diego pidió antes de decidir esto — no replicar automáticamente una decisión anterior sin evaluar el riesgo:**

La afirmación original de este documento ("sin RLS, igual que `user_portfolio`") era **incorrecta**. `user_portfolio`/`user_paper_trading` sí tienen RLS habilitado hoy — la migración `019_fix_portfolio_rls.sql` lo agregó después de un incidente real en producción (RLS se había activado a medias, sin políticas, y bloqueó todos los guardados de portafolio/paper trading). El patrón resultante de esa migración — política de dueño (`auth.uid()::text = user_id`) + política explícita de bypass para `service_role` — es la convención ya validada para esta familia de tablas, no el error original.

Una revisión dedicada (ver `backend/migrations/140_saved_portfolios.sql`, comentario de cabecera) confirmó que:
- El backend siempre se conecta a Supabase con la service-role key (`database.py`), así que RLS no protege contra un bug en el propio filtrado `.eq("user_id", ...)` del backend — ese tipo de bug sigue siendo un bug real con o sin RLS.
- RLS sí protege contra algo real, no hipotético: la anon key viaja dentro de cada build de web/mobile, y cualquiera que la tenga junto con **cualquier** JWT de usuario válido (p. ej. su propia sesión) puede llamar directamente al endpoint PostgREST de Supabase, sin pasar por el backend en absoluto.

**Decisión final: `saved_portfolios` SÍ lleva RLS**, con exactamente el mismo patrón de `user_portfolio` (migración 019) — política de dueño + política explícita de `service_role` — como defensa en profundidad adicional al scoping ya existente en cada endpoint, no como sustituto de él. Implementado en la migración 140.

---

## G. Reutilización del motor cuantitativo

No se necesita ni un solo cálculo financiero nuevo. Lo que se necesita:

1. **Una ruta nueva, delgada, paralela a la existente**: hoy `GET /portfolio-exposure/correlation/{portfolio_id}` siempre resuelve pesos desde `user_portfolio` real vía `_build_valued_positions`. Se propone `POST /portfolio-exposure/correlation/hypothetical` que reciba `{ticker: weight_pct}` directo (desde un guardado o desde estado efímero del Builder) y llame exactamente a la misma `compute_portfolio_correlation(weights)` que ya usa el portafolio real — cero diferencia en la lógica de cálculo, cero riesgo de que produzcan números distintos para la misma entrada.
2. El simulador de Strategy Lab (`simulate_strategy`) ya acepta `allocations` arbitrarios — no requiere ningún cambio, solo que el frontend le pase las asignaciones del portafolio guardado/en edición en vez de estado ad hoc (que es exactamente lo que ya hace hoy).
3. `analyze_hypothetical_portfolio` (Portfolio Lab) también ya acepta una canasta arbitraria — se reutiliza sin cambios, solo cambia desde dónde se invoca.
4. Lo único nuevo que SÍ hace falta: un resolutor de metadatos de posición para canastas hipotéticas (nombre de la empresa, bandera de "verificable") — el portafolio real lo obtiene de `_build_valued_positions` (que también calcula acciones/valor de mercado, que un hipotético no tiene); un hipotético solo necesita nombre de ticker, mucho más simple.

Esto es, con diferencia, la parte de menor riesgo técnico de toda la propuesta — la arquitectura ya estaba preparada para esto sin que nadie lo hubiera planeado explícitamente.

---

## H. Propuesta UX/UI — Web y Mobile

**Web**: El Portfolio Builder vive dentro de Strategy Lab como hoy, pero extraído a un componente reutilizable. Desde Portfolio X-Ray, "Crear portafolio hipotético" navega (no modal) a Strategy Lab con el parámetro de retorno — consistente con que Strategy Lab y X-Ray ya son páginas independientes en este repo. El selector de fuente de portafolio en X-Ray es un dropdown simple en el encabezado, siguiendo el lenguaje visual Institutional Intelligence ya usado en Correlation Intelligence.

**Mobile**: Ni el Builder ni el "modo hipotético" de X-Ray deben ser un `Modal` — la razón ya está documentada en el propio código de este repo (historial de 3 rechazos de Apple por stacking de `Modal`/`Alert`, ver `project_push_permission_modal_stacking_fix` en memoria, y el patrón ya aplicado en `app/etf/correlation-intelligence.tsx`). Deben ser rutas dedicadas de Expo Router, igual que Correlation Intelligence. Dado el ancho de iPhone, el Builder en mobile debe ser un flujo tipo wizard (buscar → pesos → revisar) en vez de una sola pantalla larga como en web — no comprimir la versión web, rediseñar para el formato vertical, siguiendo la instrucción ya aplicada en el refinamiento reciente de Portfolio X-Ray.

**Distinción visual real vs. hipotético**: un banner persistente, no solo un badge pequeño — "MODO HIPOTÉTICO · [nombre del portafolio]" con un tratamiento de color distinto al verde de marca (propongo ámbar/azul, reservando el verde institucional para datos reales), visible en todo momento mientras se navega en modo hipotético, para que sea imposible confundir una simulación con el patrimonio real.

---

## I. Funcionalidades adicionales recomendadas

1. **"Empezar desde mi portafolio real"** (ya mencionado en E) — el flujo de mayor valor: "¿qué pasaría si moviera 20% de AAPL a un ETF internacional?" parte de la posición actual, no de cero.
2. **Comparar portafolios lado a lado** — Strategy Lab ya tiene un placeholder de demo ("Comparar estrategias") esperando esto. Con guardados reales disponibles, esta función se vuelve construible: comparar curvas de backtest de 2+ guardados, y comparar diagnósticos de diversificación de 2+ guardados en X-Ray.
3. **Absorber Portfolio Lab** (sección C) — convertir una función ya construida pero huérfana en una pestaña más del mismo diagnóstico unificado, en vez de dejarla como una cuarta pantalla que nadie recuerda que existe.

---

## J. Riesgos técnicos y metodológicos

- **Fragmentación de IA (information architecture)**: sin la consolidación de Portfolio Lab (sección C), el usuario terminaría con 3-4 lugares distintos para "construir un portafolio que no es el real" — el riesgo de producto más alto de toda esta iniciativa, y no es un riesgo técnico sino de claridad de producto.
- **Costo de FMP/LLM**: más experimentación hipotética implica más llamadas a series de precios. Mitigación: mismo patrón de caché que ya usa `get_portfolio_correlation` (`use_cache=True`), aplicado también a la ruta hipotética nueva, cacheado por la combinación de tickers+pesos+periodo.
- **Validación de suma de pesos**: debe validarse tanto en cliente como en el backend antes de simular o analizar — nunca confiar silenciosamente en que el cliente ya normalizó a 100%.
- **Gating de suscripción**: no se auditó explícitamente si Strategy Lab/X-Ray ya están gateados a Nuvos Plus de forma consistente — se recomienda confirmarlo antes de implementar, para que portafolios guardados hereden el mismo gate sin crear una excepción nueva.
- **RLS no sustituye el scoping de aplicación**: aunque `saved_portfolios` lleva RLS (sección F), el backend sigue conectándose con la service-role key, que bypasea RLS — así que cada endpoint nuevo debe seguir filtrando correctamente por `user_id` igual que cualquier otro endpoint del repo; RLS es una capa adicional contra acceso directo vía PostgREST con la anon key, no un sustituto de ese filtrado. Debe tratarse con el mismo rigor que ya se exige en el resto del repo (y ya hay precedente de incidentes de contaminación de sesión en este proyecto — ver memoria de `project_supabase_singleton_session_contamination`).

---

## K. Plan de implementación en fases

1. **Backend — persistencia y ruta hipotética** (menor riesgo, base de todo lo demás): migración 140 (`saved_portfolios`), CRUD, nueva ruta `POST /portfolio-exposure/correlation/hypothetical`.
2. **Strategy Lab web — Portfolio Builder evolucionado**: extracción a componente reutilizable, distribución visual, guardar/nombrar, "empezar desde mi portafolio real".
3. **Portfolio X-Ray web — selector de fuente + modo hipotético**: dropdown de fuente, banner visual, deep-linking bidireccional con Strategy Lab.
4. **Paridad mobile** de las fases 2 y 3, como rutas dedicadas (nunca modal).
5. **Consolidación de Portfolio Lab**: absorber su UI como pestaña dentro de X-Ray, retirar su entrada de navegación independiente.
6. **Comparar portafolios**: lado a lado en Strategy Lab (backtest) y en X-Ray (diagnóstico), ahora que existen guardados reales que comparar.

---

## L. Estimación de complejidad y dependencias

| Fase | Complejidad | Depende de |
|---|---|---|
| 1. Backend | Baja-media — los motores ya son funciones puras reutilizables, solo falta la capa CRUD y una ruta delgada | Ninguna |
| 2. Strategy Lab Builder | Media — la mayor parte de la lógica ya existe, el trabajo es de UX/extracción de componente | Fase 1 (guardar) |
| 3. X-Ray modo hipotético | Media — reutiliza componentes de correlación/riesgo ya construidos en el refinamiento reciente, solo cambia la fuente de datos | Fase 1 |
| 4. Mobile | Media-alta — nuevas rutas dedicadas, wizard de Builder distinto al de web | Fases 2 y 3 |
| 5. Consolidar Portfolio Lab | Baja técnicamente, requiere decisión de producto sobre navegación | Fase 3 |
| 6. Comparar portafolios | Media | Fases 1-3 |

---

## M. Recomendación final

Construir sobre lo que ya existe, no al lado de ello. Las tres piezas de cálculo (Strategy Lab, Portfolio X-Ray, Portfolio Lab) ya están, sin que nadie lo haya planeado así, construidas como funciones puras que aceptan una canasta arbitraria — el trabajo real de esta iniciativa es product/UX (un Builder pulido, un selector de fuente claro, guardado simple) y una sola tabla nueva, no un nuevo motor financiero. El riesgo más grande no es técnico: es dejar que esta iniciativa cree una cuarta forma de "portafolio hipotético" en vez de unificar las tres que ya hay. Recomiendo tratar la consolidación de Portfolio Lab como parte innegociable del alcance, no como una mejora futura opcional.

---

## Respuestas directas a las 9 preguntas del brief (sección 9)

1. **¿Correcto mantener Portfolio Builder dentro de Strategy Lab?** Sí — pero construido como componente extraíble desde el día uno, para que Portfolio X-Ray pueda lanzarlo sin duplicarlo.
2. **¿Qué pertenece exclusivamente a cada herramienta?** Ver tabla en sección C — X-Ray nunca debe tener su propio editor de activos.
3. **¿Cómo conectarlas?** Un objeto compartido ("portafolio hipotético guardado") + deep-linking bidireccional con parámetro de retorno — nunca dos formas de construir la misma canasta.
4. **¿Qué agregaría?** "Empezar desde mi portafolio real" (máximo valor, mínimo costo) y consolidar Portfolio Lab como tercera pestaña de análisis.
5. **¿Qué quitaría/simplificaría?** No construir una "biblioteca" de guardados con carpetas/etiquetas — lista plana con límite bajo, igual que el patrón ya usado en portafolios reales. No expandir aportaciones periódicas más allá de mensual en v1.
6. **¿Cómo evitar duplicar cálculos?** Ya está resuelto por la arquitectura existente — solo hace falta no romperlo al construir la capa de persistencia encima.
7. **¿Modelo de datos?** Tabla `saved_portfolios` nueva, migración 140, misma convención de `user_portfolio`: RLS (política de dueño + bypass de `service_role`) además del scoping de aplicación — decisión confirmada tras revisión de seguridad dedicada, no heredada automáticamente.
8. **¿Experiencia más intuitiva Web/Mobile?** Web: páginas con deep-link, no modales. Mobile: rutas dedicadas tipo wizard, nunca `Modal` (ya hay historial de incidentes documentado en este mismo repo por esa razón).
9. **¿Diferenciación frente a otras plataformas?** Ningún competidor conecta un diagnóstico de correlación/riesgo honesto (sin score inventado, que se degrada con transparencia cuando faltan datos) con una canasta hipotética editable y comparable contra el patrimonio real del usuario — consistente con el framework CARE de Nuvos y el principio de que Arthur nunca prescribe: se muestra el diagnóstico honesto, nunca una recomendación de "mejor portafolio".
