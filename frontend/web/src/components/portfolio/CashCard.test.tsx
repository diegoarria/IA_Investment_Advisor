import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import CashCard from "./CashCard";
import type { CashHolding } from "@/lib/cashDividendsStore";

afterEach(cleanup);

const t = ((key: string, opts?: unknown) => {
  if (opts && typeof opts === "object") {
    return key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String((opts as Record<string, unknown>)[name] ?? ""));
  }
  return key;
}) as never;

const holdings: CashHolding[] = [
  { id: "c1", amount: 1200, currency: "USD", instrument: "cetes", label: "Fondo emergencia", rate_pct: 10.75 },
  { id: "c2", amount: 300, currency: "USD", instrument: "bank", label: null, rate_pct: null },
];

function baseProps(overrides: Partial<Parameters<typeof CashCard>[0]> = {}) {
  return {
    t,
    holdings,
    total: 1500,
    currencySymbol: "$",
    portfolioCurrency: "USD",
    convertHolding: (c: CashHolding) => c.amount,
    formOpen: false,
    editingId: null,
    form: { amount: "", instrument: "bank" as const, label: "", rate: "" },
    onFormChange: vi.fn(),
    onOpenForm: vi.fn(),
    onCancelForm: vi.fn(),
    onSave: vi.fn(),
    onEdit: vi.fn(),
    onRemove: vi.fn(),
    ...overrides,
  };
}

describe("CashCard", () => {
  test("shows the total balance and every instrument row", () => {
    render(<CashCard {...baseProps()} />);
    expect(screen.getByText("$1,500.00")).toBeInTheDocument();
    expect(screen.getByText(/portfolio.cash.instrument.cetes.*Fondo emergencia/)).toBeInTheDocument();
    expect(screen.getByText("10.75portfolio.cash.annualRate")).toBeInTheDocument();
    expect(screen.getByText("$1,200.00")).toBeInTheDocument();
    expect(screen.getByText("$300.00")).toBeInTheDocument();
  });

  test("clicking a row calls onEdit with that holding", async () => {
    const onEdit = vi.fn();
    render(<CashCard {...baseProps({ onEdit })} />);
    const rows = screen.getAllByTestId("cash-holding-row");
    await userEvent.click(rows[0]);
    expect(onEdit).toHaveBeenCalledWith(holdings[0]);
  });

  test("the remove button calls onRemove without triggering onEdit", async () => {
    const onEdit = vi.fn();
    const onRemove = vi.fn();
    render(<CashCard {...baseProps({ onEdit, onRemove })} />);
    const buttons = screen.getAllByRole("button", { name: "portfolio.cash.remove" });
    await userEvent.click(buttons[0]);
    expect(onRemove).toHaveBeenCalledWith("c1");
    expect(onEdit).not.toHaveBeenCalled();
  });

  test("the add button opens the form", async () => {
    const onOpenForm = vi.fn();
    render(<CashCard {...baseProps({ onOpenForm })} />);
    await userEvent.click(screen.getByRole("button", { name: "portfolio.cash.addCash" }));
    expect(onOpenForm).toHaveBeenCalled();
  });

  test("with the form open, save is disabled until an amount is entered", () => {
    render(<CashCard {...baseProps({ formOpen: true, form: { amount: "", instrument: "bank", label: "", rate: "" } })} />);
    expect(screen.getByText("portfolio.cash.save")).toBeDisabled();
  });
});
