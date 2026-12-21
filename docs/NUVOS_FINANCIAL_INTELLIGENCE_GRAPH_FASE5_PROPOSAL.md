# Fase 5 — Financial Intelligence Graph: Propuesta de Diseño Estratégico y Arquitectónico

**Documento de diseño únicamente. No se ha implementado ningún código, migración, ni cambio de configuración como parte de este documento.** Producido mediante auditoría directa del repositorio (backend + frontend web/mobile) — cuatro investigaciones paralelas, cada hallazgo citado con archivo y línea. Ningún dato fue asumido: donde el código no permite confirmar algo (p. ej. si una migración se aplicó en Supabase remoto), se dice explícitamente que no se pudo confirmar.

---

## 1. Resumen ejecutivo

El Financial Intelligence Graph (Fases 1-4D) construyó, de verdad, una base sustancial: un motor de tesis versionado y en uso real, un Investment Graph Service ampliamente conectado, un pipeline de valuación de producción sólido, y — la pieza más relevante para esta propuesta — un **Contextual Retrieval Engine (Fase 4C) completo, probado y evaluado (Fase 4D, cerrada 2026-12-19) pero inactivo para todos los usuarios reales hoy**, por una simple falta de fila de configuración y UI de administración, no por un problema de calidad. Ese es el hallazgo más importante de esta auditoría: **la mayor palanca de valor disponible ahora mismo no requiere construir nada nuevo — requiere activar, con cuidado, algo que ya se construyó y ya se validó.**

Más allá de eso: el "Historial de Decisiones de Inversión" existe parcialmente pero depende de que el propio modelo decida voluntariamente registrar una tesis (`log_decision_thesis`), sin captura automática en el momento de cada transacción real. La "Inteligencia Proactiva" tiene exactamente un precedente bien hecho (`job_ai_insight_scan`) que vale la pena generalizar, en vez de inventar una arquitectura nueva. La "Inteligencia Conductual" tiene una tabla declarada pero nunca escrita (`fmg_behavioral_patterns`) y — más importante — un precedente YA RECHAZADO explícitamente por Diego (el panic-sell streak, retirado por ser "un contador sin insight real") cuyo reemplazo exitoso (el score de Paciencia en `investor_progress_service.py`, siempre narrado, nunca un número desnudo) es el patrón correcto a replicar, no a reinventar. La "Inteligencia Cross-Asset" tiene un techo de datos real y documentado en el propio código (no hay endpoint de holdings de ETF en el plan actual de FMP) — no es una decisión de arquitectura pendiente, es una dependencia externa bloqueada.

**Recomendación central:** la primera subfase de mayor valor estratégico es **validar y activar Contextual Retrieval en producción** (Fase 5.1), no construir un pilar nuevo. Es la única acción de esta lista que convierte trabajo ya terminado en valor real para el usuario, con el menor riesgo arquitectónico de las cinco opciones.

---

## 2. Estado real del MOAT hasta Fase 4D

| Fase | Qué se cerró | Estado hoy |
|---|---|---|
| Fase 1-2 | Núcleo del grafo: tesis versionadas, Investment Graph Service, eventos | **Vivo y ampliamente usado** — el sistema más conectado de todo el backend |
| Fase 3 / 3C | Thesis vs. Reality, UI "Tus tesis" | **Vivo pero parcialmente aislado** — sólo alcanzable por una ruta directa de frontend o por Contextual Retrieval (que está apagado) |
| Fase 4A/4B | Contextual Retrieval Engine, aislado y probado en sandbox | **Completo** |
| Fase 4C | Integración de Contextual Retrieval en el flujo real de Arthur (`chat.py`) | **Código vivo en los dos paths de envío de chat — pero detrás de un feature flag que falla cerrado sin fila sembrada ni UI de admin: apagado para el 100% de usuarios reales hoy** |
| Fase 4D | Evaluación de calidad de Contextual Retrieval | **Cerrada 2026-12-19** — Grupo A (relevancia personal) pasó con margen amplio (+6.00 vs. umbral +2); un bug de producto preexistente (no del motor) encontrado y corregido durante la evaluación |

Esto no es un historial de fases a medio terminar — es, casi en su totalidad, trabajo completo y validado que simplemente nunca se encendió para el usuario real.

---

## 3. Arquitectura existente (evidencia por sistema)

### 3.1 Núcleo del grafo — vivo, sin duplicación real

- **Tesis** (`app/services/research/thesis_engine.py`, tabla `research_theses` + `thesis_drift_state`): implementado, enrutado (`research_engine.py`: `/thesis/draft`, `/thesis/fork`, `/thesis/mine`, `/theses/mine`, `/thesis/history`, `/thesis/review`), consumido por `thesis_tracker.py`, `memo_engine.py`, `thesis_vs_reality_service.py`, `contextual_retrieval_service.py`. Reemplazó, por decisión deliberada, al antiguo "Investment Journal" de texto libre (migración 039, tabla `investment_theses`, retirada en el commit `b9bc0110`) — **"Tus tesis" (`frontend/web/src/app/journal/page.tsx`) es estructurado y versionado, no un diario de texto libre.**
- **Vault / vault_links** (`vault_links_service.py`, tabla `vault_links`, migración 133): real, enrutado, pero su único consumidor fuera de su propio CRUD es `contextual_retrieval_service.py` — que está apagado. Es una característica viva de frontend sin ningún lazo hacia Arthur hoy, salvo a través del motor dormido.
- **Investment Graph Service** (`investment_graph_service.py`, tabla `investment_graph_events`, migración 042): **el sistema más ampliamente conectado de todo el repositorio** — escrito desde `chat.py` en cada turno real, leído por `library.py`, `wrapped.py`, `screener.py`, `watchlist.py`, `monthly_report_service.py`, `investor_progress_service.py`, `research/timeline_engine.py`, `contextual_retrieval_service.py`. Esta es la columna vertebral real del grafo hoy.
- **Pipeline de valuación** — confirmado que NO hay duplicación: `financial_engine.py` (matemática), `company_valuation_service.py` (orquestación/caché/persistencia), `company_diagnostic_service.py` (envoltorio de diagnóstico, **confirmado como el path que `ai_service.py` importa directamente** — es el que Arthur usa). Tres capas de un mismo pipeline, no tres motores compitiendo.
- **Thesis vs. Reality** (`thesis_vs_reality_service.py`): implementado, con una ruta propia real (`GET /company/{ticker}/thesis-vs-reality`), pero su único otro consumidor es, de nuevo, Contextual Retrieval. Arthur no lo ve en el chat salvo con el flag encendido.
- **Migración 134**: añade una sola columna aditiva (`llm_usage_log.retrieval_meta JSONB`, nullable) — no crea tablas nuevas. El comentario de cabecera de la migración dice explícitamente que nunca se aplicó desde este entorno contra Supabase remoto; el código no depende de que la columna exista de forma incondicional, así que su falta no rompería nada hoy — pero **no se puede confirmar desde el código si ya se aplicó en producción.**
- **Migración 132 / `library.py`**: `library_items` es el almacén genérico de "elementos guardados" (notas, tesis, earnings, uploads, bookmarks) sobre el que `vault_links` se apoya vía FK — no es un duplicado de tesis ni de vault_links, es la capa base de ambos.

### 3.2 Contextual Retrieval — construido, probado, apagado

`contextual_retrieval_service.gather_context` reúne 7 categorías (thesis_vigente, historial_versiones, notas_guardadas, vault_relaciones, actividad_reciente, valuacion_cambio, riesgos_cambio) y está invocado en **ambos** paths reales de envío de chat (`chat.py`, líneas confirmadas por los dos equipos de auditoría). El guardado del flag en `app/core/feature_flags.py` **falla cerrado** cuando no hay fila en `system_settings` — y ninguna migración siembra esa fila por defecto. No existe ruta de administración para activarlo; el único mecanismo documentado es un toggle manual/local. **Resultado: código en producción, inactivo para el 100% de usuarios reales**, pese a que la Fase 4D ya demostró, con evidencia real (no sólo mocks), que mejora sustancialmente la relevancia de las respuestas de Arthur cuando el usuario tiene contexto personal relevante (Grupo A, +6.00).

### 3.3 Arthur / construcción de contexto — snapshot, no historia

`chat_stream` ensambla 5 bloques: estático cacheado (prompt base + perfil + módulos situacionales), `deep_context` (portafolio, últimas 20 `investment_decisions`, watchlist, últimas 4 `weekly_reflections`, acciones pendientes, últimos 8 votos de Pregunta del Día), `live_market_context` (cotizaciones, sin caché), `contextual_context` (Contextual Retrieval, apagado), y Decision Context/"Portfolio Truth" (`decision_engine.py`, **recomputado en cada request, nunca persistido** — y su propio parámetro `recent_decisions` está confirmado como código muerto: se acepta pero nunca se usa en el cuerpo de la función, y `chat.py` nunca lo pasa).

El historial de conversación cruzada entre sesiones existe sólo como **una ventana dura de los últimos 10 mensajes de `chat_history`**, sin ningún tipo de recuperación semántica — cualquier cosa anterior a esos 10 mensajes es invisible para Arthur, sin importar su importancia.

`research_engine.py` y `portfolio_exposure.py` — confirmado, ninguno de los dos está conectado a `chat_stream` de ninguna forma. Son endpoints ricos, reales, pero completamente aislados de Arthur.

### 3.4 Historial de decisiones — existe, pero es voluntario y disperso

`investment_decisions` (ticker, acción, trigger, notas, tesis JSON) se escribe **sólo cuando el modelo decide llamar a `log_decision_thesis`** — no hay captura automática al confirmar una transacción real (`confirm_pending_financial_action` no vincula ni exige una tesis). El resultado: la mayoría de transacciones confirmadas no tienen ninguna tesis asociada. El "por qué" de una decisión vive, en la práctica, sólo cuando el usuario (o Arthur, espontáneamente) decide registrarlo aparte.

### 3.5 Portafolio, ETF Intelligence y patrimonio — sin modelo de riqueza unificado

- Fuente de verdad del portafolio: tabla `user_portfolio`, motor de exposición compartido `portfolio_exposure/combiner.py` (reutilizado por "Mi portafolio" y "Antes de invertir" — confirmado, no duplicado).
- **"Portfolio Lab"**: trabaja sobre canastas hipotéticas de ETFs tecleadas por el usuario, nunca el portafolio real; nivel sector/país únicamente — el propio código documenta explícitamente que no hay endpoint de holdings de FMP disponible en el plan actual, así que no puede ver exposición a empresas individuales dentro de un ETF.
- **"Total Ownership"**: a pesar del nombre, es un simulador de costos/comisiones compuestas a 1/5/10/20/30 años — no calcula ninguna exposición real.
- `combiner.py` SÍ mezcla acciones directas + ETFs a nivel de sector/país (la pieza cross-asset más real que existe), pero por diseño documentado no puede inferir holdings individuales de un ETF — el mismo techo de datos que Portfolio Lab.
- **No existe un modelo de "riqueza" más allá del portafolio + efectivo.** `net_worth_usd` es un único número auto-declarado, nunca reconciliado contra el valor real de portafolio+efectivo calculado en otros lugares. No hay tabla de asignación de activos ni serie histórica de patrimonio neto.
- **Meta financiera**: existen DOS mecanismos en paralelo sin reconciliar — la tabla `user_financial_goals` (poco usada por la UI real) y el campo de onboarding `investment_goal_amount` (el que la tarjeta de meta realmente usa en producción). El progreso de la meta SÍ se calcula contra el valor real de portafolio+efectivo (eso está bien), pero el objetivo mismo viene de una fuente distinta a la tabla "oficial".
- Perfil financiero del usuario (`country`, `initial_capital`, `broker`, `net_worth_usd`, `risk_tolerance`): confirmado que SÍ se inyecta en el contexto de Arthur en cada conversación y es editable por Arthur vía tool calls — no es sólo una pantalla de configuración.

### 3.6 Señales conductuales y proactivas — un patrón bueno, una tabla muerta, cero coordinador

- **Panic-sell streak**: retirado deliberadamente (commit `1e75d602`, mensaje verbatim: *"a bare day-count without a real insight attached doesn't add value for this product — cutting it entirely"*). Cero rastro queda en el código actual.
- **El reemplazo que SÍ funciona**: `investment_decisions.trigger` (fomo/panic/manual/...) alimenta `investor_progress_service.py` (score de "Paciencia", detección de `held_through_drawdown`) y `ai_service.py` narra explícitamente el patrón ("vendió por PÁNICO N veces → perfil real más conservador de lo declarado") — **nunca un contador desnudo.** Este es el patrón de diseño correcto a replicar para cualquier nueva señal conductual.
- `fmg_behavioral_patterns` (migración 023): tabla declarada, **confirmado que CERO servicio escribe en ella jamás** — schema muerto, no funcionalidad a medio construir.
- **Notification Coordinator**: confirmado que no existe ningún código (`grep` vacío) — sigue exactamente parked, tal como indica la memoria del 2026-12-05.
- `worker.py` tiene ~25 jobs de push, la mayoría genéricos y sin ningún lazo con el razonamiento personal del usuario — **excepto `job_ai_insight_scan`**: Premium-only, gateado por calidad vía Haiku, tope de 2/mes/usuario, usa `investment_graph_service.get_then_now` para detectar reversión real de tesis o concentración >=40%. **Este es el único ejemplo de proactividad genuinamente anclada en el razonamiento guardado del usuario** — el template a extender, no a reinventar.
- Morning Brief: fuertemente personalizado con datos reales de mercado/portafolio, pero confirmado que nunca referencia tesis, decisiones ni reflexiones — una desconexión clara y fácil de cerrar.

---

## 4. Diagrama del estado actual

```
                         ┌─────────────────────────────────────────┐
                         │              USUARIO                     │
                         └───────────────┬───────────────────────────┘
                                         │
                      ┌──────────────────┼──────────────────────┐
                      │                  │                      │
              ┌───────▼───────┐  ┌───────▼────────┐    ┌────────▼────────┐
              │  chat.py       │  │ research_engine │    │ portfolio_      │
              │  (Arthur)      │  │ .py (tesis,      │    │ exposure.py /   │
              │                │  │  thesis-vs-      │    │ portfolio_lab.py│
              │                │  │  reality)        │    │ / etf_total_    │
              │                │  │                  │    │ ownership.py    │
              └───────┬────────┘  └────────┬─────────┘    └────────┬────────┘
                      │                     │                       │
        ┌─────────────┼─────────────┐       │ AISLADO: sin lazo     │ AISLADO: sin lazo
        │             │             │       │ hacia chat_stream     │ hacia chat_stream
┌───────▼──┐  ┌───────▼────┐ ┌──────▼────┐  │                       │
│ deep_    │  │ decision_  │ │contextual_ │  │                       │
│ context  │  │ engine.py  │ │retrieval_  │◄─┘ (único otro consumidor
│(snapshot,│  │(snapshot,  │ │service.py  │     de thesis_vs_reality
│ últimos  │  │ SIN        │ │            │     y vault_links)
│ 20/4/8)  │  │ historial) │ │ 🔴 APAGADO │
└────┬─────┘  └────────────┘ │(flag falla │
     │                        │ cerrado,   │
     │                        │ sin fila   │
     │                        │ sembrada)  │
     ▼                        └────────────┘
┌──────────────────────────────────────────────┐
│ investment_graph_events  (EL backbone real —  │
│ escrito en cada turno, leído por ~9 servicios)│
└──────────────────────────────────────────────┘

┌──────────────────────┐   ┌───────────────────────┐   ┌──────────────────────┐
│ user_portfolio +      │   │ cash_holdings          │   │ net_worth_usd         │
│ combiner.py            │   │ (store compartido)     │   │ (número plano,        │
│ (sector/país, NO       │   │                        │   │ nunca reconciliado)   │
│ look-through por       │   └───────────┬────────────┘   └───────────┬──────────┘
│ empresa — techo de     │               │                            │
│ datos FMP)             │               └──────────┬─────────────────┘
└────────────────────────┘                          ▼
                                    "patrimonio" = suma visual en una página,
                                    NO un modelo de riqueza unificado

┌──────────────────────────┐        ┌──────────────────────────┐
│ investor_progress_service │        │ job_ai_insight_scan       │
│ (Paciencia, siempre       │        │ (único push anclado a     │
│ narrado — patrón correcto)│        │ get_then_now — template)  │
└────────────────────────────┘        └──────────────────────────┘
          fmg_behavioral_patterns = tabla declarada, 0 escrituras
          Notification Coordinator = 0 código (parked)
```

---

## 5. Gaps y oportunidades (síntesis)

| Gap | Severidad | Tipo de solución |
|---|---|---|
| Contextual Retrieval construido y validado pero apagado para todos | **Crítico, de activación, no de construcción** | Operacional + validación pendiente, casi cero código nuevo |
| Captura de tesis en transacciones es voluntaria, no automática | Alto | Enganchar `log_decision_thesis` al flujo de confirmación |
| `decision_engine.py` no tiene historia — `recent_decisions` es código muerto | Medio | Pequeño: usar lo que ya se pasa, o quitar el parámetro muerto |
| `research_engine.py` / `portfolio_exposure.py` aislados de Arthur | Medio-alto | Conectar selectivamente, no reconstruir |
| 3 fuentes de "cuánto tiene el usuario" sin reconciliar | Medio | Consolidación de datos, no arquitectura nueva |
| 2 mecanismos de meta financiera en paralelo | Bajo-medio | Consolidación |
| `fmg_behavioral_patterns` declarada, nunca escrita | Bajo (no hay deuda técnica real, sólo oportunidad) | Generalizar el patrón ya validado de `investor_progress_service` |
| Sin coordinador de notificaciones (confirmado parked) | Bajo por ahora | Ya evaluado y pausado deliberadamente — no reabrir sin que Diego lo pida |
| Exposición cross-asset a nivel de empresa individual (NVDA directa + vía ETF) | Bloqueado | **Dependencia externa de datos (FMP holdings), no arquitectura** |

---

## 6. Diseño conceptual de los cinco pilares

### A. Unified Financial Profile
No requiere una tabla nueva de "perfil unificado" — requiere **reconciliar** lo que ya existe: `user_portfolio`+`combiner.py` (posición real), `cash_holdings` (efectivo), `net_worth_usd` (declarado), y las dos fuentes de meta financiera. La fuente de verdad para "cuánto tiene" debe ser siempre lo computado (portafolio + efectivo), nunca el número auto-declarado; `net_worth_usd` debería degradarse a un campo informativo opcional, no a una fuente de verdad paralela. Riesgo de sobre-ingeniería: alto si se construye una tabla "Profile" nueva que termine siendo una cuarta fuente de verdad — evitar eso explícitamente.

### B. Investment Decision History
Ya existe el esqueleto correcto: `investment_decisions` + tesis versionadas (`research_theses`/`thesis_drift_state`) + `investment_graph_events`. El gap no es de modelo de datos, es de **captura**: cuando el usuario confirma una compra/venta real, Arthur debería, en el mismo turno, invitar (no forzar) a registrar la tesis — y el sistema debería poder mostrar, más adelante, "qué pensabas cuando compraste esto" de forma estructurada, no como una búsqueda manual en el historial de chat. Esto se superpone directamente con activar Contextual Retrieval (que ya expone `historial_versiones` y `valuacion_cambio`/`riesgos_cambio`) — gran parte de este pilar YA ESTÁ CONSTRUIDO detrás del flag apagado.

### C. Behavioral Intelligence
El criterio no negociable, dado el rechazo explícito del panic-sell streak: **ningún patrón se expone sin una narrativa verificable adjunta** — nunca un contador aislado. El patrón de `investor_progress_service.py` (Paciencia, siempre con explicación) es la plantilla. Extender con cuidado: p. ej. "contradicción entre el trigger de una decisión y la tesis vigente registrada" (dato verificable, ya se tienen ambos), nunca "personalidad del inversionista" ni inferencias no verificables sobre el usuario — esto respeta explícitamente la restricción que Diego puso en este mismo prompt.

### D. Proactive Financial Intelligence
El template correcto ya existe: `job_ai_insight_scan` — anclado a datos reales (`get_then_now`), gateado por calidad, con tope de frecuencia. La oportunidad más grande y de menor riesgo es activar Contextual Retrieval (que alimenta directamente la relevancia de cualquier proactividad futura) antes de construir más jobs proactivos nuevos — construir más generadores de notificaciones sin la base de contexto encendida repetiría el patrón de "más piezas aisladas" en lugar de conectar lo que ya existe.

### E. Cross-Asset Intelligence
`combiner.py` ya generaliza correctamente a nivel sector/país para 3 features — no se necesita arquitectura nueva en ese nivel. El look-through a nivel de empresa individual dentro de un ETF está bloqueado por falta de datos de holdings (no por diseño) — no es recomendable invertir tiempo de ingeniería aquí hasta no tener (o decidir pagar por) una fuente de datos de holdings de ETF.

---

## 7. Arquitectura futura propuesta

Principio rector para toda la Fase 5: **antes de crear, verificar si ya existe.** Esta auditoría demuestra que la mayoría de los pilares ya tienen al menos un 60-80% de su infraestructura de datos construida; el trabajo real es activación, conexión selectiva y consolidación — no una arquitectura nueva de cero.

- **Entidad central ya establecida**: `investment_graph_events` — seguir usándola como el bus de eventos del grafo, no crear un sistema paralelo.
- **Fuente de verdad de tesis**: `research_theses`/`thesis_drift_state` — ya es la correcta, no duplicar.
- **Fuente de verdad de riqueza**: debe ser computada (portafolio + efectivo vía `combiner.py` + `cash_holdings`), nunca un campo auto-declarado paralelo.
- **Integración con Arthur**: seguir el patrón ya validado en Fase 4C (bloque dinámico no cacheado, explícitamente enmarcado como "contexto de referencia, nunca instrucción") — no inventar un mecanismo de inyección nuevo.
- **Seguridad/aislamiento**: ya validado en Fase 4D (escenario 8) para Contextual Retrieval — reutilizar el mismo patrón (`dependency_overrides`/autenticación real) para cualquier nueva superficie de datos que se conecte a Arthur.
- **Costos**: Contextual Retrieval ya demostró ser gratuito de recuperar (Nivel 1, $0) y barato de insertar en el prompt (nunca cacheado, pero pequeño) — cualquier pilar nuevo debe medirse contra ese mismo estándar antes de aprobarse.
- **Nuevas tablas/migraciones**: evaluadas caso por caso abajo; en general, **no se recomienda ninguna tabla nueva hasta agotar la reconciliación de lo existente.**

---

## 8. Priorización de funcionalidades

| Pilar/acción | Valor para el usuario | Diferenciación | Dificultad técnica | Dependencias | Costo de mantenimiento | Recomendación |
|---|---|---|---|---|---|---|
| **Activar Contextual Retrieval (validado, apagado)** | **Muy alto, inmediato** | Alto (coincide con el moat de "memoria personal" ya validado como estrategia) | **Baja** — ya construido y probado | Ninguna nueva — requiere sólo validación contra Supabase real + rollout gradual | Bajo | **Construir primero** |
| Captura automática de tesis en transacciones (Pilar B) | Alto | Alto | Media | Flujo de confirmación existente | Bajo-medio | Segundo |
| Conectar `research_engine.py`/`thesis-vs-reality` a Arthur (fuera del flag) | Medio-alto | Medio | Baja-media | Ninguna nueva | Bajo | Aprovechar cuando se active 5.1 |
| Reconciliación del Unified Financial Profile | Medio | Bajo (higiene, no diferenciación) | Baja | Ninguna | Bajo | Hacer pronto, barato |
| Behavioral Intelligence v1 (patrón narrado, no contador) | Medio | Medio-alto si se hace bien | Media | `investor_progress_service` ya existe como base | Medio (riesgo de repetir el error del streak si se apresura) | Tercero, con cuidado |
| Extender `job_ai_insight_scan` a más eventos | Medio | Medio | Media | Depende de 5.1 estando activo para tener contexto rico | Medio | Cuarto |
| Cross-asset look-through a nivel de empresa | Bajo-medio hoy (bloqueado) | Alto si se resuelve | Alta, bloqueada por datos externos | **Fuente de datos de holdings que no existe hoy** | Alto si se fuerza sin datos | **Posponer indefinidamente — no construir** |

**Qué no vale la pena construir ahora**: cualquier infraestructura nueva de "perfil unificado" como tabla propia (duplicaría fuentes de verdad existentes); cualquier Notification Coordinator (ya evaluado y pausado deliberadamente); cualquier exposición cross-asset a nivel de empresa individual (bloqueada por datos, no por diseño).

---

## 9. Roadmap por subfases

### Fase 5.1 — Validación y activación controlada de Contextual Retrieval
- **Objetivo**: convertir un sistema ya construido y evaluado en valor real para usuarios, con el mínimo riesgo posible.
- **Problema que resuelve**: Fase 4C/4D construyeron y validaron el motor; hoy está 100% apagado para usuarios reales por falta de una fila de configuración y una ruta de administración.
- **Funcionalidades**: (a) sembrar una fila de flag por defecto (apagada) en `system_settings` vía una migración aditiva explícita; (b) construir una ruta de administración mínima para gestionar la allowlist (hoy sólo existe un toggle manual/local); (c) validar el motor contra Supabase Local real (nunca hecho — Niveles 1/2 de Fase 4D corrieron contra mocks); (d) rollout gradual vía allowlist, empezando con un grupo reducido (p. ej. el propio Diego + un puñado de usuarios Premium).
- **Arquitectura**: ninguna nueva — reutiliza `contextual_retrieval_service.py`, `feature_flags.py`, los 2 call sites ya existentes en `chat.py`.
- **Archivos/servicios probablemente modificados**: `app/core/feature_flags.py` (ruta de admin), una nueva migración de seed (aditiva, sin tocar producción sin autorización separada), posiblemente un endpoint admin nuevo en `app/api/routes/`.
- **Dependencias**: acceso a Supabase Local real para la validación (actualmente bloqueado por Docker — requiere resolución previa o autorización explícita de otro método).
- **Migraciones**: una migración de seed aditiva (fila de flag por defecto, apagada).
- **Riesgos**: el mayor riesgo es activar sin validar contra una base de datos real primero — Fase 4D fue explícita en que nunca probó contra Supabase real. Mitigación: ninguna activación para usuarios reales hasta pasar esa validación.
- **Pruebas requeridas**: toda la suite de Fase 4D re-ejecutada contra Supabase Local real (no mocks); pruebas de la nueva ruta de administración; verificación de que el fail-closed del flag se mantiene intacto.
- **Criterios de aceptación**: el motor funciona idénticamente contra una base de datos real que contra mocks; la ruta de administración permite gestionar la allowlist sin tocar la base de datos a mano; ningún usuario fuera de la allowlist ve el bloque de contexto.
- **Qué demuestra que está terminada**: un grupo piloto reducido y explícitamente autorizado por Diego ve respuestas de Arthur con contexto personal real, con métricas de calidad consistentes con los resultados de Fase 4D.

### Fase 5.2 — Captura automática de tesis en el flujo de confirmación de transacciones
- **Objetivo**: cerrar la brecha entre "el usuario hizo una transacción real" y "existe un registro estructurado del porqué."
- **Problema que resuelve**: hoy, `log_decision_thesis` es voluntario y la mayoría de transacciones confirmadas no tienen tesis asociada.
- **Funcionalidades**: cuando `confirm_pending_financial_action` se ejecuta con éxito, invitar explícitamente (nunca forzar) a registrar una tesis en el mismo turno; exponer el historial de decisiones de forma consultable (por ticker, por fecha), no sólo como las últimas 20 en una ventana fija.
- **Arquitectura**: extensión del flujo existente en `ai_service.py`/`chat.py`; posible endpoint nuevo para consulta estructurada de `investment_decisions`.
- **Archivos/servicios probablemente modificados**: `ai_service.py` (prompt del flujo post-confirmación), posible nuevo endpoint de consulta en `research_engine.py` o uno dedicado.
- **Dependencias**: ninguna nueva — depende de infraestructura ya existente.
- **Migraciones**: ninguna necesaria si se reutiliza `investment_decisions` tal cual.
- **Riesgos**: no convertir la invitación en fricción obligatoria (el usuario debe poder decir que no sin penalización).
- **Pruebas**: deterministas — verificar que la invitación aparece sólo tras una confirmación real exitosa, nunca tras una propuesta o un fallo.
- **Criterios de aceptación**: la tasa de transacciones con tesis asociada aumenta medible y voluntariamente, sin quejas de fricción.
- **Qué demuestra que está terminada**: Arthur puede responder "qué pensabas cuando compraste X" con una tesis real registrada en el mismo turno de la mayoría de transacciones nuevas.

### Fase 5.3 — Reconciliación del Unified Financial Profile
- **Objetivo**: eliminar las fuentes de verdad paralelas sobre cuánto tiene el usuario y cuál es su meta.
- **Problema que resuelve**: 3 fuentes de "cuánto tiene" y 2 mecanismos de meta financiera sin reconciliar.
- **Funcionalidades**: establecer portafolio+efectivo computado como única fuente de verdad de "cuánto tiene"; degradar `net_worth_usd` a campo informativo; consolidar `user_financial_goals` y `investment_goal_amount` en un solo mecanismo.
- **Archivos/servicios probablemente modificados**: `profile_financial.py`, `portfolio/page.tsx` (frontend), `GoalCard.tsx`.
- **Migraciones**: posible migración de datos (no de esquema) para migrar metas existentes a un único mecanismo — requeriría su propia autorización explícita antes de tocar datos de producción.
- **Riesgos**: migrar datos de usuarios reales sin pérdida — requiere su propio diseño cuidadoso y autorización separada.
- **Pruebas**: verificar que el cálculo de progreso de meta no cambia para usuarios existentes tras la consolidación.
- **Criterios de aceptación**: una sola fuente de verdad por tipo de dato, documentada.
- **Qué demuestra que está terminada**: no hay dos pantallas o servicios que puedan mostrar números distintos para "cuánto tienes" o "cuál es tu meta."

### Fase 5.4 — Behavioral Intelligence v1 (patrones narrados, nunca contadores)
- **Objetivo**: generalizar con cuidado el patrón ya validado de `investor_progress_service.py`.
- **Problema que resuelve**: `fmg_behavioral_patterns` existe pero nunca se usa; no hay forma estructurada de detectar, p. ej., una contradicción entre el trigger de una decisión y la tesis vigente.
- **Funcionalidades**: 2-3 patrones concretos y verificables (no inferencias de personalidad), siempre con narrativa y evidencia citable adjunta.
- **Restricción explícita**: ningún patrón se muestra sin texto explicativo verificable — replicar exactamente el estándar que evitó el error del panic-sell streak.
- **Dependencias**: Fase 5.2 (más datos de decisión estructurados fortalece la base de detección).
- **Migraciones**: ninguna nueva necesaria — `fmg_behavioral_patterns` ya existe, sólo necesita su primer escritor real.
- **Riesgos**: el riesgo central es repetir el error ya cometido una vez — mitigado por revisión explícita de cada patrón antes de lanzarlo contra este mismo criterio.
- **Pruebas**: deterministas por patrón, con casos reales y sintéticos.
- **Criterios de aceptación**: cada patrón mostrado al usuario cita datos verificables específicos, nunca un conteo aislado.
- **Qué demuestra que está terminada**: Diego revisa cada patrón propuesto y confirma que ninguno repite el patrón rechazado del streak.

### Fase 5.5 — Extensión de Proactive Intelligence (sólo tras 5.1-5.3)
- **Objetivo**: extender el patrón de `job_ai_insight_scan` a más tipos de evento, ahora con Contextual Retrieval activo alimentando contexto más rico.
- Depende explícitamente de 5.1 (contexto activo), 5.2 (más decisiones con tesis real), y opcionalmente 5.4.
- Detalle completo de esta subfase se diseñaría en su propio documento una vez 5.1-5.3 estén cerradas — proponerla en detalle ahora sería prematuro.

### (No programada) Cross-Asset look-through a nivel de empresa
Bloqueada por falta de una fuente de datos de holdings de ETF. No se recomienda asignar ninguna subfase hasta que esa dependencia externa se resuelva o se decida explícitamente pagar por ella.

---

## 10. Riesgos técnicos y operativos

- **El riesgo más alto de toda la Fase 5 es activar Contextual Retrieval sin validación real contra Supabase** — Fase 4D fue honesta en que nunca lo hizo. Fase 5.1 debe tratar esto como bloqueante, no como un detalle menor.
- Migrar datos de metas financieras de usuarios reales (Fase 5.3) conlleva riesgo de pérdida de datos si no se diseña con cuidado — requiere su propia autorización separada antes de tocar cualquier dato de producción.
- Repetir el error conceptual del panic-sell streak en Behavioral Intelligence (Fase 5.4) es un riesgo de producto, no técnico — mitigado explícitamente por el criterio de "siempre narrado, nunca un contador."
- Ninguna de estas subfases requiere Docker, llamadas pagadas masivas, ni acceso a producción sin autorización explícita y separada en cada paso — consistente con el patrón de trabajo ya establecido en fases anteriores.

## 11. Validaciones pendientes

- Confirmar si la migración 134 ya se aplicó en Supabase remoto (no se pudo confirmar desde el código).
- Validar Contextual Retrieval contra Supabase Local real (nunca hecho).
- Validar rendimiento real (no bajo mocks) antes de cualquier rollout amplio.
- Confirmar con Diego el alcance exacto de la allowlist piloto antes de activar nada para usuarios reales.

## 12. Recomendación final

**La primera subfase que generaría el mayor valor estratégico para Nuvos es la Fase 5.1 — validar y activar Contextual Retrieval.**

Por qué: es la única acción de todo este documento que convierte trabajo ya terminado, ya evaluado con evidencia real (Fase 4D, Grupo A +6.00), en valor inmediato para el usuario — sin requerir ninguna arquitectura nueva, ninguna tabla nueva, y con el menor riesgo de las cinco opciones evaluadas. Cada uno de los otros pilares (B, C, D) se vuelve más fácil y más valioso una vez que esta base de contexto esté realmente encendida para usuarios reales, no sólo construida. Construir pilares nuevos antes de activar lo que ya existe repetiría exactamente el patrón que esta auditoría encontró en casi todos los sistemas: piezas reales, bien construidas, aisladas unas de otras.

**No se ha implementado esta ni ninguna otra subfase. Esta propuesta queda a la espera de tu revisión y aprobación de alcance antes de comenzar cualquier trabajo.**
