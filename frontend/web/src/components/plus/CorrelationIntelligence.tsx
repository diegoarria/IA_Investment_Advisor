"use client";

// Nuvos Plus — "Correlation Intelligence" (2026-12-31, Diego: rediseño
// completo del apartado educativo de correlación — "quiero una experiencia
// de educación financiera interactiva, sofisticada... con calidad de
// producto fintech institucional premium", explícitamente NO otro tooltip/
// modal/tarjeta con párrafos).
//
// Overlay de página completa (nunca un modal convencional apilado encima
// de otro), 4 módulos navegables. Reutiliza la paleta "institucional"
// oscura que Nuvos Radar ya validó contra una imagen de referencia pixel
// por pixel (fondo #020c06, verde de marca #16A34A — ver
// frontend/mobile/src/components/subvaluadas/design/radarTheme.ts
// RADAR_DARK) en vez de inventar una paleta nueva para esta sola pantalla.
//
// Todos los números (escala de referencia, interpretación por par,
// impacto en el portafolio real) vienen del backend
// (correlation.py::build_reference_scale/build_correlation_insights) —
// este componente solo los presenta. El único dato generado en el cliente
// es la dispersión ilustrativa del Módulo 03, siempre rotulada como tal
// (Diego: "los datos... deben identificarse como ilustrativos").
import { useEffect, useMemo, useState } from "react";
import { X, ArrowRight } from "lucide-react";
import { RADAR_GREEN, RADAR_GREEN_LIGHT } from "@/components/subvaluadas/radarUi";
import type { PairInsight } from "./CorrelationPairPanel";
import CorrelationScatterModule from "./CorrelationScatterModule";

export type ReferenceScaleRow = {
  value: number;
  bucket: string;
  label: string;
  explanation: string;
  diversification_implication: string;
};

const CI = {
  bg: "#020c06",
  surface: "#0A2213",
  surface2: "#0D2817",
  border: "rgba(22,163,74,0.16)",
  borderStrong: "rgba(22,163,74,0.32)",
  text: "#F3F7F4",
  sub: "#9CB3A3",
  muted: "#5E7868",
  dim: "#3A4A40",
  down: "#F87171",
  accent: RADAR_GREEN,
  accentLight: RADAR_GREEN_LIGHT,
};

const MODULES = ["01 — La escala", "02 — Interpreta los números", "03 — Observa cómo se mueven", "04 — Tu portafolio"];

function colorForValue(v: number): string {
  if (v > 0) return CI.accent;
  if (v < 0) return CI.down;
  return CI.muted;
}

// ── Módulo 01 — La escala ───────────────────────────────────────────────

function ScaleModule({ scale }: { scale: ReferenceScaleRow[] }) {
  const [selected, setSelected] = useState<number>(scale[Math.floor(scale.length / 2)]?.value ?? 0);
  const row = scale.find((r) => r.value === selected) ?? scale[0];

  return (
    <div>
      <h3 className="text-[20px] font-black mb-1.5 tracking-tight" style={{ color: CI.text }}>
        Entiende cómo se relacionan tus inversiones
      </h3>
      <p className="text-[12.5px] leading-relaxed mb-6" style={{ color: CI.sub }}>
        La correlación mide, en una escala de -1.00 a +1.00, qué tan parecido se han movido dos activos. Toca cualquier punto para ver su interpretación.
      </p>

      <div className="relative h-3 rounded-full mb-3" style={{ background: `linear-gradient(90deg, ${CI.down}, ${CI.dim} 50%, ${CI.accent})` }}>
        {scale.map((r) => {
          const pct = ((r.value + 1) / 2) * 100;
          const isSelected = r.value === selected;
          return (
            <button
              key={r.value}
              type="button"
              onClick={() => setSelected(r.value)}
              aria-label={`Correlación ${r.value.toFixed(2)}`}
              className="absolute top-1/2 rounded-full transition-transform"
              style={{
                left: `${pct}%`,
                width: isSelected ? 18 : 12,
                height: isSelected ? 18 : 12,
                transform: "translate(-50%, -50%)",
                background: CI.bg,
                border: `2px solid ${isSelected ? CI.accentLight : "rgba(243,247,244,0.4)"}`,
              }}
            />
          );
        })}
      </div>
      <div className="flex justify-between mb-6">
        {scale.map((r) => (
          <span key={r.value} className="text-[10px] font-bold" style={{ color: r.value === selected ? CI.accentLight : CI.muted }}>
            {r.value > 0 ? "+" : ""}{r.value.toFixed(2)}
          </span>
        ))}
      </div>

      {row && (
        <div className="rounded-xl p-4" style={{ background: CI.surface, border: `1px solid ${CI.border}` }}>
          <p className="text-[13px] font-bold mb-1.5" style={{ color: colorForValue(row.value) }}>{row.label}</p>
          <p className="text-[12.5px] leading-relaxed mb-2" style={{ color: CI.sub }}>{row.explanation}</p>
          <p className="text-[11.5px] leading-relaxed" style={{ color: CI.dim }}>{row.diversification_implication}</p>
        </div>
      )}
    </div>
  );
}

// ── Módulo 02 — Interpreta los números ──────────────────────────────────

function InterpretModule({ scale }: { scale: ReferenceScaleRow[] }) {
  const [selected, setSelected] = useState<number>(scale[0]?.value ?? 0);
  const row = scale.find((r) => r.value === selected) ?? scale[0];

  return (
    <div>
      <h3 className="text-[20px] font-black mb-1.5 tracking-tight" style={{ color: CI.text }}>
        Interpreta los números
      </h3>
      <p className="text-[12.5px] leading-relaxed mb-5" style={{ color: CI.sub }}>
        Estos rangos son orientativos, no categorías estadísticas universales.
      </p>

      <div className="flex flex-wrap gap-2 mb-5">
        {scale.map((r) => (
          <button
            key={r.value}
            type="button"
            onClick={() => setSelected(r.value)}
            className="px-3 py-1.5 rounded-lg text-[12.5px] font-bold transition-colors"
            style={{
              background: r.value === selected ? colorForValue(r.value) : CI.surface,
              color: r.value === selected ? CI.bg : colorForValue(r.value),
              border: `1px solid ${r.value === selected ? colorForValue(r.value) : CI.border}`,
            }}
          >
            {r.value > 0 ? "+" : ""}{r.value.toFixed(2)}
          </button>
        ))}
      </div>

      {row && (
        <div className="rounded-xl p-4 space-y-3" style={{ background: CI.surface, border: `1px solid ${CI.border}` }}>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: CI.muted }}>Clasificación</p>
            <p className="text-[13px] font-bold" style={{ color: colorForValue(row.value) }}>{row.label}</p>
          </div>
          <div className="h-2 rounded-full overflow-hidden" style={{ background: CI.surface2 }}>
            <div
              className="h-full rounded-full"
              style={{ width: `${Math.abs(row.value) * 100}%`, marginLeft: row.value < 0 ? undefined : "50%", marginRight: row.value < 0 ? "50%" : undefined, background: colorForValue(row.value) }}
            />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: CI.muted }}>Descripción</p>
            <p className="text-[12.5px] leading-relaxed" style={{ color: CI.sub }}>{row.explanation}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wide mb-1" style={{ color: CI.muted }}>Implicación para la diversificación</p>
            <p className="text-[12.5px] leading-relaxed" style={{ color: CI.dim }}>{row.diversification_implication}</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Módulo 04 — Qué significa para tu portafolio ────────────────────────

function PortfolioModule({ pairs, initialPairKey, period }: { pairs: PairInsight[]; initialPairKey: string | null; period: { start: string; end: string } | null }) {
  const hasReal = pairs.length > 0;
  const [selectedKey, setSelectedKey] = useState<string | null>(initialPairKey ?? (pairs[0] ? `${pairs[0].a}-${pairs[0].b}` : null));
  useEffect(() => {
    if (initialPairKey) setSelectedKey(initialPairKey);
  }, [initialPairKey]);
  const selected = pairs.find((p) => `${p.a}-${p.b}` === selectedKey) ?? pairs[0] ?? null;

  return (
    <div>
      <h3 className="text-[20px] font-black mb-1.5 tracking-tight" style={{ color: CI.text }}>
        ¿Qué significa para tu portafolio?
      </h3>
      <p className="text-[12.5px] leading-relaxed mb-5" style={{ color: CI.sub }}>
        Una correlación alta no implica necesariamente pérdidas conjuntas, ni una baja garantiza protección — y correlación no es lo mismo que contribución al riesgo.
      </p>

      {hasReal && pairs.length > 1 && (
        <div className="flex flex-wrap gap-2 mb-4">
          {pairs.map((p) => {
            const key = `${p.a}-${p.b}`;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedKey(key)}
                className="px-2.5 py-1 rounded-lg text-[11.5px] font-bold"
                style={{
                  background: key === selectedKey ? CI.accent : CI.surface,
                  color: key === selectedKey ? CI.bg : CI.sub,
                  border: `1px solid ${key === selectedKey ? CI.accent : CI.border}`,
                }}
              >
                {p.a} ↔ {p.b}
              </button>
            );
          })}
        </div>
      )}

      {hasReal && selected ? (
        <div className="rounded-xl p-4 space-y-3" style={{ background: CI.surface, border: `1px solid ${CI.border}` }}>
          <p className="text-[13px] font-bold" style={{ color: CI.accentLight }}>
            {selected.a} ↔ {selected.b}: {selected.value !== null ? `${selected.value > 0 ? "+" : ""}${selected.value.toFixed(2)}` : "—"}
          </p>
          {period && (
            <p className="text-[11px]" style={{ color: CI.muted }}>Periodo analizado: {period.start} a {period.end} · {selected.n_months} meses en común.</p>
          )}
          <p className="text-[12.5px] leading-relaxed" style={{ color: CI.sub }}>{selected.observation}</p>
          {selected.portfolio_impact ? (
            <p className="text-[12.5px] leading-relaxed font-semibold" style={{ color: CI.accentLight }}>{selected.portfolio_impact}</p>
          ) : (
            <p className="text-[11.5px] leading-relaxed" style={{ color: CI.dim }}>
              No hay suficientes datos de ponderación para contextualizar este par en tu portafolio.
            </p>
          )}
        </div>
      ) : (
        <div className="rounded-xl p-4 space-y-2" style={{ background: CI.surface, border: `1px solid ${CI.border}` }}>
          <p className="text-[10px] font-bold uppercase tracking-wide" style={{ color: CI.muted }}>Ejemplo ilustrativo (no es tu portafolio real)</p>
          <p className="text-[13px] font-bold" style={{ color: CI.accentLight }}>ACTIVO A ↔ ACTIVO B: +0.80</p>
          <p className="text-[12.5px] leading-relaxed" style={{ color: CI.sub }}>
            ACTIVO A representa 20% de un portafolio y ACTIVO B representa 35% (juntos, 55%). Con una correlación de +0.80, parte de esa exposición podría comportarse de manera similar durante determinados periodos — sin que esto implique necesariamente una pérdida conjunta.
          </p>
          <p className="text-[11px] leading-relaxed" style={{ color: CI.dim }}>
            Agrega al menos 2 posiciones verificables a tu portafolio para ver este análisis con tus propios datos.
          </p>
        </div>
      )}
    </div>
  );
}

// ── Componente principal ────────────────────────────────────────────────

export default function CorrelationIntelligence({
  open, onClose, referenceScale, pairs, period, initialModule = 0, initialPairKey = null,
}: {
  open: boolean;
  onClose: () => void;
  referenceScale: ReferenceScaleRow[];
  pairs: PairInsight[];
  period: { start: string; end: string } | null;
  initialModule?: number;
  initialPairKey?: string | null;
}) {
  const [active, setActive] = useState(initialModule);

  useEffect(() => {
    if (open) setActive(initialModule);
  }, [open, initialModule]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [open, onClose]);

  const orderedScale = useMemo(() => [...referenceScale].sort((a, b) => b.value - a.value), [referenceScale]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Correlation Intelligence">
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.6)", backdropFilter: "blur(2px)" }} onClick={onClose} />
      <div
        className="relative h-full w-full sm:max-w-2xl overflow-y-auto scrollbar-thin"
        style={{ background: CI.bg, borderLeft: `1px solid ${CI.borderStrong}`, animation: "ci-slide-in 200ms ease-out" }}
      >
        <style>{`@keyframes ci-slide-in { from { transform: translateX(24px); opacity: 0; } to { transform: translateX(0); opacity: 1; } }`}</style>
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-4" style={{ background: CI.bg, borderBottom: `1px solid ${CI.border}` }}>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.15em]" style={{ color: CI.accentLight }}>Nuvos Plus</p>
            <p className="text-[15px] font-black" style={{ color: CI.text }}>Correlation Intelligence</p>
          </div>
          <button onClick={onClose} aria-label="Cerrar" style={{ color: CI.muted }}>
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex overflow-x-auto px-5 pt-3 gap-1" style={{ borderBottom: `1px solid ${CI.border}` }}>
          {MODULES.map((m, i) => (
            <button
              key={m}
              type="button"
              onClick={() => setActive(i)}
              className="shrink-0 px-3 py-2 text-[11px] font-bold uppercase tracking-wide transition-colors"
              style={{
                color: active === i ? CI.accentLight : CI.muted,
                borderBottom: active === i ? `2px solid ${CI.accent}` : "2px solid transparent",
              }}
            >
              {m}
            </button>
          ))}
        </div>

        <div className="px-5 py-6">
          {active === 0 && <ScaleModule scale={orderedScale} />}
          {active === 1 && <InterpretModule scale={orderedScale} />}
          {active === 2 && <CorrelationScatterModule colors={CI} />}
          {active === 3 && <PortfolioModule pairs={pairs} initialPairKey={initialPairKey} period={period} />}

          {active < 3 && (
            <button
              type="button"
              onClick={() => setActive((a) => a + 1)}
              className="mt-6 flex items-center gap-1.5 text-[12px] font-bold"
              style={{ color: CI.accentLight }}
            >
              Siguiente módulo <ArrowRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
