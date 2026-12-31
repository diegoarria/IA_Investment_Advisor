# Nuvos Radar Mobile — Institutional Luxury (fase de diseño, 2026-12-30)

Documento de diseño y planificación. **Nada de esto está wireado a producción.** El prototipo visual vive en archivos nuevos y aislados (ver §6) y se navega manualmente en Expo Go — no es alcanzable desde ninguna pantalla real de la app.

---

## 0. Diagnóstico — los 3 problemas del brief

1. **"El usuario no entiende inmediatamente qué puede hacer"** — hoy Resumen abre con una fila de identidad y luego una cascada de tarjetas todas con el mismo peso visual. No hay un ancla clara de "qué significa esto para mí".
2. **"El contenido se percibe demasiado textual"** — varias secciones (Negocio, Industria) son principalmente párrafos con una barra o pill ocasional.
3. **"No hay jerarquía clara entre información principal, análisis y navegación"** — la navegación de 7 secciones (píldoras scrolleables) tiene el mismo peso visual que el contenido; no hay indicio de progreso ni de "dónde estoy en el recorrido".

La dirección Institutional Luxury resuelve los tres con: **un ancla hero por pantalla** (nunca una lista plana), **gráficos reales en vez de texto cuando el dato lo permite**, y **una navegación con jerarquía propia** (subrayado + tira de progreso, separada visualmente del contenido).

---

## 1. Arquitectura UX — entrada a una empresa

```
┌─────────────────────────────────────┐
│ ← [back]            [bookmark][share]│  Acciones secundarias, nunca flotantes
│  [N]  Nova Semiconductor Inc.        │  Identidad — UNA sola vez en toda la
│       NOVA · NASDAQ · Semiconductores│  experiencia (header compartido;
│                         $712.07      │  ninguna sección la repite)
│                         -0.04 (-0.31)│
├─────────────────────────────────────┤
│ Resumen Negocio Finanzas Líderes ... │  Navegación — subrayado animado,
│ ▬▬▬▬▬▬▬░░░░░░░░░░░░░░░░░░░░░░░░░░░░  │  + tira de progreso de 7 segmentos
├─────────────────────────────────────┤
│  [Prototipo — datos ficticios]       │
│ ┌───────────────────────────────┐   │
│ │  -52.7%  Subvalorada          │   │  ACCIÓN PRINCIPAL — ancla visual,
│ │  $712.07        $1,505.20     │   │  responde "qué significa esto"
│ └───────────────────────────────┘   │  antes de leer una sola palabra
│ ┌───────────────────────────────┐   │
│ │  (91) Score Nuvos             │   │  Segunda jerarquía: calidad del
│ └───────────────────────────────┘   │  negocio, no solo precio
│ ┌───────────────────────────────┐   │
│ │  "Diseña y fabrica memoria..." │   │  Introducción editorial — UNA
│ └───────────────────────────────┘   │  línea, nunca un párrafo
│  Para empezar →  [Negocio][Líderes]  │  Descubrimiento guiado — 3 accesos
│                            [Riesgos] │  directos, cada uno con 1 dato real
└─────────────────────────────────────┘
```

Reglas de la arquitectura:

- **Identidad una sola vez.** Vive en el encabezado compartido de las 8 pantallas. Ninguna sección individual repite avatar/nombre/ticker — error que SÍ existía en la versión actual de producción y que ya corregimos el 2026-12-29 en `ResumenContent.tsx` (este prototipo generaliza esa misma regla a las 7 secciones).
- **Acción principal = lo primero que se ve**, no lo que exige scroll. En Resumen es el veredicto de valoración; en cada sección profunda es el dato más accionable de esa sección (ver §2).
- **Navegación por tap, en cualquier momento** — cada una de las 7 secciones es alcanzable con un solo tap desde cualquier otra, sin tener que "volver a Resumen primero".
- **Indicador de progreso** — tira de 7 segmentos debajo del nav, se llena hasta la sección activa. Opcional por spec; se implementó porque cuesta casi nada y refuerza la sensación de recorrido guiado.
- **Descubrimiento guiado** — carrusel horizontal de 3 tarjetas en Resumen, cada una apunta a una sección distinta con un dato real de esa sección (nunca genérico). Reemplaza la grilla plana de 7 filas que existe hoy en producción.

---

## 2. Las 7 secciones — composición propia, no 7 variantes de la misma tarjeta

| # | Sección | Ancla visual (lo primero que se ve) | Visual distintivo |
|---|---|---|---|
| 1 | Resumen | Veredicto de valoración (±%, enorme) | Tarjeta hero + dona de Score + carrusel de descubrimiento |
| 2 | Negocio | Titular "¿Cómo gana dinero?" | **Dona** de ingresos por segmento |
| 3 | Finanzas | Barras agrupadas ingresos/FCF por año | **Barras de evolución temporal** (nunca dona) |
| 4 | Líderes | Foto/iniciales del CEO a tamaño hero | Tarjeta de persona + fila de equipo directivo |
| 5 | Industria | % de mercado propio vs. rivales | **Barras de comparación** entre competidores (nunca evolución en el tiempo) |
| 6 | Valuación | Precio actual + barra de escenarios con marcador "Hoy" | Barra de rango, la versión completa de la de Resumen |
| 7 | Riesgos | Lista de tarjetas con ícono + badge de severidad | Única sección sin gráfico — la densidad está en la lista, no en una sola tarjeta |

Cada sección usa un tipo de visualización distinto a propósito (dona / barras-en-el-tiempo / barras-de-comparación / avatar-hero / barra-de-rango / lista) para que nunca se sientan intercambiables.

---

## 3. Design System

### Color (`luxproto/luxTheme.ts`)
Hereda el fondo estándar de la app (`#03060e` dark / `#f4f7fb` light, decisión del 2026-12-30) y el verde de marca (`#16A34A`, decisión del 2026-12-15) — **no se revierte ninguna de las dos**. Se agregan 3 niveles de "superficie" (antes solo había 2: card/raised) para dar sensación de profundidad sin sombras duras, y un dorado (`#D4A24C`) reservado EXCLUSIVAMENTE para el número hero de Score Nuvos — nunca decorativo, nunca en más de un lugar por pantalla.

### Tipografía
Roles explícitos, cada uno con su propia `fontFamily` real (DMSans_400/500/600/700/800, ya cargadas) — **nunca `fontWeight` numérico sobre una sola fuente Regular**, que es la causa raíz del bug de texto "entrecortado" que diagnosticamos y corregimos esta misma sesión en `RadarJourneyNav.tsx`. Esto es una regla de diseño, no solo un detalle técnico: cualquier implementación real de esta dirección debe fijar `fontFamily` por rol, no `fontWeight`.

| Rol | Tamaño | Uso |
|---|---|---|
| Display | 36 | precio/% hero |
| Metric | 24 | cifra secundaria destacada |
| Headline | 20 | título de pantalla |
| Title | 16 | título de tarjeta |
| Body | 14 | texto principal (piso real de legibilidad) |
| Caption | 12 | texto secundario |
| Micro | 10.5 | SOLO etiquetas uppercase |

### Espaciado y radios
Grid de 8pt: `4/8/12/16/24/32`. Radios: `10` (chip), `16` (elemento interno), `22` (tarjeta), `999` (pill).

### Bordes y sombras
Bordes de 1px, verde a baja opacidad (14-30%) — nunca sombra dura sobre fondo oscuro (ilegible); en light mode, el mismo borde verde tenue hace el trabajo de separación visual.

### Iconografía
Ionicons *-outline exclusivamente, 3 tamaños fijos: 14 (inline/nav), 17 (dentro de ícono cuadrado/círculo), 24 (empty state).

### Componentes de datos (`luxproto/LuxPrimitives.tsx`)
`LuxCard`, `LuxSectionLabel`, `LuxBadge`, `LuxStatTile`, `LuxDonut`, `LuxBarRow`, `LuxScenarioBar`, `LuxCtaLink`, `LuxEmptyState` — 9 primitivas cubren las 7 secciones completas sin un solo componente de un solo uso.

### Navegación (`luxproto/LuxShell.tsx`)
Subrayado animado por tap + tira de progreso de 7 segmentos. El swipe entre secciones adyacentes (como Camera/Stories) se evaluó pero **no se implementó en este prototipo** — ver riesgo técnico en §5.

### Estados de carga / vacíos / error
Reutilizar el patrón ya establecido en producción (`RadarLoadingSkeleton`, `RadarEmptyState`, `RadarEditorialOnlyFallback`) — **no se diseñó un sistema nuevo**, porque el real ya resuelve bien "ausencia de dato ≠ error", que es la regla de oro de Diego para estos casos. `LuxEmptyState` en el prototipo es solo un wrapper visual del mismo patrón.

### Animaciones (especificación, no implementadas en el prototipo estático)
- Cambio de sección: crossfade + slide sutil, 180ms.
- Entrada de tarjetas al montar: fade-up escalonado, 40ms de stagger entre tarjeta y tarjeta, nunca más de 250ms total.
- Subrayado de nav: spring, no linear.

---

## 4. Prototipo visual — Entregable 4

8 pantallas reales (React Native, no mockups estáticos), navegables en Expo Go, con datos 100% ficticios (**Nova Semiconductor Inc. / NOVA no existe** — la imagen de referencia usó Micron solo como dirección visual, nunca como fuente de datos reales).

**Cómo verlo:** con el servidor de Expo corriendo, abre en Safari (en el teléfono) la URL `exp://<tu-ip>:8081/--/subvaluadas/radar-lux` (la IP/puerto exactos los imprime la terminal donde corre `npx expo start`). Desde ahí, la navegación superior lleva a las 7 secciones.

Cubre: jerarquía de contenido (§1-2), navegación (nav + progreso), interacción principal (tap en cualquier tarjeta del carrusel de descubrimiento navega a su sección), y comportamiento con contenido largo (tesis de inversión larga, biografía de CEO, explicación de riesgo — todo con `numberOfLines` donde corresponde, nunca corta a media palabra).

---

## 5. Auditoría técnica — Entregable 5

### Reutilizable sin cambios
`useRadarDiagnostic`, `useRadarEditorialContent` (capa de datos — cero cambios en ningún escenario de implementación real), `StockAvatar`, patrón foto→iniciales de CEO, `radarColorsFor`/`hexToRgba` (el acento verde y el fondo estándar no cambian), disciplina de "ausencia de dato ≠ error" ya implementada en `RadarEditorialOnlyFallback.tsx`.

### Debe rediseñarse (si se aprueba pasar a producción)
- `RadarJourneyNav.tsx` → nav con subrayado + tira de progreso (reemplaza las píldoras scrolleables).
- `RadarHeader` (dentro del mismo archivo) → mantiene identidad+precio, sin cambios de datos, solo de composición visual.
- `design/radarTheme.ts`/`RadarPrimitives.tsx` → evolucionar hacia los 3 niveles de superficie y los roles tipográficos explícitos de §3 (evolución, no reemplazo — mismo verde, mismo fondo).
- Los 7 `*Content.tsx` de producción (`ResumenContent`, `EntenderNegocioContent`, `EntenderFinanzasContent`, `ConocerLiderazgoContent`, `EntenderIndustriaContent`, `EntenderValuacionContent`, `RiesgosAVigilarContent`) → cada uno adopta la composición de su sección (§2), con sus datos reales actuales — ningún campo nuevo, ninguna llamada nueva.

### Componentes nuevos necesarios (ya prototipados en `luxproto/`, listos para evolucionar a producción)
`LuxDonut`, `LuxBarRow`, `LuxScenarioBar`, `LuxStatTile`, `LuxDiscoveryCarousel`.

### Archivos implicados (futura implementación real)
Los 7 archivos de contenido arriba + `RadarJourneyNav.tsx` + `RadarPhaseScreen.tsx` (shell) + `design/RadarPrimitives.tsx` + `design/radarTheme.ts`. Ningún archivo de `lib/` (hooks, tipos, formatters) necesita cambios — es una fase 100% de presentación.

### Dependencias
Ninguna nueva. `react-native-svg` y `expo-linear-gradient` ya están en el proyecto y cubren dona/barras/degradados.

### Riesgos
1. **Swipe entre secciones** (mencionado como posible mejora, no implementado): una sección con scroll vertical interno (p. ej. Riesgos, con muchas tarjetas) puede competir por el gesto con un swipe horizontal de cambio de sección — requiere `react-native-pager-view` o gestión cuidadosa de gestos. Recomendación: no implementarlo en la primera etapa; el tap en el nav ya cumple "saltar a cualquier sección".
2. **Datos reales incompletos por ticker**: no todas las empresas tienen `financialTrends`, `revenueBreakdown` o `leadership.ceo.photo_url` — cada sección debe mantener la misma disciplina de "honestidad de ausencia" que ya existe (fallback a estado vacío real, nunca dato inventado para llenar el espacio del nuevo diseño).
3. **Alcance de la migración**: migrar las 7 secciones de golpe es más grande que cualquier cambio incremental hecho hasta ahora. Recomendación de implementación por etapas:
   - Etapa 1 — Resumen (el de mayor tráfico, ya tiene la base de la redecoración del 2026-12-30).
   - Etapa 2 — Valuación + Negocio (las dos con el gráfico más distintivo).
   - Etapa 3 — Finanzas + Industria.
   - Etapa 4 — Líderes + Riesgos.
4. **Nav/progreso compartido**: como `RadarJourneyNav.tsx` lo usan las 8 pantallas, su rediseño debe ir primero o junto con la Etapa 1 — no puede quedar a medias (una pantalla con nav nuevo y otra con el viejo se vería roto).

---

## 6. Archivos del prototipo (no producción)

```
frontend/mobile/src/components/subvaluadas/luxproto/
  luxTheme.ts            — Design system (color/tipografía/espaciado)
  luxFixture.ts           — Dataset ficticio (Nova Semiconductor / NOVA)
  LuxPrimitives.tsx       — Componentes de datos compartidos
  LuxShell.tsx            — Header + nav + progreso + carrusel de descubrimiento
  LuxScreen.tsx           — Envoltorio compartido de las 8 pantallas
  LuxResumen.tsx / LuxNegocio.tsx / LuxFinanzas.tsx / LuxLideres.tsx /
  LuxIndustria.tsx / LuxValuacion.tsx / LuxRiesgos.tsx

frontend/mobile/app/subvaluadas/radar-lux/
  _layout.tsx, index.tsx, negocio.tsx, finanzas.tsx, lideres.tsx,
  industria.tsx, valuacion.tsx, riesgos.tsx
```

Ninguno de estos archivos es importado por código de producción. `tsc --noEmit` y la suite de Jest completa (53/53 suites, 516/516 tests) se mantienen limpios — cero regresión.

**Esperando tu aprobación antes de implementar cualquiera de estos cambios en producción.**
