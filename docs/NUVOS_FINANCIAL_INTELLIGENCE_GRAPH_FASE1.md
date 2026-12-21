# Nuvos Financial Intelligence Graph — Fase 1: Fundamentos de datos

**Estado:** Implementado localmente. Nada aplicado a Supabase remoto, nada desplegado, ningún commit/push realizado. Pendiente de aprobación explícita de Diego antes de continuar a Fase 2.

**Alcance ejecutado:** exactamente el aprobado — extensión de `library_items` con `entity_refs`, tabla nueva `vault_links` acotada a los dos casos de uso con contenido real (versión de tesis, meta financiera), y la trazabilidad mínima correspondiente en `investment_graph_events`. Nada de ETF Intelligence, nada de UI nueva (Fase 2), nada sobre `investment_theses` (039).

---

## 1. Resumen ejecutivo

Se construyó la capa de datos del Vault respetando las tres reglas más estrictas de la aprobación: no agregar tipos de contenido sin un camino funcional completo, no construir un grafo genérico, y no tocar nada de producción. El resultado es puramente backend — dos migraciones aditivas (preparadas, no aplicadas), un servicio nuevo con verificación de ownership cruzada entre tablas, y 20 pruebas automatizadas, todas en verde, contra una base de datos de desarrollo aislada (nunca la de producción).

## 2. Arquitectura — qué se conectó y cómo

```
library_items (+entity_refs)
        │
        │ from_item_id
        ▼
   vault_links  ──to_type='thesis_version'──▶  user_investment_theses (ownership verificado)
        │       ──to_type='goal'────────────▶  user_financial_goals   (ownership verificado)
        │
        └─ al guardar un item con ticker ──▶ investment_graph_events (event_type='vault_item_saved')
```

Ningún sistema existente cambió de forma. `user_investment_theses`, `research_thesis_drafts` y `company_valuations` quedaron exactamente como estaban — tal como exigía la condición 1 de la aprobación.

## 3. Archivos creados

| Archivo | Propósito |
|---|---|
| `backend/migrations/132_library_entity_refs.sql` | Columna `entity_refs JSONB` en `library_items` (preparada, no aplicada) |
| `backend/migrations/133_vault_links.sql` | Tabla `vault_links`, acotada a `thesis_version`/`goal` (preparada, no aplicada) |
| `backend/app/services/vault_links_service.py` | Creación/listado/borrado de vínculos, con verificación de ownership cruzada |
| `backend/app/api/routes/vault_links.py` | `POST /api/vault-links`, `GET /api/vault-links/by-item/{item_id}`, `DELETE /api/vault-links/{link_id}` |
| `backend/tests/test_library_entity_refs.py` | 12 pruebas de validación de `entity_refs` |
| `backend/tests/test_vault_links_service.py` | 8 pruebas de ownership, duplicados e integridad |
| `backend/tests/test_library_ownership_and_contract.py` | 7 pruebas: ownership de `library_items` y compatibilidad de contrato de API (añadidas en la validación final, ver `NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE1_VALIDACION.md`) |
| `backend/tests/test_fase1_migrations_shape.py` | 10 pruebas de forma de las migraciones 132/133 (añadidas en la validación final) |

## 4. Archivos modificados (aditivos, sin romper contratos existentes)

| Archivo | Cambio |
|---|---|
| `backend/app/api/routes/library.py` | `entity_refs` añadido a `LibraryItemCreate`/`LibraryItemUpdate` con validación propia; `GET`/`POST` lo exponen; evento de trazabilidad al guardar. `item_type` **no se amplió** — sigue siendo exactamente el mismo enum de 6 valores de la migración 027 |
| `backend/app/services/investment_graph_service.py` | Un `event_type` nuevo, `vault_item_saved`, añadido a la tupla `EVENT_TYPES` (sin CHECK en la base de datos para esta columna — no requiere migración) |
| `backend/app/api/routes/auth.py` | `vault_links` añadido a `_USER_DATA_TABLES` — cubierto automáticamente por `DELETE /api/auth/account` y `GET /api/auth/export-data`, ya existentes |
| `backend/main.py` | Registro del router nuevo (`vault_links.router`) |

**No se tocó** `backend/app/main.py` (un archivo vacío, sin trackear, que ya existía en el repositorio antes de esta sesión — no es el punto de entrada real; se dejó exactamente como estaba).

## 5. Contrato de `entity_refs` (lo que pedía la condición 1: definirlo antes de implementar)

```
entity_refs: [{"type": "ticker", "value": "<TICKER>"}, ...]
```

- `type` admite únicamente `"ticker"` hoy — Nuvos ya trata acciones y ETFs como el mismo tipo de ticker en todo el resto del esquema (`investment_graph_events.ticker`, `user_investment_theses.ticker`); no se inventó una distinción nueva.
- Máximo 10 referencias por item (evita crecimiento sin control).
- Cada valor se valida contra el mismo patrón de ticker que ya usa `etf.py` (`_TICKER_RE`), en mayúsculas, sin duplicados.
- Columna con `DEFAULT '[]'` — ningún item existente cambia de forma; el campo `ticker` singular (el único que mobile usa hoy) sigue funcionando exactamente igual.
- El enum `item_type` de `library_items` **no se amplió**. Verificado en la auditoría previa: en la práctica solo `'note'` tiene un escritor real (mobile). Añadir `etf_comparison`/`company_comparison`/`investment_memo` sin ninguna pantalla que los produzca habría violado directamente la condición 1 ("no agregar tipos que no tengan una implementación funcional de principio a fin") — se deja preparado el contrato de `entity_refs` para cuando Fase 2/3 construya esos tipos con su UI correspondiente, pero no se inventó el tipo por adelantado.

## 6. `vault_links` — alcance exacto implementado

Solo los dos casos con contenido real hoy:

- **`thesis_version`** → `user_investment_theses.id` (tabla real, con UUID por versión).
- **`goal`** → `user_financial_goals.id` (tabla real, con UUID estable).

**Deliberadamente no implementado:** el tercer caso aprobado — comparaciones multiempresa/multi-ETF. Motivo explícito: no existe ningún contenido de "comparación" al que apuntar todavía (ETF Intelligence no persiste nada, confirmado en la auditoría de Fase 0, y la condición 3 de esta aprobación prohíbe construir esa persistencia en esta fase). Agregar un valor al `CHECK` de `to_type` sin ningún productor real habría sido exactamente el tipo de "estructura sin implementación funcional" que las condiciones 1 y 5 de la aprobación rechazan. El esquema queda diseñado para que añadir ese tercer valor, cuando exista contenido de comparación, sea el mismo cambio aditivo de una línea que ya usó la migración 116 — no una migración nueva de forma distinta.

**Integridad implementada (más allá de RLS):**
- `vault_links_service.create_link` verifica que `from_item_id` pertenezca al usuario que hace la petición (consulta a `library_items`).
- Verifica también que `to_ref` pertenezca a ese mismo usuario en la tabla destino (`user_investment_theses` o `user_financial_goals`) — esto es necesario porque `to_ref` es un valor `TEXT` sin FK real (no puede tener una FK porque apunta a dos tablas distintas según `to_type`), así que RLS por sí sola no lo cubre. Esto está probado explícitamente (`test_cannot_link_to_another_users_thesis`, `test_cannot_link_another_users_library_item`).
- Duplicados: `UNIQUE(from_item_id, to_type, to_ref)` a nivel de base de datos, más una verificación previa en el servicio que hace la operación idempotente (crear el mismo vínculo dos veces devuelve el mismo registro, no un error ni una fila duplicada) — probado.
- Huérfanos: `ON DELETE CASCADE` desde `library_items` y desde `auth.users` — si se borra el item o la cuenta, el vínculo desaparece con él, nunca queda apuntando a nada.

## 7. Trazabilidad

Al guardar un item con al menos un ticker (vía el campo `ticker` o `entity_refs`), se registra un evento `vault_item_saved` en `investment_graph_events`, fire-and-forget (mismo patrón que cada otro punto de registro existente — una falla de logging nunca puede romper el guardado). Esto significa que un item del Vault ya aparece en la línea de tiempo de ese ticker (`investment_graph_service.get_company_timeline`) sin ningún código adicional — se reutilizó la función existente tal cual.

## 8. Pruebas ejecutadas y resultado

```
ENV_FILE=.env.development pytest tests/test_library_entity_refs.py tests/test_vault_links_service.py \
  tests/test_library_ownership_and_contract.py tests/test_fase1_migrations_shape.py
→ 37 passed
```

**Validación final rigurosa** (clasificación de las 39 fallas de la suite completa, comparación contra el estado previo sin `git stash`, y cierre de los huecos de cobertura) está en `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE1_VALIDACION.md`.

Regresión dirigida (sistemas relacionados, no tocados por este cambio):
```
tests/test_radar_thesis_service.py, test_research_thesis_engine.py,
test_research_thesis_tracker.py, test_thesis_tracking_gating.py,
test_research_knowledge_store.py
→ 42 + 24 = 66 passed
```

**Importante — guardrail de seguridad respetado, no evadido:** el primer intento de ejecutar pruebas falló intencionalmente (`conftest.py` rechaza correr si `SUPABASE_URL` resuelve al proyecto de producción). Se resolvió apuntando `ENV_FILE=.env.development`, que ya existía en el repositorio como el proyecto de desarrollo aislado (`127.0.0.1:54321`) — exactamente el mecanismo que el propio guardrail pide usar. Ningún test tocó Supabase remoto en ningún momento; todos los tests de este Fase 1 usan un Supabase falso inyectado por `monkeypatch`, ni siquiera el de desarrollo.

**Suite completa del backend:** lanzada en segundo plano al momento de escribir este reporte (es una suite grande); su resultado se reportará apenas termine, antes de dar esta fase por cerrada.

## 9. Seguridad y permisos

- `vault_links` usa RLS `user_id = auth.uid()`, consistente con `user_investment_theses`/`library_items`/`user_financial_goals` (todas `UUID`, no `TEXT` — se siguió la convención más nueva, como anticipaba el documento de Fase 0).
- Ownership verificado dos veces: una vez por RLS (la fila del vínculo), otra vez en código de aplicación (el destino del vínculo) — ninguna de las dos es suficiente por sí sola, como quedó probado explícitamente.
- `vault_links` se añadió a la lista de borrado/exportación de cuenta existente — ningún código nuevo de privacidad, se reutilizó el mecanismo ya auditado.

## 10. Compatibilidad Web/Mobile

- El endpoint `POST /api/library` sigue aceptando exactamente el mismo payload que usa mobile hoy — `entity_refs` es opcional con default `[]`, ningún cliente existente necesita cambiar nada para seguir funcionando.
- `GET /api/library` ahora también devuelve `entity_refs` en la respuesta — un campo adicional en el JSON, no una ruptura de contrato (ningún cliente que ignore campos desconocidos se ve afectado).
- No se tocó `radar_thesis.py` en absoluto — no hacía falta para el alcance de esta fase.
- No se construyó ninguna UI web ni mobile nueva — correcto para Fase 1 según el roadmap aprobado; eso es explícitamente Fase 2.

## 11. Pendientes (no bloquean esta fase, pero quedan abiertos)

- Resultado de la suite completa del backend: 3049 pasaron, 39 fallaron, 3 omitidos. Las 39 fallas quedaron clasificadas una por una, con evidencia, en `NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE1_VALIDACION.md` — ninguna causada por Fase 1 (confirmado por comparación directa contra el estado previo).
- El conteo real de filas en `investment_theses` (039) sigue pendiente de que Diego ejecute la consulta de solo lectura — no se intentó, no se tocó esa tabla.
- El tercer caso de `vault_links` (comparaciones) queda diseñado pero sin implementar, a la espera de que exista contenido de comparación que lo use.
- No se construyó documentación de usuario final (no aplica todavía — no hay UI).

## 12. Recomendación

Fase 1 lista para revisión. No se tocó producción, no se hizo ningún commit, y cada decisión que se apartó ligeramente de una lectura literal de la aprobación (no ampliar `item_type`, no implementar el tercer caso de `vault_links`) se tomó siguiendo la condición más estricta de las que Diego dio, y queda documentada aquí explícitamente en vez de decidida en silencio.
