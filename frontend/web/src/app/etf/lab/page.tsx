"use client";

// Nuvos Plus — Fase 4 (2027-01-01): Portfolio Lab se consolidó dentro de
// Portfolio X-Ray como la pestaña "Exposición y costos (ETFs)" — misma
// pantalla (PortfolioLabScreen sin cambios), distinta ruta de entrada.
// Esta página solo redirige para que ningún enlace/marcador antiguo a
// /etf/lab se rompa.

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export default function EtfLabPage() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/etf/xray?tab=lab");
  }, [router]);
  return null;
}
