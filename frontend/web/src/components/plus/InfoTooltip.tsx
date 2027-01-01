"use client";

// Nuvos Plus — primer patrón de tooltip/info-icon de toda la app (no existía
// nada equivalente antes de esto, confirmado por la auditoría de Fase 1).
// Click-to-toggle (no solo hover) para que funcione igual con mouse y con
// teclado/touch — cierra al hacer click fuera o al presionar Escape.
//
// Posicionamiento (2027-01-01, fix): el tooltip usa `position: fixed` con
// coordenadas calculadas desde el `getBoundingClientRect` real del ícono,
// en vez de `position: absolute` con `bottom`/`left` fijos. Esto evita dos
// bugs reales: (1) el contenedor scrolleable de la página (`overflow-hidden`)
// recortaba el tooltip cuando se abría hacia arriba cerca del borde superior
// visible; (2) un tooltip anclado a `left: 0` se salía de la pantalla cuando
// el ícono estaba cerca del borde derecho (p. ej. el tile de Beta). Ahora se
// decide arriba/abajo según el espacio disponible y se recorta horizontalmente
// para no salirse del viewport.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Info } from "lucide-react";

const WIDTH = 240;
const MARGIN = 8;

export default function InfoTooltip({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: "above" | "below" } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const tooltipHeight = tooltipRef.current?.offsetHeight ?? 80;
    const spaceAbove = rect.top;
    const placement: "above" | "below" = spaceAbove > tooltipHeight + MARGIN * 2 ? "above" : "below";
    const top = placement === "above" ? rect.top - 6 : rect.bottom + 6;
    const left = Math.min(Math.max(rect.left, MARGIN), window.innerWidth - WIDTH - MARGIN);
    setCoords({ top, left, placement });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (
        wrapRef.current && !wrapRef.current.contains(e.target as Node) &&
        tooltipRef.current && !tooltipRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onScrollOrResize() {
      setOpen(false);
    }
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative inline-flex">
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
          ref={tooltipRef}
          role="tooltip"
          className="fixed z-50 px-3 py-2 rounded-lg text-[11px] leading-relaxed font-medium"
          style={{
            top: coords?.top,
            left: coords?.left ?? 0,
            transform: coords?.placement === "above" ? "translateY(-100%)" : undefined,
            width: WIDTH,
            visibility: coords ? "visible" : "hidden",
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
