import { resolveNotificationRoute } from "./notificationRoute";

describe("resolveNotificationRoute", () => {
  it("returns null for missing/empty data (nothing to navigate to)", () => {
    expect(resolveNotificationRoute(undefined)).toBeNull();
    expect(resolveNotificationRoute(null)).toBeNull();
    expect(resolveNotificationRoute({})).toBeNull();
  });

  it("routes an Arthur-proactivo session", () => {
    expect(resolveNotificationRoute({ arthur_session_id: "abc123" })).toEqual({
      pathname: "/(tabs)/chat",
      params: { arthur: "abc123" },
    });
  });

  it("routes to chat with encoded context/message", () => {
    const route = resolveNotificationRoute({
      screen: "chat",
      chat_context: "TSLA subió 3.2% hoy",
      suggested_message: "¿Qué opinas de TSLA?",
    });
    expect(route?.pathname).toBe("/(tabs)/chat");
    expect(route?.params?.ctx).toBe(encodeURIComponent("TSLA subió 3.2% hoy"));
    expect(route?.params?.msg).toBe(encodeURIComponent("¿Qué opinas de TSLA?"));
  });

  // The actual Apple-adjacent regression this guards: job_ai_insight_scan
  // and job_proactive_vs_market send free AI/percentage text containing a
  // literal, un-escaped "%" (e.g. "subió 3.2% hoy") as `msg` — a bare
  // decodeURIComponent on that throws URIError. This must never throw,
  // and must still produce a usable route using the raw text.
  it("never throws on a malformed %-containing msg, and falls back to the raw text", () => {
    expect(() =>
      resolveNotificationRoute({ screen: "chat", msg: "Tu portafolio subió 3.2% hoy vs S&P 500." })
    ).not.toThrow();
    const route = resolveNotificationRoute({ screen: "chat", msg: "subió 3.2% hoy" });
    expect(route?.params?.msg).toBe(encodeURIComponent("subió 3.2% hoy"));
  });

  it("routes earnings/<ticker> and weekly-ritual/<step> passthrough screens", () => {
    expect(resolveNotificationRoute({ screen: "earnings/AAPL" })).toEqual({ pathname: "/earnings/AAPL" });
    expect(resolveNotificationRoute({ screen: "weekly-ritual/question" })).toEqual({ pathname: "/weekly-ritual/question" });
  });

  it("routes watchlist with and without a macro event id", () => {
    expect(resolveNotificationRoute({ screen: "watchlist" })).toEqual({ pathname: "/(tabs)/watchlist" });
    expect(resolveNotificationRoute({ screen: "watchlist", event_id: "evt_1" })).toEqual({
      pathname: "/(tabs)/watchlist",
      params: { macroEventId: "evt_1" },
    });
  });

  it("routes stock_detail (push) and a bare ticker/symbol (in-app notification list)", () => {
    expect(resolveNotificationRoute({ screen: "stock_detail", ticker: "NVDA" })).toEqual({ pathname: "/stock/NVDA" });
    // The in-app Notifications list's market_move/earnings_event rows carry
    // `symbol`, not `screen: "stock_detail"` (see notification_service.py's
    // check_portfolio_alerts `data={**move, ...}`) — this is the exact case
    // that previously had no navigation at all.
    expect(resolveNotificationRoute({ symbol: "NVDA", change_pct: 4.2 })).toEqual({ pathname: "/stock/NVDA" });
  });

  it("returns null for a notification with no actionable screen/ticker (e.g. a learning-progress milestone)", () => {
    expect(resolveNotificationRoute({ milestone: 30 })).toBeNull();
  });

  it.each([
    ["products_session", "/(tabs)/products"],
    ["subvaluadas", "/subvaluadas"],
    ["portfolio", "/(tabs)/portfolio"],
    ["paper", "/(tabs)/paper"],
    ["home", "/(tabs)/home"],
    ["profile", "/(tabs)/profile"],
    ["monthly-report", "/monthly-report"],
    ["morning-brief", "/morning-brief"],
  ])("routes screen=%s to %s", (screen, pathname) => {
    expect(resolveNotificationRoute({ screen })?.pathname).toBe(pathname);
  });
});
