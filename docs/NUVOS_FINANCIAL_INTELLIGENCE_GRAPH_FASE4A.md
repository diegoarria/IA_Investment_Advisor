# Fase 4A — Arthur Contextual Intelligence: Auditoría y Diseño

Estado: documento de diseño, sin código. No se tocó producción/Supabase remoto, no hay migraciones aplicadas, no hay commits/pushes/deploys. Esperando tu aprobación antes de Fase 4B.

## 1. Arquitectura actual verificada

Auditoría hecha sobre el código real del repo (no sobre reportes anteriores), diciembre 2026.

### 1.1. `chat.py` — pipeline de contexto actual

Hay **tres puntos de inyección de contexto** en `chat_stream`/`chat_message`, con roles distintos:

1. **`deep_ctx`** (`ai_service.build_deep_user_context`, vía `_get_mentor_deep_context`) — a pesar del nombre, es la parte **mutable** (portafolio, decisiones, watchlist, reflexiones semanales, acciones pendientes, respuestas de la Pregunta del Día). Se reconstruye en cada mensaje con datos frescos.
2. **`live_ctx`** (`ai_service.build_live_market_snapshot`) — precios en vivo de las posiciones/watchlist (vía Finnhub, cacheados 60s).
3. **`_enrich_message`** — prepende al **mensaje del usuario** (no al system prompt) contexto de mercado global/por-empresa, y para Premium con intención de "análisis a fondo", un bloque de fundamentales reales (`_fundamentals_context_block`) o el screener de subvaluadas.

### 1.2. Dónde vive el caché de Anthropic (el dato crítico para Fase 4)

En `ai_service.chat_stream` (línea ~3915), el `system` enviado a Claude es una **lista de bloques**, no un string:

- `_build_static_system_blocks(...)` arma 2–4 bloques (core + perfil + mentor + guardrails + módulos situacionales elegidos por `raw_message`), **cada uno con `cache_control: {"type": "ephemeral"}`** — éste es el prefijo cacheable (~30-40K tokens).
- Después, se **anexan sin `cache_control`**, en este orden: `deep_context` (línea 3942), el addendum dinámico (`_build_dynamic_system_addendum`: memoria, notificaciones, progreso, `live_market_context` — línea 3943), `decision_ctx` (Decision Context/Portfolio Truth, línea 3960), y el recordatorio de idioma (línea 3982).

Esta cola final es la que **nunca se cachea** — está diseñada exactamente para esto, confirmado por el propio comentario del código (líneas 3915-3927): *"Dynamic context (memory, notifications, live prices) goes in a separate uncached block so it doesn't bust the cache every message... The mutable portfolio/watchlist (deep_context) rides in the uncached dynamic tail below instead of inside the cached prefix, so changing the portfolio never re-writes the cache."*

**Conclusión verificada, no asumida**: el lugar correcto para el contexto personalizado nuevo de Fase 4 es esta misma cola sin `cache_control`, como un bloque adicional — igual que `decision_ctx` ya lo hace. Nunca dentro de `_build_static_system_blocks`.

### 1.3. Costos existentes

- `log_llm_usage()` (`app/services/llm_usage.py`) inserta una fila en `llm_usage_log` por cada llamada a Claude con columnas: `user_id, endpoint, model, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, cost_usd, created_at`. **No tiene columna para metadata de recuperación** (categorías consultadas, conteo de ítems, latencia) — ver §6.
- Pricing real confirmado (`_PRICING_PER_1M`): Sonnet 4.6 input $3.00/1M, cache write $3.75/1M, cache read $0.30/1M por cada 1M tokens — los números "$0.03–0.09 escritura / $0.004–0.015 lectura" del brief son believables para el prefijo de ~30-40K tokens a esas tarifas, confirmando el orden de magnitud.
- `chat.py` ya loguea el turno completo con `endpoint="chat_stream"` o `"chat_portfolio_action"` (línea 4116-4118 de `ai_service.py`) — el costo de tokens que añada el contexto de Fase 4 **ya queda contabilizado automáticamente** ahí, porque es parte del mismo `system` que se envía a Claude. No hace falta un segundo registro de costo — sólo instrumentación de diagnóstico (ver §6).
- Gates existentes: `_check_daily_cost_cap` (tope $/día sólo Free, lee `llm_usage_log`), `_cost_guard_check` → `cost_guard.evaluate()` + `usage_overage.use_economy_model()` (Premium: degrada a modelo económico en vez de bloquear). Ninguno sabe nada de "contexto personalizado" hoy — y no necesitan saberlo: el contexto de Fase 4 sólo añade tokens de *input*, que ya pasan por el mismo medidor.

### 1.4. Fuentes de datos ya existentes y reutilizables (confirmado leyendo el código, no asumido)

| Fuente | Función/tabla real | Scoping por usuario | Notas |
|---|---|---|---|
| Tesis vigente | `thesis_engine.get_user_current_thesis(user_id, ticker)` | `.eq("user_id", ...)` en la query | Ya usado por `/thesis/mine` |
| Todas las tesis del usuario | `thesis_engine.get_all_user_current_theses(user_id)` | idem | Ya usado por `/theses/mine` |
| Historial de versiones | `thesis_engine.get_user_thesis_history(user_id, ticker)` | idem | Ya usado por Fase 3C mobile |
| Thesis vs. Reality (diff cuantitativo/riesgos/cualitativo) | `thesis_vs_reality_service.compute_thesis_vs_reality(user_id, ticker, ...)` | idem | Fase 3A — **función pura, no versiona nada** |
| Revisión cualitativa (eventos reales vs. tesis) | `thesis_tracker.compute_thesis_review(user_id, ticker, ...)` | idem | Misma función pura que usa Thesis vs. Reality |
| Timeline de la empresa (preguntas, tesis vistas, watchlist, eventos de mercado, decisiones) | `investment_graph_service.get_company_timeline(user_id, ticker, limit, before)` | idem | Ya mezcla `investment_graph_events` + `investment_decisions` |
| "Entonces vs. ahora" (cambio de opinión detectado) | `investment_graph_service.get_then_now(user_id, ticker)` | idem | Devuelve `None` si no hay nada real que comparar — nunca fabrica |
| Notas/análisis/uploads guardados (Vault) | `library_items` vía `library.py` (`GET /api/library?ticker=...`) | `.eq("user_id", ...)` | Filtrado por ticker ya soportado en la ruta; falta extraerlo a una función de servicio reutilizable (ver §4.4) |
| Notas enlazadas explícitamente a una tesis/valuación | `vault_links_service.list_links_for_target(user_id, to_type, to_ref)` | idem (ownership verificado en `_owns_target`) | Fase 2D |
| Posiciones y precios actuales | Ya calculados en **cada mensaje** por `_get_mentor_deep_context` → `positions`, `quotes` | `.eq("user_id", ...)` | **No requiere ninguna query nueva** — sólo filtrar la lista ya en memoria por el ticker resuelto |
| Decisiones (Diario) | `investment_decisions` vía `_get_mentor_deep_context` (ya trae las últimas 20) | idem | Ya en memoria, igual que arriba |
| Resolución de entidad/ticker | `market_data_service.detect_tickers(message)` (diccionario curado + regex de tickers en mayúsculas, cap 4) + `chat._resolve_ticker_via_search` (fallback vía Finnhub cuando no hay match) | n/a | Ya devuelve `[]` cuando no hay nada claro — base perfecta para "no forzar" |

**No existe hoy** ningún motor que conecte estas fuentes entre sí ni que decida selectivamente cuáles consultar según la pregunta — eso es exactamente el trabajo de Fase 4B.

### 1.5. Mecanismo de feature flags existente

Sólo existe un **interruptor global binario**: `app/core/feature_flags.py` (`is_ai_enabled`/`require_ai_enabled`), respaldado en la tabla `system_settings` (clave `ai_enabled`), cacheado 10s, falla abierto. No hay sistema de rollout por usuario/porcentaje en ningún otro lugar del repo (confirmado por grep — los únicos otros resultados para "beta"/"rollout" eran el término financiero "beta" de una acción, falsos positivos). **Decisión**: reutilizar la misma tabla `system_settings` con una clave nueva (`contextual_retrieval`), mismo patrón de lectura/caché — no se inventa una tabla ni un sistema nuevo.

### 1.6. Contratos Web/Mobile relacionados (confirmado en esta sesión, Fase 3)

- `GET /api/research-engine/company/{ticker}/thesis/history`, `/thesis/mine`, `/thesis-vs-reality`, `/thesis/review` — ya consumidos por Web y, desde Fase 3C, por Mobile.
- `GET /api/library`, `/api/library/facets`, `GET/POST /api/vault-links`, `GET /api/vault-links/by-target` — Vault (Fase 1/2).
- Ninguno de estos contratos cambia en Fase 4 — Arthur **consume las mismas funciones de servicio**, no las expone de nuevo vía HTTP.

---

## 2. Diseño de recuperación contextual

### 2.1. Resolución de entidades

Reutiliza `detect_tickers(message)` como primer paso (ya filtra ambigüedad: devuelve lista vacía si no hay nada claro). Reglas:

- **0 tickers detectados** → no hay recuperación de Fase 4 para esta pregunta. No se intenta adivinar.
- **1 ticker detectado** → ese es el foco de la recuperación.
- **>1 tickers detectados** (cap actual: 4) → se recupera contexto para **cada uno**, pero acotado estrictamente por el presupuesto de tokens (§3) — si el presupuesto no alcanza para todos, se prioriza el que además tiene una tesis del usuario o una posición abierta (señal real de que es "su" empresa, no sólo una mención).
- Si el mensaje no tiene ticker pero sí lenguaje de comparación ("la empresa que investigué antes", "la anterior") sin un nombre resoluble: **no se fuerza nada** — Arthur responde sin contexto específico de Fase 4 (igual que hoy). Resolver expresiones puramente anafóricas ("la anterior") queda fuera de 4B explícitamente — ver §9 Riesgos.

No se introduce un segundo resolutor de tickers: se reutiliza el existente tal cual, incluido su fallback de búsqueda en Finnhub.

### 2.2. Qué se recupera y cuándo (selectividad)

Para el/los ticker(s) resueltos, candidatas a consultarse — **no todas en cada mensaje**:

| Categoría | Se consulta cuando... | Fuente (sin duplicar) |
|---|---|---|
| Tesis vigente | Siempre que hay ticker resuelto y el usuario tiene una tesis para él | `get_user_current_thesis` |
| Posición actual | Siempre que hay ticker resuelto (ya está en memoria, costo cero) | `positions`/`quotes` ya fetched en `_get_mentor_deep_context` |
| Thesis vs. Reality (diff) | Sólo si el mensaje sugiere "qué cambió"/evolución, o si hay tesis vigente Y ha pasado un intervalo mínimo desde que se creó (ver heurística abajo) | `compute_thesis_vs_reality` |
| Notas/análisis guardados (Vault) | Siempre que hay ticker resuelto y existen ítems para él | función nueva de servicio sobre `library_items` (extraída de `library.py`, ver §4.4) |
| Timeline/eventos relevantes | Sólo si el mensaje pregunta explícitamente por "qué pasó"/"eventos"/cuando no hay tesis pero sí posición o notas | `get_company_timeline` |
| Comparación con investigación anterior | Sólo si el mensaje compara explícitamente dos entidades y ambas resuelven a un ticker | `get_user_current_thesis` + Vault para cada una |

**Heurística de intención** (reutiliza, no duplica): el mismo tipo de regex por categoría que ya usa `_enrich_message` para decidir si corre `_fundamentals_context_block` (`_DEEP_ANALYSIS_RE`, etc.) — Fase 4B añade 2-3 patrones nuevos en el mismo estilo (p.ej. "qué cambió desde...", "qué había pensado de...", "cómo afecta esto a mi..."), no un clasificador nuevo con IA. Clasificar la intención con una llamada a un LLM en cada mensaje violaría el principio de costo controlado — se descarta explícitamente.

### 2.3. Búsqueda estructurada primero (sin embeddings)

Todo lo anterior son consultas estructuradas por `user_id` + ticker + tipo + fecha/vigencia — exactamente lo pedido. No se introduce ninguna base vectorial ni proveedor externo. Si en el futuro la cantidad de notas/análisis por usuario crece tanto que el filtrado por ticker/tipo deja de ser suficiente (p.ej. un usuario con 500 notas sobre la misma empresa), ese sería el disparador para evaluar búsqueda semántica — no es necesario hoy, y el diseño no lo bloquea (ver §9).

### 2.4. Construcción del bloque de contexto

Cada elemento recuperado se serializa con: tipo, entidad (ticker), fecha, fuente/origen (p.ej. "tesis propia v3", "Nuvos — valuación actual", "nota guardada el 12 nov"), estado (vigente/histórico), y — cuando aplica — el id real (para que una futura auditoría pueda rastrear de dónde salió cada afirmación). Se usan **extractos**, no documentos completos: p.ej. de una tesis se incluye el resumen (truncado) y los riesgos clave, no los cinco arrays completos sin límite.

Formato propuesto (texto plano estructurado, igual que `deep_context`/`decision_ctx` ya usan — no JSON crudo, que gasta más tokens):

```
## 🧠 CONTEXTO PERSONAL SOBRE {TICKER} (de Nuvos, verificado — no inventar nada fuera de esto)
- Tu tesis vigente (v{N}, creada {fecha}): {resumen truncado a ~200 car.}
  Riesgos que identificaste: {lista corta}
- Posición actual: {shares} acciones, P&L {valor} ({fecha de última actualización de precio})
- [Si aplica] Desde que escribiste tu tesis, el valor justo estimado por Nuvos pasó de ${A} a ${B} ({fecha})
- [Si aplica] Nota guardada el {fecha}: "{extracto corto}"
- [Si no hay nada] No tienes tesis/notas/posición registrada en Nuvos para {TICKER}.
```

Ese último caso (ausencia explícita) es obligatorio — nunca se omite el bloque en silencio cuando el usuario preguntó algo que claramente esperaba memoria personal; se declara la ausencia para que el modelo nunca tenga que inferir ni inventar.

---

## 3. Presupuesto de tokens y límites

- **Presupuesto objetivo: 2,000 tokens** para todo el bloque de contexto de Fase 4 combinado, confirmado compatible: es ~5% del prefijo cacheado (~30-40K) y entra sin problema en la cola dinámica sin empujar el total del mensaje a un rango que dispare otros gates (`_FUNDAMENTALS_TIMEOUT`, límites de `max_tokens` de salida no se tocan).
- Prioridad: **tesis vigente y posición primero** (más baratas de calcular, más probablemente relevantes) → Thesis vs. Reality → Vault/notas → timeline. Si el presupuesto se agota, se corta en ese orden (las categorías de menor prioridad simplemente no se incluyen esta vez, no se truncan a la mitad de una frase).
- Truncamiento determinista por caracteres (no por tokens exactos, aproximación conservadora: ~4 caracteres/token) en cada extracto de texto libre (resumen de tesis, extracto de nota) — nunca a mitad de palabra.
- Límite por categoría: máximo 1 tesis vigente, máximo 1 diff de Thesis vs. Reality, máximo 3 notas/análisis del Vault, máximo 5 eventos de timeline — todos ordenados por recencia cuando hay más disponibles que el límite.
- Exclusión de redundancia: si Thesis vs. Reality ya se incluyó (porque ya resume el cambio en valuación/riesgos), no se repite el mismo dato crudo desde la tesis vigente por separado.
- Comportamiento cuando no se alcanza el presupuesto (poco contenido real): el bloque simplemente es más corto — nunca se rellena con paja para "aprovechar" el presupuesto.
- Ningún resumen se genera con IA en cada mensaje — todo el contenido del bloque es texto ya existente (resúmenes de tesis ya escritos por el usuario o ya generados una vez por Thesis Tracker) recortado determinísticamente, nunca resumido de nuevo on-the-fly.

---

## 4. Contratos propuestos (internos — sin nuevos endpoints HTTP)

Todo vive como funciones de servicio nuevas, consumidas directamente por `chat.py`/`ai_service.py` — no se exponen como rutas nuevas porque esto es exclusivamente para Arthur, no para Web/Mobile.

### 4.1. `app/services/contextual_retrieval_service.py` (nuevo módulo, 4B)

```python
async def resolve_entities(message: str) -> list[str]:
    """Delgado wrapper sobre detect_tickers — existe para que 4B tenga un
    único punto de extensión futuro (p.ej. ETFs, comparaciones) sin tocar
    market_data_service."""

async def gather_context(
    user_id: str, tickers: list[str], message: str,
    positions: list[dict], quotes: dict[str, dict],
) -> ContextualRetrievalResult:
    """Orquesta las categorías de §2.2 en paralelo (asyncio.gather, mismo
    patrón que _get_mentor_deep_context), aplica prioridad/presupuesto/
    truncamiento de §3, y devuelve tanto el texto final como el diagnóstico
    de qué se consultó (para logging, ver §6). Nunca lanza — falla abierto
    devolviendo un resultado vacío, igual que el resto de chat.py."""
```

`ContextualRetrievalResult` (dataclass, no Pydantic — mismo criterio que `ThesisReviewResult` en `thesis_tracker.py`):
- `prompt_block: str | None` — el texto a anexar al system prompt (o `None` si no hubo nada que recuperar).
- `categories_queried: list[str]`
- `items_returned: dict[str, int]` (categoría → conteo)
- `estimated_tokens: int`
- `truncated: bool`
- `latency_ms: float`
- `errors: list[str]`

### 4.2. Integración en `chat.py`

Se añade `_get_contextual_retrieval(user_id, message, positions, quotes)` junto a `_memory_ctx`/`_progress_ctx`, incluido en el mismo `asyncio.gather` de la línea 846/853 — cero rondas adicionales de latencia serializada. Gateado por feature flag (§7) y por si `positions`/`quotes` ya resolvieron (se reutilizan, no se refetchean).

### 4.3. Integración en `ai_service.chat_stream`

Nuevo parámetro `contextual_retrieval_context: str | None = None`, anexado al `system_blocks` **en el mismo punto que `decision_ctx`** (línea ~3960), sin `cache_control` — preserva el prefijo cacheado intacto. No se toca `_build_static_system_blocks` ni `deep_context`/`live_market_context` existentes.

### 4.4. Refactor menor (no nueva lógica) en `library.py`

Extraer de `list_items()` la consulta+filtrado por ticker a una función reutilizable `async def get_items_for_ticker(user_id: str, ticker: str, limit: int = 5) -> list[dict]` en `library.py` o en un nuevo `library_service.py` delgado — la ruta HTTP la llama igual que hoy, y `contextual_retrieval_service.py` la importa directamente. Esto es exactamente "no duplicar la consulta existente", convertido en código.

### 4.5. Instrumentación en `log_llm_usage`

Nuevo parámetro opcional `extra: dict | None = None` en `log_llm_usage()`, incluido en el mismo `insert()` que ya hace (una sola fila por mensaje, no una tabla nueva) — ver §6 para el cambio de esquema necesario.

---

## 5. Estrategia de contexto dinámico (regla arquitectónica)

Confirmado en §1.2: el contexto de Fase 4 se integra **exclusivamente** en la cola sin `cache_control` de `chat_stream`, en paralelo a `decision_ctx`. **No se modifica `deep_context` ni se le agrega nada dentro de `_build_static_system_blocks`.** Esto no es una propuesta — es la única opción consistente con cómo ya funciona el caché real del código, confirmada leyendo la implementación, no asumida del brief. No encontré ninguna razón para desviarme de esta regla; si la hubiera, me detendría a justificarla como pide la instrucción, pero no es el caso.

---

## 6. Instrumentación de costos y logging

**No se crea un segundo sistema de presupuestos.** El costo en dólares del contexto de Fase 4 ya se contabiliza automáticamente: son tokens de *input* dentro del mismo `system` que Claude factura y que `log_llm_usage()` ya registra por turno (`endpoint="chat_stream"`). Nada nuevo que medir ahí.

Lo que sí falta es **diagnóstico de la recuperación en sí** (qué se consultó, cuántos ítems, cuánto tardó, si hubo errores) — para esto:

- Migración local nueva (no aplicada a Supabase remoto en esta fase — sólo el archivo `.sql`, igual que el resto del proyecto en este repo): añade una columna `JSONB` nullable `retrieval_meta` a `llm_usage_log`. Se escribe **sólo** en la fila de `chat_stream`/`chat_message` cuando hubo recuperación de Fase 4 para ese turno — el resto de endpoints no la usan, siguen con `NULL`.
- Contenido de `retrieval_meta`: `{"categories_queried": [...], "items_returned": {...}, "estimated_tokens": N, "truncated": bool, "latency_ms": N, "errors": [...]}` — exactamente los campos que pidió el brief, en un solo campo, en la tabla que ya existe.
- Nada de esto bloquea la respuesta: si falla la escritura del log, se ignora (mismo patrón `try/except` que ya tiene `log_llm_usage`).
- Admin: el panel de `/admin/llm-usage` (ya existente, mencionado en tu memoria de costo) podría eventualmente filtrar por `retrieval_meta IS NOT NULL` para ver el costo incremental real de Fase 4 — no es parte de 4A/4B, lo dejo anotado para 4D si interesa medir el impacto en producción antes de ampliar el rollout.

---

## 7. Estrategia de seguridad

- Toda consulta nueva en `contextual_retrieval_service.py` lleva `.eq("user_id", user_id)` explícito — mismo patrón que cada función ya auditada en §1.4. No se introduce ninguna consulta "global" ni se reutiliza una conexión con rol elevado fuera de lo que `get_supabase()` ya usa en el resto del chat.
- `vault_links_service.list_links_for_target` ya verifica ownership vía `_owns_target` — se reutiliza tal cual, no se reimplementa esa verificación.
- Ningún id recibido del usuario (mensaje de chat) se usa directamente como filtro de una tabla distinta a través de una relación no verificada — el único "id" que entra desde el mensaje es el ticker (texto libre, resuelto por `detect_tickers`, nunca un UUID).
- Pruebas específicas de separación entre usuarios en §8 (Seguridad).

## 8. Plan de pruebas (mapa directo a lo pedido en el brief)

**Recuperación**: usuario con varias tesis / sin tesis; empresa con historial extenso / sin historial; tesis con varias versiones; notas asociadas presentes/ausentes; entidad ambigua (0 o >1 tickers) → sin forzar resolución; entidad inexistente (ticker que no resuelve a nada real) → recuperación vacía, no error.

**Seguridad**: dos usuarios con tesis sobre el mismo ticker → cada uno sólo ve la suya; intento de pasar un `to_ref`/ticker que pertenece a otro usuario en una tabla con ownership → `list_links_for_target`/`get_user_current_thesis` ya filtran por `user_id`, test confirma fila vacía, no excepción con datos ajenos; contenido con `review_status != 'published'` nunca aparece (mismo criterio ya aplicado en `thesis_vs_reality_service`); permisos insuficientes (usuario sin perfil) → recuperación falla abierta a vacío, no 500.

**Costos**: mensaje sin ticker → cero queries de Fase 4; mensaje con ticker y mucho historial → el presupuesto de 2000 tokens se respeta (test mide longitud del bloque serializado); el caché del prefijo estático no se invalida (test de integración verifica que `cache_control` sigue sólo en los bloques de `_build_static_system_blocks`, nunca en el bloque de Fase 4); gates de costo (`_check_daily_cost_cap`, `_cost_guard_check`) siguen funcionando igual con/sin recuperación activa; error en una query de recuperación → no bloquea el resto del turno (falla abierto, log de error, bloque simplemente omite esa categoría).

**Calidad de respuestas**: los 5 escenarios de ejemplo del brief (Microsoft, Nvidia, exposición de portafolio, ausencia de Amazon, comparación) como fixtures deterministas sobre `gather_context` — se verifica el **contenido del bloque de contexto** que llegaría al modelo (no la respuesta final de Claude, que no es determinista): que incluye lo que debe, que declara ausencia cuando corresponde, que nunca mezcla posición con tesis en el mismo campo, que toda fecha mostrada es real y viene de la fuente, no inventada.

**Regresión**: con el feature flag de Fase 4 apagado, o sin ninguna coincidencia de ticker, el turno de chat debe producir exactamente el mismo `system` que hoy (se verifica con la suite existente de `test_chat_*` si existe, o una comparación de bloques antes/después del cambio).

## 9. Riesgos

- **Falsos positivos de ticker**: `detect_tickers` puede capturar un acrónimo de 2-5 letras en mayúsculas que no es un ticker real — ya mitigado parcialmente por `_NON_TICKER_ACRONYMS`, pero Fase 4 añade una superficie nueva donde ese error se vuelve visible (mencionar una tesis que no existe en vez de simplemente no enriquecer el mensaje). Mitigación: si la consulta estructurada no devuelve nada para ese "ticker", simplemente no se menciona — el riesgo es de omisión, no de invención, que es el lado seguro.
- **Expresiones anafóricas** ("la empresa anterior", "esa que vimos") no resuelven a un ticker sin mirar el historial de conversación — fuera de alcance explícito de 4B. Si lo quieres, sería una extensión acotada en 4C/4D (usar el último ticker mencionado en `conversation_history`, con el mismo cuidado de "no forzar").
- **Crecimiento del Vault por usuario**: si en 1-2 años un usuario acumula cientos de notas sobre una misma empresa, el filtrado estructurado por ticker seguirá siendo correcto pero el límite de 3 notas por categoría (orden por recencia) puede excluir la más relevante en vez de la más vieja. No es un problema hoy; lo señalo para no sorprenderte después.
- **Columna nueva en `llm_usage_log`**: es un cambio de esquema. Se propone como migración local sólo, sin aplicar — si prefieres cero cambios de esquema en 4A/4B, la alternativa es loguear el diagnóstico sólo con `logger.info` (sin persistir en DB), perdiendo la capacidad de consultarlo desde `/admin/llm-usage` después. Lo dejo como pregunta abierta, no como decisión tomada.
- **Costo de desarrollo del clasificador de intención por regex** (§2.2): si las frases reales de los usuarios no calzan bien con los patrones iniciales, el sistema subestimará cuándo activar cada categoría. Mitigación: estos patrones son fáciles de ampliar sin tocar arquitectura — no requieren aprobación de una nueva fase, son ajuste de datos.

## 10. Roadmap de implementación

- **4B** — `contextual_retrieval_service.py`: resolución de entidades, las 6 categorías de recuperación, presupuesto/truncamiento, el refactor de `library.py`, pruebas de recuperación + seguridad + costos de §8 (sin tocar `chat.py`/`ai_service.py` todavía — módulo aislado y testeado en frío).
- **4C** — integración real en `chat.py`/`ai_service.py` (el nuevo bloque en la cola dinámica), feature flag vía `system_settings` (clave `contextual_retrieval`, con allowlist de `user_id`s para el grupo piloto), instrumentación en `log_llm_usage` + migración local de `retrieval_meta`.
- **4D** — pruebas de calidad de respuesta (fixtures de los 5 escenarios), regresión completa, validación con el flag activado sólo para tu propio usuario/un puñado de cuentas de prueba, medición de costo real antes de proponer ampliar el grupo piloto.

Cada subfase espera tu aprobación explícita antes de empezar la siguiente, como pediste. No se toca código hasta que apruebes 4A.
