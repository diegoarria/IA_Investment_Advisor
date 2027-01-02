"use client";

// Diego, 2026-09-15: "que se vea como un paywall personalizado de Nuvos...
// lo quiero para todos los productos de Nuvos" — Stripe Elements' Payment
// Element mounted inside Nuvos's own modals/pages, styled to match its
// dark/green theme, instead of redirecting to a Stripe-hosted Checkout
// page. Stripe still does 100% of the actual card handling (PCI
// compliance, tokenization) via its own iframe — only the surrounding UI
// is Nuvos's. Generic over WHICH product it's paying for — the caller
// supplies `createIntent` (however that product creates its client_secret)
// and `returnUrl` (where a 3D Secure redirect, if one is required, comes
// back to).
import { useEffect, useState } from "react";
import { loadStripe, type StripeElementsOptions } from "@stripe/stripe-js";
import { Elements, PaymentElement, AddressElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { Loader2, ArrowLeft, Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useThemeStore } from "@/lib/store";
import AdaptiveCheckout from "./AdaptiveCheckout";

// Plan/price recap shown alongside the payment form — same info the user
// already saw on the plan-selection cards, kept visible here instead of
// disappearing the moment they click through, so they aren't confirming a
// card charge with no price on screen (mirrors ChatGPT's checkout).
export interface CheckoutSummary {
  planName: string;
  /** Headline price (monthly-equivalent when billed yearly), e.g. "$14.99". */
  priceLabel: string;
  priceSuffix: string;
  /** e.g. "$144.99 billed annually" — only set when plan is yearly. */
  billingNote?: string;
  savingsNote?: string;
  /** What's actually charged today — the annual total on a yearly plan. */
  dueTodayLabel: string;
  features: string[];
  accentColor: string;
}

// Redesign 2026-09-28 — same look as the Products page: emerald gradient
// header (plan + price) over a clean features list and totals.
export function OrderSummary({ summary }: { summary: CheckoutSummary }) {
  const { t } = useTranslation();
  return (
    <div className="order-first sm:order-last rounded-[20px] border overflow-hidden h-fit" style={{ background: "var(--card)", borderColor: "rgba(0,212,126,0.35)" }}>
      <div className="relative overflow-hidden p-5" style={{ background: "linear-gradient(135deg, #0F3326 0%, #0A1C1D 55%, #080E16 100%)" }}>
        <div aria-hidden className="pointer-events-none absolute -top-16 -right-12 w-44 h-44 rounded-full"
             style={{ background: "radial-gradient(circle, rgba(0,232,135,0.22), transparent 70%)" }} />
        <p className="relative text-[10.5px] font-extrabold uppercase tracking-[1.2px]" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.orderSummary")}</p>
        <p className="relative text-[17px] font-extrabold tracking-tight text-white mt-1.5 leading-snug">{summary.planName}</p>
        <p className="relative mt-2 flex items-baseline gap-1">
          <span className="text-[28px] font-extrabold tracking-[-0.8px] leading-none text-white">{summary.priceLabel}</span>
          {summary.priceSuffix && <span className="text-xs font-semibold" style={{ color: "rgba(255,255,255,0.6)" }}>{summary.priceSuffix}</span>}
        </p>
      </div>

      <div className="p-5">
        <div className="space-y-2.5 mb-4">
          {summary.features.slice(0, 5).map((f, i) => (
            <div key={i} className="flex items-start gap-2.5">
              <span className="w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 mt-px"
                    style={{ background: `color-mix(in srgb, ${summary.accentColor} 18%, transparent)` }}>
                <Check className="w-3 h-3" style={{ color: summary.accentColor }} strokeWidth={3} />
              </span>
              <span className="text-[13px] leading-5" style={{ color: "var(--sub)" }}>{f}</span>
            </div>
          ))}
        </div>

        <div className="pt-3.5 border-t space-y-1.5" style={{ borderColor: "var(--border)" }}>
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <span className="truncate" style={{ color: "var(--muted)" }}>{summary.planName}</span>
            <span className="shrink-0" style={{ color: "var(--text)" }}>{summary.priceLabel}{summary.priceSuffix}</span>
          </div>
          {summary.billingNote && (
            <p className="text-[11.5px]" style={{ color: "var(--muted)" }}>{summary.billingNote}</p>
          )}
          {summary.savingsNote && (
            <p className="text-[11.5px] font-semibold" style={{ color: summary.accentColor }}>{summary.savingsNote}</p>
          )}
          <div className="flex items-center justify-between text-[15px] font-extrabold pt-2.5 mt-1.5 border-t" style={{ borderColor: "var(--border)" }}>
            <span style={{ color: "var(--text)" }}>{t("pricingModal.dueToday")}</span>
            <span style={{ color: "var(--accent-l)" }}>{summary.dueTodayLabel}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export const stripePromise = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
  ? loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY)
  : null;

// Stripe's stock "night"/"stripe" themes already look right on a dark/light
// background respectively — minimal overrides only (brand green + Nuvos's
// font + exact card/border/text tokens), rather than re-deriving every
// color rule by hand, which risks a field/tab ending up unreadable (same
// color as its own background) if one override doesn't match another.
// This used to be hardcoded to "night" regardless of the app's own theme —
// a user on light mode got a dark Stripe form floating on a light page,
// exactly the mismatch Diego reported 2026-09-15 from a screenshot.
const FONT_FAMILY = "DM Sans, -apple-system, BlinkMacSystemFont, sans-serif";

export function getAppearance(theme: "dark" | "light") {
  return theme === "light"
    ? {
        theme: "stripe" as const,
        variables: {
          colorPrimary: "#009958",
          colorBackground: "#ffffff",
          colorText: "#0a1628",
          colorTextSecondary: "#5b7a96",
          colorBorder: "#dce5f0",
          fontFamily: FONT_FAMILY,
          borderRadius: "12px",
        },
      }
    : {
        theme: "night" as const,
        variables: {
          colorPrimary: "#00d47e",
          colorBackground: "#090f1f",
          colorText: "#eef2ff",
          colorTextSecondary: "#546b85",
          colorBorder: "#162035",
          fontFamily: FONT_FAMILY,
          borderRadius: "12px",
        },
      };
}

function CheckoutForm({
  onBack, onSuccess, returnUrl, payCtaLabel, mode = "payment",
}: { onBack: () => void; onSuccess: (paymentIntentId?: string) => void; returnUrl: string; payCtaLabel?: string; mode?: "payment" | "setup" }) {
  const { t } = useTranslation();
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stripe || !elements) return;
    setSubmitting(true);
    setError(null);

    // "setup" = a card-on-file trial (nothing due today, see
    // onboarding's plan step) — there's no PaymentIntent to confirm,
    // only a SetupIntent that saves the card for the real charge Stripe
    // runs automatically once the trial ends.
    let confirmError, intentId: string | undefined;
    if (mode === "setup") {
      const result = await stripe.confirmSetup({ elements, confirmParams: { return_url: returnUrl }, redirect: "if_required" });
      confirmError = result.error;
      intentId = result.error ? undefined : result.setupIntent.id;
    } else {
      const result = await stripe.confirmPayment({ elements, confirmParams: { return_url: returnUrl }, redirect: "if_required" });
      confirmError = result.error;
      intentId = result.error ? undefined : result.paymentIntent.id;
    }

    if (confirmError) {
      setError(confirmError.message ?? t("pricingModal.paymentError"));
      setSubmitting(false);
      return;
    }
    onSuccess(intentId);
  };

  return (
    <form onSubmit={handleSubmit}>
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 text-xs font-bold mb-4"
        style={{ color: "var(--muted)" }}
      >
        <ArrowLeft className="w-3.5 h-3.5" /> {t("common.back")}
      </button>

      <p className="text-xs font-bold mb-2" style={{ color: "var(--sub)" }}>{t("pricingModal.payWith")}</p>
      <PaymentElement />

      <p className="text-xs font-bold mt-5 mb-2" style={{ color: "var(--sub)" }}>{t("pricingModal.billingAddress")}</p>
      <AddressElement options={{ mode: "billing" }} />

      {error && <p className="text-xs mt-3" style={{ color: "#ef4444" }}>{error}</p>}

      <button
        type="submit"
        disabled={!stripe || submitting}
        className="w-full py-2.5 rounded-xl text-sm font-black mt-5 flex items-center justify-center gap-2"
        style={{ background: submitting ? "rgba(0,212,126,0.5)" : "#00d47e", color: "#000" }}
      >
        {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
        {submitting ? t("pricingModal.processing") : (payCtaLabel ?? t("pricingModal.payCta"))}
      </button>

      <p className="text-center text-[10px] mt-4" style={{ color: "var(--dim)" }}>
        {t("pricingModal.securePaymentNote")}
      </p>
    </form>
  );
}

export default function EmbeddedCheckout({
  createIntent, onBack, onSuccess, returnUrl, summary, payCtaLabel, adaptive, mode = "payment",
}: {
  /** Fetches this product's client_secret — e.g.
   * `() => billing.createEmbeddedSubscription(plan).then(r => r.data)`. */
  createIntent: () => Promise<{ client_secret?: string; error?: string }>;
  onBack: () => void;
  /** Called once payment succeeds without needing a redirect (the common
   * case). Receives the PaymentIntent id so the caller can verify/redeem
   * immediately, in-page, instead of waiting on a round-trip. */
  onSuccess: (paymentIntentId?: string) => void;
  /** Where a 3D Secure challenge (if one is required) redirects back to —
   * Stripe appends its own `payment_intent`/`redirect_status` query params
   * to whatever URL is given here. */
  returnUrl: string;
  /** Plan/price recap shown next to the form. Optional so any other
   * caller of this generic component can skip it. */
  summary?: CheckoutSummary;
  /** Overrides the submit button's default "Pagar y suscribirme" — for a
   * one-time, non-subscription purchase (e.g. a 1:1 session) that wording
   * is simply wrong. Diego, 2026-09-15: "no debería ser 'Paga y
   * suscribirme' debería ser 'Paga y agenda tu llamada'". */
  payCtaLabel?: string;
  /** Stripe Adaptive Pricing (customer pays in their own currency). When given, tried FIRST;
   * any failure — including the server answering 404 because the feature is off or this
   * product has no MXN price — silently falls back to the regular flow below. */
  adaptive?: { createSession: () => Promise<{ client_secret: string }> };
  /** "setup" collects and saves a card with nothing charged today (a
   * card-on-file free trial) — confirms via stripe.confirmSetup instead
   * of stripe.confirmPayment. Defaults to the normal "payment" flow. */
  mode?: "payment" | "setup";
}) {
  const { t } = useTranslation();
  const theme = useThemeStore((s) => s.theme);
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adaptiveFailed, setAdaptiveFailed] = useState(false);
  const useAdaptive = !!adaptive && !adaptiveFailed;

  useEffect(() => {
    if (useAdaptive) return;   // the regular Payment Intent is only created if adaptive isn't (or is no longer) in play
    let cancelled = false;
    createIntent()
      .then((res) => {
        if (cancelled) return;
        if (res.client_secret) setClientSecret(res.client_secret);
        else setError(res.error || t("pricingModal.paymentError"));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // Surface the backend's actual reason (e.g. a 409 "ya usaste tu
        // prueba") instead of always falling back to a generic, dead-end
        // "couldn't open payment" message that gives no sign of what went
        // wrong or what to do next.
        const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
        setError(typeof detail === "string" ? detail : t("pricingModal.paymentError"));
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useAdaptive]);

  let body: React.ReactNode;
  if (useAdaptive) {
    // Renders its own layout (form + live total), so it bypasses the summary wrapper below.
    return (
      <AdaptiveCheckout
        createSession={adaptive!.createSession}
        onBack={onBack}
        onFallback={() => setAdaptiveFailed(true)}
        summary={summary}
        payCtaLabel={payCtaLabel}
      />
    );
  }
  if (!stripePromise) {
    body = <p className="text-sm" style={{ color: "#ef4444" }}>Stripe no está configurado (falta NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).</p>;
  } else if (error) {
    body = <p className="text-sm" style={{ color: "#ef4444" }}>{error}</p>;
  } else if (!clientSecret) {
    body = (
      <div className="flex justify-center py-4">
        <Loader2 className="w-6 h-6 animate-spin" style={{ color: "#00d47e" }} />
      </div>
    );
  } else {
    const options: StripeElementsOptions = { clientSecret, appearance: getAppearance(theme) };
    body = (
      <Elements stripe={stripePromise} options={options}>
        <CheckoutForm onBack={onBack} onSuccess={onSuccess} returnUrl={returnUrl} payCtaLabel={payCtaLabel} mode={mode} />
      </Elements>
    );
  }

  if (!summary) return <div className="px-6 pb-6">{body}</div>;

  return (
    <div className="px-6 pb-6 grid sm:grid-cols-[minmax(0,1fr)_260px] gap-5">
      <div className="order-last sm:order-first">{body}</div>
      <OrderSummary summary={summary} />
    </div>
  );
}
