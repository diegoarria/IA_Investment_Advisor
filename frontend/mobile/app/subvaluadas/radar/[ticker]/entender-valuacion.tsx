// Nuvos Radar Mobile — Entender la valuación (Fase 10: contenido real,
// usando exclusivamente company-diagnostic — ver
// EntenderValuacionContent.tsx para la lógica/datos reales que se
// muestran). El shell + navegación + estados de disponibilidad
// financieros siguen viviendo en RadarPhaseScreen.tsx (Fase 2, sin
// tocar). Esta es la octava y última vista del Radar — no se
// implementa ninguna fase adicional después de esta.
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { EntenderValuacionContent } from "../../../../src/components/subvaluadas/EntenderValuacionContent";

export default function RadarValuacionScreen() {
  return <RadarPhaseScreen phase="entender-valuacion" renderFull={(data) => <EntenderValuacionContent data={data} />} />;
}
