// Nuvos Vault, Fase D.1 — shared UI primitives. Before this, every screen
// in this app (including /vault today) hand-rolled its own inline empty-
// state <p> text with no shared visual language — confirmed by audit, not
// assumed. This fills that real gap generically: any screen may import
// this, not just Vault.
//
// Genuinely empty ("no hay nada aquí todavía") is deliberately a DIFFERENT
// component from ErrorState (something went wrong) and UnavailableState
// (this source couldn't be checked right now) — the three must never look
// alike, so a user can tell at a glance which situation they're in. See
// those two files for the sibling states.
import type { ReactNode } from "react";
import { Inbox } from "lucide-react";

export function EmptyState({
  icon, title, description, action, className = "",
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  /** Optional single action, e.g. "Crear tu primera nota" — omitted
   * entirely means no call to action, same as a plain empty message. */
  action?: { label: string; onClick: () => void };
  className?: string;
}) {
  return (
    <div
      role="status"
      className={`rounded-2xl border p-8 flex flex-col items-center text-center gap-3 ${className}`}
      style={{ borderColor: "var(--border)", background: "var(--card)" }}
    >
      <div
        className="w-11 h-11 rounded-xl flex items-center justify-center"
        style={{ background: "var(--raised)" }}
      >
        {icon ?? <Inbox size={18} style={{ color: "var(--muted)" }} />}
      </div>
      <div>
        <p className="text-sm font-semibold" style={{ color: "var(--text)" }}>{title}</p>
        {description && (
          <p className="text-[13px] leading-relaxed mt-1" style={{ color: "var(--sub)" }}>{description}</p>
        )}
      </div>
      {action && (
        <button
          onClick={action.onClick}
          className="text-[13px] font-semibold px-3.5 py-1.5 rounded-lg mt-1"
          style={{ color: "var(--bg)", background: "var(--brand-green-l)" }}
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
