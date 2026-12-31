import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxValuacion } from "../../../src/components/subvaluadas/luxproto/LuxValuacion";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxValuacionScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="valuacion">
      <LuxValuacion colors={colors} />
    </LuxScreen>
  );
}
