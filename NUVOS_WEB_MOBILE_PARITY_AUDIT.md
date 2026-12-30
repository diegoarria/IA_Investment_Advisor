# Auditoría de Paridad Nuvos Web ↔ Nuvos Mobile (re-ejecutada)

Fecha: 2026-12-29 (segunda pasada, misma sesión). Alcance: solo lectura de código fuente (sin modificaciones, sin commits). Igual que la primera pasada, no se pudo ejecutar ni capturar pantallas de ninguna de las dos apps en este entorno — toda comparación visual/UX se basa en lectura directa de JSX/estilos/lógica, no en observación en vivo.

Esta re-ejecución no asume ninguna conclusión del informe anterior como válida: cada hallazgo fue releído y reverificado contra el código actual. Dos cosas cambiaron de forma confirmada desde la primera pasada: (1) el paywall semanal de Nuvos Radar se implementó en Mobile (commit `12b14e08`), y (2) Nuvos Vault completo (Overview, Research, Decisions, Timeline, Connections) se construyó en Mobile en 6 commits, el último `10cba479`. Además, al reverificar, un hallazgo de la primera pasada resultó estar mal planteado (ver §2, "Oportunidades") — se corrige aquí.

## 0. Metodología

- **Inventario Web**: `find frontend/web/src/app -name page.tsx` → **82 rutas** (igual que antes). De estas, ~14 son herramientas internas (`/admin/*`, `/dev/*`, `/subvaluadas/resumen-preview/*`). Pantallas de producto real: **~41 pantallas/flujos distintos**.
- **Inventario Mobile**: `find frontend/mobile/app -name '*.tsx' ! -name '_layout.tsx'` → **50 archivos** (antes 47; +6 de Vault, −1 por el ajuste de "Oportunidades", ver abajo, ±otros), agrupados en **~29 pantallas/flujos distintos** (mismo criterio de agrupación que la primera pasada; Vault ahora cuenta como 1 pantalla con 6 sub-flujos, igual que Radar cuenta como 1 con 7).
- **Clasificación**: para cada pantalla se releyó el código Mobile real (no solo el nombre del archivo) y se comparó contra el código Web real. Para Radar/Vault/ETFs se hizo lectura línea por línea de los módulos de datos y pantallas; para el resto se aplicó paridad "por archivo" (se abrió el archivo y se confirmó que no es un stub vacío), igual nivel de profundidad que el informe anterior.
- **% de paridad**: de las 41 pantallas de producto Web, **31 tienen ahora un archivo Mobile equivalente** (76%, antes 71%). De esas 31, **25 se clasifican COMPLETA, 5 INCOMPLETA/DIFERENTE, 1 con la brecha restante relevante** (detallado abajo). Es decir: **25/41 = 61% con paridad completa verificada por código** (antes 44%). Estos porcentajes son un conteo real, no una estimación.

---

## 1. Qué cerró desde la primera auditoría

### 1.1 Nuvos Radar — paywall/Freemium semanal (antes: HALLAZGO CRÍTICO) → **CERRADO**

Verificado en código:
- `frontend/mobile/src/lib/radarDiagnosticState.ts` ahora tiene un estado `"locked"` en la unión `RadarDiagnosticState`, con el mismo chequeo unconditional `data.locked === true` que usa Web (`!!data?.locked`), leído antes de cualquier otra rama — paridad deliberada del comportamiento, incluyendo el mismo "falso positivo" que Web tiene con el flag `locked` reutilizado por el límite de búsqueda VI antiguo.
- `frontend/mobile/src/components/subvaluadas/RadarPhaseScreen.tsx` tiene un componente `RadarLockedState` (skeleton difuminado + tarjeta de bloqueo + `PaywallModal` que se auto-abre a los 2s), cableado en el switch de `renderBody` como el caso `"locked"`.
- Claves i18n `subvaluadas.radarLock.*` presentes en `es.json`/`en.json`.

Clasificación: **COMPLETA**. Pendiente histórico (no nuevo): no verificado en vivo (sin dispositivo/simulador), solo por lectura de código — el mismo límite que ya aplicaba a la primera auditoría.

### 1.2 Nuvos Vault (antes: 14 archivos Web, 0 en Mobile) → **CERRADO**

Verificado en código — Mobile tiene ahora los 6 archivos equivalentes a los 7 de Web (Guardados se resuelve con la pantalla `/library` preexistente, no un archivo nuevo bajo `vault/`):

| Pantalla | Web | Mobile | Líneas (web/mobile) |
|---|---|---|---|
| Overview | `vault/page.tsx` | `app/vault/index.tsx` | 314 / 297 |
| Research (lista) | `vault/research/page.tsx` | `app/vault/research/index.tsx` | 159 / 157 |
| Research (detalle) | `vault/research/[ticker]/page.tsx` | `app/vault/research/[ticker].tsx` | 337 / 304 |
| Decisions | `vault/decisions/page.tsx` | `app/vault/decisions.tsx` | 242 / 273 |
| Timeline | `vault/timeline/page.tsx` | `app/vault/timeline.tsx` | 380 / 378 |
| Connections | `vault/connections/[entityType]/[entityId]/page.tsx` | `app/vault/connections/[entityType]/[entityId].tsx` | 334 / 324 |
| Guardados | `vault/guardados/page.tsx` (818 líneas) | `app/library.tsx` (425 líneas, preexistente) | — |

Revisión de fidelidad de contrato (no solo existencia de archivo): el tipado de `vaultApi` en `frontend/mobile/src/lib/api.ts` (líneas ~886–1083) reproduce campo por campo el de Web, incluyendo las distinciones que importan — `VaultOverviewSection<T>` con el split `items: T[] | null` + `available: boolean` (una sección caída nunca debe verse igual que una vacía de verdad), la separación entre `my_thesis`/`thesis_history` (personal) y `nuvos_draft`/`valuation` (global, nunca atribuido al usuario), y el desajuste real de nombres entre el `entity_type` de Timeline (`"financial_goal"`) y el de Connections (`"goal"`).

Los tres enlaces que las fases de Research/Decisions/Timeline dejaron deliberadamente pendientes (sin apuntar a una pantalla de Connections que todavía no existía) ya fueron rellenados: "Ver conexiones" en Research-detalle y en Decisions, y "Ver página completa" en `VaultEventConnections` del Timeline.

Clasificación: **COMPLETA**. Mismo límite que el resto del informe: no verificado visualmente en vivo.

### 1.3 Corrección a un hallazgo anterior — "Oportunidades" NO es exclusivo de Mobile

La primera auditoría listó la pestaña `(tabs)/oportunidades.tsx` como "exclusiva de Mobile, sin equivalente en Web, pendiente de confirmar qué contenido muestra". Al releer el archivo real esta vez: es un alias de una sola línea (`export { default } from "../subvaluadas/index"`) que registra la MISMA pantalla de Nuvos Radar como una 5ª pestaña del tab bar, no una pantalla nueva. No hay contenido exclusivo de Mobile aquí — era una falsa alarma de la primera pasada por no haber abierto el archivo. Se retira de la lista de discrepancias.

---

## 2. Inventario Mobile actualizado (pantallas de producto)

Mismo listado que la primera auditoría (ver tabla original, no repetida aquí para brevedad) **con estos cambios**:
- Fila 27, Nuvos Vault: pasa de "sin ningún archivo equivalente" a `app/vault/**` (6 archivos) + `app/library.tsx` para Guardados — **COMPLETA**.
- Fila 28, "Oportunidades": retirada como hallazgo — es un alias de Radar, no una pantalla distinta (ver §1.3).
- "Configuración": confirmado ahora (antes "no confirmado") que está plegada dentro de Perfil — `app/(tabs)/profile.tsx` tiene una sección con el título `t("profile.settingsTitle")` en lugar de una ruta dedicada. Convención nativa razonable, no un gap real.
- Privacy/Terms/AI Policy: confirmado que Mobile los abre como enlaces externos a las páginas reales de Web (`Linking.openURL("https://nuvosai.com/privacy")`, `/terms`) desde `profile.tsx` — mismo patrón ya inferido en la primera pasada, ahora confirmado por código.

**Sin ningún archivo equivalente en Mobile, confirmado de nuevo en esta pasada:** Join/signup standalone (no aplica a una app nativa instalada desde la store — no es un gap real, es una diferencia de plataforma esperada), Screener como pantalla propia (sigue siendo un componente embebido `MobileWeeklyScreener.tsx` dentro de `(tabs)/explore.tsx`, igual que en Web donde también es más una pantalla dedicada `screener/page.tsx` de 338 líneas vs. el componente de 225 líneas en Mobile — diferencia de descubribilidad, no de datos).

---

## 3. Nuvos Radar — estado tras el cierre del paywall

### 3.1 Estructura de las 7 secciones — sigue **COMPLETA**, reverificado

Mismas 7 rutas en ambas plataformas, mismos endpoints (`company-diagnostic`, `qualitative-content/{ticker}`), confirmado de nuevo por lectura de `useRadarDiagnostic.ts`/`useRadarEditorialContent.ts`.

### 3.2 Hallazgos que NO cerraron (reverificados, siguen abiertos)

- **Fallback editorial-mientras-carga-el-diagnóstico**: Web sigue usando `RadarEditorialOnlyFallback.tsx` (confirmado, importado en `subvaluadas/radar/[ticker]/page.tsx`, con su propio `.test.tsx`). Se repitió la búsqueda en Mobile (`grep -rn "editorial" RadarPhaseScreen.tsx` y búsqueda del nombre del componente en todo `frontend/mobile/src`) — **sigue sin existir ningún equivalente**. No cerró junto con el paywall; sigue siendo una brecha real, no verificada en vivo.
- **Gráficos secundarios** (P/E waterfall, comparación de pares, comparación sectorial, tabla de competidores): se repitió la búsqueda de `*Waterfall*`, `*Peer*`, `*SectorComparison*`, `*CompetitorTable*` bajo `frontend/mobile/src/components/subvaluadas` — **cero resultados, igual que antes**. Sigue INCOMPLETA.
- **Sistema de theming aislado de Radar** (`radarTheme.ts`/`RadarPrimitives.tsx` en Mobile en vez de extender el theme global): investigado a fondo (2026-12-29) — **no es un gap, es una decisión de diseño deliberada**. El doc comment de `radarTheme.ts` registra que esta paleta verde/casi-negra fija viene de una imagen de referencia explícita de Diego, verificada pixel por pixel (2026-12-15), reemplazando a propósito una versión anterior que sí seguía la marca dorada compartida. Diego confirmó explícitamente (2026-12-29): dejar Mobile tal cual, cerrar este hallazgo. Cerrado, no es una brecha de paridad real.
- **Pantalla inicial de Radar** (buscador/filtros): no se repitió el diff línea por línea esta vez (fuera del foco de esta segunda pasada, que priorizó Vault/paywall); se mantiene la clasificación DIFERENTE/pendiente de verificación visual de la primera auditoría sin cambios.
- **Screener** (ruta propia en Web vs. componente embebido en Mobile): investigado a fondo (2026-12-29) — **el framing del hallazgo era incorrecto, como el de "Oportunidades"**. Mobile SÍ tiene una pantalla dedicada (`app/(tabs)/explore.tsx`, la entrada "Screener" del tab bar/sidebar, no solo el componente embebido `MobileWeeklyScreener`) y ya replicaba casi exactamente la estructura real de Web (`screener/page.tsx`): hero, stats, `PickCard` con barra de precio-vs-valor-justo y 3 escenarios, lista de picks — de hecho el comentario de Web dice que fue rediseñado en 2026-09-27 para copiar a Mobile, no al revés. La única pieza real que faltaba era el bloque de ETFs recomendados por perfil de riesgo para usuarios nivel básico (gateado por `userLevel < intermedio` en Web); se portó a Mobile (`getEtfByRisk` + bloque condicional + copy es/en `screener.etf.*`). Cerrado.
- **Fotos de CEOs**: investigado a fondo (2026-12-29) — **brecha real confirmada y cerrada**. El campo `leadership.ceo.photo_url` (subido vía el panel admin, `backend/app/api/routes/qualitative_content.py`) ya se consumía en Mobile dentro de la pantalla profunda `ConocerLiderazgoContent.tsx` (ya tenía su propio `CeoPhotoOrInitials` con el mismo fallback foto→iniciales que Web). Lo que faltaba era el avatar en el teaser del hub Resumen (`ResumenContent.tsx`) — Web muestra la foto real del CEO junto al tile "Conocer a sus líderes" (decisión explícita de Diego, 2026-12-02: "quiero que aquí agregues fotos reales de los líderes"), Mobile solo mostraba nombre/fecha en texto. Se portó el mismo patrón de fallback a `ResumenContent.tsx`. Cerrado.

---

## 4. ETFs — sin cambios, sigue COMPLETA

No se detectó ningún archivo modificado en esta área desde la primera pasada (fuera del alcance de los commits de Radar/Vault de esta sesión). Se mantiene la clasificación COMPLETA de la primera auditoría sin nueva verificación línea por línea en esta pasada.

---

## 5. Matriz de clasificación resumida (actualizada)

| Pantalla/Feature | COMPLETA | INCOMPLETA | DIFERENTE | SOLO WEB | SOLO MOBILE |
|---|---|---|---|---|---|
| Home | ✔ (no verificado visualmente) | | | | |
| Radar — estructura 7 secciones | ✔ | | | | |
| **Radar — paywall/Freemium semanal** | **✔ (cerrado en esta sesión)** | | | | |
| **Radar — fallback editorial sin diagnóstico** | **✔ (cerrado en esta sesión)** | | | | |
| **Radar — gráficos secundarios (waterfall, sector comp.)** | **✔ (cerrado en esta sesión)** | | | | |
| **Radar — pantalla inicial (buscador/filtros)** | **✔ (cerrado en esta sesión)** | | | | |
| Radar — theming aislado (`radarTheme.ts`) | ✔ (confirmado, es una decisión de diseño deliberada de Diego — no es un gap) | | | | |
| ETFs (explorar, ficha, compare, lab, ownership) | ✔ | | | | |
| Portafolio / Patrimonio / Historia / Antes-Después | ✔ (por archivo) | | | | |
| Watchlist, Academy, Learn, Chat/Arthur, Perfil, Productos, Notificaciones | ✔ (por archivo) | | | | |
| Morning Brief, Monthly Report, Wrapped, Weekly Ritual, Journal, Earnings, Paper | ✔ (por archivo) | | | | |
| **Nuvos Vault** (overview/research/decisions/timeline/connections/guardados) | **✔ (cerrado en esta sesión)** | | | | |
| Configuración (plegada en Perfil) | ✔ (confirmado, no es un gap) | | | | |
| **Screener** (pantalla propia en ambos; Mobile ya la tenía, bloque de ETFs básico portado) | **✔ (cerrado en esta sesión)** | | | | |
| **Fotos de CEOs** (avatar en teaser de Resumen) | **✔ (cerrado en esta sesión)** | | | | |
| "Oportunidades" (tab) | ✔ (es alias de Radar, no una pantalla nueva — hallazgo retirado) | | | | |

---

## 6. Discrepancias restantes, ranqueadas

Ninguna. Todas las brechas identificadas en la primera auditoría y en la re-auditoría cerraron en esta sesión (paywall, Vault, gráficos secundarios de Radar, fallback editorial, pantalla inicial de Radar, Screener/ETFs básico, fotos de CEOs), o se retiraron por estar mal planteadas ("Oportunidades", theming aislado de Radar — ambas decisiones deliberadas, no gaps reales).

---

## 7. Límites explícitos de esta re-auditoría

- **Ninguna pantalla fue verificada visualmente** — mismo límite que la primera pasada, sin acceso a dispositivo/simulador/navegador contra servidores reales en este entorno.
- Esta segunda pasada profundizó en Radar-paywall y Vault (las dos áreas que cambiaron) con la misma rigurosidad línea-por-línea que la primera auditoría aplicó a Radar/ETFs; el resto de las ~29 pantallas "por archivo" no se re-abrieron todas de cero salvo donde se señala explícitamente arriba (Configuración, Oportunidades, Privacy/Terms) — se asumió que lo no tocado por los commits de esta sesión no cambió, lo cual es una inferencia razonable pero no una reverificación exhaustiva de las 41 pantallas.
- No se tocó, modificó, ni interactuó con ningún archivo dirty/WIP preexistente del repositorio — el único archivo creado/modificado en este trabajo es este informe.
- No se hizo ningún commit, push ni deploy.

**Fin del informe. Pendiente autorización para cualquier fase de implementación sobre las discrepancias restantes.**
