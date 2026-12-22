# Nuvos Vault — Fase B (Event Intelligence): Reporte de cierre

Estado: implementado y probado localmente. **Ninguna migración fue aplicada a ningún entorno (ni local-en-ejecución, ni remoto/producción), no se ejecutó backfill, no se activó Contextual Retrieval, no se tocó frontend, no se integró con Arthur, no se construyó Academy, no hubo commits/pushes/deploys.**

---

## 1. Inventario de eventos implementados

| event_type en `vault_events` | Mecanismo | Módulo fuente |
|---|---|---|
| `thesis_created` | **Registrar** (captura directa, `await`) | Research Engine — primera versión de una tesis |
| `thesis_reviewed` | **Registrar** (captura directa, `await`) | Research Engine — nueva versión sobre una tesis existente |
| `financial_goal_created` | **Registrar** (captura directa, `await`) | Perfil financiero — creación de una meta |
| `investment_decision_logged` | **Indexar** (reconciliación, lectura pura) | Diario de decisiones (`investment_decisions`) |
| `watchlist_added` | **Indexar** (reconciliación, lectura pura) | `investment_graph_events.event_type = "watchlist_add"` |
| `watchlist_removed` | **Indexar** (reconciliación, lectura pura) | `investment_graph_events.event_type = "watchlist_remove"` |
| `valuation_viewed` | **Indexar** (reconciliación, lectura pura) + **re-etiquetado** | `investment_graph_events.event_type = "thesis"` (el evento histórico mal nombrado del Screener — ver punto 8 abajo) |
| `vault_item_saved` | **Indexar** (reconciliación, lectura pura, directo desde la fuente primaria) | `library_items` (no desde el evento derivado del mismo nombre en `investment_graph_events`, para no duplicar la misma acción dos veces — ver sección 3) |

**Deliberadamente fuera de alcance** (ninguno de los 11 puntos autorizados los pedía, y uno choca con la restricción de privacidad):
- `investment_graph_events.event_type IN ("question", "market_event")` — "question" se acerca demasiado a indexar actividad de conversación con Arthur (restricción explícita: "No indexar conversaciones completas de Arthur"); "market_event" no tiene ningún escritor real en el backend hoy.
- Edición de tesis existentes sin cambio de versión, ediciones/archivado de notas de Vault, eliminación de metas — ninguno fue pedido; solo se indexa la creación.

## 2. Fuentes originales de cada evento

- `user_investment_theses` — única vía de escritura: `thesis_engine.create_thesis_version()`. Nunca se sobreescribe contenido, solo INSERT + un UPDATE de `is_current` sobre la versión previa. Sin DELETE en ningún punto del backend (confirmado por grep, no asumido) → sin necesidad de poda por eliminación.
- `user_financial_goals` — vía de escritura: `profile_financial.add_goal()`. **Sí** tiene DELETE (`delete_goal`, borrado destructivo sin tombstone) — la captura directa no requiere poda porque es un evento de creación único por fila, pero queda documentado como limitación (sección 7) que un `vault_events` de una meta borrada queda con una referencia colgante, igual que `vault_links`/`to_ref` ya aceptan hoy.
- `investment_decisions` — escritor real: `decisions.py`. Tiene DELETE por id (`DELETE /decisions/{id}`) **y** borrado total (`DELETE /decisions`, control de privacidad "olvídame"). Por eso tiene poda real implementada (sección 4).
- `investment_graph_events` — escritor real: `investment_graph_service.log_event()` (llamado desde `watchlist.py`). Confirmado por grep: solo INSERT + SELECT en todo el backend, **sin ningún DELETE/UPDATE** → verdaderamente append-only, sin necesidad de poda.
- `library_items` — escritor real: `library.py`. Tiene DELETE por id (`delete_item`) y UPDATE (`update_item`, incluyendo lo que ahora son los toggles de favorito/archivado de Fase A) → poda real implementada (sección 4). Las actualizaciones (editar título/cuerpo, marcar favorito, archivar) **no** generan un nuevo evento — el evento "guardado" está atado únicamente al momento de creación, nunca a una edición posterior.

## 3. Arquitectura de captura y reconciliación

**Captura directa ("Registrar")** — solo 2 archivos modificados, ambos nombrados explícitamente en tu autorización:
- `app/services/research/thesis_engine.py::create_thesis_version()` — tras el INSERT real, se `await`ea `log_vault_event(...)` directamente (no `asyncio.create_task`), distinguiendo `thesis_created` (sin tesis previa) de `thesis_reviewed` (hay una previa). El título nunca incluye el contenido real de la tesis (`thesis_summary`), solo el ticker y el número de versión.
- `app/api/routes/profile_financial.py::add_goal()` — igual, tras el INSERT real. El título nunca incluye `label` (texto libre del usuario) ni `target_usd` (dato potencialmente sensible), solo el `goal_type` (un enum).

**Reconciliación/indexación ("Indexar")** — módulo nuevo `app/services/vault_reconciliation_service.py`, de solo lectura hacia cada tabla fuente (nunca escribe en `investment_decisions`, `investment_graph_events`, ni `library_items`):
- `reconcile_investment_decisions()`, `reconcile_investment_graph_events()`, `reconcile_library_items()` — cada una hace un barrido hacia adelante, paginado por `(timestamp, id)` en orden estricto (no offset, para no perder/duplicar filas si hay escrituras concurrentes durante el barrido), usando una marca de agua persistida en la nueva tabla `vault_reconciliation_state`. Cada fila mapeada se escribe en `vault_events` vía el mismo `log_vault_event()` idempotente de Fase A.
- **`vault_item_saved` se indexa directamente desde `library_items`, no desde el evento derivado del mismo nombre que ya existe en `investment_graph_events`** — evita representar la misma acción real dos veces bajo dos filas distintas de `vault_events`. Decisión documentada explícitamente en el código.

**Por qué esto no es un simple "proceso paralelo para marcar completo"**: cada mapper filtra y transforma explícitamente lo que entra a `vault_events` (título, metadata) para excluir texto libre potencialmente sensible (`notes`/`thesis` de `investment_decisions`, el `body` de `library_items`) — nunca es un espejo 1:1 de la fila fuente.

## 4. Estrategia de idempotencia — y por qué se construyó un segundo mecanismo para eliminaciones

**Idempotencia (dedup_key determinístico)**: cada fuente tiene un `dedup_key` 100% determinístico de la forma `f"{tabla_fuente}:{id_de_la_fila}"` (p. ej. `"investment_decisions:<uuid>"`, `"user_investment_theses:<uuid>"`). Como cada fila fuente tiene exactamente un id estable que nunca cambia ni se reutiliza, reintentar la misma captura o re-ejecutar la misma reconciliación sobre la misma fila siempre converge al mismo `UPSERT ... ON CONFLICT (user_id, dedup_key)` — nunca duplica. Probado explícitamente (`test_reconcile_investment_decisions_rerun_is_idempotent`, re-ejecutar dos veces seguidas produce 1 sola fila).

**Por qué NO basta con "escanear hacia adelante por timestamp"**: una eliminación (`DELETE`) no toca ningún `updated_at` ni crea una fila nueva con timestamp posterior — simplemente la fila desaparece. Ningún escaneo hacia adelante, por diseño, puede notar eso jamás. Por eso existe un **segundo mecanismo independiente**, `prune_deleted_investment_decisions()` / `prune_deleted_library_items()`: un barrido cíclico, paginado por `vault_events.id` (con su propio cursor en `vault_reconciliation_state`, bajo una clave `"{tabla}:prune"`), que para cada fila ya indexada **verifica por existencia** si la entidad original todavía existe en su tabla fuente — y si no, borra la fila de `vault_events`. Al llegar al final de la tabla, el cursor se reinicia al principio, así que el ciclo nunca "termina" y sigue detectando eliminaciones futuras indefinidamente. No se construyó para `investment_graph_events` ni `user_investment_theses`: confirmado por grep que ninguna de las dos tiene jamás un DELETE en el backend — construir poda ahí habría sido trabajo sin ningún caso real que resolver.

**Por qué no un outbox transaccional**: como pediste, se evaluó y se documentó como innecesario para esta fase — el cliente PostgREST/Supabase de este proyecto no soporta transacciones multi-tabla nativamente, así que un outbox real exigiría funciones RPC nuevas por cada módulo capturador, la "infraestructura excesiva" que preferiste evitar mientras la reconciliación por reemplazo + poda por existencia resuelva el problema real (que sí lo hace, con las limitaciones de la sección 7).

## 5. Migraciones nuevas

Una sola migración nueva, **no aplicada a ningún entorno**:

### `backend/migrations/137_vault_reconciliation_state.sql`
```sql
CREATE TABLE IF NOT EXISTS vault_reconciliation_state (
  source_key       TEXT PRIMARY KEY,
  last_occurred_at TIMESTAMPTZ,
  last_id          UUID,
  rows_processed   BIGINT NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```
Sin RLS, deliberadamente: no contiene datos de ningún usuario, solo cursores de trabajo interno (nunca se filtra por `user_id`, nunca la lee ningún endpoint de cara al usuario). Documentado en el propio `COMMENT ON TABLE`.

(Las migraciones 135/136 de Fase A no se tocaron — esta fase solo agrega la 137.)

## 6. Pruebas y resultados

**3 archivos de test nuevos**, además de 2 archivos preexistentes actualizados (ver abajo):

- `tests/test_vault_reconciliation_service.py` (13 tests) — cubre: indexación sin copiar texto libre sensible; idempotencia en re-ejecución; paginación correcta por lotes pequeños sin perder ni duplicar filas; que una segunda llamada solo ve filas nuevas (marca de agua persistida); mapeo correcto de watchlist_add/remove y el re-etiquetado de "thesis"→"valuation_viewed" **sin tocar la fila original** de `investment_graph_events`; exclusión explícita de "question"/"market_event"/"vault_item_saved" (verificado que NO se indexan); aislamiento cross-user; poda real detectando una fila eliminada (`investment_decisions` y `library_items`) y removiendo su índice correspondiente; poda que **no** toca filas cuyo origen sigue existiendo; poda que nunca mezcla `source_module`/`entity_type` de otra fuente; `reconcile_all()` corriendo sin lanzar excepciones.
- `tests/test_vault_events_capture.py` (5 tests) — cubre los 2 call sites directos: `thesis_created` vs `thesis_reviewed` correctamente distinguidos; `dedup_key` correcto; el contenido privado de la tesis (`thesis_summary`) y de la meta (`label`, `target_usd`) **nunca** aparece en el título/metadata; y, crítico, que una falla total de `log_vault_event` (una DB inalcanzable) **nunca** impide que `create_thesis_version` complete y devuelva la tesis creada con éxito.
- `tests/test_research_thesis_engine.py` — **2 tests preexistentes actualizados** (no se cambió su lógica de negocio, solo se agregó el mock necesario para neutralizar la nueva llamada a `log_vault_event`, siguiendo la misma convención de mockeo que ya usaba el archivo) para que sigan probando exactamente lo mismo que antes sin ejecutar una escritura real no mockeada contra la base de datos.

**Ejecución combinada, confirmando cero regresiones en todo lo que Fase B toca o podría afectar**:
```
ENV_FILE=.env.development ./venv/bin/python3 -m pytest \
  tests/test_vault_links_service.py tests/test_vault_links_contextual_retrieval_leak.py \
  tests/test_contextual_retrieval_service.py tests/test_contextual_retrieval_integration.py \
  tests/test_contextual_retrieval_feature_flag.py tests/test_vault_events_service.py \
  tests/test_vault_reconciliation_service.py tests/test_vault_events_capture.py \
  tests/test_research_thesis_engine.py tests/test_research_thesis_tracker.py \
  tests/test_thesis_vs_reality_service.py tests/test_thesis_tracking_gating.py -q
```
**Resultado: 140 passed, 2 warnings** (warnings preexistentes, no relacionados).

**Intento de correr la suite completa del backend**: se intentó dos veces (y una tercera con timeout por prueba). Las tres veces se atascó exactamente en el mismo punto — `tests/test_financial_engine.py::test_missing_dividends_flagged_not_invented`, que hace una llamada de red real y sin mockear (`requests.get`/`httpx.get` hacia FMP vía `asset_classification.py`/`finnhub.py`) que nunca recibe respuesta en este entorno. Confirmado por el traceback exacto, dos veces idéntico, que **no tiene ninguna relación con Vault** — no toca `vault_events_service.py`, `vault_links_service.py`, `vault_reconciliation_service.py`, `thesis_engine.py` ni `profile_financial.py`. Es consistente con la limitación ya anotada en la memoria del proyecto sobre flakes de órden-dependiente por llamadas en vivo no mockeadas. No se intentó arreglar (fuera del alcance autorizado de Fase B, y no es mío).

## 7. Limitaciones y riesgos pendientes

1. **Ninguna de las funciones de este archivo corre automáticamente.** `reconcile_all()` y cada función individual existen y están probadas, pero nada las llama todavía desde `worker.py` ni desde ningún cron — ejecutarlas contra datos reales de producción/desarrollo sería, en sustancia, un backfill, y no se ejecutó, por tu restricción explícita.
2. **Meta financiera eliminada deja una fila de `vault_events` colgante** (sin poda implementada para `user_financial_goals`, ya que no fue pedida explícitamente en los 11 puntos y el volumen esperado es bajo) — igual que `vault_links.to_ref` ya acepta hoy. Si se vuelve un problema real, el mismo patrón de `_prune_source()` ya construido se extiende en una función adicional de ~10 líneas.
3. **La poda por existencia es un barrido cíclico, no instantáneo**: una fila eliminada puede tardar hasta un ciclo completo de la poda en desaparecer de `vault_events` (el ciclo nunca es indefinido — siempre vuelve al principio — pero no hay garantía de "visto en los próximos N segundos" sin saber la frecuencia real con la que algo llegue a programarlo).
4. **Nada de esto fue validado contra PostgreSQL real todavía** (a diferencia de las migraciones 135/136 en la validación anterior) — la migración 137 es estructuralmente simple (una tabla sin generated columns, GIN ni RLS) pero no se re-usó la instancia desechable de Postgres para confirmarlo en esta ronda, ya que no fue parte de lo pedido explícitamente esta vez.
5. **La disciplina de re-verificación de ownership sobre `entity_id`** sigue siendo, igual que en Fase A, una regla de diseño documentada y no un código ejercitado por ningún test — Fase B tampoco construye ningún lector que resuelva `entity_id` hacia contenido en vivo (eso sigue siendo Fase C). Las funciones de este módulo son de solo lectura/solo-índice; el primer lector real de Fase C deberá replicar el mismo patrón ya fijado en `vault_links_service._resolve_target`.
6. **Suite completa del backend no pudo confirmarse de punta a punta** por el flake de red preexistente descrito en la sección 6 — mitigado con una cobertura exhaustiva y dirigida (140 tests) de cada archivo que Fase B toca o podría afectar, pero no es sustituto literal de "toda la suite en verde".

## 8. Confirmación

- **Ninguna migración fue aplicada** a ningún entorno (local-en-ejecución ni remoto). `137_vault_reconciliation_state.sql` existe solo en el working tree.
- **Ninguna base de datos de producción fue tocada ni consultada.**
- **No se ejecutó backfill alguno** — ninguna función de `vault_reconciliation_service.py` fue invocada contra datos reales, solo contra dobles de prueba en memoria.
- **No se activó Contextual Retrieval** (sin cambios en su feature flag).
- **No se implementó nada de Fase C** (sin lectores de `vault_events`/`vault_links` nuevos de cara al usuario).
- **No se modificó frontend** en absoluto.
- **No se integró con Arthur** — Contextual Retrieval sigue leyendo exactamente las mismas fuentes que antes, sin ningún cambio.
- **No se construyó Academy.**
- **Módulos tocados, exactamente los dos nombrados explícitamente en tu autorización**: `thesis_engine.py` y `profile_financial.py` (cada uno con una adición mínima y aditiva). Ningún otro módulo (`decisions.py`, `watchlist.py`, `library.py`, `screener.py`) fue modificado — Fase B los lee, nunca los escribe ni los edita.
- **No hubo commits, pushes ni deploys.**

Deteniéndome aquí, como pediste, a la espera de tu autorización para continuar a la Fase C.
