"use client";

// Nuvos public marketing landing (2027-01) — replaces the old minimal
// "Bienvenida" two-button card shown to a first-ever, unknown visitor
// (see WELCOME_SEEN_KEY in app/page.tsx). Guest-first philosophy is fully
// preserved by the caller: this component only ever renders for a visitor
// who hasn't started exploring yet; a returning guest or a ?auth=1 deep
// link never sees it (app/page.tsx decides that before rendering this).
//
// No fabricated stats, ratings, or testimonials — removed from the old
// screen per Diego's explicit instruction (2027-01-01). Pricing reuses the
// same i18n feature lists and fallback numbers as PricingModal.tsx instead
// of re-deriving new copy — see the Pricing section below for why it
// can't call the live adaptive-pricing endpoint (that route requires an
// authenticated user).

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import {
  ArrowRight, PlayCircle, Search, BarChart3, GraduationCap,
  Brain, Radar as RadarIcon, Layers, Wallet, Home as HomeIcon,
  CheckCircle2, Sparkles,
} from "lucide-react";
import LandingNavbar from "./LandingNavbar";
import LandingFooter from "./LandingFooter";
import { Reveal, ArthurDemo, FairValueDemo, WatchlistDemo } from "./EcosystemDemo";

interface Props {
  onCreateAccount: () => void;
  onLogin: () => void;
  onExplore: () => void;
  language: "en" | "es";
  setLanguage: (l: "en" | "es") => void;
}

function scrollToId(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

export default function LandingPage({ onCreateAccount, onLogin, onExplore, language, setLanguage }: Props) {
  const { t } = useTranslation();
  const [demoTab, setDemoTab] = useState<"arthur" | "fair" | "watch">("arthur");

  // Lets a footer/navbar link from another page (e.g. /planes) land on
  // "/#ecosystem" and still scroll to the right section here, instead of
  // only working when the link is clicked from this same page.
  useEffect(() => {
    if (!window.location.hash) return;
    const id = window.location.hash.slice(1);
    const t2 = setTimeout(() => scrollToId(id), 300);
    return () => clearTimeout(t2);
  }, []);

  const WHY_ITEMS = [
    { key: "explore", Icon: Search },
    { key: "understand", Icon: BarChart3 },
    { key: "arthur", Icon: Brain },
    { key: "radar", Icon: RadarIcon },
  ] as const;

  const ECOSYSTEM_ITEMS = [
    { key: "arthur", Icon: Brain, color: "#a78bfa" },
    { key: "radar", Icon: RadarIcon, color: "#00e887" },
    { key: "academy", Icon: GraduationCap, color: "#60a5fa" },
    { key: "plus", Icon: Layers, color: "#f59e0b" },
  ] as const;

  const HOW_STEPS = ["step1", "step2", "step3", "step4"] as const;

  const FREE_FEATURES = (t("pricingModal.freeFeatures", { returnObjects: true }) as string[]).slice(0, 4);
  const PREMIUM_FEATURES = (t("pricingModal.premiumFeatures", { returnObjects: true }) as string[]).slice(0, 5);

  return (
    <div className="min-h-screen" style={{ background: "var(--bg)" }}>
      <LandingNavbar onLogin={onLogin} onSignup={onCreateAccount} language={language} setLanguage={setLanguage} />

      {/* ── HERO ──────────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0">
          <div className="absolute -top-40 -left-40 w-[700px] h-[700px] rounded-full opacity-[0.10] blur-[40px]"
               style={{ background: "radial-gradient(circle, #00e887 0%, transparent 70%)" }} />
          <div className="absolute top-20 right-0 w-[500px] h-[500px] rounded-full opacity-[0.06] blur-[40px]"
               style={{ background: "radial-gradient(circle, #3b82f6 0%, transparent 70%)" }} />
          <div className="line-grid absolute inset-0 opacity-20" />
        </div>

        <div className="relative max-w-7xl mx-auto px-5 lg:px-8 pt-14 lg:pt-20 pb-20 lg:pb-28">
          <div className="grid lg:grid-cols-2 gap-14 items-center">
            <div>
              <div className="inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 mb-6 animate-fade-in-up"
                   style={{ background: "rgba(0,185,109,0.1)", border: "1px solid rgba(0,185,109,0.25)" }}>
                <Sparkles className="w-3.5 h-3.5" style={{ color: "var(--accent-l)" }} />
                <span className="text-[12.5px] font-bold" style={{ color: "var(--accent-l)" }}>{t("landing2.hero.badge")}</span>
              </div>

              <h1 className="text-[2.4rem] sm:text-[3rem] lg:text-[3.4rem] font-black leading-[1.05] tracking-[-0.02em] mb-5 animate-fade-in-up stagger-1"
                  style={{ color: "var(--text)" }}>
                {t("landing2.hero.headline1")}<br />
                {t("landing2.hero.headline2")}<br />
                <span className="gradient-text">{t("landing2.hero.headline3")}</span>
              </h1>

              <p className="text-base lg:text-lg leading-relaxed max-w-[480px] mb-8 animate-fade-in-up stagger-2" style={{ color: "var(--muted)" }}>
                {t("landing2.hero.sub")}
              </p>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 mb-10 animate-fade-in-up stagger-3">
                <button onClick={onCreateAccount} className="btn-primary flex items-center justify-center gap-2">
                  {t("landing2.hero.ctaPrimary")} <ArrowRight className="w-4 h-4" />
                </button>
                <button onClick={onExplore}
                        className="flex items-center justify-center gap-2 py-3.5 px-6 rounded-2xl text-sm font-bold transition-opacity hover:opacity-80"
                        style={{ background: "rgba(255,255,255,0.04)", border: "1px solid var(--border)", color: "var(--text)" }}>
                  <PlayCircle className="w-4 h-4" /> {t("landing2.hero.ctaSecondary")}
                </button>
              </div>

              <div className="flex items-center gap-5 flex-wrap animate-fade-in-up stagger-4">
                {([
                  { Icon: Search, key: "explore" },
                  { Icon: BarChart3, key: "analyze" },
                  { Icon: GraduationCap, key: "learn" },
                ] as const).map(({ Icon, key }) => (
                  <div key={key} className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0" style={{ background: "rgba(0,185,109,0.1)" }}>
                      <Icon className="w-4 h-4" style={{ color: "var(--accent-l)" }} />
                    </div>
                    <span className="text-[13px] font-semibold" style={{ color: "var(--sub)" }}>
                      {t(`landing2.benefits.${key}.title`)} <span style={{ color: "var(--muted)" }}>{t(`landing2.benefits.${key}.desc`)}</span>
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Product composition — real nav structure + real Arthur demo
                content, styled as an app-shell mockup. Not a literal
                screenshot (none exist as static assets in the repo, see
                audit), but every label/icon below matches the real,
                current AppSidebar and chat experience, nothing invented. */}
            <div className="relative animate-scale-in">
              <div className="rounded-[20px] overflow-hidden shadow-2xl" style={{ border: "1px solid var(--border-s)", background: "var(--raised)", boxShadow: "0 40px 100px -30px rgba(0,0,0,0.6)" }}>
                <div className="flex items-center gap-1.5 px-4 py-3" style={{ borderBottom: "1px solid var(--border)", background: "var(--card-2)" }}>
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: "#f43f5e" }} />
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: "#f59e0b" }} />
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: "#00e887" }} />
                  <span className="ml-3 text-[11px] font-semibold" style={{ color: "var(--dim)" }}>app.nuvosai.com</span>
                </div>
                <div className="flex" style={{ minHeight: 420 }}>
                  <div className="w-[120px] shrink-0 py-4 px-2 space-y-1" style={{ borderRight: "1px solid var(--border)" }}>
                    {[
                      { Icon: HomeIcon, label: "Inicio", active: true },
                      { Icon: Brain, label: "Arthur" },
                      { Icon: Wallet, label: "Patrimonio" },
                      { Icon: RadarIcon, label: "Radar" },
                    ].map((item) => (
                      <div key={item.label} className="flex items-center gap-2 px-2.5 py-2 rounded-lg text-[11px] font-semibold"
                           style={{ background: item.active ? "rgba(0,185,109,0.12)" : "transparent", color: item.active ? "var(--accent-l)" : "var(--muted)" }}>
                        <item.Icon className="w-3.5 h-3.5 shrink-0" /> {item.label}
                      </div>
                    ))}
                  </div>
                  <div className="flex-1 p-5">
                    <ArthurDemo
                      question={t("join.demo.arthur.question")}
                      reply={t("join.demo.arthur.reply")}
                      replayLabel={t("join.demo.arthur.replay")}
                    />
                  </div>
                </div>
              </div>
              <div className="absolute -z-10 -inset-6 rounded-[28px] opacity-[0.12] blur-2xl" style={{ background: "var(--grad-green)" }} />
            </div>
          </div>
        </div>
      </section>

      {/* ── WHY NUVOS (light contrast section) ──────────────────────────── */}
      <section id="producto" className="relative" style={{ background: "var(--card)" }}>
        <div className="max-w-7xl mx-auto px-5 lg:px-8 py-20 lg:py-28">
          <Reveal>
            <div className="text-center max-w-2xl mx-auto mb-16">
              <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-4"
                    style={{ background: "var(--raised)", color: "var(--accent-l)", border: "1px solid var(--border)" }}>
                {t("landing2.why.eyebrow")}
              </span>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight mb-4" style={{ color: "var(--text)" }}>
                {t("landing2.why.headline")}
              </h2>
              <p className="text-base leading-relaxed" style={{ color: "var(--muted)" }}>{t("landing2.why.sub")}</p>
            </div>
          </Reveal>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {WHY_ITEMS.map(({ key, Icon }, i) => (
              <Reveal key={key} delay={i * 80}>
                <div className="h-full p-6 rounded-[20px] transition-transform hover:-translate-y-1"
                     style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                  <div className="w-11 h-11 rounded-xl flex items-center justify-center mb-4" style={{ background: "rgba(0,185,109,0.1)" }}>
                    <Icon className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
                  </div>
                  <h3 className="text-[15px] font-bold mb-1.5" style={{ color: "var(--text)" }}>{t(`landing2.why.${key}.title`)}</h3>
                  <p className="text-[13.5px] leading-relaxed" style={{ color: "var(--muted)" }}>{t(`landing2.why.${key}.desc`)}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ── ECOSYSTEM ─────────────────────────────────────────────────── */}
      <section className="relative">
        <div className="max-w-7xl mx-auto px-5 lg:px-8 py-20 lg:py-28">
          <Reveal>
            <div className="max-w-2xl mb-14">
              <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-4"
                    style={{ background: "rgba(0,185,109,0.1)", color: "var(--accent-l)", border: "1px solid rgba(0,185,109,0.25)" }}>
                {t("landing2.ecosystem.eyebrow")}
              </span>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight mb-4" style={{ color: "var(--text)" }}>
                {t("landing2.ecosystem.headline")}
              </h2>
              <p className="text-base leading-relaxed" style={{ color: "var(--muted)" }}>{t("landing2.ecosystem.sub")}</p>
            </div>
          </Reveal>

          {/* Editorial composition, not 4 identical cards — alternating
              emphasis sizes, one accent color per product. */}
          <div className="grid lg:grid-cols-2 gap-5">
            {ECOSYSTEM_ITEMS.map(({ key, Icon, color }, i) => (
              <Reveal key={key} delay={i * 90}>
                <div className="relative overflow-hidden h-full p-7 rounded-[24px]"
                     style={{ background: "var(--card)", border: `1px solid ${color}30` }}>
                  <div aria-hidden className="absolute -top-16 -right-16 w-48 h-48 rounded-full opacity-[0.12] blur-2xl" style={{ background: color }} />
                  <div className="relative flex items-center gap-3 mb-4">
                    <div className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0" style={{ background: color + "20", border: `1px solid ${color}45` }}>
                      <Icon className="w-5 h-5" style={{ color }} />
                    </div>
                    <h3 className="text-lg font-black" style={{ color: "var(--text)" }}>{t(`landing2.ecosystem.${key}.name`)}</h3>
                  </div>
                  <p className="relative text-[14px] leading-relaxed" style={{ color: "var(--muted)" }}>{t(`landing2.ecosystem.${key}.desc`)}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ── INTERACTIVE DEMO ─────────────────────────────────────────────── */}
      <section id="aprende" className="relative" style={{ background: "var(--card)" }}>
        <div className="max-w-5xl mx-auto px-5 lg:px-8 py-20 lg:py-28">
          <Reveal>
            <div className="text-center max-w-xl mx-auto mb-10">
              <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-4"
                    style={{ background: "var(--raised)", color: "var(--accent-l)", border: "1px solid var(--border)" }}>
                {t("landing2.demo.eyebrow")}
              </span>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight mb-4" style={{ color: "var(--text)" }}>
                {t("landing2.demo.headline")}
              </h2>
              <p className="text-base leading-relaxed" style={{ color: "var(--muted)" }}>{t("landing2.demo.sub")}</p>
            </div>
          </Reveal>

          <Reveal delay={100}>
            <div className="rounded-[24px] p-6 lg:p-8" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
              <div className="flex justify-center gap-2 mb-6">
                {([
                  { id: "arthur" as const, label: t("landing2.demo.tabArthur"), Icon: Brain },
                  { id: "fair" as const, label: t("landing2.demo.tabFairValue"), Icon: BarChart3 },
                  { id: "watch" as const, label: t("landing2.demo.tabWatchlist"), Icon: RadarIcon },
                ]).map((tb) => (
                  <button key={tb.id} onClick={() => setDemoTab(tb.id)}
                          className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-[13px] font-bold transition-all"
                          style={{ background: demoTab === tb.id ? "var(--card-2)" : "transparent", color: demoTab === tb.id ? "var(--accent-l)" : "var(--muted)" }}>
                    <tb.Icon className="w-3.5 h-3.5" /> {tb.label}
                  </button>
                ))}
              </div>
              <div className="max-w-md mx-auto">
                {demoTab === "arthur" && <ArthurDemo question={t("join.demo.arthur.question")} reply={t("join.demo.arthur.reply")} replayLabel={t("join.demo.arthur.replay")} />}
                {demoTab === "fair" && <FairValueDemo t={t} />}
                {demoTab === "watch" && <WatchlistDemo t={t} />}
              </div>
              <p className="text-center text-[12px] mt-6" style={{ color: "var(--dim)" }}>{t("landing2.demo.disclaimer")}</p>
            </div>
          </Reveal>
        </div>
      </section>

      {/* ── HOW IT WORKS ─────────────────────────────────────────────────── */}
      <section className="relative">
        <div className="max-w-6xl mx-auto px-5 lg:px-8 py-20 lg:py-28">
          <Reveal>
            <div className="text-center max-w-xl mx-auto mb-14">
              <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-4"
                    style={{ background: "rgba(0,185,109,0.1)", color: "var(--accent-l)", border: "1px solid rgba(0,185,109,0.25)" }}>
                {t("landing2.how.eyebrow")}
              </span>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight" style={{ color: "var(--text)" }}>
                {t("landing2.how.headline")}
              </h2>
            </div>
          </Reveal>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {HOW_STEPS.map((step, i) => (
              <Reveal key={step} delay={i * 90}>
                <div className="relative">
                  <div className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-black mb-4"
                       style={{ background: "var(--grad-green)", color: "#06160f" }}>{i + 1}</div>
                  <h3 className="text-[15px] font-bold mb-1.5" style={{ color: "var(--text)" }}>{t(`landing2.how.${step}.title`)}</h3>
                  <p className="text-[13.5px] leading-relaxed" style={{ color: "var(--muted)" }}>{t(`landing2.how.${step}.desc`)}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </div>
      </section>

      {/* ── METHODOLOGY / DIFFERENTIATION ────────────────────────────────── */}
      <section className="relative" style={{ background: "var(--card)" }}>
        <div className="max-w-4xl mx-auto px-5 lg:px-8 py-20 lg:py-24 text-center">
          <Reveal>
            <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-5"
                  style={{ background: "var(--raised)", color: "var(--accent-l)", border: "1px solid var(--border)" }}>
              {t("landing2.method.eyebrow")}
            </span>
            <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight mb-5 max-w-2xl mx-auto" style={{ color: "var(--text)" }}>
              {t("landing2.method.headline")}
            </h2>
            <p className="text-base leading-relaxed max-w-xl mx-auto" style={{ color: "var(--muted)" }}>
              {t("landing2.method.sub")}
            </p>
          </Reveal>
        </div>
      </section>

      {/* ── PLANES (reuses PricingModal's real feature lists / fallback
          prices — never re-derived). Live MXN-adaptive pricing needs an
          authenticated user (billing.getPricing requires a session), so a
          logged-out visitor sees the same USD fallback numbers
          PricingModal itself falls back to; the real, possibly-adaptive
          price is resolved right after signup exactly as it is today. ── */}
      <section id="planes" className="relative">
        <div className="max-w-6xl mx-auto px-5 lg:px-8 py-20 lg:py-28">
          <Reveal>
            <div className="text-center max-w-xl mx-auto mb-14">
              <span className="inline-block rounded-full px-3 py-1 text-[11.5px] font-bold mb-4"
                    style={{ background: "rgba(0,185,109,0.1)", color: "var(--accent-l)", border: "1px solid rgba(0,185,109,0.25)" }}>
                {t("landing2.pricing.eyebrow")}
              </span>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-black tracking-tight mb-4" style={{ color: "var(--text)" }}>
                {t("landing2.pricing.headline")}
              </h2>
              <p className="text-base leading-relaxed" style={{ color: "var(--muted)" }}>{t("landing2.pricing.sub")}</p>
            </div>
          </Reveal>

          <div className="grid md:grid-cols-2 gap-6 max-w-3xl mx-auto">
            <Reveal>
              <div className="h-full p-7 rounded-[24px]" style={{ background: "var(--raised)", border: "1px solid var(--border)" }}>
                <p className="text-base font-extrabold mb-1" style={{ color: "var(--text)" }}>{t("pricingModal.free")}</p>
                <div className="flex items-baseline gap-1.5 mb-4">
                  <span className="text-3xl font-black" style={{ color: "var(--text)" }}>$0</span>
                  <span className="text-[13px]" style={{ color: "var(--muted)" }}>{t("pricingModal.perMonth")}</span>
                </div>
                <div className="space-y-2.5 mb-6">
                  {FREE_FEATURES.map((f, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "var(--muted)" }} />
                      <span className="text-[13px]" style={{ color: "var(--sub)" }}>{f}</span>
                    </div>
                  ))}
                </div>
                <button onClick={onCreateAccount}
                        className="w-full py-3 rounded-xl text-sm font-bold" style={{ background: "var(--card-2)", border: "1px solid var(--border)", color: "var(--text)" }}>
                  {t("landing2.pricing.ctaFree")}
                </button>
              </div>
            </Reveal>

            <Reveal delay={90}>
              <div className="relative h-full p-7 rounded-[24px] overflow-hidden"
                   style={{ background: "linear-gradient(160deg, #0F3326 0%, #0A1C1D 50%, #080E16 100%)", border: "1px solid rgba(0,212,126,0.5)" }}>
                <div aria-hidden className="absolute -top-20 -right-16 w-60 h-60 rounded-full opacity-[0.18] blur-2xl" style={{ background: "#00e887" }} />
                <p className="relative text-base font-extrabold mb-1 text-white">{t("pricingModal.premium")}</p>
                <div className="relative flex items-baseline gap-1.5 mb-1">
                  <span className="text-3xl font-black text-white">$14.99</span>
                  <span className="text-[13px]" style={{ color: "rgba(255,255,255,0.6)" }}>{t("landing2.pricing.perMonth")}</span>
                </div>
                <p className="relative text-[12px] mb-4" style={{ color: "rgba(255,255,255,0.55)" }}>
                  {t("pricingModal.yearly")}: $12.08{t("landing2.pricing.perMonth")} ({t("pricingModal.billedAnnuallyAmount", { amount: "$144.99" })})
                </p>
                <div className="relative space-y-2.5 mb-6">
                  {PREMIUM_FEATURES.map((f, i) => (
                    <div key={i} className="flex items-start gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" style={{ color: "#00e887" }} />
                      <span className="text-[13px]" style={{ color: "rgba(255,255,255,0.88)" }}>{f}</span>
                    </div>
                  ))}
                </div>
                <button onClick={onCreateAccount}
                        className="relative w-full py-3 rounded-xl text-sm font-extrabold transition-opacity hover:opacity-90"
                        style={{ background: "#00D47E", color: "#06120D" }}>
                  {t("landing2.pricing.ctaPremium")}
                </button>
              </div>
            </Reveal>
          </div>

          <div className="text-center mt-8">
            <Link href="/planes" className="inline-flex items-center gap-1.5 text-sm font-bold transition-opacity hover:opacity-80"
                  style={{ color: "var(--accent-l)" }}>
              {t("landing2.pricing.cta")} <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <p className="text-center text-[12px] mt-6" style={{ color: "var(--dim)" }}>
            {t("pricingModal.adaptiveNote")}
          </p>
        </div>
      </section>

      {/* ── FINAL CTA ─────────────────────────────────────────────────── */}
      <section className="relative overflow-hidden" style={{ background: "var(--card)" }}>
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="w-[600px] h-[300px] rounded-full opacity-[0.10] blur-[60px]" style={{ background: "var(--grad-green)" }} />
        </div>
        <div className="relative max-w-3xl mx-auto px-5 text-center py-20 lg:py-28">
          <Reveal>
            <h2 className="text-2xl sm:text-3xl lg:text-[2.6rem] font-black tracking-tight mb-8 leading-tight" style={{ color: "var(--text)" }}>
              {t("landing2.finalCta.headline")}
            </h2>
            <button onClick={onCreateAccount} className="btn-primary inline-flex items-center gap-2 !py-4 !px-8 text-base">
              {t("landing2.finalCta.cta")} <ArrowRight className="w-4 h-4" />
            </button>
          </Reveal>
        </div>
      </section>

      <LandingFooter onSignup={onCreateAccount} />
    </div>
  );
}
