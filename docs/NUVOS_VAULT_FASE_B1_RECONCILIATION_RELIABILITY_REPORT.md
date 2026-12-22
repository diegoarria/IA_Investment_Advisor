# Nuvos Vault — Fase B.1 (Reconciliation Reliability): Reporte de cierre

Alcance: corrección exclusiva de los 2 hallazgos de la validación técnica final de Fase B (comparación de timestamps por texto; riesgo de "fila fantasma en el pasado"). **No se aplicó ninguna migración a Supabase/producción, no se ejecutó reconciliación/backfill sobre datos reales, no se programó ningún worker/cron, no se modificó frontend, no se implementó Fase C, no se activó Contextual Retrieval, no se integró Arthur, no se tocó Academy, no hubo commits/pushes/deploys.**

---

## 1. Archivos modificados

- `backend/app/services/vault_reconciliation_service.py` — las dos correcciones (secciones 2 y 3 abajo) más una constante de configuración nueva (`_SAFETY_WINDOW_SECONDS = 60`, `_OVERLAP_SECONDS = 10`) y dos funciones nuevas (`_parse_ts`, `_advance_watermark`). `_fetch_forward_batch` reescrita (ver hallazgo adicional, sección 4).
- `backend/tests/test_vault_reconciliation_service.py` — 2 tests preexistentes actualizados para reflejar el nuevo comportamiento correcto (ver sección 5), más 16 tests nuevos.

Ninguna migración, ningún otro módulo.

## 2. Corrección 1 — comparación real de timestamps

`_parse_ts(value)` parsea cualquier timestamp (objeto `datetime` o string ISO-8601) a un `datetime` consciente de zona horaria, normalizado a UTC, usando `datetime.fromisoformat`. Si el valor no puede parsearse, **lanza `ValueError` explícitamente** — nunca cae de vuelta a comparar como texto. `_fetch_forward_batch` y `_advance_watermark` ahora comparan exclusivamente con estos valores parseados, nunca con `str(...)` sobre el campo de tiempo (el `id`, al ser un UUID sin orden temporal real, sigue comparándose como texto para el desempate, igual que antes — eso nunca fue parte del problema).

Verificado con timestamps reales en distintos formatos: con `Z` vs. con offset explícito `+00:00` (misma instancia, deben ser iguales); distintas zonas horarias (`-05:00`, `+02:00`) normalizando a la misma instancia UTC y ordenando correctamente entre sí; precisión fraccionaria distinta (`.5` vs. `.45` — el caso donde la comparación de texto da el orden *incorrecto*, confirmado que `_parse_ts` lo da *correcto*); timestamp sin zona horaria (tratado como UTC); y rechazo explícito (`ValueError`) ante un valor no parseable o `None`.

## 3. Corrección 2 — ventana de seguridad + relectura solapada (el riesgo de omitir registros)

Dos piezas que trabajan juntas:

- **`_advance_watermark(...)`**: nunca persiste un watermark más allá de `now() − 60s`. Una fila más reciente que ese corte se procesa igual (se llama `log_vault_event` sobre ella en el mismo lote), pero no se le permite arrastrar el watermark hacia adelante todavía — se queda dentro de la ventana re-escaneable de la próxima corrida. El watermark tampoco retrocede nunca, aunque el lote solo contenga filas "no seguras aún".
- **`_fetch_forward_batch(...)`**: cada corrida posterior a la primera hace **dos consultas separadas**, no una sola: (a) `forward` — filas estrictamente nuevas después del watermark, con su propio presupuesto de `batch_size`; (b) `overlap` — una relectura acotada por separado del rango `[watermark − 10s, watermark]`, que vuelve a traer filas ya vistas a propósito. Reprocesarlas es un no-op seguro gracias al `dedup_key` ya existente (Fase A) — nunca genera duplicados.

**Por qué dos consultas separadas y no una sola con un filtro más amplio** (hallazgo adicional de esta misma corrección, no pedido explícitamente pero descubierto al escribir las pruebas — ver sección 4): una sola consulta `ts >= watermark − overlap` con un único `LIMIT` puede quedarse "atascada" indefinidamente si hay más filas dentro de la ventana de solapamiento que las que caben en un lote — el `ORDER BY` + `LIMIT` siempre devuelve las filas más antiguas de esa ventana, una y otra vez, sin avanzar jamás hacia las filas realmente nuevas. Separar la consulta de progreso (`forward`) de la de recuperación (`overlap`) garantiza que una ventana de solapamiento densa nunca bloquee el progreso real.

### Estrategia final para recuperar registros tardíos (lo que pediste evaluar explícitamente)

La ventana de 60s + el solapamiento de 10s **no son una garantía incondicional** para un retraso de cualquier duración — una transacción atascada varios minutos por contención de locks, por ejemplo, podría seguir sin recuperarse por este mecanismo. Documentado explícitamente en el docstring del módulo. La garantía incondicional real (recuperar un retraso de cualquier duración, sin límite) requeriría un **barrido completo periódico sin watermark**, estructuralmente igual al patrón cíclico que `_prune_source` ya usa para detectar eliminaciones — reemplazando el chequeo de existencia por un simple re-`UPSERT` vía `dedup_key`. Esto es una pieza de trabajo distinta y más grande que las dos correcciones de esta fase, así que **no se construyó ahora**: queda nombrada en el código como el respaldo real para una fase futura, exactamente como pediste ("si consideras necesaria una ampliación importante de arquitectura, detente y explica por qué antes de implementarla").

## 4. Hallazgo adicional encontrado al construir esta misma corrección (no estaba en la validación original)

Al escribir la prueba determinista de "confirmaciones fuera de orden" (sección 5), la primera implementación de `_fetch_forward_batch` (una sola consulta combinada) falló un test con `batch_size` pequeño y varias filas agrupadas en pocos segundos: el watermark se quedaba congelado para siempre, sin indexar más de 2 de 5 filas reales. Ese es exactamente el problema de "inanición de paginación" descrito arriba — encontrado, diagnosticado y corregido dentro de esta misma ronda (separando `forward`/`overlap` en dos consultas), no una ampliación de alcance: es un efecto colateral directo de construir la Corrección 2 tal como la pediste, no una funcionalidad nueva.

## 5. Pruebas y resultados

**16 pruebas nuevas** en `tests/test_vault_reconciliation_service.py`, organizadas en 3 bloques:

- `TestParseTs` (7 pruebas): formatos ISO-8601 distintos: `Z` vs. offset explícito, zonas horarias distintas normalizando a la misma instancia y ordenando correctamente entre sí, precisión fraccionaria distinta (`.5` vs. `.45`, el caso que la comparación de texto rompe), timestamp sin zona horaria, y dos casos de rechazo explícito (`ValueError`) ante un valor no parseable o `None`.
- `TestAdvanceWatermark` (3 pruebas): no avanza sobre filas más recientes que la ventana de seguridad; avanza correctamente sobre filas ya seguras; nunca retrocede el watermark.
- Pruebas de reconciliación de extremo a extremo (6 pruebas): la prueba determinista central, **`test_reconcile_recovers_a_late_committing_row_with_an_earlier_timestamp`** — reproduce el problema real (no una lista pre-ordenada): sembra la fila B, corre la reconciliación (el watermark avanza sobre B), **solo después** sembra la fila A con un timestamp *anterior* a B, corre la reconciliación de nuevo, y confirma que A se recupera sin duplicar B; `test_pagination_continuity_recovers_a_row_omitted_from_an_earlier_batch` — el mismo escenario pero con `batch_size=1` a través de tres corridas, confirmando que sobrevive a la paginación real; `test_rerun_after_recovery_stays_idempotent` — 5 reintentos después de la recuperación, nunca infla el índice.

**2 pruebas preexistentes actualizadas** (de esta misma fase, no de otra) para reflejar el comportamiento correcto nuevo — ninguna cambió su objetivo, solo su aserción, porque el comportamiento viejo que verificaban (sin ventana de solapamiento) ya no es el diseño correcto: `test_reconcile_investment_decisions_paginates_without_missing_or_duplicating_rows` ahora verifica el conteo final indexado (5) en vez de un contador acumulado de "processed" que con el solapamiento ya no tiene sentido como condición de parada; `test_reconcile_investment_decisions_second_call_only_sees_new_rows` ahora espera `processed == 2` (la fila original se re-verifica a propósito dentro de la ventana de 10s) en vez de 1, confirmando igual que el **índice final** sigue siendo exactamente 2, sin duplicados.

**Resultado combinado**:
```
ENV_FILE=.env.development ./venv/bin/python3 -m pytest tests/test_vault_reconciliation_service.py -q
```
**26 passed, 2 warnings.**

**Confirmación de cero regresiones en todo lo demás que Fase A/B toca**:
```
ENV_FILE=.env.development ./venv/bin/python3 -m pytest \
  tests/test_vault_links_service.py tests/test_vault_links_contextual_retrieval_leak.py \
  tests/test_contextual_retrieval_service.py tests/test_contextual_retrieval_integration.py \
  tests/test_contextual_retrieval_feature_flag.py tests/test_vault_events_service.py \
  tests/test_vault_reconciliation_service.py tests/test_vault_events_capture.py \
  tests/test_research_thesis_engine.py tests/test_research_thesis_tracker.py \
  tests/test_thesis_vs_reality_service.py tests/test_thesis_tracking_gating.py -q
```
**153 passed, 2 warnings.**

## 6. Limitaciones que todavía existen

1. **El respaldo de garantía incondicional (barrido completo sin watermark) no existe** — documentado explícitamente como la pieza que sigue pendiente para un retraso de duración arbitraria, por diseño, no por omisión.
2. **60s + 10s son constantes fijas**, no configurables por variable de entorno todavía — razonables para el volumen esperado (ver memoria del proyecto sobre disciplina de costos/escala), pero si el patrón real de retrasos de confirmación resulta mayor en producción, requerirían ajuste.
3. **El mismo problema de "fila fantasma" existe conceptualmente para los cursores de poda** (`_prune_source`, paginados por `vault_events.id`, no por timestamp) — pero ahí no aplica de la misma forma, porque la poda no se basa en marcas de tiempo en absoluto, solo en un barrido cíclico que siempre vuelve al principio; no se tocó en esta ronda porque no fue uno de los 2 hallazgos identificados.
4. **No se re-ejecutó la validación contra PostgreSQL real** en esta ronda (no fue pedida explícitamente aquí) — la validación Postgres previa cubrió la estructura de la migración 137, no la lógica de reconciliación en Python, que no depende del motor de base de datos de ninguna forma que una instancia Postgres real pudiera ejercitar de más.

## 7. Confirmación de que ningún entorno real fue modificado

- No se aplicó ninguna migración a Supabase ni a producción — no se tocó ninguna migración en esta ronda (los cambios son exclusivamente en `vault_reconciliation_service.py` y su archivo de pruebas).
- No se ejecutó reconciliación ni backfill contra datos reales — todas las 16 pruebas nuevas corren contra el mismo doble de Supabase en memoria ya usado en el resto de la suite de Vault.
- No se programó ningún worker ni cron — ninguna de las funciones de este archivo está conectada a `worker.py` ni a ningún job programado, igual que antes de esta corrección.
- No se modificó el frontend, no se implementó Fase C, no se activó Contextual Retrieval, no se integró Arthur, no se tocó Academy.
- No hubo commits, pushes ni deploys.

Me detengo aquí, como pediste. No avanzo a la Fase C sin tu autorización explícita.
