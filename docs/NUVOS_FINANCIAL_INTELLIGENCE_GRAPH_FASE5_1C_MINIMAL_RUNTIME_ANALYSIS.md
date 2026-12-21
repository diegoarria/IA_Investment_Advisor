# Fase 5.1C — Análisis de runtime nativo mínimo (reducción de consumo de RAM)

**Documento de investigación únicamente. No se inició Supabase Local. No se inició Docker. No se instaló ni descargó nada nuevo. No se modificó ningún archivo de configuración ni `.env`. No se aplicó ninguna migración. No se conectó el backend. No se modificó código. No se ejecutaron pruebas de integración. No se contrató ningún servicio. No se cerró ni se mató ningún proceso — sólo se listaron, con `ps aux`, sin tocarlos.**

Toda la evidencia de este documento viene de: (a) leer la ayuda (`--help`) del binario ya instalado `~/.local/nuvos-supabase-cli/supabase` (acción de solo lectura, no inicia nada), (b) inspeccionar cadenas de texto (`strings`) dentro de ese mismo binario para extraer su mapa interno de dependencias entre servicios (también de solo lectura, no ejecuta el binario en modo "start"), (c) consultar la documentación oficial de Supabase vía un agente de lectura web, y (d) `ps aux` / `memory_pressure` / `vm_stat`, comandos de solo lectura sobre el estado actual del sistema.

---

## 1. ¿Supabase CLI 3.7.0 permite desactivar servicios individualmente?

**Sí.** Tanto `supabase start` (modo Docker clásico) como `supabase stack start` (runtime experimental, incluyendo `--runtime native`) aceptan:

```
--exclude, -x string   Capabilities to leave disabled. [rest, auth, realtime, storage, functions, studio, mail, analytics, pooler]
```

Confirmado en dos fuentes independientes:
- La ayuda del propio binario instalado (`supabase stack start --help`), que lista exactamente esas 9 "capabilities".
- La documentación oficial (página "Running multiple local projects"), que dice literalmente: *"To leave services out, pass `--exclude` with one or more of `rest`, `auth`, `realtime`, `storage`, `functions`, `studio`, `mail`, and `pooler`"*, con el ejemplo `supabase start --exclude studio,mail`.

**El único componente que NO se puede excluir nunca es la base de datos (`postgres`)** — confirmado explícitamente tanto en la documentación ("The database can't be excluded") como en el código del binario (`Evr` rechaza con error si `database` aparece en `--exclude`).

## 2. ¿Podemos mantener sólo PostgreSQL + Auth + PostgREST?

**Sí, es exactamente la combinación mínima soportada.** El comando sería:

```
~/.local/nuvos-supabase-cli/supabase stack start --runtime native --exclude realtime,storage,functions,studio,mail,analytics,pooler
```

Esto deja activos: `postgres` (obligatorio), `kong` (gateway API — no aparece en la lista pública de `--exclude`, así que corre siempre, pero es un proceso ligero de enrutamiento), `gotrue` (Auth) y `postgrest` (REST). Se apagan: Realtime, Storage (y por dependencia, `imgproxy`), Edge Functions, Studio (y por dependencia, `pg-meta`), Mailpit, Analytics (`logflare` + `vector`) y el pooler (`supavisor`).

**Matiz importante encontrado en la documentación oficial** (no en la ayuda del CLI): *"to exclude `rest`, exclude `studio` too"* — es decir, hay una dependencia funcional de Studio sobre REST (Studio usa la API REST internamente), pero no al revés. Como nuestro plan mínimo **mantiene** REST y excluye Studio, esta nota no nos afecta — sólo sería relevante si quisiéramos ir aún más mínimo y apagar también REST.

## 3. Dependencias internas entre servicios (extraídas del binario)

Mapa de dependencias real, extraído de las cadenas internas del binario instalado (`strings` sobre `~/.local/nuvos-supabase-cli/supabase`, tabla `tvr`/`R9` del código fuente compilado):

| Servicio | Se activa si... | Depende de |
|---|---|---|
| `postgres` | siempre (`enabledGate: "always"`) | — |
| `kong` (gateway) | siempre (`enabledGate: "none"`), no está en la lista pública de `--exclude` | — |
| `gotrue` (Auth) | `auth.enabled` y no excluido | — |
| `postgrest` (REST) | `api.enabled` y no excluido | — |
| `realtime` | `realtime.enabled` y no excluido | — |
| `storage` | `storage.enabled` y no excluido | — |
| `imgproxy` | storage habilitado + transformación de imágenes habilitada | **`storage`** |
| `mailpit` | `local_smtp.enabled` y no excluido | — |
| `logflare` (parte de "analytics") | `analytics.enabled` y no excluido | — |
| `vector` (parte de "analytics") | `analytics.enabled` y no excluido | **`logflare`** |
| `pg-meta` | `studio.enabled` (sigue el gate de Studio, no tiene gate propio) | — |
| `studio` | `studio.enabled` y no excluido | **`pg-meta`** |
| `supavisor` (pooler) | `db.pooler.enabled` y no excluido | — |

Conclusión: excluir `studio` apaga automáticamente también `pg-meta` (comparten gate). Excluir `storage` apaga automáticamente `imgproxy`. Excluir `analytics` apaga tanto `logflare` como `vector`. No hay ninguna dependencia oculta que obligue a encender Realtime, Storage, Functions, Studio, Mail, Analytics o el Pooler para que Postgres+Auth+REST funcionen.

## 4. ¿Qué pruebas de la Fase 5.1B seguirían siendo posibles con el stack mínimo?

**Las 8 pruebas propuestas originalmente en `FASE5_1B_VALIDATION_PLAN.md`, y el escenario de `vault_links` de la auditoría de seguridad, dependen únicamente de:**
- **Postgres real** (para que las políticas RLS, antes nunca ejercidas por el backend, se evalúen de verdad).
- **Auth real** (`gotrue`) — para crear los usuarios sintéticos A/B mencionados en el plan mediante sign-up real, no simulado.
- **PostgREST real** (`rest`) — porque `get_supabase()` en `app/core/database.py` usa el cliente `supabase-py`, que habla con la base de datos exclusivamente a través de la API REST (PostgREST), nunca por socket directo a Postgres. Sin `rest`, el backend no podría ejecutar ninguna query.

**Ninguna de las 8 pruebas propuestas usa** Storage, Realtime, Edge Functions, Studio, correo (Mailpit) o el pooler — `vault_links` es una tabla relacional pura, sin archivos, sin suscripciones en tiempo real, sin llamadas a funciones. El pooler tampoco es necesario: el backend en este proyecto nunca pasa por `supavisor`, ni siquiera en producción, según lo ya documentado (conexión directa vía service_role). Studio es sólo una conveniencia visual (equivalente a un pgAdmin embebido) — últil para depurar a mano, pero no lo usa ninguna prueba automatizada.

**Conclusión: el stack mínimo (Postgres + Auth + REST) es 100% suficiente para ejecutar las 8 pruebas de la Fase 5.1B sin ninguna pérdida de fidelidad.**

## 5. Servicios que obligatoriamente requieren otros componentes

Ya cubierto en la tabla del punto 3: sólo `imgproxy→storage`, `vector→logflare` y `studio→pg-meta` son dependencias duras dentro del propio stack. No existe ninguna dependencia dura de Auth o REST hacia Realtime/Storage/Studio/Mail/Analytics/Pooler — pueden excluirse todos simultáneamente sin romper Auth ni REST.

## 6. Consumo de RAM estimado — IMPORTANTE: no medido, sólo estimado

**Ninguna cifra de esta sección fue medida en esta máquina** (no se inició nada). Son estimaciones basadas en el tamaño típico de estos binarios/runtimes (conocimiento general, no una medición de Nuvos):

| Componente | Tecnología | RAM aproximada (sin medir) |
|---|---|---|
| Postgres (config dev pequeña) | C nativo | ~100–200 MB |
| Kong (gateway) | Lua/OpenResty | ~50–80 MB |
| GoTrue (Auth) | Go | ~30–50 MB |
| PostgREST | Haskell | ~30–60 MB |
| **Subtotal stack mínimo** | | **~250–400 MB** |
| Realtime | Elixir/BEAM | +~150–250 MB |
| Storage + imgproxy | Go + Go | +~80–120 MB |
| Studio + pg-meta | Next.js + Go | +~300–500 MB |
| Mailpit | Go | +~20–30 MB |
| Analytics (logflare+vector) | Elixir + Rust | +~150–300 MB |
| Supavisor (pooler) | Elixir | +~100–150 MB |
| **Subtotal stack completo adicional** | | **+~800 MB – 1.35 GB** |

**Total estimado stack completo: ~1.0–1.7 GB. Total estimado stack mínimo: ~250–400 MB** — una reducción aproximada del 70-75% en el consumo de RAM del propio Supabase Local, bajo el supuesto (razonable pero no verificado) de que el runtime nativo no añade overhead significativo extra por proceso frente a estos tamaños típicos.

## 7. Documentación oficial que confirma esta configuración

Confirmado vía lectura de la documentación oficial de Supabase (`docs/guides/local-development/running-multiple-local-projects` y `docs/guides/local-development/docker-and-native-runtimes`):

- El flag `--exclude` con las mismas 9 capacidades está documentado oficialmente (aunque el propósito documentado es ejecutar varios proyectos locales en paralelo sin choque de puertos, no explícitamente "ahorrar RAM en máquinas limitadas" — el efecto de ahorro de recursos es una consecuencia válida pero no el caso de uso que Supabase describe).
- **Ningún requisito mínimo de RAM está documentado oficialmente** — ni para el stack Docker ni para el runtime nativo. Sólo se documentan requisitos de plataforma/SO (macOS 14+ en Apple Silicon, o Ubuntu 22.04+/glibc 2.35+ para Linux) y una nota de que al borrar el directorio del stack se libera espacio en disco (no RAM).
- **Hallazgo adicional, corrige un detalle de un documento previo de esta fase**: la variable de entorno correcta que usa el binario instalado (`v3.7.0`) es `SUPABASE_EXPERIMENTAL_STACK_ENABLED` — la documentación oficial todavía muestra el nombre anterior, `SUPABASE_EXPERIMENTAL_STACK` (y el propio binario emite una advertencia de "deprecated" al usar el nombre viejo, aunque sigue funcionando). La forma de `config.toml` sigue siendo la misma documentada (`[experimental]` con `stack = true`, aunque el binario recomienda ahora la forma no obsoleta `[experimental.stack]` con `enabled = true`) — este archivo de Nuvos ya fue actualizado con la forma correcta y no obsoleta en el paso anterior de esta fase.

---

## 8. Procesos que más RAM consumen ahora mismo (sin tocar ninguno)

`ps aux` de solo lectura, sin detener nada. Los procesos con mayor RSS real en este momento (no el `%MEM` reportado por macOS, que es engañoso por la memoria unificada/comprimida):

| Aplicación | RSS aproximado (sumando sus procesos) |
|---|---|
| Visual Studio Code (varios helpers) | ~500 MB |
| Wispr Flow (dictado por voz, varios helpers) | ~340 MB |
| Google Chrome (pestañas visibles en el top 25, probablemente hay más no listadas) | ~300 MB+ |
| Esta sesión de Claude Code (CLI nativo) | ~115 MB |

**Espacio recuperable estimado si se cerraran manualmente** (no se recomienda ni se ejecuta aquí): cerrar Wispr Flow liberaría ~340 MB; cerrar pestañas/ventanas de Chrome no esenciales podría liberar varios cientos de MB adicionales (hay más procesos de Chrome corriendo que los que entraron en el top 25). No se sugiere ningún comando agresivo de liberación de memoria (`purge`, matar procesos del sistema, etc.) — esa posibilidad fue explícitamente excluida por tu instrucción.

## 9. Comparación con Supabase Cloud aislado

| | Runtime nativo mínimo (local) | Runtime nativo completo (local) | Supabase Cloud aislado |
|---|---|---|---|
| Fidelidad (RLS, Auth, REST reales) | Alta — los 3 componentes críticos son reales | Alta | Alta (es el producto real) |
| Estabilidad en esta Mac (8 GB RAM) | Riesgo bajo-moderado (~250-400 MB estimados) | Riesgo moderado-alto (~1-1.7 GB estimados, ya con ~122 MB libres reales) | Ninguno — no usa RAM local en absoluto |
| Costo | $0 | $0 | $0 en plan gratuito (según lo ya investigado: 2 proyectos activos, 500MB DB, pausa tras 1 semana de inactividad) |
| Consumo de red/descarga inicial | Descarga de artefactos nativos la primera vez (ya se investigó: paquetes `slim-services`) | Igual, más artefactos | Ninguno local — todo corre remoto |
| Disponibilidad inmediata | Ya instalado y listo (CLI 3.7.0 verificado) | Igual | Requiere crear cuenta/proyecto — bloqueado antes porque no hay navegador disponible en esta sesión |
| Riesgo de congelamiento de la Mac | Bajo, si se usa el subconjunto mínimo | El que ya se buscaba evitar | Ninguno |

**El stack mínimo nativo (Postgres+Auth+REST) sigue siendo preferible a Cloud por disponibilidad inmediata** (ya instalado, sin depender de crear una cuenta externa que esta sesión no puede automatizar por falta de navegador) **y por igual fidelidad** para las pruebas concretas de la Fase 5.1B — siempre que el consumo real de RAM, una vez medido al iniciar, se mantenga dentro de lo estimado aquí (~250-400 MB) y no se acerque al límite real actual de la máquina.

---

## 10. Recomendación

1. **Proceder con el stack mínimo nativo** (`--exclude realtime,storage,functions,studio,mail,analytics,pooler`), no el stack completo — cubre el 100% de las pruebas planeadas de la Fase 5.1B con una fracción del consumo de RAM.
2. Dado que incluso la estimación mínima (~250-400 MB) no es trivial frente a los ~122 MB libres reales medidos antes, **recomiendo medir el consumo real apenas arranque** (`supabase stack status` reporta el estado, y se puede verificar con `ps aux`/`memory_pressure` inmediatamente después de iniciar, antes de hacer nada más) y estar listo para detener el stack (`supabase stack stop`) de inmediato si el sistema muestra signos de swap pesado o lentitud — en vez de asumir que la estimación es exacta.
3. No recomiendo cerrar manualmente Wispr Flow, VS Code o Chrome como prerequisito — eso interrumpiría tu trabajo actual; la estimación de RAM recuperable (sección 8) se incluye sólo como información, no como acción propuesta.
4. Cloud aislado permanece como alternativa de respaldo documentada, no es necesaria si el paso 1-2 funciona sin problemas.

**No se ha iniciado nada.** Quedo a la espera de tu aprobación para ejecutar exactamente:

```
~/.local/nuvos-supabase-cli/supabase stack start --runtime native --exclude realtime,storage,functions,studio,mail,analytics,pooler
```

y verificar el estado inmediatamente después, deteniéndome ahí (sin migraciones, sin pruebas, sin conectar el backend), tal como ya estaba acordado para el punto de detención de esta fase.
