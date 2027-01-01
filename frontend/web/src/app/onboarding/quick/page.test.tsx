// Fase 6 QA matrix (2027-01-01 step-02 production incident brief) — the
// 8-step onboarding flow's client-observable scenarios. Backend-only
// scenarios (raw 500/503 degrading to a translated 503, idempotent
// create/complete-onboarding) are covered in
// backend/tests/test_onboarding_qa_matrix.py; this file covers what a
// user actually sees: normal signup, transient-error retry, double-tap
// protection, draft persistence across a dropped request, client-side
// validation gates, and resume-from-existing-profile.
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const pushMock = vi.fn();
const createMock = vi.fn();
const updateMock = vi.fn();
const getMock = vi.fn();
const completeOnboardingMock = vi.fn();

function makeT() {
  const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  const COUNTRIES = { mx: "México", us: "Estados Unidos" };
  return (key: string, opts?: Record<string, unknown>) => {
    if (opts && (opts as { returnObjects?: boolean }).returnObjects) {
      if (key === "onboarding.months") return MONTHS;
      if (key === "onboarding.countries") return COUNTRIES;
      return [];
    }
    return key;
  };
}

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: makeT(), i18n: { language: "es" } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
}));
vi.mock("@/lib/api", () => ({
  profile: {
    create: (...args: unknown[]) => createMock(...args),
    update: (...args: unknown[]) => updateMock(...args),
    get: (...args: unknown[]) => getMock(...args),
    completeOnboarding: (...args: unknown[]) => completeOnboardingMock(...args),
  },
  market: { analyzeScreenshot: vi.fn() },
}));
vi.mock("@/lib/store", () => ({
  useProfileStore: () => ({ setProfile: vi.fn() }),
  useAuthStore: () => ({ isAuthenticated: true, authRestoring: false, userId: "u1" }),
  useLanguageStore: () => ({ language: "es" }),
  useChatStore: { getState: () => ({ createSession: vi.fn(), addMessage: vi.fn() }) },
  useSubscriptionStore: { getState: () => ({ fetchStatus: vi.fn() }) },
}));
vi.mock("@/lib/portfolioStore", () => ({
  usePortfolioStore: (selector: (s: { addPosition: () => void }) => unknown) => selector({ addPosition: vi.fn() }),
}));
vi.mock("@/lib/onboardingAnalytics", () => ({
  readOnboardingGoal: () => null,
  clearOnboardingGoal: vi.fn(),
  checkOnboardingActivation: vi.fn(),
}));
vi.mock("@/components/BrokerConnectModal", () => ({ default: () => null }));
vi.mock("@/components/EmailImportCard", () => ({ default: () => null }));
vi.mock("@/components/PricingModal", () => ({ default: () => null }));
vi.mock("@/components/marketing/EcosystemDemo", () => ({
  ArthurDemo: () => null, FairValueDemo: () => null, PortfolioXRayDemo: () => null,
  EtfLookThroughDemo: () => null, AcademyDemo: () => null,
}));

import OnboardingQuickPage from "./page";

function baseProfile(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "p1", user_id: "u1", name: "Inversor", birth_date: "", monthly_income: "",
    monthly_contribution: "", risk_tolerance: "moderate", quiz_answers: {},
    country: null, created_at: "2027-01-01T00:00:00Z", updated_at: "2027-01-01T00:00:00Z",
    ...overrides,
  };
}

function http(status: number, detail?: unknown) {
  const err = new Error("http error") as Error & { response?: { status: number; data?: { detail?: unknown } } };
  err.response = { status, data: detail !== undefined ? { detail } : undefined };
  return err;
}

function networkError() {
  // axios network/timeout errors have no `response` at all.
  return new Error("Network Error");
}

async function fillValidPersonalForm(user: ReturnType<typeof userEvent.setup>, container: HTMLElement) {
  const selects = container.querySelectorAll("select");
  await user.selectOptions(selects[0], "19");
  await user.selectOptions(selects[1], "4");
  await user.selectOptions(selects[2], "2000");
  await user.selectOptions(selects[3], "mx");
  const checkboxDivs = container.querySelectorAll("label > div");
  await user.click(checkboxDivs[0]);
  await user.click(checkboxDivs[1]);
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => cleanup());

describe("Scenario 1 — normal signup", () => {
  it("welcome → personal → submit succeeds → advances to goals", async () => {
    getMock.mockRejectedValue(http(404));
    createMock.mockResolvedValue({ data: baseProfile({ birth_date: "2000-04-19", country: "mx" }) });
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => expect(screen.getByText("onboarding8.welcome.title")).toBeInTheDocument());
    await user.click(screen.getByText("onboarding8.welcome.cta"));

    await waitFor(() => expect(screen.getByText("onboarding8.personal.title")).toBeInTheDocument());
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    await waitFor(() => expect(screen.getByText("onboarding8.goals.title")).toBeInTheDocument());
    expect(createMock).toHaveBeenCalledTimes(1);
  });
});

describe("Scenario 2 — backend 500/503 on submit", () => {
  it("a persistent 503 honestly says the data is kept locally, never the raw backend error", async () => {
    getMock.mockRejectedValue(http(404));
    createMock.mockRejectedValue(http(503));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    // Fase 4: a transient failure must say the data is kept, not the
    // generic "couldn't save" — it genuinely is, via the autosave draft.
    await waitFor(() => expect(screen.getByText("onboarding8.errorTransientKeptLocally")).toBeInTheDocument(), { timeout: 5000 });
    // Still on "personal" — a failed save never silently advances.
    expect(screen.getByText("onboarding8.personal.title")).toBeInTheDocument();
  }, 10000);

  it("a raw 'Internal Server Error' string from the backend is filtered, never shown verbatim", async () => {
    getMock.mockRejectedValue(http(404));
    createMock.mockRejectedValue(http(400, "Internal Server Error"));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    // A definitive, non-transient 4xx is a validation error, not a
    // connection problem — distinct copy from the transient-retry case.
    await waitFor(() => expect(screen.getByText("onboarding8.errorValidation")).toBeInTheDocument());
    expect(screen.queryByText("Internal Server Error")).not.toBeInTheDocument();
  });
});

describe("Scenarios 3/4 — timeout / lost internet", () => {
  it("retries a no-response (network/timeout) failure and succeeds on a later attempt", async () => {
    getMock.mockRejectedValue(http(404));
    createMock
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce({ data: baseProfile({ birth_date: "2000-04-19", country: "mx" }) });
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    await waitFor(() => expect(screen.getByText("onboarding8.goals.title")).toBeInTheDocument(), { timeout: 5000 });
    expect(createMock).toHaveBeenCalledTimes(2);
  }, 10000);

  it("gives up after persistent no-response failures with the safe generic error", async () => {
    getMock.mockRejectedValue(http(404));
    createMock.mockRejectedValue(networkError());
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    await waitFor(() => expect(screen.getByText("onboarding8.errorTransientKeptLocally")).toBeInTheDocument(), { timeout: 5000 });
    expect(createMock).toHaveBeenCalledTimes(3); // initial + 2 retries, then gives up
  }, 10000);
});

describe("Fase 4 — error-state machine", () => {
  it("shows the honest 'retrying' banner while a transient failure is being retried, mid-flight", async () => {
    getMock.mockRejectedValue(http(404));
    createMock
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce({ data: baseProfile({ birth_date: "2000-04-19", country: "mx" }) });
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    // Between the first failed attempt and the (later) successful retry.
    await waitFor(() => expect(screen.getByText("onboarding8.retrying")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("onboarding8.goals.title")).toBeInTheDocument(), { timeout: 5000 });
  }, 10000);

  it("a 401 never shows its own error — the global session-expired banner already covers it", async () => {
    getMock.mockRejectedValue(http(404));
    createMock.mockRejectedValue(http(401));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);
    await user.click(screen.getByText("onboarding8.personal.continueButton"));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("onboarding8.errorGeneric")).not.toBeInTheDocument();
    expect(screen.queryByText("onboarding8.errorTransientKeptLocally")).not.toBeInTheDocument();
    expect(screen.queryByText("onboarding8.errorValidation")).not.toBeInTheDocument();
  });
});

describe("Scenario 5 — repeated taps", () => {
  it("a rapid double-tap on Continuar only fires one create request", async () => {
    getMock.mockRejectedValue(http(404));
    let resolveCreate: (v: unknown) => void;
    createMock.mockReturnValue(new Promise((r) => { resolveCreate = r; }));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    await fillValidPersonalForm(user, container);

    const button = screen.getByText("onboarding8.personal.continueButton");
    // Two taps back-to-back, before the first request resolves.
    await user.click(button);
    await user.click(button);

    expect(createMock).toHaveBeenCalledTimes(1);
    resolveCreate!({ data: baseProfile({ birth_date: "2000-04-19", country: "mx" }) });
    await waitFor(() => expect(screen.getByText("onboarding8.goals.title")).toBeInTheDocument());
  });
});

describe("Scenario 7 — return with pending (locally drafted) data", () => {
  it("restores name/birth date/country/consents from a local draft the server never received", async () => {
    localStorage.setItem(
      "onboarding_draft__u1",
      JSON.stringify({ name: "Ana", day: "19", month: "4", year: "2000", country: "mx", acceptedTerms: true, acceptedDisclaimer: true })
    );
    // Server-side profile has none of these yet — the earlier submit never landed.
    getMock.mockResolvedValue({ data: baseProfile({ birth_date: "", country: null, name: "Inversor" }) });
    const { container } = render(<OnboardingQuickPage />);

    await waitFor(() => screen.getByText("onboarding8.personal.title"));
    const selects = container.querySelectorAll("select");
    expect((selects[0] as HTMLSelectElement).value).toBe("19");
    expect((selects[1] as HTMLSelectElement).value).toBe("4");
    expect((selects[2] as HTMLSelectElement).value).toBe("2000");
    expect((selects[3] as HTMLSelectElement).value).toBe("mx");
    // The Continuar button reflects both consent checkboxes already restored.
    expect(screen.getByText("onboarding8.personal.continueButton")).not.toBeDisabled();
  });
});

describe("Scenarios 9/10/11 — client-side validation gates", () => {
  it("disables Continuar with no fields filled", async () => {
    getMock.mockRejectedValue(http(404));
    const user = userEvent.setup();
    render(<OnboardingQuickPage />);
    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));
    expect(screen.getByText("onboarding8.personal.continueButton")).toBeDisabled();
  });

  it("stays disabled with a calendar-invalid date (Feb 31) even with country and consents set", async () => {
    getMock.mockRejectedValue(http(404));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);
    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));

    const selects = container.querySelectorAll("select");
    await user.selectOptions(selects[0], "31"); // day
    await user.selectOptions(selects[1], "2");  // February — no 31st
    await user.selectOptions(selects[2], "2000");
    await user.selectOptions(selects[3], "mx");
    const checkboxDivs = container.querySelectorAll("label > div");
    await user.click(checkboxDivs[0]);
    await user.click(checkboxDivs[1]);

    expect(screen.getByText("onboarding8.personal.continueButton")).toBeDisabled();
  });

  it("stays disabled with a valid birth date and country but missing consents", async () => {
    getMock.mockRejectedValue(http(404));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);
    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));

    const selects = container.querySelectorAll("select");
    await user.selectOptions(selects[0], "19");
    await user.selectOptions(selects[1], "4");
    await user.selectOptions(selects[2], "2000");
    await user.selectOptions(selects[3], "mx");
    // Neither consent checkbox clicked.
    expect(screen.getByText("onboarding8.personal.continueButton")).toBeDisabled();
  });

  it("stays disabled with valid birth date and consents but no country selected", async () => {
    getMock.mockRejectedValue(http(404));
    const user = userEvent.setup();
    const { container } = render(<OnboardingQuickPage />);
    await waitFor(() => screen.getByText("onboarding8.welcome.title"));
    await user.click(screen.getByText("onboarding8.welcome.cta"));

    const selects = container.querySelectorAll("select");
    await user.selectOptions(selects[0], "19");
    await user.selectOptions(selects[1], "4");
    await user.selectOptions(selects[2], "2000");
    const checkboxDivs = container.querySelectorAll("label > div");
    await user.click(checkboxDivs[0]);
    await user.click(checkboxDivs[1]);

    expect(screen.getByText("onboarding8.personal.continueButton")).toBeDisabled();
  });
});

describe("Scenario 13 — existing profile with incomplete onboarding resumes mid-flow", () => {
  it("a profile with birth_date already set (step 02 done) resumes at goals, skipping personal", async () => {
    getMock.mockResolvedValue({ data: baseProfile({ birth_date: "2000-04-19", country: "mx" }) });
    render(<OnboardingQuickPage />);
    await waitFor(() => expect(screen.getByText("onboarding8.goals.title")).toBeInTheDocument());
    expect(screen.queryByText("onboarding8.personal.title")).not.toBeInTheDocument();
  });
});

describe("Scenario 12 — already-completed onboarding never re-shows any step", () => {
  it("redirects away instead of rendering welcome/personal/etc.", async () => {
    // jsdom logs (but doesn't throw) "Not implemented: navigation" for a
    // real href assignment — harmless stderr noise, not a test failure;
    // we only assert the component never rendered an onboarding step.
    getMock.mockResolvedValue({ data: baseProfile({ birth_date: "2000-04-19", country: "mx", onboarding_completed_at: "2027-01-01T00:00:00Z" }) });
    render(<OnboardingQuickPage />);

    await waitFor(() => expect(getMock).toHaveBeenCalled());
    expect(screen.queryByText("onboarding8.welcome.title")).not.toBeInTheDocument();
    expect(screen.queryByText("onboarding8.goals.title")).not.toBeInTheDocument();
  });
});

describe("Scenario 8 — expired session never shows any onboarding step", () => {
  it("an unauthenticated session redirects to '/' instead of rendering onboarding", async () => {
    vi.resetModules();
    vi.doMock("@/lib/store", () => ({
      useProfileStore: () => ({ setProfile: vi.fn() }),
      useAuthStore: () => ({ isAuthenticated: false, authRestoring: false, userId: null }),
      useLanguageStore: () => ({ language: "es" }),
      useChatStore: { getState: () => ({ createSession: vi.fn(), addMessage: vi.fn() }) },
      useSubscriptionStore: { getState: () => ({ fetchStatus: vi.fn() }) },
    }));
    const { default: PageWithExpiredSession } = await import("./page");
    render(<PageWithExpiredSession />);
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith("/"));
    expect(screen.queryByText("onboarding8.welcome.title")).not.toBeInTheDocument();
  });
});
