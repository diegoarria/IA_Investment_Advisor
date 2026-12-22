# Nuvos Vault — Fase D.4: Research + Decisions

Alcance: `/vault/research` (overview + detalle por ticker) y `/vault/decisions`, construidos sobre los contratos reales de `vaultApi.getResearchOverview()`, `getResearchDetail()` y `getDecisions()` (Fase C), reutilizando D.1 (`useCursorPage`, `EmptyState`/`ErrorState`), D.2 (Overview) y D.3 (Timeline, Connections) sin rehacerlos. Sin cambios de backend, migraciones, Supabase, Premium, mobile ni `/journal`. Sin commits/pushes/deploys.

## 1. Archivos creados/modificados

**Creados:**
- `frontend/web/src/app/vault/research/page.tsx` — Research overview.
- `frontend/web/src/app/vault/research/page.test.tsx` — 6 tests.
- `frontend/web/src/app/vault/research/[ticker]/page.tsx` — Research detalle.
- `frontend/web/src/app/vault/research/[ticker]/page.test.tsx` — 9 tests.
- `frontend/web/src/app/vault/decisions/page.tsx` — Decisions.
- `frontend/web/src/app/vault/decisions/page.test.tsx` — 9 tests.
- `frontend/web/src/components/vault/VaultClaimsList.tsx` — renderer compartido de `VaultEvidenceClaim[]`, usado por "Mi tesis" y "Análisis de Nuvos".
- `frontend/web/src/components/vault/VaultClaimsList.test.tsx` — 5 tests.
- `docs/screenshots/vault_d4_research_decisions/*.png` — 5 capturas reales.

**Modificados:**
- `frontend/web/src/app/vault/timeline/page.tsx` — cross-navegación Timeline→Research/Decisions (ver sección 4).
- `frontend/web/src/app/vault/timeline/page.test.tsx` — 2 tests nuevos para esa cross-navegación.
- `frontend/web/src/app/vault/page.tsx` (Overview) — "Mis tesis"/"Mis decisiones" ahora enlazan a Research/Decisions nativos (no a `/journal`); los tiles de tesis son clicables a su detalle propio.
- `frontend/web/src/app/vault/page.test.tsx` — 2 casos de navegación actualizados/añadidos.
- `frontend/web/src/i18n/locales/es.json` / `en.json` — bloques `vault.research.*`, `vault.decisions.*`, `vault.timeline.crossNav.*`; copy de `vault.overview.sections.{theses,decisions}.viewAll` actualizada ("Ver todas"/"View all").

No se tocó `/journal`, backend, migraciones, mobile ni ningún otro módulo de Nuvos.

## 2. Descripción funcional — Research

- **Overview (`/vault/research`)**: lista cada ticker con tesis personal vigente (`vaultApi.getResearchOverview(50)` — el propio límite máximo del backend; este contrato no pagina, por lo que es una única carga). Un buscador filtra esa lista ya cargada por ticker, en cliente — no es un segundo filtro "falso" de backend. Cada tarjeta muestra ticker, versión, resumen y fecha de edición/creación, y navega al detalle (`/vault/research/{ticker}`). Estados: loading, error con reintentar, vacío (sin ninguna tesis), vacío-por-búsqueda (texto distinto al vacío real).
- **Detalle (`/vault/research/[ticker]`)**: dos bloques visualmente distintos y nunca fusionados:
  - **"Mi tesis"** (personal): versión actual, fecha, fortalezas/riesgos clave/variables críticas/qué invalidaría la tesis (solo si el backend envía ese arreglo no vacío), e historial de versiones anteriores (excluye la actual, que ya se muestra arriba) detrás de un toggle, con un contador de "+N versiones más" cuando el total real excede las que trae la respuesta. Si no existe tesis personal, se muestra un estado vacío con CTA a `/subvaluadas/radar/{ticker}/construir-tesis` (el flujo de autoría ya existente, no uno nuevo).
  - **"Análisis de Nuvos"** (global, de solo lectura esta fase): borrador de investigación de Nuvos (si existe) con su propio nivel de confianza y riesgos clave, y la valuación (si existe), que distingue explícitamente `validation_status` (`valid` / `insufficient_data` / `failed`) — nunca inventa un precio cuando la valuación falló. Ambos subloques son independientes entre sí y de "Mi tesis": la ausencia de uno nunca oculta al otro.
  - **"Guardados"**: vista previa de `saved_documents` (ya acotados al ticker por el backend) con enlace a la gestión real en `/vault/guardados?ticker=...` — nunca un segundo CRUD.

## 3. Descripción funcional — Decisions

- Historial cronológico (`vaultApi.getDecisions()` + `useCursorPage<VaultDecision>`, mismo patrón de "Cargar más" que Timeline). Cada tarjeta muestra acción, ticker, trigger, precio y valor de portafolio al momento (solo si existen), notas (solo si existen) y, si `decision.thesis` trae alguna de las 5 claves reales que el backend escribe (`motivo`/`expectativa`/`horizonte`/`conviccion`/`invalidaria_la_tesis`), un bloque colapsable "Ver razonamiento" que muestra únicamente esas claves — cualquier otra clave en ese JSON se ignora, nunca se infiere significado nuevo.
- **Sin UI de filtros**: el backend real de `/api/vault/decisions` solo acepta `limit`/`before` — no existe filtro por ticker/acción/trigger server-side (confirmado leyendo `app/api/routes/vault.py` directamente). Construir un filtro solo-cliente habría sido engañoso (se rompería en cuanto "Cargar más" trajera una página sin filtrar), así que se documenta como limitación de backend en vez de simularse.
- Cada decisión enlaza a `/vault/research/{ticker}` ("Ver investigación de {ticker}") — el único vínculo honesto disponible, vía el campo `ticker` compartido (no existe FK decisión→versión de tesis).

## 4. Confirmación de integridad de datos y relaciones

- Ningún nombre de empresa fue inventado — `VaultUserThesis` no tiene ese campo en ningún endpoint; Research overview y detalle muestran solo ticker.
- "Mi tesis" y "Análisis de Nuvos" nunca se mezclan ni se re-etiqueta uno como el otro (confirmado también en tests: ver sección 6).
- La ausencia de tesis personal nunca oculta una valuación/borrador global disponible, y viceversa (verificado con un test dedicado).
- El historial de versiones nunca duplica la versión actual (se filtra por id).
- Decisions nunca autogenera, infiere ni modifica decisiones — es una segunda superficie de **lectura** sobre `investment_decisions`, nunca de escritura (POST/PATCH/DELETE siguen exclusivamente bajo `/api/decisions`).
- `decision.thesis` solo expone las 5 claves reales que el backend escribe; cualquier clave desconocida se descarta silenciosamente (verificado con test).
- Cross-navegación Research↔Decisions↔Timeline, agregada en Timeline (`src/app/vault/timeline/page.tsx`): un evento `thesis_created`/`thesis_reviewed` con `ticker` real enlaza a `/vault/research/{ticker}`; un evento `investment_decision_logged` con `ticker` real enlaza a `/vault/decisions` (genérico, no es posible un enlace a una decisión específica porque Decisions no tiene filtro por ticker). Un evento sin `ticker` no muestra ningún enlace — nunca se fabrica una relación. Research detalle enlaza a Decisions (genérico, misma razón) y Decisions enlaza a Research por ticker real. Timeline sigue accesible desde Overview como antes.

## 5. Capturas (reales, con mocks — sin conexión a producción)

En `docs/screenshots/vault_d4_research_decisions/`:
- `research_overview_desktop.png` — overview con 3 tickers (AAPL/MSFT/NVDA).
- `research_detail_desktop.png` — detalle de AAPL con los tres bloques completos (Mi tesis con fortalezas/riesgos/variables/invalidación, Análisis de Nuvos con borrador+valuación, Guardados).
- `research_overview_mobile.png`.
- `decisions_desktop.png` — 3 decisiones (compra/mantuve/venta) con razonamiento, precios, notas y enlaces a investigación.
- `decisions_mobile.png`.

Generadas con un script Playwright temporal (creado y eliminado dentro de esta sesión) que interceptó todas las llamadas `/api/**` con datos simulados y sembró `localStorage["auth-store"]` — sin credenciales ni datos reales. El servidor de desarrollo usado para las capturas quedó detenido al finalizar.

## 6. Tests nuevos y resultados

| Archivo | Tests | Cobertura |
|---|---|---|
| `vault/research/page.test.tsx` | 6 | loading, error+retry, vacío, filtro cliente sin segundo fetch, vacío-por-búsqueda, navegación a detalle |
| `vault/research/[ticker]/page.test.tsx` | 9 | loading, error+retry, separación Mi tesis/Nuvos nunca confundidas, empresa sin tesis personal (CTA) sin ocultar valuación global, historial con y sin versiones previas, navegación a Decisions/Guardados |
| `vault/decisions/page.test.tsx` | 9 | loading, error+retry, vacío, campos opcionales presentes/ausentes sin inventar nada, solo las 5 claves conocidas de `thesis` se renderizan (clave desconocida ignorada), sin toggle cuando no hay claves válidas, navegación a Research por ticker, paginación "Cargar más" sin duplicar, error de `loadMore` preservando lo cargado |
| `components/vault/VaultClaimsList.test.tsx` | 5 | lista vacía no renderiza nada, texto sin fuente, fuente con y sin fecha, múltiples niveles de confianza sin fallar |
| `vault/timeline/page.test.tsx` | +2 | cross-nav a Research solo con ticker real (nunca fabricado), cross-nav a Decisions |
| `vault/page.test.tsx` | actualizado (ya reportado, sin cambio de conteo) | navegación de Overview a Research/Decisions nativos, tile de tesis clicable a su detalle |

Ejecución aislada de Vault (`npx vitest run src/app/vault/ src/components/vault/`): **53/53 tests, 8/8 archivos, en verde.**

## 7. Resultado de TypeScript

`npx tsc --noEmit -p tsconfig.json`: **sin errores**, sobre el conjunto completo de cambios de D.4 (incluye la corrección del patrón de ruta dinámica a `useParams()` para igualar la convención ya establecida en `etf/[ticker]/page.tsx`).

## 8. Resultado de la regresión completa

`npx vitest run --exclude 'audit-e2e/**' --exclude '**/radarEditorialFallback.test.tsx'`: **69/69 archivos, 1306/1306 tests, en verde** (1275 previos de D.1–D.3 + 31 nuevos de D.4). Las dos fuentes de fallo pre-existentes y ya documentadas en D.1 (colisión de glob de Playwright en `audit-e2e/`, mock roto de `useAuthStore` en `radarEditorialFallback.test.tsx`) siguen excluidas sin tocarse — no eran parte del alcance de D.4.

## 9. Limitaciones del backend encontradas (ninguna "resuelta" con una solución inventada)

- **Research overview no pagina** (`VaultResearchOverviewResponse` no tiene `next_cursor`): se implementó como una única carga de hasta 50 resultados (el propio tope del backend) con búsqueda cliente, no un segundo filtro de servidor simulado.
- **No existe campo de nombre de empresa** en ningún contrato de Research — nunca se mostró ni se infirió uno.
- **Decisions no tiene filtro por ticker/acción/trigger en el backend** (`GET /api/vault/decisions` solo acepta `limit`/`before`) — se decidió no construir UI de filtros en vez de simular uno solo-cliente que se rompería con la paginación.
- **No existe una relación directa (FK) entre una decisión y una versión de tesis específica** — `decision.thesis` es un JSON libre con 5 claves conocidas, sin referencia a `VaultUserThesis`. El único vínculo real entre una Decisión y su Research es el `ticker` compartido; por eso el enlace desde Research hacia Decisions es genérico (no se puede apuntar a una decisión concreta) y el de Decisions hacia Research sí es específico por ticker.
- **No existe vocabulario de UI previo** para `kind` (`fact`/`inference`/`ai_opinion`) en `VaultEvidenceClaim` — se confirmó por grep que ninguna pantalla existente lo distingue visualmente (solo `journal/page.tsx` aplana el texto). Se optó por no inventar una taxonomía nueva de "tipo de afirmación"; `VaultClaimsList` solo usa `confidence` para un color de viñeta, que sí tiene un significado claro y ya establecido en otros contextos del producto.

## 10. Recomendaciones para D.5

- D.5 es el lugar natural para "Connections como experiencia independiente" (explícitamente fuera de alcance de D.4) — ya existe toda la lógica de gating (`CONNECTABLE_ENTITY_TYPES`) y el componente `VaultEventConnections` reutilizable desde D.3.
- Si se quisiera una relación Decisión→tesis más precisa que el ticker compartido, haría falta un cambio de backend (columna o lookup) fuera de alcance de D.4 — documentarlo como posible mejora, no implementarlo sin autorización.
- Si el volumen real de tesis personales por usuario llegara a superar el límite de 50 sin paginación, valdría la pena revisar si Research overview necesita cursor — hoy no hay evidencia de que sea necesario (el propio backend trata esta lista como "realistically small").

---

**Detenido al terminar D.4, como se indicó. A la espera de revisión y autorización explícita antes de iniciar D.5.**
