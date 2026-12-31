// Nuvos Plus — visible "esto es demostrativo" marker. Every screen built in
// Fase 4 (prototipo navegable) must carry one somewhere a user will actually
// see it before reading a number — Diego: "no fabricar resultados
// financieros", this is the UI-level guard for that rule while there is no
// real calculation behind a section yet.
export default function DemoBadge({ text = "Datos de demostración" }: { text?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wide"
      style={{ background: "rgba(250,204,21,0.12)", color: "#facc15", border: "1px solid rgba(250,204,21,0.35)" }}
    >
      {text}
    </span>
  );
}
