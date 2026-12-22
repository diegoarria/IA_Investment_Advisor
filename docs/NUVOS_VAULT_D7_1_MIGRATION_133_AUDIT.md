# NUVOS VAULT — D.7.1: Migration 133 Audit & Deployment Preparation

**Nota sobre el alcance real de este documento:** este audit se pidió como "auditar antes de aplicar". Durante la verificación se descubrió que **la migración 133 ya fue aplicada manualmente en producción** (confirmaste que la aplicaste tú mismo, en el intervalo entre el reporte D.7.0 y esta solicitud). Por lo tanto, las secciones 1–4 son la auditoría completa pedida (sigue siendo necesaria: hay que confirmar que lo que se aplicó es correcto), y la sección 5 se reinterpreta como **verificación retrospectiva de lo ya aplicado**, no como un plan a futuro — no tiene sentido entregar "el SQL que habría que ejecutar" de algo que ya corrió. Donde el SQL preparado sigue siendo útil es como referencia de lo que *debió* ejecutarse, para compararlo con lo que realmente existe.

**Modalidad:** solo lectura. No se ejecutó ningún DDL/DML, no se modificó ninguna política RLS, ningún archivo del proyecto, ni se hizo commit/push/deploy. Todas las consultas contra producción fueron `SELECT` sobre `information_schema`/`pg_catalog`, más un `count(*)` agregado sin leer contenido de usuario.

---

## 1. Inspección del SQL (`133_vault_links.sql`)

**Qué crea y para qué sirve:** una tabla de relaciones deliberadamente angosta (no un graph-edge genérico) que conecta un `library_items` (un "guardado" de Guardados) con una versión de tesis personal (`user_investment_theses`) o una meta financiera (`user_financial_goals`). El propio comentario del archivo documenta por qué no es más genérica: la mayoría de las relaciones de Nuvos ya resuelven gratis por ticker compartido; esta tabla solo existe para los 2 casos que un ticker compartido no puede expresar. Un tercer caso (comparación multi-ticker/ETF) queda explícitamente diferido porque ese contenido ni siquiera existe todavía.

**Columnas (6):**
| Columna | Tipo | Nullable | Default |
|---|---|---|---|
| `id` | UUID | NO | `gen_random_uuid()` |
| `user_id` | UUID | NO | — |
| `from_item_id` | UUID | NO | — |
| `to_type` | TEXT | NO | — |
| `to_ref` | TEXT | NO | — |
| `created_at` | TIMESTAMPTZ | NO | `NOW()` |

**PK:** `(id)`.
**FKs:** `user_id → auth.users(id) ON DELETE CASCADE`; `from_item_id → library_items(id) ON DELETE CASCADE`. Nota deliberada: `to_ref` **no** es FK — es TEXT puro porque apunta a dos tablas distintas según `to_type`; esa es exactamente la razón por la que el archivo documenta que la integridad de `to_ref` se hace en `vault_links_service.py`, no en la base de datos.
**Constraints:** `CHECK (to_type IN ('thesis_version', 'goal'))`; `UNIQUE (from_item_id, to_type, to_ref)` (evita duplicar el mismo vínculo).
**Índices:** `idx_vault_links_user_from (user_id, from_item_id)`; `idx_vault_links_user_to (user_id, to_type, to_ref)`.
**RLS:** habilitado; política `vault_links_self`, `FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid())`.
**Funciones/triggers/extensiones:** solo `gen_random_uuid()` (ya en uso por `vault_events`, migración 135 — extensión ya disponible, confirmado en producción). No hay triggers.

**Dependencias con otras migraciones/tablas:** depende de que `library_items` (migración 027), `user_investment_theses` y `user_financial_goals` ya existan — las tres son anteriores y ya estaban en producción antes de esta migración. No depende de 135/136/137 ni ellas dependen de 133 (son independientes entre sí).

---

## 2. Compatibilidad con producción (verificado por lectura, ya aplicada)

- **`gen_random_uuid()` disponible:** confirmado (`SELECT gen_random_uuid()` funciona).
- **Tablas referenciadas existen:** `library_items` ✓, `auth.users` ✓, `user_investment_theses` ✓, `user_financial_goals` ✓ — las cuatro con columna `id uuid`, compatible con los tipos que usan las FKs/comparaciones de `to_ref`.
- **No existe una tabla equivalente con otro nombre:** confirmado — antes de esta migración, un `SELECT ... WHERE table_name LIKE '%vault%'` solo devolvía `vault_events` y `vault_reconciliation_state`; no había ninguna tabla preexistente cumpliendo este rol bajo otro nombre.
- **Sin conflictos con objetos existentes:** no había ninguna tabla, índice (`idx_vault_links_user_from`/`idx_vault_links_user_to`) ni política (`vault_links_self`) con esos nombres antes de aplicar la migración.
- **Estado real tras la aplicación (verificado ahora mismo contra producción):**
  - 6/6 columnas, tipos y nullability exactos.
  - PK `vault_links_pkey (id)` ✓
  - FK `vault_links_from_item_id_fkey → library_items(id) ON DELETE CASCADE` ✓
  - FK `vault_links_user_id_fkey → auth.users(id) ON DELETE CASCADE` ✓
  - CHECK `vault_links_to_type_check`: `to_type = ANY (ARRAY['thesis_version','goal'])` ✓
  - UNIQUE `vault_links_from_item_id_to_type_to_ref_key (from_item_id, to_type, to_ref)` ✓
  - Índices `idx_vault_links_user_from` e `idx_vault_links_user_to`, ambos btree, definición exacta ✓
  - RLS: `relrowsecurity = true`, `relforcerowsecurity = false` ✓ (igual que `vault_events`, consistente)
  - Política `vault_links_self`: `USING (user_id = auth.uid())`, `WITH CHECK (user_id = auth.uid())` — texto idéntico al SQL local ✓
  - `COMMENT ON TABLE`: texto idéntico al SQL local ✓
  - **Conteo real de filas: 0** — tabla recién creada, sin datos todavía (ningún usuario ha vinculado nada aún, consistente con que `library_items`/`user_investment_theses`/`user_financial_goals` también están vacías en producción, según D.7.0).

**Conclusión de esta sección: la aplicación fue exacta, sin ninguna discrepancia de esquema.** Es la única de las 4 migraciones de Vault auditadas en D.7.0/D.7.1 con coincidencia 100% perfecta (135 fue exacta también; 136 exacta; 137 tuvo la pequeña discrepancia de RLS).

---

## 3. Compatibilidad con el código

**`vault_links_service.py`:** las columnas que selecciona/inserta (`id, user_id, from_item_id, to_type, to_ref, created_at`) coinciden exactamente con las 6 columnas reales. `TO_TYPES = ("thesis_version", "goal")` coincide exactamente con el CHECK constraint real. `_TARGET_SUMMARY_FIELDS` (`"id, ticker, version, thesis_summary, is_current"` para thesis_version, `"id, goal_type, label, target_usd"` para goal) ya fueron verificados contra las columnas reales de `user_investment_theses`/`user_financial_goals` en D.7.0 — todas existen.

**`vault_connections_service.py`:** llama a `list_links_for_item` (para `library_item`) y `list_links_for_target` (para `thesis_version`/`goal`, vía `TO_TYPES`). Con la tabla ya existiendo, **el hallazgo crítico de D.7.0 (§6.1, "toda llamada a estos 3 tipos lanzará un error 500") queda resuelto** — ahora resolverá normalmente a una lista vacía (`links: []`) en vez de una excepción, porque la tabla existe y simplemente no tiene filas para ningún `from_item_id`/`to_ref` real todavía.

**Endpoints (`app/api/routes/vault_links.py`):** `POST /vault-links` (crear), `GET /vault-links/by-item/{item_id}` (listar por origen), `GET /vault-links/by-target` (listar por destino, reverse lookup), `DELETE /vault-links/{link_id}`. Los cuatro usan `Depends(get_current_user_id)` exclusivamente — ningún `user_id` viaja en el body/query, igual que el resto de Vault.

**Consumidor adicional no mencionado en el brief pero real:** `app/services/contextual_retrieval_service.py` importa `list_links_for_target` para que Arthur pueda citar "notas guardadas vinculadas a esta tesis" en su contexto (Fase 4B/4C del Financial Intelligence Graph). Por el propio comentario de la migración 134 (que estaba seleccionada en tu editor), este motor **todavía no está conectado a `chat.py`** — así que este consumidor sigue inactivo hoy, pero dejará de estarlo en cuanto Fase 4C lo conecte, y en ese momento también dependerá de que esta tabla exista — lo cual ya es cierto ahora.

**Frontend:** `VaultLinksSection` (Guardados) y la pantalla de Conexiones (D.5) consumen estos mismos endpoints/campos; ya fueron construidos en D.3–D.5 contra el contrato exacto que el backend expone, sin cambios de contrato necesarios.

**Conclusión: el esquema coincide exactamente con lo que el backend y el frontend esperan — no se requiere ningún cambio de código.**

---

## 4. Seguridad

- **Aislamiento por `user_id`:** la fila de `vault_links` siempre lleva su propio `user_id`, verificado en cada lectura/escritura del servicio (`create_link`, `list_links_for_item`, `list_links_for_target`, `delete_link` filtran todos por `.eq("user_id", user_id)`).
- **Ownership del destino (`to_ref`) — el punto más delicado de esta tabla:** como el propio archivo de migración documenta, `to_ref` es TEXT sin FK, así que RLS **no puede** garantizar que el destino pertenezca al mismo usuario que el vínculo. Esto se verificó en código, no se asumió:
  - **Al escribir** (`create_link`): `_owns_library_item` y `_owns_target` verifican ownership de `from_item_id` y `to_ref` respectivamente, ambos con `.eq("user_id", user_id)`, **antes** de insertar.
  - **Al leer** (`_resolve_target`, usado por `list_links_for_item`): vuelve a verificar `.eq("id", to_ref).eq("user_id", user_id)` — no confía en que el `to_ref` guardado siga siendo del mismo usuario.
  - **Al leer en reversa** (`list_links_for_target`, usado por Arthur y por "N notas vinculadas"): el comentario del propio código documenta que esta fue una corrección real de un hallazgo de auditoría previo (Fase 5.1B) — la fila de `vault_links` por sí sola no garantiza que `from_item_id` siga siendo del mismo usuario, así que vuelve a filtrar `library_items` por `.eq("user_id", user_id)` antes de devolver el título. Esto está cubierto por `tests/test_vault_links_contextual_retrieval_leak.py` (no se ejecutó en esta auditoría de solo lectura, pero el archivo existe y su nombre confirma que el caso ya fue identificado y es objeto de un test dedicado).
- **No se asumió que RLS sustituye estos filtros** — de hecho la verificación confirma lo contrario: RLS en `vault_links` solo protege la fila del vínculo (`user_id = auth.uid()`), nunca el contenido al que `to_ref` apunta: eso solo lo protege el código de la aplicación, exactamente como advierte el comentario del archivo de migración y el docstring del servicio.
- **Comportamiento con `service_role`:** el backend se conecta con `service_role`, que ignora RLS por completo — la política `vault_links_self` es defensa en profundidad, no la barrera real. La barrera real son los `.eq("user_id", user_id)` explícitos descritos arriba, todos presentes y correctos.
- **No se encontró ninguna ruta donde un usuario pueda vincular o leer el recurso de otro usuario.**

---

## 5. Verificación de la aplicación (en vez de "preparación", porque ya se aplicó)

Dado que confirmaste que ya ejecutaste esto manualmente, esta sección documenta (a) el SQL que debió ejecutarse — útil como referencia para comparar contra lo que realmente corriste — y (b) las verificaciones de solo lectura posteriores, ya realizadas con resultado exitoso.

**SQL de referencia (el contenido exacto de `133_vault_links.sql`, para que quede documentado qué se esperaba):**

```sql
CREATE TABLE IF NOT EXISTS vault_links (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  from_item_id UUID NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  to_type      TEXT NOT NULL CHECK (to_type IN ('thesis_version', 'goal')),
  to_ref       TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (from_item_id, to_type, to_ref)
);

CREATE INDEX IF NOT EXISTS idx_vault_links_user_from ON vault_links (user_id, from_item_id);
CREATE INDEX IF NOT EXISTS idx_vault_links_user_to   ON vault_links (user_id, to_type, to_ref);

ALTER TABLE vault_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vault_links_self ON vault_links;
CREATE POLICY vault_links_self ON vault_links
  FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

COMMENT ON TABLE vault_links IS
  'Narrow-scope relations for Nuvos Vault: library_item -> thesis_version | goal. Multi-ticker comparison links deferred until comparison content exists (see Fase 0 doc). Ownership across from_item_id/to_ref is enforced in vault_links_service.py, not by a DB constraint.';
```

**Verificaciones de solo lectura ya realizadas (todas con resultado exitoso, detalladas en §2):** existencia de tabla, 6/6 columnas y tipos, PK, 2 FKs, 1 CHECK, 1 UNIQUE, 2 índices, RLS habilitado, política con texto idéntico, comentario de tabla idéntico, conteo de filas (0, como se espera para una tabla recién creada sin uso real todavía).

**Riesgos de la aplicación que ya ocurrió (evaluados retrospectivamente):** ninguno se materializó. `CREATE TABLE IF NOT EXISTS` es idempotente (si se hubiera ejecutado dos veces por error, no habría fallado ni duplicado nada); el `UNIQUE`/`CHECK`/FKs no tenían filas preexistentes que pudieran violarlos porque la tabla no existía antes; no se tocó ninguna fila de `library_items`, `user_investment_theses` ni `user_financial_goals` (la migración es puramente aditiva, solo `CREATE TABLE` + índices + política — nunca un `ALTER` sobre tablas existentes).

**Procedimiento de recuperación (documentado, no inventado — es el que el propio archivo de migración declara seguro):** `DROP TABLE IF EXISTS vault_links;` — seguro en cualquier momento porque ninguna otra tabla referencia a `vault_links` (solo apunta hacia afuera, nunca es apuntada), y porque hoy tiene 0 filas, así que no hay ningún dato real que perder. No aplica en este momento porque no hay ningún problema que revertir.

---

## Veredicto final

**ALREADY APPLIED — VERIFIED.** La migración 133 ya está en producción (aplicada por ti entre el D.7.0 y esta solicitud) y su esquema real coincide al 100% con el archivo SQL local: tabla, 6 columnas, PK, 2 FKs, 1 CHECK, 1 UNIQUE, 2 índices, RLS + política, y comentario de tabla — todo exacto, sin ninguna discrepancia. Es compatible con todo el código que la consume (`vault_links_service.py`, `vault_connections_service.py`, los 4 endpoints de `vault_links.py`, el frontend de Guardados y Conexiones, y el motor de recuperación contextual de Arthur, aún no conectado a `chat.py`). El hallazgo crítico de D.7.0 sobre esta tabla queda resuelto.

**No se ejecutó ningún cambio en esta sesión.** Me detengo aquí, a la espera de tu autorización explícita antes de cualquier otro cambio en Supabase producción.
