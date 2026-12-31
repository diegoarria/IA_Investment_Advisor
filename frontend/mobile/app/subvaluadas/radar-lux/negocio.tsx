import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxNegocio } from "../../../src/components/subvaluadas/luxproto/LuxNegocio";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxNegocioScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="negocio">
      <LuxNegocio colors={colors} />
    </LuxScreen>
  );
}
