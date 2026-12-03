"use client";

// Redirect shim — 2026-12-03 P0 audit (Diego: "ninguna ruta... puede
// recuperar la versión antigua"). This route used to render the OLD
// RiesgosPreview component directly, with no auth/env gate — any real
// user could reach it by URL and see superseded UI. The real, current
// "Riesgos" phase lives at /subvaluadas/radar/[ticker]/riesgos-a-vigilar
// (VigilarRiesgosPreview). This shim exists only so an old bookmark/link
// to this path still lands somewhere real instead of 404ing or (worse)
// rendering stale UI.

import { use, useEffect } from "react";
import { useRouter } from "next/navigation";

export default function RiesgosPreviewRedirect({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker } = use(params);
  const router = useRouter();
  useEffect(() => {
    router.replace(`/subvaluadas/radar/${ticker.toUpperCase()}/riesgos-a-vigilar`);
  }, [router, ticker]);
  return null;
}
