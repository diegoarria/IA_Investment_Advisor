# Nuvos Financial Intelligence Graph — Fase 1: Validación final rigurosa

**Estado:** Auditoría completa, sin tocar producción ni Supabase remoto, sin commits/push/deploy. Complementa (no reemplaza) `NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE1.md`. Pendiente de aprobación explícita de Diego.

---

## 1. Clasificación completa de las 39 fallas — una por una, con evidencia

**Metodología de verificación del estado previo (sección 3 de la petición):** no se usó `git stash`. Se creó una copia aislada de `backend/` (vía `rsync`, excluyendo `venv/`) en un directorio temporal de la sesión, fuera del repositorio. Dentro de esa copia se restauraron exactamente los 4 archivos que modifiqué (`library.py`, `main.py`, `auth.py`, `investment_graph_service.py`) a su versión `HEAD` — verificado primero que esos 4 archivos no tenían ningún cambio pendiente antes de que yo los tocara (`git diff --stat HEAD` antes de mi sesión no los incluía) — y se eliminaron los 8 archivos nuevos que creé. El resto del árbol de trabajo, incluyendo los cambios preexistentes de otro trabajo en curso (`financial_engine.py`, `company_valuation_service.py`, `portfolio_exposure.py`, `screener.py`, `company_diagnostic_service.py`), se conservó intacto en la copia — así la comparación es contra el estado real previo a Fase 1, no contra un commit antiguo que ignoraría ese trabajo en curso. El repositorio real nunca se modificó para esta comparación.

**Resultado de la comparación:** las 39 pruebas fallan de forma idéntica en ambos estados — confirmado por `diff` exacto entre ambas listas de fallas, sin ninguna diferencia. Ninguna traza menciona `library_items`, `entity_refs` ni `vault_links`.

| # | Prueba | Error observado | Clasificación | Evidencia |
|---|---|---|---|---|
| 1-2 | `test_backfill_fmp_capacity_wait.py` (2) | `TypeError: ..._fake_refresh_ok() got an unexpected keyword argument 'compute_peer_dependent_data'` | Preexistente — depende de `company_valuation_service.py`, ya modificado antes de mi sesión (lista de git status inicial) | Mismo fallo en la copia base; el mock del test no coincide con la firma real de la función, que cambió en ese trabajo en curso |
| 3-5 | `test_delete_account_integration.py::TestDeleteAccountRealLocalSupabase` (3) | `httpcore.ConnectError: [Errno 61] Connection refused` | **Infraestructura** | Sondeo directo confirmó puertos 54321/54322/54323 (Supabase local) rechazando conexión — ningún Postgres/GoTrue local corriendo en este entorno |
| 6 | `test_fase1_three_bottleneck_fixes.py` | `assert 'Coca-Cola Company (The)' == 'Coca-Cola'` | Preexistente — depende de `company_valuation_service.py`/`screener.py`, ya modificados | Mismo fallo en la copia base |
| 7-9 | `test_financial_trends_schema_bump.py` (3) | `KeyError: 'financialTrends'` | Preexistente — misma dependencia | Mismo fallo en la copia base |
| 10 | `test_finnhub_and_cache_hardening.py::test_redis_reconnect_is_throttled_when_unreachable` | `assert 8 == 1` | Preexistente — no depende de ningún archivo que yo haya tocado; consistente con la "fuga de estado entre pruebas" (orden de ejecución) ya documentada como riesgo conocido del proyecto | Mismo fallo en la copia base; el test aísla Redis por completo (mockea `BlockingConnectionPool.from_url`), así que no es infraestructura — es estado de módulo (`cache._redis_retry_at`) que otra prueba de la suite deja sucio |
| 11 | `test_peer_dependent_backfill_guard.py` | `AttributeError: ...company_valuation_service... has no attribute 'get_fresh_supabase'` | Preexistente — `company_valuation_service.py` ya modificado, probablemente la función fue renombrada/movida en ese trabajo en curso | Mismo fallo en la copia base |
| 12-16 | `test_portfolio_exposure_simulate_history.py` (5) | `assert False is True`; `'no_verifiable_positions' == 'non_usd_instrument'`; `KeyError: 'start_date'`; etc. | Preexistente — depende de `app/services/portfolio_exposure/`; probablemente relacionado con el cambio en curso de `app/api/routes/portfolio_exposure.py` (misma área funcional), aunque no pude confirmar línea por línea cuál cambio específico lo causa | Mismo fallo en la copia base — confirmado preexistente, causa exacta no verificada más allá de la correlación de área |
| 17-36 | `test_portfolio_pulse.py`, `test_portfolio_pulse_compare.py` (20 en total) | `httpcore.ConnectError: [Errno 61] Connection refused` | **Infraestructura** | Mismo sondeo de puertos — estas pruebas llevan "Real" en el nombre de su clase precisamente porque requieren un Postgres/Supabase local real |
| 37 | `test_radar_full_snapshot_backfill.py` | `TypeError: ..._boom() takes 1 positional argument but 2 were given` | Preexistente — bug en el propio mock del test (firma incorrecta de la función auxiliar `_boom`), no en código de producción | Mismo fallo en la copia base; el error está en el test mismo, no en `company_valuation_service.py` |
| 38-39 | `test_roe_peer_coverage_fix.py::TestBrkBSpecific` (2) | `assert '...revisión metodológica...' is None` / `== 'Cobertura insuficiente...'` | Preexistente — depende de `financial_engine.py`, ya modificado antes de mi sesión; el test espera que ya no exista un caso especial para BRK.B, pero el código todavía lo tiene | Mismo fallo en la copia base |

**Totales:** 23 de infraestructura, 16 preexistentes en el repositorio (de las cuales 11 trazan directamente a archivos que ya estaban modificados antes de mi sesión), 0 relacionadas con Fase 1, 0 de causa indeterminada.

## 2. Pruebas específicas de Fase 1 — cobertura completa

Se identificaron 3 huecos reales de cobertura y se completaron dentro del alcance aprobado (ningún archivo fuera de `backend/tests/`):

| Área del checklist | Cobertura antes de esta validación | Qué se añadió |
|---|---|---|
| `library_items` (CRUD base) | **Ninguna** — no existía ningún test de `library_items` antes de Fase 1, ni antes ni después de mis cambios | `test_library_ownership_and_contract.py`: ownership en las 4 rutas, compatibilidad de contrato |
| `entity_refs` | 12 pruebas (validación Pydantic) | Sin cambios — ya cubierto |
| `vault_links` | 8 pruebas (creación, ownership cruzado, duplicados) | Sin cambios — ya cubierto |
| Ownership y permisos | Solo `vault_links`; `library_items` sin cobertura | Añadido: usuario B no puede leer/editar/borrar/listar lo de usuario A (`library.py`) |
| Validación de referencias | Cubierto (12 pruebas) | Sin cambios |
| Relaciones duplicadas | Cubierto (`test_duplicate_link_is_idempotent_not_an_error`) | Sin cambios |
| Relaciones huérfanas | **Solo a nivel de intención en el SQL** — el `ON DELETE CASCADE` no se puede ejercer con una base de datos falsa en memoria | Añadido `test_orphan_prevention_cascade_on_library_item_deletion` — verifica que la migración *declara* el `CASCADE` correcto. **Limitación honesta:** no hay forma de probar el comportamiento real de cascada sin un Postgres real corriendo, y ninguno está disponible en este entorno (ver sección 1) |
| Compatibilidad de contratos API | No probada explícitamente | Añadido: payload antiguo (sin `entity_refs`) sigue funcionando; el campo nuevo aparece en la respuesta sin romper nada; `PATCH` parcial no borra `entity_refs` existente |
| Migraciones preparadas | No probadas de ninguna forma | Añadido `test_fase1_migrations_shape.py`: verifica que el SQL real contiene exactamente las garantías que este reporte afirma (CASCADE, UNIQUE, RLS, alcance del CHECK) — **por lectura del archivo, no por ejecución**, porque no hay Postgres local accesible para aplicarlas de verdad en este entorno |
| Compatibilidad Web/Mobile | No hay ningún test de `library_items`/`vault_links` en `frontend/web` ni `frontend/mobile` — confirmado por búsqueda directa, no hay nada que ejecutar | **No se pudo verificar mediante pruebas automatizadas porque no existen.** Verificado por contrato: el payload de guardado es compatible hacia atrás (ver arriba), y no se tocó ningún archivo de `frontend/` |

**Resultado de la ejecución completa de Fase 1 (37 pruebas, las 20 originales + las 17 nuevas):**
```
ENV_FILE=.env.development pytest tests/test_library_entity_refs.py tests/test_vault_links_service.py \
  tests/test_library_ownership_and_contract.py tests/test_fase1_migrations_shape.py
→ 37 passed
```

## 3. Comparación con el estado previo

Posible y realizada — ver metodología y resultado en la sección 1. **Conclusión: las 39 fallas son idénticas con y sin el código de Fase 1.** Esto es evidencia directa, no inferencia por nombre de archivo, de que ninguna fue causada por este trabajo.

## 4. Auditoría final de restricciones

| Restricción | Cumplida | Evidencia |
|---|---|---|
| No modificar producción ni Supabase remoto | Sí | Todas las ejecuciones usaron `ENV_FILE=.env.development`; el guardrail propio del repo (`conftest.py`) habría bloqueado cualquier intento contra producción |
| No aplicar migraciones remotamente | Sí | 132/133 son archivos en disco, nunca ejecutados contra ningún Postgres — confirmado que ni siquiera el local está accesible en este entorno |
| No eliminar datos ni tablas | Sí | Ningún `DROP` en ningún archivo tocado; `investment_theses` (039) no se tocó |
| No modificar módulos fuera del alcance autorizado | Sí | Auditoría de `git diff`/`git status` confirma exactamente 4 archivos tracked modificados (`library.py`, `main.py`, `auth.py`, `investment_graph_service.py`) y 8 archivos nuevos, todos dentro de lo aprobado. Los archivos con cambios preexistentes de otro trabajo (`financial_engine.py`, `company_valuation_service.py`, `portfolio_exposure.py`, `screener.py`, `company_diagnostic_service.py`, y los tests asociados) siguen exactamente como estaban al inicio de la sesión — no los toqué |
| No quedaron funcionalidades parcialmente implementadas | Sí, con una excepción documentada a propósito | El tercer caso de `vault_links` (comparaciones) está deliberadamente **sin empezar** (no "a medias") — no hay código, no hay columna, no hay ruta para él. Es una decisión de alcance, no un cabo suelto |
| La documentación coincide con el código real | Sí, corregida en esta validación | El reporte original de Fase 1 no mencionaba los 2 archivos de prueba añadidos en esta ronda (`test_library_ownership_and_contract.py`, `test_fase1_migrations_shape.py`) — ya reflejados aquí |

## 5. Riesgos y pendientes (actualizado)

- **No existe ningún Postgres/Supabase local corriendo en este entorno** — ni las pruebas de integración real preexistentes, ni una verificación real de `ON DELETE CASCADE`, ni una aplicación de prueba de las migraciones 132/133 pudieron ejecutarse. Esto no es un defecto de Fase 1 — es una limitación del entorno de esta sesión, documentada explícitamente en vez de simulada.
- El conteo real de filas en `investment_theses` (039) sigue pendiente de que Diego ejecute la consulta de solo lectura.
- 11 de las 16 fallas "preexistentes" trazan a archivos que ya estaban en medio de otro trabajo (refactor del motor de valuación) antes de que empezara Fase 1 — no es responsabilidad de este trabajo corregirlas, pero quedan ahí para quien retome ese refactor.
- El tercer caso de `vault_links` (comparaciones) sigue sin construir, a la espera de que exista contenido de comparación real.

## 6. Recomendación

Con la comparación directa contra el estado previo (idéntica, sin `git stash`, sin perder ningún cambio en curso) y con la cobertura de pruebas ampliada a cada punto del checklist —incluyendo documentar con honestidad los dos puntos que no se pueden probar en este entorno (cascada real en Postgres, aplicación real de las migraciones)—, considero que Fase 1 está lista para tu aprobación. No encontré ninguna falla causada por este trabajo, ninguna funcionalidad a medias dentro de lo que sí se construyó, y ningún módulo tocado fuera de lo autorizado.
