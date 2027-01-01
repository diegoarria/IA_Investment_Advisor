// Nuvos Plus — Fase 5 (2027-01-01): Portfolio Lab se consolidó dentro de
// Portfolio X-Ray como la pestaña "Exposición y costos" (paridad con
// frontend/web/src/app/etf/lab/page.tsx, que hace lo mismo en web). Esta
// pantalla solo redirige para que ningún enlace/navegación antigua a
// /etf/lab se rompa.
import { useEffect } from "react";
import { router } from "expo-router";

export default function EtfLabRedirect() {
  useEffect(() => {
    router.replace({ pathname: "/etf/xray", params: { tab: "lab" } } as any);
  }, []);
  return null;
}
