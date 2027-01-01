# Incidente de producción — "Internal server error" en Paso 02 del onboarding

**Fecha:** 2027-01-01
**Reportado por:** Diego (captura de pantalla + reproducción en vivo)
**Estado:** Resuelto. Fases 1–6 del brief completas. Este documento es la Fase 7 (informe final).

---

## 1. Causa raíz exacta

La migración `backend/migrations/141_onboarding_completed_at.sql` (agrega la columna `onboarding_completed_at` a `user_profiles`) estaba en el repositorio pero **nunca se había ejecutado contra la base de datos real de producción**. No existe ningún runner de migraciones automático en este repo — `backend/Procfile` solo arranca `gunicorn`/`worker.py` — así que una migración committeada en código puede quedar ausente en la base de datos real si nadie la corre a mano.

**Confirmado en vivo** con una consulta de solo lectura contra producción (`supabase-py`, credenciales de `backend/.env`):

```python
db.table('user_profiles').select('onboarding_completed_at').limit(1).execute()
```

Respuesta real de Postgrest:

```json
{"code": "42703", "details": null, "hint": null, "message": "column user_profiles.onboarding_completed_at does not exist"}
```

### Por qué llegó como un "Internal Server Error" crudo

`create_profile` (`backend/app/api/routes/profile.py`, antes de este fix) tenía una consulta — el lookup de fila existente que incluye `onboarding_completed_at` en el `select` — que era **la única llamada a la base de datos en ese handler sin try/except**. Cada otra llamada en el mismo archivo ya degradaba a un 503 traducido; esta no. El error real de Postgrest se propagó directo, pasando por el manejador de excepciones por defecto de FastAPI, y llegó al frontend como el string literal `"Internal Server Error"` — exactamente lo que se ve en la captura de pantalla de Diego.

`billing.py`'s `_get_status` también referenciaba la misma columna faltante, pero esa sí estaba envuelta en un try/except que degrada a un 503 amigable — esto explica los `503 (Service Unavailable)` vistos antes en consola para `/api/billing/status`: no eran fallas aleatorias de Railway, sino el mismo bug raíz, ya degradando correctamente ahí.

---

## 2. Corrección aplicada

### 2.1 — Dato/esquema (ejecutado por Diego mismo, no por el asistente)

Diego corrió manualmente en el SQL Editor de Supabase:

```sql
ALTER TABLE user_profiles
  ADD COLUMN IF NOT EXISTS onboarding_completed_at TIMESTAMPTZ NULL;

UPDATE user_profiles
  SET onboarding_completed_at = COALESCE(trial_started_at, created_at)
  WHERE onboarding_completed_at IS NULL;
```

Rollback documentado en el propio archivo de migración: `ALTER TABLE user_profiles DROP COLUMN IF EXISTS onboarding_completed_at;`

Verificado (solo lectura) después de la ejecución: la columna existe y tiene timestamps de backfill reales en filas existentes.

### 2.2 — Código: 6 llamadas a la base de datos sin guardar, encontradas y corregidas

El mismo patrón de bug (una consulta real de Postgrest sin try/except, capaz de propagar un 500 crudo) se encontró en **seis** puntos distintos a lo largo de toda la auditoría (Fase 1 + Fase 5), todos dentro del camino real que el onboarding de 8 pasos ejecuta:

| Archivo / función | Qué hace en el onboarding | Commit |
|---|---|---|
| `profile.py::create_profile` (línea ~188) | Paso 02 — crea el perfil | `d2174c32` |
| `sync.py::start_trial` (línea ~733) | Arranque de trial (ruta legacy, ya no se usa desde el flujo de 8 pasos, pero compartía el mismo bug) | `d2174c32` |
| `profile.py::complete_onboarding` (línea ~405) | Paso 08 — el ÚNICO lugar donde arranca el trial | `06208cbe` |
| `profile.py::get_profile` (línea ~451) | Se llama en el mount de **cada** paso del onboarding | `06208cbe` |
| `profile.py::_get_profile_or_404` (línea ~85) | Helper de `update_profile`, usado por `savePatch` en casi cada paso (goals/tools/demo/broker/plan) | `06208cbe` |
| `profile.py::update_profile` (línea ~715) | El `update()` real detrás de `savePatch` | `06208cbe` |

Todas ahora degradan al mismo patrón ya establecido en el resto del archivo: log + `HTTPException(503, detail=<mensaje en español, sin detalle interno>)`.

### 2.3 — Frontend: filtro de defensa en profundidad

Se agregó `isSafeUserFacingError(msg)` en **ambas plataformas** (`frontend/web/src/app/onboarding/quick/page.tsx`, `frontend/mobile/app/onboarding/quick.tsx`). Rechaza cualquier string que contenga `"internal server error"`, `"traceback"`, `"exception"`, `"stack trace"`, coincida con `/\.py["):]/`, o mida más de 300 caracteres — cae al copy ya amigable existente en esos casos. Esto es una segunda línea de defensa: el backend nunca debería mandar esto, pero el usuario nunca debe verlo aunque algún camino futuro aún no blindado se escape.

---

## 3. Arquitectura resiliente (Fase 3)

- **Persistencia local del progreso** (`onboardingPersonalDraft.ts`, web y mobile): cada cambio de campo en el paso 02 (nombre, fecha, país, consentimientos) se guarda automáticamente en `localStorage`/`AsyncStorage`, scoped por `user_id`. Si un envío se cae (red, el bug original, cerrar la pestaña/app), al volver se restauran exactamente los campos que el servidor todavía no tiene — nunca se sobreescribe lo que el servidor sí tiene. Se limpia inmediatamente al confirmarse el guardado real.
- **Reintentos inteligentes**: tanto el paso 02 (`handlePersonalSubmit`) como el paso 08 (`handleFinish`, confirmado idempotente del lado del servidor) reintentan automáticamente (backoff: 800ms, 1600ms) ante `timeout`/error de red sin respuesta, `429`, `502`, `503`, `504` — nunca ante un error definitivo de validación o auth.
- **Protección contra doble-envío**: se encontró que **web no tenía** el guard `submittingRef` que mobile ya tenía — un doble-tap rápido podía disparar dos requests antes de que el re-render deshabilitara el botón. Corregido en ambas funciones críticas (`handlePersonalSubmit`, `handleFinish`) en web.
- **Operaciones idempotentes**: confirmado (y ahora cubierto por tests) que `create_profile` y `complete_onboarding` ya eran upsert-seguros/idempotentes del lado del servidor — un reintento o doble-tap nunca duplica el perfil ni otorga un segundo trial.

## 4. Experiencia de error (Fase 4)

Se reemplazó el par genérico spinner/error por una máquina de estados (`savePhase`: `idle` / `saving` / `retrying` / `error_transient` / `error_validation`) en ambas plataformas, para los pasos 02 y 08:

- **Guardando**: "Estamos guardando tu información..."
- **Reintentando** (banner ámbar, distinto del rojo, solo aparece tras un fallo real): "Hubo un problema temporal de conexión. Conservamos tus datos y volveremos a intentarlo."
- **Agotados los reintentos** (honesto, porque el draft local de verdad existe): "No pudimos conectar con el servidor. Tus datos quedaron guardados en este dispositivo — vuelve a intentarlo cuando tengas conexión."
- **Error de validación** (4xx definitivo, no transitorio): copy distinto, "Revisa la información antes de continuar."
- **Sesión expirada (401)**: no se muestra ningún error propio del onboarding — el manejo global ya existente (banner de sesión expirada + redirect en web; limpieza de tokens + `router.replace` en mobile) ya le informa al usuario, así que un segundo mensaje sería ruido.

Nunca se afirma "guardado" sin confirmación real del backend, nunca se marca un consentimiento como registrado sin esa confirmación, y el trial nunca arranca en ningún punto salvo `complete_onboarding`.

## 5. Auditoría de los 8 pasos (Fase 5)

Se revisaron los 8 pasos buscando cualquier punto donde una excepción pudiera bloquear el avance sin necesidad:

- **goals / tools / demo / broker / plan**: todos pasan por `savePatch`, que ya atrapa cualquier error y devuelve `null` — cada handler avanza al siguiente paso sin importar si el guardado del marcador tuvo éxito. Peor caso: el usuario re-contesta ese marcador en su próxima visita. Nunca bloquean.
- **demo**: renderiza contenido fijo/estático (`EcosystemDemo.tsx`), sin llamada a ninguna API externa.
- **broker**: siempre se puede saltar ("saltar por ahora" + las opciones "no"/"más tarde").
- **plan**: la opción Free (`continueFree`) nunca depende de que el checkout tenga éxito.
- **personal (02)** y **done (08)**: son las únicas dos operaciones que sí requieren confirmación real del backend antes de avanzar — por diseño, nunca se avanza sobre una promesa no cumplida.

## 6. Matriz de QA (Fase 6)

**Backend** (`backend/tests/test_onboarding_qa_matrix.py`, 15 tests):
raw 500/503 → 503 degradado (create_profile, start_trial, complete_onboarding, get_profile, update_profile/_get_profile_or_404), trial activo preservado, usuario ya-pagado-Premium preservado, reintento de onboarding repetido, reset de onboarding admin, perfil existente con `onboarding_completed_at` vacío.

**Web** (`frontend/web/src/app/onboarding/quick/page.test.tsx`, 16 tests):
signup normal, error de backend (genérico + filtrado de texto crudo), timeout/sin-internet con reintento-y-éxito y reintento-y-agotamiento, banner de "reintentando" a mitad de vuelo, supresión de error propio en 401, protección de doble-tap (una sola request), restauración de draft local tras un envío perdido, las 4 validaciones del lado cliente (vacío / fecha inválida de calendario / sin consentimientos / sin país), resumir un perfil existente incompleto, nunca re-mostrar un onboarding ya completado, sesión expirada nunca renderiza ningún paso.

**Mobile**: mismo guard de doble-tap y máquina de estados verificados vía `tsc --noEmit` + suite completa de Jest (sin tests de render dedicados para esta pantalla — no existía la infraestructura de render-testing para mobile en este repo; se verificó manualmente la paridad de lógica línea por línea contra el mirror de web).

### Resultados reales (no solo "los tests generales pasan")

- Cada test nuevo se verificó **antes y después** del fix correspondiente vía `git stash` — los tests fallan contra el código pre-fix y pasan contra el post-fix. Esto se hizo explícitamente para los 3 primeros fixes (`create_profile`, `start_trial`) y para los 3 de la Fase 5 (`complete_onboarding`, `get_profile`, `_get_profile_or_404`/`update_profile`).
- Backend: `821 → 824` tests pasando (+3), mismos 37 fallos preexistentes y no relacionados (radar/pulse/prewarm/screener — ninguno toca profile/sync/onboarding).
- Web: `2425 → 2441` tests pasando (+16 de este trabajo, fuera de otros cambios paralelos), mismos 15 fallos preexistentes y no relacionados (fixtures de radar).
- Mobile: `535 → 539` tests pasando, 0 fallos, 56/56 suites.
- `tsc --noEmit` limpio en ambas plataformas. `npm run build` exitoso en web.

## 7. Qué quedó pendiente / riesgos conocidos

- **No se auditó `billing.py`/`sync.py` completos.** El grep inicial de la Fase 5 encontró decenas de llamadas sin try/except en esos archivos fuera del camino del onboarding de 8 pasos — se dejaron fuera de alcance deliberadamente porque tocar código de facturación en vivo sin pedido explícito es un riesgo mayor al beneficio; quedan como deuda técnica conocida, no como parte de este incidente.
- **No hay tests de render dedicados para `frontend/mobile/app/onboarding/quick.tsx`.** La paridad de lógica con web se verificó manualmente y vía `tsc`/Jest general, no vía un test que monte el componente como sí existe ahora en web.
- **El error "Not implemented: navigation" de jsdom** aparece como ruido en stderr en un test de `page.test.tsx` (el de onboarding-ya-completado) — es inofensivo, jsdom no implementa navegación real y el test no depende de que lo haga, pero no se eliminó por completo.
- **La migración 141 fue ejecutada una sola vez, manualmente, por Diego.** No hay CI que verifique que el esquema real de producción coincide con las migraciones committeadas — si esto vuelve a pasar con una futura migración, el mismo patrón de "detail": "Internal Server Error" podría repetirse en cualquier endpoint que aún no tenga guard. La mitigación real aplicada es el guard en cada llamada del camino del onboarding, no un proceso que impida el desfase de esquema en sí.

---

**Commits de este trabajo:** `d2174c32`, `388349ed`, `06208cbe`, `d0c091c6`, `72a1822f` (todos en `main`, pusheados a `origin`).
