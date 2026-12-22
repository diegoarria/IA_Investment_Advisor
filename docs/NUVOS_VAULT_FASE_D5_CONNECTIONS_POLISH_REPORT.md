# Nuvos Vault — Fase D.5: Connections + Pulido Final

Última fase principal de implementación del rediseño web de Nuvos Vault. Dos objetivos: (A) Connections como experiencia contextual real sobre `GET /api/vault/connections`, y (B) pulido integral de consistencia visual/funcional/responsive/técnica en las 7 rutas de Vault. Sin cambios de backend, migraciones, Supabase, Premium ni mobile nativo. Sin eliminar `/journal`. Sin commits/pushes/deploys.

## 1. Archivos creados y modificados

**Creados:**
- `frontend/web/src/app/vault/connections/[entityType]/[entityId]/page.tsx` — la experiencia Connections.
- `frontend/web/src/app/vault/connections/[entityType]/[entityId]/page.test.tsx` — 9 tests.
- `frontend/web/src/app/vault/guardados/page.test.tsx` — 3 tests (cobertura nueva, acotada a lo que D.5 tocó en esta pantalla).
- `docs/screenshots/vault_d5_final/*.png` — 14 capturas (7 secciones × desktop/móvil).
- `docs/screenshots/vault_d5_final/tablet_check/*.png` — 2 capturas informales de verificación en tablet.

**Modificados:**
- `frontend/web/src/components/vault/VaultEventConnections.tsx` — agrega un enlace "Ver página completa" hacia la nueva pantalla de Connections, solo cuando la entidad existe.
- `frontend/web/src/components/vault/VaultEventConnections.test.tsx` — 2 tests nuevos para ese enlace.
- `frontend/web/src/app/vault/research/[ticker]/page.tsx` — agrega "Ver conexiones" en "Mi tesis" (hacia `thesis_version`).
- `frontend/web/src/app/vault/research/[ticker]/page.test.tsx` — 1 test nuevo.
- `frontend/web/src/app/vault/decisions/page.tsx` — agrega "Ver conexiones" por decisión (hacia `investment_decision`).
- `frontend/web/src/app/vault/decisions/page.test.tsx` — 1 test nuevo.
- `frontend/web/src/app/vault/guardados/page.tsx` — agrega "Conexiones" por elemento (hacia `library_item`); reemplaza los estados de error/vacío (antes `<p>` planos en rojo/gris) por los componentes compartidos `ErrorState`/`EmptyState` de D.1, con reintentar real.
- `frontend/web/src/i18n/locales/es.json` / `en.json` — bloque `vault.connections.*` nuevo; `vault.timeline.connections.viewFull`; `vault.research.detail.myThesis.viewConnections`; `vault.decisions.viewConnections`.

No se tocó `/journal`, backend, migraciones, mobile, Premium ni ningún contrato de API existente.

## 2. Descripción funcional de Connections

`/vault/connections/[entityType]/[entityId]` consume exactamente `GET /api/vault/connections` vía `vaultApi.getConnections()` (Fase C) — ningún endpoint ni contrato nuevo. El `entityType` de la URL se valida contra una lista fija copiada literalmente de `vault_connections_service.ALLOWED_ENTITY_TYPES` (`library_item`, `thesis_version`, `goal`, `investment_decision`); un valor fuera de esa lista se rechaza en el cliente antes de llamar al backend, mostrando un estado claro sin hacer ninguna petición.

La pantalla muestra dos bloques:
- **Entidad principal**: una tarjeta cuyo contenido depende del tipo real devuelto por el backend (nunca inventado): `library_item` (tipo, ticker, título, fecha, enlace a Guardados filtrado por ticker si existe), `thesis_version` (ticker, versión, actual/no actual, resumen, enlace a Research), `goal` (etiqueta o tipo, monto objetivo, enlace a editar metas en `/profile/edit` — no existe una pantalla de metas dentro de Vault), `investment_decision` (acción, ticker, fecha, enlace a Research).
- **Elementos relacionados**: la lista real de `links`, renderizada según su forma real (`VaultLink` cuando la entidad es un `library_item` propio apuntando a una tesis/meta; `VaultLinkReverseItem` cuando la entidad es una tesis o meta y se listan los elementos guardados que apuntan a ella). Cada relación navega a su destino real solo si existe una ruta honesta (ticker real → Research/Guardados); si no, se muestra sin enlace.

Si `entity` es `null`, se muestra un estado de "elemento no disponible" sin revelar si no existe o pertenece a otro usuario (igual que D.3 ya hacía para el toggle inline). Si hay un error de red, se muestra `ErrorState` con reintentar real.

## 3. Confirmación de relaciones reales utilizadas

- Ninguna relación se construyó por coincidencia de ticker, fecha, categoría o nombre — todas provienen de `vault_links` (vía `list_links_for_item`/`list_links_for_target`, ya existentes) o de los campos propios del contrato.
- `investment_decision` siempre devuelve `links: []` (confirmado leyendo el propio docstring de `vault_connections_service.get_connections`: vault_links nunca ha modelado una relación para decisiones) — esto se renderiza como un `EmptyState` real, no como un error ni como una funcionalidad rota.
- El enlace desde Research hacia la decisión relacionada, y desde Decisions/Timeline hacia Connections, usa siempre el `id` real de la entidad (`my_thesis.id`, `d.id`, `item.id`, `ev.entity_id`) — nunca un id derivado o inventado.
- Se reutilizó `VaultEventConnections` (D.3) sin reconstruirlo: solo se le agregó un enlace de salida hacia la nueva pantalla completa, y solo cuando `entity` ya se confirmó que existe.

## 4. Resumen de pulido visual y funcional

- **Colores**: se verificó que `--accent-l` (usado en Guardados, pantalla anterior al rediseño) y `--brand-green-l` (usado en Overview/Timeline/Research/Decisions) son el mismo valor hexadecimal bajo dos nombres — no había una inconsistencia visual real ahí; no se tocó.
- **Estados**: se encontró y corrigió una inconsistencia real — Guardados renderizaba su error de carga y su estado vacío como simples `<p>` de color plano, sin reintentar, mientras el resto de Vault ya usa los componentes compartidos `ErrorState`/`EmptyState` de D.1. Se migró a esos mismos componentes, agregando un reintentar real (antes no existía ninguno en esa pantalla ante un fallo de carga).
- **Navegación**: `AppSidebar` ya resaltaba "Vault" para cualquier subruta de `/vault/*` desde D.3 — no requirió cambios para incluir `/vault/connections/...`.
- **Accesibilidad**: se verificó que ningún elemento interactivo nuevo usa `<div onClick>` — todo son `<button>` reales (foco y teclado nativos); los estados ya usan `role="status"`/`role="alert"` existentes.
- **Guardados (CRUD)**: se confirmó que Crear/Consultar/Editar/Eliminar/Buscar/Filtrar/Vincular elementos siguen intactos — solo se tocaron los tres puntos arriba descritos (estados + un enlace nuevo), nunca la lógica de datos.

No se rediseñó ninguna pantalla ya aprobada más allá de estas correcciones puntuales.

## 5. Capturas (reales, con mocks — sin conexión a producción)

En `docs/screenshots/vault_d5_final/`, 14 archivos — desktop y móvil de las 7 secciones: `overview_*`, `guardados_*`, `timeline_*`, `research_overview_*`, `research_detail_*`, `decisions_*`, `connections_*`. Generadas con un script Playwright temporal (creado y eliminado dentro de esta sesión) que interceptó `/api/**` con datos simulados consistentes entre pantallas (mismas 3 tesis, mismas 3 decisiones, mismos 3 elementos guardados) y sembró `localStorage["auth-store"]` — sin credenciales ni datos reales.

Revisión visual manual de las 14 capturas: consistentes entre sí (mismo encabezado con ícono+título+subtítulo, mismas tarjetas, mismo verde de marca, mismos badges) — Connections se siente parte de Vault, no una pantalla aparte.

Adicionalmente, en `tablet_check/` (no parte de la galería pedida, verificación informal de la sección 3C): Research detalle y Decisions a 820px de ancho — sin desbordamiento horizontal (`scrollWidth === clientWidth` verificado programáticamente), badges y botones envuelven correctamente.

## 6. Resultado de pruebas

| Archivo | Tests |
|---|---|
| `vault/connections/[entityType]/[entityId]/page.test.tsx` | 9 — tipo no permitido rechazado sin llamar al backend, loading, error+retry, entidad `null` (no es error), `investment_decision` con `links: []` real, relaciones `VaultLink` y `VaultLinkReverseItem`, navegación a Guardados/Research/editar metas |
| `vault/guardados/page.test.tsx` | 3 — `ErrorState` con retry real, `EmptyState` real, navegación a Connections por id sin disparar la carga de relaciones inline |
| `components/vault/VaultEventConnections.test.tsx` | +2 — enlace a página completa solo cuando la entidad existe |
| `vault/research/[ticker]/page.test.tsx` | +1 — navegación a Connections con el id real de la tesis actual |
| `vault/decisions/page.test.tsx` | +1 — navegación a Connections con el id real de la decisión |

Ejecución aislada de Vault (`npx vitest run src/app/vault/ src/components/vault/`): **69/69 tests, 10/10 archivos, en verde.**

## 7. Resultado de TypeScript

`npx tsc --noEmit -p tsconfig.json`: **sin errores**, sobre el conjunto completo de cambios de D.5.

## 8. Resultado de la regresión completa

`npx vitest run --exclude 'audit-e2e/**' --exclude '**/radarEditorialFallback.test.tsx'`: **71/71 archivos, 1322/1322 tests, en verde** (1306 previos de D.1–D.4 + 16 nuevos de D.5). Las dos fuentes de fallo pre-existentes y ya documentadas desde D.1 (colisión de glob de Playwright en `audit-e2e/`, mock roto de `useAuthStore` en `radarEditorialFallback.test.tsx`) siguen excluidas sin tocarse — no son regresiones nuevas.

## 9. Limitaciones técnicas pendientes

- **`goal` no tiene pantalla propia dentro de Vault** — las metas se gestionan en `/profile/edit` (fuera de Vault), por lo que el enlace desde una entidad `goal` en Connections apunta ahí, no a una pantalla nativa de Vault. Esto es consistente con cómo Overview ya enlazaba "Mis metas" desde D.2, no una limitación nueva de D.5.
- **Decisions no tiene ruta individual por `id`** (`/vault/decisions` es siempre la lista completa) — el enlace desde Research/Timeline/Connections hacia "ver la decisión" solo puede ser genérico hacia la lista, nunca a una decisión específica, porque esa ruta no existe. Documentado, no resuelto (requeriría una nueva ruta — no autorizado esta fase).
- **`investment_decision` nunca tendrá relaciones** mientras `vault_links` no modele ese tipo de relación — esto es una limitación de datos del backend (confirmado en el código), no algo que el frontend pueda "arreglar" sin inventar una relación falsa.
- **Guardados conserva su propio sistema de vínculos (`vault_links` vía `vaultLinksApi`) separado de Connections (lectura vía `vault_connections_service`)** — son dos superficies sobre el mismo dato real (una de escritura/gestión, otra de lectura/exploración); se mantienen ambas intencionalmente en vez de fusionarlas, para no tocar el CRUD existente sin autorización.

## 10. Lista de problemas conocidos

- Ninguna regresión nueva encontrada en la suite completa.
- La inconsistencia de estados en Guardados (sección 4) fue el único problema visual/funcional real detectado en la revisión de las 7 rutas; ya corregido.
- No se encontraron enlaces rotos, rutas duplicadas, ni relaciones fabricadas en la revisión manual de las 14 capturas ni en la lectura de cada archivo tocado.

## 11. Evaluación honesta: ¿está Nuvos Vault listo para considerarse terminado?

Sí, en el alcance que D.1–D.5 definieron: las 7 rutas (`/vault`, `/vault/guardados`, `/vault/timeline`, `/vault/research`, `/vault/research/[ticker]`, `/vault/decisions`, `/vault/connections/[entityType]/[entityId]`) existen, funcionan sobre datos reales, se navegan entre sí de forma honesta (solo cuando hay un identificador real), comparten una identidad visual coherente, y tienen cobertura de pruebas para sus estados principales (loading/error/empty/unavailable/partial) y su integridad de datos (nunca mezclar lo personal con lo global, nunca inventar relaciones). `/journal` sigue intacto como superficie legacy paralela, sin romperse.

Lo que queda fuera de "terminado" no es un defecto sino una decisión de alcance explícita y ya documentada en cada fase: Decisions no tiene filtro de backend ni ruta por id; Research overview no pagina; `goal` no tiene pantalla nativa propia en Vault. Ninguna de estas es una limitación introducida por D.5 — todas preexistían en el contrato del backend y fueron documentadas, no ocultadas.

---

**Detenido al finalizar D.5, como se indicó. A la espera de revisión y autorización explícita antes de cualquier cambio adicional.**
