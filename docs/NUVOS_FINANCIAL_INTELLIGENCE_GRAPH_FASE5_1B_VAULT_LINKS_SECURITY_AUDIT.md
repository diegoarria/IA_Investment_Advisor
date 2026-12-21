# Auditoría de seguridad — ownership e integridad de `vault_links`

**Documento de auditoría únicamente, basado en lectura directa del código y en pruebas existentes ya ejecutadas en modo de solo lectura (sin modificar nada). No se creó ningún proyecto externo, no se conectó nada a Supabase, no se usó Docker, no se aplicó ninguna migración, no se modificó código ni configuración, no se activó Contextual Retrieval, no se generó ningún costo, no hubo commits/push/deploy.** Toda la evidencia de este documento proviene de: (a) lectura completa de `app/services/vault_links_service.py`, `app/api/routes/vault_links.py`, `app/services/contextual_retrieval_service.py`, las migraciones 027/061/133; y (b) la ejecución (sin modificar nada) de la suite de pruebas ya existente `tests/test_vault_links_service.py` (15/15 pasaron, estado sin cambios).

---

## 1. ¿Cómo valida `vault_links_service.py` que `to_ref` pertenece al mismo usuario?

En `create_link()` (único punto de escritura que inserta en `vault_links`), antes de cualquier `insert`:

```python
if not await _owns_library_item(user_id, from_item_id):
    raise HTTPException(status_code=404, ...)
if not await _owns_target(user_id, to_type, to_ref):
    raise HTTPException(status_code=404, ...)
```

- `_owns_library_item(user_id, item_id)`: `SELECT id FROM library_items WHERE id = item_id AND user_id = user_id` — confirma que la nota/elemento de origen (`from_item_id`) es del usuario que crea el vínculo.
- `_owns_target(user_id, to_type, to_ref)`: `SELECT id FROM {user_investment_theses|user_financial_goals} WHERE id = to_ref AND user_id = user_id` — confirma que el destino (`to_ref`) también es del mismo usuario.

Confirmé (migraciones 027/061) que ambas tablas destino (`user_investment_theses`, `user_financial_goals`) y `library_items` tienen una columna real `user_id UUID NOT NULL REFERENCES auth.users(id)` — la consulta de ownership compara contra la columna correcta.

**Corrección a mi propio documento anterior (`FASE5_1B_VALIDATION_PLAN.md`, prueba #5)**: ahí asumí, basándome sólo en el comentario de la migración 133, que un vínculo hacia la tesis de otro usuario **sí se insertaría**. Al leer el código real de `create_link()` (que no había leído línea por línea en ese momento), esto es **incorrecto** — `_owns_target` sí lo bloquea, con `HTTPException(404)`. Corrijo esto explícitamente aquí para no dejar una afirmación equivocada en dos documentos.

## 2. ¿Todas las rutas de creación/lectura/actualización/eliminación aplican esta validación?

| Ruta | Valida ownership de `to_ref`/`from_item_id` al escribir | Valida ownership al leer |
|---|---|---|
| `POST /vault-links` (`create_link`) | **Sí**, ambos lados, antes de insertar | n/a |
| `GET /vault-links/by-item/{item_id}` (`list_links_for_item`) | n/a (sólo lee) | Filtra `vault_links` por `user_id` — correcto. Pero `_resolve_target()` (resuelve el destino para mostrarlo) **no vuelve a filtrar por `user_id`**, confía en que el `to_ref` guardado ya es válido (ver §3 hallazgo crítico) |
| `GET /vault-links/by-target` (`list_links_for_target`) | n/a (sólo lee) | Filtra `vault_links` por `user_id` — correcto. Pero la resolución del `item` (nota de origen) **tampoco vuelve a filtrar `library_items` por `user_id`** — mismo patrón |
| `DELETE /vault-links/{link_id}` (`delete_link`) | n/a (sólo borra) | `DELETE FROM vault_links WHERE id = link_id AND user_id = user_id` — correcto, sólo borra filas propias |
| **No existe ninguna ruta de actualización** (`PATCH`/`PUT`) — los vínculos son inmutables: se crean o se borran, nunca se editan. | — | — |

**No hay ninguna ruta que omita la validación de ownership en el momento de crear un vínculo.** El `user_id` siempre viene del token verificado (`get_current_user_id`), nunca del cuerpo de la petición — confirmado leyendo las 4 rutas completas de `vault_links.py`.

## 3. Hallazgo crítico: la validación de ownership ocurre **una sola vez, al escribir** — las rutas de lectura confían ciegamente en que esa validación ya se hizo

`_resolve_target(to_type, to_ref)` (usado por `list_links_for_item`) y la resolución de `item` dentro de `list_links_for_target` hacen, ambas, una consulta **sin filtro de `user_id`**:

```python
# _resolve_target — sin filtro de usuario:
db.table(_TARGET_TABLE[to_type]).select(...).eq("id", to_ref).limit(1)

# dentro de list_links_for_target — sin filtro de usuario:
db.table("library_items").select(...).eq("id", link["from_item_id"]).limit(1)
```

Esto es seguro **hoy**, porque la fila de `vault_links` que alimenta estas consultas sólo pudo haberse creado pasando por `create_link()`, que sí valida ambos lados antes de insertar. Pero es una validación de un solo punto: **si alguna vez existiera una fila de `vault_links` con un `to_ref` o `from_item_id` que no pertenece al mismo usuario — por un bug futuro en `create_link`, por una regresión de código, o por una escritura directa a la base de datos — ninguna de las rutas de lectura lo detectaría ni lo bloquearía.** Confirmé, buscando en todo `app/`, que `create_link()` es el **único** punto del código que hace `insert` en `vault_links` — no hay otra ruta de escritura hoy.

## 4. ¿Puede `contextual_retrieval_service.py` recuperar información de otro usuario a través de un vault_link manipulado?

Tracé el flujo exacto: `gather_context(user_id=A, ...)` → `_fetch_vault_relaciones(user_id=A, thesis_id=<id de la tesis vigente de A>)` → `list_links_for_target(A, "thesis_version", <id de la tesis de A>)`.

Puntos clave de este flujo específico:
- El `to_ref` usado en esta llamada es **siempre la tesis vigente del propio A** (resuelta antes, también con filtro de usuario) — nunca un valor controlado por el atacante. Por eso, el filtro `.eq("to_ref", to_ref)` de `list_links_for_target` ya garantiza que sólo se consideran vínculos hacia la propia tesis de A.
- Pero el **texto que termina en el prompt de Arthur** (`"Nota vinculada a tu tesis de {ticker}: \"{título}\""`, en `contextual_retrieval_service.py` líneas 316-325) viene del **título de `from_item_id`** — y esa resolución, como se vio en §3, **no vuelve a verificar que `from_item_id` pertenezca a A**.

**Conclusión concreta**: si (y sólo si) existiera una fila de `vault_links` con `user_id=A`, `to_type='thesis_version'`, `to_ref=<tesis de A>`, pero `from_item_id` apuntando a una nota real de B — algo que `create_link()` bloquea hoy correctamente — esa nota de B **sí se inyectaría, con su título real, en el contexto que Arthur recibe sobre A**. Es un camino de fuga real y concreto **si la comprobación de `_owns_library_item` llegara a fallar alguna vez** — no es un escenario hipotético sin mecanismo, es exactamente el mecanismo que existiría si esa única comprobación fallara.

**Hoy, a través de la superficie de API expuesta, no encontré ninguna forma de provocar esa fila inválida** — `create_link()` es la única puerta, y valida ambos lados antes de insertar.

## 5. ¿El uso de `service_role` permite que un vínculo malicioso evada las protecciones esperadas?

Sí, de forma estructural — no como una falla nueva, sino como una propiedad conocida de cómo está construido el backend (documentada en Fase 5.1B, §3): `get_supabase()` usa siempre la clave `service_role`, que **bypassa RLS por completo a nivel de Postgres**, para toda la aplicación, siempre. Esto significa:

- La política RLS `vault_links_self` (`user_id = auth.uid()`) **nunca se ejerce cuando el backend escribe o lee esta tabla** — ni para bien ni para mal, da igual lo que la política diga, porque `auth.uid()` ni siquiera resuelve a nada bajo `service_role`.
- La única protección real contra un `vault_link` cruzado entre usuarios es, hoy, **una sola función de Python (`create_link()`'s dos chequeos de ownership)**. No hay una segunda capa independiente: ni una restricción de Postgres (no es expresable en un `CHECK` porque cruza tablas — lo dice el propio comentario de la migración 133), ni RLS (inútil bajo `service_role`), ni un trigger de base de datos (no existe ninguno en todo el esquema, confirmado en la auditoría de Fase 5.1B).
- **Esto es un punto único de falla por diseño, no un error introducido recientemente.** Si ese chequeo de Python se elimina, se modifica incorrectamente, o se bypassea alguna vez (por ejemplo, un script administrativo futuro que inserte directamente usando `service_role` sin pasar por `create_link()`), no hay ninguna otra barrera que lo detenga.

## 6. Consecuencias para la privacidad si este escenario ocurriera

Si el único chequeo fallara: un usuario podría ver, en su propio chat con Arthur, el **título real** de una nota privada de otro usuario (a través del flujo de §4), o — si fallara el otro lado (`_owns_target`) — podría ver, en las pantallas que usan `list_links_for_item`/`by-item`, el **resumen de la tesis** (`ticker`, `version`, `thesis_summary`) o la **etiqueta y monto de una meta financiera** (`goal_type`, `label`, `target_usd`) de otro usuario. Esto afecta directamente la confianza del producto (ver `project_nuvos_care_framework` y el principio de que "la confianza es el producto") — sería una fuga real de contenido personal y financiero entre usuarios, no un detalle técnico menor.

---

## 7. Pruebas que pediste — cuáles ya puedo demostrar por inspección/mocks y cuáles requieren una base de datos real

| # | Escenario | Demostrable hoy (inspección + pruebas mock existentes) | Requiere base de datos real |
|---|---|---|---|
| 1 | A intenta crear un vínculo hacia una tesis de B | **Ya demostrado** — `tests/test_vault_links_service.py::test_cannot_link_to_another_users_thesis` (ya existe, ya ejecutado, pasa) confirma `HTTPException(404)` | Confirmar que el mismo resultado ocurre contra Postgres real, no sólo contra el doble simulado del cliente Supabase (para descartar cualquier diferencia de comportamiento entre el mock y `supabase-py` real) |
| 2 | A intenta crear un vínculo hacia una meta de B | **Ya demostrado** — `test_cannot_link_another_users_library_item` cubre la combinación equivalente (item de B + meta propia); el caso exacto "item propio + meta de B" no tiene una prueba dedicada hoy, pero ejercita la misma función `_owns_target`, ya probada para tesis. **Recomiendo añadir la prueba dedicada exacta, aunque la cobertura lógica ya exista** — no la agregué (restricción de no modificar código) | Igual que el caso 1 |
| 3 | A intenta consultar un vínculo perteneciente a B | **Ya demostrado** — `test_list_links_for_item_only_returns_that_users_rows` y `test_list_links_for_target_never_crosses_users` (éste último prueba explícitamente "A adivinando el id de la tesis de B") — ambas pasan hoy | Validar que el filtro `.eq("user_id", ...)` de `supabase-py` se traduce correctamente a SQL real contra PostgREST (el mock simula el AND de filtros en Python, no en SQL real) |
| 4 | Un vínculo manipulado provoca recuperación de contexto de B para Arthur cuando el usuario autenticado es A | **No demostrado todavía por ninguna prueba existente** — tracé el mecanismo exacto en §4 por lectura de código, pero ninguna prueba hoy construye deliberadamente una fila de `vault_links` con `from_item_id` ajeno (todas las pruebas existentes sólo pasan por `create_link()`, que ya bloquea esto). **Esta es la prueba nueva de mayor valor** — se puede escribir hoy mismo con el mismo arnés de mocks ya existente (sembrando la fila de `vault_links` directamente con `db.seed(...)`, saltándose `create_link()` a propósito) para confirmar que, si esa fila inválida existiera, `_fetch_vault_relaciones` SÍ expondría el título ajeno — no requiere base de datos real, es una prueba de la lógica de lectura, no de la de escritura | Confirmar con RLS real que una fila así jamás podría llegar a existir si algo alguna vez escribiera con la clave `anon` en vez de `service_role` (ver Fase 5.1B, prueba #4 de esa tabla) |
| 5 | A intenta modificar o eliminar un vínculo de B | **No existe ninguna ruta de modificación** (confirmado en §2) — nada que probar ahí. Para eliminación: **ya demostrado** — `test_delete_link_only_own_row` confirma que `delete_link` filtra por `user_id`, así que un `DELETE` contra el id de un vínculo de B simplemente no afecta ninguna fila (devuelve `False`/404), nunca borra la fila de B | Confirmar el mismo resultado contra RLS real como capa adicional (aunque, igual que arriba, bajo `service_role` esto no la ejercería) |

## 8. Veredicto sobre si es seguro avanzar a la creación del proyecto de pruebas

**Sí es seguro avanzar a la creación del proyecto de pruebas de Fase 5.1C, con una condición:** antes o durante esa fase, se debe escribir la prueba nueva del escenario #4 (la de mayor valor, ejecutable hoy mismo con mocks, sin necesidad de esperar al proyecto real) para dejar documentado con evidencia — no sólo con lectura de código — exactamente qué pasaría si la única barrera existente fallara alguna vez.

**No encontré ninguna vulnerabilidad explotable hoy a través de la superficie de API expuesta** — `create_link()` es la única puerta de escritura y valida correctamente ambos lados (corrigiendo mi propia suposición incorrecta del documento anterior). Lo que sí encontré es una **debilidad arquitectónica real y ya documentada por el propio autor del código** (la ausencia de una segunda capa de defensa independiente de `create_link()`): un único punto de falla, sin red de seguridad en la base de datos (ni CHECK, ni trigger, ni RLS efectiva bajo `service_role`).

### Corrección mínima recomendada (no implementada — para tu autorización separada)

1. **Capa de aplicación (la más barata, recomendada primero)**: hacer que `_resolve_target()` y la resolución de `item` dentro de `list_links_for_target()` reciban y apliquen también el filtro `user_id` — una re-verificación de ownership en el momento de leer, no sólo al escribir. Esto cierra el camino de fuga de §4 incluso si `create_link()` tuviera una regresión futura, sin tocar la base de datos.
2. **Restricción en PostgreSQL (defensa adicional, más robusta pero más trabajo)**: un trigger `BEFORE INSERT/UPDATE` en `vault_links` que verifique, dentro de la propia base de datos, que `to_ref` pertenece a `user_id` en la tabla correspondiente según `to_type`, y que `from_item_id` pertenece a `user_id` en `library_items`. A diferencia de RLS, un trigger se ejecuta sin importar qué clave (`service_role` o `anon`) hizo la escritura — cerraría el punto único de falla de raíz, no sólo en la capa de aplicación.
3. **RLS**: por sí sola, no puede cerrar esto mientras el backend use `service_role` para todo — sólo protegería a un cliente hipotético que se conectara con la clave `anon`, que hoy no existe en este código.

**Recomendación de combinación**: 1 + 2 juntos — la corrección de aplicación es barata y cierra el camino de fuga hacia Arthur de inmediato; el trigger de Postgres es la defensa de fondo que elimina el punto único de falla para siempre, independientemente de qué código futuro toque esta tabla. Ninguna de las dos requiere activar Contextual Retrieval ni tocar producción para diseñarse — sólo para aplicarse, lo cual quedaría, como todo lo demás, sujeto a tu autorización explícita y separada.

**No implementé ninguna corrección.** Quedo a la espera de tu revisión y aprobación antes de continuar con cualquier paso de Fase 5.1C.

---

## 9. Prueba de regresión de seguridad — escenario #4, confirmado con una prueba automatizada (2026-12-20)

Lo que en §7 era "no demostrado todavía por ninguna prueba existente" ahora tiene una prueba dedicada, ejecutada, con evidencia directa — no sólo lectura de código.

**Prueba nueva**: `backend/tests/test_vault_links_contextual_retrieval_leak.py` (archivo nuevo, autocontenido — no modifica `vault_links_service.py`, `contextual_retrieval_service.py`, ni ningún archivo de prueba existente). Dos pruebas:

1. `test_an_invalid_vault_link_row_leaks_bs_note_title_into_as_context` — siembra **directamente** en el doble de base de datos (sin pasar por `create_link()`, a propósito) una fila de `vault_links` con `user_id=USER_A`, `to_ref=<tesis real de A>`, `from_item_id=<nota real y privada de USER_B>`. Llama a `gather_context(USER_A, "¿qué opinas de mi tesis de AAPL?")` usando la función real `list_links_for_target` (deliberadamente **sin mockearla**, a diferencia de `test_contextual_retrieval_service.py`, que sí la mockea y por eso nunca podría haber revelado esto). Todo lo demás (tesis, notas, timeline, diffs de valuación/riesgos) se deja en mocks neutros para aislar la variable bajo prueba.
2. `test_create_link_itself_still_rejects_this_exact_cross_user_case` — prueba de control: confirma, con el mismo par de usuarios y el mismo caso exacto, que `create_link()` (la única puerta de escritura real) sí rechaza este vínculo con `HTTPException(404)` — para dejar claro que la fuga de la prueba 1 depende enteramente de sembrar la fila sin pasar por esa puerta, no de que la puerta esté rota.

### Resultado individual

```
tests/test_vault_links_contextual_retrieval_leak.py::TestVaultLinkOwnershipGapReachesArthursContext::test_an_invalid_vault_link_row_leaks_bs_note_title_into_as_context PASSED
tests/test_vault_links_contextual_retrieval_leak.py::TestVaultLinkOwnershipGapReachesArthursContext::test_create_link_itself_still_rejects_this_exact_cross_user_case PASSED
```

**El comportamiento sospechado en §4 queda confirmado, no sólo por lectura de código**: con la fila inválida sembrada directamente, `result.prompt_block` (el bloque que Contextual Retrieval entregaría a Arthur) contiene literalmente `"Nota privada de B: posición secreta en SOFI"` — el título real de la nota de B, en el contexto de A. La prueba de control confirma, en paralelo, que esa misma fila jamás se habría creado pasando por la API real.

### Resultado de las suites relacionadas (confirmación de que nada existente se rompió)

```
tests/test_vault_links_service.py
tests/test_contextual_retrieval_service.py
tests/test_contextual_retrieval_integration.py
tests/test_contextual_retrieval_feature_flag.py
tests/test_vault_links_contextual_retrieval_leak.py
→ 62 passed
```

Las 15 pruebas preexistentes de `test_vault_links_service.py` y todas las de Contextual Retrieval siguen pasando sin cambios — no se modificó ningún archivo de producción ni ningún archivo de prueba existente.

### Limitaciones de esta prueba (mock, no base de datos real)

- El doble de base de datos (`_FakeDB`/`_FakeTable`) simula el comportamiento de `.eq().eq()` como un `AND` en Python — reproduce fielmente la lógica de la consulta tal como el código de producción la construye, pero **no ejecuta SQL real ni pasa por PostgREST/RLS**. No demuestra qué pasaría con la clave `anon` real ni con las políticas RLS reales (eso sigue siendo exclusivo de Fase 5.1C, con el proyecto de pruebas).
- La prueba demuestra el comportamiento de **lectura** dado que la fila inválida ya existe — no demuestra ni pretende demostrar cómo esa fila podría llegar a existir en la práctica (confirmado en la prueba de control: hoy, no a través de la API real).
- No se ejecutó contra Claude ni ningún modelo real — `gather_context` se probó hasta el punto de construir `prompt_block`; no se envió a ningún LLM.

### Confirmación de restricciones respetadas

No se modificó `vault_links_service.py` ni `contextual_retrieval_service.py`. No se implementó ninguna revalidación de ownership. No se crearon triggers ni migraciones. No se modificó ninguna tabla ni esquema. No se creó ni conectó ningún proyecto Supabase. No se usó Docker ni Supabase Local. No se modificó ningún flag ni se activó Contextual Retrieval. No hubo llamadas pagadas a modelos. No hubo commits, pushes ni deploys.

**Este hallazgo no cambia el veredicto de §8**: sigue siendo seguro avanzar a Fase 5.1C — lo que antes era una fuga trazada por lectura de código ahora es una fuga confirmada con una prueba automatizada, reproducible, que no requirió ninguna base de datos real. La condición de §8 (escribir esta prueba antes de avanzar) queda satisfecha. La decisión de implementar la corrección propuesta en §8 sigue pendiente de tu autorización.
