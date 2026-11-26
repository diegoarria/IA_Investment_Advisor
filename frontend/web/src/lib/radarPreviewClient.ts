// Client-side counterpart to loadLocalContent.ts — the 5 Nuvos Radar
// preview routes call this (never loadLocalContent directly) so the
// draft JSON never rides along in a client-shipped JS chunk. This just
// calls the admin-gated server route; all real authorization happens
// there (src/app/api/radar-preview-content/route.ts), not here.
"use client";

export type LocalContentCategory = "business" | "leadership" | "industry";

/** Returns the fixture, or null on 401/403/404/network error — never throws. */
export async function fetchLocalPreviewContent(ticker: string, category: LocalContentCategory): Promise<unknown | null> {
  try {
    const res = await fetch(
      `/api/radar-preview-content?ticker=${encodeURIComponent(ticker)}&category=${category}`,
      { credentials: "include", cache: "no-store" }
    );
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}
