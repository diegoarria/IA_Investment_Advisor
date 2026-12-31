import { LuxScreen } from "../../../src/components/subvaluadas/luxproto/LuxScreen";
import { LuxRiesgos } from "../../../src/components/subvaluadas/luxproto/LuxRiesgos";
import { useTheme } from "../../../src/lib/ThemeContext";
import { luxColorsFor } from "../../../src/components/subvaluadas/luxproto/luxTheme";

export default function RadarLuxRiesgosScreen() {
  const { isDark } = useTheme();
  const colors = luxColorsFor(isDark);
  return (
    <LuxScreen active="riesgos">
      <LuxRiesgos colors={colors} />
    </LuxScreen>
  );
}
