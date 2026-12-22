# Nuvos Vault Redesign — Fase A (Data Foundation): Reporte de cierre

Estado: **implementado y probado localmente. Ninguna migración fue aplicada a ningún entorno (ni local-en-ejecución, ni remoto/producción).** Sin commits, sin pushes, sin deploys.

## 1. Archivos modificados

- `backend/app/services/vault_links_service.py` — corregido el gap de ownership en lectura (`_resolve_target` ahora recibe y filtra por `user_id`; el lookup de `library_items` dentro de `list_links_for_target` ahora también filtra por `user_id`).
- `backend/tests/test_vault_links_contextual_retrieval_leak.py` — el test que antes documentaba la fuga ahora confirma que ya no ocurre (aserción invertida, método renombrado).
- `backend/scripts/dev_migration_bundle.sql` — regenerado (140 migraciones, 316287 bytes) para incluir las migraciones 135 y 136 nuevas. Es un artefacto de desarrollo local puro (concatenación de archivos), no toca ninguna base de datos.

## 2. Migraciones creadas (contenido completo abajo — ninguna aplicada)

### `backend/migrations/135_vault_events.sql`
Crea la tabla `vault_events`: índice genérico de actividad (`id, user_id, event_type, title, description, source_module, entity_type, entity_id, ticker, metadata jsonb, occurred_at, created_at, dedup_key`), con:
- `idx_vault_events_user_time` — `(user_id, occurred_at DESC)`, para el Timeline.
- `idx_vault_events_user_ticker` — `(user_id, ticker)` parcial (`WHERE ticker IS NOT NULL`).
- `idx_vault_events_user_entity` — `(user_id, entity_type, entity_id)` parcial.
- `idx_vault_events_user_dedup` — único parcial `(user_id, dedup_key)`, la base de la idempotencia.
- RLS habilitado con política `vault_events_self` (documentación/defensa en profundidad — el backend siempre usa `service_role`, que la bypassea; la protección real está en `vault_events_service.py`).
- No está conectada a ningún flujo de escritura de producción todavía — eso es Fase B, no autorizada aún.

### `backend/migrations/136_library_items_favorites_search.sql`
Agrega a `library_items` (sin tocar filas existentes):
- `is_favorite BOOLEAN NOT NULL DEFAULT false`
- `archived_at TIMESTAMPTZ` (nullable; `NULL` = activo)
- `search_vector tsvector GENERATED ALWAYS AS (to_tsvector('spanish', title || ' ' || body)) STORED` + índice GIN — primer full-text search real del proyecto (antes era un filtro Python en memoria).
- Índices adicionales para favoritos y archivado por usuario.

## 3. Arquitectura final de Fase A

`vault_events` es un **índice**, no una fuente de verdad: cada fila apunta a un registro real en otra tabla vía `entity_type`/`entity_id`, nunca duplica su contenido salvo lo necesario para pintar una fila del Timeline sin un join (`title`/`description`/`ticker`/`metadata`). Deliberadamente separada de `investment_graph_events` (4 consumidores de producción, semántica fija centrada en ticker) para no arriesgarlos.

**Confiabilidad** (requisito explícito de la autorización, rechazando `asyncio.create_task()` puro): `vault_events_service.log_vault_event()` es una corrutina normal que el llamador debe `await`ar directamente como parte de su propia request — no se dispara como tarea desatendida. Internamente nunca lanza una excepción (un fallo de logging no puede romper la acción principal), pero el fallo queda visible dentro de la misma request que lo originó, no perdido en una tarea huérfana. La idempotencia vía `dedup_key` (upsert `ON CONFLICT (user_id, dedup_key)`) protege contra reintentos del propio llamador. La reconciliación no requiere cola/worker nuevos: como `vault_events` es un índice, cualquier evento perdido puede reconstruirse después desde su tabla de origen real mediante un backfill — que requiere su propia autorización separada, no incluida en esta fase.

**Seguridad**: `vault_events_service.py` filtra `user_id` en absolutamente toda lectura y escritura (`list_vault_events`, `toggle_favorite`, `set_archived`, `search_library_items`), nunca confía solo en RLS. `toggle_favorite`/`set_archived` verifican ownership contra `library_items` antes de actualizar — un intento contra un ítem de otro usuario es un no-op silencioso que retorna `False`, no una excepción ni un error genérico (así el caller puede distinguir "no existe/no es tuyo" sin filtrar cuál de los dos es el caso).

**Nada de esto está todavía conectado a ningún endpoint ni a ningún flujo real de captura de eventos** — eso es exactamente el alcance de la Fase B (no autorizada), que esta fase deja lista para implementarse sin fricción.

## 4. Tests ejecutados y resultados

```
ENV_FILE=.env.development ./venv/bin/python3 -m pytest \
  tests/test_vault_links_service.py \
  tests/test_vault_links_contextual_retrieval_leak.py \
  tests/test_contextual_retrieval_service.py \
  tests/test_contextual_retrieval_integration.py \
  tests/test_contextual_retrieval_feature_flag.py \
  tests/test_vault_events_service.py -q
```
**Resultado: 75 passed, 2 warnings** (warnings preexistentes de Pydantic/gotrue, no relacionados). Cero regresiones.

`tests/test_vault_events_service.py` (13 tests nuevos) cubre explícitamente:
- Inserción correcta de eventos, normalización de ticker.
- No-op seguro ante campos requeridos faltantes.
- **Nunca propaga una excepción** aunque la base de datos falle (test con un doble que lanza `RuntimeError`).
- Idempotencia real del `dedup_key` (misma clave, 3 llamadas → 1 fila) y que el `dedup_key` está correctamente aislado por usuario (misma clave, dos usuarios distintos → 2 filas, no colisión).
- **Aislamiento cross-user en lectura**: `list_vault_events` nunca devuelve filas de otro usuario con los mismos filtros.
- Filtros por `event_type`/`entity_type`.
- **Aislamiento cross-user en escritura**: `toggle_favorite` y `set_archived` son no-ops verificados contra un ítem de otro usuario (la fila de B queda intacta).
- Round-trip de archivar/desarchivar.
- `search_library_items` correctamente acotado por `user_id` y excluye archivados por defecto.

## 5. Riesgos y limitaciones pendientes

- `vault_events` no tiene todavía ningún escritor real conectado (ninguna llamada desde `library.py`, `research_engine.py`, `decisions.py`, etc.) — es deliberado, Fase B.
- El full-text search (`search_vector`) no pudo probarse end-to-end contra Postgres real (sin instancia local corriendo); el doble de test no emula `tsvector`/`to_tsquery`, así que los tests de `search_library_items` verifican el *scoping* (usuario/archivado), no el matching semántico del texto en sí. Recomendado: una prueba de integración real contra una instancia Postgres (local o Supabase Local) antes de considerar el FTS validado en producción.
- `library_items.search_vector` usa configuración `'spanish'` — textos en inglés seguirán teniendo coincidencia parcial por tokenización pero sin stemming óptimo; aceptable para Fase A, revisar si el contenido bilingüe crece.
- El mecanismo de reconciliación para eventos perdidos sigue siendo conceptual (un backfill futuro sobre las tablas de origen) — no existe código de backfill todavía, ni se autorizó a ejecutar uno.
- Ningún cambio de Fase A fue probado contra una instancia real de Postgres/Supabase (local ni remota) — solo contra los dobles de prueba en memoria. El SQL de ambas migraciones fue revisado manualmente contra la convención de `133_vault_links.sql` y verificado con un chequeo de balance de paréntesis, pero no ejecutado.

## 6. Confirmación

- **Ninguna migración fue aplicada** a ningún entorno (local-en-ejecución ni remoto). Los archivos `.sql` existen solo en el working tree.
- **Ninguna base de datos de producción fue tocada ni consultada.**
- **No se ejecutó backfill alguno.**
- **No se activó Contextual Retrieval globalmente** (sin cambios en su feature flag).
- **No se implementó nada de las Fases B–F.**
- **No hubo commits, pushes ni deploys.**

Deteniéndome aquí, como fue instruido, a la espera de autorización para continuar a la Fase B.
