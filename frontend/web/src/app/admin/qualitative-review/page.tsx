"use client";

// Minimal internal tool — Diego, 2026-11-16/18: approve editorial drafts via
// the real authenticated /review route, using the app's own `api` client
// (session cookie + automatic refresh-on-401) instead of a raw browser-
// console fetch. Every click is explicit; nothing here batches or
// auto-approves. The backend re-checks the admin allowlist on every call —
// this page grants nothing by itself.
//
// Cohorte 1 (GOOGL/COST/JPM/NVDA/MCD) is already published — shown here
// read-only, for context, no action buttons (there's nothing left to
// approve; clicking "aprobar" on an already-published version would just
// 400 against a stale version number, so it's not offered at all).
// Cohorte 2 (MSFT/AMZN/V/META/MELI) is in draft v1 — each card loads its
// real content from the new admin-only `/admin-latest` read (never the
// public endpoint, which only ever returns published+current) and lets
// Diego expand it before clicking "Aprobar".
//
// Cohorte 3 (Materials batch, 2026-12-15) — NUE was the pilot, approved
// and published 2026-12-16 (see its v2 row). SHW/PPG/ALB/LYB/MLM joined
// this list once NUE's quality standard was confirmed — each is going
// through the same independent SEC-EDGAR fact-check NUE had before
// Diego approves it here, same rigor, not a lower bar for the batch.
//
// Cohorte 4 (Industrials batch, 2026-12-16) — DE/LMT/GD/NOC/FDX inserted
// as draft v1/is_current=false via editorial_content/sync_all_drafts.py.
// None approved or published yet — awaiting Diego's own review of each
// before any "Aprobar" click here.

import { useEffect, useState } from "react";
import { useAuthStore } from "@/lib/store";
import { qualitativeContentApi } from "@/lib/api";

const ADMIN_UID = "86961402-9072-4670-9f73-b2aa91930b04";

const COHORTE_1_PUBLISHED = [
  { ticker: "GOOGL", version: 5 },
  { ticker: "COST", version: 4 },
  { ticker: "JPM", version: 3 },
  { ticker: "NVDA", version: 3 },
  { ticker: "MCD", version: 3 },
  { ticker: "NUE", version: 2 },
];

const COHORTE_2_DRAFTS = [
  { ticker: "MSFT", version: 1 },
  { ticker: "AMZN", version: 1 },
  { ticker: "V", version: 1 },
  { ticker: "META", version: 1 },
  { ticker: "MELI", version: 1 },
];

// NUE (this batch's pilot) is intentionally NOT in this list anymore —
// it's already published (v2, is_current=true) as of 2026-12-16, so
// there's nothing left for this page's "draft -> reviewed" action to do
// for it. It shows up in Cohorte 1 (published, read-only) below instead.
const COHORTE_3_MATERIALS_DRAFTS = [
  { ticker: "SHW", version: 1 },
  { ticker: "PPG", version: 1 },
  { ticker: "ALB", version: 1 },
  { ticker: "LYB", version: 1 },
  { ticker: "MLM", version: 1 },
];

const COHORTE_4_INDUSTRIALS_DRAFTS = [
  { ticker: "DE", version: 1 },
  { ticker: "LMT", version: 1 },
  { ticker: "GD", version: 1 },
  { ticker: "NOC", version: 1 },
  { ticker: "FDX", version: 1 },
];

type ApproveResult = { ok: boolean; detail: string } | null;

type AdminContent = {
  ticker: string;
  version: number;
  review_status: string;
  is_current: boolean;
  business_model_summary: string | null;
  moat: Array<Record<string, unknown>>;
  risks: Array<Record<string, unknown>>;
  leadership: Record<string, unknown> | null;
  industry: Record<string, unknown> | null;
} | null;

function ContentPreview({ content }: { content: AdminContent }) {
  if (!content) return <p className="text-xs" style={{ color: "var(--muted)" }}>Cargando contenido…</p>;
  return (
    <div className="mt-3 space-y-3 text-xs" style={{ color: "var(--muted)" }}>
      <div>
        <p className="font-bold mb-1" style={{ color: "var(--text)" }}>Modelo de negocio</p>
        <p>{content.business_model_summary || "—"}</p>
      </div>
      <div>
        <p className="font-bold mb-1" style={{ color: "var(--text)" }}>
          Ventajas competitivas ({content.moat.length})
        </p>
        {content.moat.map((m, i) => (
          <p key={i} className="mb-1">• {String(m.explanation ?? "")}</p>
        ))}
      </div>
      <div>
        <p className="font-bold mb-1" style={{ color: "var(--text)" }}>
          Riesgos ({content.risks.length})
        </p>
        {content.risks.map((r, i) => (
          <p key={i} className="mb-1">• {String(r.explanation ?? "")}</p>
        ))}
      </div>
      <div>
        <p className="font-bold mb-1" style={{ color: "var(--text)" }}>Liderazgo</p>
        <p>{content.leadership ? JSON.stringify(content.leadership).slice(0, 300) + "…" : "— no investigado"}</p>
      </div>
      <div>
        <p className="font-bold mb-1" style={{ color: "var(--text)" }}>Industria</p>
        <p>{content.industry ? JSON.stringify(content.industry).slice(0, 300) + "…" : "— no investigado"}</p>
      </div>
    </div>
  );
}

function DraftCard({ ticker, version }: { ticker: string; version: number }) {
  const key = `${ticker}-${version}`;
  const [expanded, setExpanded] = useState(false);
  const [content, setContent] = useState<AdminContent>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [result, setResult] = useState<ApproveResult>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!expanded || content || loadError) return;
    qualitativeContentApi
      .adminLatest(ticker)
      .then(({ data }) => setContent(data))
      .catch((e) => {
        const err = e as { response?: { status?: number; data?: { detail?: string } } };
        setLoadError(err.response ? `${err.response.status}: ${err.response.data?.detail ?? "error"}` : String(e));
      });
  }, [expanded, content, loadError, ticker]);

  const approve = async () => {
    setBusy(true);
    try {
      const { data } = await qualitativeContentApi.review(ticker, version);
      setResult({ ok: true, detail: JSON.stringify(data) });
    } catch (e) {
      const err = e as { response?: { status?: number; data?: { detail?: string } } };
      const detail = err.response ? `${err.response.status}: ${err.response.data?.detail ?? "error"}` : String(e);
      setResult({ ok: false, detail });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="p-4 rounded-xl border" style={{ borderColor: "var(--border)", background: "var(--card)" }} key={key}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="font-bold" style={{ color: "var(--text)" }}>
            {ticker} v{version}
          </p>
          {result && (
            <p className="text-xs mt-1" style={{ color: result.ok ? "#22c55e" : "#ef4444" }}>
              {result.ok ? "✓ reviewed" : "✗ "}{result.detail}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => setExpanded((e) => !e)}
            className="px-3 py-2 rounded-lg text-xs font-bold"
            style={{ background: "var(--raised)", color: "var(--text)", border: "1px solid var(--border)" }}
          >
            {expanded ? "Ocultar" : "Ver contenido"}
          </button>
          <button
            onClick={approve}
            disabled={busy || result?.ok}
            className="px-4 py-2 rounded-lg text-sm font-bold disabled:opacity-50"
            style={{ background: "var(--accent)", color: "#fff" }}
          >
            {busy ? "..." : result?.ok ? "Aprobado" : "Aprobar"}
          </button>
        </div>
      </div>
      {expanded && (loadError ? <p className="text-xs mt-2" style={{ color: "#ef4444" }}>Error cargando: {loadError}</p> : <ContentPreview content={content} />)}
    </div>
  );
}

export default function QualitativeReviewPage() {
  const { userId } = useAuthStore();

  return (
    <div className="h-screen overflow-y-auto p-8" style={{ background: "var(--bg)" }}>
      <p className="text-[11px] mb-1" style={{ color: "var(--dim)" }}>
        {userId === ADMIN_UID ? "Sesión de admin activa" : "Verificando acceso… (el servidor revalida en cada clic)"}
      </p>
      <h1 className="text-xl font-black mb-1" style={{ color: "var(--text)" }}>
        Revisión editorial — Radar 2.0
      </h1>
      <p className="text-sm mb-6" style={{ color: "var(--muted)" }}>
        Cada botón llama <code>POST /api/qualitative-content/review</code> con tu sesión real. Ningún borrador se
        publica aquí — esto solo mueve draft → reviewed.
      </p>

      <div className="max-w-2xl space-y-8">
        <section>
          <h2 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>
            Cohorte 4 — Industrials pendiente de revisión
          </h2>
          <div className="space-y-3">
            {COHORTE_4_INDUSTRIALS_DRAFTS.map(({ ticker, version }) => (
              <DraftCard key={`${ticker}-${version}`} ticker={ticker} version={version} />
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>
            Cohorte 3 — Materials (resto del lote) pendiente de revisión
          </h2>
          <div className="space-y-3">
            {COHORTE_3_MATERIALS_DRAFTS.map(({ ticker, version }) => (
              <DraftCard key={`${ticker}-${version}`} ticker={ticker} version={version} />
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>
            Cohorte 2 — borradores pendientes de revisión
          </h2>
          <div className="space-y-3">
            {COHORTE_2_DRAFTS.map(({ ticker, version }) => (
              <DraftCard key={`${ticker}-${version}`} ticker={ticker} version={version} />
            ))}
          </div>
        </section>

        <section>
          <h2 className="text-sm font-bold mb-3" style={{ color: "var(--text)" }}>
            Cohorte 1 — ya publicada (referencia, sin acciones)
          </h2>
          <div className="space-y-2">
            {COHORTE_1_PUBLISHED.map(({ ticker, version }) => (
              <div
                key={`${ticker}-${version}`}
                className="flex items-center justify-between p-3 rounded-xl border"
                style={{ borderColor: "var(--border)", background: "var(--raised)", opacity: 0.75 }}
              >
                <p className="font-bold text-sm" style={{ color: "var(--text)" }}>
                  {ticker} v{version}
                </p>
                <p className="text-xs" style={{ color: "#22c55e" }}>✓ published</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
