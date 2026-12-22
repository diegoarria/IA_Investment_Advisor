# Nuvos Vault — Fase D.6: Final QA & Production Readiness (Auditoría)

**Modalidad: solo diagnóstico. Ningún archivo de código fue modificado para producir este informe.** Revisión basada en lectura directa del código backend y frontend (no en suposiciones ni en los reportes de fases anteriores), más intentos de ejecución de la suite de tests de backend (bloqueados por un guardia de seguridad propio del repo — ver sección de limitaciones de la auditoría al final).

---

## 1. PROBLEMAS CRÍTICOS

### 1.1 Las migraciones 135/136/137 nunca se aplicaron a producción — ni siquiera están commiteadas

**Evidencia:** `git status` muestra `135_vault_events.sql`, `136_library_items_favorites_search.sql` y `137_vault_reconciliation_state.sql` como `??` (untracked), a diferencia de `130`–`134` que ya están trackeadas. `docs/NUVOS_VAULT_FASE_A_POSTGRES_VALIDATION_REAL.md:19-37` confirma explícitamente que estas migraciones solo se validaron contra un Postgres aislado de prueba, nunca contra el proyecto Supabase real.

**Archivos involucrados:** `backend/migrations/135_vault_events.sql`, `136_library_items_favorites_search.sql`, `137_vault_reconciliation_state.sql`, y **todo** el código backend que depende de sus tablas/columnas: `backend/app/api/routes/vault.py`, `backend/app/services/vault_connections_service.py`, `vault_events_service.py`, `vault_overview_service.py`, `vault_research_service.py`, `vault_reconciliation_service.py` — todos también `??` (untracked).

**Riesgo:** Crítico. Esto no es un bug — es el estado esperado dado que ninguna fase (D.1–D.5) tuvo autorización para tocar Supabase ni para hacer commit. Pero significa que **hoy, contra la base de datos real, absolutamente nada de Nuvos Vault (las 7 rutas enteras) puede funcionar**: `vault_events` no existe, `library_items.is_favorite`/`archived_at`/`search_vector` no existen, `vault_reconciliation_state` no existe. Las 5 rutas de `GET /api/vault/*` fallarían con errores de tabla inexistente ante cualquier llamada real.

**Recomendación:** Antes de cualquier lanzamiento real, aplicar 135→137 (y el código backend que depende de ellas) en el orden correcto, en un ambiente de staging primero, con autorización explícita separada — exactamente como ya está establecido en las reglas del proyecto.

---

### 1.2 `vault_reconciliation_service` nunca está programado — 5 de los 8 tipos de evento de Timeline nunca aparecerán en tiempo real

**Evidencia:** Grep de todos los call sites de `log_vault_event()` en el backend (`grep -rn "log_vault_event(" app/`) da exactamente 4 resultados reales:
- `app/services/research/thesis_engine.py:314` → **vivo**, cubre `thesis_created`/`thesis_reviewed`.
- `app/api/routes/profile_financial.py:116` → **vivo**, cubre `financial_goal_created`.
- `app/services/vault_reconciliation_service.py:245,301,333` → cubren `investment_decision_logged`, `watchlist_added`/`watchlist_removed`, `vault_item_saved`, `valuation_viewed`.

`grep -rln "reconcile_investment_decisions\|reconcile_investment_graph_events\|reconcile_library_items" app/api/` no devuelve nada — ninguna ruta, cron ni endpoint de administración invoca jamás estas funciones. `backend/worker.py`'s scheduler (`scheduler.add_job(...)`, línea ~7692) tampoco las registra. No hay ningún lugar en el código donde `vault_reconciliation_service.reconcile_all()` sea llamado.

**Archivos involucrados:** `backend/app/services/vault_reconciliation_service.py` (410 líneas, código completo pero inalcanzable), `backend/worker.py` (donde debería estar programado y no lo está), `backend/app/api/routes/decisions.py` (`log_decision` nunca llama a `log_vault_event`), `backend/app/api/routes/library.py` (`save_item` nunca llama a `log_vault_event`, solo al logger legado `investment_graph_service.log_event`).

**Riesgo:** Crítico para la funcionalidad, no para la seguridad. Este es el tipo de problema más peligroso porque es silencioso: un usuario real registrará decisiones, guardará notas, agregará tickers a su watchlist — y **ninguna de esas acciones aparecerá jamás en `/vault/timeline`**, sin ningún error visible. Solo las tesis y las metas financieras sí aparecerán, dando la falsa impresión de que el Timeline "funciona", cuando en realidad el 62.5% de sus tipos de evento documentados están permanentemente vacíos. Esto contradice directamente la copy de la propia pantalla ("La cronología completa de tu actividad en Nuvos").

**Recomendación:** Antes de considerar Timeline terminado para producción, decidir y autorizar explícitamente una de dos rutas: (a) programar `reconcile_all()` como un job periódico en `worker.py` (igual que `job_reconcile_pending_account_deletions`), o (b) mover esos 5 tipos de evento a captura directa (`await log_vault_event(...)`) en sus propios endpoints de escritura (`decisions.py`, `library.py`, el endpoint de watchlist), igual que ya se hizo para tesis y metas. Ninguna de las dos implica tocar Supabase/migraciones — es una decisión de arquitectura, no de esquema.

---

## 2. PROBLEMAS IMPORTANTES

### 2.1 `vault_research_service.get_research_detail` hace 6 llamadas secuenciales a Supabase, no paralelas

**Evidencia:** `backend/app/services/vault_research_service.py:60-65` — `my_thesis`, `history`, `history_total`, `nuvos_draft`, `valuation`, `saved_documents` se obtienen con 6 `await` consecutivos, uno tras otro. `vault_overview_service.get_overview` (mismo archivo del mismo proyecto, línea 75) sí usa `asyncio.gather(...)` para sus 5 fuentes independientes — el patrón correcto ya existe en el propio código, simplemente no se aplicó aquí.

**Archivo:** `backend/app/services/vault_research_service.py:60-65`.

**Riesgo:** Importante, no crítico. Cada llamada a `GET /api/vault/research?ticker=X` (la pantalla de detalle de Research, la más pesada de información de todo Vault) paga la suma de las 6 latencias en vez del máximo — innecesario dado que las 6 consultas son completamente independientes entre sí.

**Recomendación:** Envolver las 6 llamadas en `asyncio.gather()`, replicando el patrón ya usado en `vault_overview_service.get_overview`.

### 2.2 El endpoint real de Guardados (`/api/library`) nunca adoptó las columnas de la migración 136 — favoritos, archivado y búsqueda de texto completo son código muerto

**Evidencia:** `backend/app/api/routes/library.py:97` — el `select(...)` de `_fetch_items` no incluye `is_favorite` ni `archived_at`; no hay ningún `.is_("archived_at", "null")` filtrando archivados. `backend/app/services/vault_events_service.py` define `toggle_favorite`, `set_archived` y `search_library_items` (con `text_search` real sobre `search_vector`) pero ningún archivo de rutas las importa ni las expone (confirmado por grep en todo `app/api/routes/`).

**Archivos:** `backend/app/api/routes/library.py` (ruta real, sin adoptar), `backend/app/services/vault_events_service.py:193-246` (lógica completa, inalcanzable).

**Riesgo:** Importante. No es un bug de seguridad ni de datos — es trabajo ya hecho (migración 136 completa, funciones completas y correctas) que nunca se conectó a ningún endpoint. El usuario no puede marcar favoritos ni archivar nada desde Guardados hoy, aunque el esquema y la lógica ya existen.

**Recomendación:** Decidir si estas tres capacidades siguen siendo parte del alcance planeado de Guardados; si sí, exponerlas como nuevas rutas (`PATCH /api/library/{id}/favorite`, `/archive`, y cambiar `/api/library`'s búsqueda a `search_library_items`); si no, documentarlas como deuda técnica intencional y considerar si vale la pena mantener columnas/funciones sin uso.

### 2.3 La suite de tests nuevos de backend (`test_vault_*.py`) no pudo ejecutarse durante esta auditoría

**Evidencia:** `backend/tests/conftest.py` tiene un guardia explícito (`pytest_configure`) que aborta toda la suite si `SUPABASE_URL` apunta al proyecto de producción (`nyxcqjzeiyptyipigsaz`) — comportamiento correcto y deseable. No hay un `ENV_FILE` de un proyecto Supabase aislado configurado en este entorno de auditoría, y no se intentó crear/adivinar uno (fuera del alcance de "no modificar Supabase").

**Riesgo:** Esto es una limitación de **esta auditoría**, no un defecto del código. Significa que los 14 archivos `test_vault_*.py` nuevos (y los pre-existentes) fueron revisados por lectura, no ejecutados, en esta sesión — su corrección real depende de que alguien los corra contra un proyecto Supabase de desarrollo real, lo cual no se ha confirmado que haya ocurrido en ninguna fase anterior tampoco (dado que las migraciones de las que dependen ni siquiera están commiteadas).

**Recomendación:** Antes de dar por buena la cobertura de tests de backend de Vault, correr `pytest` contra un proyecto Supabase de desarrollo aislado (no el de producción) con las migraciones 135–137 ya aplicadas ahí.

---

## 3. MEJORAS RECOMENDADAS

### 3.1 `backend/app/main.py` es un archivo vacío (0 bytes), no trackeado, no importado por nadie
Hallado via `git status` y confirmado con `grep -rn "app.main"` (sin resultados fuera de sí mismo). Inofensivo — probablemente creado por accidente — pero vale la pena borrarlo para higiene del repo, ya que un segundo `main.py` real en `app/` podría confundir a quien explore la estructura del proyecto más adelante.

### 3.2 `vault_links_service.list_links_for_item` / `list_links_for_target` resuelven cada link con una query separada dentro de un loop (N+1)
`backend/app/services/vault_links_service.py:132-145` y `:147-178` — cada relación hace un round-trip adicional a Supabase. A la escala actual (una biblioteca personal con un puñado de vínculos) esto es imperceptible; si el volumen de vínculos por entidad creciera significativamente, valdría la pena agrupar en una sola consulta `IN (...)`.

### 3.3 Ninguna ruta de Vault tiene rate limiting propio
Confirmado consistente con el resto de rutas CRUD/lectura del backend (`library.py`, `decisions.py` tampoco lo tienen) — no es una regresión introducida por Vault, pero como estas rutas exponen contenido personal del usuario (tesis, decisiones, notas), vale la pena considerarlo si en el futuro se detecta scraping automatizado.

### 3.4 `vault_overview_service.get_overview`'s rama `if not user_id` devuelve una forma de respuesta distinta a la esperada
`backend/app/services/vault_overview_service.py:72-73` — devuelve `{"complete": False, "degraded_sources": ["*"]}` sin las 5 claves de sección (`recent_activity`, etc.) que `VaultOverviewResponse` (frontend) siempre espera. En la práctica `user_id` nunca debería llegar vacío (viene de un token verificado), así que el riesgo real es bajo, pero si alguna vez se disparara, el frontend probablemente lanzaría un error al intentar leer `data.recent_activity.items`.

---

## 4. LIMITACIONES CONOCIDAS Y ACEPTABLES DEL ALCANCE ACTUAL

Estas ya fueron documentadas explícitamente en los reportes de D.3–D.5 y se reconfirman aquí como vigentes, no como hallazgos nuevos:
- Decisions no tiene filtro de backend por ticker/acción/trigger (`GET /api/vault/decisions` solo acepta `limit`/`before`).
- No existe una ruta individual por `id` para una decisión — el enlace desde Research/Timeline/Connections hacia una decisión es siempre genérico hacia la lista completa.
- No existe una pantalla nativa de Goals dentro de Vault — se gestiona en `/profile/edit`.
- `investment_decision` en Connections siempre tiene `links: []` — `vault_links` nunca ha modelado esa relación, por diseño.
- Research overview no pagina (sin `next_cursor` en el contrato) — tope de 50 resultados.
- `useCursorPage`'s `loadMore` fallido requiere un `reload()` completo para recuperarse (documentado desde D.1).
- No hay campo de nombre de empresa en ningún contrato de Research — nunca se mostró ni se inventó uno.

---

## 5. VERIFICACIONES REALIZADAS SIN HALLAZGOS (control positivo)

Para que este informe no sea solo una lista de problemas, estas son las áreas revisadas en profundidad donde **no** se encontró ningún defecto:

- **Aislamiento entre usuarios:** cada consulta en `vault_overview_service.py`, `vault_events_service.py`, `vault_research_service.py`, `vault_connections_service.py`, `vault_links_service.py`, `library.py` y `decisions.py` filtra por `.eq("user_id", user_id)` contra la tabla fuente real — ninguna confía en un `user_id` recibido vía parámetro de la entidad en sí. `vault_connections_service._resolve_entity` re-verifica propiedad contra la tabla de origen real por cada uno de los 4 `entity_type` permitidos, nunca confía en que un `entity_id` recibido pertenezca al llamador.
- **RLS como defensa en profundidad, no como el control real:** confirmado que el backend usa `service_role` (bypassea RLS) — la seguridad real depende 100% de los filtros `.eq("user_id", ...)` a nivel de aplicación, verificados uno por uno arriba. Este hecho ya es conocido y documentado por el proyecto (ver `docs/NUVOS_VAULT_FASE_A_POSTGRES_VALIDATION_REAL.md`), no es un hallazgo nuevo, pero se resalta aquí porque es la base de todo el modelo de seguridad de Vault.
- **Autenticación de rutas:** las 5 rutas de `vault.py`, todas las de `decisions.py` y `library.py` requieren `Depends(get_current_user_id)` — ninguna acepta `user_id` como query param o body.
- **`entity_type` en Connections:** el cliente valida contra una lista fija idéntica a `vault_connections_service.ALLOWED_ENTITY_TYPES`; un valor fuera de esa lista nunca llega al backend.
- **Integridad de relaciones:** ninguna relación se construye por coincidencia de ticker/fecha/categoría — todas provienen de `vault_links` real o de campos propios del contrato (confirmado también en D.4/D.5).
- **XSS:** `grep -rn "dangerouslySetInnerHTML"` en todo `src/app/vault/` y `src/components/vault/` no devuelve nada — todo el contenido de usuario se renderiza como texto de React (auto-escapado).
- **Consola/errores de frontend:** sin `console.log`/`debugger`/TODO en el código nuevo de Vault; sin patrones `<div onClick>` (todos los elementos interactivos son `<button>` reales); sin uso de `useSearchParams()` fuera de un `Suspense` boundary (solo Guardados lo usa, y ya está envuelto correctamente).
- **Compatibilidad con el resto de Nuvos:** `grep` de todas las referencias literales a `/vault` fuera de la propia carpeta de Vault confirma que el único enlace externo (`profile/page.tsx`) apunta correctamente al nuevo Overview; ningún enlace roto ni duplicado encontrado.
- **Orden de rutas en FastAPI:** `/api/library/facets` está registrada antes de `/api/library/{item_id}`, evitando que "facets" sea interpretado como un `item_id`.

---

## 6. LIMITACIONES DE ESTA AUDITORÍA

- Los tests de backend (`test_vault_*.py` y los demás) no se ejecutaron — bloqueados por el guardia anti-producción de `conftest.py`, y no había un proyecto Supabase de desarrollo configurado en este entorno para apuntar ahí en su lugar. Se revisó el código fuente de los servicios directamente en su lugar.
- No se intentó un recorrido end-to-end contra un backend real corriendo (los D.1–D.5 solo se validaron con mocks de Playwright) — todos los hallazgos de "reachability" (sección 1.2, 2.2) provienen de análisis estático de código (grep + lectura completa de cada archivo relevante), no de observar el comportamiento en vivo. Son hallazgos de alta confianza (el código simplemente no tiene el call site necesario), pero no se verificaron con una ejecución real.
- No se auditó el resto de Nuvos (fuera de Vault) más allá de los puntos de integración directos (sidebar, enlace desde Profile, `investment_graph_service`, `decisions.py`, `library.py`).

---

## 7. RESUMEN PRIORIZADO

| # | Hallazgo | Severidad | Esfuerzo estimado de corrección |
|---|---|---|---|
| 1.1 | Migraciones 135–137 no aplicadas/commiteadas | Crítico | Bajo (ejecutar + commit, con autorización) |
| 1.2 | Reconciliación nunca programada → 5/8 tipos de evento de Timeline muertos en producción | Crítico | Medio (decidir arquitectura: cron vs. captura directa) |
| 2.1 | 6 queries secuenciales en Research detail | Importante | Bajo (`asyncio.gather`) |
| 2.2 | Favoritos/archivado/búsqueda de Guardados inalcanzables | Importante | Medio (nuevas rutas) |
| 2.3 | Tests de backend no ejecutados en esta auditoría | Importante (de proceso) | Bajo (configurar un proyecto Supabase dev) |
| 3.1–3.4 | Housekeeping / N+1 menor / rate limiting / forma de respuesta defensiva | Mejora recomendada | Bajo cada uno |

---

**Detenido al finalizar la auditoría D.6, como se indicó. No se modificó ningún archivo de código. A la espera de tu autorización antes de realizar cualquier corrección.**
