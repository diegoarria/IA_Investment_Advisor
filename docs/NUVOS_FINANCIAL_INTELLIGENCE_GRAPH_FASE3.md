# Nuvos Financial Intelligence Graph — Fase 3: Thesis vs. Reality

Estado: **propuesta de diseño, sin código todavía.** Esperando aprobación
antes de implementar, mismo método que Fase 0 → Fase 1 → Fase 2.

## 1. Qué cambia respecto al diseño original (Fase 0, §5)

Fase 0 esbozó esto a alto nivel, con dos cosas marcadas como
"pendiente de verificar en Fase 1/3, no bloqueante": el endpoint de memo
y el detalle interno de `thesis_tracker.compute_thesis_review`. Verifiqué
ambas antes de proponer el plan de implementación:

1. **El Investment Memo (`GET /research-engine/company/{ticker}/memo`) no
   persiste nada** — confirmado leyendo `memo_engine.py` completo: es un
   ensamblador puro, cero llamadas a `.table(`/insert. Se trata igual que
   el dossier: recalculado bajo demanda, no es candidato a tipo de
   contenido del Vault.

2. **La banda cualitativa de "Thesis vs. Reality" ya existe y está en
   producción** — esta es la corrección más importante al plan original.
   `thesis_tracker.compute_thesis_review` ya compara la tesis vigente del
   usuario contra el timeline real de eventos (`investment_graph_events`
   vía `get_company_timeline`) usando una llamada de IA real
   (`ai_service.generate_thesis_review`), y produce exactamente lo que
   Fase 0 pedía como "veredicto cualitativo": `what_changed`,
   `thesis_change_explanation`, variables confirmadas/rotas, riesgos
   vigentes/invalidados/nuevos. Está conectado a
   `POST /research-engine/company/{ticker}/thesis/review` (Premium), y la
   pantalla `/journal` (Web) ya lo invoca con el botón "Revisar" y muestra
   el resultado. **No hay que construir esto — ya está construido y
   funcionando.**

3. **Los nombres de campo de `assumptions` que Fase 0 supuso
   (`growth_factors`, `operating_margin_factors`, `terminal_roic_factors`)
   no existen en el esquema real.** Verificado contra
   `company_valuation_service.py`: la columna `assumptions` de
   `company_valuations` realmente contiene `discount_rate_pct`,
   `fcf_assumptions`, `bear`, `bull`, `peer_count`, y `dual_track`
   (`earnings_track_value`, `fcf_track_value`,
   `earnings_track_weight_pct`, `fcf_track_weight_pct`,
   `blended_fair_value`). El diseño de la banda cuantitativa de abajo usa
   estos campos reales, no los supuestos.

## 2. Qué falta realmente construir

Con el punto 2 resuelto, lo que Fase 0 imaginaba como "Thesis vs. Reality"
se reduce a dos piezas genuinamente nuevas, más una de integración:

### A) Banda cuantitativa (nueva)

Comparar la valuación de Nuvos al momento de crear la tesis vs. la
valuación vigente hoy, por supuesto, nunca como "rendimiento":

- Buscar en `company_valuations` la fila con `computed_at <=
  user_investment_theses.created_at` más reciente para ese ticker (la
  valuación "tal como era" cuando se escribió la tesis).
- Comparar contra la fila `is_current = true` de hoy.
- Si no existe ninguna fila histórica anterior a esa fecha →
  `available: false`, con un motivo explícito ("no hay valuación histórica
  disponible para esta fecha") — nunca interpolar ni inventar un número.
- Si `model_version` difiere entre ambas filas → se muestran igual, pero
  marcadas `model_version_matches: false`, con una nota de que no son
  directamente comparables (el modelo cambió, no solo los datos).
- El diff es por campo: `intrinsic_value_usd`, `discount_rate_pct`,
  `bear`, `bull`, y (cuando ambas filas lo tengan) los campos de
  `dual_track`. Todo expresado como "el valor justo estimado cambió de $A
  a $B porque [supuesto] cambió de X a Y" — nunca "tu posición rindió N%".

### B) Banda de riesgos (nueva)

Mismo patrón que la cuantitativa, pero sobre `company_qualitative_content`
(editorial de Nuvos, ya en producción desde el lanzamiento de Radar):
comparar el array `risks` de la versión publicada vigente al momento de
la tesis vs. la versión publicada vigente hoy. Diff determinista por
`category` (sin IA): riesgos que aparecieron después de la tesis, riesgos
que ya no están en la versión vigente. Si no hay contenido editorial para
ese ticker → `available: false`, mismo principio de nunca fabricar.

### C) Integración (no es cómputo nuevo)

Una vista que presenta las tres bandas **por separado, nunca fusionadas
en un solo score** (regla explícita de Fase 0, §5, que se mantiene):
cuantitativa (A), riesgos (B), y cualitativa (la ya existente, descrita
en el punto 2 — para la vista, se reutiliza
`thesis_tracker.compute_thesis_review` directamente, SIN pasar por
`compute_and_save_thesis_review`, para que abrir la vista no cree una
nueva versión de la tesis cada vez; el botón "Revisar" de Journal sigue
siendo la acción explícita que sí versiona).

## 3. Diseño del endpoint

`GET /api/research-engine/company/{ticker}/thesis-vs-reality` — mismo
patrón de Premium-gating que `/thesis/review` (código idéntico: perfil →
`_is_premium` → 402 si no). Si no hay tesis propia vigente para ese
ticker → 404 explícito ("No hay una tesis propia para comparar"), igual
que ya hace `/thesis/review`.

Forma de respuesta (todo aditivo, nada fusionado):

```json
{
  "ticker": "AAPL",
  "thesis_created_at": "2026-08-01T...",
  "quantitative": {
    "available": true,
    "as_of": "2026-08-01T...", "current_as_of": "2026-12-10T...",
    "model_version_matches": true,
    "historical": { "intrinsic_value_usd": 180.0, "discount_rate_pct": 8.2, "bear": 150.0, "bull": 210.0 },
    "current":    { "intrinsic_value_usd": 195.0, "discount_rate_pct": 7.9, "bear": 160.0, "bull": 225.0 }
  },
  "risks": {
    "available": true,
    "as_of_version": 3, "current_version": 5,
    "added":   [{ "category": "regulacion", "explanation": "..." }],
    "removed": []
  },
  "qualitative": {
    "available": true,
    "what_changed": "...", "thesis_change_explanation": "...",
    "confirmed_variables": [...], "broken_variables": [...],
    "still_valid_risks": [...], "invalidated_risks": [...], "new_risks": [...]
  }
}
```

Nada de esto requiere una migración nueva — las tres tablas que lee
(`user_investment_theses`, `company_valuations`, `company_qualitative_content`)
ya existen, ya están en producción, y el endpoint solo lee.

## 4. Regla de presentación (se mantiene de Fase 0, ahora también para UI)

El delta de valor justo se presenta siempre como comparación de supuestos
("el modelo ahora estima $X en vez de $Y porque..."), nunca como
rendimiento de la inversión ni como recomendación de compra/venta — ni en
el backend (los nombres de campo ya evitan "return"/"performance") ni en
el copy de la UI. Esto es revisable explícitamente antes de aprobar la UI
(punto C del roadmap, abajo).

## 5. Dónde vive en la UI

Se extiende `/journal` (Web) — ya es donde vive "Tus tesis" con el botón
"Revisar". Cada `ThesisRow` gana un nuevo toggle "Ver Tesis vs. Realidad"
que despliega las tres bandas. No es una pantalla nueva ni una ruta nueva:
mismo lugar donde el usuario ya gestiona su tesis, consistente con cómo
Fase 2D conectó "notas vinculadas" al mismo componente.

Mobile no tiene hoy una pantalla "Tus tesis" equivalente a Journal — eso
es parte de la asimetría ya documentada en el cierre de Fase 2. Construir
esa pantalla en mobile no es parte de Fase 3; ver sección 7.

## 6. Plan de incrementos propuesto

Mismo ritmo que Fase 2 — cada incremento se entrega con su propio reporte
y espera aprobación antes del siguiente:

1. **3A — Backend**: `thesis_vs_reality_service.py` (las dos funciones de
   diff nuevas, A y B) + el endpoint del §3 + tests (incluyendo
   explícitamente el caso "sin valuación histórica" y el caso
   "model_version no coincide" — nunca solo el camino feliz).
2. **3B — Web UI**: el toggle en `/journal`'s `ThesisRow`, las tres bandas
   renderizadas por separado, con el copy revisado contra la regla del
   §4.
3. **3C — Mobile**: evaluar en ese momento si construir primero la
   pantalla "Tus tesis" en mobile (prerequisito que hoy no existe) o
   diferir Thesis vs. Reality en mobile hasta que exista.

## 7. Explícitamente fuera de alcance de Fase 3

- Ninguna migración nueva.
- Ninguna tabla nueva.
- Ninguna llamada de IA nueva (la única pieza con IA — la banda
  cualitativa — reutiliza la que ya existe y ya está pagada/medida en
  `llm_usage_log`).
- No se toca `thesis_tracker.py`, `thesis_engine.py` ni el endpoint
  `/thesis/review` existente — todo lo nuevo es aditivo, en un servicio y
  endpoint propios.
- La pantalla "Tus tesis" de mobile (prerequisito de 3C) se evalúa, no se
  construye automáticamente dentro de esta fase.

## 8. Restricciones (se mantienen, todo el proyecto)

Sin acceso ni cambios a Supabase/producción remota. Sin migraciones. Sin
commits, pushes ni deploys. Cada incremento (3A, 3B, 3C) espera
aprobación explícita antes de empezar el siguiente, mismo método que
Fase 1 y Fase 2.

---

**Pregunta para Diego antes de empezar 3A:** ¿apruebas este diseño —en
particular, la corrección de que la banda cualitativa ya existe y no hay
que construirla, y el alcance de las bandas cuantitativa/riesgos como se
describen arriba— para que empiece con el incremento 3A (backend)?
