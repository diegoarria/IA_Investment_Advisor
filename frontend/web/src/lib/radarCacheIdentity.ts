// Nuvos Radar Web — Fase 13 P0 (seguridad multiusuario, 2026-12-14;
// endurecido contra carreras, ronda 2, mismo día): the one "./store"-
// touching piece behind radarDiagnosticCache.ts's user-scoped keys,
// deliberately split out so that cache module (and anything that
// imports it, like api.ts) never transitively pulls in store.ts's own
// module-init side effects — same split as Mobile's
// radarCacheIdentity.ts vs radarDiagnosticCache.ts.
import { isGuestUser, useAuthStore, getGuestId } from "./store";

/** La identidad real detrás de la clave de caché — nunca el token de
 * autenticación. El prefijo "guest:"/"user:" ya separa estructuralmente
 * las respuestas anónimas de las personalizadas (nunca colisionan, sin
 * necesitar una dimensión "mode" aparte), y el id real dentro de cada
 * namespace separa a los usuarios/invitados entre sí. `getGuestId()`
 * es el mismo id estable (localStorage) que el propio endpoint público
 * ya usa para el contador de búsquedas — reutilizado, no inventado.
 *
 * Returns `null` — "unresolved", never a valid cache identity — while
 * `useAuthStore`'s own session restoration is still running
 * (`authRestoring === true`) and no identity has settled either way
 * yet. Ronda 2 (auditoría de carreras, 2026-12-14): the previous
 * version always resolved to SOME identity immediately, including
 * "guest:..." during this exact window — a real session that's about
 * to be confirmed as logged-in could briefly get treated as a guest,
 * and a personalized response could get cached/shown under the wrong
 * bucket. An explicit `nuvos_guest` flag is a genuinely resolved guest
 * state regardless of `authRestoring` (the user chose to browse as a
 * guest; there's no session to restore), so that case still resolves
 * immediately. */
export function currentDiagnosticIdentity(): string | null {
  if (isGuestUser()) {
    return `guest:${getGuestId()}`;
  }
  const { userId, authRestoring } = useAuthStore.getState();
  if (userId) {
    return `user:${userId}`;
  }
  if (authRestoring) {
    return null;
  }
  return `guest:${getGuestId()}`;
}
