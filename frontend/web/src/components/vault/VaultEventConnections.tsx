"use client";

// Nuvos Vault — Fase D.3. Contextual (never a standalone screen —
// Connections stays non-tabbed per D.1's decision #4) access to
// GET /api/vault/connections for ONE Timeline event, shown inline below
// that event's row. Only ever rendered when the caller (Timeline's own
// page) has already confirmed the event's entity_type is one Connections
// actually accepts — see Timeline's CONNECTABLE_ENTITY_TYPES comment for
// why vault_events' "financial_goal" and "investment_graph_event" entity
// types are deliberately excluded (they don't match vault_connections_
// service's ALLOWED_ENTITY_TYPES, so the backend would reject them).
//
// `entity: null` means "doesn't exist OR belongs to someone else" —
// backend-documented and indistinguishable by design — rendered as a
// quiet "no additional info" line, never as an error.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Link2, Loader2, ChevronDown, ChevronUp, ExternalLink } from "lucide-react";
import {
  vaultApi,
  type VaultConnectionEntityType, type VaultConnectionsResponse,
} from "@/lib/api";

type AnyLink = VaultConnectionsResponse["links"][number];

function describeLink(link: AnyLink, t: (k: string, o?: Record<string, unknown>) => string): string {
  if ("to_type" in link) {
    // VaultLink — this entity is a library_item, linked TO a thesis
    // version or a goal.
    if (link.to_type === "thesis_version") {
      return t("vault.timeline.connections.thesisLink", {
        ticker: link.target?.ticker ?? "?", version: link.target?.version ?? "?",
      });
    }
    return link.target?.label || t("vault.timeline.connections.goalFallback");
  }
  // VaultLinkReverseItem — this entity is a thesis version or decision,
  // linked FROM a library_item that points at it.
  return link.item?.title ?? t("vault.timeline.connections.itemFallback");
}

export default function VaultEventConnections({
  entityType, entityId,
}: {
  entityType: VaultConnectionEntityType;
  entityId: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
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
    <div className="mt-1.5">
      <button
        onClick={handleToggle}
        className="flex items-center gap-1 text-[10.5px] font-semibold"
        style={{ color: "var(--brand-green-l)" }}
      >
        <Link2 className="w-2.5 h-2.5" />
        {t("vault.timeline.connections.toggle")}
        {open ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
      </button>

      {open && (
        <div className="mt-1.5 pl-3 border-l-2 space-y-1" style={{ borderColor: "var(--border)" }}>
          {loading ? (
            <Loader2 className="w-3 h-3 animate-spin" style={{ color: "var(--muted)" }} />
          ) : error ? (
            <p className="text-[11px]" style={{ color: "var(--down)" }}>{t("vault.timeline.connections.error")}</p>
          ) : !data || !data.entity ? (
            <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("vault.timeline.connections.notFound")}</p>
          ) : data.links.length === 0 ? (
            <p className="text-[11px]" style={{ color: "var(--muted)" }}>{t("vault.timeline.connections.empty")}</p>
          ) : (
            data.links.map((link) => (
              <p key={link.id} className="text-[11px]" style={{ color: "var(--sub)" }}>
                · {describeLink(link, t)}
              </p>
            ))
          )}
          {data?.entity && (
            <button
              onClick={() => router.push(`/vault/connections/${entityType}/${encodeURIComponent(entityId)}`)}
              className="flex items-center gap-1 text-[10.5px] font-semibold pt-0.5"
              style={{ color: "var(--brand-green-l)" }}
            >
              <ExternalLink className="w-2.5 h-2.5" />
              {t("vault.timeline.connections.viewFull")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
