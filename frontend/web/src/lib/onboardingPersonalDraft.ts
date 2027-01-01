// Diego, 2027-01-01 (step-02 production incident, Fase 3A — "no perder los
// campos que el usuario ya completó"): step 02 is the single riskiest point
// in onboarding to lose typed input — it's a form, not a single tap, and a
// dropped request there (network blip, the 2027-01-01 missing-column
// incident, a closed tab) previously meant retyping everything. None of
// these fields are sensitive on their own (no token, no password) and all
// of them are about to be sent to the server anyway — keeping a local
// draft until that succeeds is a safe, explicit exception to "don't store
// sensitive data locally".
export type PersonalDraft = {
  name: string;
  day: string;
  month: string;
  year: string;
  country: string;
  acceptedTerms: boolean;
  acceptedDisclaimer: boolean;
};

export function personalDraftKey(userId: string | null | undefined): string {
  return `onboarding_draft__${userId || "guest"}`;
}

export function loadPersonalDraft(userId: string | null | undefined): Partial<PersonalDraft> | null {
  try {
    const raw = localStorage.getItem(personalDraftKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function savePersonalDraft(userId: string | null | undefined, draft: PersonalDraft): void {
  try {
    localStorage.setItem(personalDraftKey(userId), JSON.stringify(draft));
  } catch {
    // Storage blocked (private mode, quota) or unavailable (SSR) — the
    // draft is a best-effort convenience, never a requirement to proceed.
  }
}

export function clearPersonalDraft(userId: string | null | undefined): void {
  try {
    localStorage.removeItem(personalDraftKey(userId));
  } catch {
    // ignore
  }
}
