# Nuvos Vault — Fase C.1 (API Integrity & Validation): Reporte de cierre

Alcance: corregir la distinción vacío/fallo de `recent_decisions` en Overview, e incorporar pruebas HTTP reales (`TestClient`) para los 5 endpoints de Fase C — sin ampliar el alcance funcional de Vault, sin migraciones, sin tocar frontend/Arthur/Contextual Retrieval/Academy, sin commits.

---

## 1. Corrección aplicada a Overview

**Diagnóstico confirmado**: `decisions.py::_get_decisions` traga internamente cualquier excepción y devuelve `[]` (decisión de diseño de 2026-08-26, para que un fallo real nunca rompa el Diario de Decisiones ni el análisis de sesgos). Cuando Overview llamaba a esa misma función, un fallo real de base de datos era indistinguible de "el usuario no tiene decisiones" — exactamente la limitación que Fase C había documentado sin corregir.

**Corrección**: se extrajo la lógica de consulta de `_get_decisions` a una nueva función `_fetch_decisions_or_raise(user_id, limit, before=None)` — misma query, pero **propaga** cualquier excepción. `_get_decisions` ahora es un wrapper trivial:
```python
async def _get_decisions(user_id, limit=100, before=None):
    try:
        return await _fetch_decisions_or_raise(user_id, limit=limit, before=before)
    except Exception as exc:
        logger.error(...)
        return []
```
Su comportamiento externo es **idéntico** al de antes — mismo contrato, mismos 4 consumidores (`/decisions`, `/decisions/biases`, `get_bias_context_for_mentor`, `monthly_report_service.py`, `investor_progress_service.py`), sin ningún cambio de firma visible para ellos.

`vault_overview_service.py` ahora llama a `decisions_routes._fetch_decisions_or_raise(...)` (no a `_get_decisions`) dentro de su wrapper `_safe`, de modo que un fallo real activa correctamente la rama `except` de `_safe` y se reporta como `{"items": null, "available": false}` + aparece en `degraded_sources` — nunca como una lista vacía silenciosa.

**Archivos modificados**: `backend/app/api/routes/decisions.py`, `backend/app/services/vault_overview_service.py`.

**Pruebas nuevas**:
- `test_get_decisions_still_swallows_a_real_failure` — pin del contrato preexistente (sigue devolviendo `[]`).
- `test_fetch_decisions_or_raise_propagates_the_same_failure` — confirma que la nueva función sí propaga.
- `test_recent_decisions_empty_result_is_available_true_not_a_failure` — vacío real sigue siendo `available: true`.
- `test_recent_decisions_real_failure_propagates_as_degraded_not_empty` — el escenario que antes era indistinguible, ahora correctamente marcado `available: false` + en `degraded_sources`, sin afectar las otras 4 secciones.

## 2. Pruebas HTTP reales

Nuevo archivo `backend/tests/test_vault_http_routes.py` (21 pruebas), usando `fastapi.testclient.TestClient` contra `main.app.app` (la instancia FastAPI real, desenvuelta de `ProxyHeadersMiddleware` — mismo patrón ya usado en `test_billing_checkout_resilience.py`). A diferencia de `test_vault_routes.py` (que llama las funciones de ruta directamente, la convención ya establecida en este backend), este archivo ejercita la pila HTTP real: registro de rutas, el `Depends(get_current_user_id)` real, validación de FastAPI, y códigos de estado reales.

Cobertura, por requisito:
- **Registro y disponibilidad**: `test_all_five_vault_routes_are_registered` — confirma los 5 paths en `main.app.app.routes`.
- **Autenticación real** (sin override de dependencia, el camino genuino): 5 pruebas parametrizadas, una por endpoint, confirmando `401` sin header `Authorization`; más `test_malformed_authorization_header_is_rejected_with_401`.
- **Respuestas y códigos HTTP**: `200` en cada camino feliz, con el cuerpo JSON exacto esperado (Overview, Timeline, Research con y sin ticker, Decisions).
- **Validación de parámetros**: `422` ante `limit` no-entero en Timeline/Decisions; `422` ante `entity_type`/`entity_id` ausentes en Connections (parámetros requeridos sin default); `400` ante un `entity_type` fuera del allowlist.
- **Paginación y filtros**: confirma que los query params (`ticker`, `event_type`, `entity_type`, `before`, `limit`) llegan intactos al servicio, y que un `limit` extremo (`999999`) se recorta a `200` antes de llegar a la capa de servicio.
- **Aislamiento entre usuarios**: `test_timeline_http_passes_the_authenticated_users_id_not_a_spoofed_one` — un intento de inyectar `user_id=<otro>` como query param es ignorado (la ruta no declara ese parámetro) y el servicio recibe el id real resuelto por la dependencia de auth.
- **Entidades inexistentes y de otro usuario**: `test_connections_http_nonexistent_entity_returns_200_with_null_entity` (nunca 404) y `test_connections_http_end_to_end_blocks_cross_user_access` — esta última, a diferencia de la prueba equivalente en `test_vault_routes.py`, llega por una petición HTTP real completa (auth real vía override + `vault_connections_service.get_connections` real, mockeando solo el seam `get_supabase` con una fila sembrada de otro usuario) — confirma que la reverificación de ownership se dispara también cuando se llega por el endpoint real, no solo al invocar la función directamente.
- **Errores parciales de Overview**: `test_overview_http_reports_partial_failure_without_500` — un `degraded_sources` no vacío sigue devolviendo `200` con el cuerpo honesto, nunca un `500`.

Se verificó explícitamente que el uso de `FASTAPI_APP.dependency_overrides` (necesario para simular el usuario autenticado) no deja estado filtrado hacia otros archivos de prueba que también importan `main.app` (`test_billing_checkout_resilience.py`, `test_rate_limiter_handler.py`) — corrido en ambos órdenes (antes y después), **48/48** y **37/37** respectivamente, sin fallos cruzados.

## 3. Rendimiento

No se modificó `get_items_for_ticker` ni se introdujo ninguna optimización de esquema, según lo instruido.

**Límite actual documentado**: `library.py::_fetch_items` (usado por `get_items_for_ticker`, reutilizado en `vault_research_service.get_research_detail` para `saved_documents`) carga hasta `_SEARCH_FETCH_CAP = 500` filas del usuario completo en memoria antes de filtrar por ticker en Python — límite preexistente a esta fase, documentado en `library.py` desde antes de Fase C con su propia justificación (coincidencia simultánea contra la columna `ticker` y el arreglo JSONB `entity_refs`, sin una verificación local de que PostgREST soporte dos grupos `OR` independientes en la misma petición).

**Optimización futura identificada, no implementada**: si el volumen de `library_items` por usuario llegara a acercarse a ese límite en la práctica, la mejora sería empujar el filtro por ticker a la base de datos — una columna generada o un índice GIN sobre `entity_refs` permitiría un `.contains()`/`.eq()` real en Postgres en vez de la comparación en Python de `_item_matches_ticker`. Esto es un cambio de `library.py`, fuera del alcance de Vault, y no fue autorizado para esta fase — queda solo identificado.

## 4. Resultados de las pruebas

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
  tests/test_vault_routes.py tests/test_vault_http_routes.py -q
```
**317 passed, 4 warnings** (2 de Pydantic/gotrue ya preexistentes en todo el proyecto; 2 de `on_event` de FastAPI, visibles solo porque este archivo nuevo arranca la app real — ninguna relacionada con este trabajo).

## 5. Regresiones detectadas o descartadas

Ninguna detectada. Confirmado explícitamente:
- Los 4 consumidores preexistentes de `_get_decisions` (`/decisions`, `/decisions/biases`, `get_bias_context_for_mentor`, `monthly_report_service.py`) siguen pasando sus propias suites (`test_decision_engine.py`, `test_chat_stream_decision_context.py`, `test_monthly_report.py` — 95/95).
- Ningún archivo que importa `main.app` (billing, rate limiter) se ve afectado por los `dependency_overrides` usados en las nuevas pruebas HTTP, en ningún orden de ejecución.

## 6. Limitaciones restantes

1. La misma del reporte de Fase C, sección 11 punto 2: ningún lector resuelve `vault_events.entity_id` automáticamente todavía — no se amplió aquí.
2. `get_items_for_ticker`'s cap de 500 filas (sección 3 arriba) — identificado, no corregido, por instrucción explícita de esta fase.
3. Las pruebas HTTP mockean la capa de servicio (excepto Connections, que mockea solo `get_supabase`) — no hay todavía una prueba de extremo a extremo contra un Postgres real para estos 5 endpoints (coherente con las restricciones: no se autorizó backfill/reconciliación contra datos reales en esta fase).

## 7. Confirmación de que ningún entorno real fue modificado

- No se creó ninguna migración.
- No se aplicó ningún cambio a Supabase ni a producción.
- No se ejecutó backfill ni reconciliación contra datos reales — las 29 pruebas nuevas (8 de Decisions/Overview + 21 HTTP) corren contra dobles en memoria o mocks.
- No se modificó frontend ni aplicación móvil.
- No se integró Arthur, no se activó Contextual Retrieval, no se construyó Academy, no se reabrió MOAT.
- No se amplió el alcance funcional de Vault — los 5 endpoints y sus contratos de Fase C quedan exactamente iguales; solo se corrigió un defecto de Overview y se añadió cobertura de pruebas.
- No hubo commits, pushes ni deploys.

Me detengo aquí. No avanzo a la Fase D sin tu autorización explícita.
