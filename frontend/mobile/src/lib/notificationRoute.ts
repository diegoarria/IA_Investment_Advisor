// Pure routing decision — deliberately free of any React Native / expo-router
// import so it can be unit-tested the same lightweight way every other file
// in src/lib is (see jest.config.js: node environment, no RN mocks).
// notificationNav.ts is the thin side-effecting wrapper that actually calls
// router.navigate with this function's result.
//
// Shared logic behind app/_layout.tsx's push-tap listener and the in-app
// Notifications tab (app/(tabs)/notifications.tsx) — both navigate off the
// exact same `data.screen` taxonomy the backend writes (see
// notification_service.py's create_notification `data=`). Extracted so the
// in-app list doesn't drift from (or duplicate) the push listener's
// routing — previously the list only ever marked a notification read and
// never navigated anywhere at all.
export type ResolvedNotificationRoute = { pathname: string; params?: Record<string, string> };

export function resolveNotificationRoute(data: Record<string, unknown> | undefined | null): ResolvedNotificationRoute | null {
  if (!data) return null;
  const screen = data.screen;

  if (data.arthur_session_id) {
    return { pathname: "/(tabs)/chat", params: { arthur: String(data.arthur_session_id) } };
  }
  if (screen === "chat") {
    const params: Record<string, string> = {};
    if (data.chat_context) params.ctx = encodeURIComponent(String(data.chat_context));
    const autoMsg = (data.suggested_message || data.msg) as string | undefined;
    if (autoMsg) {
      // Several push jobs (job_ai_insight_scan, job_proactive_vs_market)
      // send free AI/percentage text as `msg` with a literal, un-escaped
      // "%" (e.g. "subió 3.2% hoy") — decodeURIComponent throws URIError
      // on that, which previously crashed the push-tap listener outside
      // any React render, where no error boundary could catch it. Fall
      // back to the raw text instead.
      let decoded = autoMsg;
      try {
        decoded = decodeURIComponent(autoMsg);
      } catch {
        // not actually URI-encoded — use as-is
      }
      params.msg = encodeURIComponent(decoded);
    }
    return { pathname: "/(tabs)/chat", params };
  }
  if (typeof screen === "string" && screen.startsWith("earnings/")) {
    return { pathname: `/${screen}` };
  }
  if (screen === "products_session") {
    return { pathname: "/(tabs)/products", params: { open: "session" } };
  }
  if (screen === "subvaluadas") {
    return { pathname: "/subvaluadas" };
  }
  if (screen === "portfolio") {
    return { pathname: "/(tabs)/portfolio" };
  }
  if (screen === "watchlist") {
    return data.event_id
      ? { pathname: "/(tabs)/watchlist", params: { macroEventId: String(data.event_id) } }
      : { pathname: "/(tabs)/watchlist" };
  }
  if (screen === "paper") {
    return { pathname: "/(tabs)/paper" };
  }
  if (screen === "home") {
    return { pathname: "/(tabs)/home" };
  }
  if ((screen === "stock_detail" || data.symbol) && (data.ticker || data.symbol)) {
    return { pathname: `/stock/${data.ticker || data.symbol}` };
  }
  if (screen === "profile") {
    return { pathname: "/(tabs)/profile" };
  }
  if (typeof screen === "string" && screen.startsWith("weekly-ritual/")) {
    return { pathname: `/${screen}` };
  }
  if (screen === "monthly-report") {
    return { pathname: "/monthly-report" };
  }
  if (screen === "morning-brief") {
    return { pathname: "/morning-brief" };
  }
  // No recognized screen/ticker in `data` (e.g. "learning_progress"
  // milestones carry no destination) — nothing to navigate to.
  return null;
}
