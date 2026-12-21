# Nuvos Financial Intelligence Graph — Fase 2D: relaciones (vault_links) y versiones de tesis en Vault/Portfolio/Radar

Estado: **completa (Web), parcial por diseño (Mobile), esperando aprobación.**
Sin cambios de producción/Supabase remota, sin commits, pushes ni deploys.

## 1. Resumen ejecutivo

Fase 2D cierra el punto pendiente desde el desglose original de Fase 2:
`vault_links` (creado en Fase 1, sin ninguna UI desde entonces) ahora tiene
un flujo real de creación/visualización/eliminación, y tanto el historial
de versiones de tesis como las notas de Vault relacionadas a un ticker se
muestran en Portfolio y Radar, no solo en el propio Vault.

Backend: se añadieron dos piezas a `vault_links_service.py` — resolución
de targets (para mostrar "Tesis de AAPL — v3" en vez de un UUID opaco) y
una búsqueda inversa (qué notas están vinculadas a una tesis/meta dada).
Ningún endpoint existente cambió de forma incompatible; todo es aditivo.

Web: el Vault tiene ahora una sección "Relaciones" por ítem (vincular a
una versión de tesis propia o a una meta financiera, ver las existentes,
eliminarlas). Un nuevo componente reutilizable (`VaultRelatedPanel`)
muestra, para un ticker dado, cuántas notas hay en el Vault y la versión
actual de la tesis del usuario — insertado en `StockDetailModal` (usado
por Portfolio, Watchlist y la página pública de un stock) y en la página
de Radar "Construir tesis". El Journal (`/journal`) ahora también muestra
cuántas notas están vinculadas a cada versión de tesis.

Mobile: se dejó preparado el enganche (`?ticker=` ya se acepta en la
pantalla de biblioteca), pero el panel de relaciones y el flujo de
vinculación en sí **no se construyeron en mobile en este incremento** —
ver sección 5, es una decisión explícita, no un olvido.

## 2. Qué se construyó

### Backend

- `backend/app/services/vault_links_service.py` (modificado):
  - `_TARGET_SUMMARY_FIELDS` + `_resolve_target()`: dado un `to_type`/`to_ref`,
    trae solo los campos necesarios para mostrarlo (ticker/version/resumen
    para una tesis; goal_type/label/target_usd para una meta). Tolera un
    `to_ref` colgante (el target fue borrado después de crear el vínculo)
    devolviendo `target: None` en vez de fallar — el vínculo sigue siendo
    listable y eliminable aunque su destino ya no exista.
  - `list_links_for_item()` ahora devuelve cada vínculo con su `target`
    resuelto (campo aditivo — no rompe al único llamador que existía,
    que hasta ahora no estaba conectado a ninguna UI).
  - `list_links_for_target(user_id, to_type, to_ref)` (nueva): búsqueda
    inversa — todas las notas propias del usuario vinculadas a una tesis
    o meta dada. Ámbito automáticamente correcto: filtra por
    `vault_links.user_id = user_id`, así que no hay forma de que un
    usuario vea los vínculos de otro aunque adivine el UUID del target
    (a diferencia de `create_link`, aquí no hace falta verificar
    ownership del target por separado — no hay nada ajeno que filtrar).

- `backend/app/api/routes/vault_links.py` (modificado): nuevo
  `GET /api/vault-links/by-target?to_type=&to_ref=`.

- `backend/tests/test_vault_links_service.py` (ampliado): 6 tests nuevos
  — resolución de target tipo tesis, resolución de target tipo meta,
  tolerancia a target colgante, búsqueda inversa con múltiples notas,
  búsqueda inversa nunca cruza usuarios (incluyendo el caso de que
  USER_A adivine el UUID de una tesis de USER_B), y validación de
  input inválido. **56/56 tests pasan** (50 de Fase 1/2A + 6 nuevos).

No se tocaron `library.py` ni las migraciones 132/133 — Fase 2D no
necesitaba ningún cambio de esquema, todo ya existía desde Fase 1.

### Web

- `frontend/web/src/lib/api.ts` (modificado): nuevo `vaultLinksApi`
  (`create`, `listByItem`, `listByTarget`, `remove`) con los tipos
  `VaultLink`/`VaultLinkTarget`/`VaultLinkReverseItem`; nuevo
  `financialProfileApi.getGoals()` (Web nunca había tenido un cliente
  para `GET /api/profile/financial/goals`, aunque el endpoint existe
  desde antes — necesario para que el selector de "vincular a una meta"
  tenga metas reales que mostrar, no una lista inventada).

- `frontend/web/src/app/vault/page.tsx` (modificado):
  - Nuevo componente `VaultLinksSection` por ítem: sección colapsable
    "Relaciones" que lista los vínculos existentes (resueltos a texto
    legible), permite eliminarlos, y ofrece "+ Vincular" con dos modos:
    - **Tesis**: el usuario escribe/confirma un ticker (precargado con
      el de la nota), busca el historial real de SU tesis para ese
      ticker (`researchEngineApi.getThesisHistory`, endpoint que ya
      existía desde Fase 4), y elige una versión real para vincular.
    - **Meta**: lista las metas financieras reales del usuario
      (`financialProfileApi.getGoals()`) para elegir una.
    - Nunca se ofrece un selector vacío o inventado: si no hay versiones
      de tesis o no hay metas, se dice explícitamente ("Sin versiones de
      tesis para este ticker" / "No tienes metas financieras guardadas").
  - La página ahora acepta `?ticker=` en la URL como filtro inicial
    (envuelta en `<Suspense>`, requerido por Next.js para
    `useSearchParams()` — mismo patrón que ya usa `etf/compare/page.tsx`).
    Esto es lo que hace que los enlaces "Ver todo en tu Vault" desde
    Portfolio/Radar realmente aterricen filtrados.

- `frontend/web/src/components/vault/VaultRelatedPanel.tsx` (nuevo):
  componente reutilizable, ticker-scoped: muestra cuántas notas del Vault
  existen para ese ticker (con una vista previa de hasta 3 títulos) y la
  versión actual de la tesis personal del usuario para ese ticker, si
  existe. **No renderiza nada** si no hay ni notas ni tesis — nunca un
  bloque decorativo vacío en la página de otra persona. Un fallo de red
  se traga en silencio (no puede romper la página donde se inserta).

- Insertado en:
  - `frontend/web/src/components/StockDetailModal.tsx` — pestaña
    "Historia" (junto a `ThenNowCard`/`InvestmentGraphTimeline`), que ya
    es el lugar donde esta app muestra contexto histórico de un ticker.
    Este modal es el que abren Portfolio, Watchlist y `/stock/[ticker]`
    al tocar una posición — cubre "Portfolio" directamente, y de paso
    Watchlist y la página pública del stock.
  - `frontend/web/src/app/subvaluadas/radar/[ticker]/construir-tesis/page.tsx`
    — justo debajo de la navegación de pestañas de Radar, gateado a
    `isAuthenticated` (esta página también es accesible por invitados en
    modo público, y los endpoints que usa el panel requieren sesión real).

- `frontend/web/src/app/journal/page.tsx` (modificado): cada fila de
  "Tus tesis" ahora muestra, cuando aplica, "N notas vinculadas" (vía la
  nueva búsqueda inversa), con un enlace a `/vault?ticker=X`. Se agregó
  `id` a la interfaz `MyThesisRow` (el backend ya lo devolvía —
  `select("*")` — pero el tipo del frontend no lo exponía; hacía falta
  para poder pedir la búsqueda inversa de esa versión exacta).

- Locale (`es.json`/`en.json`, ambas plataformas que aplica): nuevas
  claves `vault.links.*`, `vault.relatedPanel.*` (Web),
  `investmentJournal.theses.linkedNotes`/`linkedNotes_plural`.

### Mobile

- `frontend/mobile/app/library.tsx` (modificado): acepta `?ticker=` vía
  `useLocalSearchParams` como filtro inicial de ticker — la misma pieza
  de "aterrizaje filtrado" que Web tiene, lista para cuando exista un
  punto de entrada que la use.

## 3. Decisiones de diseño

- **Resolución de targets en el backend, no en el frontend**: en vez de
  que cada cliente tuviera que pedir por separado el historial de tesis o
  las metas para traducir un UUID a texto, `list_links_for_item` ya
  devuelve el resumen resuelto. Menos round-trips, y un único lugar donde
  vive la lógica de "cómo se ve un vínculo".
- **Búsqueda inversa sin verificación de ownership del target**: a
  diferencia de `create_link` (donde si hace falta, porque el UUID podría
  pertenecer a otro usuario), `list_links_for_target` solo necesita
  filtrar por `vault_links.user_id` — no hay ningún escenario en el que
  eso exponga datos de otro usuario, así que no se agregó una verificación
  redundante.
- **`VaultRelatedPanel` como componente aislado y silencioso**: en vez de
  editar directamente los archivos gigantes de Portfolio (4540 líneas) o
  Radar, se insertó en los puntos ya compartidos/pequeños que ya tocan
  esas páginas (`StockDetailModal`, usado por Portfolio; la página
  dedicada de Radar "construir-tesis"). Esto limita el radio de cambio a
  una línea de import + una línea de uso en cada archivo grande, con toda
  la lógica nueva viviendo en un archivo propio y aislado.
- **No se construyó el flujo completo de vinculación en mobile todavía**
  — ver sección 5.

## 4. Verificación

- Backend: `pytest` sobre los 5 archivos de test de Vault — **56/56
  pasan** (50 previos + 6 nuevos de esta fase).
- Web: `npx tsc --noEmit` sobre todo el proyecto — **0 errores**.
  `npx next build` — build de producción completo sin errores; `/vault`
  (7.15 kB) y `construir-tesis` (5.58 kB) compilan con los cambios
  incluidos.
- Mobile: `npx tsc --noEmit` — sin nuevos errores en `app/library.tsx`
  (los errores preexistentes de otros archivos, ya documentados en el
  reporte de Fase 2C, siguen ahí sin cambios, no tocados en este
  incremento).
- JSON de los 4 archivos de locale modificados (es/en × web/mobile)
  validado como sintácticamente correcto.
- No se pudo probar manualmente en navegador/dispositivo contra un
  backend vivo — misma limitación de entorno ya documentada desde Fase 1
  (sin Postgres/Supabase local accesible en este entorno).

## 5. Pendientes / explícitamente fuera de alcance de 2D

- **Mobile no tiene el flujo de vinculación ni el panel de relaciones
  todavía.** Replicar `VaultLinksSection` y `VaultRelatedPanel` en React
  Native es un incremento de tamaño comparable al de Fase 2C completa —
  decidí no duplicar ese esfuerzo en el mismo incremento que ya tocaba
  backend + Web completo, para no mezclar demasiado cambio en una sola
  aprobación. Lo que sí quedó listo es el enganche de `?ticker=` en
  `app/library.tsx`, para que cuando exista ese panel en mobile (Portfolio
  mobile, Radar mobile), el "ver todo" ya aterrice filtrado.
- Prueba manual en navegador/dispositivo contra un backend vivo (misma
  limitación de entorno de siempre).
- La tercera categoría de `vault_links` (comparaciones multi-ticker/ETF)
  sigue deliberadamente fuera de alcance — no hay contenido de
  comparaciones persistido en ningún lado todavía (ver Fase 0/1).

## 6. Restricciones respetadas

Sin acceso ni cambios a Supabase/producción remota. Sin migraciones nuevas
(Fase 2D no necesitó ninguna). Sin tablas ni datos eliminados. Sin
dependencias nuevas de pago. Sin commits, pushes ni deploys. Los únicos
archivos grandes preexistentes tocados (`StockDetailModal.tsx`,
`construir-tesis/page.tsx`, `journal/page.tsx`) recibieron cambios
mínimos y aislados (import + una inserción de componente / un campo nuevo
+ una línea de UI), nunca una reescritura.

## 7. Recomendación

Fase 2D (Web + backend) está lista para revisión y aprobación. Si se
aprueba, el siguiente paso natural es **Fase 2D-mobile** (el mismo flujo
de relaciones y el panel de contexto, en React Native) — o, si Diego
prefiere, cerrar aquí la Fase 2 del Financial Intelligence Graph y decidir
el siguiente gran bloque del roadmap (Thesis vs Reality, o Arthur
Contextual Intelligence, según el plan de Fase 0).
