// Nuvos Radar Mobile — Modelo de negocio (Fase 4: contenido real,
// usando company-diagnostic + qualitative-content — ver
// EntenderNegocioContent.tsx para la lógica/datos reales que se
// muestran). El shell + navegación + estados de disponibilidad
// financieros siguen viviendo en RadarPhaseScreen.tsx (Fase 2, sin
// tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { EntenderNegocioContent } from "../../../../src/components/subvaluadas/EntenderNegocioContent";

export default function RadarEntenderNegocioScreen() {
  return <RadarPhaseScreen phase="entender-negocio" renderFull={(data) => <EntenderNegocioContent data={data} />} />;
}
