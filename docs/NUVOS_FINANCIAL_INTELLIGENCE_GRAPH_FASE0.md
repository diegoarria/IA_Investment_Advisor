# Nuvos Financial Intelligence Graph — Fase 0: Arquitectura Maestra

**Estado:** Propuesta, pendiente de aprobación explícita de Diego. Ningún código, migración, base de datos ni interfaz fue modificado para producir este documento.

**Alcance de esta fase:** diseño únicamente. No se ejecutó ninguna consulta contra Supabase, no se crearon archivos de migración, no se tocó ningún módulo de producción.

---

## 0. Cómo leer este documento

Cada afirmación sobre el estado actual del código está verificada mediante lectura directa de archivos (migraciones SQL, servicios, rutas, componentes frontend) — no es una suposición. Donde algo no pudo confirmarse, se marca explícitamente como **pendiente de verificación** en vez de presentarse como hecho. Esto respeta el principio de trazabilidad del proyecto: nunca presentar una estimación como un hecho.

---

## 1. Resumen ejecutivo

Nuvos ya tiene, dispersa en el código, la mayor parte de la infraestructura que necesita el Financial Intelligence Graph. El hallazgo más importante de esta auditoría es que **el motor de valuación ya persiste su historial** (`company_valuations`, migración 114, viva en producción desde 2026-10-20) — algo que una auditoría anterior había asumido que no existía. Esto reduce drásticamente el trabajo nuevo necesario para "Tesis vs. Realidad": la mayor parte de la comparación cuantitativa es una consulta sobre datos que ya existen, no una construcción desde cero.

El segundo hallazgo importante es negativo: **ETF Intelligence (comparaciones, Portfolio Lab, Total Ownership) no persiste nada hoy** — todo es cálculo efímero por request. Si el Vault va a incluir investigación de ETFs, es una pieza genuinamente nueva, sin nada existente que extender.

El tercer hallazgo reencuadra el alcance del propio Vault: `library_items`, en la práctica, es hoy una lista plana de notas personales (solo mobile, un solo tipo de contenido realmente usado de los seis que el esquema permite). No es una biblioteca general de análisis — esa función ya la cumplen, mejor, las tablas especializadas de tesis. El diseño correcto no es sustituir `library_items`, sino ampliarla con disciplina para los tipos de contenido que hoy no tienen ningún hogar (comparaciones de ETFs, referencias a memos de inversión), dejando que las tesis sigan viviendo en su propio sistema, ya maduro.

---

## 2. Mapa de arquitectura actual (verificado)

### 2.1 Sistemas de tesis y biblioteca

| Tabla | Migración | Propietario del contenido | Versionado | Uso real confirmado |
|---|---|---|---|---|
| `library_items` | 027 | Usuario | No | Solo mobile, solo `item_type='note'` — los otros 5 tipos del enum no tienen ningún escritor real en ninguna plataforma |
| `investment_theses` | 039 | Usuario (diseño original) | No | **Huérfana** — cero referencias de código en todo el backend/frontend. Conteo real de filas **no verificado** — requiere una consulta de solo lectura que Diego debe ejecutar directamente |
| `research_thesis_drafts` | 061 | Nuvos (objetiva) | No (UPSERT por ticker) | Sí — generada por `research_orchestrator.compose_research_dossier`, expuesta en `ThesisHistoryPanel.tsx`/`MiTesisPreview.tsx` (web) |
| `user_investment_theses` | 061 | Usuario (personal) | **Sí, real**: `version`, `parent_thesis_id`, `is_current`, `forked_from_draft_id` | Sí — `thesis_engine.py`, `ConstruirTesisPreview.tsx` (web) |
| `user_radar_theses` | 127 | Usuario (autoevaluación) | Deliberadamente no | Escrita pero **no aplicada en Supabase** — requiere aprobación explícita de Diego antes de aplicarse |
| `research_hypothesis_outcomes` | 063 | Nuvos (agregado, anónimo) | N/A | Sí, pero **sin `user_id`** — benchmark de la calidad de investigación de Nuvos, no tracking personal. Fuera de alcance para cualquier feature personal |

### 2.2 Historial de valuaciones y conocimiento objetivo

| Tabla | Migración | Qué guarda | Patrón |
|---|---|---|---|
| `company_valuations` | 114 | `intrinsic_value_usd`, `methodology`, `model_version`, `assumptions JSONB`, `computed_at`, `is_current` | **Append-only real, vivo en producción.** Cada cómputo queda para siempre; nunca se sobrescribe |
| `company_knowledge_snapshots` | 060 | Un row por `(ticker, section)` cada vez que un motor cualitativo (Business Understanding, Competitive, Industry, Management) produce una lectura nueva | Append-only, nunca UPDATE, diseñado explícitamente para que Change Detection compare la fila N contra la N-1 |
| `company_qualitative_content` | 123 (ext. 124-129) | Riesgos y contenido editorial | Versionado, sistema propio e independiente — **no** es la misma tabla que `company_knowledge_snapshots**, confirmado explícitamente (eran fácil de confundir entre auditorías previas) |

### 2.3 Trazabilidad de actividad del usuario

`investment_graph_events` (migración 042): log plano de eventos (`question|thesis|watchlist_add|watchlist_remove|market_event`) etiquetado por ticker, con `parent_event_id` para encadenar versiones de tesis. `investment_graph_service.get_company_timeline(user_id, ticker)` mezcla estos eventos con `investment_decisions` **en Python, nunca con un JOIN SQL** — y nunca toca ninguna tabla de tesis o portafolio directamente.

**Colisión de nombres a resolver (bajo riesgo, solo higiene):** existen dos funciones distintas llamadas `get_company_timeline` — una en `knowledge_store` (sin `user_id`, objetiva, para Change Detection) y otra en `investment_graph_service` (con `user_id`, la actividad propia del usuario). Mismo nombre, propósito distinto. Recomendación: renombrar una de las dos en Fase 1 para evitar confusión futura entre equipos.

### 2.4 Seguimiento cualitativo de tesis — ya conectado, corrección a una auditoría previa

`thesis_tracker.compute_thesis_review` **sí tiene un caller real y confirmado**: `POST /research-engine/company/{ticker}/thesis/review`, gateado para usuarios Premium (`research_engine.py`, documentado como parte de la especificación Free/Premium del 16 de agosto). Una auditoría anterior lo marcó como "sin wiring confirmado" — era incorrecto; está en producción y funcionando.

### 2.5 ETF Intelligence — sin persistencia, confirmado por ausencia total

Ninguna migración en todo el repositorio menciona "etf". `GET /etf/compare`, `POST /portfolio-lab/analyze` y `POST /etf-total-ownership/simulate` son completamente stateless — ni `comparison.py` ni `total_ownership.py` hacen ninguna llamada a base de datos. **No hay nada que extender aquí; cualquier persistencia para ETFs es construcción nueva.**

### 2.6 Posiciones de portafolio — sin id estable por fila

`user_portfolio` guarda las posiciones dentro de un array `positions JSONB`, indexadas por `ticker` dentro de cada portafolio — no existe un UUID por posición individual. Esto es importante: **cualquier vínculo del Vault hacia una posición debe resolverse por `(user_id, ticker)`, no por una foreign key a un id de posición que no existe.** Esto es, de hecho, consistente con cómo ya funciona el resto del sistema (`investment_graph_events`, `user_investment_theses`, `library_items` — todos vinculan por ticker, no por id de posición). El trading de papel vive en una tabla completamente separada (`user_paper_trading`) — la separación entre portafolio real y simulado que exige el principio F ya existe a nivel de esquema.

### 2.7 Metas financieras — ancla estable y reutilizable

`user_financial_goals` (migración 027) tiene un UUID real como PK, referenciando `auth.users`. A diferencia de las posiciones, **sí se puede enlazar por FK real** desde el Vault.

### 2.8 Arthur — arquitectura de costo ya more sofisticada de lo asumido

`chat.py` separa `deep_ctx` (estático, ~30K tokens, cacheable) de `live_ctx` (precios, dinámico). El código cita costos medidos reales: **$0.03–0.09/mensaje al escribir el caché, $0.004–0.015/mensaje al leerlo.** Dos gates de costo independientes, ambos por usuario, ambos ya alimentados por `llm_usage_log.cost_usd`:
- `_check_daily_cost_cap` (usuarios Free): bloqueo duro, HTTP 429.
- `_cost_guard_check` (usuarios Premium): nunca bloquea — degrada a un modelo más barato, por decisión explícita de Diego de que "Arthur siempre responde."

Ninguno de los sistemas de tesis/biblioteca alimenta hoy el contexto de Arthur. Esa es la brecha real a cerrar, no una ausencia total de arquitectura de costo — la arquitectura de costo ya es sólida; solo falta conectar el Vault a ella correctamente.

---

## 3. Decisiones de diseño — qué NO se va a construir

Antes del modelo de datos, las decisiones negativas, porque son las que evitan sobreingeniería:

1. **No se crea una tabla única "mega-Vault."** `user_investment_theses` y `research_thesis_drafts` ya hacen bien su trabajo (versionado real, ownership correcto). Se quedan como están.
2. **No se fusiona `user_radar_theses` con `user_investment_theses`.** El propio comentario de la migración 127 establece que las respuestas del cuestionario nunca deben ser reinterpretadas por IA — son conceptualmente distintas de la tesis narrativa generada con evidencia. Se mantienen separadas, enlazadas.
3. **No se construye un id de posición que no existe.** Los vínculos hacia el portafolio se resuelven por ticker, no por una FK nueva.
4. **No se reutiliza `research_hypothesis_outcomes` para tracking personal.** Es un benchmark agregado sin `user_id`, por diseño. Cualquier intento de forzarla a esto sería incorrecto.
5. **No se elimina ni se hace DROP de `investment_theses` (039).** El equipo nunca ha usado un DROP en ninguna migración — el patrón establecido es siempre aditivo y reversible. Se documenta como no usada y se deja, pendiente del conteo real de filas.
6. **No se reconstruyen valores históricos de fair value inventados.** Si una tesis es anterior a la primera fila relevante en `company_valuations` para ese ticker, la UI debe decir explícitamente que no hay snapshot disponible — nunca inventar un número.
7. **No se reintroduce extracción de memoria por IA en cada mensaje.** Esa fue la causa real del costo de FMG (una llamada a LLM por mensaje para escribir memoria) — el diseño de abajo solo hace lecturas estructuradas (SQL), nunca escritura por IA en el camino caliente del chat.

---

## 4. Modelo de datos propuesto

### 4.1 Extensión de `library_items` (migración aditiva, nunca destructiva)

Siguiendo el patrón ya usado por el equipo (migración 116: ensanchar un `CHECK` constraint vía un bloque `DO $$` que consulta el nombre real de la constraint, en vez de recrear la tabla):

```sql
-- Patrón, no código final — ilustrativo para esta fase de diseño
ALTER TABLE library_items ADD COLUMN entity_refs JSONB DEFAULT '[]'::jsonb;
-- Ampliar el CHECK de item_type para incluir: 'etf_comparison', 'company_comparison', 'investment_memo'
-- (patrón idéntico al usado en la migración 116, no una recreación de tabla)
```

`entity_refs` permite que un item referencie más de un ticker (necesario para comparaciones ETF/empresa, que hoy no caben en la columna `ticker` singular). El contenido de notas existente (mobile, `item_type='note'`) no se toca — sigue funcionando exactamente igual.

### 4.2 Nueva tabla, alcance deliberadamente acotado: `vault_links`

No es un grafo genérico entre todas las entidades del sistema — sería sobreingeniería dado que la mayoría de relaciones (posición↔tesis, tesis↔eventos) ya se resuelven hoy por ticker compartido, sin necesidad de una tabla de relaciones. `vault_links` cubre específicamente los tres casos que el ticker compartido **no puede** resolver:

1. Vincular un item del Vault a una **versión específica** de una tesis (no solo al ticker, sino a cuál versión exacta).
2. Vincular un item del Vault a una **meta financiera** (`user_financial_goals`, que sí tiene UUID estable).
3. Asociaciones multi-ticker para contenido de comparación (ETFs o empresas).

```sql
-- Patrón propuesto, pendiente de revisión en Fase 1
CREATE TABLE vault_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  from_item_id UUID NOT NULL REFERENCES library_items(id) ON DELETE CASCADE,
  to_type TEXT NOT NULL CHECK (to_type IN ('ticker', 'thesis_version', 'goal')),
  to_ref TEXT NOT NULL, -- ticker, o UUID de user_investment_theses, o UUID de user_financial_goals, como texto
  created_at TIMESTAMPTZ DEFAULT now()
);
-- RLS: user_id = auth.uid() (convención UUID, no TEXT — ver §4.3 sobre la inconsistencia existente)
-- Índices: (user_id, from_item_id), (user_id, to_type, to_ref)
```

### 4.3 Inconsistencia existente a respetar, no a "arreglar" fuera de alcance

Las tablas de este dominio usan dos convenciones distintas para `user_id`: `TEXT` (en `user_portfolio`/`user_paper_trading`, heredado de migraciones tempranas) vs. `UUID` (en `user_investment_theses`/`library_items`/`user_financial_goals`, el patrón más reciente). `vault_links` debe usar `UUID`, consistente con las tablas más nuevas. Donde el código necesite cruzar con `user_portfolio` (ej. para resolver el timeline de una posición), se requiere un cast explícito — esto no es un bug a corregir en esta fase, es una característica existente del sistema que el nuevo código debe simplemente respetar.

### 4.4 Diagrama de componentes

```mermaid
graph TD
    subgraph "Contenido (existente, sin tocar su forma)"
        UIT[user_investment_theses<br/>versionado real]
        RTD[research_thesis_drafts<br/>objetiva, UPSERT]
        CV[company_valuations<br/>append-only, migración 114]
        CKS[company_knowledge_snapshots<br/>append-only, migración 060]
        CQC[company_qualitative_content<br/>riesgos, versionado]
        URT[user_radar_theses<br/>no aplicada aún]
        UFG[user_financial_goals<br/>UUID estable]
    end

    subgraph "Vault (extendido + nuevo)"
        LI[library_items<br/>+entity_refs, +tipos nuevos]
        VL[vault_links<br/>NUEVO, alcance acotado]
    end

    subgraph "Trazabilidad (existente, se extiende)"
        IGE[investment_graph_events<br/>+ eventos de escritura del Vault]
    end

    subgraph "Arthur"
        DC[deep_ctx<br/>estático, cacheado — SIN TOCAR]
        LC[live_ctx<br/>dinámico]
        VC[vault_context<br/>NUEVO, junto a live_ctx]
    end

    LI --> VL
    VL -.->|to_ref=ticker| Portfolio[(user_portfolio<br/>JSONB, sin id por posición)]
    VL -.->|to_ref=thesis UUID| UIT
    VL -.->|to_ref=goal UUID| UFG
    LI --> IGE
    UIT --> IGE
    UIT -.->|diff cuantitativo| CV
    UIT -.->|diff cualitativo, ya conectado| CKS
    UIT -.->|diff de riesgos| CQC
    VC --> LI
    VC --> UIT
    VC --> IGE
    VC -.->|nunca dentro de| DC
```

---

## 5. Thesis vs. Reality — flujo de información

```mermaid
sequenceDiagram
    participant U as Usuario
    participant API as /thesis-vs-reality (nuevo endpoint)
    participant UIT as user_investment_theses
    participant CV as company_valuations
    participant CKS as company_knowledge_snapshots
    participant CQC as company_qualitative_content
    participant TT as thesis_tracker (ya conectado)

    U->>API: Ver evolución de mi tesis sobre AAPL
    API->>UIT: tesis vigente + historial de versiones
    API->>CV: valuación con computed_at <= fecha de creación de la tesis
    API->>CV: valuación vigente (is_current=true)
    API->>API: diff por supuesto nombrado (growth_factors, operating_margin_factors, terminal_roic_factors)
    API->>API: si model_version difiere entre ambas filas → marcar "no comparable directamente"
    API->>CKS: snapshots cualitativos entonces vs. ahora (mismo patrón append-only)
    API->>CQC: riesgos vigentes a la fecha de la tesis vs. hoy
    API->>TT: compute_thesis_review (ya existe, Premium-gated) para el veredicto cualitativo de claims
    API-->>U: tres franjas separadas — cuantitativa, cualitativa, riesgos — nunca fusionadas en un solo score
```

**Regla de presentación no negociable:** el delta de fair value se muestra siempre como comparación de supuestos, nunca como rendimiento. Si no existe una fila de `company_valuations` anterior a la fecha de la tesis, la UI debe decir "no hay valuación histórica disponible para esta fecha" — nunca interpolar ni inventar.

**Pendiente de verificar en Fase 1, no bloqueante para esta aprobación:** existe un endpoint `GET /research-engine/company/{ticker}/memo` ("Investment Memo"), descrito en su propio docstring como "un snapshot congelado para exportar" — no confirmado si se persiste en algún lugar. Si se persiste, es candidato directo a tipo de contenido del Vault; si es efímero como el dossier, se trata igual que éste (recalculado bajo demanda).

---

## 6. Arthur Contextual Intelligence — arquitectura de recuperación selectiva

### 6.1 Regla arquitectónica central

El bloque de contexto del Vault **nunca entra a `deep_ctx`**. Vive junto a `live_ctx`, como un tercer bloque dinámico por mensaje. Esta es la única forma de añadir información personal sin invalidar el caché de prompt que hoy protege la economía de $0.004-0.015 vs. $0.03-0.09 por mensaje.

### 6.2 Flujo

1. Reutilizar la resolución de ticker ya existente en `_fundamentals_context_block`.
2. Si resuelve a un ticker: consulta estructurada (SQL, sin embeddings — no existe infraestructura de vectores en el repo y no hace falta construirla para este caso) de: tesis vigente (`user_investment_theses WHERE is_current`), últimos 3 items de `library_items` para ese ticker, y el timeline reciente de `investment_graph_events`.
3. Tope duro de tokens (propuesta inicial: 1500-2000), truncamiento determinista por recencia — nunca un resumen generado por IA.
4. Cada fragmento de contexto se etiqueta por procedencia antes de entrar al prompt: *lo que el usuario escribió* (texto de tesis, notas) vs. *lo que Nuvos calculó* (`company_valuations`) vs. *fuentes externas* (fundamentales en vivo) — para que el prompt pueda instruir a Arthur a no mezclarlas ni inventar una opinión que el usuario no expresó.
5. El costo incremental se registra en `llm_usage_log` con una etiqueta propia (ej. `source='vault_context'`), lo cual significa que **ambos gates de costo existentes lo ven automáticamente**, sin necesitar un tercer mecanismo de presupuesto.
6. Feature flag por usuario para rollout progresivo, con la opción de apagarlo sin desplegar código.

### 6.3 Explícitamente fuera de este diseño

- Ninguna llamada a LLM para extraer o escribir memoria (la causa real del costo de FMG).
- Ninguna inyección de historial sin límite.
- Ningún embedding/vector search nuevo — no existe esa infraestructura hoy, y la recuperación estructurada por ticker+fecha+tipo es suficiente para el caso de uso actual.

---

## 7. Matriz de reutilización

| Componente | Existe | Reutilizar | Modificar | Construir |
|---|:---:|:---:|:---:|:---:|
| `library_items` | Sí | Sí | Sí (`entity_refs`, tipos nuevos) | No |
| `user_investment_theses` | Sí | Sí (canónico) | No | No |
| `research_thesis_drafts` | Sí | Sí | No | No |
| `user_radar_theses` (127) | Escrita, no aplicada | Sí, tras aprobación | No (se mantiene separada) | No |
| `investment_theses` (039) | Sí, huérfana | No | No | No — verificar datos, documentar, dejar |
| `research_hypothesis_outcomes` | Sí | No (fuera de alcance personal) | No | No |
| `company_valuations` (114) | Sí | **Sí — pieza clave** | No | No |
| `company_knowledge_snapshots` (060) | Sí | Sí | No | No |
| `company_qualitative_content` | Sí | Sí | No | No |
| `investment_graph_events` | Sí | Sí | Sí (nuevos `event_type` del Vault) | No |
| `thesis_tracker.compute_thesis_review` | Sí, conectado | Sí | No | No |
| ETF comparaciones / Portfolio Lab / Total Ownership | No hay persistencia | No | — | Sí |
| Posiciones de portafolio | Sí (JSONB, sin id por fila) | Sí (vía ticker) | No | No |
| `user_financial_goals` | Sí (UUID) | Sí | No | No |
| `vault_links` | No | — | — | Sí (alcance acotado) |
| Bloque de contexto Vault para Arthur | No | Parcial (resolución de ticker, `llm_usage_log`, gates de costo) | No | Sí |
| Vault UI web | No | — | — | Sí |
| Vault UI mobile | Parcial (solo notas) | Sí, como base | Sí | Parcial |

---

## 8. Estrategia de permisos y seguridad

- `vault_links` usa `user_id = auth.uid()` (UUID), consistente con `user_investment_theses`/`library_items`/`user_financial_goals`.
- Ninguna relación debe poder apuntar a un recurso de otro usuario — toda consulta de `vault_links` filtra por `user_id` en la cláusula WHERE y en la política RLS, nunca solo en el cliente.
- `company_valuations`, `company_knowledge_snapshots` y `company_qualitative_content` son `service_role`-only (correcto — son objetivas, no pertenecen a ningún usuario); el Vault las **lee** pero nunca escribe en ellas desde una ruta de usuario.
- El export/deletion de datos ya existente (`GET /api/auth/export-data`, `DELETE /api/auth/account`) debe extenderse en Fase 1 para incluir `vault_links` y los nuevos tipos de `library_items` — es una lista a actualizar, no una reconstrucción.

## 9. Estrategia de costos

- Cero costo de IA nuevo en la escritura (clasificación por ticker/fecha es determinista).
- Cero costo de IA nuevo en la navegación/relaciones (SQL estructurado).
- El único costo incremental real es el bloque de contexto de Arthur — acotado por tope de tokens y medido desde el día uno en `llm_usage_log`.
- Ningún job de cron nuevo — todo ocurre en el momento de la solicitud (guardar → evento registrado en el mismo request; preguntar a Arthur → lookup en el mismo request).

## 10. Experiencia Web y Mobile

- `library_items` hoy: mobile-only. Web no tiene ninguna UI. Fase 2 debe construir la UI web desde cero y extender la mobile existente (que hoy solo maneja notas) para los tipos nuevos.
- `user_radar_theses`/`ConstruirTesisPreview.tsx`: confirmado que **tanto web como mobile** llaman a `radar_thesis.py` — cualquier cambio de contrato en ese endpoint es un cambio de dos plataformas, no una.
- Cada cliente (web, mobile) mantiene su propio archivo `api.ts` independiente — no hay un cliente compartido. Cualquier endpoint nuevo debe añadirse en ambos archivos explícitamente; no hay riesgo de que uno se actualice "automáticamente" al cambiar el otro.

## 11. Plan de migraciones (aditivas, reversibles)

1. Ampliar `library_items`: nueva columna `entity_refs`, CHECK constraint ampliado (patrón migración 116).
2. Crear `vault_links` (tabla nueva, sin tocar nada existente).
3. Ampliar el enum de `event_type` en `investment_graph_events` para eventos de escritura del Vault.
4. **No tocar** `investment_theses` (039) hasta que Diego confirme el conteo real de filas.
5. **No aplicar** la migración 127 hasta aprobación explícita separada — ya es la convención del equipo para esa migración específica.

Todas son reversibles: ninguna elimina una columna, ningún `DROP TABLE`, ningún `ALTER COLUMN` destructivo.

## 12. Plan de pruebas (alto nivel, se detalla por fase)

- Integridad referencial: ningún `vault_links` huérfano (FK con `ON DELETE CASCADE` donde aplica).
- Regresión: la funcionalidad de notas existente en mobile sigue funcionando exactamente igual tras ampliar `library_items`.
- Regresión de `radar_thesis.py`: verificar web y mobile, no solo uno.
- Costo: medir tokens/costo real del bloque Vault de Arthur con y sin la feature, contra el cap diario existente, antes de cualquier rollout a usuarios reales.
- Datos: ninguna comparación de "tesis vs. realidad" debe mostrar un número para una fecha sin `company_valuations` real — probar explícitamente el caso de ausencia de dato.

## 13. Riesgos y mitigaciones

| Riesgo | Mitigación |
|---|---|
| `investment_theses` (039) tiene datos reales no detectados por el código | Diego ejecuta una consulta de solo lectura antes de cualquier decisión sobre esa tabla |
| El bloque de contexto de Arthur infla el costo silenciosamente | Feature flag, medición desde el día uno, tope duro de tokens, reutilizar gates existentes |
| Confundir las dos funciones `get_company_timeline` | Renombrar una en Fase 1, antes de que el código nuevo las use ambas |
| Romper `radar_thesis.py` para una plataforma sin notar que la otra también lo usa | Confirmado en esta auditoría: ambas lo usan — tratar como cambio de dos plataformas desde el diseño |
| Presentar un delta de valuación como rendimiento | Regla de UI explícita, no solo de backend — revisar copy antes de aprobar Fase 3 |
| Sobreingeniería de `vault_links` como grafo genérico | Alcance deliberadamente acotado a 3 casos reales, no una tabla de relaciones universal |

## 14. Roadmap de fases (sin fechas — depende de aprobación entre cada una)

1. **Fase 1 — Fundamentos de datos:** migraciones aditivas de §11, permisos, pruebas de integridad.
2. **Fase 2 — Nuvos Vault funcional:** UI web nueva, extensión de UI mobile, búsqueda/filtros reales sobre datos reales.
3. **Fase 3 — Thesis vs. Reality:** el flujo de §5, con disciplina estricta de "no presentar como rendimiento."
4. **Fase 4 — Arthur Contextual Intelligence:** el bloque de §6, con feature flag y medición antes de cualquier rollout.
5. **Fase 5 — Integración completa:** enlaces visibles en Radar, Portfolio, ETF Intelligence.
6. **Fase 6 — Refinamiento y validación final:** auditoría de seguridad, rendimiento, costos, regresión.

---

## 15. Lo que esta fase NO resuelve (pendiente para Fase 1)

- Conteo real de filas en `investment_theses` (039) — requiere a Diego, no a mí.
- Si el "Investment Memo" (`GET /research-engine/company/{ticker}/memo`) se persiste o es efímero.
- El nombre final de la función `get_company_timeline` duplicada.
- Si `thesis_tracker.compute_thesis_review` ya usa `company_knowledge_snapshots` internamente para su diff cualitativo, o calcula algo distinto — confirmado que tiene un caller real, no confirmado el detalle exacto de su lógica interna de comparación.
