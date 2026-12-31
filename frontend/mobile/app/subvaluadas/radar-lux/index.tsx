import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxResumen } from "../../../src/components/subvaluadas/luxproto/LuxResumen";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxResumenScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="resumen">
      <LuxResumen colors={colors} />
    </LuxScreen>
  );
}
