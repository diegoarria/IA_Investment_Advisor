// Nuvos Radar Mobile — Industria (Fase 5: contenido real, usando
// company-diagnostic + qualitative-content — ver
// EntenderIndustriaContent.tsx para la lógica/datos reales que se
// muestran). El shell + navegación + estados de disponibilidad
// financieros siguen viviendo en RadarPhaseScreen.tsx (Fase 2, sin
// tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { EntenderIndustriaContent } from "../../../../src/components/subvaluadas/EntenderIndustriaContent";

export default function RadarEntenderIndustriaScreen() {
  return <RadarPhaseScreen phase="entender-industria" renderFull={(data) => <EntenderIndustriaContent data={data} />} />;
}
