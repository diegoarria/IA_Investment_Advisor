import AsyncStorage from "@react-native-async-storage/async-storage";

// Diego, 2027-01-01 (step-02 production incident, Fase 3A — "no perder los
// campos que el usuario ya completó"): step 02 is the single riskiest point
// in onboarding to lose typed input — it's a form, not a single tap, and a
// dropped request there (network blip, a closed app) previously meant
// retyping everything. None of these fields are sensitive on their own (no
// token, no password) and all of them are about to be sent to the server
// anyway — keeping a local draft until that succeeds is a safe, explicit
// exception to "don't store sensitive data locally".
// Mirror of the web app's onboardingPersonalDraft.ts — keep both in sync.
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

export async function loadPersonalDraft(userId: string | null | undefined): Promise<Partial<PersonalDraft> | null> {
  try {
    const raw = await AsyncStorage.getItem(personalDraftKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export async function savePersonalDraft(userId: string | null | undefined, draft: PersonalDraft): Promise<void> {
  try {
    await AsyncStorage.setItem(personalDraftKey(userId), JSON.stringify(draft));
  } catch {
    // Storage blocked/unavailable — the draft is a best-effort convenience,
    // never a requirement to proceed.
  }
}

export async function clearPersonalDraft(userId: string | null | undefined): Promise<void> {
  try {
    await AsyncStorage.removeItem(personalDraftKey(userId));
  } catch {
    // ignore
  }
}
