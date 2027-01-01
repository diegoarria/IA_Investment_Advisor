"use client";
export const dynamic = "force-dynamic";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getSupabaseClient, forgetLocalSupabaseSession } from "@/lib/supabase";
import { useAuthStore, useProfileStore } from "@/lib/store";
import { profile as profileApi, auth as authApi } from "@/lib/api";
import { applyPendingReferralIfAny } from "@/lib/referral";
import { identifyUser, captureSignupCompleted } from "@/lib/onboardingAnalytics";

export default function AuthCallback() {
  const router = useRouter();
  const { setAuth } = useAuthStore();
  const { setProfile } = useProfileStore();

  useEffect(() => {
    const supabase = getSupabaseClient();
    let done = false;

    async function saveAndRedirect(session: { access_token: string; refresh_token?: string; user: { id: string } }) {
      if (done) return;
      done = true;
      // Hand the session to the backend's httpOnly cookie (the ONE session
      // the app uses from now on), retrying a transient failure, and only
      // then forget the local Supabase copy so it never competes with the
      // backend in refreshing the same token (see supabase.ts).
      let handedOff = false;
      for (let attempt = 0; attempt < 3 && !handedOff; attempt++) {
        try { await authApi.setSession(session.access_token, session.refresh_token); handedOff = true; }
        catch { await new Promise((r) => setTimeout(r, 700 * (attempt + 1))); }
      }
      if (handedOff) forgetLocalSupabaseSession();
      setAuth(session.access_token, session.user.id);
      identifyUser(session.user.id);
      try {
        const p = await profileApi.get();
        // onboarding_completed_at is the single source of truth — a 200
        // here no longer means onboarding is done by itself (8-step
        // redesign, 2027-01). A Google sign-in for an account still
        // mid-onboarding must resume there, not land on a half-
        // initialized Home.
        if (!p.data.onboarding_completed_at) {
          window.location.href = "/onboarding/quick";
          return;
        }
        setProfile(p.data);
        window.location.href = "/home";
      } catch (err: any) {
        // See app/page.tsx's handleSubmit for why this no longer checks the
        // (formerly cross-account-leaking) "nuvos_ob" flag — a 404 always
        // means onboarding, full stop.
        const isNewUser = err?.response?.status === 404;
        // Google sign-in never used to check for a referral code sitting in
        // storage at all — anyone who clicked a referral link and then
        // signed up with Google got their friend zero credit, silently.
        // Fixed, but naively calling this on EVERY successful callback
        // (2026-08-21 audit) let it fire on an ordinary RETURNING user's
        // login too: the backend's claim only checks referred_by IS NULL,
        // with no signup-vs-login distinction of its own, so a pre-existing
        // account that once merely visited someone's /join?ref= link before
        // logging in with Google some other day would get retroactively
        // (and incorrectly) attributed to that referrer. Gate it on the
        // 404 branch — the same "no profile yet" signal onboarding itself
        // uses to mean "this actually is a brand-new signup" — matching
        // page.tsx's email/password flow, which already only calls this
        // when mode === "register".
        if (isNewUser) {
          applyPendingReferralIfAny();
          captureSignupCompleted("google");
        }
        window.location.href = isNewUser ? "/onboarding/quick" : "/home";
      }
    }

    async function handleCallback() {
      // Step 1: session might already exist if Supabase processed the URL elsewhere
      const { data: { session: existing } } = await supabase.auth.getSession();
      if (existing) {
        await saveAndRedirect(existing);
        return;
      }

      // Step 2: manually exchange the PKCE code — the singleton client was created on /
      // before the OAuth redirect, so detectSessionInUrl never ran on this URL.
      const code = new URLSearchParams(window.location.search).get("code");
      if (code) {
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);
        if (data?.session) {
          await saveAndRedirect(data.session);
          return;
        }
        if (error) {
          router.push("/");
          return;
        }
      }

      // Step 3: fallback — listen for SIGNED_IN in case the SDK processes it asynchronously
      const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
        if ((event === "SIGNED_IN" || event === "TOKEN_REFRESHED") && session && !done) {
          subscription.unsubscribe();
          saveAndRedirect(session);
        }
      });

      const timeout = setTimeout(() => {
        if (!done) {
          subscription.unsubscribe();
          router.push("/");
        }
      }, 5000);

      return () => {
        clearTimeout(timeout);
        subscription.unsubscribe();
      };
    }

    handleCallback().catch(() => {
      if (!done) router.push("/");
    });
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center" style={{ background: "var(--bg)" }}>
      <div className="w-8 h-8 border-2 border-white/10 border-t-green-400 rounded-full"
           style={{ animation: "spin 0.7s linear infinite" }} />
    </div>
  );
}
