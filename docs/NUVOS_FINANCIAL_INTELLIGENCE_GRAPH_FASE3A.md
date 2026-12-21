# Nuvos Financial Intelligence Graph — Fase 3A: Thesis vs. Reality (backend)

Estado: **completa, local, esperando aprobación.** Sin migraciones, sin
cambios de producción/Supabase remota, sin commits, pushes ni deploys.

## 1. Resumen ejecutivo

Fase 3A implementa el backend del diseño aprobado en
`docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3.md`: un nuevo endpoint
`GET /api/research-engine/company/{ticker}/thesis-vs-reality` que
devuelve tres bandas separadas — cuantitativa (nueva), riesgos (nueva), y
cualitativa (reutiliza `thesis_tracker.compute_thesis_review`, ya en
producción) — sin fusionarlas nunca en un solo score.

No se creó ninguna tabla ni migración: las tres fuentes que lee
(`user_investment_theses`, `company_valuations`,
`company_qualitative_content`) ya existen y ya están en producción.

## 2. Qué se construyó

- `backend/app/services/research/thesis_vs_reality_service.py` (nuevo):
  - `compute_quantitative_diff(ticker, thesis_created_at)`: busca en
    `company_valuations` la fila válida (`validation_status='valid'`)
    más reciente con `computed_at <= thesis_created_at` (la valuación "tal
    como era" al escribir la tesis) y la compara contra la fila
    `is_current=true` de hoy. Devuelve `available: false` con un motivo
    explícito si no existe fila histórica o no existe fila vigente —
    nunca interpola. Si `model_version` difiere entre ambas, lo señala
    (`model_version_matches: false`) en vez de ocultarlo o fallar. El
    diff usa los campos reales de `assumptions`
    (`discount_rate_pct`, `bear`, `bull`, `dual_track`) — corregidos
    contra el esquema real, no los nombres especulativos de Fase 0.
  - `compute_risks_diff(ticker, thesis_created_at)`: mismo patrón sobre
    `company_qualitative_content`, comparando la versión **publicada**
    más reciente con `published_at <= thesis_created_at` contra la
    versión publicada vigente hoy. Diff determinista (sin IA) por
    `(category, explanation)`: qué riesgos aparecieron, cuáles ya no
    están. Solo lee filas `review_status='published'` — nunca un borrador,
    aunque el backend use `service_role` y pueda ver todo.
  - `compute_thesis_vs_reality(user_id, ticker, company_name, lang)`: el
    punto de entrada. Devuelve `None` (nunca una comparación fabricada) si
    el usuario no tiene una tesis propia vigente para ese ticker. Llama a
    `thesis_tracker.compute_thesis_review` directamente — **nunca**
    `compute_and_save_thesis_review` — así que abrir esta vista jamás crea
    una nueva versión de la tesis como efecto secundario; eso sigue siendo
    exclusivo del botón "Revisar" ya existente en Journal.

- `backend/app/api/routes/research_engine.py` (modificado): nuevo
  `GET /company/{ticker}/thesis-vs-reality`, mismo patrón de gating
  Premium que `/thesis/review` (402 explícito para usuarios Free, nunca
  llega al cómputo real), 404 explícito si no hay tesis propia para
  comparar, 422 si el ticker es un ETF (mismo check que `/thesis/review`
  ya hace).

- `backend/tests/test_thesis_vs_reality_service.py` (nuevo): 12 tests —
  cada diff cubierto en su caso "no disponible" explícito (sin fila
  histórica, sin fila vigente, sin contenido editorial publicado) y su
  caso real con datos; el mismatch de `model_version` señalado en vez de
  oculto; la integración de las tres bandas verificando que nunca se
  fusionan en un solo objeto/score; y el test explícito de que la vista
  nunca llama a `create_thesis_version` (nunca versiona por el solo hecho
  de abrirse).

- `backend/tests/test_thesis_tracking_gating.py` (ampliado): 3 tests
  nuevos para el nuevo endpoint, mismo patrón que los 2 que ya existían
  para `/thesis/review` — Free obtiene 402 sin llegar al cómputo,
  Premium sin tesis obtiene 404, Premium con tesis llega al cómputo real
  y recibe las tres bandas intactas.

## 3. Verificación

- `pytest tests/test_thesis_vs_reality_service.py
  tests/test_thesis_tracking_gating.py` — **17/17 pasan**.
- Regresión dirigida: también se re-ejecutaron
  `test_research_thesis_tracker.py`, `test_research_thesis_engine.py`,
  `test_research_engine_cost_control.py` (todo lo que toca el mismo
  archivo de rutas o los módulos de los que depende el nuevo servicio) y
  los 50 tests de Vault/Fase 1-2A — **106/106 pasan en conjunto**, cero
  regresiones.
- `python -c "import main"` — el backend importa limpio con la nueva
  ruta registrada (no se tocó `main.py`; la ruta nueva vive dentro del
  router de `research_engine.py` que ya estaba incluido).

## 4. Decisiones de diseño

- **Nunca versiona al leer**: fue la decisión más importante de este
  incremento. `compute_thesis_review` (la función pura) y
  `compute_and_save_thesis_review` (la que persiste) ya eran dos
  funciones separadas en el código existente — Fase 3A solo tuvo que
  llamar a la correcta, y un test lo verifica explícitamente
  (`mock_create.assert_not_called()`).
- **Riesgos solo desde contenido publicado**: aunque el backend corre con
  `service_role` (que ve borradores), el diff de riesgos filtra
  explícitamente `review_status='published'` en ambas consultas — nunca
  compara contra un borrador que el usuario nunca vio.
- **Ningún número fabricado**: ambos diffs devuelven `available: false`
  con un `reason` explícito en vez de devolver `0`, `null` disfrazado de
  dato real, o interpolar entre dos fechas — cubierto por tests
  dedicados en los tres casos de ausencia posibles.

## 5. Pendientes / fuera de alcance de 3A

- Ningún test de integración real contra Postgres (mismo límite de
  entorno de siempre — sin Supabase/Postgres local accesible aquí). Toda
  la verificación es contra una base de datos simulada (`MagicMock` +
  `run_query` mockeado), consistente con la convención ya usada por
  `test_research_thesis_tracker.py`.
- La UI (Web: 3B, Mobile: 3C) no se construyó en este incremento — es
  backend puro, tal como se planeó.
- No se revisó aún el copy exacto contra la regla de "nunca presentar
  como rendimiento" (§4 del diseño) porque todavía no hay copy — eso es
  parte de 3B.

## 6. Restricciones respetadas

Sin acceso ni cambios a Supabase/producción remota. Sin migraciones
(Fase 3A no necesitó ninguna). Sin tablas ni datos eliminados. Sin
dependencias nuevas. Sin commits, pushes ni deploys. No se modificó
`thesis_tracker.py` ni `thesis_engine.py` — todo lo nuevo vive en un
archivo de servicio propio y una ruta aditiva.

## 7. Recomendación

Fase 3A está lista para revisión y aprobación. Si se aprueba, el
siguiente paso es **Fase 3B** (Web UI: el toggle "Ver Tesis vs. Realidad"
en cada `ThesisRow` de `/journal`, con las tres bandas renderizadas por
separado y el copy revisado contra la regla de presentación).
