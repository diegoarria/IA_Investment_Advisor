# Nuvos Vault — Fase D.1: Shared Foundation — Reporte de cierre

## 1. Archivos creados y modificados

### Creados
- `frontend/web/src/components/ui/EmptyState.tsx`
- `frontend/web/src/components/ui/ErrorState.tsx`
- `frontend/web/src/components/ui/UnavailableState.tsx`
- `frontend/web/src/hooks/useCursorPage.ts`
- `frontend/web/src/components/ui/VaultStatusStates.test.tsx` (10 tests)
- `frontend/web/src/hooks/useCursorPage.test.ts` (11 tests)
- `frontend/web/src/lib/vaultApi.test.ts` (9 tests)

### Modificados
- `frontend/web/src/components/ui/index.ts` — export de `EmptyState`, `ErrorState`, `UnavailableState` desde el barrel existente.
- `frontend/web/src/lib/api.ts` — se agregaron los tipos TypeScript y el objeto `vaultApi`, insertados entre `financialProfileApi` y `watchlist`, siguiendo la convención existente del archivo. No se modificó ningún otro export.

No se tocó backend, migraciones, Supabase, `/journal`, mobile, ni ninguna otra sección de Nuvos.

## 2. Componentes y contratos implementados

### Estados compartidos (A)
- **`EmptyState`** — `role="status"`, ícono (`Inbox` por defecto), título/descripción, acción opcional (`{label, onClick}`). Usa únicamente tokens reales (`--card`, `--border`, `--raised`, `--muted`, `--text`, `--sub`, `--brand-green-l`, `--bg`).
- **`ErrorState`** — `role="alert"` + `aria-live="assertive"`, ícono `AlertTriangle`, paleta roja usando la familia de color de `--down`, botón opcional "Reintentar" (`onRetry`). Visualmente distinto de `EmptyState` a propósito (son semánticamente distintos: vacío real vs. fallo real).
- **`UnavailableState`** — `role="status"`, estilo discreto con borde punteado, ícono `CloudOff`, sin botón de acción nunca. Pensado específicamente para el caso `available:false` de Overview (fuente individual caída), deliberadamente menos alarmante que `ErrorState` y nunca idéntico visualmente a `EmptyState`.

Ningún color hexadecimal nuevo fue introducido — se corrigió explícitamente la instrucción inicial de Fase D.0 que citaba `#16a34a`/`#020c06` como "colores de marca", que no son tokens reales de este proyecto (confirmado por comentario existente en `components/portfolio/distribution/shared.tsx`).

- **`useCursorPage<T>(fetchPage, idOf)`** — hook genérico que encapsula el patrón "cargar página / acumular / rastrear cursor / Cargar más" ya repetido en Timeline y Decisions (ambos con el mismo contrato de cursor compuesto `before`/`next_cursor`). Expone `{items, loading, loadingMore, error, hasMore, reload, loadMore}`. Incluye guard de concurrencia, deduplicación por id entre páginas (cubre el caso de recuperación por ventana de solape de Fase B.1), y no se recarga automáticamente si cambia la identidad de `fetchPage` — el llamador debe invocar `reload()` explícitamente, consistente con la convención existente de refetch explícito por efecto en esta base de código.

### Integración de API (B)
`vaultApi` en `src/lib/api.ts`, con tipos estrictos para los 5 endpoints de Fase C, cada campo trazado a su tabla/migración/servicio real (sin inventar propiedades):

```typescript
export const vaultApi = {
  getOverview: () => api.get<VaultOverviewResponse>("/api/vault/overview"),
  getTimeline: (params = {}) => api.get<VaultTimelineResponse>("/api/vault/timeline", { params }),
  getResearchOverview: (limit?) => api.get<VaultResearchOverviewResponse>("/api/vault/research", { params: { limit } }),
  getResearchDetail: (ticker) => api.get<VaultResearchDetailResponse>("/api/vault/research", { params: { ticker } }),
  getDecisions: (params = {}) => api.get<VaultDecisionsResponse>("/api/vault/decisions", { params }),
  getConnections: (entityType, entityId) => api.get<VaultConnectionsResponse>("/api/vault/connections", { params: { entity_type: entityType, entity_id: entityId } }),
};
```

Tipos definidos: `VaultEvidenceClaim`, `VaultEvent`, `VaultUserThesis`, `VaultNuvosThesisDraft`, `VaultCompanyValuation`, `VaultDecision`, `VaultOverviewSavedItem`, `VaultOverviewGoal`, `VaultOverviewSection<T>`, `VaultOverviewResponse`, `VaultTimelineResponse`, `VaultResearchOverviewResponse`, `VaultResearchDetailResponse`, `VaultDecisionsResponse`, `VaultConnectionEntityType`, 4 variantes de `VaultConnectionEntity` (union), `VaultConnectionsResponse`. Se reutilizaron directamente los tipos `VaultItem`/`VaultLink`/`VaultLinkTarget`/`VaultLinkReverseItem` ya existentes en `api.ts` (de una fase anterior de Vault) para los campos `saved_items`/`links`, porque las funciones del backend que los producen son las mismas.

Cada interfaz lleva comentario documentando su origen exacto (tabla/migración/servicio). Se documentó explícitamente que `research_thesis_drafts` y `company_valuations` no tienen `user_id` — son globales, no por-usuario.

## 3. Pruebas ejecutadas y resultados

- `VaultStatusStates.test.tsx`: 10/10 ✅ (roles ARIA, render de título/descripción, botones de acción condicionales, distinción de rol entre `EmptyState`/`ErrorState`).
- `useCursorPage.test.ts`: 11/11 ✅ (estado inicial, primera página vacía ≠ error, fallo de primera carga, `hasMore` desde `nextCursor`, cursor correcto en `loadMore`, acumulación multi-página, no-op sin `hasMore`, guard de concurrencia, deduplicación entre páginas, `reload()` reinicia estado y limpia error).
- `vaultApi.test.ts`: 9/9 ✅ (forma exacta de llamada para los 5 endpoints, incluyendo defaults de parámetros; 2 pruebas de propagación de error 401/500 sin manejo propio — delega enteramente al interceptor global existente de `api.ts`).
- `npx tsc --noEmit -p tsconfig.json`: limpio, 0 errores (verificado dos veces).
- Regresión de proyecto completo (`npx vitest run`, excluyendo los dos focos pre-existentes no relacionados detallados abajo): **61/61 archivos, 1253/1253 tests pasando.**

### Hallazgo no relacionado (pre-existente, documentado por transparencia)
La corrida sin exclusión (`npx vitest run` global) reporta 14 fallos pre-existentes, no causados por este trabajo:
1. Specs de Playwright bajo `audit-e2e/*.spec.ts` siendo recogidos por el glob de Vitest (`test.describe() did not expect to be called here`) — colisión de configuración Vitest/Playwright, no relacionada con Vault.
2. 13 fallos en `src/app/subvaluadas/radar/radarEditorialFallback.test.tsx`, todos originados en un `TypeError: selector is not a function` dentro de un mock de `useAuthStore` (`vi.mock("@/lib/store", ...)`), sin relación con `api.ts`, el nuevo hook o los nuevos componentes.

Confirmado vía `git status` que ningún archivo de esta sesión toca `src/lib/store.ts`, `src/app/subvaluadas/radar/`, ni la configuración de Playwright/Vitest — estos 14 fallos existían antes de Fase D.1 y quedan fuera de su alcance.

## 4. Incompatibilidades encontradas con las APIs

Ninguna. Los contratos de Fase C/C.1 fueron revisados directamente en el código del backend antes de tipar — no se encontró ningún campo, relación o comportamiento que requiriera ajuste de la API o que obligara a inventar algo no soportado por el backend real.

## 5. Deuda técnica y recomendaciones para D.2

- `useCursorPage` no se recarga automáticamente si `fetchPage` cambia de identidad (p. ej. al cambiar un filtro de ticker en Timeline); la pantalla que lo use en D.2 deberá llamar `reload()` explícitamente al cambiar filtros — esto es intencional (mantiene el patrón explícito existente) pero debe tenerse presente al integrar Timeline/Decisions.
- `EmptyState`/`ErrorState`/`UnavailableState` aún no tienen variantes "compactas" para uso dentro de secciones pequeñas de Overview (5 secciones en una sola pantalla) — puede requerirse una densidad más baja para ese caso específico; se recomienda evaluarlo al diseñar la pantalla de Overview en D.2.
- `vaultApi.getResearchOverview`/`getResearchDetail` comparten el mismo endpoint (`/api/vault/research`) distinguido solo por la presencia de `ticker` — esto ya refleja el contrato real del backend, pero la pantalla de Research en D.2 deberá manejar explícitamente la transición entre ambas formas de respuesta (son estructuralmente distintas, no una extensión la una de la otra).
- Ningún cambio de Premium, journal, mobile o backend fue necesario ni se realizó.

Fase D.1 completa. Sin autorización para D.2 — quedo a la espera de revisión.
