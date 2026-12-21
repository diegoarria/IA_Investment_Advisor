# Nuvos Financial Intelligence Graph / MOAT — Estado Final

**Decisión de cierre (2026-12-20): el proyecto queda formalmente cerrado en la Fase 4D. La Fase 5 (diseño estratégico del MOAT) y todas sus propuestas, incluida la Fase 5.1 (activación de Contextual Retrieval) y su investigación de infraestructura (Fase 5.1A–5.1C), no forman parte del alcance actual ni de ningún roadmap vigente.**

Este documento es el registro de cierre. No se implementó ninguna funcionalidad nueva al producirlo, no se corrigió `vault_links`, no se aplicó ninguna migración, no se inició Supabase Local, no se usó Docker, no se creó ningún proyecto Supabase Cloud, no se conectó el backend, no se activó Contextual Retrieval, no se tocó producción, no se borró ni revirtió nada, y no hubo commits/push/deploy.

---

## 1. Objetivo original del MOAT

Construir el "Nuvos Financial Intelligence Graph": una capa de memoria e inteligencia conectada sobre la actividad financiera del usuario (tesis de inversión, portafolio, journal/weekly ritual, conversaciones con Arthur) que permitiera a Arthur razonar con contexto histórico real del usuario — qué pensó, qué hizo, qué cambió — en lugar de responder sin memoria entre conversaciones. El objetivo de negocio era un foso defensivo (moat) basado en datos propios del usuario que un competidor no podría replicar sin ese historial.

## 2. Arquitectura y funcionalidades entregadas

- **Fase 1–2**: cimientos del grafo — esquema de tesis de inversión, vínculos entre notas/documentos del usuario (`vault_links`, migración 133), referencias de entidades en la biblioteca (`library_entity_refs`, migración 132).
- **Fase 2D y cierre de Fase 2**: consolidación de las piezas anteriores en un flujo coherente.
- **Fase 3 (Thesis vs. Reality)** y **Fase 3C**: comparación entre lo que el usuario pensó (su tesis registrada) y lo que realmente ocurrió con el activo.
- **Fase 4A**: diseño del motor de recuperación contextual.
- **Fase 4B**: Contextual Retrieval Engine construido de forma aislada (`contextual_retrieval_service.py`) — reúne tesis, vínculos de Vault, metadata de uso (migración 134) para construir contexto relevante por turno de conversación.
- **Fase 4C**: integración de ese motor en el pipeline de contexto de Arthur ("Arthur Contextual Intelligence").
- **Fase 4D**: evaluación de calidad del motor integrado. Se encontró y corrigió un bug de producción real (`_false_transaction_claim` generaba falsos positivos de "transacción registrada" bajo negación — corregido con regex de éxito/ancla de contexto + verificación de negación, 5 casos obligatorios cubiertos, 39 pruebas de regresión pasando). **Fase 4D se cerró formalmente** con ese hallazgo documentado y corregido, dejando constancia explícita de limitaciones metodológicas no resueltas (ver §5).

Todo lo anterior está implementado, probado (con las limitaciones de §5) y presente en el repositorio tal como quedó. Ninguna de estas piezas se revirtió nunca.

## 3. Fases completadas y aprobadas

| Fase | Estado | Evidencia |
|---|---|---|
| Fase 1–2 (cimientos del grafo) | Completada y aprobada | Migraciones 132/133, servicios base |
| Fase 2D / cierre Fase 2 | Completada y aprobada | — |
| Fase 3 / 3C (Thesis vs. Reality) | Completada y aprobada | `thesis_vs_reality_service.py` |
| Fase 4A (diseño retrieval) | Completada y aprobada | — |
| Fase 4B (Contextual Retrieval Engine, aislado) | Completada y aprobada | `contextual_retrieval_service.py`, migración 134 |
| Fase 4C (integración en Arthur) | Completada y aprobada | Pipeline de contexto de `ai_service.py` |
| **Fase 4D (evaluación de calidad — CIERRE FORMAL DEL PROYECTO)** | **Completada, aprobada y cerrada** | `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE4D.md` — verdict "FASE 4D CERRADA", bug `_false_transaction_claim` corregido, 39/39 pruebas de regresión pasando |

**Ninguna fase posterior a la 4D fue aprobada para implementación.** La Fase 5 llegó únicamente a nivel de propuesta/investigación — ver §6.

## 4. Resultados de validación

- Suite de regresión de `_false_transaction_claim`: 8 pruebas en `test_false_transaction_claim_negation.py`, cubriendo los 5 casos obligatorios de negación — 100% pasando.
- Suite combinada (`test_false_transaction_claim_negation.py` + `test_portfolio_confirm_deterministic.py`): 39 pasando.
- Suite de `vault_links` (`test_vault_links_service.py`): 15/15 pasando, sin modificar.
- Prueba de regresión de seguridad del hallazgo de `vault_links` (ver §5): 2/2 pasando, confirmando el hallazgo y el control.
- Suite combinada `vault_links` + `contextual_retrieval` (4 archivos): 62/62 pasando, cero regresiones.
- Reconfirmación completa de las 5 funciones críticas de la corrección de Fase 4D contra el transcript real del Escenario 5/rep1/OFF (nunca un mock) — comportamiento correcto confirmado.
- 39 fallos preexistentes y no relacionados en la suite completa del backend quedaron documentados como tales (no se investigaron ni corrigieron en esta fase, por estar fuera de alcance).

Todas las validaciones anteriores se ejecutaron contra mocks o la suite de pytest local — **nunca contra una instancia real de Postgres/Supabase con RLS activo**, por la limitación descrita en el punto siguiente.

## 5. Limitaciones conocidas que quedan pendientes (no resueltas, documentadas, sin corregir)

1. **Nunca se validó contra PostgreSQL/Supabase real.** El backend (`app/core/database.py`, `get_supabase()`) siempre se conecta con `SUPABASE_SERVICE_KEY` (service_role), que **bypassa Postgres RLS por completo**. Ninguna política RLS de este proyecto (incluida `vault_links_self`) fue jamás ejercida por ningún camino de código real, ni en desarrollo ni en producción. `SUPABASE_ANON_KEY` existe en la configuración pero no tiene ningún uso en `app/` (confirmado por búsqueda exhaustiva).
2. **Nunca se validó autenticación real (Auth/GoTrue).** Todas las pruebas usan usuarios sintéticos simulados en memoria (dobles de prueba), nunca un sign-up real contra un servicio de Auth real.
3. **`vault_links` tiene una brecha de seguridad estructural conocida, sin corregir.** `create_link()` sí valida correctamente la propiedad de ambos extremos de un vínculo antes de insertarlo (esto corrige una suposición incorrecta hecha —y ya corregida— en un documento intermedio de esta investigación). Sin embargo, **los caminos de lectura** (`_resolve_target()`, y la resolución de ítems dentro de `list_links_for_target()`) **nunca re-verifican la propiedad** — confían ciegamente en que la única inserción válida pasó por `create_link()`. Se escribió y ejecutó una prueba de regresión dedicada (`backend/tests/test_vault_links_contextual_retrieval_leak.py`) que **confirma empíricamente** que, si una fila inválida llegara a existir en `vault_links` por cualquier vía que no sea `create_link()`, el título de una nota privada de un usuario B se filtraría hacia el contexto de Arthur para un usuario A. No existe ningún respaldo a nivel de base de datos (ni trigger, ni CHECK entre tablas, y RLS no aplica de todas formas porque el backend usa service_role). Se propuso una corrección mínima (re-chequeo de propiedad en los caminos de lectura + trigger de Postgres como defensa en profundidad) — **nunca implementada**, por decisión explícita de alcance en cada paso de la investigación.
4. **Contextual Retrieval permanece desactivado para el 100% de los usuarios reales**, y así se queda. Las funciones `is_contextual_retrieval_enabled_for` / `get_contextual_retrieval_status` / `set_contextual_retrieval_flag` (`app/core/feature_flags.py`) existen, están correctamente diseñadas en modo fail-closed, pero nunca se invocan desde ningún otro punto del código. No existe ninguna fila sembrada en `system_settings` que las active, ni ninguna ruta de administración (`/admin/...`) para alternarlas. El motor (Fases 4B/4C) está completamente construido, probado (con las limitaciones de este documento) y evaluado (Fase 4D) — pero inerte.
5. El bundle de migraciones de desarrollo (`backend/scripts/dev_migration_bundle.sql`) fue regenerado durante la investigación de Fase 5.1C para incluir las 138 migraciones vigentes (incluidas 132–134) — es un archivo de conveniencia que concatena los `.sql` de `backend/migrations/`, no se ejecutó contra ninguna base de datos, y permanece como está.
6. Pruebas de "Scenario 10" (sobrecarga de conversación) y de rendimiento bajo carga real nunca se ejecutaron — sólo evaluación funcional y con mocks (heredado de Fase 4D, nunca resuelto después).

## 6. Funcionalidades que permanecen desactivadas o sin implementar

- **Contextual Retrieval**: construido, evaluado, **desactivado** (ver §5.4). Activarlo requeriría, como mínimo, sembrar una fila en `system_settings` y/o construir las rutas de administración correspondientes — ninguna de las dos cosas se hizo.
- **Corrección de la brecha de lectura de `vault_links`**: diseñada (app-layer re-check + trigger de Postgres), **no implementada**.
- **Toda propuesta de la Fase 5** (activación de Contextual Retrieval como subfase 5.1, captura automática de historial de decisiones como 5.2, reconciliación del Perfil Financiero Unificado como 5.3, Behavioral Intelligence v1 como 5.4, extensión de Inteligencia Proactiva como 5.5): **documentadas únicamente como propuesta** en `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE5_PROPOSAL.md`, nunca autorizadas para implementación, y ahora **fuera del alcance vigente** por esta decisión de cierre.
- Toda la investigación de infraestructura de la Fase 5.1C (runtime nativo de Supabase CLI sin Docker, instalación aislada del binario 3.7.0 en `~/.local/nuvos-supabase-cli/`, habilitación de `[experimental.stack]` en `supabase/config.toml`, análisis de stack mínimo de RAM) queda registrada como aprendizaje técnico, **sin ningún efecto sobre producción ni sobre el código de la aplicación**, y sin continuación.

## 7. Decisión de cierre

**El proyecto Nuvos Financial Intelligence Graph / MOAT queda cerrado en la Fase 4D, por decisión explícita del 2026-12-20.** Todo el código, las pruebas, las migraciones (132, 133, 134 y las 135 restantes hasta 138) y la documentación generada durante las Fases 1 a 4D permanecen íntegros en el repositorio, exactamente como quedaron al cerrarse cada fase. No se revirtió ni se eliminó nada. La Fase 5 y cualquier expansión futura del MOAT no tienen fecha ni aprobación; retomarlas en el futuro requeriría una nueva decisión explícita, no derivada de este documento.

---

## Documentos de referencia (histórico completo, conservado sin cambios)

- `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE4D.md` — cierre formal de la Fase 4D.
- `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE5_PROPOSAL.md` — propuesta de Fase 5 (no implementada).
- `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE5_1B_VALIDATION_PLAN.md` — plan de validación 5.1B (no ejecutado contra DB real).
- `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE5_1B_VAULT_LINKS_SECURITY_AUDIT.md` — auditoría de seguridad de `vault_links`, incluyendo la prueba de regresión confirmada.
- `docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE5_1C_INFRASTRUCTURE_OPTIONS.md`, `..._NATIVE_RUNTIME.md`, `..._CLI_BINARY_ALTERNATIVE.md`, `..._MINIMAL_RUNTIME_ANALYSIS.md` — investigación de infraestructura de la Fase 5.1C (sin continuación).
