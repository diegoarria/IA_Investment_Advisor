# Fase 4B — Motor de Recuperación Contextual

Estado: implementado y probado de forma aislada, **no integrado a Arthur**. No se tocó producción/Supabase remoto, no se aplicó ninguna migración remotamente, no hay commits/pushes/deploys. Esperando tu aprobación antes de Fase 4C.

## 1. Qué se construyó

### 1.1. `app/services/contextual_retrieval_service.py` (nuevo)

El orquestador. Punto de entrada único: `gather_context(user_id, message, positions=None, quotes=None, token_budget=2000) -> ContextualRetrievalResult`. No se llama desde ningún lado todavía — `chat.py`/`ai_service.py` no lo importan. Se ejecuta hoy sólo desde los tests y se puede probar manualmente con un script suelto.

**Reutiliza, no duplica**, exactamente las fuentes identificadas en la auditoría de 4A:

| Categoría | Función reutilizada | Nueva query propia |
|---|---|---|
| Tesis vigente | `thesis_engine.get_user_current_thesis` | No |
| Versiones anteriores | `thesis_engine.get_user_thesis_history` | No |
| Cambio de valuación | `thesis_vs_reality_service.compute_quantitative_diff` | No |
| Cambio de riesgos | `thesis_vs_reality_service.compute_risks_diff` | No |
| Notas/investigaciones guardadas | `library.get_items_for_ticker` (nueva, ver §1.2) | Extraída, no duplicada |
| Relaciones de Vault | `vault_links_service.list_links_for_target` | No |
| Actividad reciente | `investment_graph_service.get_company_timeline` | No |
| Posición actual | — (recibida como parámetro, ya calculada por `_get_mentor_deep_context` en `chat.py`) | No — cero queries nuevas |
| Resolución de entidad | `market_data_service.detect_tickers` | No |

### 1.2. Hallazgo importante de esta auditoría (no estaba en el diseño de 4A)

`thesis_vs_reality_service.compute_thesis_vs_reality` y `thesis_tracker.compute_thesis_review` llaman a `ai_service.generate_thesis_review` — **una llamada real a Claude**, cada vez. El diseño de 4A había listado "Thesis vs. Reality" como una categoría recuperable sin marcar explícitamente esta implicación de costo. Si el orquestador hubiera llamado a esa función completa en cada mensaje que menciona un ticker con tesis, habría **duplicado silenciosamente el número de llamadas al LLM por mensaje** — justo lo que la Fase 4 prohíbe explícitamente ("no generes resúmenes con IA en cada mensaje").

**Corrección aplicada**: el motor usa únicamente `compute_quantitative_diff` y `compute_risks_diff` directamente — ambas son lecturas deterministas a Supabase, sin IA. La banda cualitativa (que sí requiere IA) queda **fuera del alcance de este motor** — sigue existiendo sólo donde ya vivía (el botón "Revisar" de Journal, y la vista Thesis vs. Reality completa de Web/Mobile), nunca disparada automáticamente por una conversación con Arthur.

### 1.3. Refactor menor en `app/api/routes/library.py`

Se extrajo `_fetch_items()` (la query común) y se añadió `get_items_for_ticker(user_id, ticker, limit=5, item_type=None)`, reutilizada tanto por la ruta HTTP existente `list_items()` como por el nuevo motor. Cero cambio de comportamiento — los 31 tests existentes de `library.py` (`test_library_search_and_facets.py`, `test_library_ownership_and_contract.py`, `test_library_entity_refs.py`) siguen pasando sin modificación.

### 1.4. Resolución de entidades

`resolve_entities(message)` es un wrapper delgado sobre `market_data_service.detect_tickers` — **no se amplió** con el fallback de búsqueda en Finnhub que usa `chat.py` (`_resolve_ticker_via_search`), por una razón arquitectónica: ese fallback vive en la capa de rutas y está atado a una intención distinta (fundamentales Premium); importarlo aquí habría hecho que un servicio dependa de una ruta, invirtiendo la capa correcta. Devuelve `[]` cuando no hay nada claro — nunca fuerza una resolución, igual que el resolutor original.

### 1.5. Relevancia, selectividad y presupuesto

- **Base siempre-intentada** (cuando hay un ticker resuelto): `thesis_vigente`, `notas_guardadas`, `vault_relaciones` (las tres son lecturas baratas) y `posicion_actual` (gratis — ya viene en memoria).
- **Intent-gated** (regex determinista, sin clasificador de IA, mismo estilo que `chat.py`'s `_DEEP_ANALYSIS_RE`): `historial_versiones` y `valuacion_cambio`/`riesgos_cambio`/`actividad_reciente` sólo se consultan si el mensaje sugiere "qué cambió"/"qué pensaba"/"qué pasó". **No se recuperan todas las categorías en cada mensaje** — confirmado por test (`test_message_without_retrieval_has_zero_cost_signature`, y los tests de selectividad por intención).
- **Límites por categoría**: máx. 2 versiones anteriores, máx. 3 notas, máx. 3 relaciones de Vault, máx. 5 eventos de timeline (3 renderizados), máx. 3 riesgos añadidos/removidos por diff.
- **Truncamiento determinista de texto libre**: cada extracto (resumen de tesis, nota, riesgo) se recorta a un máximo de caracteres en un límite de palabra, nunca a mitad de una — nunca "...y la empres" sino "...y la empresa…".
- **Presupuesto de tokens configurable** (`token_budget`, default 2000, verificado compatible: en la práctica una recuperación típica de 1-2 categorías usa 50-150 tokens reales, muy por debajo del presupuesto — el límite existe para el caso de varios tickers + varias categorías a la vez).
- **Prioridad estricta** (`_CATEGORY_PRIORITY`): `ausencia > thesis_vigente > posicion_actual > valuacion_cambio > riesgos_cambio > notas_guardadas > vault_relaciones > historial_versiones > actividad_reciente`. Cuando el presupuesto no alcanza, se corta en ese orden — una categoría de menor prioridad **nunca** se cuela delante de una de mayor prioridad que no entró por tamaño (corregido durante el desarrollo: la primera versión permitía justo eso; el test `test_budget_exceeded_drops_lowest_priority_categories_first` lo cubre).
- **Eliminación de redundancia**: una nota del Vault que también está explícitamente enlazada a la tesis vigente (`vault_links`) se muestra una sola vez (vía la relación, no vía la lista plana de notas) — cubierto por `test_vault_relaciones_and_notas_deduplicate_the_same_item`.
- **Ausencia explícita, nunca silencio**: si se resuelve un ticker y no hay absolutamente nada (sin tesis, sin notas, sin posición), el bloque dice explícitamente "No tienes tesis, notas ni posición registrada en Nuvos para {TICKER}" — nunca se omite el bloque ni se inventa contenido.

## 2. Metadatos de diagnóstico

- **Migración 134** (`backend/migrations/134_llm_usage_retrieval_meta.sql`) — preparada, **no aplicada** a ningún Supabase remoto ni local en esta sesión. Aditiva: una sola columna `JSONB` nullable `retrieval_meta` en `llm_usage_log`, `ADD COLUMN IF NOT EXISTS`, sin backfill, sin tocar ninguna fila existente.
- Contenido documentado en el comentario de la migración: `categories_queried`, `items_returned`, `estimated_tokens`, `truncated`, `latency_ms`, `errors` — exactamente los cinco campos de diagnóstico pedidos, nunca contenido de tesis/notas/conversación.
- `ContextualRetrievalResult.to_diagnostics()` produce ese dict exacto — probado explícitamente en `test_diagnostics_never_contain_retrieved_content_itself` (verifica que ni el resumen de la tesis ni el título de la nota aparecen en el diagnóstico serializado).
- **No se duplica el costo ya registrado**: no se escribió nada en `llm_usage.py`/`log_llm_usage()` en esta subfase — el costo en dólares de los tokens que este contexto añadiría ya se mediría automáticamente, en la misma fila, el día que 4C lo conecte (ver FASE4A.md §6). Esta subfase sólo deja la migración lista; la escritura real del campo es trabajo de 4C, deliberadamente no adelantado para no tocar `chat.py`/`ai_service.py` todavía.

## 3. Seguridad

Cada fetcher recibe `user_id` explícitamente y lo pasa intacto a la función de servicio correspondiente — ninguna de las nuevas funciones construye su propia query a Supabase; todas delegan en funciones ya auditadas en Fase 4A que filtran por `user_id`. Probado:

- **Separación entre usuarios**: `test_two_users_never_see_each_others_thesis` — dos `user_id` distintos nunca ven el contenido del otro (los mocks devuelven datos distintos por usuario y se verifica que ninguno se filtra al otro).
- **Propagación correcta de ownership**: `test_user_id_propagates_to_every_ownership_scoped_call` — confirma que el `user_id` real llega intacto a `get_user_current_thesis` y `get_items_for_ticker`.
- **Relaciones inexistentes/incorrectas**: `test_cross_user_relation_rejection_fails_open_not_crash` — si `list_links_for_target` rechaza la relación (p.ej. `to_ref` ajeno), el motor no se cae: omite esa categoría, registra el error, el resto de la recuperación sigue.
- **Contenido eliminado**: `test_dangling_vault_link_to_deleted_content_is_skipped_not_fabricated` — un vínculo de Vault cuyo destino ya no existe (`item: None`) se omite silenciosamente, nunca se fabrica un título ni aparece "None" en el texto.
- **Permisos insuficientes**: `test_insufficient_permissions_fails_open_to_empty_not_500` — una excepción de permisos en la fuente de la tesis no tumba el motor; cae a "ausencia", no a un error 500.

## 4. Pruebas

`backend/tests/test_contextual_retrieval_service.py` — **21 tests, todos contra mocks de los límites de servicio reales** (mismo patrón que `test_thesis_vs_reality_service.py`: se parchea la función fuente con nombre completo, nunca una base de datos falsa de bajo nivel). Cobertura explícita de lo pedido:

- **Recuperación**: usuario sin ticker (cero queries), usuario con ticker pero cero información (ausencia explícita), usuario con sólo una tesis, usuario con mucha información (tesis + versiones + notas + diffs + actividad), tesis con varias versiones (capada en 2), notas asociadas con deduplicación, entidad ambigua (`detect_tickers` devuelve `[]`, no se fuerza nada), múltiples tickers resueltos (secciones independientes, sin fuga entre ellos), timeline extenso (capado, no ilimitado).
- **Seguridad**: los cinco casos de §3.
- **Costos**: sin recuperación → firma de costo cero; con recuperación → tokens/latencia > 0; estructura de diagnóstico correcta y sin contenido sensible; presupuesto superado → recorte determinista por prioridad (y se corrigió un bug real encontrado durante el propio desarrollo de estos tests, ver §5); presupuesto generoso → nada se trunca; un error en una categoría no bloquea las demás.
- **Regresión del Vault**: los 31 tests preexistentes de `library.py` (`search_and_facets`, `ownership_and_contract`, `entity_refs`) siguen pasando sin cambios tras el refactor de `get_items_for_ticker`.

Resultado: **21/21 nuevos + 31/31 preexistentes de Vault/library = 52/52 pasan.** No se usó ningún dato simulado como evidencia de funcionamiento en producción — estos son tests unitarios contra límites de servicio mockeados, que es lo honesto que se puede probar de un motor todavía no conectado a ningún flujo real.

**No incluidos en esta subfase, porque no aplican a un motor desconectado** (señalado explícitamente, no omitido en silencio):
- Pruebas de caché del prompt de Anthropic — no hay prompt todavía; eso es de 4C.
- Pruebas de los gates de costo (`_check_daily_cost_cap`/`_cost_guard_check`) con/sin recuperación activa — no hay integración con `chat.py` todavía.
- Regresión de conversaciones reales de Arthur — no hay integración que pueda regresionar.
- Los 5 escenarios de calidad de respuesta del brief original (Microsoft, Nvidia, etc.) — se cubren a nivel de **contenido del bloque de contexto** (qué entra, qué se omite, qué declara ausencia), no a nivel de "la respuesta final de Arthur es buena", porque Arthur no recibe este bloque todavía.

## 5. Resultados de rendimiento

Sobre mocks (no contra Supabase real — no hay acceso a él en este entorno, confirmado en fases anteriores):

- Latencia medida por el propio motor (`latency_ms`) en los tests: consistentemente sub-milisegundo contra mocks, lo cual **no es representativo del costo real contra Supabase** — sólo confirma que la lógica de orquestación en sí (selección de categorías, `asyncio.gather`, renderizado, truncamiento) no añade overhead propio medible. La latencia real dependerá de cuántas de las 6-8 queries estructuradas corran en paralelo contra la base real — en 4C valdría la pena medirlo contra el entorno real antes de decidir el rollout.
- Tokens estimados: la aproximación de 4 caracteres/token del diseño se usa tal cual; una recuperación típica (tesis + 1-2 notas) produce 60-150 tokens estimados, muy por debajo del presupuesto de 2000 — consistente con lo anticipado en 4A.
- Un bug real de priorización se encontró y corrigió durante el desarrollo de los propios tests de presupuesto: la primera versión del truncamiento permitía que una categoría de **menor** prioridad "se colara" después de que una de **mayor** prioridad no cupiera por tamaño (saltando esa categoría y probando la siguiente, en vez de cortar ahí). Se corrigió a un corte estricto por orden de prioridad (`break`, no `continue`) — ver el comentario en el código y `test_budget_exceeded_drops_lowest_priority_categories_first`.

## 6. Archivos modificados/creados

- `backend/app/services/contextual_retrieval_service.py` — nuevo (motor completo, aislado).
- `backend/app/api/routes/library.py` — refactor menor (`_fetch_items` + `get_items_for_ticker`), sin cambio de comportamiento.
- `backend/tests/test_contextual_retrieval_service.py` — nuevo, 21 tests.
- `backend/migrations/134_llm_usage_retrieval_meta.sql` — nueva, preparada, **no aplicada**.

Ningún archivo de `chat.py`, `ai_service.py`, ni ningún otro módulo fuera de este alcance fue tocado. Ningún cambio preexistente de otros trabajos en el repo fue modificado ni revertido.

## 7. Limitaciones y lo que queda pendiente para 4C/4D

- El motor **no está conectado a ninguna conversación real** — es, literalmente, código muerto desde la perspectiva del usuario final hasta que se apruebe 4C.
- No hay medición de latencia/costo contra una base de datos real (sólo contra mocks) — recomendado medirlo en 4C antes de decidir el grupo piloto.
- La resolución de expresiones anafóricas ("la empresa anterior", "esa que vimos") sigue fuera de alcance, como se señaló en 4A — `resolve_entities` sólo resuelve tickers explícitos o nombres de empresa en el diccionario curado.
- El feature flag de `system_settings` (clave `contextual_retrieval` + allowlist) propuesto en 4A **no se construyó en esta subfase** — no hace falta todavía porque no hay nada que activar/desactivar hasta 4C; se deja como el primer paso de esa subfase.
- La escritura real de `retrieval_meta` en `llm_usage_log` (vs. sólo tenerla preparada en la migración y en `to_diagnostics()`) es trabajo de 4C, cuando exista una llamada real a loguear.

No comienzo Fase 4C. Quedo a la espera de tu aprobación.
