# Nuvos Vault — Fase A: Validación técnica final (previa a autorizar Fase B)

Alcance de este documento: respuesta a la solicitud de validación adicional sobre el cierre de Fase A. **No se modificó código, no se modificaron ni aplicaron migraciones, no se inició Docker, no se creó ningún proyecto Supabase, no se tocó producción, no se ejecutó backfill, no se implementó nada de Fase B, no hubo commits/pushes/deploys.**

---

## 1. Validación PostgreSQL

### Qué se investigó

Se relevó la máquina (solo lectura, ningún proceso fue iniciado ni detenido) buscando una instancia PostgreSQL ya disponible y utilizable sin instalar infraestructura nueva:

| Opción | Estado encontrado | Utilizable ahora mismo |
|---|---|---|
| `/Library/PostgreSQL/16` (instalación tipo EnterpriseDB, corriendo) | **Ya está corriendo** (checkpointer, walwriter, autovacuum activos) | **No** — requiere credenciales del usuario `postgres` que no tengo. No intenté adivinarlas ni forzar el acceso: habría sido un intento de acceso no autorizado a una instancia cuyo propósito en esta máquina no conozco (puede alojar datos de otros proyectos ajenos a Nuvos). |
| `postgresql@14` (Homebrew) | Instalado pero **no corriendo** (`brew services list` lo muestra en estado `error`) | No sin iniciar un servicio — justo lo que tu restricción prohíbe sin autorización explícita. |
| Supabase CLI 3.7.0 nativo, `stack start --exclude ...` solo DB | Investigado en Fase 5.1C, nunca ejecutado | No sin iniciar un servicio nuevo — misma restricción. |
| Postgres.app 16 | Instalado, cuenta como la misma instancia `/Library/PostgreSQL/16` de arriba (incluso puede ser la misma) | No, mismo motivo que la fila 1. |
| Supabase Cloud (proyecto aislado de prueba) | — | Explícitamente prohibido por tu restricción ("no crear proyectos Supabase"). |

**Conclusión de esta sección: no existe hoy una instancia PostgreSQL que pueda usar sin (a) adivinar credenciales de un servicio ajeno, cosa que no voy a hacer, o (b) iniciar un servicio nuevo, cosa que tu mensaje prohíbe sin autorización separada. Por lo tanto, no se realizó validación en vivo contra PostgreSQL real.**

### Alternativas disponibles para una futura autorización (ninguna ejecutada)

Ordenadas de más a menos aislada/segura:

1. **`initdb` + `pg_ctl` en un directorio temporal del scratchpad, puerto no estándar (ej. 5544), solo `localhost`.** Usa los binarios de Homebrew `postgresql@14` ya instalados (no instala nada nuevo), no es un "servicio" del sistema (no usa `brew services`, no sobrevive a un reinicio, no afecta ninguna instalación existente), se destruye por completo al terminar (`pg_ctl stop` + `rm -rf` del directorio). Es la opción más barata y más aislada: cero interacción con cualquier Postgres/Supabase ya existente en la máquina.
2. **Supabase CLI 3.7.0, `supabase stack start --runtime native --exclude rest,auth,realtime,storage,functions,studio,mail,analytics,pooler`** (investigado en Fase 5.1C, nunca ejecutado). Ventaja: usa exactamente la misma versión de Postgres y extensiones que el Supabase real del proyecto (más fiel al comportamiento de producción, incluyendo el esquema `auth` que las migraciones 135 referencian vía FK). Desventaja: ya se detectó presión de memoria (WARN) en esta máquina durante esa investigación — habría que repetir el chequeo de recursos antes de iniciar nada.
3. **Homebrew `postgresql@14` como servicio** (`brew services start postgresql@14`) apuntando a su propio data dir por defecto. Técnicamente más simple, pero es un servicio persistente del sistema (sobrevive a reinicios si no se detiene explícitamente) — menos aislado que la opción 1.

**Recomendación si decides autorizar esto**: la opción 1 (initdb+pg_ctl desechable en scratchpad) es la que ofrece el aislamiento más estricto con la menor huella — ninguna interacción con nada que ya exista en la máquina, y queda garantizado que se puede destruir por completo sin dejar rastro.

---

## 2. Confiabilidad de `vault_events_service.log_vault_event()`

### Qué pasa en cada escenario (lectura de código, sin ejecutar nada)

| Escenario | Qué ocurre hoy |
|---|---|
| **La inserción falla** (ej. la tabla no existe, una violación de constraint, un error de red no transitorio) | La excepción es atrapada por el `except Exception` genérico, se registra con `logger.warning(...)`, y la función retorna `None` normalmente. **El llamador nunca se entera** — su propia acción (guardar la nota, crear la tesis, etc.) ya se completó antes de llamar a `log_vault_event`, así que esa acción principal queda intacta, pero la fila en `vault_events` simplemente no existe. No hay reintento automático. |
| **La petición termina inesperadamente** (el proceso se cae, el worker se recicla) mientras `log_vault_event` está en vuelo | Como se `await`ea directamente (no es una tarea de `asyncio.create_task()` desatendida), si el proceso muere a mitad del `await`, **no queda ningún estado parcial**: o el INSERT/UPSERT llegó a confirmarse en Postgres antes de que el proceso muriera (fila completa), o no llegó (ninguna fila). No hay escritura a medias posible porque Postgres es transaccional por fila. |
| **Hay un timeout** | `run_query()` (en `app/core/database.py`) reintenta hasta 3 veces solo ante errores de conexión transitorios reconocidos; agotados los reintentos, la excepción se propaga hacia arriba y es atrapada igual por el `except Exception` de `log_vault_event` — se registra el warning y se descarta. Mismo resultado que "la inserción falla": la fila de índice no se crea, pero nada rompe la respuesta al usuario. |
| **Se reintenta una operación** (el propio llamador vuelve a invocar `log_vault_event` para el mismo evento lógico) | **Con `dedup_key`**: seguro — el segundo intento hace `UPSERT ... ON CONFLICT (user_id, dedup_key)`, actualiza la misma fila, nunca duplica. **Sin `dedup_key`** (el caso por defecto si el llamador no lo provee): el segundo intento hace un `INSERT` nuevo — **no es idempotente**, puede crear una fila duplicada en el Timeline. Esto es un comportamiento heredado deliberadamente documentado en `run_query()`: "for a plain .insert() ... the rare case where the write actually committed on the server but the response was lost before we saw it would duplicate the row on retry" — ese trade-off ya existe en el resto del proyecto (chat history, decisions, events) y `vault_events` lo hereda igual cuando no se usa `dedup_key`. |
| **El evento original existe, pero el registro de Vault no** | Este es exactamente el estado esperado y aceptado por el diseño cuando `log_vault_event` falla silenciosamente (o cuando, en el futuro, un call site de Fase B simplemente nunca llama a la función por un bug). `vault_events` es un **índice**, no la fuente de verdad: el evento real (la nota en `library_items`, la versión de tesis en `user_investment_theses`, la decisión en `investment_decisions`, etc.) sigue existiendo íntegro en su propia tabla. Lo único perdido es que ese evento no aparece en el Timeline del Vault hasta que algo lo reconstruya — ninguna pérdida de datos real del usuario, solo una laguna en el índice. |

### Idempotencia vs. garantía de persistencia — la distinción pedida

- **Idempotencia** (lo que `dedup_key` sí da, cuando se usa): si la MISMA escritura lógica se repite N veces (por un reintento del propio llamador, o por el timeout-con-respuesta-perdida que `run_query` documenta), el resultado final es como máximo **una** fila — nunca duplicados. No dice nada sobre si la escritura llegó a ocurrir alguna vez.
- **Garantía de persistencia / entrega** (lo que `vault_events_service.py` **NO** da hoy): no hay ningún mecanismo que asegure que, si el llamador invoca `log_vault_event` una sola vez y esa llamada falla (por cualquiera de los escenarios de la tabla de arriba), el evento *eventualmente* termine existiendo en `vault_events`. Hoy, una falla real es: se registra un `logger.warning`, y ahí termina — nada vuelve a intentarlo.

Es decir: lo que existe hoy es "a lo sumo una vez, sin duplicados" (idempotencia) para cuando sí se reintenta con `dedup_key`; lo que falta es "al menos una vez, eventualmente" (persistencia garantizada) para cuando no se reintenta nunca o se reintenta sin `dedup_key`. Esto es consistente con — y ya fue reconocido explícitamente — en el reporte de cierre de Fase A como limitación pendiente, no resuelta aún.

### Propuesta de recuperación de eventos para Fase B (sin implementar nada ahora)

No se propone un outbox transaccional ni un worker nuevo en este momento — ambos son infraestructura adicional que tu autorización de Fase A pidió evitar mientras no sea estrictamente necesaria. Tres capas, de más simple a más robusta, pensadas para evaluarse (no construirse) en el diseño de Fase B:

1. **Reconciliación por "replay" desde las tablas fuente (recomendada como base).** Cada evento real ya vive de forma durable en su propia tabla (`library_items`, `user_investment_theses`, `investment_decisions`, `vault_links`, `investment_graph_events`...). Un job periódico (reutilizando el patrón de scheduler que ya existe en `worker.py`) recorre cada tabla fuente filtrando por `created_at`/`updated_at` posterior a la última marca de agua de reconciliación, y hace `UPSERT` hacia `vault_events` con el mismo `dedup_key` determinístico que usaría el call site normal. No requiere cola ni worker nuevo — reutiliza las tablas fuente como el "log" de recuperación. Costo: una query adicional periódica por tabla fuente, no por evento individual.
2. **Outbox transaccional (más robusto, más caro — no recomendada para Fase B todavía).** Escribir la fila de `vault_events` en la MISMA transacción que la acción original, vía una función de Postgres (RPC) que inserte en ambas tablas atómicamente. Daría atomicidad real evento-por-evento, pero el cliente Supabase/PostgREST que usa el proyecto no soporta transacciones multi-tabla de forma nativa — requeriría escribir y mantener funciones RPC nuevas para cada módulo que capture eventos, justo la "infraestructura excesiva" que la autorización de Fase A pidió evitar mientras no haga falta.
3. **Vigilancia de deriva (complementaria, no sustituta).** Un chequeo periódico barato que compare el conteo de filas reales por módulo fuente contra el conteo correspondiente en `vault_events`, y alerte si la brecha crece de forma sostenida — no repara nada por sí sola, pero daría visibilidad temprana de si la Opción 1 está fallando silenciosamente en algún módulo.

**Recomendación**: Opción 1 como mecanismo principal de Fase B, con la Opción 3 como red de monitoreo barata adicional. La Opción 2 queda documentada como posibilidad futura si la Opción 1 demuestra ser insuficiente, pero no se recomienda construirla todavía.

---

## 3. Seguridad — reconfirmación

Se releyó íntegro `vault_links_service.py` (todas sus funciones: `create_link`, `_resolve_target`, `list_links_for_item`, `list_links_for_target`, `delete_link`) y `vault_events_service.py`, y se trazó el único call site externo real de `list_links_for_target` (`contextual_retrieval_service._fetch_vault_relaciones`, línea 413: `thesis["id"]` — confirmado que siempre proviene de una tesis ya resuelta para ese mismo `user_id` en `_fetch_thesis_vigente`, nunca de un valor externo sin verificar).

**Confirmado:**
- Toda lectura y escritura en ambos servicios filtra por `user_id` — `create_link`, `_resolve_target`, `list_links_for_item`, `list_links_for_target`, `delete_link`, `log_vault_event`, `list_vault_events`, `toggle_favorite`, `set_archived`, `search_library_items`.
- `delete_link` filtra por `id` Y `user_id` simultáneamente — imposible borrar el vínculo de otro usuario.
- `vault_links.from_item_id` tiene `ON DELETE CASCADE` hacia `library_items` (migración 133) — al borrar un ítem de biblioteca, sus vínculos desaparecen automáticamente, sin dejar referencias colgantes hacia ese lado.
- `vault_links.to_ref` (apunta a `user_investment_theses` o `user_financial_goals`) **no** tiene FK — por diseño, documentado en la migración 133, porque es polimórfico. Si el destino se borra, el vínculo queda "colgante" pero `_resolve_target` ya resuelve ese caso a `None` sin lanzar error y sin filtrar nada (ese es precisamente el comportamiento que se verificó con el test de fuga, ahora invertido para confirmar que ya no filtra).

**Punto nuevo que esta reaudición deja explícito, pedido específicamente en tu mensaje ("referencias a entidades eliminadas o pertenecientes a otros usuarios")**: `vault_events.entity_id` **tampoco tiene FK** (no puede, es polimórfico igual que `to_ref`), y si la entidad original se borra, la fila de `vault_events` queda con una referencia colgante — pero **hoy ningún código de Fase A resuelve `entity_id` hacia la tabla original para traer contenido en vivo**. `list_vault_events()` solo devuelve las columnas ya desnormalizadas en el momento de la escritura (`title`/`description`/`metadata`) — no hace ningún join ni lookup adicional. Esto significa que, con el código que existe hoy, **no hay superficie de fuga posible a través de `entity_id`**, simplemente porque nada lo resuelve todavía. Esa disciplina (reverificar ownership contra la tabla original antes de resolver `entity_id`, exactamente como ya hace `_resolve_target`) queda documentada en el módulo como obligatoria para el primer código de Fase B que sí resuelva `entity_id` hacia contenido real — hoy es una regla de diseño anticipada, no una protección ya ejercitada por ningún test, porque no hay ningún código que la necesite todavía.

**Pruebas que cubren esto:**
- `tests/test_vault_links_contextual_retrieval_leak.py` — confirma que la fuga histórica ya no ocurre (62→75 en conjunto con el resto de la suite).
- `tests/test_vault_events_service.py` — `test_toggle_favorite_is_a_noop_against_another_users_item`, `test_set_archived_is_a_noop_against_another_users_item`, `test_list_vault_events_never_returns_another_users_rows` — las tres pasan.

Reconfirmado con una ejecución fresca de la suite completa:
```
ENV_FILE=.env.development ./venv/bin/python3 -m pytest \
  tests/test_vault_links_service.py \
  tests/test_vault_links_contextual_retrieval_leak.py \
  tests/test_contextual_retrieval_service.py \
  tests/test_contextual_retrieval_integration.py \
  tests/test_contextual_retrieval_feature_flag.py \
  tests/test_vault_events_service.py -q
```
**75 passed, 2 warnings** (warnings preexistentes, no relacionados).

---

## 4. Auditoría final

**Validación PostgreSQL real**: no realizada — no existe una instancia accesible sin credenciales que no tengo o sin iniciar un servicio nuevo (ambas cosas fuera de lo autorizado en este mensaje). Alternativas presentadas en la sección 1, ninguna ejecutada.

**Archivos y migraciones revisados en esta ronda** (solo lectura — ninguno modificado):
- `backend/app/services/vault_events_service.py`
- `backend/app/services/vault_links_service.py` (íntegro, las 5 funciones)
- `backend/app/services/contextual_retrieval_service.py` (trazado del call site de `list_links_for_target`)
- `backend/app/core/database.py` (`run_query`, para el análisis de reintentos/timeouts)
- `backend/migrations/133_vault_links.sql`, `135_vault_events.sql`, `136_library_items_favorites_search.sql`

**Pruebas ejecutadas**: la suite completa de `vault_links`/`contextual_retrieval`/`vault_events` — **75 passed**, sin regresiones, ninguna prueba nueva añadida en esta ronda (no se modificó código ni tests, solo se re-ejecutaron los existentes).

**Limitaciones que siguen pendientes:**
1. Sin validación contra PostgreSQL real — las migraciones 135/136 y el full-text search solo fueron revisadas manualmente y probadas contra dobles en memoria.
2. `log_vault_event()` sin `dedup_key` no es idempotente ante reintentos (riesgo de duplicado heredado del trade-off ya documentado en `run_query`).
3. No existe garantía de persistencia ante fallo real (solo logging + descarte silencioso) — la Opción 1 de recuperación (sección 2) está propuesta pero no implementada.
4. La disciplina de reverificación de ownership sobre `entity_id` en `vault_events` es una regla de diseño documentada, no código ejercitado por ningún test todavía, porque ningún lector de Fase A resuelve `entity_id` hacia contenido real.

**Recomendación técnica para Fase B**: el diseño y las pruebas de Fase A son sólidos para lo que cubren (aislamiento cross-user, idempotencia condicionada a `dedup_key`, no-ops seguros en escritura). Antes de construir capturas de eventos reales en Fase B, recomendaría — como primer paso de esa fase, no de esta — autorizar específicamente la opción 1 de la sección 1 (instancia PostgreSQL desechable en scratchpad) para correr las migraciones 135/136 contra un motor real al menos una vez, y diseñar el mecanismo de reconciliación (opción 1 de la sección 2) junto con el primer módulo que empiece a llamar `log_vault_event()`, en vez de dejarlo para después.

Me detengo aquí, como pediste.
