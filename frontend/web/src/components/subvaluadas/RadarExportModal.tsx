"use client";

// Nuvos Radar Reports — export modal (2026-12-16). Premium-only: the
// backend independently re-verifies entitlement on every real export
// call (radar_export.py's `_require_premium`), so this frontend gate is
// a UX convenience, never the only protection. Three formats: Excel,
// PowerPoint (both a direct authenticated download, blob-based — same
// `api` client as the rest of Radar, so an expired session gets the
// existing silent-refresh-then-retry behavior, not a bare 401), and
// Google Sheets (gated separately behind real OAuth config — see
// backend/app/core/config.py's `google_sheets_export_configured` — a
// visitor gets an honest "todavía no disponible" instead of a button
// that silently does nothing).
//
// Localization: this file matches ResumenPreview.tsx/TabNav's own
// existing convention (plain Spanish strings, no react-i18next hook) —
// neither of those files is localized today despite the app having an
// i18n system elsewhere, so adding one-off bilingual strings only here
// would be inconsistent rather than "using the existing system". Flagged
// as a known limitation, not silently worked around.

import { useState } from "react";
import { FileSpreadsheet, Presentation, Share2, Lock, Loader2, X, Download } from "lucide-react";
import { radarExportApi } from "@/lib/api";
import { hasPremiumAccess, useSubscriptionStore } from "@/lib/store";
import { GOLD } from "@/components/subvaluadas/radarUi";

type ExportFormat = "xlsx" | "pptx" | "google";
type FormatState = "idle" | "loading" | "error";

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function RadarExportModal({
  ticker,
  lang = "es",
  thesis,
  onClose,
}: {
  ticker: string;
  lang?: string;
  thesis?: { summary?: string; answers?: object } | null;
  onClose: () => void;
}) {
  const sub = useSubscriptionStore();
  const isPremium = hasPremiumAccess(sub);
  const [states, setStates] = useState<Record<ExportFormat, FormatState>>({ xlsx: "idle", pptx: "idle", google: "idle" });
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const setState = (fmt: ExportFormat, s: FormatState) => setStates((prev) => ({ ...prev, [fmt]: s }));
  const anyLoading = states.xlsx === "loading" || states.pptx === "loading" || states.google === "loading";

  async function download(fmt: "xlsx" | "pptx") {
    if (!isPremium || anyLoading) return;
    setState(fmt, "loading");
    setErrorMsg(null);
    try {
      const call = fmt === "xlsx" ? radarExportApi.xlsx : radarExportApi.pptx;
      const res = await call(ticker, lang, thesis ?? null);
      triggerBlobDownload(res.data as Blob, `nuvos-radar-${ticker}.${fmt}`);
      setState(fmt, "idle");
    } catch (e: unknown) {
      setState(fmt, "error");
      const status = (e as { response?: { status?: number } })?.response?.status;
      setErrorMsg(
        status === 403
          ? "Esta función es exclusiva para usuarios Premium."
          : "No se pudo generar el archivo. Intenta de nuevo en unos segundos."
      );
    }
  }

  async function goToGoogleSheets() {
    if (!isPremium || anyLoading) return;
    setState("google", "loading");
    setErrorMsg(null);
    try {
      const status = await radarExportApi.googleStatus();
      if (!status.data?.configured) {
        setState("google", "error");
        setErrorMsg("La exportación a Google Sheets todavía no está disponible.");
        return;
      }
      const start = await radarExportApi.googleOauthStartUrl(ticker, lang);
      const authUrl = start.data?.authorization_url;
      if (!authUrl) throw new Error("no_auth_url");
      window.location.href = authUrl;
    } catch {
      setState("google", "error");
      setErrorMsg("No se pudo conectar con Google. Intenta de nuevo en unos segundos.");
    }
  }

  const options: {
    key: ExportFormat;
    label: string;
    description: string;
    icon: React.ReactNode;
    action: () => void;
  }[] = [
    { key: "xlsx", label: "Excel", description: "9 hojas: resumen, negocio, industria, riesgos, liderazgo, tesis, finanzas, valuación y fuentes.", icon: <FileSpreadsheet className="w-6 h-6" />, action: () => download("xlsx") },
    { key: "pptx", label: "PowerPoint", description: "Presentación editable con el mismo análisis, lista para compartir.", icon: <Presentation className="w-6 h-6" />, action: () => download("pptx") },
    { key: "google", label: "Google Sheets", description: "Crea una hoja de cálculo directamente en tu Google Drive.", icon: <Share2 className="w-6 h-6" />, action: goToGoogleSheets },
  ];

  return (
    <div
      className="fixed inset-0 z-[200] flex items-center justify-center p-4"
      style={{ background: "rgba(2,12,6,0.72)" }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl p-6"
        style={{ background: "var(--card)", border: "1px solid var(--border-s)", boxShadow: "var(--shadow-lg)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-lg font-bold" style={{ color: "var(--text)" }}>Exportar análisis — {ticker}</h2>
          <button onClick={onClose} aria-label="Cerrar" className="p-1 rounded-full hover:bg-[color:var(--border)]">
            <X className="w-5 h-5" style={{ color: "var(--sub)" }} />
          </button>
        </div>

        <div className="flex flex-col gap-3">
          {options.map((opt) => {
            const state = states[opt.key];
            return (
              <button
                key={opt.key}
                onClick={opt.action}
                disabled={!isPremium || anyLoading}
                className="flex items-start gap-3 w-full text-left p-4 rounded-2xl transition-opacity disabled:opacity-60"
                style={{ background: "var(--raised)", border: "1px solid var(--border)" }}
              >
                <div style={{ color: isPremium ? GOLD : "var(--muted)" }}>{opt.icon}</div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-sm" style={{ color: "var(--text)" }}>{opt.label}</span>
                    {!isPremium && <Lock className="w-3.5 h-3.5" style={{ color: "var(--muted)" }} />}
                  </div>
                  <p className="text-xs mt-0.5" style={{ color: "var(--sub)" }}>{opt.description}</p>
                </div>
                <div className="shrink-0 self-center">
                  {state === "loading" ? (
                    <Loader2 className="w-4 h-4 animate-spin" style={{ color: GOLD }} />
                  ) : (
                    <Download className="w-4 h-4" style={{ color: "var(--muted)" }} />
                  )}
                </div>
              </button>
            );
          })}
        </div>

        {!isPremium && (
          <p className="text-xs mt-4 text-center" style={{ color: "var(--sub)" }}>
            Exportar informes es una función Premium.{" "}
            <a href="/premium" className="font-bold" style={{ color: GOLD }}>Hazte Premium</a>
          </p>
        )}
        {errorMsg && (
          <p className="text-xs mt-3 text-center" style={{ color: "#ef4444" }}>{errorMsg}</p>
        )}
      </div>
    </div>
  );
}
