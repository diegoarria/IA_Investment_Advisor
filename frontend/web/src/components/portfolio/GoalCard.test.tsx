import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import GoalCard from "./GoalCard";

afterEach(cleanup);

const t = ((key: string, opts?: unknown) => {
  if (opts && typeof opts === "object") {
    return key.replace(/\{\{(\w+)\}\}/g, (_m, name) => String((opts as Record<string, unknown>)[name] ?? ""));
  }
  return key;
}) as never;

function baseProps(overrides: Partial<Parameters<typeof GoalCard>[0]> = {}) {
  return {
    t,
    goalLabel: "Retiro / pensión",
    goalAmt: 50000,
    accumulated: 300,
    remaining: 49700,
    progressPct: 0.6,
    reached: false,
    currencySymbol: "$",
    assumedAnnualReturnPct: 10,
    timeLabel: "~51 años",
    onEdit: vi.fn(),
    ...overrides,
  };
}

describe("GoalCard", () => {
  test("shows accumulated, remaining, and the goal amount", () => {
    render(<GoalCard {...baseProps()} />);
    expect(screen.getByText("$300")).toBeInTheDocument();
    expect(screen.getByText("$49,700")).toBeInTheDocument();
    expect(screen.getByText(/\$50,000/)).toBeInTheDocument();
    expect(screen.getByText("0.6%")).toBeInTheDocument();
  });

  test("labels the assumed return as a hypothesis, never a guarantee", () => {
    const tSpy = vi.fn(t as (key: string, opts?: unknown) => string);
    render(<GoalCard {...baseProps({ t: tSpy as never })} />);
    expect(tSpy).toHaveBeenCalledWith("portfolio.goal.rateLabel", { rate: "10%", time: "~51 años" });
    expect(screen.getByText("portfolio.goal.rateDisclaimer")).toBeInTheDocument();
  });

  test("never shows a fabricated time estimate when none is reliable", () => {
    render(<GoalCard {...baseProps({ timeLabel: null })} />);
    expect(screen.queryByText("portfolio.goal.rateDisclaimer")).not.toBeInTheDocument();
  });

  test("shows goal-reached state instead of a remaining amount once the goal is met", () => {
    render(<GoalCard {...baseProps({ reached: true, progressPct: 100, remaining: 0, timeLabel: null })} />);
    expect(screen.getByText("portfolio.goal.goalReached")).toBeInTheDocument();
    expect(screen.queryByText("$49,700")).not.toBeInTheDocument();
  });

  test("the edit button calls onEdit", async () => {
    const onEdit = vi.fn();
    render(<GoalCard {...baseProps({ onEdit })} />);
    await userEvent.click(screen.getByLabelText("portfolio.goal.edit"));
    expect(onEdit).toHaveBeenCalled();
  });
});
