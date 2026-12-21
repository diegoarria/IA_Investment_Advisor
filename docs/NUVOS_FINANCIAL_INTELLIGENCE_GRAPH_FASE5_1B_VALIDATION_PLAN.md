# Fase 5.1B — Plan de validación de Contextual Retrieval contra un proyecto Supabase de pruebas, aislado

**Documento de procedimiento únicamente. No se ha creado ningún proyecto ni cuenta externa, no se ha conectado nada a ninguna base de datos, no se ha aplicado ninguna migración, no se ha modificado código ni configuración, no se ha usado Docker, no se ha activado Contextual Retrieval, no se ha generado ningún costo, no ha habido commits/push/deploy.** Todo lo que sigue es inspección directa del repositorio (lectura de los 138 archivos de migración y del código de seguridad/guardas existente) y diseño de un procedimiento — nada de esto se ha ejecutado.

---

## 1. Inventario del bundle de migraciones (138 archivos)

Escaneo automatizado de los 138 archivos bajo `backend/migrations/*.sql` en busca de operaciones riesgosas:

| Patrón buscado | Archivos encontrados | Hallazgo |
|---|---|---|
| `DROP TABLE` | 041, 083, 105, 119, 123, 126 | **Todas usan `DROP TABLE IF EXISTS`** sobre tablas que la propia migración (o una anterior en el mismo bundle) creó — 119/123/126 sólo mencionan `DROP TABLE` dentro de un comentario de rollback, nunca ejecutado. Seguro en un proyecto nuevo y vacío. |
| `DROP COLUMN` | 047, 105, 115, 117, 120, 126, 128, 132 | Mismo patrón — columnas que la propia línea de migraciones añadió antes. **132 (`library_entity_refs`) en particular: el único "DROP COLUMN" es un comentario de rollback, nunca ejecutado — la migración real sólo hace un `ADD COLUMN IF NOT EXISTS`.** |
| `TRUNCATE` | Ninguno | — |
| `DELETE FROM` | 035, 040, 041, 043, 062, 066, 068, 082, 094, 095, 105, 110 | Todas son funciones de "borrado de cuenta" (GDPR) invocadas por la aplicación, no DDL destructivo al aplicar el bundle — sobre un proyecto nuevo sin usuarios, no se ejecutan nunca. |
| `ALTER COLUMN ... TYPE` (cast riesgoso) | Ninguno | — |
| `CREATE TRIGGER` | Ninguno | No hay triggers en todo el esquema. |
| `CREATE EXTENSION` / `pg_cron` / `pgvector` / `pg_net` | Ninguno | El esquema no depende de ninguna extensión de Postgres más allá de lo que un proyecto Supabase nuevo trae habilitado por defecto (`pgcrypto`/`uuid-ossp` para `gen_random_uuid()`, `auth.*`). |
| Referencias a `http://`/`https://`/webhook/claves | 079, 100, 117 (y 117_subscription_audit_log) | **Sólo texto de comentario** explicando que Stripe envía webhooks por fuera de la base de datos — ninguna sentencia SQL hace una llamada de red real. |

**Conclusión del inventario**: no encontré ninguna operación genuinamente destructiva fuera de contexto, ninguna dependencia de infraestructura externa viva, y ninguna extensión de Postgres no estándar. El bundle completo debería aplicar limpiamente contra un proyecto Supabase Cloud nuevo y vacío.

## 2. Migraciones 132, 133, 134 — revisión detallada

### 132 — `library_entity_refs.sql`
Puramente aditiva: `ALTER TABLE library_items ADD COLUMN IF NOT EXISTS entity_refs JSONB NOT NULL DEFAULT '[]'::jsonb`. Depende de que `library_items` ya exista (migración 027, muy anterior en el orden numérico — sin conflicto). Ninguna fila existente cambia de forma (el `DEFAULT '[]'` rellena todo). Rollback documentado por el propio autor del archivo como seguro.

### 133 — `vault_links.sql`
Crea la tabla `vault_links` con:
- `user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE` — depende de que el esquema `auth.*` exista, lo cual es automático en cualquier proyecto Supabase (no se crea en ninguna migración de este repo, viene del propio producto).
- `from_item_id UUID REFERENCES library_items(id) ON DELETE CASCADE` — depende de 027, igual que 132.
- `to_type`/`to_ref` sin FK real (son `TEXT`), porque apuntan a dos tablas distintas según el caso (`user_investment_theses` o `user_financial_goals`) — **esta es una limitación de integridad documentada por el propio autor de la migración**: la RLS y el `UNIQUE` constraint no pueden garantizar que `to_ref` pertenezca realmente al mismo usuario; esa comprobación vive sólo en `app/services/vault_links_service.py`, en la capa de aplicación. **Esto no es un hallazgo mío nuevo — está en el comentario de cabecera de la propia migración** — pero es exactamente el tipo de cosa que una prueba de aislamiento entre dos usuarios debe intentar explotar (ver §5).
- RLS real y correcta: `CREATE POLICY vault_links_self ON vault_links FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid())` — ésta sí es una política de RLS probable de validar genuinamente (ver hallazgo crítico en §3).

### 134 — `llm_usage_retrieval_meta.sql`
Añade una columna aditiva (`JSONB`, nullable) a `llm_usage_log` (creada en 037, muy anterior). Sin RLS nueva, sin dependencias más allá de 037. El propio archivo confirma en su comentario que nunca se aplicó contra Supabase remoto desde este entorno.

**Orden de ejecución**: los tres dependen únicamente de migraciones mucho más tempranas (027, 037) que ya están muy por debajo en el orden numérico del bundle — **no hay ninguna dependencia circular ni fuera de orden entre 132/133/134 mismas**, y ninguna depende de datos (no de esquema) que sólo existirían en producción.

## 3. Hallazgo crítico para el diseño de las pruebas: el backend NUNCA usa la clave que activa RLS

Revisé `app/core/database.py` (`get_supabase()`, líneas 172-218): **el backend se conecta a Supabase usando siempre `SUPABASE_SERVICE_KEY` (la clave `service_role`)** — nunca la clave `anon`. La clave `service_role` **bypassa RLS por completo a nivel de Postgres**, por diseño de Supabase.

Esto significa algo importante que no era obvio antes de leer el código: **el código actual de la aplicación nunca ejerce las políticas RLS de ninguna tabla, ni siquiera hoy en producción.** Las políticas RLS (incluida la de `vault_links` de arriba) son una capa de defensa para CUALQUIER OTRO cliente que se conecte con la clave `anon` + un JWT de usuario real — no para el propio backend. Confirmé además que `SUPABASE_ANON_KEY` está definida en la configuración pero **nunca se usa en ningún archivo de `app/`** (cero resultados al buscarla) — es un campo muerto desde al menos 2026-09-08, según el propio comentario de `config.py`.

**Consecuencia directa para el diseño de pruebas**: para validar genuinamente que una política RLS como `vault_links_self` funciona, la prueba **no puede pasar por el cliente normal del backend** (que usa `service_role` y por tanto nunca podría fallar por RLS, config esté bien o mal escrita). Se necesita un cliente de prueba separado, autenticado como un usuario real (clave `anon` + sesión de ese usuario), que intente leer/escribir filas de otro usuario directamente contra PostgREST. Esto sería una pieza de arnés de pruebas genuinamente nueva — no existe hoy en ningún archivo de este repo.

## 4. Variables de entorno y permisos mínimos necesarios

Para conectar (en una fase posterior, no ahora) un proyecto Supabase de pruebas:

| Variable | Para qué | Alcance mínimo |
|---|---|---|
| `SUPABASE_URL` | Endpoint del proyecto de pruebas | — |
| `SUPABASE_SERVICE_KEY` | Bootstrapping: aplicar el bundle de migraciones, crear usuarios de prueba, leer/escribir sin restricción de RLS para preparar el estado inicial de cada prueba | `service_role` — nunca debe usarse para las aserciones de aislamiento en sí (ver §3) |
| `SUPABASE_ANON_KEY` | **Nuevo uso, nunca antes ejercido en este repo** — crear sesiones de usuario reales para las pruebas de RLS/aislamiento | `anon` — el mínimo necesario para que PostgREST exija el JWT del usuario |
| Credenciales de 2 usuarios de prueba (email/password sintéticos, creados sólo dentro del proyecto de pruebas) | Simular Usuario A y Usuario B para las pruebas de aislamiento | Ninguno fuera del proyecto de pruebas — nunca credenciales reales |

**No se necesita la cadena de conexión directa de Postgres** (mencionada como opcional en `.env.example`) para nada de este plan — todo pasa por el cliente `supabase-py`, igual que en producción.

## 5. Pruebas concretas propuestas (para Fase 5.1C, no ejecutadas ahora)

| # | Prueba | Qué valida | Cliente usado |
|---|---|---|---|
| 1 | Aplicar el bundle completo a un proyecto recién creado y vacío | Que las 138 migraciones aplican en orden sin error, incluidas 132/133/134 | `service_role` (bootstrapping) |
| 2 | Sembrar la fila `contextual_retrieval` vía `set_contextual_retrieval_flag()` y leerla de vuelta | Persistencia real del flag contra Postgres real, no un mock | `service_role` |
| 3 | Crear Usuario A y Usuario B reales (vía `auth.sign_up`), cada uno con su propia tesis/nota/vault_link | Datos base para las pruebas de aislamiento | `service_role` para preparar, `anon`+sesión para leer |
| 4 | Como Usuario A (clave `anon` + sesión de A), intentar `SELECT * FROM vault_links WHERE user_id = '<id de B>'` directamente contra PostgREST | **La prueba real de RLS que el código de la aplicación nunca ejerce hoy** — ¿el `vault_links_self` policy bloquea esto de verdad? | `anon` + JWT de A |
| 5 | Como Usuario A, intentar crear un `vault_link` con `to_ref` apuntando al UUID de una tesis real de B (pero `user_id = A` en la fila) | Explota directamente la limitación documentada en la propia migración 133 (ninguna FK/RLS protege `to_ref` entre usuarios) — **se espera que esto SÍ se inserte** (documentar como limitación conocida, no reportarlo como sorpresa) | `anon` + JWT de A |
| 6 | `gather_context(user_id=A)` contra la base de datos real (no mocks) | Que Contextual Retrieval recupera exactamente los datos de A, nunca de B, usando el flujo real de `service_role` que el backend usa en producción | `service_role` (igual que producción) |
| 7 | Re-ejecutar los Niveles 1/2 de Fase 4D contra esta base de datos real | Que el comportamiento documentado en Fase 4D se sostiene fuera de los mocks | `service_role` |
| 8 | Apagar deliberadamente la fila `system_settings` del flag (borrarla) y confirmar que `is_contextual_retrieval_enabled_for` regresa `False` para todos, contra Postgres real | Que el fail-closed se sostiene con una base de datos real, no sólo con un mock de `get_supabase` | `service_role` |

**Prueba #5 es la más importante de todo este plan**: es la única manera de confirmar, con evidencia real, que la limitación ya documentada en el comentario de la migración 133 (ownership de `to_ref` no protegido por RLS) es real y no sólo teórica — y de decidir, con ese dato en mano, si vale la pena cerrarla antes de activar nada para usuarios reales.

## 6. Recursos y costos — sin asumir gratuidad garantizada

No asumo que el tier gratuito de Supabase Cloud cubre esto sin condiciones, porque sus términos y límites cambian con el tiempo y no debo afirmar cifras que podrían estar desactualizadas. Lo que sí puedo decir con certeza desde el propio código de este repo:

- El volumen de datos de prueba sería mínimo: 138 migraciones de esquema + 2 usuarios sintéticos + un puñado de filas de tesis/notas/vault_links por prueba — muy por debajo de cualquier límite de almacenamiento de un tier gratuito típico.
- El riesgo real de costo no es de almacenamiento sino de **pausa automática por inactividad** (práctica común de tiers gratuitos de bases de datos administradas) — si el proyecto de pruebas se queda inactivo por mucho tiempo, podría pausarse y necesitar reactivación manual antes de la siguiente corrida. Esto no genera cobro, pero sí fricción operativa a tener en cuenta.
- **Antes de crear el proyecto** (en la autorización separada que corresponda), se debe confirmar en `supabase.com/pricing` los límites y condiciones vigentes en ese momento — no los doy aquí por certeza, exactamente como pediste.

## 7. Procedimiento para que ninguna operación se dirija accidentalmente a producción

Esto es lo más importante del documento, y la buena noticia es que **el repositorio ya tiene la mayoría de las piezas de seguridad necesarias, sólo que dos de ellas nunca se han usado:**

1. **Guardas ya existentes y en uso**: `tests/conftest.py`'s `pytest_configure` y `app/core/config.py`'s `assert_not_production_supabase()` comparan `settings.supabase_url` contra `PRODUCTION_SUPABASE_PROJECT_REF = "nyxcqjzeiyptyipigsaz"` (el ref literal del proyecto de producción, hardcodeado) y **se niegan a continuar** si coinciden. El primero ya protege toda la suite de pytest hoy. El segundo, **`assert_not_production_supabase()`, está definido pero confirmé que ningún script lo llama todavía** — ni `check_migrations.py` ni ningún otro.
2. **Regla no negociable para Fase 5.1C**: cualquier script nuevo que vaya a aplicar el bundle o escribir en el proyecto de pruebas debe llamar `assert_not_production_supabase()` como su primera línea, antes de cualquier llamada a la base de datos — convirtiendo el riesgo de "apuntar por error a producción" en una excepción inmediata, no en una operación silenciosa.
3. **Archivo de entorno dedicado y claramente nombrado**: nunca reutilizar `.env` ni `.env.development` — un archivo nuevo (p. ej. `.env.supabase-test`, nunca comiteado) exclusivamente con las credenciales del proyecto de pruebas, para que no haya forma de confundirlo por accidente con el de desarrollo local o producción.
4. **Verificación manual explícita antes de cada ejecución**: imprimir y confirmar visualmente el `project ref` resuelto de `SUPABASE_URL` contra `PRODUCTION_SUPABASE_PROJECT_REF` antes de cualquier operación de escritura — no confiar únicamente en el guard automático como única capa.
5. **El proyecto de pruebas nunca debe compartir credenciales con ningún otro entorno** — ni `SECRET_KEY`, ni claves de Supabase, ni (por supuesto) ningún dato real de usuario.

Ninguna de estas piezas requiere escribir código nuevo para el diagnóstico de hoy — son, en su mayoría, mecanismos que el propio repositorio ya construyó (aunque uno de ellos, el guard reusable, nunca se ha usado en la práctica) y que Fase 5.1C simplemente tendría que empezar a invocar.

---

## 8. Resumen de lo que quedaría pendiente de autorizar por separado (Fase 5.1C)

- Crear el proyecto Supabase Cloud de pruebas (cuenta/proyecto nuevo).
- Generar (regenerar, ya que está desactualizado) `scripts/dev_migration_bundle.sql` incluyendo 132/133/134.
- Escribir un script nuevo y pequeño que llame `assert_not_production_supabase()` primero y luego aplique el bundle contra el proyecto de pruebas.
- Escribir el arnés de pruebas nuevo que use la clave `anon` + sesiones reales de dos usuarios sintéticos (pieza que no existe hoy en ningún archivo).
- Ejecutar las 8 pruebas de la tabla de §5.

**Nada de esto se ha hecho.** Este documento es sólo el procedimiento, los riesgos y los requisitos — quedo a la espera de tu revisión y de las autorizaciones independientes que mencionaste (creación del proyecto, entrega de credenciales, aplicación de migraciones) antes de ejecutar cualquier paso de §8.
