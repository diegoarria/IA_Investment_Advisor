// Nuvos Radar Mobile — Riesgos a vigilar (Fase 6: contenido real,
// usando qualitative-content — ver RiesgosAVigilarContent.tsx para la
// lógica/datos reales que se muestran). El shell + navegación + estados
// de disponibilidad financieros siguen viviendo en RadarPhaseScreen.tsx
// (Fase 2, sin tocar).
import { RadarPhaseScreen } from "../../../../src/components/subvaluadas/RadarPhaseScreen";
import { RiesgosAVigilarContent } from "../../../../src/components/subvaluadas/RiesgosAVigilarContent";

export default function RadarRiesgosScreen() {
  return <RadarPhaseScreen phase="riesgos-a-vigilar" renderFull={(data) => <RiesgosAVigilarContent data={data} />} />;
}
