// Nuvos Radar Mobile — prototipo "Institutional Luxury" (2026-12-30).
// Árbol de rutas aislado, NO enlazado desde ninguna navegación real —
// mismo patrón que Web's /subvaluadas/resumen-preview/ (dev-only, no
// alcanzable por usuarios reales). Abrir con el deep link que Expo Go
// imprime al correr `npx expo start`, agregando
// "/--/subvaluadas/radar-lux".
import { Stack } from "expo-router";

export default function RadarLuxLayout() {
  return <Stack screenOptions={{ headerShown: false }} />;
}
