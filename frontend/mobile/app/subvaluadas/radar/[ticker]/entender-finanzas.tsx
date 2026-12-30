// Nuvos Radar Mobile — Entender las finanzas (Fase 9: contenido real,
// usando exclusivamente company-diagnostic — ver
// EntenderFinanzasContent.tsx para la lógica/datos reales que se
// muestran). El shell + navegación + estados de disponibilidad
// financieros siguen viviendo en RadarPhaseScreen.tsx (Fase 2, sin
// tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { EntenderFinanzasContent } from "../../../../src/components/subvaluadas/EntenderFinanzasContent";

export default function RadarFinanzasScreen() {
  return <RadarPhaseScreen phase="entender-finanzas" renderFull={(data) => <EntenderFinanzasContent data={data} />} />;
}
