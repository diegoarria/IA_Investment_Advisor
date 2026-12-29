"use client";

// Diego, 2026-12-29: manual CEO photo upload — the automated Wikidata/
// Wikimedia batch resolver kept risking wrong-person/group-event photos
// and licensing ambiguity, so instead the admin finds and verifies each
// photo themself and uploads it here. Same pattern as the other /admin/*
// tools: the app's own `api` client (session cookie + refresh-on-401),
// backend re-checks the admin allowlist on every call. One upload = one
// draft -> reviewed -> published cycle, since the admin already verified
// the photo before clicking "Subir".

import { useEffect, useState } from "react";
import { useAuthStore } from "@/lib/store";
import { qualitativeContentApi } from "@/lib/api";

const ADMIN_UID = "86961402-9072-4670-9f73-b2aa91930b04";

type MissingEntry = { ticker: string; company_name: string; ceo_name: string };

export default function CeoPhotosAdminPage() {
  const { userId } = useAuthStore();
  const [missing, setMissing] = useState<MissingEntry[] | null>(null);
  const [listError, setListError] = useState("");
  const [selected, setSelected] = useState<MissingEntry | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [filter, setFilter] = useState("");

  const loadMissing = async () => {
    setListError("");
    try {
      const { data } = await qualitativeContentApi.missingCeoPhotos();
      setMissing(data.results);
    } catch (e) {
      const err = e as { response?: { status?: number; data?: { detail?: string } } };
      setListError(err.response ? `${err.response.status}: ${err.response.data?.detail ?? "error"}` : String(e));
    }
  };

  useEffect(() => {
    loadMissing();
  }, []);

  const resetForm = () => {
    setSelected(null);
    setPreview(null);
    setImageBase64(null);
    setSourceUrl("");
    setNotes("");
    setResult(null);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setPreview(dataUrl);
      setImageBase64(dataUrl.split(",")[1]);
    };
    reader.readAsDataURL(file);
  };

  const upload = async () => {
    if (!selected || !imageBase64) return;
    setUploading(true);
    setResult(null);
    try {
      const { data } = await qualitativeContentApi.uploadCeoPhoto(selected.ticker, imageBase64, sourceUrl || undefined, notes || undefined);
      setResult({ ok: true, detail: `Publicado: ${data.ticker} v${data.version}` });
      setMissing((m) => (m ? m.filter((r) => r.ticker !== selected.ticker) : m));
    } catch (e) {
      const err = e as { response?: { status?: number; data?: { detail?: string } } };
      setResult({ ok: false, detail: err.response ? `${err.response.status}: ${err.response.data?.detail ?? "error"}` : String(e) });
    }
    setUploading(false);
  };

  const filtered = (missing ?? []).filter(
    (r) => !filter || r.ticker.toLowerCase().includes(filter.toLowerCase()) || r.company_name.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <div className="h-screen overflow-y-auto p-8" style={{ background: "var(--bg)" }}>
      <p className="text-[11px] mb-1" style={{ color: "var(--dim)" }}>
        {userId === ADMIN_UID ? "Sesión de admin activa" : "Verificando acceso… (el servidor revalida en cada clic)"}
      </p>
      <h1 className="text-xl font-black mb-1" style={{ color: "var(--text)" }}>
        Fotos de CEO — Nuvos Radar
      </h1>
      <p className="text-sm mb-6 max-w-2xl" style={{ color: "var(--muted)" }}>
        Sube la foto solo después de verificarla tú mismo (fuente, identidad, que sea el CEO actual). Cada subida
        publica directo — no hay paso de revisión adicional porque tú ya eres el verificador.
      </p>

      {listError && <p className="text-sm text-red-400 mb-4">{listError}</p>}

      {!selected ? (
        <div className="max-w-xl">
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Buscar por ticker o nombre…"
            className="w-full mb-3 px-3 py-2 rounded-lg border text-sm"
            style={{ borderColor: "var(--border)", background: "var(--card)", color: "var(--text)" }}
          />
          <p className="text-[11px] mb-3" style={{ color: "var(--dim)" }}>
            {missing === null ? "Cargando…" : `${filtered.length} de ${missing.length} empresas sin foto`}
          </p>
          <div className="space-y-2">
            {filtered.map((r) => (
              <button
                key={r.ticker}
                onClick={() => setSelected(r)}
                className="w-full text-left flex items-center justify-between gap-4 p-3 rounded-xl border"
                style={{ borderColor: "var(--border)", background: "var(--card)" }}
              >
                <div>
                  <p className="font-bold text-sm" style={{ color: "var(--text)" }}>
                    {r.ticker} — {r.company_name}
                  </p>
                  <p className="text-[12px]" style={{ color: "var(--muted)" }}>
                    CEO: {r.ceo_name}
                  </p>
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="max-w-xl p-5 rounded-xl border" style={{ borderColor: "var(--border)", background: "var(--card)" }}>
          <button onClick={resetForm} className="text-[12px] mb-4" style={{ color: "var(--muted)" }}>
            ← Volver a la lista
          </button>
          <p className="font-black text-base mb-1" style={{ color: "var(--text)" }}>
            {selected.ticker} — {selected.company_name}
          </p>
          <p className="text-sm mb-4" style={{ color: "var(--muted)" }}>
            CEO: {selected.ceo_name}
          </p>

          <input type="file" accept="image/*" onChange={handleFile} className="mb-4 text-sm" style={{ color: "var(--text)" }} />

          {preview && (
            <img src={preview} alt="preview" className="w-20 h-20 rounded-full object-cover mb-4" style={{ border: "1px solid var(--border)" }} />
          )}

          <label className="block text-[11px] font-bold mb-1" style={{ color: "var(--dim)" }}>
            Fuente (URL de dónde sale la foto — opcional pero recomendado)
          </label>
          <input
            value={sourceUrl}
            onChange={(e) => setSourceUrl(e.target.value)}
            placeholder="https://..."
            className="w-full mb-3 px-3 py-2 rounded-lg border text-sm"
            style={{ borderColor: "var(--border)", background: "var(--bg)", color: "var(--text)" }}
          />

          <label className="block text-[11px] font-bold mb-1" style={{ color: "var(--dim)" }}>
            Notas (licencia, autor, condiciones de uso — opcional)
          </label>
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="w-full mb-4 px-3 py-2 rounded-lg border text-sm"
            style={{ borderColor: "var(--border)", background: "var(--bg)", color: "var(--text)" }}
          />

          <button
            onClick={upload}
            disabled={!imageBase64 || uploading}
            className="px-5 py-2.5 rounded-xl text-sm font-bold disabled:opacity-50"
            style={{ background: "var(--accent)", color: "#fff" }}
          >
            {uploading ? "Subiendo…" : "Subir y publicar"}
          </button>

          {result && (
            <p className="text-sm mt-3" style={{ color: result.ok ? "#22c55e" : "#f87171" }}>
              {result.detail}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
