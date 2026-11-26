// Server-only admin gate, shared by the 4 Nuvos Radar preview routes
// that are meant to be entirely admin-only (Resumen, Entender el
// negocio, Entender la industria, Conocer a quienes dirigen, Riesgos a
// vigilar — the first via a small server wrapper around its page, the
// other 4 via a layout.tsx each inside their own subfolder).
//
// Diego, 2026-11-18: deliberately scoped PER ROUTE now, not via one
// shared layout.tsx at the [ticker]/ segment level — an earlier version
// of this gate lived at that broader level and, as a side effect, also
// locked "Mi tesis" (construir-tesis/) behind admin-only, which is wrong:
// that phase is a real personalized feature for normal users and must
// stay open to them. Each of the 4 routes below gets its own
// folder-scoped layout.tsx instead, and the root Resumen page does its
// own check directly (see its page.tsx), so construir-tesis is never
// touched by this gate at all.
//
// Reuses the one real admin mechanism the project has — the backend's
// `_require_admin` against `settings.admin_emails` — via its existing
// admin-gated `GET /api/qualitative-content/{ticker}/admin-latest`
// endpoint. Never re-implements or caches that decision locally.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

export type AdminGateResult = "ok" | "anon" | "forbidden" | "error";

export async function checkRadarPreviewAdmin(ticker: string): Promise<AdminGateResult> {
  const jar = await cookies();
  const token = jar.get("access_token")?.value;
  if (!token) return "anon";

  const backendUrl = process.env.NEXT_PUBLIC_API_URL || process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";
  try {
    const res = await fetch(
      `${backendUrl}/api/qualitative-content/${encodeURIComponent(ticker)}/admin-latest`,
      { headers: { cookie: `access_token=${token}` }, cache: "no-store" }
    );
    if (res.status === 200) return "ok";
    if (res.status === 403) return "forbidden";
    if (res.status === 401) return "anon";
    return "error";
  } catch {
    return "error";
  }
}

/**
 * Renders the gate's deny states, or null when access is granted (`"ok"`)
 * — in which case the caller renders its real content. Redirects
 * unauthenticated visitors to `/` as a side effect (so it must be awaited
 * directly in a Server Component body, not inside a nested callback).
 */
export async function renderRadarPreviewGate(ticker: string): Promise<React.ReactNode | null> {
  const status = await checkRadarPreviewAdmin(ticker);

  if (status === "anon") redirect("/");

  if (status === "forbidden") {
    return (
      <div className="h-screen flex items-center justify-center px-6 text-center" style={{ background: "var(--bg)" }}>
        <p className="text-sm" style={{ color: "var(--muted)" }}>
          Acceso denegado — esta vista es solo para administradores.
        </p>
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="h-screen flex items-center justify-center px-6 text-center" style={{ background: "var(--bg)" }}>
        <p className="text-sm" style={{ color: "var(--muted)" }}>
          No se pudo verificar tu acceso en este momento. Intenta de nuevo en unos segundos.
        </p>
      </div>
    );
  }

  return null;
}
