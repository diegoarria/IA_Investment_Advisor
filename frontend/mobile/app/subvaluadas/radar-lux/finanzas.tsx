import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxFinanzas } from "../../../src/components/subvaluadas/luxproto/LuxFinanzas";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxFinanzasScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="finanzas">
      <LuxFinanzas colors={colors} />
    </LuxScreen>
  );
}
