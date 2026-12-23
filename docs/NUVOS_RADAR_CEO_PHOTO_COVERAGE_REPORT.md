# Nuvos Radar — Iniciativa de Cobertura de Fotos de CEO

Fecha de cierre: 2026-12-23

Este documento resume las 4 fases autorizadas de la iniciativa de cobertura de fotografías de CEO en Nuvos Radar. Todo el trabajo se ejecutó directamente contra Supabase (Storage + datos), sin cambios de código ni migraciones; este documento existe solo para dejar trazabilidad versionada en el repositorio.

## 1. Arquitectura (sin cambios de código)

- Campo `leadership.ceo.photo_url` ya existía en el JSONB de `company_qualitative_content` — no se requirió migración.
- Componentes de frontend ya soportaban fallback a iniciales cuando `photo_url` es nulo: `CeoAvatar` y `CeoPhotoOrInitials` (web, `frontend/web/src/components/subvaluadas/`), y su equivalente en mobile (`frontend/mobile/src/components/subvaluadas/ConocerLiderazgoContent.tsx`).
- Nuevo bucket de Supabase Storage: `ceo-photos` (público, límite 3MB, solo JPEG/PNG), creado siguiendo el mismo patrón que el bucket preexistente `avatars`.

## 2. Cobertura inicial (Fase 1 — Auditoría)

- 32 de 149 tickers publicados ya tenían foto (todas con origen Wikimedia Commons).
- 117 CEOs sin foto, investigados con fuentes oficiales, proxy statements, press kits y medios financieros. Se excluyeron explícitamente imágenes generadas por IA, personas incorrectas y fotos de predecesores.

## 3. Clasificación y recuperación de licencias (Fase 2)

- **Grupo A (24 tickers)**: licencia limpia (CC/dominio público) — candidatos a integración inmediata.
- **Grupo B (~39-40 tickers)**: fotos oficiales localizadas, licencia pendiente de confirmar — documentadas, **no integradas**.
- **Grupo C (10 casos especiales)** y **Grupo D (43 sin resultado)**: segunda pasada de búsqueda; la mayoría permanece sin fuente utilizable.

Hallazgos de identidad/ticker resueltos en esta fase:
- **AES**: CEO registrado (Andrés Gluski) ya no vigente.
- **MRSH**: confirmado como ticker correcto de Marsh & McLennan (no MMC).
- **PCG**: confirmado Patti Poppe como CEO de PG&E Corporation (no el CEO de la subsidiaria).
- **NOC**: confirmado que Kathy Warden sigue siendo CEO.
- **GD y WM**: sucesiones anunciadas con fecha efectiva futura — dejadas intactas.

## 4. Integración controlada (Fase 3 — 2026-12-23)

- Corrección de dato: **AES** — CEO actualizado de Andrés Gluski a **Ricardo Manuel Falú** (Gluski permanece como Chairman), con fuentes primarias registradas en `leadership.ceo.source_name`.
- De los 24 tickers del Grupo A más SRE, T, TMO y CDNS autorizados, la verificación directa de identidad/licencia (contra la API de Wikimedia, no solo reportes de subagentes) excluyó 4 casos:
  - **NOC**: la foto candidata correspondía a otra persona, no a Kathy Warden.
  - **PANW**: licencia CC apoyada en una foto de Getty Images vía un atajo de la lista blanca de Commons — riesgo legal no resuelto.
  - **PLTR**: la imagen tenía una nota de uso explícita que prohíbe uso comercial/publicitario.
  - **TMO**: única foto candidata con más de 6 años de antigüedad, cuyo propio metadato de Wikidata la identificaba como Donald Trump, no Marc Casper.
- Resultado: **24 fotos integradas** (21 del Grupo A original + SRE + T + CDNS), cada una con atribución, licencia y verificación de identidad registradas en los campos `photo_url`, `photo_source_url`, `photo_rights_holder`, `photo_license`, `photo_verified_at`.

## 5. QA final (Fase 4)

- Revisión visual íntegra de las 24 fotos integradas.
- Campos de cumplimiento de licencia añadidos a las 24: `photo_license_url`, `photo_share_alike_required`, `photo_attribution_text`, `photo_modifications_note`, `photo_status`.
- **Bug encontrado y corregido**: la foto de **MRNA** se mostraba rotada 90° por no respetarse el tag EXIF de orientación del archivo original. Corregido reprocesando la imagen ya almacenada (sin buscar fuente nueva), re-subida a `ceo-photos/MRNA.jpg`.
- **6 fotos retiradas** por no alcanzar el estándar profesional (mismo mecanismo: `photo_url=None`, fallback a iniciales, con `photo_status: "retired_pending_better_source"`, `photo_retired_at`, `photo_retired_reason`):
  - **ROK** (Blake Moret) — única foto CC disponible era una captura de videollamada de baja resolución (393×321px), sujeto mirando hacia abajo.
  - **DIS** (Josh D'Amaro) — foto casual de un evento benéfico (Warrior Games), camiseta gris, gafete de evento visible.
  - **LMT** (James Taiclet) — captura de audiencia congresional, otra persona visible al fondo, cartel de mesa con el apellido.
  - **UNH** (Stephen Hemsley) — mismo patrón: audiencia congresional, varias personas al fondo, cartel de mesa con el apellido.
  - **WFC** (Charles Scharf) — captura de video pixelada de audiencia congresional, rostro de otra persona parcialmente visible.
  - **TSM** (C.C. Wei) — ojos cerrados (a media risa), mano de otra persona apoyada en su hombro desde fuera de cuadro.
- Reverificadas las 24 asociaciones ticker→CEO→foto: sin duplicados de URL, sin cruces incorrectos.
- Confirmado AES: Ricardo Manuel Falú (CEO) / Andrés Gluski (Chairman).

## 6. Estado final de cobertura

| Categoría | Cantidad |
|---|---|
| Fotos ya existentes antes de la iniciativa | 32 |
| Fotos nuevas activas (Fase 3+4) | 18 |
| **Total con foto activa** | **50 de 149 (~34%)** |
| Retiradas (fallback a iniciales, pendientes de mejor fuente) | 6 (ROK, DIS, LMT, UNH, WFC, TSM) |
| Corrección de dato de CEO sin foto | 1 (AES) |
| Documentadas con licencia pendiente, no integradas (Grupo B) | ~39-40 |
| Sin fuente utilizable encontrada (Grupo C/D) | ~50 restantes |

Tickers con foto activa tras la iniciativa (18 nuevos, además de los 32 preexistentes):
AMGN, BAC, BX, C, CME, FDX, INTC, INTU, LLY, QCOM, SBUX, TSLA, XOM, MRNA, PFE, SRE, T, CDNS.

## 7. Garantías de cumplimiento

- Ninguna imagen sin licencia suficiente fue incorporada.
- Ninguna información financiera ni análisis fundamental fue modificada.
- Ningún otro CEO ni ticker fuera del alcance autorizado fue tocado.
- Nuvos Vault no fue tocado.
- No se ejecutaron migraciones (todo vía campos JSONB preexistentes).
- No se realizaron commits, push ni despliegues durante la ejecución de las 4 fases; este documento es el primer artefacto versionado de la iniciativa.
