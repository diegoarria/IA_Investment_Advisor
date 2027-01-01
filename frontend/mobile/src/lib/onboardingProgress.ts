// 8-step onboarding redesign (2027-01) — persistence/resume layer.
// Mirror of frontend/web/src/lib/onboardingProgress.ts — keep both in
// sync; mobile and web don't share a package, so this is duplicated on
// purpose rather than imported cross-project. See that file's header
// comment for the full design rationale (no new migration/column,
// progress derived from existing fields + one marker list reusing the
// already-freeform quiz_answers JSON column).
import type { UserProfile } from "./profileStore";

export type OnboardingStepKey =
  | "welcome"
  | "personal"
  | "goals"
  | "tools"
  | "demo"
  | "broker"
  | "plan"
  | "done";

export const ONBOARDING_STEP_ORDER: OnboardingStepKey[] = [
  "welcome", "personal", "goals", "tools", "demo", "broker", "plan", "done",
];

export type OnboardingObjective = "learn_analyze" | "improve_decisions" | "deepen_knowledge";

const GOAL_KEY = "onboarding_goal";
const STEPS_DONE_KEY = "onboarding_steps_done";

function quizAnswers(profile: UserProfile | null | undefined): Record<string, unknown> {
  return (profile?.quiz_answers ?? {}) as Record<string, unknown>;
}

function doneStepsOf(profile: UserProfile | null | undefined): Set<OnboardingStepKey> {
  const raw = quizAnswers(profile)[STEPS_DONE_KEY];
  return new Set(Array.isArray(raw) ? (raw as OnboardingStepKey[]) : []);
}

export function getOnboardingObjective(profile: UserProfile | null | undefined): OnboardingObjective | null {
  const val = quizAnswers(profile)[GOAL_KEY];
  return typeof val === "string" ? (val as OnboardingObjective) : null;
}

export function isStepDone(profile: UserProfile | null | undefined, step: OnboardingStepKey): boolean {
  if (!profile) return false;
  if (step === "welcome") return true;
  if (step === "personal") return !!profile.birth_date;
  if (step === "goals") return !!getOnboardingObjective(profile) || doneStepsOf(profile).has("goals");
  if (step === "done") return !!profile.onboarding_completed_at;
  return doneStepsOf(profile).has(step);
}

export function resumeStep(profile: UserProfile | null | undefined): OnboardingStepKey {
  if (!profile) return "welcome";
  for (const step of ONBOARDING_STEP_ORDER) {
    if (step === "done") continue;
    if (!isStepDone(profile, step)) return step;
  }
  return "plan";
}

export function withStepMarked(
  profile: UserProfile | null | undefined,
  step: OnboardingStepKey,
): { quiz_answers: Record<string, unknown> } {
  const existing = quizAnswers(profile);
  const done = doneStepsOf(profile);
  done.add(step);
  return { quiz_answers: { ...existing, [STEPS_DONE_KEY]: Array.from(done) } };
}

export function withOnboardingObjective(
  profile: UserProfile | null | undefined,
  objective: OnboardingObjective,
): { quiz_answers: Record<string, unknown> } {
  const existing = quizAnswers(profile);
  const done = doneStepsOf(profile);
  done.add("goals");
  return {
    quiz_answers: { ...existing, [GOAL_KEY]: objective, [STEPS_DONE_KEY]: Array.from(done) },
  };
}
