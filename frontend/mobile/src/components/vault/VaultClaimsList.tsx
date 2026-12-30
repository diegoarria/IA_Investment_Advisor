// Nuvos Vault — Mobile parity build (2026-12-29), Research phase.
// RN port of Web's VaultClaimsList.tsx: shared renderer for a
// VaultEvidenceClaim[] list (strengths/critical_variables/key_risks/
// invalidation_events) — the same shape on both a personal
// VaultUserThesis and the global VaultNuvosThesisDraft. Renders only
// fields the backend actually sends (text, confidence, optional
// source/source_date) — `kind` is read but not displayed as separate
// UI copy, same as Web (no established UI vocabulary for fact/
// inference/ai_opinion anywhere else in this codebase).
import React from "react";
import { Text, View } from "react-native";
import type { VaultEvidenceClaim } from "../../lib/api";

const CONFIDENCE_COLOR: Record<string, string> = {
  high: "#22c55e",
  medium: "#eab308",
  low: "#9CA3AF",
};

export default function VaultClaimsList({
  claims, textColor, sourceColor,
}: { claims: VaultEvidenceClaim[]; textColor: string; sourceColor: string }) {
  if (claims.length === 0) return null;
  return (
    <View style={{ gap: 6 }}>
      {claims.map((claim, i) => (
        <View key={i} style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
          <View
            style={{
              width: 6, height: 6, borderRadius: 3, marginTop: 6, flexShrink: 0,
              backgroundColor: CONFIDENCE_COLOR[claim.confidence] ?? "#9CA3AF",
            }}
          />
          <Text style={{ fontSize: 12.5, lineHeight: 18, color: textColor, flex: 1 }}>
            {claim.text}
            {claim.source && (
              <Text style={{ color: sourceColor }}>
                {" "}— {claim.source}{claim.source_date ? ` (${claim.source_date})` : ""}
              </Text>
            )}
          </Text>
        </View>
      ))}
    </View>
  );
}
