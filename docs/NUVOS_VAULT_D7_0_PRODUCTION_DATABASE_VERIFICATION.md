# NUVOS VAULT — D.7.0: Production Database Verification (READ-ONLY)

**Modalidad:** auditoría de solo lectura. No se ejecutó ninguna migración, DDL, DML, backfill ni reconciliación. No se modificó ningún archivo del proyecto, variable de entorno ni configuración de Supabase. Todas las consultas fueron `SELECT` contra `information_schema`/`pg_catalog`, o conteos agregados (`count(*)`) — nunca se leyó contenido financiero o personal de ningún usuario.

**Herramienta usada:** `supabase db query --linked` (Supabase CLI v2.117.0, ya vinculado a este proyecto). La conexión se autentica como `postgres` (rol superusuario de la Management API), lo cual confirma que lo que se observó es el estado real de la base, sin el riesgo de que una política RLS ocultara tablas o filas existentes.

---

## 1. Executive Summary

**La conclusión de D.6 ("las migraciones 135/136/137 nunca se aplicaron") debe corregirse: las tres SÍ están aplicadas en producción y su esquema coincide exactamente con el SQL local**, columna por columna, índice por índice, con una sola discrepancia menor (RLS habilitado en `vault_reconciliation_state`, ver §3).

Sin embargo, esta verificación encontró un **problema crítico nuevo, no cubierto por D.6**: la migración **133 (`vault_links`)** — de la que depende toda la funcionalidad de Conexiones (D.5) y el toggle "Relaciones" de Guardados (D.3/D.4) — **no existe en producción**. La tabla `vault_links` no está en `information_schema.tables`. Esto no estaba en el alcance que me informaste como aplicado (solo mencionaste 135/136/137), y es la pieza que más cambia el veredicto de preparación para producción.

Un segundo hallazgo, de producto más que de esquema: las tablas que alimentan "Mi tesis" (`user_investment_theses`), Metas (`user_financial_goals`) y Guardados (`library_items`) están **completamente vacías** en producción (0 filas cada una) — nadie ha usado aún esas funciones reales. Solo `investment_decisions` tiene datos reales (1,968 filas, 5 usuarios), así que Decisions es la única pantalla de Vault con contenido real hoy. Esto no es un defecto de la migración; es contexto necesario para interpretar cualquier otra verificación de "funciona con datos reales".

---

## 2. Migration Status

| Migración | Archivo local | Estado en historial | ¿Coincide con SQL local? | Discrepancia |
|---|---|---|---|---|
| 135 | `135_vault_events.sql` | No aparece en `supabase migration list` (este proyecto nunca usó el flujo CLI `supabase/migrations`; las migraciones se aplican a mano, como confirmaste) | **Sí, exacto** | Ninguna |
| 136 | `136_library_items_favorites_search.sql` | Idem — no hay tracking vía CLI | **Sí, exacto** | Ninguna |
| 137 | `137_vault_reconciliation_state.sql` | Idem | **Sí, en tabla/columnas/PK** | RLS habilitado en producción pese a que el SQL documenta explícitamente "No RLS: ... RLS would add a policy with no real access pattern to protect" (ver §3.3) |

**Nota metodológica:** `supabase migration list` no es la fuente de verdad aquí — devuelve `{"migrations":[]}` porque este proyecto nunca adoptó el flujo de migraciones versionado del CLI (`supabase/migrations/`); las migraciones viven en `backend/migrations/*.sql` y se aplican manualmente. Por eso la verificación real fue consultar `information_schema`/`pg_catalog` directamente contra el esquema vivo, no el historial de migraciones del CLI.

**Hallazgo fuera del alcance original pero directamente relevante:** migración **133 (`vault_links`)**, que sí está *git-tracked* en el repo (commit existente) y de la que depende directamente el código de Vault, **no está aplicada en producción**. Ver §6.

---

## 3. Schema Verification

### 3.1 `public.vault_events` (migración 135) — **VERIFIED**

- **13 columnas**, todas presentes con tipo y nullability exactos: `id uuid PK`, `user_id uuid NOT NULL`, `event_type text NOT NULL`, `title text NOT NULL`, `description text NULL`, `source_module text NOT NULL`, `entity_type text NULL`, `entity_id uuid NULL`, `ticker text NULL`, `metadata jsonb NOT NULL DEFAULT '{}'::jsonb`, `occurred_at timestamptz NOT NULL`, `created_at timestamptz NOT NULL DEFAULT now()`, `dedup_key text NULL`.
- **Primary key:** `vault_events_pkey PRIMARY KEY (id)` ✓
- **Foreign key:** `vault_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE` ✓ — coincide exacto con el SQL.
- **Índices (4/4, todos exactos):**
  - `idx_vault_events_user_time` — btree `(user_id, occurred_at DESC)`
  - `idx_vault_events_user_ticker` — btree `(user_id, ticker)` partial `WHERE ticker IS NOT NULL`
  - `idx_vault_events_user_entity` — btree `(user_id, entity_type, entity_id)` partial `WHERE entity_id IS NOT NULL`
  - `idx_vault_events_user_dedup` — **unique** btree `(user_id, dedup_key)` partial `WHERE dedup_key IS NOT NULL`
- **RLS:** `relrowsecurity = true`, `relforcerowsecurity = false` (exactamente lo esperado: habilitado, no forzado).
- **Política:** `vault_events_self`, comando `ALL` (`*`), `USING (user_id = auth.uid())`, `WITH CHECK (user_id = auth.uid())` — texto idéntico al SQL local.
- **Conteo real de filas: 0.** Aún no se ha escrito ningún evento (consistente con §3.3 y con el hecho de que `user_investment_theses`/`user_financial_goals` también están vacías — los únicos dos escritores en vivo, `thesis_created`/`thesis_reviewed` y `financial_goal_created`, nunca se dispararon porque nadie ha creado una tesis o meta real todavía).

### 3.2 `public.library_items` — columnas de migración 136 — **VERIFIED**

- `is_favorite boolean NOT NULL DEFAULT false` ✓
- `archived_at timestamptz NULL` (sin default) ✓
- `search_vector tsvector`, **GENERATED ALWAYS AS** `to_tsvector('spanish'::regconfig, (COALESCE(title,'') || ' ' || COALESCE(body,'')))` **STORED** ✓ — expresión, idioma (`spanish`) y modo de generación (`ALWAYS`/almacenada) coinciden exactamente con el SQL.
- **Índices (3/3, todos exactos):**
  - `idx_library_items_search_vector` — GIN sobre `search_vector`
  - `idx_library_user_favorite` — btree `(user_id, is_favorite)` partial `WHERE is_favorite = true`
  - `idx_library_user_archived` — btree `(user_id, archived_at)`
- No se tocó ningún otro índice, columna, política o fila preexistente de `library_items` (confirmado: la tabla sigue con su columnas originales de la migración 027 intactas, más estas 3 nuevas).

### 3.3 `public.vault_reconciliation_state` (migración 137) — **PARTIALLY VERIFIED (discrepancia menor)**

- **5 columnas**, todas correctas: `source_key text PK`, `last_occurred_at timestamptz NULL`, `last_id uuid NULL`, `rows_processed bigint NOT NULL DEFAULT 0`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- **Constraint:** `vault_reconciliation_state_pkey PRIMARY KEY (source_key)` ✓ — único constraint, igual al SQL (no hay FKs, como se esperaba).
- **Discrepancia real:** el SQL documenta explícitamente que esta tabla **no debería tener RLS** ("No RLS: this table holds no user content... RLS would add a policy with no real access pattern to protect"), y el `CREATE TABLE` no incluye ningún `ENABLE ROW LEVEL SECURITY`. Sin embargo, en producción **`relrowsecurity = true`**, y **no existe ninguna política** sobre la tabla (`pg_policy` devuelve 0 filas).
  - **Impacto real:** bajo. Con RLS habilitado y cero políticas, el comportamiento por defecto de Postgres es denegar todo acceso a cualquier rol sujeto a RLS — pero el único consumidor real, `vault_reconciliation_service.py`, siempre corre bajo `service_role` (que ignora RLS por completo, igual que el resto del backend). No hay ningún camino de código que lea esta tabla con un rol distinto a `service_role`.
  - **Causa probable:** dado que confirmaste que las tres migraciones se aplicaron manualmente, lo más probable es que al aplicarlas se haya usado el editor SQL de Supabase, y que el linter/advisor de seguridad del dashboard (que marca cualquier tabla pública sin RLS como hallazgo) haya llevado a habilitarlo manualmente después, sin añadir una política — un ajuste razonable dado el contexto, pero que no coincide con el archivo de migración tal cual está escrito en el repo.
  - **Conteo real de filas: 0.** Confirma, de forma independiente a la lectura de código que hizo D.6, que `vault_reconciliation_service` nunca ha corrido ni una sola vez en producción (ningún watermark se ha escrito jamás).

---

## 4. Code Compatibility

Se verificaron los nombres y tipos de columna que usa cada servicio contra el esquema real (no solo que la tabla exista):

| Servicio | Tablas que toca | Resultado |
|---|---|---|
| `vault_events_service.py` | `vault_events` | **Compatible.** Todas las columnas que el servicio selecciona/inserta existen con el tipo esperado. |
| `vault_reconciliation_service.py` | `vault_reconciliation_state`, `investment_graph_events`, `library_items`, `investment_decisions` | **Compatible en esquema.** Las columnas existen. Sigue sin estar programado en ningún scheduler (reconfirmado: `rows_processed`/filas = 0 en `vault_reconciliation_state`, consistente con el hallazgo de D.6 por lectura de código). |
| `vault_links_service.py` | `vault_links` | **INCOMPATIBLE — tabla inexistente.** Ver §6, hallazgo crítico nuevo. |
| `vault_connections_service.py` | `library_items`, `user_investment_theses`, `user_financial_goals`, `investment_decisions`, y (para 3 de los 4 tipos) `vault_links` vía `vault_links_service` | **Parcialmente incompatible.** La resolución de la entidad (`library_item`, `thesis_version`, `goal`, `investment_decision`) es compatible — las 4 tablas fuente existen con las columnas que `_SUMMARY_FIELDS` espera. Pero el paso de "links" para `library_item`, `thesis_version` y `goal` llama a `vault_links_service.list_links_for_item`/`list_links_for_target`, que fallará con un error de Postgres (`relation "vault_links" does not exist`) sin manejo de excepción — ver §6. Solo `investment_decision` evita esta ruta por completo (el código nunca consulta `vault_links` para ese tipo), así que es el único de los 4 tipos que funciona end-to-end hoy. |
| `vault_overview_service.py` | `user_investment_theses`, `user_financial_goals`, `library_items`, `investment_decisions`, `investment_graph_events` | **Compatible en esquema.** No toca `vault_links` directamente. |
| `vault_research_service.py` | `research_thesis_drafts` (80 filas reales), `user_investment_theses` (0 filas) | **Compatible en esquema.** Funcionará, pero con "Mi tesis" siempre vacío hasta que un usuario real cree una tesis. |

**No se encontraron** columnas consultadas por el código que no existan, tipos que no coincidan, ni constraints incompatibles en ninguna de las tablas que sí existen.

---

## 5. Security Assessment

- **Aislamiento por usuario:** reconfirmado — todas las tablas con contenido de usuario (`vault_events`, `library_items`, `user_investment_theses`, `user_financial_goals`, `investment_decisions`) tienen `user_id` como columna NOT NULL y el código del backend filtra explícitamente por `user_id` en cada consulta (ya verificado archivo por archivo en D.6; no se repitió esa lectura aquí, solo se confirmó que la estructura de columnas sigue intacta).
- **RLS real vs. documentado:**
  - `vault_events`: RLS habilitado, política `vault_events_self` presente y con el texto exacto esperado (`user_id = auth.uid()` tanto en `USING` como en `WITH CHECK`). ✓
  - `library_items`: la migración 136 no tocó RLS/políticas; no se re-verificó su política preexistente en esta auditoría (fuera del alcance de las 3 migraciones, y D.6 ya lo cubrió al nivel de código).
  - `vault_reconciliation_state`: RLS habilitado sin política — ver discrepancia en §3.3. Impacto real: ninguno, porque el único consumidor usa `service_role`.
- **El hecho estructural central sigue vigente:** el backend se conecta con la `service_role` key, que **ignora RLS por completo**. Toda política RLS aquí documentada es defensa en profundidad — la única barrera de seguridad real y efectiva es el filtro `.eq("user_id", user_id)` de cada función de servicio, no la política de Postgres. Esto ya estaba establecido en D.6 y esta verificación no encontró nada que lo contradiga.
- **No se leyó ningún dato personal o financiero de ningún usuario.** Los únicos datos de fila leídos fueron conteos agregados (`count(*)`, `count(distinct user_id)`) para confirmar si las tablas tenían contenido real, nunca su contenido.

---

## 6. Discrepancies

### 6.1 CRÍTICO — `vault_links` (migración 133) no existe en producción

`SELECT table_name FROM information_schema.tables WHERE table_name = 'vault_links'` devuelve **cero filas**. Confirmado también por un `SELECT table_name ... WHERE table_name LIKE '%vault%'`, que solo devuelve `vault_events` y `vault_reconciliation_state` — `vault_links` no aparece.

Esto no formaba parte de lo que mencionaste como "ya aplicado" (135/136/137), pero es la tabla de la que depende **toda** la función de Conexiones (D.5) y el toggle "Relaciones" de Guardados (D.3/D.4, ya en producción como funcionalidad shippeada antes de esta sesión).

**Impacto real hoy:** parcialmente enmascarado por la falta de datos (§1, §4) — como `library_items`, `user_investment_theses` y `user_financial_goals` están vacías, ningún usuario real puede todavía llegar a un `entity_id` válido de esos 3 tipos para disparar la consulta rota. Pero en el momento en que **cualquier usuario real guarde un ítem en Guardados y abra "Relaciones" o "Conexiones"**, o cree una tesis o meta y navegue a su página de Conexiones, el backend lanzará una excepción no controlada (`relation "vault_links" does not exist`) — un 500 real, visible como `ErrorState` en el frontend (gracias a que D.1–D.5 sí construyeron el manejo de errores correctamente), pero sin ningún dato real detrás.

**Severidad:** crítica, porque rompe una función que el usuario cree que ya está lista para producción (D.5 la dio por completada), y porque el error solo se manifestará la primera vez que haya datos reales — exactamente el momento en que el producto empiece a usarse de verdad.

**Recomendación (no implementada, a la espera de tu autorización):** aplicar manualmente la migración 133 (`vault_links`) con el mismo procedimiento que usaste para 135/136/137, antes de considerar D.5 (Conexiones) lista para producción.

### 6.2 Menor — RLS en `vault_reconciliation_state` no coincide con el SQL documentado

Ver §3.3. Impacto real nulo (el único acceso es vía `service_role`), pero vale la pena decidir si se añade una política explícita (aunque sea trivial, p. ej. "deny all") para que la base real refleje la intención documentada, o si se actualiza el comentario del archivo de migración para reflejar que el proyecto ahora habilita RLS por defecto en toda tabla nueva de `public`.

---

## 7. Remaining D.6 Findings — estado actualizado

| Hallazgo de D.6 | Estado tras D.7.0 |
|---|---|
| "Migraciones 135/136/137 nunca aplicadas/comprometidas" | **Resuelto / corregido.** Las tres SÍ están aplicadas en producción, con el esquema exacto esperado (una discrepancia menor de RLS en 137, ver §3.3). |
| "`vault_reconciliation_service` nunca programado → 5/8 tipos de evento de Timeline nunca aparecen" | **Sigue pendiente, y ahora confirmado también por datos reales:** `vault_reconciliation_state` tiene 0 filas en producción — nunca ha corrido ni una vez. Esta auditoría no revisó de nuevo el código (ya lo hizo D.6 vía grep), solo confirmó el síntoma en la base real. |
| "Favoritos/archivado/búsqueda de Guardados son código muerto (sin endpoint)" | **Sigue pendiente, sin cambios.** Las columnas sí existen y están bien formadas en producción (§3.2), pero `library.py` sigue sin seleccionarlas ni filtrarlas — eso es un gap de código, no de base de datos, y D.7.0 no tocó código. |
| "Research hace 6 queries secuenciales sin `asyncio.gather`" | **Sigue pendiente, sin cambios** — hallazgo de código, no de esquema; fuera del alcance de esta verificación. |
| "Pruebas de integración backend no ejecutadas (bloqueadas por el guard de producción)" | **Sigue sin poder ejecutarse en este entorno**, y correctamente así: el guard de `conftest.py` existe exactamente para impedir que un test suite corra contra este mismo proyecto de producción que acabamos de verificar — no se intentó rodearlo. |
| **Nuevo, no estaba en D.6:** `vault_links` (migración 133) no aplicada | **Hallazgo nuevo de D.7.0**, ver §6.1. Es, en la práctica, más urgente que los dos hallazgos críticos originales de D.6, porque bloquea una función que ya se consideró "completa" (D.5). |
| **Nuevo, no estaba en D.6:** `user_investment_theses`, `user_financial_goals`, `library_items` vacías en producción | **Hallazgo nuevo de D.7.0**, de producto, no de esquema. No es un bug — es el estado esperado de una función recién lanzada sin adopción todavía — pero cambia lo que significa "probar con datos reales": hoy, solo Decisions tiene datos reales para probar. |

---

## 8. Final Verdict

| Migración | Veredicto |
|---|---|
| **135 — `vault_events`** | **VERIFIED.** Esquema, índices, PK, FK, RLS y política coinciden exactamente con el SQL local. |
| **136 — `library_items` favorites/search** | **VERIFIED.** Columnas, tipos, defaults, generación de `search_vector` e índices coinciden exactamente con el SQL local. |
| **137 — `vault_reconciliation_state`** | **PARTIALLY VERIFIED.** Tabla, columnas y PK coinciden exactamente; RLS habilitado en producción contradice el diseño documentado en el propio archivo de migración (impacto real: ninguno, dado que el único consumidor usa `service_role`). |
| **133 — `vault_links`** (fuera del alcance original, pero crítico para el código) | **DISCREPANCY FOUND.** La tabla no existe en producción. Bloquea Conexiones (D.5) y "Relaciones" en Guardados (D.3/D.4) en cuanto haya datos reales de `library_item`, `thesis_version` o `goal`. |

No se declaró "VERIFIED" en ningún caso basándose solo en el historial de migraciones (que, de hecho, no registra nada de este proyecto vía CLI) — cada veredicto se basa en haber comparado columna por columna, índice por índice, constraint por constraint, y la definición real de la política RLS, contra el archivo SQL local.

---

## Resumen ejecutivo (para decisión rápida)

1. **Buenas noticias:** confirmaste correctamente que aplicaste 135/136/137 — y el esquema real coincide con el código al 99%, con solo un detalle menor de RLS sin impacto práctico.
2. **La noticia que cambia el plan:** migración **133 (`vault_links`)** no está en producción. Toda la función de Conexiones que se dio por terminada en D.5, y el toggle "Relaciones" de Guardados, van a fallar con un error real en cuanto un usuario real tenga un ítem guardado, una tesis o una meta y trate de ver sus conexiones.
3. **Contexto necesario:** hoy, en producción, solo `investment_decisions` tiene datos reales (1,968 filas / 5 usuarios). Guardados, Mi Tesis y Metas están completamente vacíos — así que gran parte de Vault aún no se ha probado con uso real, independientemente de si el esquema está bien o no.

**No se corrigió nada.** Me detengo aquí, a la espera de tu autorización, exactamente como pediste. La decisión más urgente, si quieres tomarla, es si aplicar la migración 133 ahora (mismo procedimiento manual que usaste para las otras tres) antes de dar por cerrado D.5.
