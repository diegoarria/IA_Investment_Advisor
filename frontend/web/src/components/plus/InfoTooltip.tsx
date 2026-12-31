"use client";

// Nuvos Plus — primer patrón de tooltip/info-icon de toda la app (no existía
// nada equivalente antes de esto, confirmado por la auditoría de Fase 1).
// Click-to-toggle (no solo hover) para que funcione igual con mouse y con
// teclado/touch — cierra al hacer click fuera o al presionar Escape.
import { useEffect, useRef, useState } from "react";
import { Info } from "lucide-react";

export default function InfoTooltip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative inline-flex">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Más información"
        aria-expanded={open}
        className="inline-flex items-center justify-center rounded-full"
        style={{ width: 15, height: 15, color: "var(--muted)" }}
      >
        <Info className="w-3 h-3" />
      </button>
      {open && (
        <div
          role="tooltip"
          className="absolute z-20 px-3 py-2 rounded-lg text-[11px] leading-relaxed font-medium"
          style={{
            bottom: "calc(100% + 6px)", left: 0, width: 220,
            background: "var(--card)", border: "1px solid var(--border-s)", color: "var(--text)",
            boxShadow: "var(--shadow-md)",
          }}
        >
          {text}
        </div>
      )}
    </div>
  );
}
