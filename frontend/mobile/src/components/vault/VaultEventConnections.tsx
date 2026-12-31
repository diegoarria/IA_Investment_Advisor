// Nuvos Vault — Mobile parity build (2026-12-29), Timeline phase. RN
// port of Web's VaultEventConnections.tsx: contextual (never a
// standalone screen) access to GET /api/vault/connections for ONE
// Timeline event, shown inline below that event's row. Only ever
// rendered when the caller (Timeline screen) has already confirmed the
// event's entity_type is one Connections actually accepts.
//
// `entity: null` means "doesn't exist OR belongs to someone else" —
// backend-documented and indistinguishable by design — rendered as a
// quiet "no additional info" line, never as an error.
//
import React, { useState } from "react";
import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { router } from "expo-router";
import { useTranslation } from "react-i18next";
import { useTheme } from "../../lib/ThemeContext";
import { vaultApi, type VaultConnectionEntityType, type VaultConnectionsResponse } from "../../lib/api";

type AnyLink = VaultConnectionsResponse["links"][number];

function describeLink(link: AnyLink, t: (k: string, o?: Record<string, unknown>) => string): string {
  if ("to_type" in link) {
    if (link.to_type === "thesis_version") {
      return t("vault.timeline.connections.thesisLink", {
        ticker: link.target?.ticker ?? "?", version: link.target?.version ?? "?",
      });
    }
    return link.target?.label || t("vault.timeline.connections.goalFallback");
  }
  return link.item?.title ?? t("vault.timeline.connections.itemFallback");
}

export default function VaultEventConnections({
  entityType, entityId,
}: { entityType: VaultConnectionEntityType; entityId: string }) {
  const { colors } = useTheme();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [data, setData] = useState<VaultConnectionsResponse | null>(null);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !data && !loading) {
      setLoading(true);
      setError(false);
      vaultApi.getConnections(entityType, entityId)
        .then((res) => setData(res.data))
        .catch(() => setError(true))
        .finally(() => setLoading(false));
    }
  };

  return (
    <View style={{ marginTop: 6 }}>
      <TouchableOpacity onPress={handleToggle} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <Ionicons name="link" size={11} color={colors.accentLight} />
        <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("vault.timeline.connections.toggle")}</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={11} color={colors.accentLight} />
      </TouchableOpacity>

      {open && (
        <View style={{ marginTop: 6, paddingLeft: 10, borderLeftWidth: 2, borderLeftColor: colors.border, gap: 3 }}>
          {loading ? (
            <ActivityIndicator size="small" color={colors.textMuted} />
          ) : error ? (
            <Text style={{ fontSize: 11, color: "#ef4444" }}>{t("vault.timeline.connections.error")}</Text>
          ) : !data || !data.entity ? (
            <Text style={{ fontSize: 11, color: colors.textMuted }}>{t("vault.timeline.connections.notFound")}</Text>
          ) : data.links.length === 0 ? (
            <Text style={{ fontSize: 11, color: colors.textMuted }}>{t("vault.timeline.connections.empty")}</Text>
          ) : (
            data.links.map((link) => (
              <Text key={link.id} style={{ fontSize: 11, color: colors.textMuted }}>· {describeLink(link, t)}</Text>
            ))
          )}
          {!!data?.entity && (
            <TouchableOpacity
              onPress={() => router.push(`/vault/connections/${entityType}/${encodeURIComponent(entityId)}` as any)}
              style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingTop: 2 }}
            >
              <Ionicons name="open-outline" size={11} color={colors.accentLight} />
              <Text style={{ fontSize: 10.5, fontFamily: "DMSans_700Bold", color: colors.accentLight }}>{t("vault.timeline.connections.viewFull")}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </View>
  );
}
