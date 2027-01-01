import { describe, it, expect, beforeEach } from "vitest";
import {
  personalDraftKey,
  loadPersonalDraft,
  savePersonalDraft,
  clearPersonalDraft,
  type PersonalDraft,
} from "./onboardingPersonalDraft";

const draft: PersonalDraft = {
  name: "Ana",
  day: "19",
  month: "4",
  year: "2005",
  country: "mx",
  acceptedTerms: true,
  acceptedDisclaimer: true,
};

beforeEach(() => {
  localStorage.clear();
});

describe("personalDraftKey", () => {
  it("scopes the key to the user id", () => {
    expect(personalDraftKey("u1")).toBe("onboarding_draft__u1");
  });

  it("falls back to 'guest' for a missing user id", () => {
    expect(personalDraftKey(null)).toBe("onboarding_draft__guest");
    expect(personalDraftKey(undefined)).toBe("onboarding_draft__guest");
  });
});

describe("savePersonalDraft / loadPersonalDraft round-trip", () => {
  it("returns exactly what was saved, scoped by user id", () => {
    savePersonalDraft("u1", draft);
    expect(loadPersonalDraft("u1")).toEqual(draft);
  });

  it("does not leak a draft across different user ids", () => {
    savePersonalDraft("u1", draft);
    expect(loadPersonalDraft("u2")).toBeNull();
  });

  it("returns null when nothing was ever saved", () => {
    expect(loadPersonalDraft("nobody")).toBeNull();
  });

  it("returns null for corrupted JSON instead of throwing", () => {
    localStorage.setItem(personalDraftKey("u1"), "{not json");
    expect(loadPersonalDraft("u1")).toBeNull();
  });
});

describe("clearPersonalDraft", () => {
  it("removes a previously saved draft", () => {
    savePersonalDraft("u1", draft);
    clearPersonalDraft("u1");
    expect(loadPersonalDraft("u1")).toBeNull();
  });

  it("is a no-op when there is nothing to clear", () => {
    expect(() => clearPersonalDraft("nobody")).not.toThrow();
  });
});
