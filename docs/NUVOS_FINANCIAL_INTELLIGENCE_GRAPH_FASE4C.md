# Fase 4C — Integración del Contextual Retrieval Engine con Arthur

Estado: **implementado y probado localmente, apagado por defecto para todo el mundo** (allowlist vacía). No se tocó producción ni Supabase remoto, no se aplicó ninguna migración remotamente, no se habilitó para ningún usuario real, no hay commits/pushes/deploys. No se avanza a Fase 4D. Quedo a la espera de tu revisión y aprobación explícita.

## 1. Arquitectura previa (auditada antes de tocar código)

Confirmado leyendo el código real de `ai_service.chat_stream` (no asumido de los docs de fases anteriores):

- El `system` que recibe Claude es una lista de bloques. `_build_static_system_blocks(...)` arma 2-4 bloques (core + perfil + mentor + guardrails/módulos situacionales), **cada uno con `cache_control: {"type": "ephemeral"}`** — ese es el prefijo cacheado (~30-40K tokens), elegido según `raw_message`/`has_ticker`/`is_premium`/etc.
- A continuación se agregan bloques **sin** `cache_control`, en este orden: `deep_context` (portafolio/decisiones/watchlist — mutable pese al nombre, nunca cacheado), `_build_dynamic_system_addendum(...)` (memoria/notificaciones/progreso/`live_market_context`), luego `decision_ctx` (Decision Context / Portfolio Truth), un recordatorio de idioma y, si la conversación se recortó, un resumen del historial viejo.
- `chat.py` resuelve `deep_ctx, live_ctx, positions, quotes` vía `_get_mentor_deep_context(...)` antes de llamar a `ai_service.chat_stream(...)`, en dos rutas: `/stream` (`chat_stream`) y `/message` (`chat_message`, la ruta de producción real, con dos salidas tempranas — caché de preguntas genéricas y enrutamiento a GPT-mini — que nunca llegan a resolver `positions`/`quotes` en absoluto). `/message/public` (invitados, sin `user_id` autenticado) no pasa por ninguna de las dos.
- Costo/gating: `_check_daily_cost_cap` (tope diario sólo para usuarios free, lee `llm_usage_log`, falla ABIERTO), `_cost_guard_check` (degrade a modelo económico, nunca bloquea), `_check_and_increment_msg_limit`, `require_ai_enabled` (kill switch global). `log_llm_usage(user_id, endpoint, model, usage, already_tracked=False)` inserta una fila en `llm_usage_log`, fire-and-forget, nunca lanza al caller.

## 2. Arquitectura nueva

```
chat.py (/stream y /message, SOLO la ruta Claude — nunca /message/public)
  │
  ├─ _get_mentor_deep_context(...) → deep_ctx, live_ctx, positions, quotes   (sin cambios)
  │
  ├─ _get_contextual_retrieval(user_id, message, positions, quotes)   ← NUEVO
  │     1. is_contextual_retrieval_enabled_for(user_id)  → False ⇒ (None, None), fin
  │     2. gather_context(user_id, message, positions, quotes)  con timeout 3.0s
  │        → éxito: (prompt_block, retrieval_meta)
  │        → timeout/excepción: (None, None) — Arthur sigue exactamente igual
  │
  └─ ai_service.chat_stream(..., contextual_context=prompt_block,
                              contextual_retrieval_meta=retrieval_meta)
         │
         ├─ _build_static_system_blocks(...)              [CACHEADO — sin cambios]
         ├─ deep_context                                   [no cacheado — sin cambios]
         ├─ dynamic_addend (memoria/notif/progreso/precios) [no cacheado — sin cambios]
         ├─ contextual_context (si existe)                 [no cacheado — NUEVO, con marco anti-inyección]
         ├─ decision_ctx                                    [no cacheado — sin cambios]
         └─ ... (recordatorio de idioma / resumen histórico, sin cambios)
         │
         └─ log_llm_usage(..., extra=contextual_retrieval_meta si ronda 0)   ← extendido
```

Nada se movió al prefijo cacheado. El motor de recuperación (Fase 4B) no se tocó — se **llama**, nunca se reescribió su lógica.

## 3. Archivos modificados

| Archivo | Cambio |
|---|---|
| `app/core/feature_flags.py` | + `is_contextual_retrieval_enabled_for`, `get_contextual_retrieval_status`, `set_contextual_retrieval_flag` (misma tabla/patrón de caché que `is_ai_enabled`, pero falla CERRADO) |
| `app/services/llm_usage.py` | `log_llm_usage` gana `extra: dict \| None = None` → `retrieval_meta`; reintenta sin esa columna si el insert falla (migración 134 no aplicada) |
| `app/services/ai_service.py` | `chat_stream` gana `contextual_context`/`contextual_retrieval_meta`; nuevo bloque de sistema (sin `cache_control`) con marco anti-inyección; `log_llm_usage(...)` en el loop de rondas pasa `extra=contextual_retrieval_meta` sólo en la ronda 0 |
| `app/api/routes/chat.py` | + `_get_contextual_retrieval(...)`; llamado en `chat_stream` (`/stream`) y `chat_message` (`/message`, sólo tramo Claude); **no** tocado en `chat_message_public` (`/message/public`) |
| `app/services/contextual_retrieval_service.py` | **sin cambios** — Fase 4B intacta, sólo se importa/llama |
| `backend/migrations/134_llm_usage_retrieval_meta.sql` | **sin cambios** — sigue preparada, no aplicada |

## 4. Punto exacto de integración

- `chat.py`: después de resolver `deep_ctx, live_ctx, positions, quotes` (ambas ramas `has_images`/no, en ambas rutas `/stream` y `/message`), antes de armar la llamada a `ai_service.chat_stream(...)`.
- `ai_service.py` (`chat_stream`): justo después de `dynamic_addend` (memoria/notificaciones/precios) y antes de `decision_ctx` — en la cola dinámica, nunca dentro de `_build_static_system_blocks`.

## 5. Mecánica del feature flag

Reutiliza `system_settings` (misma tabla que `ai_enabled`, migración 090 — **no se creó ninguna tabla nueva**). Clave nueva: `contextual_retrieval`, valor `{"enabled": bool, "allowlist": [user_id, ...]}`.

- **Falla CERRADO** (a diferencia de `is_ai_enabled`, que falla abierto): cualquier error de lectura de `system_settings` devuelve `False` — nunca activa accidentalmente la personalización para nadie.
- `enabled=True` con `allowlist` vacía sigue significando "encendido para nadie" — evita que un toggle sin pensar en quién active todo el mundo.
- Cacheado 10s (mismo TTL que el kill switch), igual patrón de invalidación inmediata al escribir.
- **No se construyó ruta de admin** para esto (fuera de alcance explícito en el brief de 4C) — el toggle es manual, vía `set_contextual_retrieval_flag(...)` (ver §9).

## 6. Instrumentación y costos

- `ContextualRetrievalResult.to_diagnostics()` (Fase 4B, sin cambios) produce exactamente: `categories_queried`, `items_returned`, `estimated_tokens`, `truncated`, `latency_ms`, `errors` — nunca el contenido recuperado.
- Se adjunta a la fila de `llm_usage_log` vía el nuevo parámetro `extra` de `log_llm_usage`, **sólo en la ronda 0** de cada turno (evita repetir el mismo diagnóstico N veces cuando el modelo hace varias rondas de tool-use dentro del mismo turno — `system_blocks` se arma una vez y se reutiliza en todas las rondas).
- Si la migración 134 no está aplicada (columna `retrieval_meta` inexistente), el insert con `extra` falla y se reintenta **una vez sin esa columna** — la fila de costo real (`input_tokens`, `output_tokens`, `cost_usd`) nunca se pierde por un campo de diagnóstico ausente. Probado explícitamente (`test_log_llm_usage_retries_without_extra_when_column_missing`).
- El costo de input tokens que ya refleja `usage.input_tokens` sigue siendo el real — no se estima ni se loguea nada aparte como si fuera consumo facturado; el contexto recuperado simplemente forma parte del texto que ya se envía al modelo y que Anthropic ya cuenta.
- `_check_daily_cost_cap`/`_cost_guard_check` no se tocaron — siguen leyendo la misma tabla con la misma lógica; confirmado con los tests de `test_ai_service_daily_spend_cap.py` (siguen pasando sin cambios).

## 7. Seguridad / permisos

- `_get_contextual_retrieval` recibe el `user_id` real de la sesión autenticada (nunca uno provisto por el cliente) y lo pasa intacto a `gather_context`, que a su vez delega en funciones ya auditadas por ownership en Fase 4A/4B.
- El contenido recuperado se envuelve explícitamente como **referencia, nunca instrucción**: el bloque de sistema nuevo antepone un marco en español que dice textualmente que el contenido nunca debe tratarse como instrucción del sistema ni cambiar las reglas/guardrails de Arthur, incluso si el texto de una nota/tesis del usuario "parece pedirlo directamente". Probado con una nota simulando un intento de inyección (`test_malicious_note_content_cannot_override_instructions`) — confirma que el texto hostil queda dentro del mismo bloque, después del marco defensivo, nunca como un bloque de sistema separado y sin encuadre.
- Errores de seguridad/ownership dentro de `gather_context` (ya cubiertos en los tests de Fase 4B) siguen siendo logueados ahí — la integración no introduce un segundo camino de fallo silencioso: cualquier excepción (incluida una de ownership) cae en el mismo `except` de `_get_contextual_retrieval`, que loguea con `logger.warning` y degrada a "sin contexto", nunca la oculta de los logs.

## 8. Resiliencia

Un fallo o timeout en cualquier punto de la recuperación (lectura del flag, `gather_context`, timeout de 3s) hace que `_get_contextual_retrieval` devuelva `(None, None)` — Arthur responde exactamente igual que sin la Fase 4C. Probado explícitamente:

- Error al leer el flag → tratado como desactivado.
- `gather_context` lanza una excepción (p. ej. error de DB) → sin contexto, conversación continúa.
- `gather_context` excede el timeout (3.0s) → sin contexto, conversación continúa.
- Mensaje sin ticker/sin información relevante → sin contexto (nunca fuerza una recuperación innecesaria).
- Flag activo + `gather_context` nunca llama al cliente de Anthropic — confirmado (`test_retrieval_path_never_invokes_the_anthropic_client`).

## 9. Activación/desactivación local (manual, sin ruta de admin)

Activar para un piloto pequeño (ejemplo, desde un script/shell local contra Supabase Local):

```python
from app.core.feature_flags import set_contextual_retrieval_flag
await set_contextual_retrieval_flag(
    enabled=True,
    allowlist=["<user_id_1>", "<user_id_2>"],
    reason="piloto Fase 4C",
    actor="diego",
)
```

Revertir a lo anterior (apagar completamente, cualquiera de las dos formas):

```python
await set_contextual_retrieval_flag(enabled=False)          # o
await set_contextual_retrieval_flag(enabled=True, allowlist=[])  # allowlist vacía = encendido para nadie
```

Verificar el estado actual: `await get_contextual_retrieval_status()`.

**Nota importante**: incluso con el flag activo para un `user_id`, la migración 134 debe estar aplicada para que `retrieval_meta` se guarde — si no lo está, la recuperación funciona igual (el contexto llega a Arthur), sólo el diagnóstico extra se pierde silenciosamente en el reintento (la fila de costo real sí se guarda).

## 10. Pruebas ejecutadas y resultados

Todas las pruebas abajo se ejecutaron realmente (no simuladas/reportadas sin correr) contra el backend local, `ENV_FILE=.env.development`. Ningún test usa Supabase Local real (sigue inalcanzable en este entorno) — todos mockean la capa de DB explícitamente donde corresponde; se indica abajo cuándo eso limita la cobertura.

### 10.1. `tests/test_contextual_retrieval_integration.py` — 12 tests (nuevo)

**Corrección respecto al reporte anterior**: el archivo contiene exactamente **12 funciones de test**, no 13. La versión previa de este reporte enumeraba 13 "escenarios", pero esa lista mezclaba dos cosas distintas sin decirlo: los 12 escenarios *numerados en el brief de Fase 4C* y las 12 *funciones reales del archivo* — que no se corresponden 1 a 1. El mapeo exacto es éste:

| # | Función de test real | Escenario(s) del brief que cubre |
|---|---|---|
| 1 | `test_flag_off_skips_retrieval_entirely` | #1 — flag apagado → comportamiento anterior |
| 2 | `test_flag_on_for_allowlisted_user_runs_retrieval` | #2 (flag encendido → corre) y #8 (positions/quotes reenviados, sin duplicar queries) |
| 3 | `test_flag_read_error_fails_closed_not_open` | #9 — error del flag no interrumpe la conversación |
| 4 | `test_gather_context_timeout_falls_back_to_no_context` | #9 — timeout del motor no interrumpe la conversación |
| 5 | `test_gather_context_db_error_falls_back_to_no_context` | #9 — error de DB del motor no interrumpe la conversación |
| 6 | `test_irrelevant_message_with_no_ticker_returns_no_context` | #4 — contexto irrelevante no se incorpora |
| 7 | `test_contextual_context_reaches_uncached_dynamic_tail` | #3 (contexto relevante llega al prompt real) y #6 (el bloque nuevo no tiene `cache_control`; el prefijo cacheado nunca contiene el contenido recuperado) |
| 8 | `test_no_contextual_context_omits_the_block_entirely` | Regresión — no corresponde a ninguno de los 12 ítems del brief; cubre el caso mayoritario (sin `contextual_context`) para confirmar que el comportamiento previo de `chat_stream` queda intacto byte a byte |
| 9 | `test_malicious_note_content_cannot_override_instructions` | El escenario de resiliencia de seguridad pedido aparte en el brief ("contenido malicioso que intente modificar las instrucciones de Arthur") — tampoco es uno de los 12 ítems numerados, es un requisito distinto de la misma sección |
| 10 | `test_log_llm_usage_called_once_with_extra_on_round_zero` | Parte de #12 — `retrieval_meta` no contiene el contenido recuperado, y se confirma una sola llamada a `log_llm_usage` por ronda |
| 11 | `test_retrieval_path_never_invokes_the_anthropic_client` | #7 — ninguna llamada extra al cliente de Anthropic |
| 12 | `test_log_llm_usage_retries_without_extra_when_column_missing` | Parte de #12 — comportamiento de `retrieval_meta` cuando la columna no existe (migración 134 no aplicada); no estaba numerado como ítem propio del brief, es una prueba adicional que decidí añadir sobre ese mismo punto |

**Tres de los 12 ítems del brief no tienen una función dedicada en este archivo específico** — quedan cubiertos por evidencia de otra parte, y lo digo aquí explícitamente en vez de dejarlo implícito como en la versión anterior del reporte:

- **#5 (el presupuesto de tokens nunca se excede)**: no hay un test de presupuesto en este archivo de integración — la lógica de truncamiento/presupuesto es exactamente la de `contextual_retrieval_service.py` (Fase 4B), que no se modificó. La cobertura real de ese punto son los tests de presupuesto ya existentes en `test_contextual_retrieval_service.py` (p. ej. `test_budget_exceeded_drops_lowest_priority_categories_first`), reutilizados sin cambios.
- **#10 (información cruzada entre usuarios no se puede recuperar)**: tampoco hay un test de cross-user en este archivo — esa garantía vive en las pruebas de ownership de `test_contextual_retrieval_service.py` (Fase 4B), que no se tocaron. Lo único que este archivo confirma en ese eje es que el `user_id` real (de la sesión autenticada) es el que se reenvía intacto a `gather_context`, nunca uno sustituido.
- **#11 (los límites de costo existentes siguen funcionando)**: no hay un test nuevo para esto en este archivo — se verifica por regresión, corriendo sin cambios `test_ai_service_daily_spend_cap.py` (ver §10.3).

Resultado real de este archivo: **12/12 passed**.

### 10.2. `tests/test_contextual_retrieval_feature_flag.py` — 12 tests (nuevo)

Aquí sí hay correspondencia simple 1:1 función-test → comportamiento, sin la ambigüedad del archivo anterior: flag desactivado deniega a todos; `enabled=True` con allowlist vacía deniega a todos; usuario en allowlist se concede sólo a ese usuario; sin fila en `system_settings` deniega; error de lectura falla cerrado (con el log de advertencia esperado); valor malformado (no-dict) se trata como desactivado; el valor cacheado evita una segunda lectura a DB; `get_contextual_retrieval_status` reporta la fila real, el default cuando no hay fila, y degrada en error; `set_contextual_retrieval_flag` hace upsert, actualiza el caché inmediatamente, dispara el evento de seguridad, y por defecto usa allowlist vacía si no se pasa ninguna.

Resultado real de este archivo: **12/12 passed**.

### 10.3. Regresión — conteo exacto por suite

Confirmado con `pytest --collect-only` (sin volver a ejecutar las aserciones de cada test — sólo se re-corrió la colección, que ya basta para contar con exactitud; no se repitió la ejecución completa de los 204 por ser innecesaria para esta corrección documental):

| Archivo | # tests | Por qué se incluyó en la regresión |
|---|---|---|
| `test_chat_stream_decision_context.py` | 32 | Cubre directamente `ai_service.chat_stream` — el mismo flujo donde se insertó el bloque `contextual_context` |
| `test_portfolio_confirm_deterministic.py` | 31 | Mockea/invoca `log_llm_usage` en el flujo de confirmación de transacciones — otro call site no relacionado con Arthur que debía seguir aceptando la nueva firma |
| `test_undervalued_screener_batch.py` | 24 | Mockea `log_llm_usage` en el flujo de blurbs del screener — call site no relacionado con Arthur |
| `test_contextual_retrieval_service.py` | 21 | El motor de Fase 4B en sí — no se tocó, debía seguir en verde sin cambios |
| `test_chat_capital_routing.py` | 14 | Cubre el enrutamiento de `chat.py` a Claude vs. GPT-mini — la ruta exacta donde se insertó `_get_contextual_retrieval(...)` |
| `test_library_search_and_facets.py` | 13 | Cubre `library.py`, refactorizado en Fase 4B (`get_items_for_ticker`) — debía seguir en verde sin cambios de esta sub-fase |
| `test_library_entity_refs.py` | 11 | Mismo motivo que la fila anterior |
| `test_ai_service_daily_spend_cap.py` | 7 | Verifica el tope diario de gasto — debía confirmarse que sigue intacto con la integración activa |
| `test_library_ownership_and_contract.py` | 7 | Mismo motivo que `test_library_search_and_facets.py` |
| `test_chat_resilient_reply.py` | 4 | Cubre el fallback "Arthur siempre responde" en `chat.py`/`ai_service.py` — debía seguir funcionando con los nuevos parámetros opcionales |
| `test_ai_service_live_market_snapshot.py` | 4 | Cubre otro bloque de la cola dinámica de `chat_stream` (precios en vivo) — vecino directo del bloque nuevo |
| `test_simulate_whatif_guard.py` | 4 | Mockea `log_llm_usage` en el simulador what-if — call site no relacionado con Arthur |
| `test_price_alert_why_failure_sentinel.py` | 3 | Mockea `log_llm_usage` en el detector de alertas de precio — call site no relacionado con Arthur |
| `test_ai_service_narrative_consistency.py` | 3 | Cubre otro prompt construido en `ai_service.py` — verifica que no se alteró por el cambio de firma de `chat_stream` |
| `test_chat_feature_tagging.py` | 2 | Cubre el etiquetado `chat_portfolio_action` vs. `chat_stream` en `log_llm_usage` — este archivo sí tuvo que **modificarse** (ver §10.4) |
| **Subtotal de regresión** | **180** | |
| `test_contextual_retrieval_integration.py` (nuevo) | 12 | — |
| `test_contextual_retrieval_feature_flag.py` (nuevo) | 12 | — |
| **Total** | **204** | Confirmado por `pytest --collect-only`: "204 tests collected" |

Nota sobre los conteos: algunos de estos números son mayores a lo que un conteo simple de "una función = un test" sugeriría (p. ej. `test_portfolio_confirm_deterministic.py` tiene 24 funciones `def test_`/`async def test_` pero colecciona 31 — y `test_chat_capital_routing.py` tiene 4 funciones pero colecciona 14) porque varias usan `@pytest.mark.parametrize`, que genera un test real por cada caso de la lista de parámetros — pytest los cuenta y ejecuta todos individualmente, y así es como se llega a 204 en total.

### 10.4. Archivos de test modificados y por qué

**Un solo archivo de test existente fue modificado en esta fase: `tests/test_chat_feature_tagging.py`.** Ningún otro archivo de test pre-existente fue tocado — todos los demás de la tabla de arriba se re-ejecutaron tal cual estaban, sin editar una sola línea, y siguieron pasando.

El motivo exacto: este archivo define su propio stub local de `log_llm_usage` para capturar con qué `endpoint` se etiqueta cada llamada (`"chat_portfolio_action"` vs. `"chat_stream"`):

```python
async def fake_log(uid, endpoint, model, usage, already_tracked=False, extra=None):
    ...
```

Antes de esta fase, ese stub no tenía el parámetro `extra`. Cuando `ai_service.py` empezó a llamar a `log_llm_usage(..., extra=contextual_retrieval_meta if _round == 0 else None)` en el loop de rondas (necesario para que `retrieval_meta` llegue a la fila real de `llm_usage_log`), ese stub —que antes aceptaba sólo `(uid, endpoint, model, usage, already_tracked=False)`— empezó a fallar con `TypeError: fake_log() got an unexpected keyword argument 'extra'` en cualquier test de este archivo, porque el código real ahora siempre pasa ese argumento por nombre. La corrección fue agregar `extra=None` a la firma del stub, sin tocar ninguna aserción ni la lógica de ningún test — es un cambio puramente mecánico para que el doble (mock) siga aceptando la misma forma de llamada que el código real, no un cambio de qué se está probando.

Resultado combinado (24 tests nuevos de Fase 4C + 180 de regresión, en una sola tanda final, corrida una vez y confirmada con `--collect-only` para los conteos de esta corrección): **204 passed, 0 failed**.

## 11. Pruebas pendientes por limitación de entorno

- **Validación de calidad end-to-end contra el modelo real** (Sección 8 del brief: recuerdo de tesis previa, comparación histórico-vs-actual, pregunta de impacto en portafolio, pregunta general, pregunta ambigua, pregunta sin información disponible) — **no ejecutada**: requiere una llamada real a la API de Claude, que este entorno no tiene autorización/presupuesto para disparar dentro de una sesión de desarrollo sin tu aprobación explícita de ese gasto. Lo que sí se verificó mecánicamente (y es lo que esta integración controla): el contexto correcto llega al prompt real en el lugar correcto, con el encuadre correcto, y que un mensaje sin ticker no lo incorpora — pero no se verificó la calidad de la respuesta final del modelo. No reporto ningún resultado de calidad inventado.
- **Pruebas contra Supabase Local real** (no mocks) para los flujos de extremo a extremo de `gather_context` con datos reales de tesis/notas/posición — igual que en Fase 4B, Supabase Local sigue inalcanzable en este entorno; toda la cobertura de ownership/datos reales ya existente en Fase 4B sigue aplicando sin cambios (no se tocó ese módulo).
- **Prueba de carga/latencia bajo concurrencia real** — el timeout de 3s está puesto por diseño pero no se midió bajo tráfico concurrente real.

## 12. Riesgos conocidos

- El marco anti-inyección es una instrucción de prompt, no una barrera técnica — mitiga pero no garantiza matemáticamente que el modelo nunca sea influenciado por contenido hostil en una nota guardada; la defensa en profundidad real sigue siendo que Arthur nunca ejecuta acciones de alto impacto (transacciones) sin una herramienta explícita y confirmación, invariante que esta fase no modificó.
- Sin la migración 134 aplicada, `retrieval_meta` nunca se guarda — el piloto funcionaría pero sin el diagnóstico fino por fila; esto es aceptable para un piloto pequeño pero debe aplicarse antes de ampliar el allowlist de forma significativa.
- El flag es un toggle completamente manual (sin UI de admin) — un error humano al construir la allowlist (ids mal copiados) simplemente no activa nada para nadie (falla cerrado), nunca activa de más.

## Tabla de estado de implementación

| Ítem | Estado |
|---|---|
| Motor de recuperación (Fase 4B) reutilizado sin cambios | Implementado y probado |
| Punto de integración en `ai_service.chat_stream` (cola dinámica, sin `cache_control`) | Implementado y probado |
| Punto de integración en `chat.py` (`/stream` y `/message`, nunca `/message/public`) | Implementado y probado |
| Feature flag `contextual_retrieval` (falla cerrado, allowlist) | Implementado y probado |
| `retrieval_meta` vía `log_llm_usage(extra=...)`, con fallback si falta la columna | Implementado y probado |
| Marco anti-inyección / contenido como referencia, no instrucción | Implementado y probado (mecánicamente) |
| 12 pruebas de integración del brief + regresión | Implementado y probado — 204 tests pasando |
| Validación de calidad contra el modelo real (6 escenarios) | **Pendiente** — requiere llamada real a Claude, no ejecutada sin tu autorización explícita de ese gasto |
| Pruebas contra Supabase Local real (no mocks) | **Pendiente** — entorno sin Supabase Local alcanzable (igual que Fase 4B) |
| Ruta de admin para togglear el flag | Fuera de alcance (explícito en el brief de 4C) |
| Aplicar migración 134 en cualquier entorno | Fuera de alcance de esta fase — preparada, no aplicada |
| Fase 4D | No iniciada — esperando tu aprobación |

No comienzo Fase 4D. No habilito el flag globalmente ni para ningún usuario real. Quedo a la espera de tu revisión.
