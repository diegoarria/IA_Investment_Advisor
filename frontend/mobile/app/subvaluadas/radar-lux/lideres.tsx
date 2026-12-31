import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxLideres } from "../../../src/components/subvaluadas/luxproto/LuxLideres";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxLideresScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="lideres">
      <LuxLideres colors={colors} />
    </LuxScreen>
  );
}
