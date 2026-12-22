# Nuvos Vault — Fase B: Validación técnica final (previa a autorizar Fase C)

Alcance: validación adicional sobre el cierre de Fase B, sin ampliar funcionalidad ni modificar arquitectura. **No se aplicaron migraciones a Supabase/producción, no se ejecutó reconciliación/backfill sobre datos reales, no se modificó frontend, no se implementó Fase C, no se activó Contextual Retrieval, no se integró Arthur, no se tocó Academy, no hubo commits/pushes/deploys, no se modificó ningún módulo ajeno a esta validación.**

---

## 1. Validación PostgreSQL (migración 137)

Instancia desechable y aislada, igual metodología que la validación de Fase A: `initdb` + `pg_ctl` (binarios Homebrew ya instalados, nada nuevo), puerto **5545** (distinto del 5544 usado en Fase A, para evitar cualquier colisión), `listen_addresses='localhost'`, `unix_socket_directories=''`, usuario/base de prueba (`vaultuser`/`vault_fase_b_validation`) sin relación con ninguna credencial existente. Sin Docker, sin Supabase, sin tocar `/Library/PostgreSQL/16` ni ningún dato existente.

**Resultado: la migración 137 se aplicó completa, sin ningún error** (a diferencia de la 135 en Fase A, esta no usa `auth.uid()` ni ninguna política RLS, así que no tuvo ese obstáculo).

Confirmado con `\d vault_reconciliation_state` contra el motor real:
```
source_key       | text                     | not null
last_occurred_at | timestamp with time zone |
last_id          | uuid                     |
rows_processed   | bigint                   | not null | default 0
updated_at       | timestamp with time zone | not null | default now()
PRIMARY KEY (source_key)
```
Exactamente el diseño — 5 columnas, tipos, defaults y PK correctos. El `COMMENT ON TABLE` también se verificó textualmente.

**Comportamiento de los cursores, probado con escrituras reales (7 casos)**:
1. Primer `UPSERT` para un `source_key` nuevo → inserta correctamente.
2. Segundo `UPSERT` sobre el **mismo** `source_key` (simulando una segunda corrida de reconciliación) → actualiza la misma fila (`last_occurred_at`/`last_id`/`rows_processed` avanzan), nunca duplica.
3. Un `source_key` **distinto** (`"library_items:prune"`) → fila completamente independiente, confirmado con `SELECT ... ORDER BY source_key` mostrando exactamente 2 filas separadas.
4. El patrón de cursor de poda (`"{tabla}:prune"`) con `last_id` que se reinicia a `NULL` (el "wrap-around" de `_prune_source`) → representable y actualizable sin error.
5. Insertar un `source_key` duplicado **sin** `ON CONFLICT` → rechazado correctamente por la PK real (`duplicate key value violates unique constraint`), confirmando que la restricción no es solo nominal.
6. `source_key = NULL` → rechazado correctamente por `NOT NULL`.

Instancia detenida (`pg_ctl stop -m fast`, confirmado `no server running`), puerto 5545 confirmado libre, directorio temporal eliminado (`rm -rf`, confirmado inexistente), procesos de `/Library/PostgreSQL/16` con los mismos PIDs de antes (intactos).

---

## 2. Reconciliación — revisión de riesgos

Se releyó íntegro `vault_reconciliation_service.py` enfocado exactamente en los 5 puntos pedidos. Dos hallazgos reales, ninguno corregido (fuera del alcance autorizado — solo documentar impacto + solución mínima):

### Hallazgo 1 — comparación de timestamps por string, no por valor temporal real

`_fetch_forward_batch` compara `(str(ts), str(id)) > (str(last_ts), str(last_id))` como texto, no como fecha/hora parseada. PostgREST serializa los timestamps devueltos como strings ISO-8601 planos (confirmado leyendo `postgrest/base_request_builder.py`: usa `request_response.json()` sin ningún parseo de fecha), así que esta comparación textual **normalmente** coincide con el orden cronológico real — pero no está garantizado si alguna vez aparecen formatos de timestamp no uniformes (notación de huso horario inconsistente entre filas, o un número distinto de dígitos fraccionarios de segundo entre dos filas comparadas). No se encontró ningún caso real donde esto falle hoy (Supabase/PostgREST serializa de forma consistente), pero es una comparación frágil por construcción.

**Impacto si llegara a fallar**: una fila podría ordenarse incorrectamente respecto al watermark, y quedar permanentemente excluida de la reconciliación (el mismo tipo de pérdida silenciosa que el Hallazgo 2, por una causa distinta).

**Solución mínima propuesta (no implementada)**: parsear ambos lados con `datetime.fromisoformat(...)` antes de comparar, con una captura de excepción que caiga de vuelta a la comparación de texto solo si el parseo falla (nunca al revés). Cambio de unas 5 líneas, aislado a `_fetch_forward_batch`.

### Hallazgo 2 — el problema clásico de "fila fantasma en el pasado" (el riesgo real de omitir registros)

`created_at`/`occurred_at` se asignan con `NOW()` de Postgres **al iniciar la transacción**, no con una secuencia atómica creciente. Bajo escrituras concurrentes, es posible que una transacción que arrancó antes (y por tanto tiene un timestamp más antiguo) **confirme (commit) después** que otra que arrancó más tarde con un timestamp más nuevo. Si una corrida de reconciliación ocurre justo entre ambos commits, verá solo la fila más nueva, avanzará su watermark hasta ese timestamp más nuevo, y **la fila más antigua, al confirmar después, queda permanentemente fuera de rango** (`WHERE ts >= watermark` la excluye para siempre, porque su timestamp es menor al watermark ya avanzado).

Este es el riesgo de "omitir registros" más serio y más conocido de cualquier diseño de watermark basado en timestamps asignados por la aplicación/base de datos en vez de una secuencia monotónica real (como una columna `bigserial` o el LSN de commit). Aplica a los tres orígenes reconciliados (`investment_decisions`, `investment_graph_events`, `library_items`) por igual, porque los tres usan `DEFAULT NOW()`.

**Impacto**: bajo carga concurrente real (dos usuarios distintos guardando casi al mismo tiempo, o reintentos de red que retrasan un commit), una fila legítima podría nunca indexarse — no se borra ni se corrompe nada, simplemente el índice de Vault se queda permanentemente corto en esa fila específica, sin ningún aviso.

**Solución mínima propuesta (no implementada), el mitigante estándar para este problema exacto**: nunca avanzar el watermark más allá de `now() - N segundos` (p. ej. 30-60s) — un margen de seguridad que garantiza que cualquier transacción "lenta en confirmar" todavía esté dentro de la ventana re-escaneable la próxima vez que la reconciliación corra, antes de que el watermark la sobrepase. Cambio acotado a `_set_watermark`/`_fetch_forward_batch` (cortar el límite superior del rango consultado, no solo el inferior). No se implementó — requiere tu autorización, ya que toca la lógica central de paginación.

### Verificado como seguro (no son hallazgos, confirmado explícitamente por si acaso)

- **Continuidad del ciclo de poda**: si un lote de poda devuelve exactamente `batch_size` filas en la última página real (coincidencia exacta con el tamaño de tabla), el wrap-around tarda un ciclo extra casi vacío en detectarse — cosmético, no pierde ni corrompe nada, solo una vuelta adicional barata.
- **Una fila nueva insertada en `vault_events` mientras la poda está en curso** puede caer, por su UUID aleatorio, antes o después del cursor actual — en el peor caso, se revisa recién en el siguiente ciclo completo, nunca se pierde indefinidamente (el ciclo nunca termina, solo se reinicia).
- **Una falla real en el chequeo de existencia durante la poda** (p. ej. un error transitorio de red al consultar la tabla fuente) propaga la excepción hacia arriba **sin** avanzar el cursor y **sin** haber borrado la fila en cuestión — el diseño nunca borra una fila de `vault_events` basándose en una verificación de existencia incierta o fallida, solo cuando la consulta responde afirmativamente "no existe". Las filas ya borradas en el mismo lote antes del fallo siguen correctamente borradas (de hecho no existían); ninguna fila válida corre riesgo de borrado por este camino.

---

## 3. Seguridad — aislamiento por usuario

Revisado línea por línea cada mapper (`reconcile_investment_decisions`, `reconcile_investment_graph_events`, `reconcile_library_items`) y los dos call sites directos (`create_thesis_version`, `add_goal`):

**Confirmado: ningún evento puede asociarse accidentalmente a un usuario distinto del propietario de la fuente.** Los tres mappers de reconciliación usan `row["user_id"]` — el valor que la propia fila fuente ya tenía antes de ser leída, nunca un valor inferido, derivado o pasado por parámetro externo. Como `investment_decisions`, `investment_graph_events` y `library_items` son tablas con una columna `user_id` propia y no ambigua (no polimórfica), no existe ningún camino para que el `user_id` de la fila de `vault_events` resultante sea distinto del dueño real de la fila fuente. Los dos call sites directos usan el `user_id` del usuario autenticado que hizo la llamada (el mismo `user_id` con el que se escribió la fila original en `user_investment_theses`/`user_financial_goals`), nunca un valor derivado de la entidad en sí. Confirmado también por el test ya existente `test_reconcile_functions_attribute_each_event_to_its_own_user` (dos usuarios, cada evento resultante atado a su propio dueño).

**Riesgo identificado para resolver en la futura Fase C** (no es un hallazgo de Fase B — Fase B no construye ningún lector que resuelva `entity_id` hacia contenido en vivo, confirmado de nuevo en esta revisión): el día que Fase C construya el primer lector que, a partir de una fila de `vault_events`, vaya a buscar el contenido completo de la entidad original (p. ej. "ver la tesis completa" a partir de `entity_id`), ese lector **debe** re-verificar ownership contra la tabla original antes de devolver nada — exactamente el patrón ya corregido una vez en `vault_links_service._resolve_target`/`list_links_for_target` (Fase A). Hoy no existe ese lector, así que no hay superficie de fuga activa — pero tampoco hay ningún test que ejercite esa disciplina todavía, porque no hay código que la necesite. Esto es la misma conclusión ya documentada en el reporte de cierre de Fase A/B, reconfirmada aquí sin cambios.

---

## 4. Límites respetados

- No se aplicó ninguna migración a Supabase ni a producción — la migración 137 solo se ejecutó contra la instancia desechable de Postgres, ya eliminada.
- No se ejecutó reconciliación ni backfill sobre datos reales — ninguna función de `vault_reconciliation_service.py` fue invocada contra ninguna base de datos real en esta ronda (los 7 casos de la sección 1 son `INSERT`/`UPDATE` SQL directos contra la tabla de cursores, no una llamada a las funciones Python de reconciliación).
- No se modificó el frontend, no se implementó Fase C, no se activó Contextual Retrieval, no se integró Arthur, no se tocó Academy.
- No hubo commits, pushes ni deploys.
- No se modificó ningún archivo de código, test o migración — esta ronda fue exclusivamente de validación/lectura (más la instancia Postgres desechable, ya destruida).

## 5. Confirmación de que ningún entorno existente fue modificado

- `/Library/PostgreSQL/16`: mismos procesos, mismos PIDs, sin interrupción.
- Homebrew `postgresql@14`: binarios reutilizados en modo standalone (`initdb`/`pg_ctl` directo), nunca iniciado como servicio (`brew services`) — su estado no cambió.
- Supabase (local o remoto): no se tocó en ningún momento de esta validación.
- Directorio temporal `pg_vault_fase_b_validation`: creado y eliminado por completo dentro del scratchpad de esta sesión.

Me detengo aquí, como pediste. No avanzo a la Fase C sin tu autorización explícita.
