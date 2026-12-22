# Nuvos Vault — D.7.3: Git Integration & Release Preparation

**Modalidad:** auditoría y preparación exclusivamente. No se modificó código de producto, no se hicieron commits, no se hizo push, no se desplegó nada, no se tocó Supabase, no se ejecutó ninguna migración. No se inició D.7.2-V. (Sí se crearon/leyeron este mismo documento y se corrieron suites de tests/typecheck de solo lectura — ninguna de esas acciones modifica el código del proyecto.)

**Fecha:** 2026-12-21

---

## 1. Auditoría completa de Git

`git status` sobre todo el repositorio muestra ~160 rutas afectadas. La gran mayoría de lo no relacionado con Vault pertenece a trabajo de Radar/diagnóstico financiero ya en curso (confirmado contra la memoria del proyecto: `project_radar_paused_for_product_quality` — Radar fue pausado en producto, no en código, el 2026-11-11), y debe permanecer completamente intacto en esta integración.

### 1.1 Archivos de Nuvos Vault (a incluir, clasificados por fase)

**Backend — servicios/rutas:**
| Archivo | Estado | Fase |
|---|---|---|
| `backend/app/api/routes/vault.py` | nuevo | D.1–D.3 |
| `backend/app/services/vault_events_service.py` | nuevo | Fase A/B |
| `backend/app/services/vault_overview_service.py` | nuevo | D.2 |
| `backend/app/services/vault_research_service.py` | nuevo | D.4 |
| `backend/app/services/vault_connections_service.py` | nuevo | D.5 |
| `backend/app/services/vault_links_service.py` | modificado | D.5 (ampliación) |
| `backend/app/services/research/thesis_engine.py` | modificado | Fase B (captura) + Fase C (parámetro `limit`) |
| `backend/app/services/vault_reconciliation_service.py` | nuevo | Fase B/B.1 (base) + D.7.2/D.7.2-I/D.7.2-III (teorías, metas, scheduler) — ver nota 1.1.a |
| `backend/app/api/routes/decisions.py` | modificado | D.7.2-II |
| `backend/app/api/routes/library.py` | modificado | D.7.2-II |
| `backend/app/api/routes/profile_financial.py` | modificado | D.7.2-I (fix `entity_type`) |
| `backend/worker.py` | modificado | D.7.2-III (`job_vault_reconcile`) |
| `backend/main.py` | modificado | registro de `vault.router` |

**Nota 1.1.a:** `vault_reconciliation_service.py` nunca ha sido commiteado (`git log` sobre el archivo devuelve vacío), a pesar de que sus propios comentarios internos datan funciones específicas como "Fase B" y "Fase B.1" (anteriores a esta sesión). Desde la perspectiva de Git, este será su primer commit sin importar qué línea interna se escribió primero. Esta auditoría decide agruparlo junto con D.7.2–D.7.2-III (ver §2) porque es ahí donde el archivo recibe su desarrollo más reciente y sustancial (los reconciliadores de tesis/metas y el fix de aislamiento de `reconcile_all()`), y porque el bucket que pediste para esa fase se llama explícitamente "Scheduled Reconciliation" — es el nombre más preciso para lo que este archivo hace. Lo mismo aplica a sus tests y a los 3 reportes `FASE_B*`/`FASE_B1*` que documentan su diseño original.

**Backend — migraciones (nuevas, nunca aplicadas por esta sesión a producción — 135 y 136 ya verificadas contra producción en D.7.0; 137 también verificada, con la discrepancia de RLS ya documentada en D.7.0):**
- `backend/migrations/135_vault_events.sql`
- `backend/migrations/136_library_items_favorites_search.sql`
- `backend/migrations/137_vault_reconciliation_state.sql`

**Backend — tests (todos nuevos salvo los dos marcados modificado):**
`test_vault_connections_service.py`, `test_vault_decisions_pagination.py`, `test_vault_events_capture.py`, `test_vault_events_service.py`, `test_vault_events_service_pagination.py`, `test_vault_http_routes.py`, `test_vault_overview_service.py`, `test_vault_reconciliation_service.py`, `test_vault_research_service.py`, `test_vault_routes.py`, `test_worker_vault_reconcile.py`, `test_vault_links_contextual_retrieval_leak.py` (**modificado**), `test_research_thesis_engine.py` (**modificado**).

**Backend — tooling de desarrollo (mixto, ver nota 1.1.b):**
- `backend/scripts/dev_migration_bundle.sql` — modificado, +1325 líneas, 100% aditivo (0 eliminaciones).

**Nota 1.1.b:** Este archivo es un bundle generado que concatena migraciones individuales para el stack local de Supabase. Su diff agrega las migraciones 121 a 137 completas — pero **confirmé que las migraciones 121–134 ya están individualmente commiteadas** en `backend/migrations/` desde antes de esta sesión (verificado con `git status` por archivo, todas limpias). El bundle simplemente estaba desactualizado respecto a esas migraciones ya existentes, y 135–137 (las 3 de Vault) son el único contenido genuinamente nuevo. No hay forma de separar esto línea por línea sin reescribir el bundle a mano — y hacerlo manualmente introduciría más riesgo que incluir el archivo regenerado completo. Recomiendo incluirlo tal cual en el commit de Vault, ya que no introduce ninguna migración nueva no-Vault (121–134 ya existen como archivos individuales) y deja el bundle consistente con el estado real de `backend/migrations/`.

**Frontend web:**
- Todo `frontend/web/src/app/vault/**` (incluye el rename detectado por Git: `vault/page.tsx` → `vault/guardados/page.tsx`, más un nuevo `vault/page.tsx` que ahora sirve como Overview, y los subárboles `connections/`, `decisions/`, `research/`, `timeline/` con sus tests).
- `frontend/web/src/components/vault/VaultClaimsList.tsx` (+test), `VaultEventConnections.tsx` (+test), `VaultRelatedPanel.tsx` (modificado, +test nuevo).
- `frontend/web/src/components/ui/EmptyState.tsx`, `ErrorState.tsx`, `UnavailableState.tsx`, `VaultStatusStates.test.tsx` (todos nuevos).
- `frontend/web/src/components/ui/index.ts` (modificado — exporta los 3 anteriores; confirmé por diff que no toca nada ajeno a Vault).
- `frontend/web/src/components/AppSidebar.tsx` (modificado — confirmé por diff completo que el 100% del cambio es la entrada de navegación de Vault).
- `frontend/web/src/hooks/useCursorPage.ts` (+test) — confirmé por `grep` que sus únicos consumidores son `vault/decisions/page.tsx` y `vault/timeline/page.tsx`.
- `frontend/web/src/i18n/locales/en.json`, `es.json` (modificados — confirmé por diff que el 100% del contenido agregado son strings de Vault).
- `frontend/web/src/lib/api.ts` (modificado — confirmé por diff que las 21 interfaces/tipos y la única constante exportada agregados son todos `Vault*`/`vaultApi`).
- `frontend/web/src/lib/vaultApi.test.ts` (nuevo).

**Documentación (todos nuevos, 20 reportes + 1 diagnóstico):**
Todo `docs/NUVOS_VAULT_*.md` existente hoy, incluyendo este mismo informe una vez agregado, y `docs/NUVOS_VAULT_REDESIGN_DIAGNOSTIC.md`.

**Evidencia visual (nueva, 2.1 MB, 24 archivos):**
`docs/screenshots/vault_d3_timeline/`, `vault_d4_research_decisions/`, `vault_d5_final/`.

### 1.2 Archivos ajenos a Vault (deben permanecer intactos, NO tocar)

Confirmé, revisando diffs completos o contenido de cada uno, que ninguno de los siguientes pertenece a Vault:

**Backend (Radar / diagnóstico financiero / recuperación selectiva, trabajo ya en curso antes y durante esta sesión):**
`portfolio_exposure.py`, `screener.py`, `company_diagnostic_service.py`, `company_valuation_service.py`, `valuation/financial_engine.py`, y los tests `test_build_company_diagnostic_skip_comparables.py`, `test_company_diagnostic_reordering.py`, `test_etf_route.py`, `test_insufficient_data_diagnostic_latency_fix.py`, `test_repair_operating_cash_flow_mislabel.py`, `test_roe_peer_coverage_fix.py`, `test_selective_recovery_endpoint_integration.py`, `test_selective_recovery_fields_only.py`.

**Frontend mobile (Radar — catálogo, editorial, clasificación de instrumentos):** la totalidad de `frontend/mobile/app/subvaluadas/**`, los componentes `StockAnalysts.tsx`, `StockDetailScreen.tsx`, `CompanyDiagnosticBacktestPanel.tsx`, `LegacyDiagnosticScreen.tsx`, `RadarCatalogScreen.tsx`, `RadarJourneyNav.tsx`, `RadarPhaseScreen.tsx`, `ResumenContent.tsx`, y ~25 archivos en `frontend/mobile/src/lib/radar*`/`shareClassInfo*`/`isAlphabetIssuer*`/`mapQualitativeContentToEditorial*`/`resolveRadarInstrument*`/`qualitativeContentPath*`, más `etfFormat.test.ts` y `play-store-listing.md`.

**Frontend web (Radar / diagnóstico, no-Vault):** `frontend/web/audit-e2e/**` (specs y resultados de un audit e2e de Radar), `DegradedTickerCard.tsx` + su test nuevo (confirmé por diff completo: 100% trabajo de "selective recovery UI", fechado 2026-12-09, sin una sola importación ni mención de Vault), `frontend/web/src/i18n/roicLabel.test.ts` (copy de ROIC, no relacionado), `frontend/web/src/app/etf/[ticker]/page.test.tsx`.

**Documentación y config no-Vault:** `docs/etf-holdings-provider-research.md`, `supabase/config.toml` (habilita el "managed local stack" experimental de Supabase CLI — tooling de desarrollo local, funcionalmente independiente de Vault; no se incluye en el commit de Vault).

### 1.3 Archivos anómalos — no son trabajo real, no deben commitearse

- **`Docker`** (en la raíz del repo, sin extensión): es un archivo binario alias/bookmark de macOS Finder (un enlace a un volumen montado llamado "Docker"), no un archivo de proyecto. Casi seguro llegó ahí por un arrastre accidental desde Finder. **No es de Vault ni de ningún feature — recomiendo eliminarlo**, pero no lo borré yo mismo porque esta fase es de auditoría únicamente, no de modificación.
- **`backend/app/main.py`** (nótese la ruta: `app/main.py`, distinto del real `backend/main.py`): archivo vacío (0 bytes, 0 líneas), no rastreado. Es casi con certeza un archivo creado por error en una ruta equivocada durante esta sesión (posiblemente un `Write`/`touch` apuntado a la ruta incorrecta en algún momento). **No forma parte de Vault y no debe commitearse.**

Ninguno de los dos aparece referenciado por ningún import, ruta de build, o configuración — confirmé que `backend/main.py` (el real) es el único `main.py` que `Procfile`/`gunicorn` usan.

### 1.4 Verificación de secretos y archivos temporales

Grepeé los archivos nuevos de Vault (`vault_*.py`, `vault.py`, migraciones 135–137) buscando patrones de claves/API keys/contraseñas — las únicas coincidencias son menciones en comentarios al nombre del rol de Postgres `service_role` (no un valor de clave real). No encontré ningún `.env`, credencial, token, ni archivo de configuración local entre los archivos de Vault. `docs/screenshots/` son capturas de pantalla de la UI (PNG), no contienen datos de producción reales más allá de lo que ya se ve en una sesión de QA normal.

### 1.5 Dependencias entre backend, frontend, migraciones y tests

- El frontend de Vault (`frontend/web/src/app/vault/**`) depende en tiempo de ejecución de los endpoints de `backend/app/api/routes/vault.py` — ambos deben desplegarse juntos (mismo servicio `web`).
- `vault_reconciliation_service.py` y `job_vault_reconcile` (en `worker.py`) dependen de las migraciones 135 y 137 ya existir en producción — **ya verificadas como aplicadas en D.7.0/D.7.1** (y la migración 133 aplicada por vos mismo). No se requiere ninguna migración nueva para desplegar este trabajo.
- `decisions.py`/`library.py`/`profile_financial.py` (captura directa) y `vault_reconciliation_service.py` dependen ambos de `vault_events_service.py` — orden interno de import, no de despliegue (todo vive en el mismo proceso `web`/`worker` respectivamente).
- Ningún archivo de Vault depende de ningún archivo de la lista "ajena a Vault" (§1.2) — confirmado por los `grep` de consumidores corridos en esta auditoría (p. ej. `EmptyState`/`ErrorState`/`UnavailableState` tienen implementaciones homónimas pero no relacionadas en `monthly-report/screens.tsx` y `wrapped/screens.tsx`, que no se tocan).

---

## 2. Estrategia de integración

Propongo **5 commits**, en este orden, cada uno cohesivo y verificable por separado:

### Commit 1 — "feat(vault): backend foundation — events, overview, research, connections (Fase A–D.5)"
Backend únicamente:
`vault_events_service.py`, `vault_overview_service.py`, `vault_research_service.py`, `vault_connections_service.py`, `vault_links_service.py` (mod), `thesis_engine.py` (mod), `vault.py` (rutas), `main.py` (mod, registro de router), migraciones `135`, `136`.
Tests: `test_vault_events_service.py`, `test_vault_events_service_pagination.py`, `test_vault_overview_service.py`, `test_vault_research_service.py`, `test_vault_connections_service.py`, `test_vault_decisions_pagination.py`, `test_vault_http_routes.py`, `test_vault_routes.py`, `test_vault_links_contextual_retrieval_leak.py` (mod), `test_research_thesis_engine.py` (mod).
Docs: `FASE_A_*` (3), `FASE_C_BACKEND_API_COMPLETION_REPORT.md`, `FASE_C1_API_INTEGRITY_VALIDATION_REPORT.md`, `NUVOS_VAULT_REDESIGN_DIAGNOSTIC.md`.

### Commit 2 — "feat(vault): frontend — Overview, Timeline, Research, Decisions, Guardados, Connections (D.1–D.6)"
Todo `frontend/web/src/app/vault/**`, `components/vault/**`, `components/ui/{EmptyState,ErrorState,UnavailableState,VaultStatusStates.test}.tsx`, `components/ui/index.ts` (mod), `AppSidebar.tsx` (mod), `hooks/useCursorPage.*`, `i18n/locales/{en,es}.json` (mod), `lib/api.ts` (mod), `lib/vaultApi.test.ts`.
Docs: `FASE_D1` a `FASE_D6` (6), `docs/screenshots/vault_d3_timeline/`, `vault_d4_research_decisions/`, `vault_d5_final/`.

*(Separo 1 y 2 porque son dos superficies distintas con su propio ciclo de test — backend con pytest, frontend con vitest/tsc — y porque el commit 2 depende lógicamente de que el 1 ya exista; si algo necesitara revertirse, revertir solo el frontend o solo el backend es más seguro que revertir ambos a la vez.)*

### Commit 3 — "docs(vault): D.7.0–D.7.1 production verification audits"
Solo documentación, sin código (ninguna de estas dos fases modificó código — fueron auditorías de solo lectura, y la migración 133 ya fue aplicada/commiteada por vos en otro momento):
`NUVOS_VAULT_D7_0_PRODUCTION_DATABASE_VERIFICATION.md`, `NUVOS_VAULT_D7_1_MIGRATION_133_AUDIT.md`.

### Commit 4 — "feat(vault): event reliability + scheduled reconciliation (D.7.2–D.7.2-III)"
Backend:
`vault_reconciliation_service.py` (nuevo, ver nota 1.1.a), `decisions.py` (mod), `library.py` (mod), `profile_financial.py` (mod), `worker.py` (mod), migración `137`, `backend/scripts/dev_migration_bundle.sql` (mod, ver nota 1.1.b).
Tests: `test_vault_reconciliation_service.py`, `test_vault_events_capture.py`, `test_worker_vault_reconcile.py`.
Docs: `FASE_B_EVENT_INTELLIGENCE_COMPLETION_REPORT.md`, `FASE_B_VALIDACION_FINAL.md`, `FASE_B1_RECONCILIATION_RELIABILITY_REPORT.md`, `D7_2_EVENT_RELIABILITY_DESIGN.md`, `D7_2_I_IMPLEMENTATION_REPORT.md`, `D7_2_II_IMPLEMENTATION_REPORT.md`, `D7_2_III_IMPLEMENTATION_REPORT.md`.

### Commit 5 — "docs(vault): D.7.2-IV readiness audit + D.7.3 git integration prep"
Solo documentación:
`D7_2_IV_PRODUCTION_READINESS_REPORT.md`, `D7_3_GIT_INTEGRATION_REPORT.md` (este mismo archivo).

**Nada ajeno a Vault entra en ninguno de estos 5 commits** — todo lo listado en §1.2 y §1.3 queda explícitamente fuera.

---

## 3. Validación

### 3.1 Suite de tests backend (filtrada a todo lo tocado por Vault)

Corrí (entorno local aislado, `SUPABASE_URL`/`SUPABASE_SERVICE_KEY` dummy solo como variables de proceso, nunca escritas a archivo — el mismo mecanismo ya usado y documentado en D.7.2-I/II):
```
pytest tests/ -q -k "vault or thesis_engine or profile_financial or financial_goal or worker" --timeout=20 --timeout-method=signal
```
**Resultado: 197 passed, 2 failed.** Los 2 fallos (`test_worker_market_close_retry.py::test_retry_recovers_from_a_transient_blip_...`, `::test_still_no_data_after_retry_skips_the_push_entirely`) son los mismos 2 fallos pre-existentes y no relacionados ya identificados y verificados en D.7.2-III (lógica de reintento dependiente de tiempo real, sin relación con Vault) — **cero fallos nuevos, cero regresiones**.

### 3.2 TypeScript (frontend web)

```
npx tsc --noEmit -p tsconfig.json
```
**Resultado: sin errores.** El árbol completo del proyecto (Vault incluido) tipa correctamente.

### 3.3 Tests frontend — Vault

```
npx vitest run src/app/vault src/components/vault src/lib/vaultApi.test.ts src/hooks/useCursorPage.test.ts src/components/ui/VaultStatusStates.test.tsx
```
**Resultado: 13 archivos, 99 tests, 99 passed.**

### 3.4 Regresión en archivos compartidos (i18n, ETF)

```
npx vitest run src/app/i18n src/i18n src/app/etf
```
**Resultado: 3 archivos, 21 tests, 21 passed** — confirma que agregar las claves de Vault a `en.json`/`es.json` no rompió ningún test existente de i18n ni de ETF (que también lee esos locales).

### 3.5 Migraciones ya aplicadas — verificación de no-modificación

```
git status --porcelain backend/migrations/133_vault_links.sql backend/migrations/134_llm_usage_retrieval_meta.sql
```
**Sin salida** — ambas están limpias/commiteadas, confirmando que ninguna migración ya aplicada a producción fue modificada accidentalmente en esta sesión. Las únicas migraciones nuevas (135, 136, 137) ya fueron verificadas campo a campo contra el esquema real de producción en D.7.0/D.7.1 y no han sido tocadas desde entonces.

---

## 4. Preparación del release

### 4.1 Lista exacta de archivos a incluir

Ver la tabla completa de §1.1 — resumen por tipo: 13 archivos backend de app (nuevos+modificados), 3 migraciones nuevas, 13 archivos de test backend, 1 archivo de tooling (`dev_migration_bundle.sql`), ~35 archivos frontend (páginas, componentes, hooks, i18n, api.ts, tests), 22 documentos, 24 capturas de pantalla.

### 4.2 Lista de archivos a excluir (no tocar en esta integración)

Ver §1.2 (trabajo ajeno a Vault, ~70 archivos de Radar/diagnóstico en backend, mobile y web) y §1.3 (`Docker`, `backend/app/main.py` — ambos recomendados para limpieza manual fuera de esta integración, no como parte del commit de Vault).

### 4.3 Orden recomendado de commits

El orden de §2 (1 → 2 → 3 → 4 → 5) — backend foundation, luego frontend, luego los dos audits de solo-documentación intercalados en su lugar cronológico real, luego reconciliación programada, luego el audit final. Cada commit es individualmente revertible sin romper los anteriores (2 depende de 1 pero no al revés; 4 depende de 1 pero no de 2 o 3).

### 4.4 Servicios que necesitarían redeploy

- **`web`** (Gunicorn/FastAPI): commits 1, 2 y 4 tocan rutas/servicios que corren ahí (`vault.py`, `decisions.py`, `library.py`, `profile_financial.py`, `main.py`).
- **`worker`** (`python worker.py`): commit 4 agrega `job_vault_reconcile` — **este proceso también necesita redeploy**, no solo `web`. Ya documentado en D.7.2-IV: ese despliegue sigue condicionado a confirmar el conteo de réplicas de Railway para `worker` antes de considerarlo "sin condiciones".
- Ningún commit requiere ejecutar una migración nueva contra producción — las 3 migraciones de Vault (135–137) ya están aplicadas y verificadas.

### 4.5 Riesgos y procedimiento de rollback

- **Riesgo principal, ya identificado en D.7.2-IV**: nada de esto puede desplegarse sin antes hacer push — este informe no cambia esa condición, solo la documenta con el detalle de commits necesario para ejecutarla cuando se autorice.
- **Riesgo de mezcla accidental**: dado el volumen de trabajo ajeno a Vault actualmente sin commitear en el mismo árbol de trabajo, un `git add -A`/`git add .` descuidado mezclaría ~70 archivos de Radar con el commit de Vault. La mitigación es commitear únicamente con rutas explícitas (`git add <archivo> <archivo> ...`), nunca con un comodín amplio, seleccionando exactamente los paths de §1.1/§2.
- **Rollback por commit**: al ser 5 commits atómicos y ordenados por dependencia, revertir el trabajo de Vault es revertir commits 5→1 en orden inverso (o solo los que correspondan si el problema está en una fase específica — p. ej., revertir solo el commit 4 deja intactas la Timeline/Overview/Research/Connections del commit 2, aunque Decisions/Guardados perderían su captura directa y volverían a depender solo de la reconciliación, que sigue funcionando).
- Igual que concluyó D.7.2-IV: el rollback más simple y de menor riesgo para el job programado específicamente es revertir solo la línea de registro en `worker.py`, no todo el commit 4.

### 4.6 Checklist final previo a integración

- [ ] Confirmar que no hay cambios adicionales sin revisar en los ~70 archivos ajenos a Vault que deben permanecer excluidos (es decir, que nadie los toque durante la preparación del commit).
- [ ] Decidir, con autorización explícita, si se eliminan `Docker` y `backend/app/main.py` antes o por separado de este release (no son parte de Vault y no deberían commitearse de todas formas).
- [ ] Re-confirmar con Diego el conteo de réplicas de Railway para `worker` (condición pendiente de D.7.2-IV, no resuelta por esta fase).
- [ ] Autorización explícita para cada uno de los 5 commits (o para el conjunto).
- [ ] Autorización explícita, por separado, para el push y para el redeploy de `web` y `worker`.

---

**Me detengo aquí, como fue instruido. Esta fase es exclusivamente de auditoría y preparación — no se modificó código de producto, no se hicieron commits, no se hizo push, no se desplegó nada, y no se inicia D.7.2-V. Quedo a la espera de tu autorización antes de ejecutar cualquiera de los 5 commits propuestos.**
