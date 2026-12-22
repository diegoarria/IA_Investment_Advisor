# Nuvos Vault — D.7.2-IV: Production Readiness Audit

**Modalidad:** auditoría y diagnóstico únicamente. No se modificó código, no se ejecutaron migraciones, no se corrió ninguna reconciliación contra producción, no se desplegó nada, no se hizo commit/push. No se encontró ningún defecto crítico que requiriera detener la auditoría para pedir autorización de corrección.

**Fecha:** 2026-12-21
**Alcance auditado:** todo lo construido en D.7.2 → D.7.2-III (event reliability design, reconciliadores de tesis/metas, captura directa de decisiones/library_items, y el job `job_vault_reconcile` programado cada 15 min en `worker.py`), re-verificado tal como existe hoy en el árbol de trabajo local.

---

## 1. Auditoría del worker

### 1.1 Cómo corre el worker hoy

- `backend/Procfile` define dos procesos Railway separados:
  ```
  web: gunicorn main:app -k uvicorn.workers.UvicornWorker -w ${WEB_CONCURRENCY:-4} --bind 0.0.0.0:${PORT:-8000} --timeout 120 --keep-alive 5 --access-logfile -
  worker: python worker.py
  ```
  El scheduler (`AsyncIOScheduler`) vive únicamente en el proceso `worker`, nunca en `web`. `job_vault_reconcile` no compite con ninguna petición HTTP ni con los workers de Gunicorn.

- `worker.py` instancia un único `AsyncIOScheduler(job_defaults={"misfire_grace_time": 600})`, sin override global de `max_instances`. APScheduler aplica su propio default (`max_instances=1` por `job_id`) a cada job, incluido `job_vault_reconcile` — confirmado explícitamente por `test_job_vault_reconcile_has_no_max_instances_override` (D.7.2-III).

- Registro confirmado en el código real (`grep` directo, no memoria):
  ```
  worker.py:7717  scheduler.add_job(job_reconcile_pending_account_deletions, "interval", minutes=15)
  worker.py:7724  scheduler.add_job(job_vault_reconcile, "interval", minutes=15)
  ```
  `job_vault_reconcile` está inmediatamente después de `job_reconcile_pending_account_deletions`, siguiendo el mismo patrón. Ningún otro job fue tocado.

- Ciclo de vida: `scheduler.start()` seguido de un loop `while True: await asyncio.sleep(60)`, con `scheduler.shutdown()` en `KeyboardInterrupt`/`SystemExit`. Esto es infraestructura preexistente, no modificada por D.7.2.

### 1.2 Riesgo de ejecución duplicada por múltiples instancias — hallazgo, no una garantía completa

`max_instances=1` de APScheduler solo impide que **el mismo proceso** dispare dos ejecuciones superpuestas del mismo job. No impide que **dos procesos worker separados**, si Railway estuviera configurado con más de 1 réplica para el servicio `worker`, cada uno corra su propio scheduler y ambos disparen `job_vault_reconcile` cada 15 minutos de forma independiente.

Busqué configuración de réplicas/escalado trackeada en el repo:
```
find . -maxdepth 2 -iname "Procfile"   → solo backend/Procfile
railway.json / backend/railway.json    → no existen en el repo
grep -ri "numReplicas|replicas"        → sin resultados
```
**No existe ningún archivo en este repositorio que fije el número de réplicas del servicio `worker`.** Railway permite escalar un servicio a N réplicas desde su dashboard, fuera de cualquier archivo versionado — esa configuración es invisible para esta auditoría basada en código.

**Esto no es necesariamente un problema de facto**: si el servicio `worker` corre hoy con 1 sola réplica (el valor típico para un worker de background jobs, y lo más probable dado que no hay nada en el repo pidiendo escalarlo), el riesgo de doble disparo simplemente no existe en la práctica. Pero esta auditoría no puede confirmarlo por sí sola — es una pregunta que solo se responde mirando el dashboard de Railway.

**Nota a favor de la seguridad incluso en el peor caso**: aunque hubiera 2+ réplicas corriendo `job_vault_reconcile` simultáneamente, el diseño ya es seguro ante eso — cada `reconcile_*`/`prune_*` usa `dedup_key` (vía el upsert de `log_vault_event`) y un cursor de watermark en `vault_reconciliation_state` leído con `.limit(1)` sin locking optimista. Dos ejecuciones concurrentes en el peor caso reprocesarían el mismo lote de filas dos veces — reprocesar es un no-op seguro por `dedup_key`, nunca crea un evento duplicado — y podrían pisarse el watermark entre sí (ambas leen el mismo valor viejo, ambas lo avanzan al mismo valor nuevo), lo cual no pierde filas, solo hace redundante el trabajo. No hay corrupción de datos posible en ningún escenario de réplicas múltiples, solo trabajo repetido.

### 1.3 Conclusión §1

El job está correctamente registrado en el único proceso que debe tenerlo (`worker`), con aislamiento de instancia dentro de ese proceso garantizado por APScheduler. El único punto que esta auditoría no puede cerrar por sí sola es el conteo real de réplicas del servicio `worker` en Railway — **recomiendo confirmarlo con Diego antes de considerar el despliegue "sin condiciones"**, aunque el diseño ya tolera con seguridad (sin duplicar datos) incluso el peor caso de múltiples réplicas.

---

## 2. Auditoría de reconciliación

Re-leí `backend/app/services/vault_reconciliation_service.py` completo, tal como existe hoy (post D.7.2-I), no por memoria.

### 2.1 Aislamiento de usuario

Ningún reconciliador filtra por `user_id` en la consulta — todos escanean la tabla fuente completa (`investment_decisions`, `investment_graph_events`, `library_items`, `user_investment_theses`, `user_financial_goals`) y usan `get_supabase()` (cliente `service_role`, que bypassa RLS). El aislamiento real no viene de una cláusula `.eq("user_id", ...)` en el scan — viene de que cada fila trae su propio `user_id`/`ticker` reales desde la tabla fuente, y ese valor se pasa tal cual a `log_vault_event(row["user_id"], ...)`. Cada evento de Vault queda etiquetado con el usuario dueño de la fila origen, nunca con un usuario incorrecto. Esto es correcto — coincide con el patrón ya auditado en D.7.0/D.7.1 para el resto del sistema (RLS es defensa en profundidad; el filtro real vive en cada función de servicio). No hay camino por el cual una fila de un usuario pueda producir un evento de Vault asignado a otro usuario.

### 2.2 Dedup

Confirmado: cada reconciliador construye `dedup_key = f"{source_table}:{id}"`, exactamente el mismo que usan los puntos de captura directa (`thesis_engine.py`, `profile_financial.py`, `decisions.py`, `library.py`). `log_vault_event`'s upsert por `dedup_key` hace que reprocesar la misma fila origen — sea por una segunda pasada del propio reconciliador, sea porque la captura directa ya la había insertado — sea siempre un no-op, nunca una fila duplicada. Esto ya está probado explícitamente por 4 tests de convergencia (teorías, metas, decisiones, library_items), todos pasando.

### 2.3 Cursores / watermarks

`_get_watermark`/`_set_watermark` leen y escriben `vault_reconciliation_state` por `source_key`, usando `.limit(1)` y `upsert(..., on_conflict="source_key")`. Cada fuente tiene su propio `source_key` (`"investment_decisions"`, `"user_investment_theses"`, `"user_financial_goals"`, etc.) — no hay colisión entre fuentes. `_advance_watermark` nunca retrocede (compara `(timestamp, id)` como tupla ordenada) y nunca avanza más allá de `now() - _SAFETY_WINDOW_SECONDS` (60s), dejando cualquier fila más reciente que ese corte sin mover el watermark hasta la siguiente pasada — esto es correcto y coincide exactamente con lo documentado en el docstring del módulo y en el diseño D.7.2.

### 2.4 Recuperación de errores

Confirmado en el código real (sección "Shared deletion-prune" y `reconcile_all()`): desde el fix de D.7.2-I, `reconcile_all()` itera `_ALL_SOURCES` (8 entradas) con un `try/except` **por fuente**, nunca uno solo envolviendo toda la cadena. Un fallo en cualquier fuente se registra como `{"error": str(e)}` en el resultado de esa fuente y el loop continúa con la siguiente — verificado por `test_job_vault_reconcile`-adyacentes en D.7.2-III (`test_logs_at_error_identifiably_when_a_source_fails_without_raising`) y por el propio `reconcile_all()`'s docstring, que ahora describe correctamente el fix (ya no hay discrepancia entre lo documentado y lo real, a diferencia de lo que D.7.2-I encontró).

### 2.5 ¿Las fuentes se modifican durante la reconciliación?

No. Confirmado leyendo cada función: todas las consultas a `investment_decisions`, `investment_graph_events`, `library_items`, `user_investment_theses`, `user_financial_goals` son `.select(...)` — ninguna hace `.update()`/`.insert()`/`.delete()` sobre esas tablas. Las únicas escrituras de todo el módulo son hacia `vault_events` (insert/upsert vía `log_vault_event`, y delete solo dentro de `_prune_source` cuando la fila origen ya no existe) y `vault_reconciliation_state` (los propios watermarks/cursores). Esto está también documentado explícitamente en el docstring del módulo ("read-only toward every source table") y se sostiene en el código actual.

### 2.6 Límite conocido de la ventana de 60s/10s

Reconfirmado: el docstring del módulo (líneas 58–70) ya documenta honestamente que la ventana de seguridad (60s) + overlap (10s) no es una garantía incondicional para una transacción que tarde más que eso en comprometerse bajo contención de locks severa — y nombra, sin construirlo, el backstop real que eso necesitaría (un re-scan periódico completo sin watermark). Esta limitación sigue siendo válida tal cual hoy, sin cambios desde D.7.2 — no hay nada nuevo que reportar aquí más allá de reafirmar que sigue siendo honesto y sigue siendo el límite real del mecanismo.

### 2.7 Reconciliadores nuevos (teorías/metas) — re-confirmación específica

- `reconcile_user_investment_theses`: criterio `is_revision = (version or 1) > 1`, matemáticamente equivalente al criterio real de `create_thesis_version` (`bool(prior)`), ya verificado en D.7.2-I. No tiene `prune_*` — correcto, no existe ruta de borrado para `user_investment_theses` en el backend.
- `reconcile_user_financial_goals`: usa `entity_type="goal"` (no `"financial_goal"`) — coincide con el fix aplicado a `profile_financial.py` en D.7.2-I y con el contrato real de Connections. Sí tiene `prune_deleted_user_financial_goals`, correctamente delegando a `_prune_source` con la misma tripleta `(source_module, entity_type, source_table)` que usa la captura directa.

### 2.8 Conclusión §2

No se encontró ningún defecto nuevo en esta re-auditoría. Todo lo que D.7.2/D.7.2-I diseñaron y probaron se sostiene en el código tal como existe hoy. El único punto honesto de limitación (el backstop de re-scan completo para transacciones extremadamente lentas) ya estaba documentado y sigue siendo correcto documentarlo así — no es un defecto, es una limitación conocida y aceptada.

---

## 3. Observabilidad

### 3.1 Qué se puede confirmar desde logs hoy

`job_vault_reconcile` (worker.py:3567) solo emite:
- `logger.info("job_vault_reconcile: %s", active)` — **únicamente** cuando al menos una fuente tuvo `processed` o `removed` > 0 en ese tick.
- `logger.error("job_vault_reconcile: source(s) failed: %s", errored)` — únicamente si alguna fuente devolvió `{"error": ...}`.
- `logger.error("job_vault_reconcile failed: %s", e)` — solo si `reconcile_all()` mismo lanza una excepción no capturada (caso extremo, ya que cada fuente se auto-protege con su propio try/except).

### 3.2 Gap real de observabilidad

**Un tick silencioso (sin actividad real, todas las fuentes en `{"processed": 0}`) no produce ninguna línea de log.** Esto es una decisión de diseño deliberada de D.7.2-III (evitar ruido excesivo en logs cuando no hay trabajo, requisito explícito del brief: "sin logging excesivo cuando no hay actividad"), pero tiene una consecuencia honesta que vale la pena nombrar: **desde los logs solos, un tick que corrió y no encontró nada que hacer es indistinguible de un tick que nunca se disparó en absoluto** (por ejemplo, si el scheduler crasheó, o si el proceso worker nunca arrancó, o si una excepción en otro job detuvo el loop antes de llegar a este). No hay ningún heartbeat positivo ("corrí y no había nada que hacer") emitido en el camino feliz.

### 3.3 Cómo confirmar que corre cada 15 minutos

- **Prueba indirecta hoy disponible**: `vault_reconciliation_state.updated_at` (o el timestamp implícito del upsert) avanza cada vez que cualquier fuente realmente procesa filas nuevas — pero si no hay actividad real en una fuente durante un periodo largo, su fila en esa tabla no se toca, y tampoco sirve como heartbeat universal.
- **Prueba más confiable**: los logs de Railway del proceso `worker` mostrarán, en el peor caso, nada en 15 minutos si no hubo actividad — lo cual no prueba ni refuta que corrió. Para una prueba positiva inequívoca habría que, o bien (a) agregar un log a nivel DEBUG incondicional en cada tick (no implementado, fuera del alcance ya autorizado de D.7.2-III), o (b) correlacionar con el log de `job_reconcile_pending_account_deletions` (registrado inmediatamente antes en el código, mismo intervalo de 15 min) como proxy de que el scheduler en general sigue vivo — ese job sí es más fácil de verificar porque actúa sobre datos que con más frecuencia tienen actividad real.

### 3.4 Recomendación de observabilidad (no implementada — fuera de alcance de esta fase)

Para una fase futura, no autorizada aquí: agregar una métrica o un log a nivel DEBUG incondicional por tick (p. ej. `logger.debug("job_vault_reconcile: tick, no activity")` en el else), o emitir un conteo de "ticks desde el último con actividad" — cualquiera de las dos cerraría el gap de "silencioso vs. no corrió" sin violar el requisito original de "no logging excesivo" (DEBUG normalmente no se envía a los agregadores de logs en producción salvo que se habilite explícitamente). Esto queda **propuesto, no implementado**, consistente con la restricción de esta fase de no modificar código.

### 3.5 Conclusión §3

Los logs actuales son suficientes para detectar **errores** (tanto por fuente como a nivel de job) y **actividad real**. No son suficientes, por diseño deliberado, para confirmar por sí solos que el job sigue ejecutándose cuando no hay nada que hacer — ese es un gap real, documentado aquí, no un defecto que bloquee el despliegue, pero sí algo a tener presente al monitorear las primeras semanas en producción.

---

## 4. Plan de despliegue y rollback

### 4.1 Hallazgo que condiciona todo este plan: nada está commiteado

`git log --oneline -1 -- backend/worker.py` → `17b2884f fix(worker): parallelize per-ticker WHY generation in job_portfolio_alerts` (ningún commit de esta sesión toca `worker.py` todavía). `git log --oneline -- backend/app/services/vault_reconciliation_service.py` → vacío (el archivo nunca se ha commiteado, consistente con su estado `??`). `git status -sb` confirma la rama `main` siguiendo a `origin/main` sin divergencia — es decir, **todo este trabajo existe solo como cambios locales sin commitear, nunca pusheado**. Railway despliega desde git; nada de D.7.2-I/II/III puede llegar a producción hasta que exista un commit + push explícitamente autorizado, lo cual **no se autoriza en esta fase**.

### 4.2 Qué archivos deberán ir en ese commit (cuando se autorice)

Backend:
- `backend/app/api/routes/decisions.py` (captura directa `investment_decision_logged`)
- `backend/app/api/routes/library.py` (captura directa `vault_item_saved`)
- `backend/app/api/routes/profile_financial.py` (fix `entity_type="goal"`)
- `backend/app/services/vault_reconciliation_service.py` (reconciliadores de tesis/metas + fix de aislamiento de `reconcile_all()`)
- `backend/worker.py` (`job_vault_reconcile` + su registro)
- Tests nuevos/modificados: `backend/tests/test_vault_reconciliation_service.py`, `backend/tests/test_vault_events_capture.py`, `backend/tests/test_worker_vault_reconcile.py`

Esto es el subconjunto estrictamente relevante a D.7.2. El resto del árbol de trabajo (D.1–D.7.1: `vault.py`, `vault_connections_service.py`, `vault_events_service.py`, `vault_overview_service.py`, `vault_research_service.py`, migraciones 135/136/137, el frontend completo de Vault) es trabajo de fases anteriores, ya aprobadas individualmente, pero **también sin commitear** — fuera del alcance de decisión de esta fase D.7.2-IV, pero relevante para que quede registrado: un futuro commit de "Vault" probablemente necesite decidir si se commitea todo junto o en tandas por fase, decisión que le corresponde a Diego, no a esta auditoría.

### 4.3 Verificar antes del despliegue

1. Confirmar con Diego el conteo real de réplicas del servicio `worker` en el dashboard de Railway (§1.2) — si es 1, no hay condición adicional; si es >1, decidir si se acepta el trabajo redundante (seguro, sin duplicar datos) o si se reduce a 1 réplica antes de activar este job.
2. Correr la suite de tests filtrada (`-k "worker or decision or library or vault or thesis_engine or profile_financial or financial_goal"`) una vez más inmediatamente antes del commit, para confirmar que nada cambió desde la última corrida verificada (306 passed / 2 failed pre-existentes, D.7.2-III).
3. Confirmar que las migraciones 135 (`vault_events`) y 137 (`vault_reconciliation_state`) siguen aplicadas en producción exactamente como D.7.0 las verificó (no se espera que hayan cambiado, pero no se ha vuelto a verificar en esta fase — no autorizado, ya que sería una nueva consulta de solo lectura contra producción, fuera del alcance estricto de D.7.2-IV tal como fue pedido).

### 4.4 Verificar después del despliegue

1. En los logs de Railway del servicio `worker`, confirmar que el proceso arrancó sin excepciones al registrar los ~51 jobs (incluido `job_vault_reconcile`) — un fallo de importación de `vault_reconciliation_service` en el arranque crashearía todo el proceso worker, no solo este job (riesgo genérico de cualquier import nuevo en `worker.py`, no específico de Vault).
2. Esperar la primera ejecución real (hasta 15 minutos tras el arranque) y revisar logs por la línea `job_vault_reconcile: {...}` (si hubo actividad) o confirmar ausencia de `job_vault_reconcile failed`/`source(s) failed` (si no la hubo) — ver el gap de observabilidad de §3.2: la ausencia de ambas líneas no prueba por sí sola que corrió, solo que no falló visiblemente.
3. Una vez pasado un ciclo razonable (p. ej. 1 hora), ejecutar una consulta de solo lectura contra producción (requiere autorización explícita, análoga a D.7.0) para confirmar que `vault_reconciliation_state` tiene filas nuevas o actualizadas para los 8 `source_key` esperados, y que sus `rows_processed` son coherentes con el volumen real de datos.

### 4.5 Cómo detectar/resolver duplicados

Una consulta de solo lectura (requeriría autorización, igual que cualquier acceso a producción):
```sql
SELECT dedup_key, count(*) FROM vault_events GROUP BY dedup_key HAVING count(*) > 1;
```
Esto **nunca debería devolver filas** — `log_vault_event`'s upsert por `dedup_key` hace estructuralmente imposible una fila duplicada por el mismo `dedup_key`, salvo que el propio upsert tenga un bug no detectado por los tests existentes. Si esta consulta alguna vez devuelve algo, es un defecto real y crítico que ameritaría parar el job inmediatamente y diagnosticar antes de cualquier otra cosa.

### 4.6 Procedimiento de rollback

El rollback más simple y de menor riesgo es **revertir únicamente la línea de registro del job**, no todo el feature:
```python
# comentar o eliminar:
scheduler.add_job(job_vault_reconcile, "interval", minutes=15)
```
y redesplegar. Esto detiene toda ejecución futura sin necesidad de tocar `vault_reconciliation_service.py` ni las rutas de captura directa — los reconciliadores y la captura directa son, por diseño, seguros de dejar en el código sin ser llamados (son funciones puras invocadas solo desde ese registro y desde los tests). No se requiere ningún rollback de datos: `vault_events`/`vault_reconciliation_state` nunca quedan en un estado inconsistente por detener la reconciliación — simplemente dejan de avanzar, lo cual es el mismo estado en que estuvieron desde que esas tablas se crearon (migraciones 135/137) hasta este momento.

Si el problema fuera específicamente en la captura directa (p. ej. `decisions.py`/`library.py` lanzando algo no capturado y rompiendo el flujo primario) — no se espera, dado que ambos call sites están explícitamente dentro de su propio manejo de errores y probados por `test_a_logging_failure_never_breaks_decision_logging`/`..._saving_an_item` — el rollback sería revertir ese commit específico y redesplegar `web`.

### 4.7 Conclusión §4

El plan de despliegue es directo y de bajo riesgo técnico una vez que el código esté commiteado — pero **el commit/push en sí es el primer paso pendiente y no autorizado**, y es la única razón por la que este trabajo no puede considerarse "listo para producción" hoy mismo en sentido estricto, independientemente de la calidad del propio código.

---

## 5. Hallazgos — resumen

**Críticos:** ninguno.

**Importantes:**
1. Todo el trabajo de D.7.2 (y, de hecho, todo Nuvos Vault desde D.1) existe solo como cambios locales sin commitear ni pushear — nada puede llegar a Railway hasta que se autorice un commit + push explícito. (§4.1)
2. No existe en el repo ninguna fuente de verdad sobre el número de réplicas del servicio `worker` en Railway — esta auditoría no puede confirmar por sí sola la ausencia total de ejecución concurrente entre procesos (aunque el diseño ya tolera con seguridad, sin duplicar datos, incluso el peor caso). (§1.2)

**Menores:**
3. Gap de observabilidad: un tick silencioso sin actividad es indistinguible, desde los logs solos, de un tick que nunca se disparó — no bloquea el despliegue, pero merece atención durante el monitoreo inicial. (§3.2)

**Limitaciones ya conocidas y aceptadas (no son hallazgos nuevos):** la ventana de seguridad 60s+10s no es garantía incondicional para transacciones extremadamente lentas (documentado honestamente desde D.7.2); `watchlist_added`/`watchlist_removed`/`valuation_viewed` heredan la fragilidad fire-and-forget preexistente de `investment_graph_service.log_event`, fuera del alcance de cualquier fase de Vault.

---

## 6. Checklist pre-despliegue

- [ ] Confirmar con Diego el conteo real de réplicas de Railway para el servicio `worker`.
- [ ] Re-correr la suite filtrada inmediatamente antes de commitear.
- [ ] (Opcional, requiere autorización aparte) Re-verificar migraciones 135/137 en producción si ha pasado tiempo significativo desde D.7.0.
- [ ] Autorización explícita para commit + push de los 6 archivos de código + 3 archivos de test listados en §4.2.
- [ ] Autorización explícita para el despliegue de Railway en sí (redeploy de `worker`, y de `web` si los cambios de `decisions.py`/`library.py` también se incluyen).

## 7. Recomendación final

**READY WITH CONDITIONS.**

El diseño, la implementación y las pruebas de D.7.2-I/II/III son sólidos — ningún defecto crítico, nulo riesgo de corrupción de datos incluso en el peor escenario de réplicas múltiples, aislamiento de errores correcto, dedup correcto, y límites conocidos ya documentados honestamente desde antes. Las condiciones que impiden un "READY" sin matices son puramente operativas, no de código:

1. Commitear y pushear el trabajo (ninguna línea de este feature existe hoy fuera del working tree local).
2. Confirmar el conteo de réplicas de Railway para `worker`, para cerrar con certeza la pregunta de ejecución concurrente entre procesos (aunque el diseño ya es seguro ante eso).

Ninguna de las dos condiciones requiere rediseñar o reescribir nada — son pasos de despliegue y de verificación de infraestructura, no de ingeniería de software.

---

**Me detengo aquí, como fue instruido. Esta fase es exclusivamente de auditoría — no se modificó código, no se desplegó nada, no se hizo commit/push, y no se inicia D.7.2-V. Quedo a la espera de tu autorización antes de cualquier modificación o despliegue.**
