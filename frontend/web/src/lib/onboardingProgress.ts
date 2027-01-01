// 8-step onboarding redesign (2027-01) — persistence/resume layer.
//
// Diego's brief required: (a) no new migrations/columns if existing ones
// suffice, (b) save progress so an abandoned onboarding resumes where it
// left off instead of repeating already-answered questions, (c) keep this
// identical on web and mobile (this file is mirrored, not shared code,
// since the two apps don't share a package — see
// frontend/mobile/src/lib/onboardingProgress.ts and keep both in sync).
//
// Design: rather than add a new "current step" column, progress is
// DERIVED from data already on the profile row, plus one small marker
// list stored inside the existing, already-freeform `quiz_answers` JSON
// column (used the same way the risk-quiz screens already use it —
// profile/page.tsx has spread+overwrite of quiz_answers as the
// established pattern in this codebase). No backend change needed beyond
// what create_profile/update_profile already accept.
//
// `quiz_answers.onboarding_goal` — step 03's EDUCATIONAL objective
// ("Aprender a analizar empresas" / "Mejorar mis decisiones de inversión"
// / "Profundizar mis conocimientos"). Deliberately NOT the same thing as
// the pre-registration browsing intent (portfolio/company/etf) tracked in
// onboardingAnalytics.ts's localStorage-only OnboardingGoal — Diego was
// explicit these must stay separate concepts ("no mezclar ambos
// conceptos"). It's also not the existing `investment_goal` column,
// which means something else entirely (a financial goal like
// retirement/growth, read by Arthur/decision_engine) — reusing it here
// would silently corrupt that unrelated signal.
//
// `quiz_answers.onboarding_steps_done` — string[] of step keys the user
// has already passed (including explicitly skipped ones), so a purely
// visual step with no field of its own (Herramientas, the demo, Planes)
// still has something to check on return.
import type { UserProfile } from "./types";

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
  if (step === "welcome") return true; // implicit — reaching any later step means welcome was passed
  if (step === "personal") return !!profile.birth_date; // the one real field step 02 always sets
  if (step === "goals") return !!getOnboardingObjective(profile) || doneStepsOf(profile).has("goals");
  if (step === "done") return !!profile.onboarding_completed_at;
  return doneStepsOf(profile).has(step);
}

/** Where a user landing on the onboarding route should resume — the
 * first not-yet-done step in order. Never "done" itself: the route-fix
 * work (priority 6) is responsible for redirecting a completed account
 * to Home before it ever reaches this logic. */
export function resumeStep(profile: UserProfile | null | undefined): OnboardingStepKey {
  if (!profile) return "welcome";
  for (const step of ONBOARDING_STEP_ORDER) {
    if (step === "done") continue;
    if (!isStepDone(profile, step)) return step;
  }
  return "plan"; // everything but the final "Comenzar a explorar Nuvos" tap is done
}

/** Merges `step` into quiz_answers.onboarding_steps_done without
 * disturbing any other key already in that dict (q1-q5 risk-quiz
 * answers, a future step's own marker, etc.) — a plain overwrite would
 * silently wipe those, since PUT /profile replaces quiz_answers whole. */
export function withStepMarked(
  profile: UserProfile | null | undefined,
  step: OnboardingStepKey,
): { quiz_answers: Record<string, unknown> } {
  const existing = quizAnswers(profile);
  const done = doneStepsOf(profile);
  done.add(step);
  return { quiz_answers: { ...existing, [STEPS_DONE_KEY]: Array.from(done) } };
}

/** Step 03's payload: sets the educational objective AND marks "goals"
 * done in the same merged quiz_answers dict (one PUT, not two). */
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
