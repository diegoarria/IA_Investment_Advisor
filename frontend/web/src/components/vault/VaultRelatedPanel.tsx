"use client";

// Fase 2D (Financial Intelligence Graph) — ticker-scoped summary of what
// the user already has in their Vault/thesis history, surfaced inside
// Portfolio and Radar (see StockDetailModal.tsx and the Radar
// construir-tesis page for the two insertion points). Self-contained and
// silent on empty/error: this is supplementary context on someone else's
// page, never a decorative block that claims space with nothing real to
// show, and a failed fetch here must never break the page around it.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { Archive, ChevronRight } from "lucide-react";
import { libraryApi, researchEngineApi, type VaultItem } from "@/lib/api";

interface ThesisVersionRow { id: string; version: number; is_current: boolean }

export default function VaultRelatedPanel({ ticker }: { ticker: string }) {
  const { t } = useTranslation();
  const router = useRouter();
  const [total, setTotal] = useState<number | null>(null);
  const [preview, setPreview] = useState<VaultItem[]>([]);
  const [currentVersion, setCurrentVersion] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    libraryApi.list({ ticker, limit: 3 })
      .then((res) => {
        if (cancelled) return;
        setTotal(res.data.total);
        setPreview(res.data.items);
      })
      .catch(() => {});
    researchEngineApi.getThesisHistory(ticker)
      .then((res) => {
        if (cancelled) return;
        const versions: ThesisVersionRow[] = res.data.versions || [];
        const current = versions.find((v) => v.is_current);
        setCurrentVersion(current ? current.version : null);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [ticker]);

  const hasVaultItems = total !== null && total > 0;
  if (!hasVaultItems && currentVersion === null) return null;

  return (
    <div className="rounded-xl border p-3.5" style={{ borderColor: "var(--border)", background: "var(--raised)" }}>
      <div className="flex items-center justify-between gap-3 mb-2">
        <div className="flex items-center gap-1.5">
          <Archive className="w-3.5 h-3.5" style={{ color: "var(--accent-l)" }} />
          <p className="text-[12px] font-bold" style={{ color: "var(--text)" }}>{t("vault.relatedPanel.title")}</p>
        </div>
        {currentVersion !== null && (
          <span className="text-[10px] font-bold" style={{ color: "var(--accent-l)" }}>
            {t("vault.relatedPanel.thesisBadge", { version: currentVersion })}
          </span>
        )}
      </div>

      {hasVaultItems && (
        <>
          <p className="text-[11px] mb-1.5" style={{ color: "var(--muted)" }}>
            {t("vault.relatedPanel.notesCount", { count: total })}
          </p>
          <div className="space-y-1 mb-2">
            {preview.map((item) => (
              <p key={item.id} className="text-[11.5px] truncate" style={{ color: "var(--sub)" }}>
                · {item.title}
              </p>
            ))}
          </div>
        </>
      )}

      <button
        onClick={() => router.push(`/vault/guardados?ticker=${encodeURIComponent(ticker)}`)}
        className="flex items-center gap-1 text-[11px] font-semibold"
        style={{ color: "var(--accent-l)" }}
      >
        {t("vault.relatedPanel.viewAll")} <ChevronRight className="w-3 h-3" />
      </button>
    </div>
  );
}
