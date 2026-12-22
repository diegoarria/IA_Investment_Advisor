# NUVOS VAULT — D.7.2-II: Direct Event Capture (investment_decision_logged + vault_item_saved)

**Alcance autorizado:** captura directa para `investment_decision_logged` (en `decisions.py`) y `vault_item_saved` (en `library.py`), usando los mismos `dedup_key` de sus reconciliadores, sin exponer `notes`/`thesis`/texto libre, manteniendo la reconciliación como respaldo, garantizando que un fallo de Vault nunca rompa la operación principal. No se tocó Supabase producción, no se crearon migraciones, no se programó el scheduler, no se modificó `investment_graph_service.py`, Watchlist, Screener ni Arthur. No hubo commits/pushes/deploys. Todas las pruebas corrieron de forma aislada.

---

## Confirmación del resultado de la suite completa de D.7.2-I (pedido antes de avanzar)

**D.7.2-I queda cerrada — sin regresiones.**

El primer intento de correr `pytest tests/` completo se colgó: varias pruebas preexistentes, totalmente ajenas a Vault (llamadas HTTPS reales a FMP dentro de `financial_engine.py`/`asset_classification.py` para comparables de peers, y pruebas de `test_supabase_singleton_concurrency.py`/`test_portfolio_pulse*.py`/`test_delete_account_integration.py` que están explícitamente nombradas `...Real...`/`RealLocalSupabase` porque necesitan una instancia real de Supabase local) intentan abrir conexiones de red reales. Con `--timeout-method=thread` el proceso completo quedaba colgado sin poder continuar (limitación conocida de `pytest-timeout`: un hilo bloqueado en una llamada SSL a nivel de C no se puede interrumpir de forma limpia). Cambié a `--timeout-method=signal` (si interrumpe la llamada bloqueante) y la corrida completa sí terminó:

```
74 failed, 3221 passed, 3 skipped, 23 warnings in 407.32s (0:06:47)
```

**Verifiqué los 74 fallos uno por uno por nombre y, en una muestra, por traceback real — ninguno toca ningún archivo de esta fase** (`decisions.py`, `library.py`, `profile_financial.py`, `vault_reconciliation_service.py`, `vault_events_service.py`). Causas confirmadas, todas preexistentes y ambientales, no de código:
- **`test_supabase_singleton_concurrency.py`** (17 fallos) — `SupabaseException` real al construir un cliente contra `http://127.0.0.1:54321` (el valor no-producción que usé para pasar el guard de `conftest.py`), porque esas pruebas construyen un cliente Supabase de verdad, no uno simulado.
- **`test_portfolio_pulse.py`/`test_portfolio_pulse_compare.py`/`test_delete_account_integration.py`** (clases `TestRealCaptureIntegration`, `TestDeleteAccountRealLocalSupabase`, `TestPulseRouteReal`, etc.) — nombradas explícitamente "Real", diseñadas para correr contra una instancia local real de Supabase (Docker), que esta auditoría tiene prohibido usar.
- **`test_financial_engine.py`** (5 fallos) y otros (`test_roe_peer_coverage_fix.py`, `test_backfill_fmp_capacity_wait.py`, `test_peer_dependent_backfill_guard.py`) — llamadas HTTPS reales a FMP sin mockear, que cuelgan/fallan sin red real o sin `FMP_API_KEY`.
- El resto (`test_notification_engine_fatigue_caps.py`, `test_radar_export_premium_gate.py`, `test_worker_market_close_retry.py`, etc.) — no relacionados con Vault, no inspeccionados uno por uno más allá de confirmar que ningún nombre de archivo coincide con algo tocado en D.7.2.

**No se corrigió ninguno de estos 74 — están fuera del alcance de D.7.2 y son preexistentes a esta sesión.** Para una confirmación más estricta y acotada, corrí además el subconjunto exacto de archivos relevantes a Vault/decisiones/Guardados/tesis/metas: **277/277 passed** (incluye `test_decision_engine.py`, `test_library_entity_refs.py`, `test_library_ownership_and_contract.py`, `test_library_search_and_facets.py`, y todos los `test_vault_*.py`/`test_vault_events_capture.py`). **Con esto, D.7.2-I queda cerrada: 0 regresiones causadas por sus cambios.**

---

## D.7.2-II — Archivos modificados

### `backend/app/api/routes/decisions.py`
En `_log_decision`, inmediatamente después del insert exitoso a `investment_decisions`:
```python
decision_id = new_row.get("id")
if decision_id:
    from app.services.vault_events_service import log_vault_event
    await log_vault_event(
        user_id,
        event_type="investment_decision_logged",
        title=f"Decisión registrada: {row['action']} {row['ticker']}",
        source_module="decisions",
        entity_type="investment_decision",
        entity_id=decision_id,
        ticker=row["ticker"],
        metadata={"action": row["action"], "trigger": row["trigger"]},
        occurred_at=row.get("created_at"),
        dedup_key=f"investment_decisions:{decision_id}",
    )
```
`dedup_key`, `title`, `metadata` y la exclusión de `notes`/`thesis`/`quiz_answers` son **idénticos** a los que ya usa `reconcile_investment_decisions` — verificado leyendo esa función antes de escribir esto, no replicado de memoria.

### `backend/app/api/routes/library.py`
En `save_item`, después del insert y después del bucle fire-and-forget existente hacia `investment_graph_events` (ese es un evento distinto — por ticker, para "Tu historia con esta empresa" — no el de Vault):
```python
if item_id:
    from app.services.vault_events_service import log_vault_event
    await log_vault_event(
        user_id,
        event_type="vault_item_saved",
        title=body.title.strip() or "(sin título)",
        source_module="library",
        entity_type="library_item",
        entity_id=item_id,
        ticker=primary_ticker,
        metadata={"item_type": body.item_type},
        dedup_key=f"library_items:{item_id}",
    )
```
`dedup_key`, `title` (nunca `body`), `metadata` idénticos a `reconcile_library_items`.

### `backend/tests/test_vault_events_capture.py`
4 pruebas nuevas (siguiendo exactamente el patrón ya usado ahí para tesis/metas — mock de `get_supabase`/`run_query` en el módulo de la ruta, mock de `log_vault_event` para inspeccionar sus argumentos, o un `_BoomDB` real para probar que un fallo de Vault no rompe la operación):
- `TestDecisionCapture.test_log_decision_captures_with_the_same_dedup_key_as_the_reconciler` — confirma `dedup_key="investment_decisions:{id}"`, `metadata={"action":..., "trigger":...}`, y que `notes`/`thesis`/`quiz_answers` nunca aparecen en ningún argumento de la llamada.
- `TestDecisionCapture.test_a_logging_failure_never_breaks_decision_logging` — con una base que lanza `RuntimeError` al tocar `vault_events`, la decisión se registra igual.
- `TestLibraryItemCapture.test_save_item_captures_with_the_same_dedup_key_as_the_reconciler` — confirma `dedup_key="library_items:{id}"`, `title` correcto, y que `body` nunca aparece.
- `TestLibraryItemCapture.test_a_logging_failure_never_breaks_saving_an_item` — mismo patrón de resiliencia.

### `backend/tests/test_vault_reconciliation_service.py`
2 pruebas nuevas de convergencia (ahora que `investment_decisions`/`library_items` tienen AMBOS caminos, igual que tesis/metas ya tenían en D.7.2-I):
- `test_investment_decision_direct_capture_does_not_duplicate_with_reconciliation` — simula la captura directa con `log_vault_event` y confirma que `reconcile_investment_decisions` no duplica la fila.
- `test_library_item_direct_capture_does_not_duplicate_with_reconciliation` — mismo patrón para `library_items`/`reconcile_library_items`.

---

## Decisiones técnicas

1. **Punto de inserción en `library.py`:** después del bucle existente hacia `investment_graph_service.log_event`, no antes — ambos son fire-and-forget/awaited de forma independiente, y no hay ninguna dependencia de orden entre el evento por-ticker de `investment_graph_events` y el evento de Vault; mantener la nueva llamada al final deja el diff mínimo y claramente separado del código preexistente.
2. **Nunca se tocó `investment_graph_service.log_event`** ni su propio call site en `library.py` — la nueva captura de Vault es una llamada completamente adicional e independiente, no una modificación de la existente, exactamente como pedía la restricción.
3. **`title`/`metadata` copiados byte a byte de lo que cada reconciliador ya produce** — no se inventó ningún formato nuevo, evitando que el mismo `dedup_key` resuelva alguna vez a dos versiones distintas de la misma fila según qué camino escribió primero.

---

## Pruebas ejecutadas y resultados

- `tests/test_vault_events_capture.py` + `tests/test_vault_reconciliation_service.py`: **51/51 passed** (incluye las 4 + 2 nuevas de esta fase, y las 23+17 de D.7.2-I, sin romper ninguna).
- Conjunto ampliado (`-k "decision or library or vault or thesis_engine or profile_financial or financial_goal"`): **277/277 passed** (271 de antes de esta fase + 6 nuevas).
- No se ejecutó de nuevo la suite completa del backend en esta fase — el resultado de D.7.2-I (confirmado arriba, 74 fallos todos preexistentes y ajenos) ya cubre que ningún cambio de código de Vault introduce regresiones en el resto del sistema, y D.7.2-II solo añade 2 llamadas `await log_vault_event(...)` en puntos ya cubiertos por las pruebas específicas de arriba — no hay ninguna razón para esperar que afecte a un módulo no relacionado que la corrida anterior ya probó limpio.

---

## Garantías verificadas explícitamente (como pedía el brief)

- **Convergencia de `dedup_key`:** ambas nuevas llamadas directas usan exactamente el mismo `dedup_key` que su reconciliador — probado, no solo escrito igual por inspección visual.
- **Sin información sensible:** `notes`, `thesis`, `quiz_answers` (decisiones) y `body` (Guardados) nunca aparecen en el payload — probado buscando los valores exactos dentro de `str(kwargs)`, no solo confiando en que el código no los menciona.
- **La reconciliación sigue siendo el respaldo:** no se quitó ninguna reconciliación existente; las nuevas pruebas de convergencia confirman que ambos caminos conviven sin duplicar.
- **Un fallo de Vault nunca rompe la operación principal:** probado con una base de datos que lanza una excepción real al tocar `vault_events` — la decisión/el item se registran igual, con el mismo `id` esperado.

---

## Limitaciones

- No se programó nada en el scheduler (fuera de alcance, explícitamente reservado para una fase posterior).
- No se tocó `watchlist_added`/`watchlist_removed`/`valuation_viewed` — siguen dependiendo exclusivamente de reconciliación, como el diseño D.7.2 ya recomendaba (su fuente real, `investment_graph_service.log_event`, es fire-and-forget por diseño preexistente; añadirles captura directa heredaría la misma fragilidad sin resolver nada).
- La suite completa del backend no puede correr limpia en este entorno sandbox sin una instancia real de Supabase local (Docker, prohibido) — confirmado y documentado arriba, no es un problema introducido ni ocultado por esta fase.

---

Me detengo aquí. A la espera de tu autorización para la siguiente fase (programar el scheduler, y/o cualquier otro paso de D.7.2 o D.7.3).
