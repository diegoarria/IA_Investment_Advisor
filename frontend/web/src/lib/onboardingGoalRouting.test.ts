import { describe, it, expect } from "vitest";
import { demoTabForGoal, destinationForGoal } from "./onboardingGoalRouting";

// QA scenario 9: "Usuario que completa el onboarding sin intención previa de
// navegación" — a visitor who never clicked a goal-specific marketing CTA
// (no pre-registration intent captured) must land on the generic demo tab
// and the generic post-onboarding destination, never be forced into one of
// the three goal-specific funnels.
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
  it("falls back to /home with no prior intent", () => {
    expect(destinationForGoal(null)).toBe("/home");
  });
  it("routes each captured goal to its own post-onboarding page", () => {
    expect(destinationForGoal("company")).toBe("/subvaluadas");
    expect(destinationForGoal("etf")).toBe("/etf");
    expect(destinationForGoal("portfolio")).toBe("/portfolio");
  });
});
