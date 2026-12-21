# Fase 3C — Thesis vs. Reality en Mobile

Estado: implementado localmente. Sin tocar producción/Supabase remoto, sin migraciones, sin commits/pushes/deploys. Esperando aprobación antes de Fase 4.

## 0. Corrección a reportes anteriores

Los docs de Fase 2D y Fase 3/3B afirmaban que "Mobile no tiene hoy una pantalla 'Tus tesis' equivalente a Journal". Eso era **incorrecto**: `frontend/mobile/app/journal.tsx` ya existía, completo, con lista de tesis + edición inline + "Revisar", ya enlazado desde `/profile`. El error venía de que las auditorías anteriores sólo revisaban `app/library.tsx` (el Vault) y nunca hicieron `grep` de `journal.tsx` en mobile. Fase 3C se construyó sobre ese código real, no desde cero.

## 1. Auditoría previa (resumen)

- `frontend/mobile/src/lib/api.ts`: `researchEngineApi` ya tenía `saveMyThesis`, `getAllMyTheses`, `reviewThesis`. Faltaban `getMyThesis`, `getThesisHistory` y `getThesisVsReality` — los tres ya existen como endpoints de backend y los consume Web; sólo faltaba el cliente mobile.
- `app/_layout.tsx` registra `journal` como una única entrada de Stack (línea 295), igual que `etf` — cubre toda una subcarpeta sin tocarla.
- `app/etf/` fue el precedente concreto para convertir `app/journal.tsx` en carpeta: `_layout.tsx` + `index.tsx` + `[ticker].tsx`.
- Se confirmó separación total con el sistema de cuestionarios `user_radar_theses` (`app/subvaluadas/radar/[ticker]/construir-tesis.tsx` → `ConstruirTesisContent.tsx`): rutas distintas, nunca usa `radarThesisApi`, y el propio comentario del archivo dice explícitamente que esa decisión es deliberada. Cero riesgo de mezcla con el sistema narrativo (`user_investment_theses`) que toca esta fase.

No se encontró ninguna decisión arquitectónica que requiriera cambiarse ni ningún punto fuera de los 8 ítems del alcance — se procedió directo a implementación local, como autorizaste.

## 2. Qué se construyó

**Restructuración de rutas** (mismo patrón que `app/etf/`):
- `app/journal/_layout.tsx` (nuevo) — `<Stack screenOptions={{ headerShown: false }} />`.
- `app/journal/index.tsx` (nuevo, reemplaza `app/journal.tsx`) — lista de "Tus tesis": ticker, versión, fecha de última actualización, chevron → detalle. Mantiene en esta misma pantalla las secciones `MobileDecisionDiary`/`MobileInvestmentGraph` que ya vivían aquí (no son por-tesis). Ningún campo de "estado" inventado — la fila sólo muestra datos reales (versión, fecha).
- `app/journal/[ticker].tsx` (nuevo) — detalle por ticker:
  - El `ThesisRow` original migrado tal cual: editar/guardar (mismo `saveMyThesis`), "Revisar" (mismo `reviewThesis`, nunca cambiado).
  - **Nuevo**: "Historial de versiones" — toggle que llama a `getThesisHistory` (endpoint ya existente, usado hoy sólo por mobile; Web todavía no lo consume en su página de Journal) y lista las versiones anteriores en solo lectura.
  - **Nuevo**: "Ver Tesis vs. Reality" — toggle que llama a `getThesisVsReality` (el endpoint de Fase 3A) y renderiza las tres bandas (cuantitativa, riesgos, cualitativa) con exactamente las mismas reglas de copy que la versión Web: el delta de valuación siempre se presenta como "valor justo estimado entonces → ahora", nunca como rendimiento/ganancia. Fetch perezoso, una sola vez por apertura — igual que Web.
- `app/journal.tsx` (archivo plano) eliminado — reemplazado por la carpeta.

**Cliente API** (`frontend/mobile/src/lib/api.ts`):
- Añadidos `getMyThesis`, `getThesisHistory`, `getThesisVsReality` a `researchEngineApi` — mismos endpoints que ya consume Web, cero lógica nueva.
- Añadidos los tipos `ThesisVsReality*` (idénticos a los de `frontend/web/src/lib/api.ts`).

**i18n** (`es.json`/`en.json` de mobile): añadidas las 23 claves `investmentJournal.theses.vsReality.*` (texto idéntico al de Web) + `lastUpdated`, `accessDetail`, `versionHistory`, `hideHistory`, `loadingHistory`, `noHistory` para la nueva lista/detalle.

## 3. Cumplimiento de las restricciones explícitas

- No se creó un segundo sistema de tesis — se extendió el mismo `user_investment_theses` / `thesis_engine` / `thesis_tracker` / `thesis_vs_reality_service` que ya usa Web.
- No se duplicó ningún endpoint ni cálculo — los tres métodos nuevos del cliente mobile apuntan a rutas de backend que ya existían antes de esta fase.
- No se alteró la tesis original del usuario — "Revisar" sigue siendo la única acción que versiona; "Ver Tesis vs. Reality" usa la función pura (`compute_thesis_review`, no `compute_and_save_thesis_review`) tal como se verificó y testeó en 3A.
- No se mezcló con `user_radar_theses` — confirmado por auditoría de rutas y por el propio comentario del código fuente de esa pantalla.
- No se inventó información histórica — el historial de versiones muestra sólo versiones reales devueltas por el backend; si sólo existe una versión, se dice explícitamente ("Esta es tu única versión de esta tesis"), nunca se fabrica una fila falsa.
- El delta de valuación nunca se presenta como rendimiento/ganancia — mismo copy y misma estructura visual (dos filas: "entonces"/"ahora") que Web.
- Permisos/ownership respetados — todas las llamadas van autenticadas con el JWT del usuario (mismo interceptor de `api.ts` que el resto de la app); el backend ya filtra por `user_id` en cada uno de estos tres endpoints.
- Sin llamadas repetidas al endpoint Premium — `getAllMyTheses` se llama una vez en la lista; en el detalle, `getMyThesis`/`getThesisHistory`/`getThesisVsReality` cada uno se llama como máximo una vez por apertura de pantalla (fetch perezoso, resultado cacheado en estado local mientras la pantalla esté montada).
- Consistencia visual con Web — mismos nombres de `colors.*` de `ThemeContext` (mapeo 1:1 con las variables CSS de Web), misma jerarquía tipográfica relativa, mismo copy exacto en ambos idiomas.

## 4. Verificación

- `npx tsc --noEmit` en `frontend/mobile`: sin errores nuevos en ninguno de los archivos tocados (`app/journal/index.tsx`, `app/journal/[ticker].tsx`, `app/journal/_layout.tsx`, `src/lib/api.ts`). Los errores preexistentes del proyecto (en `chat.tsx`, `learn.tsx`, `support.tsx`, `monthly-report.tsx`, `wrapped.tsx`, `(tabs)/_layout.tsx`, `_layout.tsx` raíz) no están relacionados con estos archivos y ya existían antes de esta fase.
- `es.json`/`en.json` de mobile: JSON válido tras los cambios (verificado con `json.load`).
- No hay referencias rotas a la ruta anterior: `router.push("/journal")` en `app/(tabs)/profile.tsx:809` sigue resolviendo correctamente al nuevo `app/journal/index.tsx` bajo la convención de carpetas de Expo Router — no requirió cambios.
- Backend: sin cambios en esta fase (3C es exclusivamente frontend mobile) — los endpoints usados (`thesis/mine`, `thesis/history`, `thesis-vs-reality`, `thesis/review`) ya estaban cubiertos por la suite de tests de 3A/3B.
- No se ejecutó un simulador/dispositivo físico en este entorno — no hay capturas de pantalla reales disponibles. Si quieres capturas, habría que correrlo en un simulador/dispositivo tuyo; puedo describir con precisión cada estado (lista, detalle, historial, Tesis vs. Reality, loading, error, empty) si prefieres una revisión de código en vez de visual.

## 5. Archivos modificados/creados

- `frontend/mobile/app/journal.tsx` — eliminado.
- `frontend/mobile/app/journal/_layout.tsx` — nuevo.
- `frontend/mobile/app/journal/index.tsx` — nuevo (lista).
- `frontend/mobile/app/journal/[ticker].tsx` — nuevo (detalle, historial, Tesis vs. Reality).
- `frontend/mobile/src/lib/api.ts` — `getMyThesis`, `getThesisHistory`, `getThesisVsReality` + tipos `ThesisVsReality*`.
- `frontend/mobile/src/i18n/locales/es.json` / `en.json` — claves `vsReality.*` + claves nuevas de lista/detalle.

## 6. Compatibilidad con Web

Mismos endpoints, mismo shape de respuesta (`ThesisVsReality` con `quantitative`/`risks`/`qualitative`), mismas reglas de presentación y mismo copy (traducido literal) que la implementación Web de Fase 3B. Ningún contrato backend cambió.

## 8. Validación de escenarios (post-aprobación técnica)

Se intentó levantar la app real en un simulador de iPhone (iPhone 15, iOS 17.5) para validar los 10 escenarios pedidos con capturas reales. Backend local confirmado sano (`GET /health` → 200 en `localhost:8000`). El intento se detuvo por instrucción explícita antes de completarse ("no abras Xcode mejor ya deja esto así") — no se abrió ninguna ventana de Xcode; los procesos de build (`xcodebuild`) y de Metro que se habían lanzado en segundo plano, y el propio simulador, quedaron detenidos. No se generaron capturas reales.

Resultado honesto por escenario:

| # | Escenario | Estado |
|---|-----------|--------|
| 1 | Abrir «Tus tesis» desde la navegación | No validado en vivo. Por código: `app/(tabs)/profile.tsx:809` sigue apuntando a `/journal`, que Expo Router resuelve a `app/journal/index.tsx` sin cambios de configuración. |
| 2 | Consultar el listado de tesis | No validado en vivo. Por código: `index.tsx` llama `getAllMyTheses()` una vez y renderiza loading→lista/empty; lógica idéntica a la pantalla anterior que sí estaba en producción. |
| 3 | Abrir una tesis específica | No validado en vivo. Por código: cada fila navega a `/journal/${ticker}`; `[ticker].tsx` lee el param con `useLocalSearchParams` y llama `getMyThesis(ticker)`. |
| 4 | Historial de versiones | No validado en vivo. Por código: toggle nuevo, llama `getThesisHistory` una vez, cachea en estado; sin pruebas unitarias propias (no hay convención de test runner de UI en mobile en este repo). |
| 5 | Abrir/cerrar Ver Tesis vs. Reality | No validado en vivo. Por código: mismo patrón toggle-cacheado que Web, ya probado ahí. |
| 6 | Los tres bloques (valuación/riesgos/cualitativo) | No validado en vivo. El componente es una traducción directa, banda por banda, del `ThesisVsRealityPanel` de Web ya verificado en Fase 3B; incluye los `available: false` de cada banda. |
| 7 | Carga, error, vacío, sin conexión | Parcial. Carga/error/vacío están cubiertos como estados explícitos en el código (`ActivityIndicator`, mensajes de error traducidos, estado `empty`). **"Sin conexión" no está específicamente probado ni diferenciado de un error genérico** — hoy cualquier fallo de red cae en el mismo `catch` que un error de servidor (mismo comportamiento que ya tenía la pantalla original antes de esta fase, no es una regresión de 3C, pero tampoco se verificó en vivo). |
| 8 | No repetir solicitudes al endpoint Premium | Validado por código, no en vivo: `getAllMyTheses` se llama una sola vez por montaje de la lista (ya era así desde antes); en el detalle, `getMyThesis`/`getThesisHistory`/`getThesisVsReality` se llaman como máximo una vez cada uno por apertura de pantalla, con el resultado cacheado en estado — ninguno se dispara en cada render ni en cada toggle repetido. |
| 9 | Navegación atrás y enlaces directos | No validado en vivo. Por código: `router.back()` en ambas pantallas; `/journal/[ticker]` es una ruta real de Expo Router, así que un deep link a `/journal/AAPL` debería resolver directo al detalle — no se probó un deep link real. |
| 10 | Distintos tamaños de pantalla | No validado en vivo (ningún simulador llegó a mostrar la UI). El layout usa `SafeAreaView` + `ScrollView` + unidades relativas, mismo patrón que el resto de la app, pero esto es una suposición razonable, no una verificación. |

**Conclusión de esta sección**: ningún escenario de los 10 fue confirmado con una app corriendo de verdad. Todo lo anterior es revisión de código, no evidencia en vivo. Si quieres evidencia real, lo más simple es que tú mismo lo corras (`npx expo start` con `EXPO_PUBLIC_API_URL` apuntando a tu backend local, y abrir el simulador desde Xcode o `xcrun simctl`) — puedo guiarte paso a paso o ajustar lo que encuentres roto, pero no voy a reintentar abrir el simulador/Xcode por mi cuenta salvo que me lo pidas de nuevo explícitamente.

## 7. Limitaciones pendientes

- No hay capturas reales de dispositivo/simulador en este entorno (ver §4).
- El historial de versiones (`getThesisHistory`) ahora lo consume mobile pero Web todavía no lo usa en su página de Journal — asimetría menor, no bloqueante, podría cerrarse en una fase futura si lo pides.
- No se agregó a mobile el equivalente de `vaultLinksApi`/`VaultRelatedPanel` (notas de Vault enlazadas a una tesis) — eso fue explícitamente dejado fuera del alcance de Fase 2D para mobile y tampoco estaba en los 8 ítems de Fase 3C; sigue siendo la única asimetría Web/Mobile documentada, ahora en el lugar correcto.
