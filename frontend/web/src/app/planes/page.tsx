"use client";

// Standalone public Planes page (2027-01) — the real page the landing's
// navbar/footer "Planes" links now point to, instead of only an in-page
// teaser section. Same constraint as the landing's pricing teaser: this
// page is reachable by a logged-out visitor, and billing.getPricing()
// (the live MXN-adaptive pricing endpoint) requires an authenticated
// session — so pricing here uses the same real fallback USD numbers
// PricingModal.tsx itself falls back to, sourced from the same i18n
// feature lists (never re-derived/duplicated). The actual, possibly
// MXN-adaptive charge is resolved post-signup exactly as it is today.
//
// CTAs route into the existing auth flow (?auth=1&mode=register) rather
// than straight to checkout — Stripe checkout only exists inside the
// authenticated app (/products, PricingModal), unchanged by this page.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Check, Leaf, Gem, Users, ArrowRight } from "lucide-react";
import { useLanguageStore } from "@/lib/store";
import LandingNavbar from "@/components/marketing/LandingNavbar";
import LandingFooter from "@/components/marketing/LandingFooter";

function PlanFeature({ text, tint, textColor }: { text: string; tint: string; textColor: string }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="w-[19px] h-[19px] rounded-full flex items-center justify-center shrink-0 mt-px"
            style={{ background: `color-mix(in srgb, ${tint} 18%, transparent)` }}>
        <Check className="w-3 h-3" style={{ color: tint }} strokeWidth={3} />
      </span>
      <span className="text-[13.5px] leading-5" style={{ color: textColor }}>{text}</span>
    </div>
  );
}

export default function PlanesPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const { language, setLanguage } = useLanguageStore();
  const [plan, setPlan] = useState<"monthly" | "yearly">("monthly");

  const FREE_FEATURES = t("pricingModal.freeFeatures", { returnObjects: true }) as string[];
  const PREMIUM_FEATURES = t("pricingModal.premiumFeatures", { returnObjects: true }) as string[];
  const DUO_FEATURES = t("pricingModal.duoFeatures", { returnObjects: true }) as string[];

  const monthlyPrice = plan === "monthly" ? "$14.99" : "$12.08";
  const duoPrice = plan === "monthly" ? "$23.99" : "$18.75";

  const goToSignup = () => router.push("/?auth=1&mode=register");
  const goToLogin = () => router.push("/?auth=1");

  return (
    // globals.css sets `html, body { overflow: hidden }` (the app shell scrolls inside
    // its own containers) — standalone public pages need their own scroll container,
    // same pattern as /join.
    <div className="fixed inset-0 overflow-y-auto overflow-x-hidden" style={{ background: "var(--bg)" }}>
      <LandingNavbar onLogin={goToLogin} onSignup={goToSignup} language={language} setLanguage={setLanguage} />

      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -top-40 -left-40 w-[700px] h-[700px] rounded-full opacity-[0.08] blur-[40px]"
               style={{ background: "radial-gradient(circle, #00e887 0%, transparent 70%)" }} />
          <div className="line-grid absolute inset-0 opacity-20" />
        </div>

        <div className="relative max-w-5xl mx-auto px-5 lg:px-8 pt-16 lg:pt-20 pb-6 text-center">
          <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-4"
                style={{ background: "rgba(0,185,109,0.1)", color: "var(--accent-l)", border: "1px solid rgba(0,185,109,0.25)" }}>
            {t("landing2.pricing.eyebrow")}
          </span>
          <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black tracking-tight mb-4" style={{ color: "var(--text)" }}>
            {t("landing2.pricing.headline")}
          </h1>
          <p className="text-base leading-relaxed max-w-xl mx-auto mb-8" style={{ color: "var(--muted)" }}>
            {t("landing2.pricing.sub")}
          </p>

          <div className="inline-flex p-1 rounded-full border" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
            {(["monthly", "yearly"] as const).map((p) => {
              const active = plan === p;
              return (
                <button key={p} onClick={() => setPlan(p)}
                        className="inline-flex items-center gap-2 px-5 py-2 rounded-full text-[13px] font-extrabold transition-all"
                        style={{ background: active ? "#00D47E" : "transparent", color: active ? "#06120D" : "var(--sub)" }}>
                  {p === "monthly" ? t("pricingModal.monthly") : t("pricingModal.yearly")}
                  {p === "yearly" && (
                    <span className="text-[10.5px] font-extrabold px-1.5 py-0.5 rounded-full"
                          style={{ background: active ? "rgba(6,18,13,0.15)" : "rgba(0,185,109,0.14)", color: active ? "#06120D" : "var(--accent-l)" }}>
                      −17%
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="relative">
        <div className="max-w-6xl mx-auto px-5 lg:px-8 pb-20 lg:pb-28">
          <div className="grid lg:grid-cols-3 gap-6 items-stretch">

            {/* Free */}
            <div className="rounded-[24px] border p-7 flex flex-col" style={{ background: "var(--card)", borderColor: "var(--border)" }}>
              <div className="flex items-center gap-3">
                <span className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.10)" }}>
                  <Leaf className="w-[18px] h-[18px]" style={{ color: "var(--accent-l)" }} />
                </span>
                <p className="text-lg font-extrabold tracking-tight" style={{ color: "var(--text)" }}>{t("pricingModal.free")}</p>
              </div>
              <div className="flex items-baseline gap-1.5 mt-5">
                <span className="text-[40px] font-extrabold tracking-[-1.4px] leading-none" style={{ color: "var(--text)" }}>$0</span>
                <span className="text-[13px] font-semibold" style={{ color: "var(--muted)" }}>{t("pricingModal.perMonth")}</span>
              </div>
              <p className="text-[13px] mt-2" style={{ color: "var(--muted)" }}>{t("pricingModal.freeTagline")}</p>
              <button onClick={goToSignup}
                      className="mt-5 w-full py-3 rounded-[14px] text-sm font-bold"
                      style={{ background: "var(--raised)", border: "1px solid var(--border)", color: "var(--text)" }}>
                {t("landing2.pricing.ctaFree")}
              </button>
              <div className="h-px my-5" style={{ background: "var(--border)" }} />
              <div className="space-y-3 flex-1">
                {FREE_FEATURES.map((f, i) => (
                  <PlanFeature key={i} text={f} tint="var(--sub)" textColor="var(--sub)" />
                ))}
              </div>
            </div>

            {/* Premium — featured */}
            <div className="relative rounded-[24px] border p-7 flex flex-col overflow-hidden lg:-my-2"
                 style={{ background: "linear-gradient(160deg, #0F3326 0%, #0A1C1D 50%, #080E16 100%)", borderColor: "rgba(0,212,126,0.5)", boxShadow: "0 26px 60px -28px rgba(0,212,126,0.5)" }}>
              <div aria-hidden className="absolute -top-24 -right-20 w-72 h-72 rounded-full pointer-events-none" style={{ background: "radial-gradient(circle, rgba(0,232,135,0.22), transparent 70%)" }} />
              <div className="relative flex items-center gap-3">
                <span className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0" style={{ background: "#00D47E" }}>
                  <Gem className="w-[18px] h-[18px]" style={{ color: "#06120D" }} />
                </span>
                <p className="text-lg font-extrabold tracking-tight text-white">{t("pricingModal.premium")}</p>
              </div>
              <div className="relative flex items-baseline gap-1.5 mt-5">
                <span className="text-[40px] font-extrabold tracking-[-1.4px] leading-none text-white">{monthlyPrice}</span>
                <span className="text-[13px] font-semibold" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.perMonthShort")}</span>
              </div>
              {plan === "yearly" ? (
                <>
                  <p className="relative text-xs mt-2" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.billedAnnuallyAmount", { amount: "$144.99" })}</p>
                  <p className="relative text-xs font-bold mt-0.5" style={{ color: "#00D47E" }}>{t("pricingModal.premiumSavings")}</p>
                </>
              ) : (
                <p className="relative text-xs mt-2" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.billedMonthly")}</p>
              )}
              <button onClick={goToSignup}
                      className="relative mt-5 w-full inline-flex items-center justify-center gap-2 py-3.5 rounded-[14px] text-sm font-extrabold transition-all hover:opacity-90"
                      style={{ background: "#00D47E", color: "#06120D" }}>
                {t("pricingModal.subscribeCta")} <ArrowRight className="w-4 h-4" />
              </button>
              <div className="relative h-px my-5" style={{ background: "rgba(255,255,255,0.1)" }} />
              <div className="relative space-y-3 flex-1">
                {PREMIUM_FEATURES.map((f, i) => (
                  <PlanFeature key={i} text={f} tint="#00D47E" textColor="rgba(255,255,255,0.88)" />
                ))}
              </div>
            </div>

            {/* Duo */}
            <div className="relative rounded-[24px] border p-7 flex flex-col overflow-hidden"
                 style={{ background: "linear-gradient(160deg, #1E2256 0%, #11142E 50%, #0A0C1C 100%)", borderColor: "rgba(129,140,248,0.45)" }}>
              <div aria-hidden className="absolute -top-24 -right-20 w-72 h-72 rounded-full pointer-events-none" style={{ background: "radial-gradient(circle, rgba(129,140,248,0.22), transparent 70%)" }} />
              <div className="relative flex items-center gap-3">
                <span className="w-10 h-10 rounded-[12px] flex items-center justify-center shrink-0" style={{ background: "#818CF8" }}>
                  <Users className="w-[18px] h-[18px]" style={{ color: "#0B0E22" }} />
                </span>
                <p className="text-lg font-extrabold tracking-tight text-white">{t("pricingModal.duoPlan")}</p>
                <span className="text-[10.5px] font-extrabold px-2.5 py-1 rounded-full border"
                      style={{ background: "rgba(129,140,248,0.18)", borderColor: "rgba(129,140,248,0.45)", color: "#A5B4FC" }}>{t("pricingModal.new")}</span>
              </div>
              <div className="relative flex items-baseline gap-1.5 mt-5">
                <span className="text-[40px] font-extrabold tracking-[-1.4px] leading-none text-white">{duoPrice}</span>
                <span className="text-[13px] font-semibold" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.perMonthShort")}</span>
              </div>
              {plan === "yearly" ? (
                <>
                  <p className="relative text-xs mt-2" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.billedAnnuallyAmount", { amount: "$224.99" })}</p>
                  <p className="relative text-xs font-bold mt-0.5" style={{ color: "#A5B4FC" }}>{t("pricingModal.duoSavings")}</p>
                </>
              ) : (
                <p className="relative text-xs mt-2" style={{ color: "rgba(255,255,255,0.6)" }}>{t("pricingModal.billedMonthly")}</p>
              )}
              <button onClick={goToSignup}
                      className="relative mt-5 w-full inline-flex items-center justify-center gap-2 py-3.5 rounded-[14px] text-sm font-extrabold transition-all hover:opacity-90"
                      style={{ background: "#818CF8", color: "#0B0E22" }}>
                {t("pricingModal.hireDuoPlan")} <ArrowRight className="w-4 h-4" />
              </button>
              <div className="relative h-px my-5" style={{ background: "rgba(255,255,255,0.1)" }} />
              <div className="relative space-y-3 flex-1">
                {DUO_FEATURES.map((f, i) => (
                  <PlanFeature key={i} text={f} tint="#A5B4FC" textColor="rgba(255,255,255,0.88)" />
                ))}
              </div>
            </div>
          </div>

          <p className="text-center text-[12px] mt-8" style={{ color: "var(--dim)" }}>
            {t("pricingModal.adaptiveNote")}
          </p>
        </div>
      </section>

      <LandingFooter onSignup={goToSignup} />
    </div>
  );
}
