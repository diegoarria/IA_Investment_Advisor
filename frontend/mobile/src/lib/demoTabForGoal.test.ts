import { demoTabForGoal, destinationForGoal } from "./onboardingGoalRouting";

// QA scenario 9 (mobile mirror of the web test): no captured pre-registration
// intent must fall back to the generic demo tab / destination, never force
// a goal-specific funnel the user never asked for.
describe("demoTabForGoal", () => {
  it("returns null for no prior intent", () => {
    expect(demoTabForGoal(null)).toBeNull();
  });
  it("maps each captured goal to its own demo tab", () => {
    expect(demoTabForGoal("company")).toBe("company");
    expect(demoTabForGoal("etf")).toBe("etf");
    expect(demoTabForGoal("portfolio")).toBe("portfolio");
  });
});

describe("destinationForGoal", () => {
  it("falls back to the home tab with no prior intent", () => {
    expect(destinationForGoal(null)).toBe("/(tabs)/home");
  });
  it("routes each captured goal to its own post-onboarding tab", () => {
    expect(destinationForGoal("company")).toBe("/(tabs)/oportunidades");
    expect(destinationForGoal("etf")).toBe("/etf");
    expect(destinationForGoal("portfolio")).toBe("/(tabs)/patrimonio");
  });
});
