// Server Component: runs the real admin gate (see
// src/lib/radarPreviewAdminGate.tsx) before anything renders, then hands
// off to ResumenPreviewClient.tsx for the actual UI. Split out of one
// client component specifically so this route's admin gate doesn't rely
// on a shared layout.tsx at the [ticker]/ segment level — that would
// also catch sibling routes like construir-tesis/, which must stay open
// to normal users (see Diego, 2026-11-18).
import { renderRadarPreviewGate } from "@/lib/radarPreviewAdminGate";
import ResumenPreviewClient from "./ResumenPreviewClient";

export default async function ResumenPreviewPage({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker: rawTicker } = await params;
  const ticker = rawTicker.toUpperCase();

  const denied = await renderRadarPreviewGate(ticker);
  if (denied) return denied;

  return <ResumenPreviewClient ticker={ticker} />;
}
