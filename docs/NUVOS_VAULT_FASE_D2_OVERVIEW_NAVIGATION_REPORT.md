# Nuvos Vault — Fase D.2: Overview & Navigation — Reporte de cierre

## 1. Archivos creados y modificados

### Creados
- `frontend/web/src/app/vault/page.tsx` — la nueva pantalla Overview (landing de Vault).
- `frontend/web/src/app/vault/page.test.tsx` — 8 tests.
- `frontend/web/src/components/vault/VaultRelatedPanel.test.tsx` — 1 test.

### Movidos (contenido sin cambios de lógica, solo de ruta)
- `frontend/web/src/app/vault/page.tsx` → `frontend/web/src/app/vault/guardados/page.tsx` — el CRUD completo de `library_items` (crear/editar/eliminar/filtrar/buscar/vincular) que antes vivía en `/vault` ahora vive en `/vault/guardados`, intacto. Solo se agregó un botón "volver a Overview" en el encabezado y un comentario explicando el movimiento — ninguna función fue eliminada ni simplificada.

### Modificados
- `frontend/web/src/components/AppSidebar.tsx` — se agregó "Vault" (ícono `Archive`) a `MAIN_NAV`, apuntando a `/vault` (la nueva Overview). El sistema existente de orden arrastrable ya maneja la aparición de un nuevo ítem para usuarios con un orden guardado (lo agrega al final automáticamente).
- `frontend/web/src/components/vault/VaultRelatedPanel.tsx` — su deep link desde Portfolio/Radar (`?ticker=`) se actualizó de `/vault` a `/vault/guardados`, para no romper ese enlace existente al mover el CRUD de ruta.
- `frontend/web/src/i18n/locales/es.json` y `en.json` — se agregó `common.nav.vault` y el bloque `vault.overview.*` (títulos, copys de estados vacíos, labels de "ver todo") en ambos idiomas, en paralelo.

No se tocó backend, migraciones, Supabase, `/journal`, el modelo Premium, ni Mobile.

## 2. Descripción de la nueva experiencia

`/vault` es ahora la pantalla Overview: "la memoria financiera personal del usuario". Consume exclusivamente `vaultApi.getOverview()` (Fase C/C.1) y muestra, en una columna vertical de tarjetas limpias (sin grid denso, sin gradientes decorativos):

1. **Encabezado** — "Nuvos Vault" + subtítulo breve.
2. **Actividad reciente** — hasta 5 eventos (`recent_activity`), con título, descripción, badge de módulo de origen y ticker.
3. **Mis tesis** — hasta 5 tesis personales activas (`active_theses`), con ticker y versión; nunca mezcla esto con `nuvos_draft` (que es global, no personal — ese campo ni siquiera existe en esta respuesta).
4. **Mis decisiones** — hasta 5 decisiones (`recent_decisions`), con acción (reutiliza las etiquetas ya existentes `diarioDecisiones.actions.*`), ticker, precio si existe, fecha.
5. **Mis metas** — hasta 5 metas financieras (`financial_goals`), con etiqueta, monto objetivo si existe, badge de meta principal.
6. **Guardados** — vista previa de hasta 5 `saved_items`, con badge de tipo, ticker si existe y título; el botón "Administrar Guardados" lleva a `/vault/guardados` (el CRUD completo) y **siempre está visible**, incluso si la vista previa de esta sección falla (`available:false`) — la administración real nunca depende de la salud de la Overview.

Cada sección distingue sus tres estados reales según el contrato del backend:
- **No disponible** (`available:false`) → `UnavailableState` (tono discreto, sin botón).
- **Vacío real** (`items:[]`, `available:true`) → `EmptyState` (copy propio por sección).
- **Poblado** → lista de items reales, sin inventar ningún campo.

Si `complete:false`, aparece un aviso discreto ("Algunas secciones no se pudieron cargar en este momento...") sin impedir que el resto de la página se muestre — nunca se presenta una Overview degradada como completa.

Un fallo total de la petición (no solo de una fuente) muestra `ErrorState` con botón "Reintentar" que vuelve a llamar `vaultApi.getOverview()`.

### Navegación
- "Vault" ahora es una entrada principal del sidebar (antes solo vivía como enlace de descubrimiento en Perfil, el cual sigue funcionando igual).
- Las secciones Actividad/Tesis/Decisiones enlazan a `/journal` (Bitácora) — decisión deliberada: Timeline, Research y Decisions **no tienen pantalla propia en Vault todavía** (eso es D.3+), y `/journal` ya implementa esas tres vistas de forma completamente funcional. No se creó ninguna ruta nueva `/vault/timeline`, `/vault/research` ni `/vault/decisions` esta fase — se prefirió enlazar a lo que ya funciona en vez de crear una ruta vacía.
- "Mis metas" enlaza a `/profile/edit` (donde ya se administran las metas financieras).
- "Guardados" enlaza a `/vault/guardados` (el CRUD completo, movido, no reemplazado).
- Connections sigue sin ser un tab principal — no se tocó.
- `/journal` no fue modificado, ni redirigido, ni retirado.

## 3. Pruebas nuevas y resultados

- `src/app/vault/page.test.tsx` — 8/8 ✅: loading inicial; error de página completa + reintento exitoso; `EmptyState` para una sección vacía y disponible (nunca confundida con error); `UnavailableState` distinto de `EmptyState` cuando `available:false`; aviso degradado solo cuando `complete:false`; render de secciones pobladas sin inventar campos; navegación correcta a `/journal`, `/profile/edit` y `/vault/guardados` desde cada "ver todo"; el botón de Guardados sigue siendo alcanzable aunque su propia vista previa esté `available:false`.
- `src/components/vault/VaultRelatedPanel.test.tsx` — 1/1 ✅: el deep link con `?ticker=` apunta a `/vault/guardados`, no al antiguo `/vault`, confirmando que el movimiento de ruta no rompió ese enlace existente.

## 4. Resultado de TypeScript

`npx tsc --noEmit -p tsconfig.json`: limpio, 0 errores.

## 5. Resultado de regresión de frontend

`npx vitest run` (excluyendo los dos focos pre-existentes y no relacionados ya documentados en el reporte de D.1: colisión de glob Playwright/Vitest en `audit-e2e/`, y el mock roto de `useAuthStore` en `radarEditorialFallback.test.tsx`):

**63/63 archivos de prueba, 1262/1262 tests pasando** (1253 heredados de D.1 + 9 nuevos de esta fase). No se investigó ni se tocó ninguno de los 14 fallos pre-existentes documentados en D.1 — ninguna evidencia de que esta fase los haya causado.

Se observó un `AggregateError` de red impreso en la consola durante la corrida completa (un intento de red real sin mockear en algún test no relacionado con Vault, mismo patrón ya documentado en memoria de sesiones anteriores de este proyecto) — no hizo fallar ningún test y no proviene de ningún archivo tocado en esta fase.

## 6. Confirmación de que Guardados y `/journal` siguen funcionando

- `/journal`: cero cambios — confirmado vía `git status` (ningún archivo bajo `src/app/journal/` aparece modificado).
- Guardados: el CRUD completo (crear, editar, eliminar, buscar, filtrar, vincular) se movió sin alterar su lógica a `/vault/guardados/page.tsx`; `tsc` limpio confirma que no quedó ninguna referencia rota, y el único punto externo que enlazaba a la ruta antigua (`VaultRelatedPanel.tsx`) fue actualizado y tiene test propio verificándolo.

### Limitación declarada
No se generaron capturas de pantalla de Overview en desktop/móvil: hacerlo habría requerido levantar el backend y autenticarse con una sesión real (Overview redirige a `/login` sin sesión), lo cual excede el alcance de esta verificación (no se usaron credenciales reales ni se levantó infraestructura de producción). La validación aquí es por TypeScript + pruebas de comportamiento (render, estados, navegación) en vez de captura visual — declarado explícitamente en vez de omitido.

## 7. Problemas pendientes y recomendaciones para D.3

- El resaltado de "activo" en el sidebar para Vault usa coincidencia exacta de `pathname` (mismo patrón ya existente para `/subvaluadas`), por lo que no se resalta visualmente cuando el usuario está en `/vault/guardados`. Es un detalle cosmético preexistente en el patrón del sidebar, no introducido por esta fase de forma distinta a como ya ocurre con otras secciones con subrutas.
- Cuando D.3 construya las pantallas nativas de Timeline/Research/Decisions dentro de Vault, los enlaces "Ver en Bitácora" de Overview deben actualizarse para apuntar a esas nuevas rutas en vez de `/journal` — están todos centralizados en un solo punto (`goToJournal` en `vault/page.tsx`), así que el cambio será localizado.
- Igual que se señaló en D.1: `useCursorPage` no recarga solo si cambia la identidad de `fetchPage`; cualquier pantalla D.3 que use filtros deberá llamar `reload()` explícitamente.
- No se identificó ninguna incompatibilidad entre el diseño de Overview y los contratos reales de Fase C/C.1.

Fase D.2 completa. Sin autorización para D.3 — quedo a la espera de revisión.
