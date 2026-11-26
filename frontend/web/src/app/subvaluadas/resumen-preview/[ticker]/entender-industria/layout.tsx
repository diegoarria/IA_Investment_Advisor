// Server-side admin gate for this one route only — see
// src/lib/radarPreviewAdminGate.tsx. Scoped to this folder, so it never
// affects sibling routes like construir-tesis/.
import { renderRadarPreviewGate } from "@/lib/radarPreviewAdminGate";

export default async function EntenderIndustriaLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ ticker: string }>;
}) {
  const { ticker } = await params;
  const denied = await renderRadarPreviewGate(ticker.toUpperCase());
  return denied ?? <>{children}</>;
}
