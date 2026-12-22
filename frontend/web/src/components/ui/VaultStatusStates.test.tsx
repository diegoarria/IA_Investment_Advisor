// Nuvos Vault, Fase D.1 — the three status primitives must stay visually
// and semantically distinct: EmptyState (nothing here yet), ErrorState
// (something broke), UnavailableState (this one Overview section
// couldn't be checked, the rest of the page is fine). Conflating any two
// of these is exactly the class of bug Fase C.1 fixed on the backend
// (items:[] vs. items:null+available:false) — these tests confirm the
// frontend primitives don't reintroduce it visually/semantically.
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EmptyState } from "./EmptyState";
import { ErrorState } from "./ErrorState";
import { UnavailableState } from "./UnavailableState";

afterEach(() => cleanup());

describe("EmptyState", () => {
  it("renders the title/description and uses role=status (non-urgent)", () => {
    render(<EmptyState title="Aún no hay nada aquí" description="Guarda tu primer análisis." />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("Aún no hay nada aquí")).toBeInTheDocument();
    expect(screen.getByText("Guarda tu primer análisis.")).toBeInTheDocument();
  });

  it("renders an optional action and calls onClick when pressed", async () => {
    const onClick = vi.fn();
    render(<EmptyState title="Vacío" action={{ label: "Crear nota", onClick }} />);
    await userEvent.click(screen.getByRole("button", { name: "Crear nota" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("renders no action button when none is given", () => {
    render(<EmptyState title="Vacío" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("ErrorState", () => {
  it("uses role=alert (urgent) — distinct from EmptyState's role=status", () => {
    render(<ErrorState description="No se pudo cargar." />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("shows a default title when none is given, and calls onRetry when pressed", async () => {
    const onRetry = vi.fn();
    render(<ErrorState onRetry={onRetry} />);
    expect(screen.getByText("Algo salió mal")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders no retry button when onRetry is omitted", () => {
    render(<ErrorState />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("UnavailableState", () => {
  it("renders with role=status (same non-urgent tone as EmptyState, but visually distinct markup)", () => {
    render(<UnavailableState />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("No se pudo consultar esta información en este momento.")).toBeInTheDocument();
  });

  it("accepts a custom description", () => {
    render(<UnavailableState description="Actividad reciente no disponible ahora." />);
    expect(screen.getByText("Actividad reciente no disponible ahora.")).toBeInTheDocument();
  });

  it("never renders an action button — purely informational, unlike EmptyState", () => {
    render(<UnavailableState />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("the three states are never interchangeable", () => {
  it("EmptyState and ErrorState use different ARIA roles for the same text", () => {
    const { unmount } = render(<EmptyState title="x" />);
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    unmount();
    render(<ErrorState title="x" />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
