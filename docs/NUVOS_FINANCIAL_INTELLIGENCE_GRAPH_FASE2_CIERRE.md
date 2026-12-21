# Nuvos Financial Intelligence Graph — Cierre de Fase 2

Estado: **Fase 2 (2A–2D) aprobada y cerrada.** Sin trabajo adicional
autorizado hasta que Diego decida el siguiente bloque. Sin cambios de
producción/Supabase remota en toda la fase, sin commits, pushes ni
deploys en ningún incremento.

## 1. Qué se construyó en Fase 2

| Incremento | Contenido | Estado |
|---|---|---|
| 2A | Backend: búsqueda/filtros de `library_items` (`q`, `ticker`, `item_type`, paginación) + `GET /api/library/facets` | Aprobado |
| 2B | Web: pantalla `/vault` completa (buscar, filtrar, crear/editar/eliminar cualquiera de los 6 `item_type`) | Aprobado |
| 2C | Mobile: paridad funcional de `app/library.tsx` con el contrato de 2A/2B (búsqueda, filtros, `entity_refs`, edición real) | Aprobado |
| 2D | `vault_links`: flujo real de vincular una nota a una versión de tesis propia o a una meta financiera; superficie de relaciones y versión de tesis en Vault, Journal, Portfolio (vía `StockDetailModal`) y Radar (`construir-tesis`) | Aprobado — Web/backend completo, mobile parcial por decisión explícita |

Documentos de cada incremento (detalle completo en cada uno):
`docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE2A.md`,
`..._FASE2B.md`, `..._FASE2C.md`, `..._FASE2D.md`.

## 2. Estado real del sistema al cerrar Fase 2

- **Backend**: `library_items` tiene `entity_refs` (Fase 1) y búsqueda real
  (2A); `vault_links` tiene creación/lectura (resuelta)/eliminación y
  búsqueda inversa (1 + 2D). 56 tests automatizados cubren todo esto,
  todos pasando a fecha de cierre.
- **Web**: Vault es una pantalla real y completa, con relaciones. Portfolio
  (vía el modal de detalle compartido con Watchlist/stock), Radar
  ("construir tesis") y el Journal muestran contexto de Vault/tesis real,
  nunca decorativo.
- **Mobile**: Vault (biblioteca) tiene paridad de búsqueda/filtros/edición
  con Web desde 2C. El flujo de relaciones (`vault_links`) y el panel de
  contexto en Portfolio/Radar **no existen en mobile todavía** — es la
  única asimetría Web/Mobile que queda abierta de toda la fase, y quedó
  documentada explícitamente en el reporte de 2D, no es un descubrimiento
  de último momento.
- Nada de esto activa ningún `item_type` nuevo, ninguna tabla nueva más
  allá de las dos migraciones de Fase 1 (132/133, nunca aplicadas a
  producción), y `investment_theses` (039) sigue sin tocarse.

## 3. Pendientes conocidos, explícitamente no resueltos en Fase 2

- Paridad mobile de `vault_links` + panel de relaciones (ver arriba).
- Conteo real de filas de la tabla huérfana `investment_theses` (039) —
  sigue pendiente de una consulta de solo lectura que Diego mismo
  ejecute; nunca se intentó desde este lado.
- Aplicar las migraciones 132/133 a cualquier Supabase real (local o
  producción) — no se ha hecho en ningún momento de Fase 1 ni Fase 2.
- Verificación manual en navegador/dispositivo contra un backend vivo —
  bloqueada en este entorno por la ausencia de Postgres/Supabase local
  (documentado desde la validación de Fase 1).
- La tercera categoría de `vault_links` (comparaciones multi-ticker/ETF)
  sigue fuera de alcance — no hay contenido de comparaciones persistido.

## 4. Qué sigue (sin autorizar todavía)

Con Fase 2 cerrada, las opciones abiertas por el plan original de Fase 0
son, sin orden implícito de prioridad:

1. **Fase 2D-mobile** — cerrar la asimetría de relaciones en mobile.
2. **Thesis vs Reality** — la pieza central del ecosistema (comparar la
   tesis personal versionada contra lo que realmente pasó, usando
   `company_valuations` + `investment_graph_events` + `thesis_tracker`,
   según el diseño de Fase 0).
3. **Arthur Contextual Intelligence** — integrar recuperación selectiva
   del Vault/relaciones en el contexto dinámico de Arthur (nunca en
   `deep_ctx`, nunca extracción de IA en tiempo de escritura), según el
   diseño de Fase 0.

Ninguna de las tres está autorizada todavía. Se espera la decisión de
Diego sobre cuál sigue, y bajo qué alcance.
