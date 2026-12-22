# NUVOS VAULT — D.7.2-III: Scheduled Reconciliation

**Alcance autorizado:** programar `reconcile_all()` cada 15 minutos en el worker existente. No se tocó Supabase producción, no se crearon migraciones, no se ejecutó ninguna reconciliación manual contra producción, no se modificaron Watchlist/Screener/`investment_graph_service.py`/Arthur, no se cambió ningún watermark existente, no se introdujo infraestructura nueva (sin locks distribuidos, sin Celery/cron externo). No hubo commits/pushes/deploys. Todas las pruebas corrieron de forma aislada, con mocks.

---

## 1. Inspección previa (antes de escribir código)

- **`AsyncIOScheduler`**: instanciado una sola vez en `worker.py:7532`, `scheduler = AsyncIOScheduler(job_defaults={"misfire_grace_time": 600})` — sin `max_instances` global, así que cada job usa el default de APScheduler (`max_instances=1`) salvo que se le pase explícitamente otro valor (ninguno de los ~50 jobs registrados lo hace).
- **`job_reconcile_pending_account_deletions`** (`worker.py:3550`): el patrón exacto a replicar — función async de nivel módulo, import local de la función real dentro del cuerpo, `try/except Exception` que solo loguea (`logger.error`), log condicional (`if result[...]: logger.warning(...)`) solo cuando hay actividad real, registrado con `scheduler.add_job(job_reconcile_pending_account_deletions, "interval", minutes=15)`.
- **Ciclo de vida del scheduler**: `scheduler.start()` en `main()`, luego un bucle `while True: await asyncio.sleep(60)`, con `scheduler.shutdown()` en el `except (KeyboardInterrupt, SystemExit)` — confirmado que no hace falta ningún cambio aquí; un job nuevo simplemente se registra antes de `scheduler.start()` y queda sujeto al mismo ciclo de vida que todos los demás.
- **Proceso separado del servidor web**: confirmado (otra vez, igual que en D.6/D.7.0) vía `Procfile` — `web: gunicorn main:app ...` vs. `worker: python worker.py`, procesos Railway distintos. No se introdujo ninguna infraestructura nueva: ni locks distribuidos (Redis/Postgres advisory lock) ni ningún mecanismo de coordinación entre procesos, porque no hace falta — un solo proceso, `max_instances=1` por defecto.

No se encontró ninguna razón para apartarse de este patrón exacto.

---

## 2. Implementación

### `backend/worker.py`

**Nueva función `job_vault_reconcile()`** (justo antes de `job_refresh_macro_calendar`, cerca de `job_reconcile_pending_account_deletions` por relación temática):
```python
async def job_vault_reconcile():
    from app.services.vault_reconciliation_service import reconcile_all
    try:
        result = await reconcile_all()
        active = {k: v for k, v in result.items() if isinstance(v, dict) and (v.get("processed") or v.get("removed"))}
        if active:
            logger.info("job_vault_reconcile: %s", active)
        errored = {k: v for k, v in result.items() if isinstance(v, dict) and "error" in v}
        if errored:
            logger.error("job_vault_reconcile: source(s) failed: %s", errored)
    except Exception as e:
        logger.error("job_vault_reconcile failed: %s", e)
```
- **Nunca detiene el worker:** el `try/except` externo cubre incluso un fallo de `reconcile_all()` en sí (p. ej. un error de import) — y `reconcile_all()` ya aísla cada fuente internamente desde D.7.2-I, así que en la práctica casi nunca llegaría a lanzar nada hacia afuera.
- **Logging identificable, sin ruido en estado estable:** solo se loguea cuando `processed`/`removed` es verdaderamente mayor que 0 en alguna fuente (`active`), o cuando alguna fuente devolvió `{"error": ...}` (`errored`, a nivel `ERROR`, con el nombre de la fuente incluido). Un tick sin actividad real y sin errores no produce ninguna línea de log — igual que `job_reconcile_pending_account_deletions`.

**Registro** (`scheduler.add_job(job_vault_reconcile, "interval", minutes=15)`), inmediatamente después de `job_reconcile_pending_account_deletions` — mismo intervalo, mismo patrón, sin ningún `max_instances` explícito (confirmado deliberadamente, ver pruebas).

**No se modificó ningún otro job ni su registro** — el único cambio a código preexistente en `worker.py` es la inserción de estas dos piezas (la función y su `add_job`), en ambos casos agregadas, no reemplazando nada.

---

## 3. Seguridad y ejecución

- **`max_instances=1`:** no se pasó explícitamente — se confirmó (y se probó, ver §4) que esto basta porque es el default de APScheduler y no hay ningún override global que lo cambie.
- **Sin locks distribuidos:** no se introdujo ninguno — innecesario dado que el worker corre en un único proceso Railway, confirmado en la inspección previa.
- **Sin dos reconciliaciones simultáneas:** garantizado por el mismo `max_instances=1` — si un tick de 15 minutos tardara más de 15 minutos (no debería, dado el volumen real actual), APScheduler saltaría la siguiente ejecución en vez de solaparla.
- **No bloquea el event loop:** `job_vault_reconcile` es 100% `async`/`await` de principio a fin, igual que `reconcile_all()` y cada `reconcile_*`/`prune_*` que invoca — ninguna llamada síncrona bloqueante nueva.
- **No afecta a los demás jobs:** confirmado por prueba explícita (§4) de que el registro de `job_reconcile_pending_account_deletions` sigue intacto, y por la corrida de regresión más amplia (§5) que no mostró ningún comportamiento distinto en otros jobs.
- **Sin backfills manuales ni cambios de watermark:** no se ejecutó `reconcile_all()` ni ninguna de sus funciones contra ningún dato real en este informe — todas las corridas fueron contra la base de pruebas aislada (fake-Supabase) o con `reconcile_all` mockeado.

---

## 4. Pruebas (`backend/tests/test_worker_vault_reconcile.py`, nuevo archivo — 8 pruebas)

Sigue la misma convención de `test_worker_misfire_grace_time.py` (regex sobre el código fuente REAL de `worker.py`, no una copia a mano de la línea de registro) para las pruebas de registro, y el mismo fake-Supabase de `test_vault_reconciliation_service.py` para las pruebas de comportamiento real:

- `test_job_vault_reconcile_is_registered_every_15_minutes` — confirma `"interval"` + `minutes=15` leyendo la línea real de `scheduler.add_job(job_vault_reconcile, ...)`.
- `test_job_vault_reconcile_has_no_max_instances_override` — confirma explícitamente que no se introdujo ningún `max_instances` en la llamada, es decir, que de verdad se está confiando en el default de APScheduler, no en una suposición.
- `test_job_vault_reconcile_calls_reconcile_all` — con `reconcile_all` mockeado, confirma que se llama exactamente una vez.
- `test_a_reconcile_all_exception_never_propagates_out_of_the_job` — `reconcile_all` mockeado para lanzar `RuntimeError`; el job no relanza.
- `test_logs_nothing_at_info_or_error_when_there_is_no_real_activity` — con un resultado "todo en cero", `caplog` queda vacío.
- `test_logs_at_info_when_a_source_actually_processed_rows` — con `processed: 3` en una fuente, aparece en el log a nivel INFO, identificable por nombre de fuente.
- `test_logs_at_error_identifiably_when_a_source_fails_without_raising` — simula el caso real que `reconcile_all()` ya produce desde D.7.2-I (una fuente devuelve `{"error": ...}` sin lanzar excepción) y confirma que aun así se loguea a nivel ERROR, con el nombre de la fuente en el mensaje.
- `test_repeated_ticks_never_create_duplicate_vault_events` — **la prueba central de "no se crean registros duplicados":** corre `job_vault_reconcile()` 3 veces seguidas (simulando 3 ticks consecutivos de 15 minutos) contra una base de pruebas real (no mockeada) con una decisión y una meta sembradas, y confirma que el resultado final sigue siendo exactamente 1 evento de cada tipo, nunca 3.
- `test_job_reconcile_pending_account_deletions_registration_unchanged` — confirma que el registro del job preexistente sigue intacto (mismo intervalo, sin alteraciones).

**Resultado:** `tests/test_worker_vault_reconcile.py` + `tests/test_worker_misfire_grace_time.py`: **14/14 passed**.

**Regresión ampliada** (`-k "worker or decision or library or vault or thesis_engine or profile_financial or financial_goal"`): **306 passed, 2 failed**. Los 2 fallos (`test_worker_market_close_retry.py::test_retry_recovers_from_a_transient_blip...`, `::test_still_no_data_after_retry_skips_the_push_entirely`) **ya estaban en la lista de 74 fallos preexistentes confirmados en el reporte de D.7.2-I** (mismos nombres exactos) — pruebas de reintento con temporización real (~31s para solo esas 2), no relacionadas con `job_vault_reconcile` ni con ningún archivo tocado en esta fase. Verificado de nuevo aquí, no solo asumido del reporte anterior.

---

## 5. Riesgos y limitaciones

- **Primera corrida en producción, sin datos reales contra los cuales validar hoy:** igual que D.7.2-I/II, `vault_events`/`user_investment_theses`/`user_financial_goals`/`library_items` siguen en 0 filas reales en producción (último dato conocido, D.7.0) — este job nunca ha corrido contra tráfico real todavía. Una vez desplegado, el primer tick después de que un usuario real cree una decisión/tesis/meta/guardado es la única forma de confirmarlo en producción, no solo en tests.
- **`watchlist_added`/`watchlist_removed`/`valuation_viewed` siguen dependiendo exclusivamente de este job** (no tienen captura directa, por diseño — ver D.7.2 §3) — con el scheduler ahora activo, estos 3 tipos finalmente empezarán a poblar el Timeline, pero solo hasta donde su fuente real (`investment_graph_events`, fire-and-forget) les haya permitido llegar en primer lugar; eso sigue sin resolverse y sigue fuera de este alcance.
- **No se cambió `misfire_grace_time`** para este job — hereda el default global de 600s (`job_defaults`). A diferencia de `job_earnings_watch`/`job_portfolio_alerts` (que necesitaron `misfire_grace_time=1` porque un catch-up duplicaría una notificación real), `job_vault_reconcile` es puramente idempotente (`dedup_key` en cada escritura) — un catch-up tras un restart de Railway simplemente reprocesaría el mismo rango sin crear duplicados, así que el valor por defecto es seguro aquí y no se tocó.
- **No se ejecutó código contra Supabase producción en ningún momento de esta fase** — todo lo de arriba fue verificado con `reconcile_all` mockeado o con la base de pruebas en memoria.

---

Me detengo aquí. A la espera de tu autorización para D.7.2-IV o cualquier fase siguiente.
