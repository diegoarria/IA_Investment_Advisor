# Nuvos Financial Intelligence Graph — Fase 2B: Web UI del Vault

Estado: **completa, local, esperando aprobación.** Sin cambios de backend,
Supabase, producción, commits, pushes ni deploys.

## 1. Resumen ejecutivo

Fase 2B construye la primera pantalla Web real sobre el contrato de backend
de Fase 1/2A: `/vault`, accesible desde Perfil → "Vault" (mismo patrón de
link de descubrimiento que `/journal`, no un ítem nuevo del sidebar
principal — consistente con cómo Bitácora se integró).

Es, además, el **primer escritor Web real** de `library_items`: hasta hoy
solo la pantalla de notas de mobile escribía ahí (y solo `item_type='note'`).
La pantalla Web permite crear/editar/eliminar cualquiera de los 6
`item_type` existentes, con búsqueda, filtros por tipo y por ticker
(incluyendo tickers en `entity_refs`), y paginación — todo contra endpoints
que ya existían y ya estaban probados (Fase 1 + Fase 2A, 50 tests pasando).

## 2. Qué se construyó

- `frontend/web/src/app/vault/page.tsx` (nuevo) — la pantalla:
  - Header con título/subtítulo i18n y botón "Nuevo elemento".
  - Buscador con debounce (300ms) sobre `q` del backend.
  - Chips de filtro por `item_type` y por ticker, poblados por
    `GET /api/library/facets` (nunca una lista decorativa fija).
  - Lista paginada (20 por página, "Cargar más") con estados reales de
    loading/empty/error — sin datos simulados.
  - Crear: formulario con `item_type` (solo en creación — PATCH no permite
    cambiarlo, igual que el backend), título, cuerpo, ticker principal y
    tickers adicionales (`entity_refs`, parseados de un campo
    separado por comas, deduplicados y en mayúsculas antes de enviarse —
    la validación real sigue ocurriendo en el backend).
  - Editar: título, cuerpo y `entity_refs` (mismo campo que `PATCH` acepta;
    `item_type` y `ticker` no son editables, igual que el backend).
  - Eliminar: confirmación inline (sin `window.confirm`), con manejo de
    error real si el DELETE falla.
  - Cada ítem muestra sus badges de tipo y tickers (principal + `entity_refs`)
    y su fecha de creación localizada.

- `frontend/web/src/lib/api.ts` (modificado) — nuevo `libraryApi` (`list`,
  `facets`, `get`, `create`, `update`, `remove`) con tipos `VaultItem` /
  `VaultItemType` / `VaultEntityRef`, siguiendo exactamente la convención
  existente (`api.get/post/patch/delete` sobre el cliente axios con cookies,
  mismo estilo que `watchlist`/`graphApi`/`researchEngineApi`). No se agregó
  `vaultLinksApi` todavía — no hay ninguna pantalla que lo use aún (ver
  sección 5), y añadir un cliente sin llamador real habría sido código sin
  consumidor, contrario a la regla de no dejar funcionalidad a medias.

- `frontend/web/src/app/profile/page.tsx` (modificado) — una tarjeta de
  descubrimiento "Vault" → `/vault`, insertada justo después de la de
  Bitácora, con el mismo componente visual (icono, título, subtítulo,
  chevron) que ya usa Bitácora.

- `frontend/web/src/i18n/locales/es.json` y `en.json` (modificados) — nueva
  clave de nivel superior `vault` con todos los textos de la pantalla
  (título/subtítulo, placeholders, botones, estados vacíos/error, plural de
  conteo de ítems). Ningún texto está hardcodeado en el componente.

## 3. Decisiones de diseño

- **Paleta y componentes compartidos**: se usó el sistema de diseño ya
  establecido en el resto de la app (`var(--bg)`, `var(--text)`,
  `var(--accent-l)` — verde, `var(--card)`, `var(--raised)`, `var(--border)`,
  `var(--muted)`, `var(--sub)`) y los primitivos ya existentes
  (`Card`, `SectionHeader`, `Badge` de `@/components/ui`), en vez de
  introducir un sistema visual paralelo. El prompt maestro pedía una
  paleta verde sobre fondo oscuro, minimalista — eso es exactamente lo que
  ya existe en `globals.css` (`--accent-l: #00e887` en dark, `#00b96d` en
  light); usar las variables reales en vez de hardcodear `#16a34a`/`#020c06`
  mantiene consistencia Web/Mobile (principio E del prompt maestro) en vez
  de crear una paleta nueva que solo viviera en esta pantalla.
- **No se agregó a la navegación principal** (`AppSidebar`): se siguió el
  precedente explícito de `/journal` (comentado en el propio código de
  `AppSidebar.tsx`: "Bitácora... deliberately NOT a sidebar item"), para no
  decidir unilateralmente una reestructuración de navegación que no fue
  pedida.
- **vault_links no se expone en esta pantalla todavía** (ver sección 5) —
  decisión deliberada, no un olvido.

## 4. Verificación

- `npx tsc --noEmit` sobre todo `frontend/web`: **0 errores** (antes y
  después de los cambios).
- `npx next build`: build de producción completo sin errores; `/vault`
  aparece listado como ruta estática (6.08 kB, dentro del rango normal de
  cualquier otra pantalla de la app, p. ej. `/watchlist` 14.8 kB,
  `/journal` 9.85 kB).
- Los 50 tests de backend de Fase 1 + Fase 2A (`test_library_entity_refs`,
  `test_library_ownership_and_contract`, `test_library_search_and_facets`,
  `test_vault_links_service`, `test_fase1_migrations_shape`) se
  re-ejecutaron: **50 passed** — ningún cambio de backend en este incremento,
  esto es solo confirmación de que nada se rompió.
- No se pudo probar la pantalla en un navegador real contra un backend vivo
  en este entorno (sin Postgres/Supabase local accesible, ver reportes de
  Fase 1). La verificación hecha es: compilación TypeScript estricta,
  build de producción de Next.js, y lectura manual del código contra el
  contrato exacto de la API (tipos de request/response calcados de
  `library.py`). Queda como pendiente explícito una prueba manual en
  navegador una vez haya un backend accesible.

## 5. Pendientes / explícitamente fuera de alcance de 2B

- **vault_links (relaciones) no tiene UI todavía.** No existe en ningún
  lado de la app una forma de elegir "qué versión de tesis" o "qué meta
  financiera" vincular — construir ese selector ahora habría significado
  inventar una interacción sin un flujo real detrás, lo cual viola la regla
  de "no botones vacíos / no UI decorativa" del prompt maestro. Esto queda
  para Fase 2D, tal como se acordó en el desglose original de Fase 2
  (2A backend ✅, 2B Web ✅, 2C Mobile, 2D relaciones + historial de
  versiones de tesis visible en Portfolio/Radar/Vault).
- **Mobile (Fase 2C)** sigue teniendo solo la pantalla de notas original
  (`item_type='note'` únicamente) — no se tocó mobile en este incremento.
- Prueba manual en navegador contra un backend vivo (bloqueada por la
  misma falta de Postgres/Supabase local ya documentada en Fase 1).

## 6. Restricciones respetadas

Sin acceso ni cambios a Supabase/producción remota. Sin migraciones nuevas
(Fase 2B no requería ninguna — reutiliza el esquema de Fase 1 tal cual). Sin
tablas ni datos eliminados. Sin dependencias nuevas de pago. Sin commits,
pushes ni deploys. Ningún módulo fuera del alcance aprobado fue modificado
(solo: una página nueva, un cliente de API nuevo, un link de descubrimiento
en Perfil, y las dos claves de locale correspondientes).

## 7. Recomendación

Fase 2B está lista para revisión y aprobación. Al aprobarla, el siguiente
paso propuesto es **Fase 2C** (paridad Mobile: extender la pantalla de
notas existente para consumir el mismo contrato de búsqueda/filtros/
`entity_refs` que ya tiene Web).
