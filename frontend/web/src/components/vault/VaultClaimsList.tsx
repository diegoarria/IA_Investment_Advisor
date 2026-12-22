// Nuvos Vault — Fase D.4. Shared renderer for a VaultEvidenceClaim[] list
// (strengths/critical_variables/key_risks/invalidation_events) — the same
// shape on both a personal VaultUserThesis and the global
// VaultNuvosThesisDraft. Kept generic and reused by Research's "Mi tesis"
// and "Análisis de Nuvos" blocks instead of duplicating this per section.
// Renders only fields the backend actually sends (text, confidence,
// optional source/source_date) — `kind` is read but not displayed as
// separate UI copy since EvidenceTaggedClaim's "fact"/"inference"/
// "ai_opinion" values have no established UI vocabulary anywhere else in
// this codebase (confirmed by grep — journal/page.tsx only flattens
// claims to plain text for editing, never renders kind/confidence/source
// distinctly), so no new one is invented here beyond a confidence color.
import type { VaultEvidenceClaim } from "@/lib/api";

const CONFIDENCE_COLOR: Record<string, string> = {
  high: "#22c55e",
  medium: "#eab308",
  low: "var(--muted)",
};

export default function VaultClaimsList({ claims }: { claims: VaultEvidenceClaim[] }) {
  if (claims.length === 0) return null;
  return (
    <ul className="space-y-1.5">
      {claims.map((claim, i) => (
        <li key={i} className="flex items-start gap-2">
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0 mt-[6px]"
            style={{ background: CONFIDENCE_COLOR[claim.confidence] ?? "var(--muted)" }}
          />
          <p className="text-[12.5px] leading-relaxed" style={{ color: "var(--sub)" }}>
            {claim.text}
            {claim.source && (
              <span style={{ color: "var(--muted)" }}>
                {" "}— {claim.source}{claim.source_date ? ` (${claim.source_date})` : ""}
              </span>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}
