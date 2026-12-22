# Nuvos Vault — Fase A: Validación real contra PostgreSQL (migraciones 135 y 136)

**Resultado: ambas migraciones se aplicaron sin errores de sintaxis ni de estructura, y todo el comportamiento funcional pedido se comportó como diseñado — con una excepción documentada abajo (política RLS, requiere `auth.uid()` de Supabase, no disponible en Postgres estándar).**

Instancia completamente aislada, desechable, detenida y eliminada al terminar. **No se modificó ninguna instalación existente, no se usó Docker, no se creó ningún proyecto Supabase, no se tocó producción, no se ejecutó ninguna migración distinta de 135/136, no se modificó código ni tests del proyecto, no hubo commits/pushes/deploys.**

---

## Instancia utilizada

- `initdb` + `pg_ctl`, binarios de Homebrew `postgresql@14.25` ya instalados (no se instaló nada nuevo).
- Directorio: `/private/tmp/claude-501/s/424631551594/scratchpad/pg_vault_validation/data` — dentro del scratchpad de esta sesión, independiente de `/Library/PostgreSQL/16` y de cualquier data dir de Homebrew.
- Puerto `5544`, `listen_addresses = 'localhost'`, `unix_socket_directories = ''` (fuerza TCP, sin socket compartido).
- Usuario `vaultuser`, base `vault_fase_a_validation` — creados solo en esta instancia desechable, sin relación con ninguna credencial existente.
- Verificado antes de empezar: no se usaron contraseñas ni roles de ninguna instalación existente (`/Library/PostgreSQL/16` ni Homebrew). Se detectó presión de memoria en WARN (`kern.memorystatus_vm_pressure_level = 2`) igual que en la investigación de Fase 5.1C — se documenta por transparencia; la huella de esta instancia fue mínima (`shared_buffers = 32MB`, sin tráfico sostenido) y no se observó degradación.

## Objetos prerrequisito creados (NO son migraciones de Nuvos)

Las migraciones 135 y 136 asumen que ya existen `auth.users` (esquema de Supabase/GoTrue) y `library_items` (migración 027, no ejecutada por instrucción explícita). Se crearon stand-ins mínimos, explícitamente etiquetados como tales en el propio script SQL usado:
- `auth.users(id uuid primary key)` — un esquema `auth` con solo la columna necesaria para que las FK de 135/136 tengan un destino válido. **No** replica el esquema real de GoTrue, ni expone `auth.uid()`.
- `library_items` — reproducción literal de las 11 columnas de la migración 027 (no se ejecutó ese archivo; se copiaron solo las columnas que 136 necesita como base para su `ALTER TABLE`).

Esto no fue una validación de "producto completo" (correctamente, como pediste no simular) — fue el mínimo andamiaje para poder ejercitar 135 y 136 contra un motor PostgreSQL real.

---

## 1. Aplicación de ambas migraciones, en orden

**Migración 135 (`vault_events`)**: se aplicó completa — `CREATE TABLE`, las 4 `CREATE INDEX`, `ALTER TABLE ... ENABLE ROW LEVEL SECURITY`, `DROP POLICY IF EXISTS` (no-op, como se esperaba en una tabla nueva) — **con una excepción real**:

```
ERROR:  function auth.uid() does not exist
```

La línea `CREATE POLICY vault_events_self ON vault_events FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());` falló porque `auth.uid()` es una función que solo existe en un proyecto Supabase real (la inyecta PostgREST/GoTrue vía el JWT de la sesión) — no existe en un Postgres estándar. **Esto es exactamente el tipo de objeto específico de Supabase que me pediste documentar en vez de simular** — no se creó una función `auth.uid()` falsa para forzar que la política pasara. El `COMMENT ON TABLE` posterior sí se ejecutó (psql sigue tras un error dentro de un script sin `ON_ERROR_STOP`).

Consecuencia práctica: **la estructura completa de `vault_events` (tabla, columnas, FK, los 4 índices, el flag de RLS habilitado) quedó validada contra Postgres real.** Solo la política RLS en sí (el `CREATE POLICY`) no pudo ejecutarse aquí — pero ya sabíamos, por el propio diseño documentado en el archivo de migración, que esa política es defensa en profundidad y nunca se ejerce en producción porque el backend siempre usa `service_role` (bypassea RLS). La protección real (`vault_events_service.py` filtrando por `user_id`) no depende de que esta política exista, y de hecho en un proyecto Supabase real sí existe `auth.uid()`, así que este fallo es específico de este banco de pruebas aislado, no del contenido de la migración.

**Migración 136 (`library_items` favoritos/archivado/búsqueda)**: se aplicó **completa, sin ningún error** — `ALTER TABLE` (3 columnas nuevas), las 3 `CREATE INDEX`, los 3 `COMMENT ON COLUMN`. No usa `auth.uid()` en ningún punto, así que no tuvo el mismo problema.

## 2. Estructura de `vault_events`

Confirmada con `\d vault_events` y `pg_indexes` contra el motor real: las 13 columnas, tipos y defaults exactos del diseño (`gen_random_uuid()`, `now()`, `'{}'::jsonb`), la FK a `auth.users(id) ON DELETE CASCADE`, y los 4 índices con sus condiciones parciales exactas (`WHERE ticker IS NOT NULL`, `WHERE entity_id IS NOT NULL`, `WHERE dedup_key IS NOT NULL`). `relrowsecurity = t` confirmado (RLS habilitado a nivel de tabla, aunque la política en sí no se haya podido crear en este banco de pruebas por la razón ya explicada).

## 3. Columnas generadas de `library_items`

Confirmado con `\d library_items`:
```
search_vector | tsvector | generated always as (to_tsvector('spanish'::regconfig, (COALESCE(title, ''::text) || ' '::text) || COALESCE(body, ''::text))) stored
```
Exactamente como se diseñó — `STORED`, `spanish`, `COALESCE` en ambos lados para tolerar `NULL`.

## 4. Índices GIN y demás índices

Confirmados en `pg_indexes`: `idx_library_items_search_vector` (GIN sobre `search_vector`), `idx_library_user_favorite` (parcial, `WHERE is_favorite = true`), `idx_library_user_archived` (sobre `(user_id, archived_at)`). Los 4 índices de `vault_events` ya listados arriba.

**El GIN realmente se usa** (no solo existe): forzando `SET enable_seqscan = off`, el plan de consulta pasó de `Seq Scan` (la elección normal del planner con una tabla de 6 filas) a:
```
Bitmap Heap Scan on library_items
  ->  Bitmap Index Scan on idx_library_items_search_vector
        Index Cond: (search_vector @@ '''banc'''::tsquery)
```
Confirmando que el índice es válido y utilizable por el planner, no solo sintácticamente correcto.

## 5. Unicidad de `dedup_key` por usuario

Tres casos probados, los tres con el resultado esperado:
- Mismo usuario, mismo `dedup_key` dos veces → **la segunda inserción fue rechazada**: `ERROR: duplicate key value violates unique constraint "idx_vault_events_user_dedup" ... Key (user_id, dedup_key)=(...) already exists.`
- Mismo `dedup_key`, usuario **distinto** → insertó sin problema (el índice único es compuesto por `(user_id, dedup_key)`, correctamente aislado por usuario).
- Dos filas con `dedup_key = NULL`, mismo usuario → ambas insertaron sin problema (el índice es parcial, `WHERE dedup_key IS NOT NULL`, así que `NULL` nunca colisiona consigo mismo — comportamiento estándar de Postgres para índices únicos con `NULL`, confirmado real aquí).

## 6. Búsqueda en español, con acentos

- `websearch_to_tsquery('spanish', 'México')` (con acento) → encontró "Tesis sobre Banco Santander México". ✅
- `websearch_to_tsquery('spanish', 'mexico')` (sin acento) → **también** encontró la misma fila. Verificado el motivo exacto (no es casualidad ni un efecto de locale): el stemmer Snowball en español normaliza ambas formas a la misma raíz `'mexic'` — confirmado consultando directamente `to_tsvector('spanish','México')` y `to_tsvector('spanish','mexico')`, ambos producen el lexema `'mexic'`. Es decir, el comportamiento "con y sin acento" funciona, pero por la normalización morfológica del stemmer español, no por una extensión `unaccent` (que este proyecto no usa en ningún lado, confirmado en la Fase A original).
- Verificado también que la búsqueda de "banco" para el usuario 1 **no** devolvió la nota del usuario 2 que también contenía "Banco" — pero esto es porque el `WHERE user_id = ...` del propio query la excluye, no algo que haga el índice GIN por sí solo (el índice no sabe de ownership; el filtrado por usuario sigue siendo responsabilidad de la capa de aplicación, tal como ya está implementado en `vault_events_service.search_library_items`).

## 7. Búsqueda de términos en inglés

`websearch_to_tsquery('spanish', 'revenue growth')` contra la nota "NVIDIA earnings review" (cuerpo: "Strong revenue growth driven by data center demand.") → **encontró la fila correctamente**. El stemmer español no reconoce sufijos en inglés, pero las palabras base (`revenue`, `growth`) sobreviven como lexemas sin alterar y siguen siendo indexables/buscables — exactamente la limitación ya anticipada en el reporte de cierre de Fase A ("sin stemming óptimo para inglés, pero coincidencia parcial funcional").

## 8. Manejo de NULL y textos vacíos

- Fila con `body = NULL`: el `COALESCE` funcionó — `search_vector` resultó en `'cuerp':3 'not':1` (de "Nota sin cuerpo"; "sin" se descarta como stopword en español). Ningún error, ninguna fila con `search_vector` nulo de forma inesperada.
- Fila con `title = ''` Y `body = ''` (ambos string vacío, no NULL — permitido porque `title` solo tiene `NOT NULL`, sin `CHECK` contra cadena vacía): insertó sin error; `search_vector` resultante es un tsvector vacío (sin lexemas) — comportamiento correcto y seguro, no un error ni una fila corrupta.

## 9. Favoritos y archivado

- `UPDATE ... SET is_favorite = true` → confirmado con `RETURNING`.
- `UPDATE ... SET archived_at = now()` seguido de `UPDATE ... SET archived_at = NULL` → round-trip de archivar/desarchivar confirmado, ambos pasos exitosos.
- El índice parcial `idx_library_user_favorite` existe y está disponible para el planner (confirmado en `pg_indexes`); con solo 6 filas en la tabla de prueba el planner optó por otro índice más barato para ese query puntual — comportamiento esperado del optimizador de costos en una tabla diminuta, no indica un problema con el índice.

## 10. Inserciones y consultas reales

Todas las inserciones, actualizaciones y consultas de las secciones 1-9 se ejecutaron contra Postgres real (no contra un doble en memoria) — resultados exactos transcritos arriba, sin edición ni resumen.

---

## Qué faltó / qué no se simuló

Exactamente un objeto específico de Supabase impidió una validación 100% completa, y se documenta en vez de falsearse: **`auth.uid()`**, requerida por la política RLS (`CREATE POLICY ... USING (user_id = auth.uid())`) de la migración 135. No se creó una función stub para ese nombre — habría sido simular que la política se valida cuando en realidad su sintaxis nunca se ejecutó contra una evaluación real de `auth.uid()`. Dado que la protección real del proyecto nunca depende de esa política (el backend usa `service_role`, que la bypassea; ya confirmado y testeado en `vault_events_service.py`), esta es una limitación de la *validación aislada*, no una duda sobre el *contenido* de la migración — en un proyecto Supabase real, `auth.uid()` existe y la política se crearía sin problema (sintaxis idéntica a la de `vault_links_self`/`library_items_self`, ya en producción).

## Confirmación de limpieza

- `pg_ctl ... stop -m fast` → `server stopped`, confirmado con `pg_ctl status` (`no server running`) y `lsof -i :5544` (nada escuchando).
- `rm -rf` del directorio temporal del scratchpad → confirmado inexistente.
- Los procesos de `/Library/PostgreSQL/16` (mismos PIDs: 767, 782, 785, 820, 822, 823) siguen corriendo sin interrupción — no se tocaron.
- `brew services list` para `postgresql@14` sigue en el mismo estado `error` que antes de empezar — nunca se inició como servicio persistente.

No se modificó ningún archivo del proyecto, no se cambiaron migraciones, no se hizo backfill, no se implementó nada de Fase B, no hubo commits, pushes ni deploys.

Me detengo aquí, como pediste.
