// Nuvos Vault, Fase D.1 — third of three deliberately distinct status
// components (see EmptyState.tsx and ErrorState.tsx). This one exists
// specifically for the Vault Overview contract (backend/app/services/
// vault_overview_service.py): each section comes back as either
// `{items: [...], available: true}` (possibly an empty list — genuinely
// nothing there yet, use EmptyState) or `{items: null, available: false}`
// (that one source couldn't be queried right now, while its SIBLING
// sections on the same page may have succeeded fine).
//
// Deliberately quieter/less alarming than ErrorState — a single failed
// Overview card is not "something is broken," it's "this one thing
// couldn't be checked, the rest of the page is still useful" — and it
// must never be presented identically to an empty section (that
// conflation is exactly the Fase C.1 bug this whole contract exists to
// prevent on the backend; the frontend must not reintroduce it by
// rendering both the same way).
import { CloudOff } from "lucide-react";

export function UnavailableState({
  description = "No se pudo consultar esta información en este momento.",
  className = "",
}: {
  description?: string;
  className?: string;
}) {
  return (
    <div
      role="status"
      className={`rounded-xl border border-dashed p-4 flex items-center gap-2.5 ${className}`}
      style={{ borderColor: "var(--border-s)" }}
    >
      <CloudOff size={15} style={{ color: "var(--muted)" }} />
      <p className="text-[13px]" style={{ color: "var(--sub)" }}>{description}</p>
    </div>
  );
}
