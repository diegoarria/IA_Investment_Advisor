# Nuvos Vault — Rediseño Total: Diagnóstico y Propuesta

**Estado: SOLO DIAGNÓSTICO. Ningún archivo fue modificado para producir este documento.** Toda la evidencia viene de 4 auditorías de solo lectura (agentes de investigación) sobre el código real del repositorio. Este proyecto es una iniciativa nueva y separada — **no reabre ni amplía el alcance del MOAT cerrado en Fase 4D** (`docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FINAL_STATUS.md`); reutiliza esa infraestructura como cimiento, sin reabrir su decisión de cierre.

---

## 1. Auditoría de la implementación actual

### 1.1 `library_items` (Vault hoy)
- Tabla única para los 6 `item_type` (`analysis, note, thesis, earnings_summary, upload, bookmark`) — **sólo `note` tiene un flujo de escritura real de punta a punta** (mobile); los otros 5 son "espacio de esquema" sin UI de creación dedicada.
- `entity_refs` (migración 132): array JSONB de `{type:"ticker", value}`, máx. 10, validado sólo en la app (Pydantic), sin constraint de BD.
- Búsqueda (`q` param): **no es SQL, ni siquiera `ILIKE`** — trae hasta 500 filas por usuario a Python y hace `substring` en minúsculas sobre título/cuerpo (`library.py:87-89`). Paginación también ocurre en Python después del fetch.
- Sin índice dedicado para `item_type`, `ticker` o `entity_refs`.
- `file_url` es sólo un string opcional en el body — **no existe mecanismo real de subida de archivos** en esta ruta (sí existe Storage real en otras rutas: avatares en `profile.py`, transcripción de voz en `chat.py`, pero `library.py` nunca lo usa).
- Al crear un item, dispara (fire-and-forget, sin bloquear) `investment_graph_service.log_event(..., "vault_item_saved")` por cada ticker referenciado.

### 1.2 `vault_links` (relaciones)
- Relación polimórfica `library_item → thesis_version | goal` (nunca FK-garantizada en el extremo `to_ref`, por diseño — dos tablas destino posibles).
- Ownership verificado **sólo al escribir** (`create_link`): `_owns_library_item` + `_owns_target`. Comprobado correctamente, con pre-chequeo de duplicados en vez de depender del `UNIQUE` constraint.
- **Brecha conocida, ya documentada, no corregida**: las lecturas (`_resolve_target`, `list_links_for_target`) nunca re-verifican propiedad del destino — confían ciegamente en que la única vía de escritura (`create_link`) nunca fue evadida. Esta es la misma brecha de la auditoría de seguridad de la Fase 5.1B; **cualquier extensión nueva de Vault debe heredar la misma disciplina de re-verificación en lectura que ese diseño nunca tuvo, no repetir el patrón.**

### 1.3 El "grafo de eventos" existente (`investment_graph_events`, migración 042)
Tabla ya existente: `user_id, ticker, event_type (TEXT libre), payload (jsonb), parent_event_id, occurred_at`. **No es genérica** — el "entity" siempre es un ticker, nunca un `entity_type`/`entity_id` polimórfico.

**Escritores reales de hoy** (inventario exacto, por grep):
| Acción real del usuario | Dispara evento | Desde |
|---|---|---|
| Agregar a watchlist | `watchlist_add` | `watchlist.py:480` |
| Quitar de watchlist | `watchlist_remove` | `watchlist.py:527` |
| Guardar item en Vault | `vault_item_saved` | `library.py:238` |
| **Ver** una valoración/diagnóstico (Screener/Radar) | `thesis` ⚠️ | `screener.py:4349` |
| Mencionar un ticker en chat con Arthur | `question` | `chat.py:1151` |
| — (nadie escribe esto hoy) | `market_event` | sin escritor confirmado en `backend/app` |

**Hallazgo crítico de nomenclatura**: el evento `"thesis"` en esta tabla **no se dispara al crear/editar una tesis en Research Engine** — se dispara cuando el usuario *ve* un resultado de valoración en el Screener. Guardar/forkear/revisar una tesis real (`research_engine.py` → `thesis_engine.create_thesis_version`) **no registra ningún evento hoy**. Cualquier Timeline de Vault que use este dato tal cual mostraría "creaste una tesis" en momentos que en realidad fueron sólo vistas de valoración — **se debe re-etiquetar en la capa de presentación del nuevo Vault, sin tocar el event_type ya escrito** (para no romper Bitácora/Wrapped/Monthly Report, que ya consumen esta tabla con su semántica actual).

El renderizado de timeline existente (`InvestmentGraphTimeline.tsx`) tiene un `union` de 6 tipos pero **no incluye `vault_item_saved`** — ese evento, aunque se escribe, se muestra hoy con el ícono/estilo por defecto de "question", sin rama dedicada. Un bug de presentación preexistente, no corregido aún.

### 1.4 Sistema separado: `fmg_events` (Investor Progress Engine)
Otra función `log_event` **distinta**, en `fmg_service.py`, escribe a `fmg_events` (hitos/milestones: primera inversión, logros de comportamiento). Fácil de confundir por el nombre con `investment_graph_service.log_event` — son dos sistemas, dos tablas, sin relación entre sí.

### 1.5 `contextual_retrieval_service.py` (Fase 4B/4C)
Confirmado **aún inerte** (no wireado a `chat.py`), construido y evaluado, pero sin efecto en producción (consistente con el cierre en Fase 4D). Ya lee `library_items`, `vault_links`, `investment_graph_events` y los diffs de Thesis vs. Reality — es el único consumidor fuera de la propia UI de Vault.

### 1.6 Inventario por módulo — qué ya está persistido vs. qué no existe

| Módulo | Acción real | Tabla | Veredicto |
|---|---|---|---|
| **Portfolio** | Editar posiciones | `user_portfolio.positions` (blob JSON, last-write-wins) | Sin historial propio |
| **Portfolio (decisiones)** | Compra/venta detectada o logueada | `investment_decisions` | **Ya es un audit trail real, timestamped, listo para indexar** |
| **Watchlist** | Agregar/quitar | `watchlist` (sin historial) + `investment_graph_events` | **Ya logueado** (add/remove) |
| **Radar/Diagnóstico** | Cómputo de valoración | `company_valuations` | Timestamped pero **por ticker, no por usuario** |
| **Radar/Diagnóstico** | Usuario ve un diagnóstico | `investment_graph_events` (mal etiquetado "thesis") | **Ya logueado**, necesita re-etiquetado en presentación |
| **Research Engine** | Crear/editar tesis | `user_investment_theses` (cadena de versiones real, `is_current`) | **Ya es un audit trail real**, no logueado en graph_events |
| **Arthur/Chat** | Cada turno de conversación | `chat_history` (`session_id`, `created_at`) | **Ya persistido turno a turno** — "conversación significativa" no existe como concepto |
| **Academy** | Completar lección | — | **No existe backend para Academy.** Sólo contenido de frontend + un blob genérico de `maturity_score` en `user_profiles`. No se puede capturar sin construir Academy primero (fuera de alcance de este proyecto). |
| **Financial Goals** | Crear/eliminar meta | `user_financial_goals` | Creación con `created_at`; **eliminación es destructiva, sin historial** |
| **Documentos/uploads** | "Subir" un documento | `library_items` (`item_type="upload"`) | **No hay subida real de archivos** — `file_url` es sólo un string opcional, sin integración a Storage en esta ruta |

---

## 2. Arquitectura propuesta

**Principio rector, tomado literalmente del encargo**: *"Vault puede actuar como índice y registro de actividad, manteniendo la fuente original como referencia."* Esto descarta copiar datos; la arquitectura propuesta es una **capa de índice**, no una tabla que duplique lo que ya vive en `user_investment_theses`, `investment_decisions`, `chat_history`, `watchlist`, `user_financial_goals`, `library_items`.

### 2.1 Nueva tabla: `vault_events` (índice genérico, no fuente de verdad)
A diferencia de `investment_graph_events` (ticker-céntrica, consumida ya por Bitácora/Wrapped/Monthly Report — **no se debe modificar su esquema**), `vault_events` es una tabla **nueva**, de propósito general:

```
id              UUID PK
user_id         UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE
event_type      TEXT NOT NULL        -- taxonomía abierta, ver §3
title           TEXT NOT NULL        -- ya resuelto/legible, no requiere join para listar
description     TEXT                -- opcional, breve
source_module   TEXT NOT NULL        -- "portfolio" | "watchlist" | "research_engine" | "vault" | ...
entity_type     TEXT                 -- "thesis_version" | "decision" | "library_item" | "goal" | "diagnostic" | "chat_session" | NULL
entity_id       UUID                 -- id en la tabla ORIGINAL (no se copia su contenido)
ticker          TEXT                 -- para filtrar por empresa, reutiliza la convención ya usada en todo el proyecto
metadata        JSONB NOT NULL DEFAULT '{}'::jsonb
occurred_at     TIMESTAMPTZ NOT NULL
created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
dedup_key       TEXT                 -- ver idempotencia, §5
```

Esto sigue el **mismo molde ya probado 3 veces** en el proyecto (`fmg_events`, `investment_graph_events`, `system_event_log`: `id/user_id/event_type/payload-o-metadata JSONB/occurred_at`), con la única extensión real necesaria (`entity_type`/`entity_id`/`source_module`) — **que no existe hoy en ninguna tabla del proyecto** y es la única pieza genuinamente nueva de la arquitectura.

### 2.2 Por qué una tabla nueva y no extender `investment_graph_events`
Esa tabla ya tiene 4 consumidores en producción (Bitácora en Mi Perfil, Wrapped, Monthly Report, `compute_metrics`) con una semántica ticker-céntrica ya fija. Insertarle `entity_type`/`entity_id` genéricos arriesgaría romper esos 4 consumidores sin necesidad. `vault_events` puede, opcionalmente, **leer** `investment_graph_events` como una de sus fuentes (igual que lee `investment_decisions`, `user_investment_theses`, etc.) sin tocar su esquema.

### 2.3 Patrón de escritura: fire-and-forget, igual al ya establecido
Las 4 escrituras existentes (`library.py`, `chat.py`, `watchlist.py`, `screener.py`) usan `asyncio.create_task(log_event(...))` sin bloquear la operación principal y sin garantía de reintento. Se mantiene el mismo patrón para `vault_events` — es consistente con el requisito "manejo de fallos sin interrumpir las operaciones principales", y evita construir una cola/outbox nueva que el proyecto no tiene en ningún otro lado.

### 2.4 Seguridad: ownership estricto, aplicado en cada lectura
Dado que **todo el backend usa `service_role`** (confirmado de nuevo: `get_supabase()` siempre bypassa RLS), las políticas RLS en `vault_events` servirían sólo como documentación/defensa en profundidad teórica, igual que en `library_items`/`vault_links` hoy. **La única garantía real es `.eq("user_id", user_id)` en cada query de la app** — y, a diferencia de `vault_links`, `vault_events` nunca debe exponer el contenido de `entity_id` sin re-verificar en el momento de la lectura que esa entidad sigue perteneciendo al usuario (la lección directa de la brecha ya documentada en `vault_links`).

---

## 3. Inventario de módulos y eventos que realmente pueden capturarse (Fase 1)

Sólo lo que es honesto capturar hoy, sin inventar actividad:

| Evento propuesto | Fuente | ¿Nuevo código requerido? |
|---|---|---|
| `vault_item_saved` | `library.py` (ya emite a `investment_graph_events`) | No — sólo indexar en `vault_events` |
| `watchlist_company_added` / `_removed` | `watchlist.py` (ya emite) | No — sólo indexar |
| `portfolio_decision_logged` | `investment_decisions` (ya existe, auto + manual) | No — sólo indexar, leer tabla existente |
| `thesis_created` / `thesis_updated` | `research_engine.py` → `thesis_engine.create_thesis_version` | **Sí** — hoy no emite ningún evento; hay que agregar la llamada |
| `thesis_reviewed` | `research_engine.py` `/thesis/review` | **Sí** — mismo caso |
| `company_analyzed` (vista de diagnóstico) | `screener.py` (ya emite como `"thesis"`, mal nombrado) | No — sólo re-etiquetar en la lectura/presentación, sin tocar el evento ya escrito |
| `financial_goal_created` | `profile_financial.py` | **Sí** — hoy no emite nada |
| `document_uploaded` | — | **No implementable con archivos reales** sin construir Storage en `library.py` primero — fuera de alcance de Vault en sí; Fase 1 debe seguir tratando "upload" como lo que es hoy (un `item_type` con URL opcional, nunca presentado como si hubiera un archivo real detrás) |
| `meaningful_arthur_conversation` | `chat_history` | **Riesgo de inventar criterio** — no existe hoy ningún concepto de "significativo"; se propone un heurístico simple y conservador (ver §6), nunca una afirmación de Arthur de que "recuerda" algo que no recuperó realmente |
| `academy_lesson_completed` | — | **No implementable, Academy no existe en el backend.** Excluir de Fase 1 explícitamente — no inventar lecciones ni streaks. |

---

## 4. Esquema de datos propuesto

Además de `vault_events` (§2.1):

### 4.1 `library_items` — extensiones mínimas, aditivas
```sql
ALTER TABLE library_items ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE library_items ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
```
(favoritos y archivado no existen hoy — la "eliminación" actual es destructiva; esto da una ruta no-destructiva sin romper el DELETE existente).

### 4.2 Búsqueda de texto completo — primera en el proyecto
```sql
ALTER TABLE library_items ADD COLUMN IF NOT EXISTS search_vector tsvector
  GENERATED ALWAYS AS (to_tsvector('spanish', coalesce(title,'') || ' ' || coalesce(body,''))) STORED;
CREATE INDEX IF NOT EXISTS idx_library_items_search ON library_items USING GIN (search_vector);
```
Reemplaza el filtro Python actual por una búsqueda real indexada — **no existe ningún `tsvector`/GIN en todo el proyecto hoy**; sería el primero.

### 4.3 `vault_events` — índices
```sql
CREATE INDEX idx_vault_events_user_time ON vault_events (user_id, occurred_at DESC);
CREATE INDEX idx_vault_events_user_ticker ON vault_events (user_id, ticker) WHERE ticker IS NOT NULL;
CREATE UNIQUE INDEX idx_vault_events_dedup ON vault_events (user_id, dedup_key) WHERE dedup_key IS NOT NULL;
```

---

## 5. Estrategia de migraciones (no ejecutadas — propuesta)

1. Migración N: `CREATE TABLE vault_events` + índices + RLS `vault_events_self` (mismo molde que `vault_links_self`) — puramente aditiva.
2. Migración N+1: `library_items` → `is_favorite`, `archived_at`, `search_vector` generado + índice GIN — aditiva, sin downtime (columna generada no bloquea lecturas existentes).
3. **Ninguna migración toca `investment_graph_events`, `user_investment_theses`, `investment_decisions`, `chat_history`, `watchlist`, `user_financial_goals`** — se leen tal cual.
4. Backfill (opcional, Fase 2): un script de una sola vez que recorra `investment_graph_events`/`investment_decisions`/`user_investment_theses` existentes y los indexe retroactivamente en `vault_events`, para que el Timeline no empiece vacío el día del lanzamiento. Requeriría autorización explícita por separado antes de ejecutarse (toca datos existentes, aunque sólo para leer e indexar, nunca para modificar el origen).

---

## 6. Plan de integración backend (propuesta, no implementada)

- Nuevo `backend/app/services/vault_events_service.py`: `log_vault_event(user_id, event_type, title, source_module, entity_type=None, entity_id=None, ticker=None, metadata=None, dedup_key=None)` — mismo patrón fire-and-forget que ya existe.
- 2 llamadas nuevas en `thesis_engine.create_thesis_version` (crear/editar tesis) y 1 en `research_engine.py`'s `/thesis/review`.
- 1 llamada nueva en `profile_financial.py`'s `POST /goals`.
- Re-etiquetado de presentación (no de datos) para el evento `"thesis"` mal nombrado de `screener.py` — un mapeo en la capa de lectura de Vault, nunca en la tabla origen.
- Nuevas rutas `GET /vault/overview`, `GET /vault/timeline` (paginado por cursor en `occurred_at`, con filtros fecha/módulo/ticker/categoría), `GET /vault/research`, `GET /vault/decisions`, `GET /vault/connections` — cada una consultando `vault_events` + un join ligero a la tabla origen sólo para los campos que ya no vienen en `title`/`metadata`.
- `meaningful_arthur_conversation`: heurístico propuesto — una sesión de chat (`session_id`) con ≥3 turnos del usuario Y que mencionó al menos un ticker con una pregunta sustantiva (reutilizando las mismas regexes de intención ya escritas en `contextual_retrieval_service.py`) se indexa una sola vez por sesión, nunca por turno. Esto evita tanto el silencio total como la sobre-captura de cada mensaje trivial.
- Integración con Arthur (§7 del encargo original): sólo **después** de que exista un índice real de Vault — Arthur citaría `vault_events`/`library_items`/`user_investment_theses` de la misma manera que `contextual_retrieval_service.py` ya hace hoy (dormido, pero con el patrón correcto ya construido). Activar esto en producción seguiría requiriendo la misma autorización que activar Contextual Retrieval siempre ha requerido — no se asume aquí.

---

## 7. Plan de rediseño frontend (propuesta, no implementada)

5 áreas pedidas, mapeadas a lo que ya existe vs. lo nuevo:

- **Overview**: nueva página, agrega conteos/accesos rápidos desde `vault_events` + `library_items` + `user_financial_goals`. Nada de esto existe hoy como un dashboard — es 100% nuevo.
- **Timeline**: reemplaza la lista plana actual de `/vault` por una vista cronológica real con filtros de fecha/módulo/empresa/categoría — hoy no existe ningún filtro de fecha ni agrupación temporal.
- **Research**: reutiliza `researchEngineApi` + Radar ya existentes, agregados por `vault_events` donde corresponda.
- **Decisions**: lee `investment_decisions` vía una nueva ruta de sólo lectura — **nunca inventa decisiones**, exactamente como pide el encargo.
- **Connections**: reutiliza `vaultLinksApi` existente (ya construido, Fase 2D) — la UI de relaciones (`VaultLinksSection`) ya resuelve "mostrar relaciones entre tesis/metas"; se extendería para incluir las nuevas entidades (`vault_events`-indexadas) donde sea pertinente, no se reconstruye desde cero.
- Dirección visual (`#16a34a`/`#020c06`, dark mode, tipografía editorial): el sistema de diseño actual de Vault (`page.tsx`) ya usa variables CSS (`--accent-l`, `--bg`, etc.) — el rediseño ajustaría esas variables/tokens, no reescribe la arquitectura de componentes desde cero.
- Mobile: hoy sólo tiene paridad de CRUD de `library_items` (Fase 2C), **sin `vaultLinksApi` ni panel de relaciones** — el rediseño de mobile requeriría construir ambas cosas por primera vez, no sólo portar la UI de web.

---

## 8. Riesgos de seguridad y rendimiento

1. **El mismo patrón de riesgo que `vault_links` ya tiene, ampliado**: si `vault_events.entity_id` se usa para resolver contenido (p. ej. mostrar el texto de una tesis en el Timeline) sin re-verificar `user_id` en cada lectura, se repite exactamente la brecha ya documentada — con más superficie (ahora son 6+ tablas origen en vez de 2). **Mitigación obligatoria**: cada lectura que resuelve `entity_id` debe reconfirmar `.eq("user_id", user_id)` contra la tabla origen, nunca confiar en que la fila de `vault_events` ya fue escrita correctamente.
2. **Rendimiento de la búsqueda actual**: el patrón de "traer 500 filas y filtrar en Python" de `library.py` no debe repetirse para el Timeline — con 6+ tablas origen, un query sin índice sería mucho más lento que el ya-mediocre caso actual de Vault. `vault_events` con sus índices (§4.3) es precisamente la mitigación.
3. **Service_role bypassa RLS siempre** — ya documentado, no es nuevo, pero significa que cualquier policy RLS en `vault_events` es documentación, no protección real; la protección real vive en el código Python de cada ruta.
4. **Idempotencia**: sin `dedup_key`, un reintento de red en cualquier escritura fire-and-forget duplicaría el evento en el Timeline. El proyecto ya tiene 2 patrones reutilizables (hash determinístico tipo `sha1`/`md5` en `macro_economic_events`/`company_timeline_events`, o índice único parcial tipo `portfolio_pulse_snapshots`) — se reutiliza uno de estos, no se inventa un tercero.
5. **Crecimiento de almacenamiento**: ningún evento existente en el proyecto tiene retención (todos son permanentes por diseño, incluido `fmg_events`/`investment_graph_events`). `vault_events` heredaría esa misma postura de "memoria permanente" salvo que se decida lo contrario — si se requiere límite, el único precedente reusable es `job_cleanup_analytics` (borrado por antigüedad), pero construir esa lógica para memoria del usuario contradice el objetivo del producto ("memoria financiera permanente"); **se recomienda no aplicar retención/borrado automático a `vault_events`**, dejando el crecimiento acotado naturalmente por el volumen real de acciones de cada usuario.
6. **No hay triggers ni Realtime configurado en todo el proyecto** — un Timeline "vivo" (actualización en tiempo real sin recargar) no es gratis; se recomienda polling simple al estilo ya usado en el resto de la app, no construir infraestructura de Realtime nueva sólo para esto.

---

## 9. Plan de pruebas (propuesta)

- Pruebas unitarias de `vault_events_service.log_vault_event` — idempotencia (mismo `dedup_key` dos veces → una sola fila), fallo silencioso no bloqueante (igual patrón que los 4 escritores existentes), validación de `event_type` contra una lista cerrada (igual a `EVENT_TYPES` de `investment_graph_service.py`).
- Prueba de regresión de seguridad **análoga** a `test_vault_links_contextual_retrieval_leak.py` (ya existente): sembrar una fila de `vault_events` con `entity_id` apuntando a una entidad de otro usuario y confirmar que la ruta de lectura la rechaza al re-verificar ownership — este es el test más importante de todo el proyecto, dado el riesgo del punto 8.1.
- Pruebas de las 2 rutas backend nuevas (`thesis_created`/`thesis_updated` en `thesis_engine.py`, `financial_goal_created` en `profile_financial.py`) confirmando que el evento se registra con los campos correctos y no bloquea la respuesta si el logging falla.
- Pruebas de contrato para `GET /vault/timeline` (paginación por cursor, filtros combinados, nunca un 500 que se presente como "sin elementos" — requisito explícito del encargo).
- Prueba de la búsqueda FTS nueva (`search_vector`) contra casos con acentos/mayúsculas en español, comparada contra el comportamiento actual de substring para confirmar que no regresiona ningún caso que hoy funciona.

---

## 10. Estimación de fases de implementación (propuesta, ninguna autorizada todavía)

- **Fase A — Fundamento de datos**: migraciones de `vault_events` + extensiones de `library_items` (favoritos/archivado/FTS). Sin UI nueva.
- **Fase B — Backend de captura**: `vault_events_service.py` + las 2 llamadas nuevas (tesis, metas) + indexado retroactivo de lo ya existente (watchlist, vault_item_saved, decisions, re-etiquetado de "thesis" de screener).
- **Fase C — Backend de lectura**: rutas `/vault/overview`, `/timeline`, `/research`, `/decisions`, `/connections` con paginación real.
- **Fase D — Rediseño frontend web**: las 5 áreas, dirección visual nueva, sobre las rutas de la Fase C.
- **Fase E — Paridad mobile**: `vaultLinksApi` + panel de relaciones (que mobile nunca tuvo) + las 5 áreas en mobile.
- **Fase F — Integración con Arthur**: sólo tras aprobación explícita separada, reutilizando el patrón ya construido (pero inerte) de `contextual_retrieval_service.py`.

Cada fase requeriría su propia autorización explícita, siguiendo la misma disciplina de todo este proyecto hasta ahora.

---

## Funcionalidades que ya existen y NO deben duplicarse

- Relaciones Vault↔tesis↔metas (`vault_links`, Fase 2D) — ya construido, se reutiliza, no se reconstruye.
- CRUD de `library_items` (Fase 2A/2B/2C) — ya construido en web y mobile, se extiende (favoritos/archivado), no se rehace.
- `investment_decisions` como audit trail de decisiones — ya existe, Vault lo indexa, no lo duplica.
- `user_investment_theses` como cadena de versiones — ya existe, Vault lo indexa, no lo duplica.
- `chat_history` como persistencia de conversación — ya existe, Vault lo indexa (con el heurístico de "significativa"), no lo duplica.
- El patrón fire-and-forget de logging — ya existe 4 veces en el código, se reutiliza literalmente.

---

**Fin del diagnóstico. Ningún código fue modificado. Queda a la espera de tu autorización antes de implementar cualquier parte de este plan.**
