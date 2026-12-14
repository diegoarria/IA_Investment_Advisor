import { usePaywallModalGuard, whenModalGuardClear } from "./paywallModalGuard";

// whenModalGuardClear is the fix for the Apple rejection pattern (1.0
// builds 47-49: "app unresponsive after declining notifications") — a
// second native Modal presentation racing the push-permission Alert.
// These tests cover the regression directly: callers must never fire while
// the guard is held, must fire as soon as it's released, and must never
// hang forever if it's never released.
describe("whenModalGuardClear", () => {
  beforeEach(() => {
    usePaywallModalGuard.setState({ openCount: 0 });
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("fires immediately when nothing else is holding the guard", () => {
    const fn = jest.fn();
    whenModalGuardClear(fn);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("defers while the guard is held, and fires right after it's released", () => {
    usePaywallModalGuard.getState().claim();
    const fn = jest.fn();
    whenModalGuardClear(fn);
    expect(fn).not.toHaveBeenCalled();

    jest.advanceTimersByTime(1000);
    expect(fn).not.toHaveBeenCalled();

    usePaywallModalGuard.getState().release();
    jest.advanceTimersByTime(400);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("never hangs forever — gives up after maxWaitMs even if the guard is never released", () => {
    usePaywallModalGuard.getState().claim();
    const fn = jest.fn();
    whenModalGuardClear(fn, 2000);

    jest.advanceTimersByTime(1600);
    expect(fn).not.toHaveBeenCalled();

    jest.advanceTimersByTime(2000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("only runs the callback once even if multiple claims stack and release one at a time", () => {
    usePaywallModalGuard.getState().claim();
    usePaywallModalGuard.getState().claim();
    const fn = jest.fn();
    whenModalGuardClear(fn);

    usePaywallModalGuard.getState().release();
    jest.advanceTimersByTime(400);
    expect(fn).not.toHaveBeenCalled(); // one claim still outstanding

    usePaywallModalGuard.getState().release();
    jest.advanceTimersByTime(400);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  // The regression this covers: home.tsx calls whenModalGuardClear from
  // inside loadData's async callbacks, with no React effect of its own to
  // clean up after — if the screen unmounts (user navigates away) before
  // the guard clears, `fn` must never run (it would call a state setter on
  // an unmounted component).
  it("returns a cancel function that stops fn from ever firing, even immediately before it would have", () => {
    usePaywallModalGuard.getState().claim();
    const fn = jest.fn();
    const cancel = whenModalGuardClear(fn);

    usePaywallModalGuard.getState().release();
    cancel();
    jest.advanceTimersByTime(10_000);
    expect(fn).not.toHaveBeenCalled();
  });

  it("cancelling after fn already ran is a harmless no-op", () => {
    const fn = jest.fn();
    const cancel = whenModalGuardClear(fn); // guard already clear — fires synchronously
    expect(fn).toHaveBeenCalledTimes(1);
    expect(() => cancel()).not.toThrow();
  });

  it("cancelling stops the maxWaitMs fallback from firing too", () => {
    usePaywallModalGuard.getState().claim();
    const fn = jest.fn();
    const cancel = whenModalGuardClear(fn, 2000);
    cancel();
    jest.advanceTimersByTime(5000);
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("usePaywallModalGuard", () => {
  beforeEach(() => {
    usePaywallModalGuard.setState({ openCount: 0 });
  });

  it("never goes negative on an unmatched release", () => {
    usePaywallModalGuard.getState().release();
    expect(usePaywallModalGuard.getState().openCount).toBe(0);
  });
});
