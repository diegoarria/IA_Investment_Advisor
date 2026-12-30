// Nuvos Radar Mobile — Conocer a quienes dirigen (Fase 7: contenido
// real, usando qualitative-content — ver ConocerLiderazgoContent.tsx
// para la lógica/datos reales que se muestran). El shell + navegación
// + estados de disponibilidad financieros siguen viviendo en
// RadarPhaseScreen.tsx (Fase 2, sin tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { ConocerLiderazgoContent } from "../../../../src/components/subvaluadas/ConocerLiderazgoContent";

export default function RadarLiderazgoScreen() {
  return <RadarPhaseScreen phase="conocer-liderazgo" renderFull={(data) => <ConocerLiderazgoContent data={data} />} />;
}
