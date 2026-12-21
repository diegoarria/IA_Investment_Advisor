# Nuvos Financial Intelligence Graph — Fase 2C: paridad Mobile del Vault

Estado: **completa, local, esperando aprobación.** Sin cambios de backend,
Supabase, producción, commits, pushes ni deploys.

## 1. Resumen ejecutivo

Fase 2C lleva la pantalla existente de mobile (`app/library.tsx`, antes
solo lectura/creación de notas) al mismo contrato de backend que ya usa
Web desde Fase 2A/2B: búsqueda (`q`), filtros por tipo y por ticker
(incluyendo `entity_refs`), paginación, y edición. No se crea una pantalla
nueva — se extiende la que ya existía, que es exactamente lo que estaba
pendiente según el reporte de Fase 2B (sección 5: "Mobile sigue teniendo
solo la pantalla de notas original").

Antes de este incremento, mobile:
- Solo podía **crear** ítems con `item_type` fijo en `'note'`.
- No tenía edición (`update`) en la UI, aunque el backend ya la soportaba.
- No tenía búsqueda, filtros, ni `entity_refs` en create/update.
- `list()` no soportaba `q`/`offset`, y no existía `facets()`.

Después de este incremento, mobile tiene paridad funcional completa con
Web para todo lo que Fase 2A/2B expone.

## 2. Qué se construyó

- `frontend/mobile/src/lib/api.ts` (modificado) — `libraryApi` ampliado:
  `list()` ahora acepta `q`/`offset`; se agregó `facets()`; `save()` y
  `update()` ahora aceptan `entity_refs` (tipo `VaultEntityRef`, exportado).
  Mismo contrato que `libraryApi` de Web (`frontend/web/src/lib/api.ts`).

- `frontend/mobile/app/library.tsx` (reescrito) —
  - Buscador con debounce (300ms) sobre `q`.
  - Dos filas de chips horizontales: tipo (con conteos reales de
    `GET /api/library/facets`) y ticker (incluye tickers que solo
    aparecen en `entity_refs`, igual que Web) — "Limpiar filtros" cuando
    hay algún filtro activo.
  - El formulario de creación ahora deja elegir `item_type` (los 6 tipos
    existentes, con chips) en vez de forzar siempre `'note'` — este es el
    primer lugar en mobile donde un usuario puede guardar un `analysis`,
    `thesis`, `earnings_summary`, `upload` o `bookmark` manualmente. No es
    un tipo nuevo (serían los mismos 6 de siempre, ya soportados por el
    backend desde antes de Fase 1) — es darle a tipos que ya existían en
    el esquema su primer escritor real en mobile.
  - Campo de `entity_refs` (tickers adicionales, separados por coma) tanto
    en creación como en edición — mismo parseo/dedupe/mayúsculas que Web
    antes de enviarlo; la validación real sigue ocurriendo en el backend.
  - **Edición real** (no existía antes): botón de lápiz en cada tarjeta
    abre un formulario inline (título, `entity_refs`, cuerpo) que llama a
    `PATCH /api/library/{id}` — `item_type` y `ticker` no son editables,
    igual que en Web y que el propio contrato del backend.
  - Paginación: 30 ítems por página con botón "Cargar más" (mismo patrón
    que Web, adaptado a `ScrollView` en vez de scroll infinito).
  - Los chips de tickers en cada tarjeta ahora también muestran los
    tickers de `entity_refs` además del principal.
  - Refresco de `facets()` después de crear/editar/eliminar, para que los
    contadores de los chips nunca queden desactualizados.

- `frontend/mobile/src/i18n/locales/es.json` y `en.json` (modificados) —
  nuevas claves dentro de `library.*` ya existente (`searchPlaceholder`,
  `allTypes`, `allTickers`, `clearFilters`, `entityRefsPlaceholder`,
  `entityRefsHelp`, `typeLabel`, `emptyFiltered`, `loadMore`). Ningún texto
  nuevo quedó hardcodeado.

## 3. Decisiones de diseño

- Se mantuvo el sistema visual ya existente de la pantalla (`useTheme()`,
  `colors.bg/card/border/text/textMuted/textDim/accent/accentLight`) — los
  mismos tokens que ya usa el resto de mobile y que corresponden 1:1 a las
  variables CSS que usa Web (`--accent-l`, etc.), manteniendo consistencia
  Web/Mobile sin introducir una paleta nueva.
- Los filtros de ticker/tipo son chips horizontales con scroll, el patrón
  nativo ya usado en otras pantallas de mobile para listas de opciones,
  en vez de un `<select>` (que no existe de forma nativa en RN) o un modal
  nuevo — mismo criterio que Web usó para los filtros de tipo, adaptado a
  un `Picker`-like de chips para el selector de `item_type` en el
  formulario, también consistente con el propio patrón de filtros.
- La edición es inline en la misma tarjeta (no una pantalla/modal nueva),
  igual que Web la resuelve con un formulario inline en vez de navegar a
  otra ruta — menos fricción, mismo patrón en ambas plataformas.

## 4. Verificación

- `npx tsc --noEmit` sobre todo `frontend/mobile`: los únicos errores
  reportados están en archivos que este incremento no tocó
  (`app/(tabs)/_layout.tsx`, `app/(tabs)/chat.tsx`, `app/(tabs)/learn.tsx`,
  `app/(tabs)/support.tsx`, `app/_layout.tsx`, `app/monthly-report.tsx`,
  `app/wrapped.tsx` — todos pre-existentes, relacionados con tipos de ref
  de React Native/Expo Router, no con Vault). **Cero errores** en
  `app/library.tsx` o `src/lib/api.ts`, confirmado filtrando la salida
  completa por esos dos nombres de archivo.
- JSON de ambos locales (`es.json`, `en.json`) validado como JSON
  sintácticamente correcto tras la edición.
- No se pudo correr la app en un simulador/dispositivo real en este
  entorno (sin backend local accesible, mismo límite ya documentado en
  Fase 1/2B). Verificación hecha: compilación TypeScript estricta y
  lectura manual contra el contrato exacto del backend. Queda como
  pendiente explícito una prueba manual en un dispositivo/simulador una
  vez haya un backend accesible — igual que quedó pendiente para Web en
  Fase 2B.

## 5. Pendientes / fuera de alcance de 2C

- Prueba manual en simulador/dispositivo real contra un backend vivo
  (misma limitación de entorno que Fase 1/2B).
- `vault_links` sigue sin UI en ninguna plataforma — reservado para
  Fase 2D, como estaba planeado.
- No se exploró ni modificó el flujo de creación de notas que use Arthur o
  cualquier otro punto de entrada a `library_items` fuera de esta pantalla.

## 6. Restricciones respetadas

Sin acceso ni cambios a Supabase/producción remota. Sin migraciones
(Fase 2C no requería ninguna). Sin tablas ni datos eliminados. Sin
dependencias nuevas de pago. Sin commits, pushes ni deploys. Ningún módulo
fuera del alcance aprobado fue modificado (solo: `app/library.tsx`,
`src/lib/api.ts`, y las claves de locale correspondientes en mobile).

## 7. Recomendación

Fase 2C está lista para revisión y aprobación. Con 2A, 2B y 2C completos,
Web y Mobile tienen ahora paridad funcional completa sobre el mismo
contrato de Vault. El siguiente paso propuesto es **Fase 2D**: superficie
de relaciones (`vault_links`) y de historial de versiones de tesis,
visibles en Portfolio/Radar/Vault — el único punto pendiente del
desglose original de Fase 2.
