// Admin-only, server-side-only proxy for Nuvos Radar's local preview
// fixtures (business/moat/risks, leadership, industry) — the ONLY way
// the 5 preview routes may now read `previewContent/`. Replaces the
// prior client-side `loadLocalContent()` calls, which bundled the real
// draft JSON (names, real compensation figures, etc.) into public,
// unauthenticated JS chunks under `_next/static/chunks/` — confirmed
// exploitable 2026-11-18 (any anonymous visitor could fetch those chunks
// directly, no login required).
//
// Authorization reuses the project's one real admin mechanism —
// `settings.admin_emails` checked server-side by the backend's own
// `_require_admin`, via the backend's existing admin-gated endpoint
// `GET /api/qualitative-content/{ticker}/admin-latest`
// (backend/app/api/routes/qualitative_content.py). We never read or
// decode the session token ourselves, never maintain our own allowlist,
// and never trust anything the client claims about its own role — every
// single request here makes a fresh server-to-server call to that real
// backend endpoint and only proceeds if IT says 200. `_require_admin`
// runs there before any ticker-specific lookup, so the ticker value is
// irrelevant to the admin check itself; we pass the real one anyway
// rather than inventing a sentinel.
//
// This file is a Next.js Route Handler — it only ever executes on the
// Node server, in dev and in `next build`/`next start` alike. Next.js
// never bundles route.ts code (or anything it imports, including
// `loadLocalContent` and therefore the JSON files it dynamically
// imports) into a client-shipped chunk, which is what actually closes
// the exposure — the admin gate alone would not, since the old bug was
// never about who could SEE the page, it was about the JSON riding
// along in a public static asset regardless of who loaded it.

import { NextRequest, NextResponse } from "next/server";
import { loadLocalContent, type LocalContentCategory } from "@/lib/loadLocalContent";

const CATEGORIES: readonly LocalContentCategory[] = ["business", "leadership", "industry"];

function isCategory(value: string | null): value is LocalContentCategory {
  return !!value && (CATEGORIES as readonly string[]).includes(value);
}

type AuthResult = { ok: true } | { ok: false; status: 401 | 403 | 503 };

async function verifyAdmin(req: NextRequest, ticker: string): Promise<AuthResult> {
  const token = req.cookies.get("access_token")?.value;
  const authHeader = req.headers.get("authorization");
  if (!token && !authHeader) return { ok: false, status: 401 };

  const backendUrl = process.env.NEXT_PUBLIC_API_URL || process.env.BACKEND_ORIGIN || "http://127.0.0.1:8000";
  try {
    const res = await fetch(
      `${backendUrl}/api/qualitative-content/${encodeURIComponent(ticker)}/admin-latest`,
      {
        headers: authHeader ? { authorization: authHeader } : { cookie: `access_token=${token}` },
        cache: "no-store",
      }
    );
    if (res.status === 200) return { ok: true };
    if (res.status === 401) return { ok: false, status: 401 };
    if (res.status === 403) return { ok: false, status: 403 };
    // Any other backend status (e.g. a transient 503) is treated as a
    // hard deny for this private data, but reported distinctly from
    // "not logged in" / "not admin" so the client doesn't misreport it.
    return { ok: false, status: 503 };
  } catch {
    return { ok: false, status: 503 };
  }
}

export async function GET(req: NextRequest) {
  const rawTicker = req.nextUrl.searchParams.get("ticker") ?? "";
  const category = req.nextUrl.searchParams.get("category");
  const ticker = rawTicker.toUpperCase();

  if (!ticker || !isCategory(category)) {
    return NextResponse.json(
      { detail: "Invalid ticker or category" },
      { status: 400, headers: { "cache-control": "private, no-store" } }
    );
  }

  const auth = await verifyAdmin(req, ticker);
  if (!auth.ok) {
    const detail =
      auth.status === 403 ? "No autorizado" : auth.status === 401 ? "No autenticado" : "Verificación de acceso no disponible, intenta de nuevo";
    return NextResponse.json({ detail }, { status: auth.status, headers: { "cache-control": "private, no-store" } });
  }

  const content = await loadLocalContent(ticker, category);
  return NextResponse.json(content, { headers: { "cache-control": "private, no-store" } });
}
