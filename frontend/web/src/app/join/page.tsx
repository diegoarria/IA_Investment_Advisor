"use client";

import { useEffect, useState, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Image from "next/image";
import { useTranslation } from "react-i18next";
import { ArrowRight, Users, Gift, Brain, Bell, Check, ChevronDown, Sparkles, ShieldCheck } from "lucide-react";
import { setPendingReferralCode } from "@/lib/referral";
import { Reveal, ArthurDemo, FairValueDemo, WatchlistDemo } from "@/components/marketing/EcosystemDemo";

const card: React.CSSProperties = {
  background: "var(--card)", border: "1px solid var(--border)", borderRadius: 20,
};

// ─── page ────────────────────────────────────────────────────────────────────

function JoinContent() {
  const router = useRouter();
  const { t } = useTranslation();
  const params = useSearchParams();
  const ref = params.get("ref") ?? "";
  const [saved, setSaved] = useState(false);
  const tabParam = params.get("tab");
  const [tab, setTab] = useState<"arthur" | "fair" | "watch">(tabParam === "fair" || tabParam === "watch" ? tabParam : "arthur");
  const [worry, setWorry] = useState<string | null>(null);
  const [faqOpen, setFaqOpen] = useState<number | null>(0);
  const [stickyOn, setStickyOn] = useState(false);

  useEffect(() => {
    if (ref) { setPendingReferralCode(ref); setSaved(true); }
  }, [ref]);

  // The referral code was just saved above (localStorage "nuvos_ref"), applied on
  // register in page.tsx's handleSubmit, on Google OAuth in auth/callback/page.tsx,
  // and as a safety net by ReferralApplyProvider — landing this on bare "/" would
  // bounce into guest mode and silently drop the referral.
  const handleJoin = () => router.push("/?auth=1");

  const tabs = [
    { id: "arthur" as const, label: t("join.demo.tabs.arthur"), icon: Brain },
    { id: "fair" as const, label: t("join.demo.tabs.fair"), icon: Sparkles },
    { id: "watch" as const, label: t("join.demo.tabs.watch"), icon: Bell },
  ];
  const worries = ["start", "risk", "choose", "time", "fees"] as const;
  const perks = t("join.gift.items", { returnObjects: true }) as string[];
  const steps = t("join.steps.items", { returnObjects: true }) as { title: string; desc: string }[];
  const faqs = t("join.faq.items", { returnObjects: true }) as { q: string; a: string }[];

  const cta = (extra = "") => (
    <button onClick={handleJoin}
            className={`jn-cta w-full flex items-center justify-center gap-2 py-4 rounded-2xl font-black text-[15px] ${extra}`}
            style={{ background: "var(--grad-green)", color: "#03130b", boxShadow: "var(--shadow-accent)" }}>
      {t("join.createAccount")} <ArrowRight className="w-4 h-4" />
    </button>
  );

  return (
    // globals.css sets `html, body { overflow: hidden }` (the app shell scrolls inside
    // its own panes), so this page must be its own scroll container or nothing below
    // the first screen could ever be reached.
    <div className="fixed inset-0 overflow-y-auto overflow-x-hidden"
         onScroll={(e) => setStickyOn(e.currentTarget.scrollTop > 520)}
         style={{ background: "var(--bg)", color: "var(--text)", WebkitOverflowScrolling: "touch", overscrollBehaviorY: "contain" }}>
      <style>{`
        @keyframes jnFloat { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-8px) } }
        @keyframes jnOrb { 0%,100% { transform: translate(0,0) scale(1) } 50% { transform: translate(30px,-20px) scale(1.12) } }
        @keyframes jnShine { 0% { transform: translateX(-120%) } 60%,100% { transform: translateX(220%) } }
        @keyframes jnBlink { 50% { opacity: 0 } }
        @keyframes jnPop { from { opacity: 0; transform: translateY(8px) scale(.97) } to { opacity: 1; transform: none } }
        .jn-caret { display:inline-block; width:2px; height:14px; margin-left:2px; vertical-align:-2px; background: var(--accent-l); animation: jnBlink .8s steps(1) infinite }
        .jn-toast { animation: jnPop .45s ease both }
        .jn-cta { position: relative; overflow: hidden; transition: transform .15s ease }
        .jn-cta:hover { transform: translateY(-2px) }
        .jn-cta:active { transform: scale(.98) }
        .jn-cta::after { content:""; position:absolute; inset:0; width:40%; background: linear-gradient(100deg, transparent, rgba(255,255,255,.45), transparent); animation: jnShine 3.2s ease-in-out infinite }
        .jn-answer { animation: jnPop .35s ease both }
        @media (prefers-reduced-motion: reduce) { .jn-cta::after, .jn-toast, .jn-answer { animation: none } }
      `}</style>

      {/* ambient background */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[640px] overflow-hidden">
        <div className="absolute -top-24 left-1/2 w-[520px] h-[520px] -translate-x-1/2 rounded-full blur-3xl opacity-40"
             style={{ background: "radial-gradient(circle, rgba(0,232,135,0.55), transparent 65%)", animation: "jnOrb 12s ease-in-out infinite" }} />
        <div className="absolute top-40 -right-24 w-[320px] h-[320px] rounded-full blur-3xl opacity-25"
             style={{ background: "radial-gradient(circle, rgba(96,165,250,0.6), transparent 65%)", animation: "jnOrb 16s ease-in-out infinite reverse" }} />
      </div>

      <div className="relative w-full max-w-xl mx-auto px-5 pt-10 pb-36 space-y-14">

        {/* HERO */}
        <header className="text-center space-y-5">
          <div className="flex justify-center" style={{ animation: "jnFloat 5s ease-in-out infinite" }}>
            <div className="relative">
              <Image src="/logo.png" alt="Nuvos AI" width={68} height={68} className="rounded-2xl object-cover" priority />
              <div className="absolute -inset-1.5 rounded-2xl blur-xl opacity-50" style={{ background: "var(--grad-green)" }} />
            </div>
          </div>

          {saved && (
            <div className="inline-flex items-center gap-2 rounded-full border px-4 py-1.5"
                 style={{ background: "rgba(0,185,109,0.08)", borderColor: "rgba(0,185,109,0.3)" }}>
              <Users className="w-3.5 h-3.5" style={{ color: "var(--accent-l)" }} />
              <span className="text-[11px] font-bold" style={{ color: "var(--accent-l)" }}>{t("join.inviteApplied")}</span>
              <span className="text-[11px]" style={{ color: "var(--sub)" }}>· {t("join.codeLabel")} <b className="font-mono">{ref.toUpperCase()}</b></span>
            </div>
          )}

          <h1 className="text-[30px] leading-[1.1] sm:text-4xl font-black tracking-tight">{t("join.hero.title")}</h1>
          <p className="text-[15px] leading-relaxed max-w-md mx-auto" style={{ color: "var(--sub)" }}>{t("join.hero.sub")}</p>

          <div className="inline-flex items-center gap-2.5 rounded-2xl px-5 py-3"
               style={{ background: "linear-gradient(135deg, rgba(0,185,109,0.18), rgba(0,232,135,0.06))", border: "1px solid rgba(0,232,135,0.4)", boxShadow: "var(--shadow-accent)" }}>
            <Gift className="w-5 h-5" style={{ color: "var(--accent-l)" }} />
            <span className="text-[15px] font-black" style={{ color: "var(--accent-l)" }}>{t("join.hero.gift")}</span>
          </div>

          <div className="max-w-sm mx-auto space-y-2.5 pt-1">
            {cta()}
            <p className="text-[11.5px]" style={{ color: "var(--muted)" }}>{t("join.hero.note")}</p>
          </div>
        </header>

        {/* INTERACTIVE DEMO */}
        <Reveal>
          <section className="space-y-4">
            <div className="text-center">
              <h2 className="text-xl font-black">{t("join.demo.title")}</h2>
              <p className="text-[13px] mt-1" style={{ color: "var(--sub)" }}>{t("join.demo.sub")}</p>
            </div>
            <div className="p-4 sm:p-5" style={card}>
              <div className="flex gap-1.5 p-1 rounded-2xl mb-4" style={{ background: "var(--raised)" }}>
                {tabs.map((tb) => (
                  <button key={tb.id} onClick={() => setTab(tb.id)}
                          className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-xl text-[12px] font-black transition-all"
                          style={{ background: tab === tb.id ? "var(--card-2)" : "transparent", color: tab === tb.id ? "var(--accent-l)" : "var(--muted)",
                                   boxShadow: tab === tb.id ? "var(--shadow-sm)" : "none" }}>
                    <tb.icon className="w-3.5 h-3.5" /> {tb.label}
                  </button>
                ))}
              </div>
              {tab === "arthur" && <ArthurDemo question={t("join.demo.arthur.question")} reply={t("join.demo.arthur.reply")} replayLabel={t("join.demo.arthur.replay")} />}
              {tab === "fair" && <FairValueDemo t={t} />}
              {tab === "watch" && <WatchlistDemo t={t} />}
            </div>
          </section>
        </Reveal>

        {/* WHAT HOLDS YOU BACK */}
        <Reveal>
          <section className="space-y-4">
            <div className="text-center">
              <h2 className="text-xl font-black">{t("join.worry.title")}</h2>
              <p className="text-[13px] mt-1" style={{ color: "var(--sub)" }}>{t("join.worry.sub")}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              {worries.map((w) => (
                <button key={w} onClick={() => setWorry(worry === w ? null : w)}
                        className="px-4 py-2.5 rounded-full text-[12.5px] font-bold transition-all hover:-translate-y-0.5"
                        style={{
                          background: worry === w ? "var(--grad-green)" : "var(--card)",
                          color: worry === w ? "#03130b" : "var(--text)",
                          border: `1px solid ${worry === w ? "transparent" : "var(--border-s)"}`,
                        }}>
                  {t(`join.worry.chips.${w}`)}
                </button>
              ))}
            </div>
            {worry && (
              <div key={worry} className="jn-answer p-4 flex gap-3 items-start" style={{ ...card, borderColor: "rgba(0,232,135,0.35)" }}>
                <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(0,232,135,0.12)" }}>
                  <Check className="w-4 h-4" style={{ color: "var(--accent-l)" }} />
                </div>
                <p className="text-[13.5px] leading-relaxed">{t(`join.worry.answers.${worry}`)}</p>
              </div>
            )}
          </section>
        </Reveal>

        {/* STEPS */}
        <Reveal>
          <section className="space-y-5">
            <h2 className="text-xl font-black text-center">{t("join.steps.title")}</h2>
            <div className="space-y-3">
              {steps.map((s, idx) => (
                <div key={s.title} className="flex items-center gap-4 p-4" style={card}>
                  <div className="w-10 h-10 rounded-xl flex items-center justify-center text-[15px] font-black shrink-0"
                       style={{ background: "var(--grad-green)", color: "#03130b" }}>{idx + 1}</div>
                  <div>
                    <p className="text-[14px] font-black">{s.title}</p>
                    <p className="text-[12.5px] mt-0.5" style={{ color: "var(--sub)" }}>{s.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </Reveal>

        {/* WELCOME GIFT */}
        <Reveal>
          <section className="p-6 text-center space-y-4 rounded-3xl"
                   style={{ background: "linear-gradient(160deg, rgba(0,185,109,0.16), rgba(0,232,135,0.04))", border: "1px solid rgba(0,232,135,0.35)" }}>
            <div className="text-4xl" style={{ animation: "jnFloat 4s ease-in-out infinite" }}>🎁</div>
            <h2 className="text-xl font-black">{t("join.gift.title")}</h2>
            <p className="text-[13.5px]" style={{ color: "var(--sub)" }}>{t("join.gift.body")}</p>
            <ul className="text-left space-y-2 max-w-xs mx-auto">
              {perks.map((p) => (
                <li key={p} className="flex items-start gap-2.5 text-[13.5px] font-semibold">
                  <Check className="w-4 h-4 mt-0.5 shrink-0" style={{ color: "var(--accent-l)" }} /> {p}
                </li>
              ))}
            </ul>
            <div className="max-w-xs mx-auto pt-1">{cta()}</div>
          </section>
        </Reveal>

        {/* FAQ */}
        <Reveal>
          <section className="space-y-3">
            <h2 className="text-xl font-black text-center">{t("join.faq.title")}</h2>
            {faqs.map((f, idx) => (
              <div key={f.q} style={card} className="overflow-hidden">
                <button onClick={() => setFaqOpen(faqOpen === idx ? null : idx)} className="w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left">
                  <span className="text-[13.5px] font-bold">{f.q}</span>
                  <ChevronDown className="w-4 h-4 shrink-0 transition-transform" style={{ color: "var(--accent-l)", transform: faqOpen === idx ? "rotate(180deg)" : "none" }} />
                </button>
                <div style={{ maxHeight: faqOpen === idx ? 160 : 0, transition: "max-height .35s ease", overflow: "hidden" }}>
                  <p className="px-4 pb-4 text-[13px] leading-relaxed" style={{ color: "var(--sub)" }}>{f.a}</p>
                </div>
              </div>
            ))}
          </section>
        </Reveal>

        {/* FINAL */}
        <Reveal>
          <section className="text-center space-y-4">
            <div className="inline-flex items-center gap-2 text-[12px] font-bold" style={{ color: "var(--sub)" }}>
              <ShieldCheck className="w-4 h-4" style={{ color: "var(--accent-l)" }} /> {t("join.final.trust")}
            </div>
            <h2 className="text-2xl font-black">{t("join.final.title")}</h2>
            <div className="max-w-sm mx-auto">{cta()}</div>
            <p className="text-[10.5px] leading-relaxed pt-2" style={{ color: "var(--muted)" }}>{t("join.final.disclaimer")}</p>
            <p className="text-[10.5px]" style={{ color: "var(--muted)" }}>
              {t("join.termsPrefix")}{" "}
              <a href="/terms" target="_blank" className="underline" style={{ color: "var(--sub)" }}>{t("join.termsOfUse")}</a>{" "}
              {t("join.and")}{" "}
              <a href="/privacy" target="_blank" className="underline" style={{ color: "var(--sub)" }}>{t("join.privacyPolicy")}</a>.
            </p>
          </section>
        </Reveal>
      </div>

      {/* sticky CTA */}
      <div className="fixed inset-x-0 bottom-0 z-40 px-4 pb-4 pt-8 pointer-events-none transition-all duration-300"
           style={{ opacity: stickyOn ? 1 : 0, transform: stickyOn ? "none" : "translateY(24px)", background: "linear-gradient(to top, var(--bg) 40%, transparent)" }}>
        <div className="max-w-sm mx-auto pointer-events-auto">{stickyOn && cta()}</div>
      </div>
    </div>
  );
}

export default function JoinPage() {
  return (
    <Suspense>
      <JoinContent />
    </Suspense>
  );
}
