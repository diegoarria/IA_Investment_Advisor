"use client";

// JourneyNav — Diego, 2026-11-15 ("INTEGRACIÓN DEFINITIVA DEL RECORRIDO"):
// shared navigation for the 7-phase guided journey (Entender el negocio →
// Entender las finanzas → Conocer a quienes dirigen → Entender la
// industria → Entender la valuación → Riesgos a vigilar → Mi tesis),
// built incrementally today as 7 separate files. This component does NOT
// touch any phase's educational content — it only replaces each phase's
// hand-rolled "Fase X de 7" tag with the same text turned into a compact
// jump-to-any-phase menu, and adds a bottom Anterior/Siguiente bar. The
// existing "← [previous phase]" top link stays exactly as each file
// already has it (untouched, not part of this component) so no phase's
// already-approved header layout shifts.
//
// Explicitly NOT a 7-tab horizontal strip (Diego vetoed that for mobile) —
// one compact dropdown instead.

import { useState } from "react";
import { ChevronDown, Compass } from "lucide-react";
import { GOLD, GOLD_LIGHT } from "@/components/subvaluadas/radarUi";

export const JOURNEY_PHASES = [
  { n: 1, slug: "entender-negocio", label: "Entender el negocio" },
  { n: 2, slug: "entender-finanzas", label: "Entender las finanzas" },
  { n: 3, slug: "conocer-liderazgo", label: "Conocer a quienes dirigen" },
  { n: 4, slug: "entender-industria", label: "Entender la industria" },
  { n: 5, slug: "entender-valuacion", label: "Entender la valuación" },
  { n: 6, slug: "riesgos-a-vigilar", label: "Riesgos a vigilar" },
  { n: 7, slug: "construir-tesis", label: "Mi tesis" },
] as const;

const DEFAULT_BASE_PATH = "/subvaluadas/resumen-preview";

function journeyHref(ticker: string, slug: string, basePath: string): string {
  return `${basePath}/${ticker}/${slug}`;
}

/** Drop-in replacement for the plain "Fase X de 7 · El recorrido completo"
 * <p> every phase already renders — same text/behavior at rest, but now a
 * button that opens a compact list of all 7 phases to jump to directly.
 * `basePath` defaults to the dev-only preview route (unchanged behavior
 * for every existing caller); production wrapper pages pass their own
 * real route prefix instead (e.g. "/subvaluadas/radar").
 *
 * Diego, 2026-12-04 ("aplica el mismo diseño" — the glass/gradient/glow
 * language TabNav just got): this trigger and its dropdown get the same
 * depth treatment (card->raised gradient, --border-s, --shadow-lg) as
 * TabNav, in gold (GOLD/GOLD_LIGHT, already this journey's own accent —
 * distinct from TabNav's green on purpose, so this reads as the
 * secondary "jump anywhere" control, not a second primary nav) instead
 * of green — same visual family, different accent so the two controls
 * stay visually distinguishable at a glance. Same 7 phases/labels/hrefs,
 * purely a visual pass. */
export function PhaseJumpMenu({ ticker, phase, basePath = DEFAULT_BASE_PATH }: { ticker: string; phase: number; basePath?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="text-[12px] font-black uppercase tracking-wide flex items-center gap-1.5 pl-2.5 pr-2 py-1.5 rounded-full transition-all duration-200"
        style={{
          color: GOLD_LIGHT,
          background: "linear-gradient(180deg, rgba(212,162,76,0.1), rgba(212,162,76,0.04))",
          border: "1px solid rgba(212,162,76,0.3)",
          boxShadow: open ? "0 0 0 3px rgba(212,162,76,0.12)" : undefined,
        }}
      >
        <Compass className="w-3.5 h-3.5" strokeWidth={2.25} />
        Fase {phase} de 7 · El recorrido completo
        <ChevronDown className="w-3 h-3 transition-transform duration-200" style={{ transform: open ? "rotate(180deg)" : undefined }} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div
            className="absolute right-0 top-9 z-20 rounded-2xl p-1.5 w-[270px] max-w-[80vw]"
            style={{
              background: "linear-gradient(180deg, var(--card) 0%, var(--raised) 100%)",
              border: "1px solid var(--border-s)",
              boxShadow: "var(--shadow-lg), inset 0 1px 0 rgba(255,255,255,0.025)",
            }}
          >
            <a
              href={`${basePath}/${ticker}`}
              className="block rounded-xl px-3 py-2.5 text-[12.5px] font-bold text-left mb-1 transition-colors duration-150 hover:bg-[color:var(--border)]"
              style={{ color: "var(--sub)", borderBottom: "1px solid var(--border)" }}
            >
              ← Resumen
            </a>
            {JOURNEY_PHASES.map((p) => {
              const isActive = p.n === phase;
              return (
                <a
                  key={p.slug}
                  href={journeyHref(ticker, p.slug, basePath)}
                  className={
                    "block rounded-xl px-3 py-2.5 text-[12.5px] font-bold text-left transition-all duration-150 " +
                    (isActive ? "" : "hover:bg-[color:var(--border)]")
                  }
                  style={isActive
                    ? {
                        color: "#241a06",
                        background: `linear-gradient(135deg, ${GOLD_LIGHT} 0%, ${GOLD} 100%)`,
                        boxShadow: "0 2px 12px -2px rgba(212,162,76,0.4), inset 0 1px 0 rgba(255,255,255,0.3)",
                      }
                    : { color: "var(--text)" }}
                >
                  Fase {p.n} · {p.label}
                </a>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/** Anterior/Siguiente bar — appended at the bottom of each phase, below
 * whatever closing note that phase already has. Purely additive. */
export function JourneyBottomNav({ ticker, phase, basePath = DEFAULT_BASE_PATH }: { ticker: string; phase: number; basePath?: string }) {
  const prev = JOURNEY_PHASES.find((p) => p.n === phase - 1);
  const next = JOURNEY_PHASES.find((p) => p.n === phase + 1);
  return (
    <div className="mt-5 pt-4 flex items-center justify-between gap-3 flex-wrap" style={{ borderTop: "1px solid var(--border)" }}>
      {prev ? (
        <a
          href={journeyHref(ticker, prev.slug, basePath)}
          className="rounded-full px-3.5 py-2 text-[13.5px] font-bold"
          style={{ color: "var(--sub)", background: "var(--raised)", border: "1px solid var(--border)" }}
        >
          ← Fase {prev.n}: {prev.label}
        </a>
      ) : (
        <a
          href={`${basePath}/${ticker}`}
          className="rounded-full px-3.5 py-2 text-[13.5px] font-bold"
          style={{ color: "var(--sub)", background: "var(--raised)", border: "1px solid var(--border)" }}
        >
          ← Volver a Resumen
        </a>
      )}
      {next ? (
        <a
          href={journeyHref(ticker, next.slug, basePath)}
          className="rounded-full px-3.5 py-2 text-[13.5px] font-bold"
          style={{ color: GOLD, background: "rgba(212,162,76,0.12)", border: "1px solid rgba(212,162,76,0.4)" }}
        >
          Siguiente: Fase {next.n} {next.label} →
        </a>
      ) : (
        <span className="rounded-full px-3.5 py-2 text-[13px] font-bold" style={{ color: "var(--sub)", background: "var(--raised)" }}>
          Has llegado al final del recorrido guiado.
        </span>
      )}
    </div>
  );
}
