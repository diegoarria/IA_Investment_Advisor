"use client";

// Shared interactive product demos — originally built for /join (the
// referral landing), reused as-is (not re-implemented) by the public
// marketing landing's "Ecosistema" section. Same i18n keys (`join.demo.*`)
// so there is exactly one copy of this demo content, not two diverging
// ones. All three render real-feeling UI with fixed, clearly-labeled
// example data — never a live backend call — so a visitor never mistakes
// a demo number for their own real data.

import { useEffect, useRef, useState } from "react";
import { Brain, Bell, RotateCcw, PieChart, GraduationCap, CheckCircle2 } from "lucide-react";
import StockAvatar from "@/components/StockAvatar";

/** Fades/slides a block in the first time it scrolls into view. */
export function Reveal({ children, delay = 0 }: { children: React.ReactNode; delay?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") { setShown(true); return; }
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} style={{
      opacity: shown ? 1 : 0, transform: shown ? "none" : "translateY(18px)",
      transition: `opacity .6s ease ${delay}ms, transform .6s ease ${delay}ms`,
    }}>{children}</div>
  );
}

// ─── demo 1: Arthur types his answer ────────────────────────────────────────

export function ArthurDemo({ question, reply, replayLabel }: { question: string; reply: string; replayLabel: string }) {
  const [n, setN] = useState(0);
  const [run, setRun] = useState(0);
  useEffect(() => {
    setN(0);
    const id = setInterval(() => setN((v) => (v >= reply.length ? v : v + 2)), 22);
    return () => clearInterval(id);
  }, [reply, run]);
  const done = n >= reply.length;
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-[13px] font-semibold"
             style={{ background: "var(--grad-green)", color: "#03130b" }}>{question}</div>
      </div>
      <div className="flex gap-2.5 items-start">
        <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(167,139,250,0.16)" }}>
          <Brain className="w-4 h-4" style={{ color: "#a78bfa" }} />
        </div>
        <div className="rounded-2xl rounded-tl-md px-4 py-3 text-[13px] leading-relaxed whitespace-pre-line min-h-[120px]"
             style={{ background: "var(--card-2)", border: "1px solid var(--border)", color: "var(--text)" }}>
          {reply.slice(0, n)}{!done && <span className="jn-caret" />}
        </div>
      </div>
      {done && (
        <button onClick={() => setRun((r) => r + 1)} className="mx-auto flex items-center gap-1.5 text-[11px] font-bold" style={{ color: "var(--accent-l)" }}>
          <RotateCcw className="w-3 h-3" /> {replayLabel}
        </button>
      )}
    </div>
  );
}

// ─── demo 2: fair value, three scenarios ────────────────────────────────────

export function FairValueDemo({ t }: { t: (k: string) => string }) {
  const PRICE = 100;
  const scenarios = [
    { key: "conservative", value: 84, color: "#f59e0b" },
    { key: "base", value: 108, color: "#00e887" },
    { key: "optimistic", value: 131, color: "#60a5fa" },
  ] as const;
  const [i, setI] = useState(1);
  const s = scenarios[i];
  const pos = (v: number) => `${Math.min(96, Math.max(4, ((v - 60) / (150 - 60)) * 100))}%`;
  const diff = Math.round(((s.value - PRICE) / PRICE) * 100);
  return (
    <div className="space-y-4">
      <div className="flex gap-2">
        {scenarios.map((sc, idx) => (
          <button key={sc.key} onClick={() => setI(idx)}
                  className="flex-1 py-2 rounded-xl text-[12px] font-black transition-all"
                  style={{
                    background: idx === i ? sc.color + "26" : "var(--card-2)",
                    border: `1px solid ${idx === i ? sc.color : "var(--border)"}`,
                    color: idx === i ? sc.color : "var(--sub)",
                  }}>
            {t(`join.demo.fair.${sc.key}`)}
          </button>
        ))}
      </div>
      <div className="relative h-16 mt-2">
        <div className="absolute left-0 right-0 top-8 h-2 rounded-full" style={{ background: "var(--border)" }} />
        <div className="absolute top-8 h-2 rounded-full transition-all duration-500"
             style={{ left: pos(Math.min(PRICE, s.value)), width: `calc(${pos(Math.max(PRICE, s.value))} - ${pos(Math.min(PRICE, s.value))})`, background: s.color, opacity: 0.55 }} />
        <div className="absolute top-3 -translate-x-1/2 text-center" style={{ left: pos(PRICE) }}>
          <div className="text-[10px] font-bold" style={{ color: "var(--sub)" }}>{t("join.demo.fair.price")}</div>
          <div className="w-3 h-3 rounded-full mx-auto mt-4 border-2" style={{ background: "var(--bg)", borderColor: "var(--text)" }} />
        </div>
        <div className="absolute -translate-x-1/2 transition-all duration-500" style={{ left: pos(s.value), top: 44 }}>
          <div className="w-3.5 h-3.5 rounded-full mx-auto -mb-0.5" style={{ background: s.color, boxShadow: `0 0 12px ${s.color}` }} />
          <div className="text-[10px] font-black whitespace-nowrap mt-2.5" style={{ color: s.color }}>{t("join.demo.fair.fairValue")}</div>
        </div>
      </div>
      <div className="rounded-xl px-4 py-3 text-center" style={{ background: s.color + "14", border: `1px solid ${s.color}44` }}>
        <span className="text-2xl font-black transition-colors" style={{ color: s.color }}>{diff >= 0 ? "+" : ""}{diff}%</span>
        <span className="text-[12px] ml-2" style={{ color: "var(--sub)" }}>{t("join.demo.fair.vsPrice")}</span>
      </div>
      <p className="text-[11px] text-center leading-relaxed" style={{ color: "var(--muted)" }}>{t("join.demo.fair.note")}</p>
    </div>
  );
}

// ─── demo 3: watchlist alerts ────────────────────────────────────────────────

export function WatchlistDemo({ t }: { t: (k: string, o?: Record<string, unknown>) => string }) {
  const rows = [
    { ticker: "AAPL", name: t("join.demo.watch.a"), pct: 2.4, spark: "M0 22 L14 18 L28 20 L42 12 L56 14 L70 6 L84 8" },
    { ticker: "TSLA", name: t("join.demo.watch.b"), pct: -1.1, spark: "M0 8 L14 10 L28 6 L42 14 L56 12 L70 18 L84 20" },
    { ticker: "KO", name: t("join.demo.watch.c"), pct: 0.6, spark: "M0 16 L14 18 L28 12 L42 14 L56 10 L70 12 L84 9" },
  ];
  const [tick, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick((v) => v + 1), 3200); return () => clearInterval(id); }, []);
  const hot = tick % rows.length;
  return (
    <div className="space-y-2.5">
      {rows.map((r, idx) => {
        const up = r.pct >= 0; const col = up ? "#00e887" : "#f43f5e";
        return (
          <div key={r.name} className="flex items-center gap-3 rounded-xl px-3.5 py-3 transition-all duration-500"
               style={{ background: "var(--card-2)", border: `1px solid ${idx === hot ? col + "88" : "var(--border)"}`, transform: idx === hot ? "scale(1.015)" : "none" }}>
            <StockAvatar ticker={r.ticker} size="md" />
            <div className="flex-1 text-[13px] font-bold" style={{ color: "var(--text)" }}>{r.name}</div>
            <svg width="84" height="28" viewBox="0 0 84 28" className="shrink-0"><path d={r.spark} fill="none" stroke={col} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
            <div className="w-14 text-right text-[13px] font-black" style={{ color: col }}>{up ? "+" : ""}{r.pct}%</div>
          </div>
        );
      })}
      <p className="text-[11px] text-center" style={{ color: "var(--muted)" }}>{t("join.demo.watch.note")}</p>
      <div key={hot} className="jn-toast flex items-center gap-2.5 rounded-xl px-3.5 py-2.5 mt-1"
           style={{ background: "rgba(0,232,135,0.08)", border: "1px solid rgba(0,232,135,0.3)" }}>
        <Bell className="w-4 h-4 shrink-0" style={{ color: "var(--accent-l)" }} />
        <span className="text-[12px] font-semibold" style={{ color: "var(--text)" }}>
          {t("join.demo.watch.alert", { name: rows[hot].name, pct: Math.abs(rows[hot].pct), dir: rows[hot].pct >= 0 ? t("join.demo.watch.up") : t("join.demo.watch.down") })}
        </span>
      </div>
    </div>
  );
}

// ─── demo 4: Portfolio X-Ray — concentration + correlation ─────────────────
// Built for the 8-step onboarding redesign (2027-01), step 05 ("Un vistazo
// rápido a Nuvos") — Diego's mapping: Portafolio → "demostración de
// Portfolio X-Ray". Same posture as the three demos above: real-feeling UI,
// fixed example data, explicitly labeled as illustrative (onboarding8.demo.*
// i18n keys), never a live call.

export function PortfolioXRayDemo({ t }: { t: (k: string) => string }) {
  const rows = [
    { ticker: "AAPL", pct: 34, color: "#00e887" },
    { ticker: "MSFT", pct: 22, color: "#60a5fa" },
    { ticker: "NVDA", pct: 18, color: "#a78bfa" },
    { ticker: "GOOGL", pct: 14, color: "#f59e0b" },
    { ticker: "Otros", pct: 12, color: "var(--border)" },
  ];
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <PieChart className="w-4 h-4" style={{ color: "var(--accent-l)" }} />
        <span className="text-[12px] font-bold" style={{ color: "var(--text)" }}>{t("onboarding8.demo.xray.title")}</span>
      </div>
      <div className="flex h-3 rounded-full overflow-hidden" style={{ background: "var(--border)" }}>
        {rows.map((r) => <div key={r.ticker} style={{ width: `${r.pct}%`, background: r.color }} />)}
      </div>
      <div className="space-y-2">
        {rows.map((r) => (
          <div key={r.ticker} className="flex items-center gap-2.5 text-[12px]">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: r.color }} />
            <span className="flex-1 font-semibold" style={{ color: "var(--text)" }}>{r.ticker}</span>
            <span className="font-black" style={{ color: "var(--sub)" }}>{r.pct}%</span>
          </div>
        ))}
      </div>
      <div className="rounded-xl px-4 py-3" style={{ background: "rgba(245,158,11,0.08)", border: "1px solid rgba(245,158,11,0.25)" }}>
        <p className="text-[12px] leading-relaxed" style={{ color: "#f59e0b" }}>{t("onboarding8.demo.xray.insight")}</p>
      </div>
      <p className="text-[11px] text-center" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.xray.note")}</p>
    </div>
  );
}

// ─── demo 5: ETF look-through — what you actually own ───────────────────────
// Diego's mapping: ETF → "componentes existentes de análisis de ETFs". A
// live EtfCard/ownership screen needs a real ticker + backend call (not
// appropriate pre-onboarding); this mirrors that product's real visual
// language (look-through holdings, overlap) with fixed example data
// instead, same as every other demo here.

export function EtfLookThroughDemo({ t }: { t: (k: string) => string }) {
  const holdings = [
    { ticker: "AAPL", pct: 7.1 },
    { ticker: "MSFT", pct: 6.4 },
    { ticker: "NVDA", pct: 5.8 },
    { ticker: "AMZN", pct: 3.9 },
  ];
  return (
    <div className="space-y-4">
      <div className="rounded-xl px-4 py-3 text-center" style={{ background: "var(--card-2)", border: "1px solid var(--border)" }}>
        <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.etf.fundLabel")}</span>
        <div className="text-lg font-black mt-0.5" style={{ color: "var(--text)" }}>SPY · S&P 500</div>
      </div>
      <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.etf.topHoldings")}</p>
      <div className="space-y-2">
        {holdings.map((h) => (
          <div key={h.ticker} className="flex items-center gap-3">
            <StockAvatar ticker={h.ticker} size="sm" />
            <span className="flex-1 text-[13px] font-semibold" style={{ color: "var(--text)" }}>{h.ticker}</span>
            <div className="w-24 h-1.5 rounded-full overflow-hidden" style={{ background: "var(--border)" }}>
              <div className="h-full rounded-full" style={{ width: `${(h.pct / 7.1) * 100}%`, background: "var(--accent)" }} />
            </div>
            <span className="w-10 text-right text-[12px] font-black" style={{ color: "var(--sub)" }}>{h.pct}%</span>
          </div>
        ))}
      </div>
      <div className="rounded-xl px-4 py-3" style={{ background: "rgba(96,165,250,0.08)", border: "1px solid rgba(96,165,250,0.25)" }}>
        <p className="text-[12px] leading-relaxed" style={{ color: "#60a5fa" }}>{t("onboarding8.demo.etf.insight")}</p>
      </div>
      <p className="text-[11px] text-center" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.etf.note")}</p>
    </div>
  );
}

// ─── demo 6: Academy — a bite-sized lesson ──────────────────────────────────

export function AcademyDemo({ t }: { t: (k: string) => string }) {
  const lessons = [
    { done: true, label: t("onboarding8.demo.academy.lesson1") },
    { done: true, label: t("onboarding8.demo.academy.lesson2") },
    { done: false, label: t("onboarding8.demo.academy.lesson3") },
  ];
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <GraduationCap className="w-4 h-4" style={{ color: "var(--accent-l)" }} />
        <span className="text-[12px] font-bold" style={{ color: "var(--text)" }}>{t("onboarding8.demo.academy.title")}</span>
      </div>
      <div className="space-y-2">
        {lessons.map((l, i) => (
          <div key={i} className="flex items-center gap-3 rounded-xl px-3.5 py-3" style={{ background: "var(--card-2)", border: "1px solid var(--border)" }}>
            <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: l.done ? "var(--accent-l)" : "var(--border)" }} />
            <span className="flex-1 text-[13px] font-semibold" style={{ color: l.done ? "var(--text)" : "var(--muted)" }}>{l.label}</span>
          </div>
        ))}
      </div>
      <div className="h-2 rounded-full overflow-hidden" style={{ background: "var(--border)" }}>
        <div className="h-full rounded-full" style={{ width: "66%", background: "var(--grad-green)" }} />
      </div>
      <p className="text-[11px] text-center" style={{ color: "var(--muted)" }}>{t("onboarding8.demo.academy.note")}</p>
    </div>
  );
}
