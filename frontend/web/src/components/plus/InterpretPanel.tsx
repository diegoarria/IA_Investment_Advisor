"use client";

// Nuvos Plus — "¿Cómo interpretar este análisis?": panel educativo pequeño
// y colapsado por defecto, con contenido ESPECÍFICO de cada pantalla (no un
// párrafo genérico repetido). No existía ningún patrón equivalente en la
// app antes de esto (confirmado por la auditoría de Fase 1) — se comparte
// entre Strategy Lab y Portfolio X-Ray en vez de construir dos distintos.
import { useState } from "react";
import { ChevronDown, HelpCircle } from "lucide-react";

export default function InterpretPanel({ title, children, tint = "var(--accent)" }: { title: string; children: React.ReactNode; tint?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-4 rounded-xl overflow-hidden" style={{ border: "1px solid var(--border)", background: "var(--card)" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5"
      >
        <span className="flex items-center gap-2 text-[12px] font-bold" style={{ color: "var(--text)" }}>
          <HelpCircle className="w-3.5 h-3.5 shrink-0" style={{ color: tint }} />
          {title}
        </span>
        <ChevronDown className="w-3.5 h-3.5 shrink-0 transition-transform" style={{ color: "var(--muted)", transform: open ? "rotate(180deg)" : "none" }} />
      </button>
      {open && (
        <div className="px-3.5 pb-3.5 text-[11.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
          {children}
        </div>
      )}
    </div>
  );
}
