# Nuvos Vault — Fase D.3: Timeline — Reporte de cierre

## 1. Archivos creados y modificados

### Creados
- `frontend/web/src/app/vault/timeline/page.tsx` — la nueva pantalla Timeline.
- `frontend/web/src/app/vault/timeline/page.test.tsx` — 7 tests.
- `frontend/web/src/components/vault/VaultEventConnections.tsx` — panel contextual de Connections para un evento.
- `frontend/web/src/components/vault/VaultEventConnections.test.tsx` — 6 tests.
- `docs/screenshots/vault_d3_timeline/` — 3 capturas (ver sección 3).

### Modificados
- `frontend/web/src/app/vault/page.tsx` — el enlace "Ver todo" de "Actividad reciente" ahora apunta a `/vault/timeline` (antes `/journal`); "Mis tesis" y "Mis decisiones" siguen en `/journal` hasta que D.4/D.5 les construyan pantalla propia.
- `frontend/web/src/app/vault/page.test.tsx` — se actualizó la prueba de navegación para reflejar ese cambio de destino.
- `frontend/web/src/components/AppSidebar.tsx` — se corrigió el resaltado "activo" de Vault para que funcione con `pathname.startsWith("/vault")` (antes solo coincidencia exacta), cubriendo `/vault/guardados` y `/vault/timeline`. Cambio aislado a `href === "/vault"` — ningún otro ítem del sidebar cambió su comportamiento. Se documentó explícitamente, con comentario, por qué Vault **no** recibió un `children` tipo Patrimonio (el renderer genérico del sidebar usa un único estado compartido `patrimonioOpen` para cualquier ítem expandible — agregarle children a Vault habría hecho que se abriera/cerrara en conjunto con Patrimonio en vez de independientemente; es una limitación real del patrón actual, no algo para resolver en esta fase).
- `frontend/web/src/i18n/locales/es.json` y `en.json` — se agregó el bloque `vault.timeline.*` completo (títulos, filtros, las 8 etiquetas de `event_type` reales, las 5 etiquetas de `entity_type` reales, copys de Connections), y se actualizó `vault.overview.sections.activity.viewAll` de "Ver en Bitácora"/"View in Journal" a "Ver línea de tiempo"/"View timeline".

No se tocó backend, migraciones, Supabase, el modelo Premium, `/journal`, ni Mobile.

## 2. Descripción de la nueva Timeline

`/vault/timeline` consume exclusivamente `vaultApi.getTimeline()` (el endpoint nuevo `/api/vault/timeline`, nunca `/api/graph/timeline`, que sigue siendo exclusivo de `/journal`) sobre `useCursorPage<VaultEvent>` de Fase D.1.

**Estructura:**
- Encabezado con ícono, título y subtítulo, y enlace de regreso a Overview.
- Barra de filtros: texto libre para ticker (debounced 300ms), chips para `event_type` (los 8 valores reales que el backend efectivamente escribe — confirmados con `grep` sobre cada `log_vault_event()` del backend, no inventados), y un `<select>` más discreto para `entity_type` (los 5 valores reales que esas mismas llamadas usan).
- Cronología agrupada por día (Hoy / Ayer / fecha completa) — el agrupado es puramente de presentación: la consulta ya llega ordenada `occurred_at desc, id desc` desde el backend, así que agrupar nunca reordena nada.
- Cada evento: ícono por tipo, título (ya humano-legible, generado por el backend — p. ej. "Decisión registrada: buy MSFT"), descripción opcional, badges de tipo y ticker, hora.
- "Cargar más" al final, oculto cuando no hay más páginas; un fallo en una página posterior no borra lo ya cargado, muestra un aviso de error con reintento (ver Problemas pendientes).

**Filtros y paginación:** cualquier cambio de filtro llama `reload()` del hook explícitamente — reinicia lista, cursor y dispara una nueva primera consulta, sin conservar resultados del filtro anterior. `loadMore` se apoya en la deduplicación por id que ya trae `useCursorPage` desde D.1.

**Connections contextual:** cuando un evento tiene `entity_type`/`entity_id` identificables, aparece un enlace discreto "Ver relaciones" que expande un panel inline (no una pantalla nueva — Connections sigue sin ser un tab, por decisión de D.1) y hace una llamada perezosa a `vaultApi.getConnections()` solo al abrirse por primera vez.

Esto **no** se ofrece para todos los eventos con `entity_type`: `vault_events` guarda `"financial_goal"` (no `"goal"`) para metas y `"investment_graph_event"` para watchlist/valuación — ninguno de los dos coincide con `vault_connections_service.ALLOWED_ENTITY_TYPES` (`library_item`, `thesis_version`, `goal`, `investment_decision`), confirmado leyendo el backend real. Forzar esos dos tipos haría que el backend respondiera 400. Por eso "Ver relaciones" solo aparece para `library_item`, `thesis_version` e `investment_decision` — exactamente "cuando exista una entidad identificable y compatible con el backend", tal como pedía la autorización.

`entity: null` (la respuesta del backend no distingue "no existe" de "no es tuya") se muestra como un texto neutro "Sin información adicional disponible.", nunca como error.

## 3. Capturas

Generadas localmente, sin backend real ni credenciales: se sembró `localStorage["auth-store"]` con la forma exacta que usa el `persist` de `useAuthStore` (`{state:{userId, isAuthenticated:true}, version:0}`) y se interceptaron las llamadas de red vía Playwright (`/api/vault/timeline` y `/api/vault/connections` con datos de prueba controlados; el resto de `/api/*` con una respuesta vacía `{}`, que el resto de la UI ya tolera por diseño). Ningún dato real ni infraestructura de producción fue usado.

- `docs/screenshots/vault_d3_timeline/timeline_desktop.png` — escritorio, 1440×950.
- `docs/screenshots/vault_d3_timeline/timeline_desktop_connections.png` — mismo estado con el panel de Connections abierto en el primer evento.
- `docs/screenshots/vault_d3_timeline/timeline_mobile.png` — móvil, 390×844.

Confirmado visualmente: agrupado Hoy/Ayer/fecha correcto, chips de filtro envuelven bien, "Ver relaciones" solo aparece en los 3 eventos con entidad compatible (no en Valuación ni en Watchlist), diseño responsive limpio sin saturación.

## 4. Pruebas nuevas

- `src/app/vault/timeline/page.test.tsx` — 7/7 ✅: loading inicial; EmptyState sin filtros (copy distinto al filtrado); ErrorState + reintento en un fallo de primera carga (nunca confundido con lista vacía); agrupado correcto Hoy/Ayer/fecha anterior; el gating de "Ver relaciones" (exactamente 1 de 3 eventos con `entity_type` no compatible debe mostrarlo); el cambio de filtro reinicia la lista en vez de acumular; "Cargar más" acumula sin duplicar un evento que se repite entre páginas.
- `src/components/vault/VaultEventConnections.test.tsx` — 6/6 ✅: no hace fetch hasta abrirse; fetch perezoso una sola vez (no se repite al cerrar/reabrir); `entity: null` como mensaje neutro, nunca error; lista de relaciones vacía con entidad existente; ambas formas de link (`VaultLink` y `VaultLinkReverseItem`) se describen correctamente y de forma distinta; fallo de red muestra el mensaje de error.
- `src/app/vault/page.test.tsx` — ajustada (no nueva) para reflejar que "Actividad reciente" ahora navega a `/vault/timeline`.

## 5. Resultado de TypeScript

`npx tsc --noEmit -p tsconfig.json`: limpio, 0 errores.

## 6. Resultado de regresión

`npx vitest run` (excluyendo los mismos dos focos pre-existentes y no relacionados ya documentados en D.1/D.2: colisión de glob Playwright/Vitest en `audit-e2e/`, y el mock roto de `useAuthStore` en `radarEditorialFallback.test.tsx` — ninguno de los dos tocado ni investigado esta fase, sin evidencia de que esta fase los haya causado):

**65/65 archivos de prueba, 1275/1275 tests pasando** (1262 heredados de D.1/D.2 + 13 nuevos de esta fase).

## 7. Confirmación de que `/journal` sigue funcionando

Cero cambios — confirmado vía `git status` (ningún archivo bajo `src/app/journal/` aparece modificado). Los enlaces externos que todavía dependen de esa ruta (p. ej. el acceso de descubrimiento desde Perfil) siguen intactos.

## 8. Problemas pendientes y recomendaciones para D.4

- **Limitación conocida del hook (`useCursorPage`), no introducida por esta fase:** si `loadMore` (página 2+) falla, el hook marca `error` y `hasMore:false` permanentemente — la única recuperación es `reload()`, que reinicia desde la página 1 en vez de reintentar solo la página fallida. Se optó por no modificar el hook esta fase (no estaba en el alcance autorizado de D.3, y D.1 ya lo dejó aprobado tal cual); Timeline maneja esto mostrando los eventos ya cargados más un aviso de error con botón de reintento, documentado en el propio código.
- La ventana "activa" del sidebar se corrigió para Vault en general (`startsWith("/vault")`), pero Vault sigue sin tener `children` propios en el sidebar (ver comentario en `AppSidebar.tsx`); si D.4/D.5 quieren una navegación con sub-ítems reales entre Overview/Timeline/Research/Decisions/Guardados, habrá que generalizar primero el patrón de `patrimonioOpen` (hoy es un único booleano compartido, no uno por ítem) — identificado, no resuelto, por estar fuera del alcance de esta fase.
- Cuando D.4 construya Research como pantalla propia, su enlace desde Overview deberá actualizarse igual que se hizo aquí con Timeline (el patrón ya quedó establecido).
- No se identificó ninguna incompatibilidad entre el diseño de Timeline y los contratos reales de Fase C/C.1.

Fase D.3 completa. Sin autorización para D.4 — quedo a la espera de revisión.
