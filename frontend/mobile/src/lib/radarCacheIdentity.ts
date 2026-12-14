// Nuvos Radar Mobile — Fase 13 P0 (seguridad multiusuario, 2026-12-14):
// the one SecureStore-touching piece behind radarDiagnosticCache.ts's
// user-scoped keys, deliberately split out so that cache module stays
// pure/testable under this project's node-env jest config — same
// split as radarCatalog.ts (I/O) vs radarCatalogParse.ts (pure).
//
// Same established pattern used everywhere else in this codebase
// (userScopedStorage.ts, marketHours.ts, cashDividendsStore.ts,
// useWeeklyOpportunities.ts: "SecureStore.getItemAsync('user_id') ??
// 'guest'") — no new identity system invented for this fix.
import * as SecureStore from "expo-secure-store";

/** The real identity behind the diagnostic cache's keys — never the
 * auth token itself, only the same stable `user_id` already used to
 * namespace AsyncStorage project-wide. Resolved async because
 * SecureStore is; callers must resolve it ONCE per load attempt and
 * use that same value for both the cache read and the eventual cache
 * write (never re-read mid-request — see useRadarDiagnostic.ts).
 *
 * Returns `null` — "unresolved", never a valid cache identity — when
 * the SecureStore read itself fails (keychain hiccup, device under
 * memory pressure). Fase 13 P0 audit, round 2 (2026-12-14): the
 * previous version of this function collapsed that failure into the
 * literal string "guest", which is WRONG — a transient read failure
 * tells us nothing about whether the user is really logged out, and
 * defaulting to "guest" could cache/serve a personalized (locked/
 * Premium) response under the shared guest bucket. `null` is only
 * returned for a thrown error; a SUCCESSFUL read that simply finds no
 * stored user_id still correctly resolves to the real "guest" string. */
export async function currentCacheIdentity(): Promise<string | null> {
  try {
    return (await SecureStore.getItemAsync("user_id")) ?? "guest";
  } catch {
    return null;
  }
}
