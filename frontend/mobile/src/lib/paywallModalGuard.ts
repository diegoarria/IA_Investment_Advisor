import { create } from "zustand";

// iOS doesn't handle two native <Modal> presentations stacked at once well —
// dismissing one while another is still presenting leaves the remaining one
// (or the screen underneath) with a broken touch-handling state, frozen and
// unresponsive (confirmed 2026-10-29: TrialExpiredModal, mounted globally in
// app/_layout.tsx, could flip itself visible while PricingModal/PaywallModal
// was already open on whatever screen the user was on — it's used in ~19
// screens). Every full-screen paywall-type Modal claims/releases this count
// around its own `visible` prop; TrialExpiredModal defers itself while the
// count is > 0 and only resumes nagging once everything else has closed.
type PaywallModalGuardState = {
  openCount: number;
  claim: () => void;
  release: () => void;
};

export const usePaywallModalGuard = create<PaywallModalGuardState>((set) => ({
  openCount: 0,
  claim: () => set((s) => ({ openCount: s.openCount + 1 })),
  release: () => set((s) => ({ openCount: Math.max(0, s.openCount - 1) })),
}));

// Same class of collision as the Modal-vs-Modal one above, but against the
// native push-permission Alert.alert in app/_layout.tsx (Apple rejection,
// 1.0 builds 47-49: "app unresponsive after declining notifications").
// Alert.alert claims this guard for as long as it's on screen; home.tsx's
// auto-popups (duo setup, streak milestone, feedback prompt) call this
// instead of showing themselves directly, so they wait their turn instead
// of racing a second native presentation against the Alert.
//
// Returns a cancel function — the poll is driven by nested setTimeout
// callbacks with no React effect of their own to clean up after, so a
// caller whose component can unmount while this is still waiting (home.tsx
// navigates away before the Alert closes) must call it to stop `fn` from
// running — and touching state — after unmount.
export function whenModalGuardClear(fn: () => void, maxWaitMs = 15000): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const start = Date.now();
  const tick = () => {
    if (cancelled) return;
    if (usePaywallModalGuard.getState().openCount === 0 || Date.now() - start > maxWaitMs) {
      fn();
      return;
    }
    timer = setTimeout(tick, 400);
  };
  tick();
  return () => {
    cancelled = true;
    if (timer) clearTimeout(timer);
  };
}
