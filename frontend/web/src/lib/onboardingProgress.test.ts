import { describe, it, expect } from "vitest";
import {
  resumeStep,
  isStepDone,
  withStepMarked,
  withOnboardingObjective,
  getOnboardingObjective,
} from "./onboardingProgress";
import type { UserProfile } from "./types";

function profile(overrides: Partial<UserProfile> = {}): UserProfile {
  return {
    id: "1", user_id: "u1", name: "Diego", birth_date: "1990-01-01",
    monthly_income: "", monthly_contribution: "", risk_tolerance: "moderate",
    quiz_answers: {}, created_at: "now", updated_at: "now",
    ...overrides,
  };
}

describe("resumeStep", () => {
  it("sends a brand-new user (no profile row) to welcome", () => {
    expect(resumeStep(null)).toBe("welcome");
  });

  it("sends a just-created profile (step 02 done, nothing else) to goals", () => {
    expect(resumeStep(profile())).toBe("goals");
  });

  it("resumes at tools once goals is answered", () => {
    const p = profile({ quiz_answers: { onboarding_goal: "learn_analyze" } });
    expect(resumeStep(p)).toBe("tools");
  });

  it("resumes at demo once tools was seen", () => {
    const p = profile({
      quiz_answers: { onboarding_goal: "learn_analyze", onboarding_steps_done: ["goals", "tools"] },
    });
    expect(resumeStep(p)).toBe("demo");
  });

  it("resumes at broker once demo was seen", () => {
    const p = profile({
      quiz_answers: { onboarding_goal: "learn_analyze", onboarding_steps_done: ["goals", "tools", "demo"] },
    });
    expect(resumeStep(p)).toBe("broker");
  });

  it("resumes at plan once broker step was answered (including an explicit skip)", () => {
    const p = profile({
      quiz_answers: {
        onboarding_goal: "learn_analyze",
        onboarding_steps_done: ["goals", "tools", "demo", "broker"],
      },
    });
    expect(resumeStep(p)).toBe("plan");
  });

  it("never resumes at done — route-fix logic owns redirecting a completed account", () => {
    const p = profile({
      onboarding_completed_at: "2027-01-01T00:00:00Z",
      quiz_answers: {
        onboarding_goal: "learn_analyze",
        onboarding_steps_done: ["goals", "tools", "demo", "broker", "plan"],
      },
    });
    expect(resumeStep(p)).toBe("plan");
  });
});

describe("withStepMarked", () => {
  it("preserves unrelated quiz_answers keys (e.g. the risk quiz's q1-q5)", () => {
    const p = profile({ quiz_answers: { q1: "a", q3: "c" } });
    const patch = withStepMarked(p, "tools");
    expect(patch.quiz_answers).toMatchObject({ q1: "a", q3: "c" });
    expect(patch.quiz_answers.onboarding_steps_done).toEqual(["tools"]);
  });

  it("appends without duplicating an already-marked step", () => {
    const p = profile({ quiz_answers: { onboarding_steps_done: ["tools"] } });
    const patch = withStepMarked(p, "tools");
    expect(patch.quiz_answers.onboarding_steps_done).toEqual(["tools"]);
  });
});

describe("withOnboardingObjective", () => {
  it("sets the objective and marks goals done in one merged patch, without touching other keys", () => {
    const p = profile({ quiz_answers: { q1: "a" } });
    const patch = withOnboardingObjective(p, "improve_decisions");
    expect(patch.quiz_answers).toMatchObject({ q1: "a", onboarding_goal: "improve_decisions" });
    expect(patch.quiz_answers.onboarding_steps_done).toEqual(["goals"]);
    expect(getOnboardingObjective({ ...p, quiz_answers: patch.quiz_answers })).toBe("improve_decisions");
  });
});

describe("isStepDone", () => {
  it("personal is never done before a profile row exists", () => {
    expect(isStepDone(null, "personal")).toBe(false);
  });

  it("broker counts an explicit skip (no has_broker value) as done via the marker", () => {
    const p = profile({ has_broker: null as unknown as boolean, quiz_answers: { onboarding_steps_done: ["broker"] } });
    expect(isStepDone(p, "broker")).toBe(true);
  });
});
