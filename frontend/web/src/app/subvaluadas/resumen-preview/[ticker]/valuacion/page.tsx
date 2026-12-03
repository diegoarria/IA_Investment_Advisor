"use client";

// Redirect shim — 2026-12-03 P0 audit (Diego: "ninguna ruta... puede
// recuperar la versión antigua"). This route used to render the OLD
// ValuacionPreview component directly, with no auth/env gate — any real
// user could reach it by URL and see superseded UI. The real, current
// "Valuación" phase lives at /subvaluadas/radar/[ticker]/entender-valuacion
// (EntenderValuacionPreview). This shim exists only so an old bookmark/
// link to this path still lands somewhere real instead of 404ing or
// (worse) rendering stale UI.

import { use, useEffect } from "react";
import { useRouter } from "next/navigation";

export default function ValuacionPreviewRedirect({ params }: { params: Promise<{ ticker: string }> }) {
  const { ticker } = use(params);
  const router = useRouter();
  useEffect(() => {
    router.replace(`/subvaluadas/radar/${ticker.toUpperCase()}/entender-valuacion`);
  }, [router, ticker]);
  return null;
}
