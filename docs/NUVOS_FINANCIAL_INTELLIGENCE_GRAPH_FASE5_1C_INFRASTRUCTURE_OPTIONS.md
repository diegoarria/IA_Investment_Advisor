# Fase 5.1C — Alternativas de infraestructura para validar el Financial Intelligence Graph sin Docker

**Documento de investigación únicamente. No se instaló PostgreSQL, no se instaló/inició Docker, no se instaló/ejecutó Supabase Local, no se creó ningún proyecto Supabase Cloud, no se aplicó ninguna migración, no se modificó ningún `.env`, no se conectó el backend, no se modificó código de producción, no se activó Contextual Retrieval, no hubo llamadas pagadas a modelos, no hubo commits/push/deploy.** Toda la evidencia viene de: (a) inspección de solo lectura del entorno actual de tu máquina (binarios instalados, versiones, estado de servicios, recursos disponibles — sin iniciar nada), y (b) lectura directa de la documentación oficial de Supabase (páginas citadas en cada sección).

---

## 0. Resumen ejecutivo

Existe una tercera vía que tu prompt no mencionaba explícitamente y que cambia la recomendación: Supabase CLI tiene un **runtime nativo experimental** (`supabase start --runtime native`) que corre el stack completo de Supabase Local **como procesos nativos, sin Docker**, oficialmente soportado en macOS con Apple Silicon — exactamente el chip de tu máquina (confirmado: Apple M1, macOS 27.2.1). Esto es distinto de "PostgreSQL nativo" (Alternativa B): es el **mismo Auth/GoTrue y el mismo PostgREST reales** que usa producción, sólo que no empaquetados en contenedores. Esta alternativa (la llamo **Alternativa A'** más abajo, para no confundirla con tu "Alternativa A" general) ofrece la fidelidad de Supabase Cloud con el consumo de recursos de un proceso nativo — es la que recomiendo, con una advertencia honesta: es una función **experimental**, sin garantía de compatibilidad entre versiones, según la propia documentación oficial.

---

## 1. Hallazgos del entorno actual de tu máquina (sin iniciar nada)

- **Chip**: Apple M1 (`arm64`). **macOS**: 27.2.1. Esto cumple el requisito oficial de la Alternativa A' ("macOS en Apple Silicon: soportado en macOS 14 o posterior").
- **PostgreSQL**: ya tienes `postgresql@14` instalado vía Homebrew (`psql`, `pg_ctl`, `postgres` en `/opt/homebrew/bin`). **No está corriendo** — `brew services list` lo muestra en estado `error` (no iniciado, intento previo fallido), y no hay nada escuchando en el puerto 5432. No inicié ni reparé nada de esto.
- **Supabase CLI**: instalado, versión **2.117.0**. La función de runtime nativo requiere **v2.119.0 o posterior** según la documentación oficial — tu versión actual está *justo por debajo* del mínimo necesario. Actualizar el CLI (un binario de Homebrew, no un contenedor) sería un primer paso necesario para la Alternativa A', no realizado aquí.
- **Memoria**: 8 GB RAM total. **Disco**: ~9.2 GB libres de 228 GB (el contenedor APFS reporta compartido con otros volúmenes del sistema — espacio ajustado, no abundante).
- **Docker**: instalado (`/Applications/Docker.app`) pero **no corriendo** (confirmado, sin iniciarlo) — consistente con tu decisión de no usarlo.

---

## 2. Pregunta por pregunta

### 1. ¿Es posible ejecutar Supabase Local sin Docker actualmente?

**Sí, de forma oficial pero experimental**, mediante `supabase start --runtime native` (CLI ≥ 2.119.0), en macOS con Apple Silicon o Linux — **no en macOS Intel ni en Windows**, según la documentación oficial. Esto corre los mismos servicios que el stack con Docker (`rest`, `auth`, `realtime`, `storage`, `functions`, `studio`, `mail`, `analytics`, `pooler`), excepto la base de datos, que según la documentación "no puede excluirse" (siempre corre, en ambos modos).

### 2. ¿Qué componentes requieren obligatoriamente contenedores?

Según la documentación oficial, **ninguno obligatoriamente** en macOS Apple Silicon/Linux — "ambos runtimes corren el mismo proyecto local de Supabase con los mismos servicios." La única diferencia documentada es un detalle de implementación de `pg_cron` (ejecuta cada job en un worker en segundo plano bajo el runtime nativo, CLI ≥2.121.0) — **irrelevante para este proyecto**, porque confirmé en la auditoría de Fase 5.1B que ninguna de las 138 migraciones del backend usa `pg_cron`.

### 3. ¿Podemos usar PostgreSQL instalado directamente en macOS?

Sí — ya está instalado (`postgresql@14`, vía Homebrew), aunque no corriendo. Esto es la **Alternativa B** de tu prompt, distinta de la A' — aquí no hay Auth/GoTrue ni PostgREST reales, sólo el motor de base de datos puro.

### 4. ¿Qué funcionalidades perderíamos con PostgreSQL nativo puro (Alternativa B)?

Todo lo que no es "sólo SQL":
- **`auth.uid()`** no existe en PostgreSQL puro — es una función que Supabase define como parte de su propio esquema `auth`, implementada por GoTrue. Para que las 138 migraciones (que hacen `REFERENCES auth.users(id)` y políticas RLS con `auth.uid()`) apliquen siquiera, habría que **construir a mano** un esquema `auth` falso con una tabla `users` y una función `uid()` — una reconstrucción artesanal de una pieza real de Supabase, con riesgo real de que se comporte sutilmente distinto al original (por ejemplo, cómo se puebla `auth.uid()` a partir de un JWT real vía PostgREST).
- **PostgREST** no existe — no hay forma de hacer una petición HTTP con una clave `anon` + JWT de usuario y dejar que la capa de REST aplique RLS automáticamente. Sin PostgREST, cualquier prueba de RLS tendría que hacerse ejecutando SQL directamente con `SET LOCAL ROLE`/`SET LOCAL request.jwt.claims` simulados a mano — una aproximación, no el mecanismo real que usa producción.
- Sin Auth/GoTrue real, **no hay forma genuina de "crear un usuario sintético A/B"** — habría que insertarlos a mano en la tabla `auth.users` falsa, sin contraseñas reales, sin tokens reales, sin el flujo de `sign_up`/`sign_in_with_password` que el plan de Fase 5.1B proponía usar para las pruebas de aislamiento.

**Conclusión de la pregunta 4**: con PostgreSQL nativo puro, se puede validar el **esquema** (que las 138 migraciones corren sin error, relaciones, índices) pero **no** se puede validar de forma genuina RLS real, `auth.uid()` real, ni un flujo de autenticación real — sólo una simulación construida por nosotros mismos, con el riesgo de que esa simulación no coincida con el comportamiento real de Supabase.

### 5. ¿Podemos reproducir RLS, autenticación, `auth.uid()`, PostgREST y usuarios A/B?

- **Con la Alternativa A' (runtime nativo de Supabase)**: sí, genuinamente — es el mismo Auth/GoTrue y el mismo PostgREST reales, no una simulación. La documentación no indica ninguna limitación específica de RLS o `auth.uid()` en modo nativo (no lo menciona en absoluto, lo cual leo como "se comporta como el modo Docker," ya que ambas páginas oficiales dicen explícitamente que "corren los mismos servicios").
- **Con la Alternativa B (Postgres nativo puro)**: no genuinamente — sólo mediante una reconstrucción artesanal, como se explicó arriba.
- **Con la Alternativa C (Supabase Cloud aislado)**: sí, genuinamente — es el producto real, sin ninguna aproximación.

### 6. ¿Qué herramientas y dependencias necesitaríamos?

| | Alternativa A' (runtime nativo) | Alternativa B (Postgres nativo) | Alternativa C (Cloud) |
|---|---|---|---|
| Software nuevo a instalar | Actualizar Supabase CLI (2.117.0 → ≥2.119.0) — ya tienes el CLI, sólo una actualización de versión | Ninguno — `postgresql@14` ya está instalado | Ninguno local — sólo una cuenta/proyecto en supabase.com |
| Descargas en el primer arranque | Sí — la documentación dice que el primer arranque descarga binarios desde `supabase/slim-services` en GitHub (con respaldo en S3) y necesita `tar` | No | No (todo remoto) |
| Trabajo de construcción manual | Ninguno — reutiliza el mismo bundle de migraciones | **Sí, significativo** — habría que escribir y mantener un esquema `auth` falso y un mecanismo de simulación de JWT/RLS | Ninguno |
| Internet requerida | Sí, sólo la primera vez (descarga) | No | Sí, siempre |

### 7. ¿Cuánto espacio y memoria consumiría cada alternativa?

Ninguna de las tres páginas oficiales leídas da cifras cuantitativas de recursos — no voy a inventar números. Lo que sí puedo decir con base en el comportamiento documentado y en el hardware real de tu máquina:

- **Alternativa A'**: la documentación dice que los servicios se detienen automáticamente tras 60 segundos de inactividad (Studio tras 5 minutos) — es decir, **no hay un proceso pesado corriendo todo el tiempo**, a diferencia de Docker Desktop, que mantiene una VM Linux completa activa permanentemente. Esto encaja directamente con tu queja original sobre Docker. El consumo real durante una corrida de pruebas no está documentado con cifras, pero arquitectónicamente es "varios procesos nativos corriendo durante la prueba," no "una VM completa corriendo siempre."
- **Alternativa B**: el motor de Postgres nativo (ya instalado) es ligero en reposo — el costo real estaría en el tiempo de ingeniería para construir la simulación de `auth`/RLS, no en recursos de máquina.
- **Alternativa C**: cero consumo local — todo remoto, exactamente como ya documentó la Fase 5.1B.

Con 8 GB de RAM y ~9 GB de disco libre, cualquiera de las tres es viable en términos de recursos — la diferencia real entre ellas no es de recursos sino de **fidelidad de las pruebas**.

### 8. ¿Podemos ejecutar las 138 migraciones sobre PostgreSQL nativo?

- **Alternativa A' (runtime nativo de Supabase)**: sí, directamente — el proyecto ya tiene `supabase/config.toml`, y el bundle (`scripts/dev_migration_bundle.sql`, aunque desactualizado — ver Fase 5.1B §8) aplicaría exactamente igual que contra el stack con Docker o contra Cloud, porque el esquema `auth` es el real.
- **Alternativa B (Postgres puro)**: **no directamente** — las migraciones fallarían de inmediato en la primera referencia a `auth.users(id)`, porque ese esquema no existe en PostgreSQL vanilla. Sólo aplicarían después de construir el esquema `auth` falso descrito en la pregunta 4.

### 9. ¿Qué diferencias existirían frente a una prueba en Supabase Cloud real?

- **Alternativa A' vs. Cloud**: la documentación describe el runtime nativo como "pensado para sandboxes de agentes de código y corredores de CI" — es decir, Supabase mismo lo diseñó para este tipo de uso (pruebas automatizadas, no producción). La diferencia principal es que es **experimental**: la propia documentación dice textualmente que "los comandos `supabase stack` son experimentales. Sus flags y su salida pueden cambiar entre versiones, y la promesa de compatibilidad del CLI no los cubre." Esto es un riesgo real de estabilidad/mantenimiento a futuro, no de fidelidad de las pruebas en sí.
- **Alternativa B vs. Cloud**: la diferencia es de fidelidad fundamental — cualquier resultado de una prueba de RLS contra el esquema `auth` simulado **no demuestra** que la política real de Supabase funcione, sólo que nuestra simulación de ella funciona como la diseñamos.

---

## 3. Comparación final

| Criterio | A' — Runtime nativo de Supabase | B — PostgreSQL nativo puro | C — Supabase Cloud aislado |
|---|---|---|---|
| Requiere Docker | **No** | No | No |
| Fidelidad de RLS/`auth.uid()`/PostgREST | **Real, genuina** | Simulada, construida a mano, riesgo de divergencia | Real, genuina |
| Usuarios A/B reales (sign up/sign in) | **Sí, reales** | No — insertados a mano, sin autenticación real | Sí, reales |
| Consumo de recursos en reposo | Bajo — se detiene solo tras inactividad | Bajo | Cero local |
| Trabajo de ingeniería adicional | Bajo — actualizar CLI, reutilizar bundle existente | **Alto** — construir y mantener un esquema `auth` falso | Bajo — crear proyecto (pendiente, ver Fase 5.1C anterior) |
| Madurez/estabilidad | **Experimental**, sin promesa de compatibilidad | Estable (es sólo Postgres) pero la simulación alrededor es nuestra, no de Supabase | Producto estable y maduro |
| Costo | $0 | $0 | $0 en tier gratuito (pendiente confirmar tarjeta de pago en el registro) |
| Requiere internet | Sólo la primera vez | No | Siempre |
| Bloqueo actual conocido | CLI por debajo de la versión mínima (2.117.0 < 2.119.0) | Ninguno técnico — sólo el trabajo de construir la simulación | Sin herramienta de navegador disponible en esta sesión para crear la cuenta (ver documento anterior) |

---

## 4. Riesgos

- **Alternativa A'**: al ser experimental, un cambio futuro de Supabase podría romper el flujo sin aviso (la documentación lo advierte explícitamente); el primer arranque requiere descargar binarios de GitHub/S3, lo cual depende de que esos servicios estén disponibles en ese momento.
- **Alternativa B**: el riesgo más serio de las tres — cualquier conclusión de seguridad ("la política RLS funciona") estaría validando nuestra propia simulación, no el producto real; esto podría dar una falsa sensación de seguridad si la simulación tiene un error sutil que el Supabase real no tendría (o viceversa).
- **Alternativa C**: ya documentado en el informe anterior — pendiente resolver cómo crear la cuenta sin una herramienta de navegador en esta sesión, y confirmar si el registro pide tarjeta de pago.

---

## 5. Recomendación final

**Recomiendo la Alternativa A' — el runtime nativo experimental de Supabase CLI (`supabase start --runtime native`)** como la opción a intentar primero, por encima de B y de C, exactamente por los criterios que pediste priorizar:

- **Seguridad y fidelidad de las pruebas**: es el único camino, de los tres, que da RLS/`auth.uid()`/PostgREST **reales** sin tocar Docker — B sacrifica fidelidad real por una simulación nuestra, que es precisamente el tipo de riesgo que no quieres introducir en una auditoría de seguridad.
- **Rendimiento de tu computadora**: oficialmente soportado en tu chip exacto, sin la VM permanente de Docker Desktop, con apagado automático por inactividad.
- **No usa Docker bajo ninguna circunstancia**, cumpliendo tu restricción fundamental al pie de la letra.

**La honestidad que corresponde aquí**: es una función marcada como experimental por el propio fabricante, sin promesa de compatibilidad — no es "igual de maduro" que Docker o que Cloud, es simplemente la mejor combinación disponible hoy de fidelidad + no-Docker. Si en la práctica resulta inestable, **la Alternativa C (Cloud) sigue siendo el plan de respaldo**, tal como ya estaba documentado.

**No recomiendo la Alternativa B** salvo como último recurso si A' resultara inviable y C siguiera bloqueada por algún motivo — construir y mantener una simulación de `auth`/RLS es trabajo real, con riesgo real de dar conclusiones de seguridad equivocadas.

---

## 6. Plan de implementación propuesto para la Alternativa A' (no ejecutado — pendiente de tu aprobación)

1. Actualizar el CLI de Supabase (`brew upgrade supabase` o equivalente) a una versión ≥2.119.0 — un binario de Homebrew, sin Docker.
2. Habilitar el runtime experimental en `supabase/config.toml` del proyecto (`[experimental]\nstack = true`) o mediante la variable de entorno `SUPABASE_EXPERIMENTAL_STACK=1`.
3. Regenerar `scripts/dev_migration_bundle.sql` (desactualizado desde noviembre, confirmado en Fase 5.1B) para incluir las migraciones 132-134.
4. Ejecutar `supabase start --runtime native` (acción real, no incluida en esta investigación) y confirmar con `supabase stack status --output-format json` que los servicios esperados están arriba.
5. Aplicar el bundle de migraciones contra esa instancia nativa local — nunca contra producción (usar el guard `assert_not_production_supabase()` ya existente, igual que en el plan de Fase 5.1B).
6. Crear los usuarios sintéticos A/B vía el flujo real de Auth (`sign_up`), y ejecutar exactamente las 8 pruebas ya diseñadas en `FASE5_1B_VALIDATION_PLAN.md` §5, más la prueba de ownership de `vault_links` ya escrita (`test_vault_links_contextual_retrieval_leak.py`) adaptada para correr contra esta instancia real en vez de contra el doble de Supabase.
7. Detener el stack nativo (`supabase stack destroy` o dejar que el apagado automático actúe) al terminar cada sesión de pruebas.

**Nada de este plan se ha ejecutado.** Quedo a la espera de tu revisión y aprobación antes de dar cualquier paso de implementación.
