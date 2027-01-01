import type { OnboardingGoal } from "./onboardingAnalytics";

export type DemoTab = "arthur" | "company" | "portfolio" | "etf" | "academy";

export function demoTabForGoal(goal: OnboardingGoal | null): DemoTab | null {
  if (goal === "company") return "company";
  if (goal === "etf") return "etf";
  if (goal === "portfolio") return "portfolio";
  return null;
}

export function destinationForGoal(goal: OnboardingGoal | null): string {
  if (goal === "company") return "/subvaluadas";
  if (goal === "etf") return "/etf";
  if (goal === "portfolio") return "/portfolio";
  return "/home";
}
