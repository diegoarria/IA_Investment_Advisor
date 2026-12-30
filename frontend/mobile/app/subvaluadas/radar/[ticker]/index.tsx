// Nuvos Radar Mobile — Resumen (Fase 3: contenido real, usando el
// payload existente de `company-diagnostic` — ver ResumenContent.tsx
// para la lógica/datos reales que se muestran). El shell + navegación +
// estados de disponibilidad siguen viviendo en RadarPhaseScreen.tsx
// (Fase 2, sin tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { ResumenContent } from "../../../../src/components/subvaluadas/ResumenContent";

export default function RadarResumenScreen() {
  return <RadarPhaseScreen phase="resumen" renderFull={(data) => <ResumenContent data={data} />} />;
}
