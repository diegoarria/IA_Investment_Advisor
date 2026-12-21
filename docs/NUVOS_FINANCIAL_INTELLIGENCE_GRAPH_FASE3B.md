# Nuvos Financial Intelligence Graph — Fase 3B: Thesis vs. Reality (Web UI)

Estado: **completa, local, esperando aprobación.** Sin cambios de
backend/producción/Supabase remota, sin commits, pushes ni deploys.

## 1. Resumen ejecutivo

Fase 3B conecta la Web al endpoint de Fase 3A: cada fila de "Tus tesis"
en `/journal` gana un toggle "Ver Tesis vs. Realidad" que despliega las
tres bandas — cuantitativa, riesgos, cualitativa — **siempre por
separado**, nunca fusionadas, siguiendo la regla de presentación del
diseño aprobado (`docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE3.md §4`).

## 2. Qué se construyó

- `frontend/web/src/lib/api.ts` (modificado): `researchEngineApi.
  getThesisVsReality(ticker, lang?)`, más los tipos
  `ThesisVsReality`/`ThesisVsRealityQuantitative`/`ThesisVsRealityRisks`/
  `ThesisVsRealityQualitative`/etc., calcados 1:1 de la forma de
  respuesta real del backend (§3 de `..._FASE3A.md`).

- `frontend/web/src/app/journal/page.tsx` (modificado):
  - Nuevo componente `ThesisVsRealityPanel`: renderiza las tres bandas.
    - **Cuantitativa**: "cuando escribiste tu tesis (fecha)" vs. "hoy",
      cada una con su valor justo estimado. Si `model_version_matches`
      es `false`, se muestra una nota de que no son directamente
      comparables, en vez de ocultarlo. Si `available` es `false`, un
      mensaje explícito distinto según la razón (sin valuación histórica
      / sin valuación vigente) — nunca un número inventado.
    - **Riesgos**: listas separadas de "riesgos nuevos desde entonces" y
      "riesgos que ya no aparecen" (o un mensaje de "sin cambios" si
      ambas están vacías); mismo principio de mensaje explícito cuando no
      hay contenido editorial publicado disponible.
    - **Cualitativa**: reutiliza la forma de datos que ya devuelve el
      Thesis Tracker existente (`what_changed`,
      `thesis_change_explanation`, y las 5 listas de claims) — el mismo
      contenido que el botón "Revisar" ya mostraba, ahora disponible
      también sin crear una versión nueva.
  - `ThesisRow` gana el estado y el fetch perezoso (`handleToggleVsReality`
    — solo pide los datos la primera vez que se abre, no en cada toggle)
    y el botón junto a "Revisar".
  - La regla de presentación está escrita como comentario directamente
    encima del componente, para quien lo edite después: nunca un
    porcentaje junto a un signo de dólar, nunca "rendimiento" — siempre
    "el valor justo estimado cambió de $A a $B".

- Locale (`es.json`/`en.json`): nueva clave
  `investmentJournal.theses.vsReality.*` (23 strings) — todos los textos
  revisados contra la regla de presentación; ninguno usa palabras como
  "rendimiento", "ganancia", "retorno" o cualquier framing de
  compra/venta.

## 3. Verificación

- `npx tsc --noEmit` sobre todo `frontend/web` — **0 errores**.
- `npx next build` — build de producción completo sin errores; `/journal`
  compila con los cambios (9.85 kB → 10.9 kB, crecimiento esperable por
  el nuevo componente/estado, dentro del rango normal de cualquier otra
  pantalla).
- JSON de ambos locales validado como sintácticamente correcto.
- No se pudo probar manualmente en navegador contra un backend vivo —
  misma limitación de entorno de siempre (sin Postgres/Supabase local
  accesible aquí).

## 4. Decisiones de diseño

- **Fetch perezoso, no en cada render**: abrir el toggle solo pide los
  datos la primera vez (`if (vsRealityData) return;`) — reabrir y cerrar
  no vuelve a pegarle al endpoint Premium innecesariamente.
- **Mismo lugar que "Revisar", no una pantalla nueva**: consistente con
  cómo se integró "notas vinculadas" en Fase 2D — Journal ya es donde el
  usuario gestiona su tesis, no hacía falta una ruta nueva.
- **Nada de mobile en este incremento** — Journal no tiene equivalente en
  mobile todavía (asimetría ya documentada desde el cierre de Fase 2); por
  eso el plan original marcó 3C como "evaluar, no construir
  automáticamente" (ver `..._FASE3.md §6`).

## 5. Pendientes / fuera de alcance de 3B

- Prueba manual en navegador contra un backend vivo (misma limitación de
  siempre).
- Mobile (3C) — pendiente de la decisión de Diego sobre si construir
  primero la pantalla "Tus tesis" en mobile (no existe hoy) antes de
  llevar Thesis vs. Reality ahí.

## 6. Restricciones respetadas

Sin acceso ni cambios a Supabase/producción remota. Sin migraciones. Sin
backend tocado en este incremento (0 archivos de `backend/` modificados).
Sin commits, pushes ni deploys.

## 7. Recomendación

Fase 3B está lista para revisión y aprobación. Con 3A y 3B completos,
Thesis vs. Reality está funcionalmente completo en Web. Queda pendiente
decidir el alcance de 3C (mobile) — o, si Diego prefiere, cerrar Fase 3
en Web por ahora y decidir el siguiente bloque del roadmap.
