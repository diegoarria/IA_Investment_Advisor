// Nuvos Vault — Fase D.4. Covers: empty list renders nothing, claim text
// always renders, source/source_date only render when actually present
// (never invented), and distinct confidence levels don't crash/collide.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import VaultClaimsList from "./VaultClaimsList";
import type { VaultEvidenceClaim } from "@/lib/api";

afterEach(cleanup);

function claim(overrides: Partial<VaultEvidenceClaim> = {}): VaultEvidenceClaim {
  return { text: "Afirmación de ejemplo.", kind: "fact", confidence: "high", ...overrides };
}

describe("VaultClaimsList", () => {
  it("renders nothing for an empty list", () => {
    const { container } = render(<VaultClaimsList claims={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders claim text without a source suffix when source is absent", () => {
    render(<VaultClaimsList claims={[claim({ text: "Sin fuente." })]} />);
    expect(screen.getByText("Sin fuente.")).toBeInTheDocument();
    expect(screen.queryByText(/—/)).not.toBeInTheDocument();
  });

  it("renders the source, and the source_date only when both are present", () => {
    render(<VaultClaimsList claims={[claim({ text: "Con fuente.", source: "10-K 2026", source_date: "2026-01-01" })]} />);
    expect(screen.getByText(/— 10-K 2026 \(2026-01-01\)/)).toBeInTheDocument();
  });

  it("renders the source without a parenthetical date when source_date is absent", () => {
    render(<VaultClaimsList claims={[claim({ text: "Con fuente sin fecha.", source: "Earnings call" })]} />);
    expect(screen.getByText(/— Earnings call$/)).toBeInTheDocument();
    expect(screen.queryByText(/\(/)).not.toBeInTheDocument();
  });

  it("renders multiple claims across confidence levels without crashing", () => {
    render(
      <VaultClaimsList
        claims={[claim({ text: "Alta", confidence: "high" }), claim({ text: "Media", confidence: "medium" }), claim({ text: "Baja", confidence: "low" })]}
      />,
    );
    expect(screen.getByText("Alta")).toBeInTheDocument();
    expect(screen.getByText("Media")).toBeInTheDocument();
    expect(screen.getByText("Baja")).toBeInTheDocument();
  });
});
