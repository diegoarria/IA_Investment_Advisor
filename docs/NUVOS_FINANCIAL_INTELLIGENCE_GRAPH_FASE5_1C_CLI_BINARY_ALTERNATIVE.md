# Fase 5.1C — Alternativa para obtener Supabase CLI ≥2.119.0 sin tocar Xcode Command Line Tools

**Estado: EJECUTADO Y CONFIRMADO (2026-12-20).** El binario Supabase CLI `3.7.0` fue descargado, verificado, descomprimido y ejecutado con éxito en una ubicación aislada (`~/.local/nuvos-supabase-cli/`), sin tocar Homebrew, Xcode, `sudo`, `PATH` global, `.env`, migraciones, producción, Supabase Cloud, código del repo, ni commits/push/deploy. Ver §6 "Resultado de la ejecución" para la evidencia completa. **Punto de detención respetado: no se ejecutó `supabase start` ni se avanzó a las Fases 2-5 del rollout del runtime nativo.**

---

## 1. Por qué esta alternativa evita el bloqueo de Xcode

El bloqueo anterior (`Your Command Line Tools are too outdated`) ocurrió dentro del propio mecanismo de **Homebrew** al actualizar el formula (`brew upgrade`) — no es una limitación del binario de Supabase CLI en sí. Homebrew usa las Command Line Tools para varias operaciones internas (por ejemplo, git, compilación cuando aplica, verificación de firmas) incluso al instalar un binario precompilado. **Descargar el binario oficial directamente desde GitHub Releases y ejecutarlo por su ruta completa no pasa por Homebrew en absoluto** — es sólo un `tar.gz` que se descomprime y un binario Go que se ejecuta directamente, sin invocar ningún mecanismo que dependa de las Command Line Tools.

## 2. Hallazgos — release oficial consultado

Consulté la API pública de GitHub (`https://api.github.com/repos/supabase/cli/releases/tags/v3.7.0`, una petición `GET` anónima, de solo lectura) porque la página web de releases no renderizaba la lista de assets. Confirmé que la **última versión estable es `v3.7.0`** (muy por encima del mínimo `2.119.0` que requiere el runtime nativo), con estos assets relevantes:

| Archivo | Tamaño | URL |
|---|---|---|
| `supabase_3.7.0_darwin_arm64.tar.gz` | ~53.2 MB | `https://github.com/supabase/cli/releases/download/v3.7.0/supabase_3.7.0_darwin_arm64.tar.gz` |
| `checksums.txt` | ~1.4 KB | `https://github.com/supabase/cli/releases/download/v3.7.0/checksums.txt` |

También existe `supabase_darwin_arm64.tar.gz` (sin número de versión en el nombre — un alias al mismo archivo que la última release, útil para scripts de instalación automática, no necesario aquí).

**Verificación de integridad disponible**: sí — `checksums.txt` (no descargado todavía, sólo confirmé que existe y su URL) contiene previsiblemente los hashes SHA-256 de cada asset de esta release, el mecanismo estándar que el propio proyecto Go-releaser de Supabase CLI usa. No encontré una firma GPG de los binarios mismos (sólo el commit que generó el tag está firmado con GPG, que es una garantía distinta, sobre el código fuente, no sobre el binario descargado).

## 3. Procedimiento exacto propuesto (no ejecutado — para tu aprobación)

1. Crear un directorio nuevo y aislado, fuera de cualquier ruta de Homebrew o del `PATH` global — por ejemplo `~/.local/nuvos-supabase-cli/` (no existe hoy; no se crea en esta investigación).
2. Descargar únicamente dos archivos a ese directorio: `supabase_3.7.0_darwin_arm64.tar.gz` y `checksums.txt`, desde las URLs exactas de arriba.
3. Verificar la integridad: calcular el SHA-256 del `.tar.gz` descargado (`shasum -a 256 supabase_3.7.0_darwin_arm64.tar.gz`) y compararlo manualmente contra la línea correspondiente en `checksums.txt` — sin confiar ciegamente en el archivo, comparando ambos valores a la vista.
4. Descomprimir sólo dentro de ese mismo directorio aislado (`tar -xzf supabase_3.7.0_darwin_arm64.tar.gz -C ~/.local/nuvos-supabase-cli/`) — produce un único binario ejecutable `supabase` ahí dentro, sin tocar `/opt/homebrew/bin/supabase` (la instalación actual de Homebrew, que permanece intacta y en `2.117.0`).
5. Verificar la versión ejecutando el binario **por su ruta completa**, nunca por el nombre corto (para no depender ni interferir con el `PATH`): `~/.local/nuvos-supabase-cli/supabase --version`.
6. Para cualquier comando de Fase 5.1C en adelante, invocar siempre esa ruta completa (por ejemplo `~/.local/nuvos-supabase-cli/supabase start --runtime native`) — nunca modificar el `PATH` global, nunca symlinkear sobre el binario de Homebrew.

## 4. Riesgos e incompatibilidades posibles

- **No puedo confirmar, sin ejecutarlo, si el binario descomprimido corre sin ninguna dependencia oculta del sistema** (por ejemplo, alguna librería dinámica de macOS) — los binarios de Go para macOS suelen ser estáticos y no requieren Xcode ni sus Command Line Tools para *ejecutarse* (a diferencia de *compilarlos*, que no es lo que haríamos aquí), pero esto es una expectativa razonable basada en cómo se distribuyen binarios Go, no una confirmación verificada en tu máquina todavía.
- **macOS Gatekeeper** podría bloquear la primera ejecución de un binario descargado de internet que no está notarizado/firmado de la forma que macOS espera fuera de la App Store o de Homebrew (que gestiona esto automáticamente) — si ocurre, macOS mostraría un diálogo de seguridad la primera vez; la solución estándar (`xattr -d com.apple.quarantine <ruta-del-binario>` o aprobarlo una vez en *System Settings → Privacy & Security*) no requiere `sudo` ni toca las Command Line Tools, pero si prefieres que no haga ni siquiera eso sin tu aprobación explícita, lo reporto en vez de ejecutarlo.
- Dos versiones de Supabase CLI coexistiendo en la máquina (`2.117.0` vía Homebrew en el `PATH`, `3.7.0` aislado) es inusual pero inofensivo si cada una se invoca siempre por su ruta explícita — el riesgo real sería confundir cuál se está usando en un comando futuro; mitigado invocando siempre la ruta completa, nunca el nombre corto, en cualquier instrucción de aquí en adelante.
- Es la versión `3.7.0`, no la `2.119.0` mínima que documentó la página oficial — no encontré ninguna indicación de que el runtime nativo se haya retirado o cambiado de forma incompatible entre `2.119.0` y `3.7.0`, pero tampoco lo verifiqué explícitamente línea por línea en el registro de cambios completo; si quieres, puedo revisar el changelog de la serie 3.x específicamente antes de proceder, para no asumir esto sin verificar.

## 5. Cómo conservar la versión actual y revertir el cambio

- La instalación de Homebrew (`2.117.0`) nunca se toca en este procedimiento — queda exactamente como está, en `/opt/homebrew/bin/supabase`, enlazada en el `PATH` como hoy.
- Revertir el binario nuevo es tan simple como borrar el directorio aislado (`rm -rf ~/.local/nuvos-supabase-cli/`) — no deja ningún rastro en Homebrew, en el `PATH`, ni en ninguna configuración del sistema.
- Nada de este procedimiento modifica `supabase/config.toml` del proyecto ni ningún otro archivo del repositorio — eso seguiría siendo la Fase 2, ya definida, pendiente de tu aprobación por separado.

---

## 6. Resultado de la ejecución (2026-12-20)

### 6.0 Pre-condición requerida: compatibilidad del changelog 2.119.0 → 3.7.0

Antes de descargar nada, se verificó (vía agente `web-fetch` contra la API pública de GitHub: `releases/tags/v3.0.0`, `releases/tags/v3.7.0`, y la página de docs del runtime nativo) si el feature `--runtime native` / `supabase stack` cambió o se retiró entre `2.119.0` y `3.7.0`:

- **v3.0.0**: las release notes mencionan explícitamente `supabase start --runtime native` como feature vigente. Único cambio de config relevante: `[inbucket]` renombrado a `[local_smtp]` — ya confirmado previamente que `supabase/config.toml` de este proyecto usa `[local_smtp]`, por lo que no afecta.
- **v3.7.0**: única adición relevante es una nueva opción `[local] listen_address`; único breaking change (`supabase warehouse enable --install-fdw` removido) no relacionado.
- La página de docs sigue describiendo `--runtime native`/`supabase stack` como vigente y experimental, sin lenguaje de incompatibilidad por versión.
- **Conclusión**: no se encontró evidencia de que el runtime nativo se haya renombrado, retirado o roto entre `2.119.0` y `3.7.0`. (Caveats menores: no se escaneó cada release intermedia 3.1.0-3.6.0 línea por línea; existe un prerelease `v4.0.0-next.152` irrelevante porque la estable es `3.7.0`.)

No se encontró ninguna incompatibilidad significativa → se procedió con la descarga.

### 6.1 Descarga

Ambos archivos descargados desde las URLs oficiales exactas de la §2, dentro de `~/.local/nuvos-supabase-cli/` (directorio aislado, creado fuera de Homebrew y del `PATH` global):

- `supabase_3.7.0_darwin_arm64.tar.gz` — 53,161,572 bytes (~50.6 MB)
- `checksums.txt` — 1,386 bytes

### 6.2 Verificación de integridad (SHA-256)

| | Valor |
|---|---|
| Esperado (`checksums.txt`) | `6894dde339ba4b4217a1b6d2336c5cae5d6af0bf632eef1288e503ae19b40ee7` |
| Obtenido (`shasum -a 256` sobre el archivo descargado) | `6894dde339ba4b4217a1b6d2336c5cae5d6af0bf632eef1288e503ae19b40ee7` |

**Coinciden exactamente.** El archivo descargado es íntegro y corresponde al release oficial firmado por el proceso de build de Supabase.

### 6.3 Extracción

`tar -xzf supabase_3.7.0_darwin_arm64.tar.gz -C ~/.local/nuvos-supabase-cli/` ejecutado dentro del directorio aislado. Produjo un único binario ejecutable:

- `~/.local/nuvos-supabase-cli/supabase` — 120,868,144 bytes, permisos `-rwxr-xr-x`

No se tocó ningún archivo fuera de ese directorio.

### 6.4 Confirmación de versión y Gatekeeper

Ejecutado por ruta completa (nunca por nombre corto, nunca vía `PATH`):

```
~/.local/nuvos-supabase-cli/supabase --version
→ 3.7.0   (exit code 0)
```

**Gatekeeper NO bloqueó la ejecución** — no apareció ningún diálogo de seguridad ni mensaje de cuarentena; el binario corrió limpio en el primer intento. (Instrucción del usuario respetada de antemano: si hubiera bloqueado, me habría detenido sin usar `sudo` ni desactivar protecciones — no fue necesario.)

### 6.5 Confirmación de que Homebrew permanece intacto

```
brew list --formula supabase --versions  →  supabase 2.117.0
which -a supabase                        →  /opt/homebrew/bin/supabase   (única entrada)
```

El `PATH` global no incluye `~/.local/nuvos-supabase-cli/`; la instalación de Homebrew en `2.117.0` sigue siendo la única resuelta por el nombre corto `supabase`.

### 6.6 Procedimiento de remoción (sin ejecutar, disponible cuando se desee)

```
rm -rf ~/.local/nuvos-supabase-cli/
```

Esto elimina el binario `3.7.0`, el `.tar.gz` y `checksums.txt` sin dejar rastro en Homebrew, `PATH`, ni ninguna configuración del sistema o del repo.

### 6.7 Punto de detención

Conforme a la autorización, **me detengo aquí**. No se ejecutó `supabase start` (ni en modo Docker ni `--runtime native`), no se modificó `supabase/config.toml`, no se regeneró el bundle de migraciones, no se verificaron recursos de sistema para iniciar el stack, y no se avanzó a ninguna de las Fases 2-5 del rollout del runtime nativo. Esas fases permanecen pendientes de una autorización explícita y separada.
