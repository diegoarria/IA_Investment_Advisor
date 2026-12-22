# NUVOS VAULT — D.7.2: Event Reliability & Capture Architecture

**Modalidad:** diagnóstico y diseño exclusivamente. No se modificó código, no se creó ninguna migración, no se tocó Supabase, no se ejecutó ninguna reconciliación/backfill/scheduler, no se modificó Arthur, no hubo commits/pushes/deploys.

---

## 1. Estado actual

El mecanismo de reconciliación (`vault_reconciliation_service.py`, Fase B/B.1) es **mucho más sofisticado de lo que D.6 dejó ver** — no es un simple job pendiente de conectar, es un diseño ya maduro: escaneo hacia adelante por keyset `(timestamp, id)`, una ventana de seguridad de 60s que nunca deja que el watermark adelante sobre una transacción que pudo comprometerse tarde, una ventana de solapamiento de 10s que reprocesa de forma segura (vía `dedup_key` idempotente) cualquier fila que cayó justo en el borde, y un barrido de "prune" cíclico (nunca termina, vuelve a empezar) para detectar borrados que un escaneo por timestamp nunca podría ver. El código en sí ya reconoce y documenta su propio límite honesto: la ventana de 60s no es una garantía incondicional para un retraso arbitrariamente largo — eso ya está escrito en su docstring, no es un hallazgo nuevo de esta auditoría.

**Lo que sí falta, confirmado por lectura directa de código (no asumido):**

1. **No está programado en ningún scheduler.** `reconcile_all()` no aparece en `worker.py`. El scheduler real del proyecto es `AsyncIOScheduler` de APScheduler, corriendo en un único proceso separado (`worker: python worker.py`, distinto del proceso `web` que corre con 4 workers Gunicorn/Uvicorn) — confirmado por el `Procfile`. Esto importa para el diseño: al ser un solo proceso, el `max_instances=1` por defecto de APScheduler ya evita que dos corridas del mismo job se solapen, sin necesidad de un lock distribuido.

2. **Gap real no documentado en D.6: solo existen 3 de las funciones `reconcile_*` que el propio módulo dice cubrir.** El docstring del archivo afirma que la reconciliación recupera "(b) rows from direct-capture sources (`user_investment_theses`, `user_financial_goals`) that WERE supposed to get a vault_events row at write time but didn't" — pero **no existe ninguna función `reconcile_user_investment_theses` ni `reconcile_user_financial_goals`** en el archivo. Solo están implementadas `reconcile_investment_decisions`, `reconcile_investment_graph_events` y `reconcile_library_items`. Es decir: si `log_vault_event` falla silenciosamente en `create_thesis_version` o en `add_goal`, hoy **no hay ningún mecanismo de recuperación** para esos dos eventos — contradice lo que el propio módulo documenta como su alcance.

3. **Los 3 eventos que sí dependen de reconciliación today (`watchlist_added`, `watchlist_removed`, `valuation_viewed`) heredan una fragilidad previa, anterior a Vault:** su fuente real, `investment_graph_service.log_event`, se invoca en 3 call sites (`watchlist.py` x2, `screener.py` x1) envuelta en `asyncio.create_task(...)` — fire-and-forget por diseño explícito y documentado de ese módulo ("so a logging failure can never surface to the user"), ya en producción para 4 consumidores reales (Bitácora, Wrapped, Monthly Report, compute_metrics) desde antes de que Vault existiera. Esto significa que la reconciliación de Vault para estos 3 tipos no puede ser más confiable que su propia fuente — si `investment_graph_events` nunca recibió la fila (porque la tarea desacoplada se perdió), no hay nada que reconciliar.

---

## 2. Matriz de los ocho eventos

| Evento | Fuente de verdad | Función que escribe la fuente | Mecanismo actual de captura hacia Vault | ¿Puede perderse? | ¿Puede duplicarse? | ¿Info suficiente? | Qué debe pasar si falla |
|---|---|---|---|---|---|---|---|
| `thesis_created` / `thesis_reviewed` | `user_investment_theses` | `create_thesis_version` (`thesis_engine.py:273-320`) | **Captura directa**, `await log_vault_event(...)` en la misma función, línea 312-314, inmediatamente después del insert exitoso | Sí — `log_vault_event` nunca lanza (lo documenta su propio módulo), así que un fallo queda silencioso. **No hay reconciliación de respaldo hoy** (gap #2 de §1) | No — `log_vault_event` no recibe `dedup_key` en esta llamada (a confirmar en código; si no lo tiene, un reintento manual del caller sí podría duplicar, aunque no hay reintento automático aquí) | Sí — la fila recién insertada tiene todo (ticker, version, id) | La tesis ya existe de forma durable en `user_investment_theses`; el fallo solo afecta el índice de Timeline. Debe quedar logueado (`logger.warning`, ya ocurre) y recuperable por una reconciliación futura — que hoy no existe para esta fuente (ver Fase 3). |
| `financial_goal_created` | `user_financial_goals` | `add_goal` (`profile_financial.py:91-128`) | **Captura directa**, `await log_vault_event(...)` línea 115-116, después del insert | Igual que arriba: silencioso si falla, **sin reconciliación de respaldo** hoy | No (mismo razonamiento) | Sí | Igual que arriba — recuperable solo si se añade `reconcile_user_financial_goals` (Fase 3) |
| `investment_decision_logged` | `investment_decisions` | `_log_decision` (`decisions.py:82-105`) | **Solo reconciliación** — `_log_decision` nunca llama `log_vault_event`. `reconcile_investment_decisions` (keyset forward scan, `dedup_key=f"investment_decisions:{id}"`) es el único camino | No de forma permanente — mientras la reconciliación corra periódicamente, la fuente (`investment_decisions`) es durable y siempre recuperable. Hoy: sí puede "perderse" indefinidamente porque reconciliación no corre nunca | No — `dedup_key` idempotente por fila (`investment_decisions:{id}`) hace que reprocesar sea un no-op | Sí — la fila tiene `action`, `ticker`, `trigger`, `created_at`; el reconciliador deliberadamente excluye `notes`/`thesis` (texto libre potencialmente sensible) | Sin cambios necesarios en el mecanismo — solo necesita que `reconcile_all()` corra. También tiene `prune_deleted_investment_decisions` para borrados (`delete_decision`/`delete_all_decisions` sí tienen ruta de borrado real) |
| `watchlist_added` | `investment_graph_events` (evento `watchlist_add`) | `add_to_watchlist` (`watchlist.py:416-480`) → `investment_graph_service.log_event` | **Doble indirección vía reconciliación**: `watchlist.py` escribe a `investment_graph_events` (fire-and-forget, `asyncio.create_task`), y solo entonces `reconcile_investment_graph_events` lo indexa a `vault_events` | **Sí, en dos puntos**: (1) la escritura original a `investment_graph_events` es fire-and-forget — si la tarea se pierde (proceso termina antes de que corra), el evento nunca existió en ningún lado; (2) aun si existe, sin reconciliación corriendo nunca llega a Vault | No — `dedup_key=f"investment_graph_events:{row['id']}"` | Sí (ticker, payload con `name`) | El punto (1) es un riesgo preexistente de `investment_graph_service` que Vault no puede arreglar sin tocar ese módulo (fuera de alcance aquí); el punto (2) se arregla programando `reconcile_all()` |
| `watchlist_removed` | `investment_graph_events` (evento `watchlist_remove`) | `remove_from_watchlist` (`watchlist.py:515-527`) → `investment_graph_service.log_event` | Igual que `watchlist_added` | Igual que `watchlist_added` | No (mismo `dedup_key` idempotente) | Sí | Igual que `watchlist_added` |
| `valuation_viewed` | `investment_graph_events` (evento `thesis`, relabeled en la capa Vault) | `_log_thesis_event` (`screener.py:4342`) → `investment_graph_service.log_event` | Igual patrón: fire-and-forget hacia `investment_graph_events`, luego reconciliación lo relabel a `valuation_viewed` sin tocar el dato original (los 4 consumidores reales de `investment_graph_events` — Bitácora, Wrapped, Monthly Report, compute_metrics — no ven ningún cambio) | Igual que `watchlist_added`/`removed` | No | Sí (ticker, `margin_of_safety_pct`, `composite_score`, etc. en el payload, aunque el reconciliador solo usa `name` del payload) | Igual — arreglar (2) programando `reconcile_all()`; (1) queda fuera de este alcance |
| `vault_item_saved` | `library_items` | `save_item` (`library.py:215-264`) | **Solo reconciliación** — `save_item` nunca llama `log_vault_event` directamente (deliberado: así se evita duplicar el mismo "guardado" como evento de `investment_graph_events.vault_item_saved` *y* como `vault_events.vault_item_saved` — el reconciliador lo indexa una sola vez, desde `library_items` directamente) | No de forma permanente, mismo razonamiento que `investment_decision_logged`: la fuente es durable, solo falta que la reconciliación corra | No — `dedup_key=f"library_items:{id}"` | Sí (title, item_type, ticker) | Sin cambios de mecanismo — solo necesita `reconcile_all()` corriendo. Tiene `prune_deleted_library_items` (`delete_item` sí borra de verdad) |

**No se inventó ningún escritor ni evento** — cada fila de la tabla está anclada a una línea de código real, leída en esta auditoría, no asumida de la sesión anterior.

---

## 3. Arquitectura recomendada

| Criterio | A. Captura directa pura | B. Reconciliación programada pura | C. Híbrida (directa + reconciliación como red de seguridad) |
|---|---|---|---|
| Consistencia | Alta si nunca falla; nula si falla (sin red de respaldo) | Alta eventualmente, nunca en tiempo real | Alta en ambos sentidos: tiempo real cuando todo va bien, eventual cuando algo falla |
| Idempotencia | Requiere `dedup_key` en cada call site igualmente | Ya resuelta por diseño (`dedup_key` por fila de origen) | Igual — ambos caminos deben compartir el mismo `dedup_key` determinista por fila de origen, nunca por "ahora" |
| Latencia | Inmediata | Depende del intervalo del job (minutos) | Inmediata en el camino feliz; minutos en el camino de recuperación — igual que hoy para `thesis_created`/`financial_goal_created` |
| Complejidad | Baja por evento, pero multiplicada por cada call site que puede fallar de formas distintas (`watchlist.py` usa fire-and-forget, `decisions.py`/`library.py` no tienen ningún capture hoy) | Ya construida y ya probada en 3/5 fuentes — solo falta extenderla a las 2 que faltan y programarla | Más código total, pero cada pieza ya existe o sigue un patrón ya usado — no es complejidad nueva, es completar un patrón parcial |
| Recuperación ante fallos | Ninguna, salvo que también se construya un mecanismo de reconciliación — en cuyo caso ya es la opción C | Total, pero con latencia | Total, con latencia solo en el camino de recuperación |
| Riesgo de duplicación | Bajo si se usa `dedup_key` consistentemente | Bajo, ya resuelto | Bajo, siempre que ambos caminos usen el mismo `dedup_key` para la misma fila de origen (ya es el caso en los 3 reconciliadores existentes) |
| Carga sobre Supabase | Una escritura extra por acción del usuario, repartida en el tiempo | Lotes periódicos de `batch_size=200`, concentrados cada N minutos | Suma de ambas, pero las acciones directas son únicas por evento real (bajo volumen: 5 usuarios con datos reales hoy) y los lotes de reconciliación son casi siempre no-ops (nada nuevo que procesar) |
| Mantenimiento | Un call site más por cada feature nueva que necesite aparecer en el Timeline — fácil de olvidar (ya pasó: `decisions.py` y `library.py` nunca lo tuvieron) | Un reconciliador centralizado por tabla fuente — más fácil de auditar de una sola vez | Mismo beneficio de auditoría centralizada, más la ventaja de latencia cero para los casos donde ya es trivial añadir la llamada directa |

**Recomendación: C — híbrida**, exactamente como el propio código ya empezó a construir sin decirlo explícitamente: `thesis_created`/`financial_goal_created` ya tienen captura directa; los otros 3 reconciliadores ya existen. La arquitectura correcta no es elegir entre A y B, es:

1. **Completar la captura directa donde es trivial y de bajo riesgo añadirla** — `investment_decision_logged` (en `_log_decision`) y `vault_item_saved` (en `save_item`) son inserts simples, en el mismo archivo donde ya se escribe la fuente, sin ninguna complejidad de fire-and-forget de por medio (a diferencia de watchlist). Añadir un `await log_vault_event(...)` ahí reduce su latencia de "minutos, si el job corre" a "inmediata", sin quitarle nada a la reconciliación — que sigue siendo la red de seguridad si esa llamada directa falla.
2. **Dejar `watchlist_added`/`watchlist_removed`/`valuation_viewed` dependiendo de reconciliación exclusivamente**, no de captura directa, porque su fuente real (`investment_graph_events`) ya es fire-and-forget por diseño — añadir una segunda llamada directa a `log_vault_event` en esos mismos call sites heredaría la misma fragilidad (si el request termina antes de que la tarea corra, se pierden ambas escrituras, no solo una) y no soluciona nada. La reconciliación aquí no es una mejora parcial, es la única opción que tiene sentido mientras `investment_graph_service.log_event` siga siendo fire-and-forget — tocar ese módulo está fuera del alcance de D.7.2.
3. **Cerrar el gap real (§1.2): añadir `reconcile_user_investment_theses` y `reconcile_user_financial_goals`**, siguiendo el mismo patrón exacto de los 3 reconciliadores existentes, para que la afirmación del docstring del módulo sea cierta en código, no solo en comentario. Esto los deja con doble camino (directo + reconciliado), igual que `investment_decision_logged`/`vault_item_saved` quedarían tras el punto 1.
4. **Programar `reconcile_all()` en `worker.py`** — sin esto, nada de lo anterior cambia el estado real de producción (0 eventos en `vault_events`).

---

## 4. Diseño técnico por evento

Para los 2 eventos que necesitan una llamada directa nueva (punto 1 de la recomendación):

### `investment_decision_logged`
- **Punto de captura:** `decisions.py`, dentro de `_log_decision`, inmediatamente después de `result = await run_query(db.table("investment_decisions").insert(row))` exitoso, antes del `return`.
- **Payload (`metadata`):** `{"action": row["action"], "trigger": row["trigger"]}` — igual que el reconciliador ya hace; nunca `notes`/`thesis` (texto libre del usuario).
- **`entity_type`:** `"investment_decision"`. **`entity_id`:** el `id` real devuelto por el insert (`result.data[0]["id"]`).
- **`ticker`:** `row["ticker"]`.
- **`source_module`:** `"decisions"`.
- **`dedup_key`:** `f"investment_decisions:{entity_id}"` — **el mismo valor exacto** que ya usa `reconcile_investment_decisions`, para que ambos caminos sean la misma fila lógica vista dos veces, nunca dos filas.
- **Comportamiento ante error:** `log_vault_event` ya nunca lanza — el insert de `investment_decisions` ya se completó antes de esta llamada, así que un fallo aquí no afecta la respuesta al usuario ni la decisión registrada. La reconciliación sigue siendo la red de seguridad si esto falla.

### `vault_item_saved`
- **Punto de captura:** `library.py`, dentro de `save_item`, después del insert exitoso a `library_items`.
- **Payload (`metadata`):** `{"item_type": row["item_type"]}` — igual que el reconciliador.
- **`entity_type`:** `"library_item"`. **`entity_id`:** el `id` real del item insertado.
- **`ticker`:** el ticker del item, si tiene.
- **`title`:** el título del item (o `"(sin título)"`, igual que el reconciliador).
- **`source_module`:** `"library"`.
- **`dedup_key`:** `f"library_items:{entity_id}"` — idéntico al que usa `reconcile_library_items`.
- **Comportamiento ante error:** igual razonamiento — el guardado ya ocurrió, esto solo indexa.

Para los 2 que cierran el gap de reconciliación faltante (punto 3 de la recomendación), siguiendo exactamente el patrón de `reconcile_library_items`:

### `reconcile_user_investment_theses` (nueva función, mismo archivo)
- Fuente: `user_investment_theses`, campo de tiempo `created_at`, campo de id `id`.
- Para cada fila: `event_type` = `"thesis_created"` si es la primera versión de ese ticker para ese usuario, o `"thesis_reviewed"` si `version > 1` (replicando exactamente la distinción que ya hace `create_thesis_version` al llamar `log_vault_event` directamente — leer esa línea exacta antes de implementar, no inventar un criterio nuevo).
- `entity_type`: `"thesis_version"`. `entity_id`: `id`. `ticker`: `ticker`.
- `dedup_key`: `f"user_investment_theses:{id}"` — **debe coincidir exactamente con el `dedup_key` que ya usa la llamada directa en `thesis_engine.py`**, o la reconciliación crearía una segunda fila en vez de ser un respaldo del mismo evento. (Verificar primero si la llamada directa actual ya usa un `dedup_key` — si no lo usa, añadírselo también como parte de esta misma pieza de trabajo, no como algo aparte, porque sin eso la reconciliación duplicaría cada tesis ya indexada directamente.)
- No necesita `prune_*`: `user_investment_theses` no tiene ruta de borrado en el backend (ya confirmado en D.6 por grep) — no se puede perder un "undo" que no existe.

### `reconcile_user_financial_goals` (nueva función, mismo archivo)
- Fuente: `user_financial_goals`, campo de tiempo `created_at`, campo de id `id`.
- `event_type`: `"financial_goal_created"` siempre (no hay versión/revisión para goals).
- `entity_type`: `"goal"`. `entity_id`: `id`.
- `dedup_key`: `f"user_financial_goals:{id}"`, igual consideración que arriba sobre coincidir con el `dedup_key` de la llamada directa en `profile_financial.py`.
- `delete_goal` (`profile_financial.py:130`) sí borra de verdad — **si se añade esta reconciliación, también debe añadirse `prune_deleted_user_financial_goals`** (mismo patrón que `_prune_source`), o una meta borrada seguiría apareciendo en el Timeline para siempre.

**No se tocó el significado de `investment_graph_events`** en ningún punto de este diseño — `watchlist_added`/`removed`/`valuation_viewed` siguen sin cambios de mecanismo, solo necesitan que `reconcile_all()` corra. **No se propone ningún evento de Arthur ni `"question"`** en el Timeline, consistente con la restricción explícita.

---

## 5. Diseño de reconciliación

**Infraestructura real (verificada, no asumida):** `AsyncIOScheduler` (APScheduler), un único proceso `worker.py` (proceso Railway separado del `web`), patrón ya establecido para jobs similares — un `job_X()` async, cuerpo envuelto en `try/except` que solo loguea (`logger.error`), registrado vía `scheduler.add_job(job_X, "interval"|"cron", ...)`. El ejemplo más cercano en forma y propósito es `job_reconcile_pending_account_deletions` ("every 15 minutes... near-instant no-op on every tick where nothing is stuck, which is almost always") — la misma frase describe exactamente lo que `reconcile_all()` sería en régimen estable.

**Frecuencia recomendada:** cada 15 minutos (`"interval", minutes=15`), igual que `job_reconcile_pending_account_deletions` — no hay ninguna razón para que Vault necesite ser más agresivo; el Timeline no es una funcionalidad de tiempo real, y con 5 usuarios reales hoy el volumen es mínimo.

**Ejecución segura:**
```python
async def job_vault_reconcile():
    from app.services.vault_reconciliation_service import reconcile_all
    try:
        result = await reconcile_all()
        if any(v.get("processed") or v.get("removed") for v in result.values() if isinstance(v, dict)):
            logger.info("job_vault_reconcile: %s", result)
    except Exception as e:
        logger.error("job_vault_reconcile failed: %s", e)
```
registrado como `scheduler.add_job(job_vault_reconcile, "interval", minutes=15)`.

**Prevención de ejecuciones simultáneas:** ya resuelta estructuralmente, sin código adicional — `AsyncIOScheduler` por defecto tiene `max_instances=1` por job, y al correr en un único proceso (`worker.py`, confirmado por el `Procfile`) no existe el escenario de dos procesos distintos disparando el mismo job a la vez. Un lock distribuido (Redis, advisory lock de Postgres) sería una solución para un problema que esta arquitectura no tiene.

**Reintentos:** `reconcile_all()` ya atrapa excepciones por fuente (`try/except` alrededor de cada `reconcile_*`/`prune_*` dentro del bucle) — si una fuente falla, las demás siguen corriendo en la misma pasada. El reintento real es implícito: la próxima ejecución programada (15 min después) vuelve a intentar desde el mismo watermark, sin necesidad de un reintento inmediato dentro del mismo tick.

**Observabilidad:** el job debe loguear cuántas filas procesó por fuente cuando haya actividad real (como en el esqueleto de arriba) — silencioso cuando no hay nada que hacer, igual que sus pares. No se requiere un dashboard nuevo: el patrón de log + revisión manual de Railway ya es el que usa el resto del proyecto para jobs de este tamaño.

**Idempotencia:** ya resuelta por `dedup_key` en cada `log_vault_event`, siempre que se respete la misma convención `"{tabla_fuente}:{id}"` en todo escritor nuevo (directo o reconciliado) para la misma fila — esto es la condición no negociable para que la arquitectura híbrida (§3) no duplique nada.

**Recuperación de eventos tardíos:** ya diseñada y documentada en el propio módulo (`_SAFETY_WINDOW_SECONDS=60`, `_OVERLAP_SECONDS=10`) — cubre retrasos de hasta ~70 segundos entre el inicio y el commit de una transacción. **Límite honesto, que el propio código ya declara y esta auditoría confirma sin reservas:** esto NO es una garantía para un retraso arbitrariamente largo (p. ej. una transacción bloqueada varios minutos por contención real). El propio docstring ya nombra el backstop que haría falta para eso — un re-escaneo periódico completo, sin watermark, estructuralmente igual al `_prune_source` cíclico que ya existe pero para upserts en vez de verificación de existencia — y lo deja explícitamente fuera de esta fase como una pieza de trabajo distinta y mayor. Esta auditoría coincide con esa evaluación: no es necesario construirlo ahora dado el volumen real actual (5 usuarios), pero debe quedar documentado como deuda conocida, no resuelta.

**Manejo de eliminaciones de registros fuente:** ya resuelto para `investment_decisions` y `library_items` vía `_prune_source` (barrido cíclico de existencia, nunca termina). Con la adición de `reconcile_user_financial_goals` (§4), debe añadirse también `prune_deleted_user_financial_goals` siguiendo el mismo patrón, porque `delete_goal` sí borra de verdad. `user_investment_theses` e `investment_graph_events` correctamente no tienen prune porque no tienen ruta de borrado real (ya confirmado por grep en D.6, reconfirmado aquí).

---

## 6. Estrategia de idempotencia

Una sola regla gobierna todo el diseño: **el `dedup_key` de un evento es siempre `"{tabla_fuente}:{id_real_de_la_fila_fuente}"`, nunca derivado de cuándo se procesó.** Esto ya es cierto en los 3 reconciliadores existentes y debe mantenerse exactamente igual en:
- las 2 llamadas directas nuevas (§4, `investment_decision_logged`/`vault_item_saved`) — deben usar el mismo `dedup_key` que su futuro reconciliador usaría para la misma fila, aunque la reconciliación de esas 2 fuentes ya existe hoy (es la razón por la que añadir captura directa ahí es seguro: ambos caminos convergen al mismo `upsert`).
- las 2 funciones de reconciliación nuevas (§4, theses/goals) — deben usar el mismo `dedup_key` que la llamada directa ya existente en `thesis_engine.py`/`profile_financial.py`, revisado primero (no asumido) antes de escribir la nueva función, para no crear una segunda fila de la misma tesis/meta.

Con esta regla, cualquier combinación de "se escribió por el camino directo, luego llegó por reconciliación" o viceversa, o "se reconcilió dos veces por un restart", resuelve siempre al mismo `upsert` sobre la misma fila de `vault_events` — nunca un duplicado.

---

## 7. Plan de pruebas (diseño únicamente — ninguna se ejecutó contra Supabase producción)

Todas corren contra una base de pruebas aislada (el mismo guard de `conftest.py` que ya impide correr contra producción sigue vigente y no se tocó).

| Caso | Qué verifica |
|---|---|
| Captura exitosa — cada uno de los 8 tipos | Tras la acción real (crear tesis, crear meta, loguear decisión, guardar item, agregar/quitar de watchlist, ver una valoración), existe exactamente 1 fila en `vault_events` con el `event_type` correcto y los campos esperados. |
| Fallo de captura (directa) | Si `log_vault_event` lanza internamente (mock de `run_query` forzando una excepción), la acción primaria (insert de la tesis/decisión/item) sigue completándose y la respuesta HTTP sigue siendo 200 — nunca debe romperse la operación principal porque falló el logging. |
| Duplicados — mismo evento por 2 caminos | Para `investment_decision_logged`/`vault_item_saved` tras añadir captura directa: insertar la fila fuente, llamar la captura directa, luego correr el reconciliador correspondiente — debe seguir habiendo 1 sola fila en `vault_events` (mismo `id`, `updated_at`/`created_at` sin duplicar). |
| Reintentos | Llamar `log_vault_event` dos veces con el mismo `dedup_key` y payload distinto (simulando un retry) — debe quedar 1 fila con el payload de la última llamada (comportamiento de `upsert`, no de `insert` fallido). |
| Eventos tardíos | Insertar una fila fuente con un `created_at` artificialmente anterior al watermark ya guardado en `vault_reconciliation_state`, correr `reconcile_*` — debe aparecer en `vault_events` gracias a la ventana de overlap (10s) si cae dentro de ella; debe documentarse como conocido-no-cubierto si el retraso excede `_SAFETY_WINDOW_SECONDS + _OVERLAP_SECONDS`. |
| Reconciliación repetida | Correr `reconcile_all()` dos veces seguidas sin cambios en las fuentes — la segunda corrida debe devolver `processed: 0` en todas las fuentes (nada nuevo que hacer) y no debe alterar ninguna fila existente. |
| Paginación (`batch_size`) | Con más filas fuente que `batch_size`, una sola corrida no debe perder el resto — el watermark debe avanzar lo suficiente para que la siguiente corrida recoja el remanente (probar con `batch_size` pequeño deliberadamente, p. ej. 2, y una fuente con 5 filas). |
| Aislamiento entre usuarios | Un `reconcile_*` que procesa filas de 2+ usuarios distintos nunca debe escribir una fila de `vault_events` con el `user_id` de otro usuario — verificar fila por fila tras una corrida mixta. |
| Operaciones principales sin Vault | Para cada escritor (decisions, library, thesis_engine, profile_financial, watchlist): simular que todo el módulo `vault_events_service`/`vault_reconciliation_service` no existe (mock que lanza `ImportError` o excepción genérica) — la operación principal (crear decisión/tesis/meta/item, modificar watchlist) debe completarse exactamente igual. Esto ya es parcialmente cierto hoy por diseño (`log_vault_event` nunca lanza), pero debe probarse explícitamente para las 2 llamadas directas nuevas antes de considerarlas seguras. |

---

## 8. Riesgos y limitaciones

- **Riesgo aceptado, no de este diseño:** `investment_graph_service.log_event` sigue siendo fire-and-forget (`asyncio.create_task`) para `watchlist_add`/`watchlist_remove`/`thesis`. Esto significa que `watchlist_added`/`watchlist_removed`/`valuation_viewed` nunca podrán ser más confiables que esa fuente, sin importar qué tan bien se programe la reconciliación de Vault. Arreglar esto requeriría tocar `investment_graph_service.py` y sus 3 call sites — fuera del alcance de D.7.2 (que solo cubre Vault), y con el riesgo adicional de afectar los 4 consumidores reales de esa tabla que no son Vault.
- **Límite ya documentado, reconfirmado:** la ventana de seguridad de 60s + 10s de overlap no cubre retrasos arbitrariamente largos. El backstop completo (re-escaneo periódico sin watermark) queda nombrado pero no diseñado en detalle aquí — es una pieza de trabajo distinta, de mayor alcance, para una fase futura si el volumen real de producción alguna vez lo justifica.
- **Gap a cerrar, no opcional si se quiere que el Timeline sea completo:** sin `reconcile_user_investment_theses`/`reconcile_user_financial_goals` (§4), un fallo silencioso de la captura directa de esos 2 eventos (que hoy puede pasar, `log_vault_event` nunca lanza) deja esa fila perdida para siempre — no hay ningún mecanismo, ni directo ni de reconciliación, que la recupere.
- **Dato de contexto, no un riesgo de este diseño:** con 0 filas reales en `vault_events`/`user_investment_theses`/`user_financial_goals`/`library_items` en producción (confirmado en D.7.0), nada de esto se ha probado contra tráfico real todavía — cualquier plan de implementación debe incluir una verificación manual con la primera acción real de un usuario antes de confiar en que el diseño funciona en producción, no solo en tests.
- **Riesgo de alcance, explícito:** este diseño no toca ni propone tocar `investment_graph_events`, Arthur, ni ningún evento `"question"` — exactamente como pediste. Si en el futuro se decide que `watchlist_added`/`valuation_viewed` necesitan mejor garantía que la reconciliación puede dar, ese sería un proyecto distinto centrado en `investment_graph_service.py`, no una extensión de este.

---

## 9. Fases de implementación recomendadas (para cuando autorices implementar — nada de esto se hizo)

1. **Fase I — cerrar el gap de reconciliación faltante:** `reconcile_user_investment_theses`, `reconcile_user_financial_goals`, `prune_deleted_user_financial_goals`, siguiendo exactamente el patrón de las 3 funciones existentes. Incluye verificar y, si hace falta, añadir el `dedup_key` que falte en las llamadas directas existentes de `thesis_engine.py`/`profile_financial.py`, para que ambos caminos converjan.
2. **Fase II — añadir captura directa donde es trivial:** `investment_decision_logged` en `decisions.py`, `vault_item_saved` en `library.py`, con el mismo `dedup_key` que su reconciliador ya usa.
3. **Fase III — programar `reconcile_all()`:** el wrapper `job_vault_reconcile` en `worker.py`, `scheduler.add_job(..., "interval", minutes=15)`, siguiendo el patrón exacto de `job_reconcile_pending_account_deletions`.
4. **Fase IV — pruebas (§7) contra una base aislada**, nunca contra producción, antes de considerar cualquiera de las 3 fases anteriores lista para desplegarse.
5. **Fase V — verificación manual en producción** de la primera acción real de cada uno de los 8 tipos, una vez desplegado, para confirmar que el Timeline realmente se puebla — dado que hoy no hay ningún dato real contra el cual validar esto de otra forma.

---

Me detengo aquí. No se modificó ningún archivo de código, no se programó nada, no se ejecutó ninguna reconciliación ni backfill. A la espera de tu autorización explícita antes de implementar cualquiera de las 5 fases anteriores.
