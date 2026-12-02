import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// Diego, 2026-12-02 — proves the complementary SOTP card is a no-op today
// (no production response carries `valuation.sotpEstimate` yet, since the
// migration adding that column hasn't been applied) and renders correctly,
// clearly separate from the existing "Valor intrínseco" content, the
// moment that field IS present.

import { vi } from "vitest";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k, i18n: { language: "es" } }) }));

import { EntenderValuacionPreview } from "@/components/subvaluadas/EntenderValuacionPreview";
import { mockCopartData, type FullCompanyDiagnosticData } from "@/lib/types/companyDiagnostic";

afterEach(() => cleanup());

const baseData = mockCopartData as FullCompanyDiagnosticData;

describe("EntenderValuacionPreview — complementary SOTP card", () => {
  it("renders nothing new when sotpEstimate is absent (today's real shape)", () => {
    render(<EntenderValuacionPreview data={baseData} />);
    expect(screen.queryByTestId("sotp-complementary-card")).not.toBeInTheDocument();
    expect(screen.queryByText(/Estimación SOTP/i)).not.toBeInTheDocument();
    // Existing valuation content is unaffected.
    expect(screen.getByText("Entender la valuación")).toBeInTheDocument();
  });

  it("renders both the existing valuation and a clearly separate SOTP card when present", () => {
    const withSotp: FullCompanyDiagnosticData = {
      ...baseData,
      valuation: {
        ...baseData.valuation,
        sotpEstimate: {
          methodology: "sotp_conglomerate",
          bear: 374.37,
          base: 381.47,
          bull: 403.44,
          confidence: "media",
          methodologyNoteEs:
            "Esta es una estimación complementaria de 'suma de partes', anclada principalmente a valor en libros.",
          asOf: { segmentDataAsOf: "2025-12-31", shareCountAsOf: "2026-10-28" },
        },
      },
    };

    render(<EntenderValuacionPreview data={withSotp} />);

    // The existing primary valuation block is still there, unmodified.
    expect(screen.getByText("¿Cuánto cuesta y cuánto podría valer?")).toBeInTheDocument();

    // The new card is present, visibly labeled as complementary/distinct.
    const card = screen.getByTestId("sotp-complementary-card");
    expect(card).toBeInTheDocument();
    expect(screen.getByText("Estimación SOTP (complementaria)")).toBeInTheDocument();
    expect(screen.getByText(/anclada principalmente a valor en libros/)).toBeInTheDocument();
  });
});
