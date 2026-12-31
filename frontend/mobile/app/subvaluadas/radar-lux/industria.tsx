import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxIndustria } from "../../../src/components/subvaluadas/luxproto/LuxIndustria";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxIndustriaScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="industria">
      <LuxIndustria colors={colors} />
    </LuxScreen>
  );
}
