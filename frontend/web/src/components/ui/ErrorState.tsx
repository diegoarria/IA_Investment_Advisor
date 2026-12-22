// Nuvos Vault, Fase D.1 — see EmptyState.tsx's docstring for why this is
// a deliberately separate component rather than one with an `isError`
// flag: a genuine failure must look visually distinct from "nothing here
// yet" at a glance, and from UnavailableState's softer "couldn't check
// this part right now" (see that file).
//
// This is for a WHOLE SCREEN/SECTION's own fetch failing — not for a
// single Overview sub-section that failed while its siblings succeeded
// (that's UnavailableState, used inline per-section instead of replacing
// the whole page).
import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

export function ErrorState({
  icon, title = "Algo salió mal", description, onRetry, className = "",
}: {
  icon?: ReactNode;
  title?: string;
  description?: string;
  /** Omitted entirely means no retry affordance is shown — some errors
   * (e.g. a 400 from a malformed request) aren't meaningfully retryable. */
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      aria-live="assertive"
      className={`rounded-2xl border p-8 flex flex-col items-center text-center gap-3 ${className}`}
      style={{ borderColor: "rgba(244,63,94,0.3)", background: "rgba(244,63,94,0.06)" }}
    >
      <div
        className="w-11 h-11 rounded-xl flex items-center justify-center"
        style={{ background: "rgba(244,63,94,0.12)" }}
      >
        {icon ?? <AlertTriangle size={18} style={{ color: "var(--down)" }} />}
      </div>
      <div>
        <p className="text-sm font-semibold" style={{ color: "var(--text)" }}>{title}</p>
        {description && (
          <p className="text-[13px] leading-relaxed mt-1" style={{ color: "var(--sub)" }}>{description}</p>
        )}
      </div>
      {onRetry && (
        <button
          onClick={onRetry}
          className="text-[13px] font-semibold px-3.5 py-1.5 rounded-lg mt-1 border"
          style={{ color: "var(--text)", borderColor: "var(--border-s)" }}
        >
          Reintentar
        </button>
      )}
    </div>
  );
}
