import { router } from "expo-router";
import { resolveNotificationRoute } from "./notificationRoute";

// Thin side-effecting wrapper around resolveNotificationRoute (see its own
// comment) — kept separate so that pure function stays unit-testable
// without an expo-router import pulled into the test.
export function navigateForNotificationData(data: Record<string, unknown> | undefined | null): void {
  try {
    const route = resolveNotificationRoute(data);
    if (!route) return;
    router.navigate(route.params ? ({ pathname: route.pathname, params: route.params } as any) : (route.pathname as any));
  } catch {
    // Never let a malformed notification payload throw during a tap —
    // worst case the tap just does nothing instead of crashing/hanging.
  }
}
