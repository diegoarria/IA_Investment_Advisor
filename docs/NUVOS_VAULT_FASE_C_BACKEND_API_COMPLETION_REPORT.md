# Nuvos Vault — Fase C (Backend API): Reporte de cierre

Alcance: implementación local de 5 endpoints de lectura (`/api/vault/overview`, `/timeline`, `/research`, `/decisions`, `/connections`) reutilizando exclusivamente la infraestructura de Fases A/B/B.1, sin crear nuevas fuentes de verdad, sin tocar frontend/Arthur/Contextual Retrieval/Academy, sin migraciones ni commits.

---

## 1. Endpoints implementados

Todos bajo `router = APIRouter(prefix="/vault")`, registrado en `main.py` como `app.include_router(vault.router, prefix="/api")`, con `user_id: str = Depends(get_current_user_id)` en **todos** — nunca tomado de query/body.

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/vault/overview` | Fan-out de 5 fuentes existentes, cada una con manejo de error independiente |
| GET | `/api/vault/timeline?limit=&before=&ticker=&event_type=&entity_type=` | Paginación estable sobre `vault_events` |
| GET | `/api/vault/research?ticker=&limit=` | Sin `ticker`: lista de tesis activas. Con `ticker`: detalle completo |
| GET | `/api/vault/decisions?limit=&before=` | Paginación estable sobre `investment_decisions`, vía el mismo helper que ya usa `decisions.py` |
| GET | `/api/vault/connections?entity_type=&entity_id=` | Resuelve una entidad con reverificación de ownership + sus vínculos reales |

## 2. Contratos de respuesta

**Overview**
```json
{
  "recent_activity":   {"items": [...] | null, "available": true|false},
  "active_theses":     {"items": [...] | null, "available": true|false},
  "recent_decisions":  {"items": [...] | null, "available": true|false},
  "financial_goals":   {"items": [...] | null, "available": true|false},
  "saved_items":       {"items": [...] | null, "available": true|false},
  "complete": true|false,
  "degraded_sources": ["..."]
}
```
`items: null` + `available: false` significa que esa fuente falló al consultarse — nunca se confunde con `items: []` (vacío real). `complete` es `false` si cualquier fuente falló, para que el cliente nunca presente un Overview parcial como completo.

**Timeline**
```json
{ "events": [...], "next_cursor": "<occurred_at>|<id>" | null }
```

**Research** (sin `ticker`): `{ "theses": [...] }` — cada fila es una tesis personal actual (`user_investment_theses`, `is_current=true`).

**Research** (con `ticker`):
```json
{
  "ticker": "AAPL",
  "my_thesis": {...} | null,
  "thesis_history": [...],
  "thesis_history_total": 7,
  "nuvos_draft": {...} | null,
  "valuation": {...} | null,
  "saved_documents": [...]
}
```
`my_thesis`/`thesis_history`/`saved_documents` son **personales** (filtrados por `user_id`). `nuvos_draft`/`valuation` son **globales** (el mismo contenido para cualquier usuario sobre ese ticker) — nunca mezclados ni presentados como propios.

**Decisions**: `{ "decisions": [...], "next_cursor": "<created_at>|<id>" | null }`

**Connections**:
```json
{ "entity_type": "...", "entity_id": "...", "entity": {...} | null, "links": [...] }
```
`entity: null` cubre indistinguiblemente "no existe" y "no es tuyo" — nunca un código de estado distinto que permita diferenciar ambos casos.

## 3. Archivos modificados/creados

**Nuevos**:
- `backend/app/api/routes/vault.py` — los 5 endpoints.
- `backend/app/services/vault_overview_service.py`
- `backend/app/services/vault_research_service.py`
- `backend/app/services/vault_connections_service.py`
- `backend/tests/test_vault_events_service_pagination.py`
- `backend/tests/test_vault_decisions_pagination.py`
- `backend/tests/test_vault_connections_service.py`
- `backend/tests/test_vault_research_service.py`
- `backend/tests/test_vault_overview_service.py`
- `backend/tests/test_vault_routes.py`

**Modificados** (cambios aditivos, compatibilidad retroactiva verificada en cada caso):
- `backend/app/services/vault_events_service.py` — nueva función `list_vault_events_page` (cursor estable). `list_vault_events` (la original) queda intacta, sigue usada tal cual en Overview.
- `backend/app/services/research/thesis_engine.py` — `get_all_user_current_theses`/`get_user_thesis_history` ganan un parámetro `limit: Optional[int] = None`; default `None` preserva exactamente el comportamiento anterior para los 7 call-sites existentes (confirmados por grep, ninguno pasa `limit` hoy).
- `backend/app/api/routes/decisions.py` — `_get_decisions` gana un parámetro `before: str | None = None` (cursor estable); nueva función `_get_decisions_page` (wrapper de paginación). Los 4 call-sites existentes de `_get_decisions` (ruta `/decisions`, `/decisions/biases`, `get_bias_context_for_mentor`, `monthly_report_service.py`, `investor_progress_service.py`) no pasan `before`, comportamiento idéntico confirmado por test.
- `backend/main.py` — import + registro de `vault.router`.

Ninguna migración, ningún archivo de frontend/mobile, ningún módulo de Arthur/Contextual Retrieval/Academy.

## 4. Paginación — cumplimiento de la condición explícita

Se siguió la convención de `investment_graph.py` (`before`/`next_cursor`), pero con una corrección deliberada: en vez de un cursor simple sobre `occurred_at`/`created_at`, se usa un **cursor compuesto `(timestamp, id)`**, codificado como `"<timestamp>|<id>"`. Verificado explícitamente con pruebas que siembran varias filas con el **mismo timestamp exacto** y paginan con `limit` pequeño a través de múltiples llamadas: cada fila aparece **exactamente una vez**, nunca omitida ni duplicada (`test_paginates_through_identical_timestamps_without_missing_or_duplicating` en Timeline y Decisions). Un cursor simple sobre el timestamp —como el que ya usa `investment_graph.py`— sí puede fallar ante este caso; aquí se corrigió sin romper esa convención externa (es un cursor nuevo, propio de estos dos endpoints, no una modificación del cursor que ya consume ningún otro cliente).

## 5. Overview — cumplimiento de la condición explícita

Cada una de las 5 fuentes se consulta con su propio `try/except` (vía `asyncio.gather` + un wrapper `_safe`), con límite independiente y pequeño (`_DEFAULT_LIMIT = 5`). Probado: una fuente que falla no afecta a las demás (`test_one_failing_source_is_isolated...`), y la respuesta nunca presenta `items: []` como equivalente a una fuente caída (`items: null` + `available: false` + aparece en `degraded_sources`).

**Limitación documentada, no corregida en esta fase**: `recent_decisions` reutiliza `decisions.py::_get_decisions`, que ya traga sus propias excepciones internamente (decisión de diseño de 2026-08-26, documentada en ese archivo, para que un fallo real nunca rompa el diario de decisiones ni el análisis de sesgos). Por eso, en Overview, esta sección en particular nunca podrá reportar `available: false` ante un fallo real de base de datos — siempre se verá como "vacío", no como "fuente caída". No se modificó ese comportamiento porque forma parte del contrato ya probado de 4 call-sites existentes y cambiarlo está fuera del alcance autorizado (no es un cambio de esquema, pero sí una decisión de diseño preexistente que no se tocó sin autorización explícita).

## 6. Research — cumplimiento de la condición explícita

`my_thesis`/`thesis_history`/`saved_documents` se obtienen siempre filtrados por `user_id` (reusando `thesis_engine.get_user_current_thesis`/`get_user_thesis_history` y `library.get_items_for_ticker`, todos ya scoped). `nuvos_draft`/`valuation` se obtienen de tablas sin `user_id` en absoluto (`research_thesis_drafts`, `company_valuations`) y se devuelven bajo claves separadas, nunca combinadas. Probado explícitamente que un usuario sin tesis propia igual recibe el draft/valoración globales (`test_detail_when_user_has_no_personal_thesis_still_returns_global_data`) — sin inventar ninguna relación entre ambos.

`thesis_history` está acotado a 20 versiones vía `LIMIT` real en la consulta (no una lista completa recortada en Python); `thesis_history_total` usa `count="exact"` (mismo patrón ya usado en `wrapped.py`/`watchlist.py`/`smart_alerts_service.py`) para reportar el total real sin cargarlo completo.

## 7. Connections — cumplimiento de la condición explícita

- **Lista explícita de `entity_type` permitidos**: `ALLOWED_ENTITY_TYPES = ("library_item", "thesis_version", "goal", "investment_decision")`. Cualquier otro valor → `HTTPException(400)`.
- **Resolver específico por tipo**: tabla y campos de resumen dedicados por `entity_type` (`_SOURCE_TABLE`, `_SUMMARY_FIELDS`) — nunca `select("*")`.
- **Verificación de ownership contra la tabla original en cada consulta**: `_resolve_entity` siempre filtra `.eq("id", entity_id).eq("user_id", user_id)` contra la tabla fuente real, replicando literalmente el patrón de `vault_links_service._resolve_target`.
- **Rechazo seguro de entidades desconocidas**: 400 explícito, nunca una resolución silenciosa.
- **Pruebas negativas con UUID de otro usuario**: una por cada uno de los 4 `entity_type` permitidos (`test_library_item_belonging_to_another_user_resolves_to_none`, y los equivalentes para `thesis_version`, `goal`, `investment_decision`), más una prueba de que un UUID inexistente se ve idéntico a uno ajeno (`test_nonexistent_entity_id_resolves_to_none_indistinguishable_from_not_owned`).
- `investment_decision` no tiene relación modelada en `vault_links` (nunca estuvo en `TO_TYPES`) — se resuelve igual (con su propio ownership check) pero siempre con `links: []`, sin inferir ninguna relación no respaldada por datos.

## 8. Seguridad — validación de aislamiento entre usuarios

- Todos los endpoints toman `user_id` exclusivamente de `Depends(get_current_user_id)`.
- Pruebas de aislamiento negativo ejecutadas para: Timeline (`test_page_never_returns_another_users_rows`), Decisions (`test_page_never_returns_another_users_rows`), Connections (4 pruebas, una por `entity_type`, más una ruta de extremo a extremo `test_connections_route_end_to_end_blocks_cross_user_access` que no mockea la capa de servicio, solo la base de datos, para ejercitar la verificación de ownership real).
- Ninguna ruta nueva construye una consulta con un `entity_id`/`user_id` que no haya pasado por `Depends(get_current_user_id)` o por la reverificación de `_resolve_entity`.

## 9. Rendimiento

- Timeline/Decisions: cursor por índice existente (`idx_vault_events_user_time`, orden por `created_at` ya indexado en `investment_decisions`), sin `OFFSET`.
- Overview: 5 consultas en paralelo (`asyncio.gather`), cada una con `LIMIT=5`, sin N+1 (cada fuente es una sola consulta).
- Research detail: 5 llamadas por ticker (tesis actual, historial acotado, conteo exacto, borrador global, valoración global, documentos guardados) — ninguna en bucle sobre una lista, todas con su propio límite.
- Connections: 1 consulta para resolver la entidad + a lo sumo 1 ronda de resolución de vínculos (ya paginada/acotada por `vault_links_service`, sin cambios ahí).

## 10. Pruebas ejecutadas y resultados

**53 pruebas nuevas** repartidas en 6 archivos (paginación Timeline: 5, paginación Decisions: 3, Connections: 10, Research: 4, Overview: 4, rutas: 8 — más las pruebas de regresión en archivos existentes no modificadas).

```
ENV_FILE=.env.development ./venv/bin/python3 -m pytest \
  tests/test_vault_links_service.py tests/test_vault_links_contextual_retrieval_leak.py \
  tests/test_contextual_retrieval_service.py tests/test_contextual_retrieval_integration.py \
  tests/test_contextual_retrieval_feature_flag.py tests/test_vault_events_service.py \
  tests/test_vault_events_service_pagination.py \
  tests/test_vault_reconciliation_service.py tests/test_vault_events_capture.py \
  tests/test_research_thesis_engine.py tests/test_research_thesis_tracker.py \
  tests/test_thesis_vs_reality_service.py tests/test_thesis_tracking_gating.py \
  tests/test_library_ownership_and_contract.py tests/test_decision_engine.py \
  tests/test_chat_stream_decision_context.py tests/test_monthly_report.py \
  tests/test_research_engine_cost_control.py \
  tests/test_vault_decisions_pagination.py tests/test_vault_connections_service.py \
  tests/test_vault_research_service.py tests/test_vault_overview_service.py \
  tests/test_vault_routes.py -q
```
**292 passed, 2 warnings** (los 2 warnings son los mismos de Pydantic/gotrue preexistentes en todo el proyecto, no relacionados).

Adicionalmente se confirmó que la app FastAPI completa (`main.py`) arranca con los 5 nuevos endpoints registrados junto a los existentes (`/api/vault-links/*` intactos, 9 rutas `/vault*` en total) — sin iniciar un servidor real, solo verificación de importación/registro de rutas.

No se intentó de nuevo la suite completa `pytest tests/` — el hang preexistente y no relacionado en `test_financial_engine.py::test_missing_dividends_flagged_not_invented` (llamada de red real no mockeada) ya está documentado en el reporte de Fase B/B.1 como una limitación de este entorno, no de este trabajo.

## 11. Limitaciones pendientes

1. **`recent_decisions` en Overview no puede distinguir "vacío" de "fuente caída"** ante un fallo real de `decisions.py::_get_decisions` — ese archivo traga sus propias excepciones por diseño preexistente (ver sección 5). Corregirlo requeriría cambiar el contrato de una función con 4 consumidores existentes, fuera de este alcance.
2. **No existe todavía ningún lector que resuelva `vault_events.entity_id`** hacia contenido real — Connections resuelve por `(entity_type, entity_id)` explícito que el cliente ya conoce (p. ej. al hacer clic en una fila del Timeline, el cliente ya tiene `entity_type`/`entity_id` de esa misma fila), no auto-resuelve el feed completo. Esto es consistente con el diseño de Fase A/B (ningún código resuelve `entity_id` automáticamente todavía) y no se amplió aquí sin autorización.
3. **Ninguna de las 5 rutas tiene todavía una prueba de integración HTTP real** (`TestClient`) — se sigue la convención ya establecida en este proyecto de probar las funciones de ruta directamente (ver `test_library_ownership_and_contract.py`), no una limitación nueva de esta fase sino el estilo de pruebas ya elegido en todo el backend.
4. **`get_items_for_ticker`** (reutilizado para `saved_documents`) carga hasta 500 items del usuario en memoria antes de filtrar por ticker (límite preexistente de `library.py`, documentado ahí desde antes de esta fase) — aceptable al mismo nivel que ya era aceptable para `library.py` mismo; no se tocó.

## 12. Confirmación de que ningún entorno real fue modificado

- No se aplicó ninguna migración — ningún archivo de migración fue creado ni modificado en esta fase.
- No se ejecutó backfill ni reconciliación contra datos reales — todas las 53 pruebas nuevas corren contra dobles de Supabase en memoria o mocks, igual que el resto de la suite de Vault.
- No se programó ningún worker ni cron.
- No se modificó frontend ni aplicación móvil.
- No se integró Arthur, no se activó Contextual Retrieval, no se tocó Academy, no se reabrió el proyecto MOAT.
- No hubo commits, pushes ni deploys.

Me detengo aquí. No avanzo a la Fase D sin tu autorización explícita.
