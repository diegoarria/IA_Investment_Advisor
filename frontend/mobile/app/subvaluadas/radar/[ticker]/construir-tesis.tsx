// Nuvos Radar Mobile — Mi tesis / Tesis de inversión (Fase 8: wizard
// guiado real, SIN persistencia — ver ConstruirTesisContent.tsx para
// el alcance exacto y la decisión explícita de no usar radarThesisApi
// ni implementar tesis personales/migración 127 en esta entrega). El
// shell + navegación + estados de disponibilidad financieros siguen
// viviendo en RadarPhaseScreen.tsx (Fase 2, sin tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { ConstruirTesisContent } from "../../../../src/components/subvaluadas/ConstruirTesisContent";

export default function RadarTesisScreen() {
  return <RadarPhaseScreen phase="construir-tesis" renderFull={(data) => <ConstruirTesisContent data={data} />} />;
}
