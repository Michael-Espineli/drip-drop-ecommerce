import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { httpsCallable } from "firebase/functions";
import CompanyBillingReset from "./CompanyBillingReset";

jest.mock("../../../utils/config", () => ({ functions: {} }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("react-hot-toast", () => ({ success: jest.fn() }));

const callable = jest.fn();

beforeAll(() => {
  Object.defineProperty(global, "crypto", { configurable: true, value: require("crypto").webcrypto });
});

beforeEach(() => {
  callable.mockReset();
  httpsCallable.mockReturnValue(callable);
});

test("requires the target company's confirmation and continues a reset with the same request ID", async () => {
  const onComplete = jest.fn();
  callable
    .mockResolvedValueOnce({ data: { active: null } })
    .mockResolvedValueOnce({ data: { status: "deleting", deletedCount: 80 } })
    .mockResolvedValueOnce({ data: { status: "complete" } });
  render(<CompanyBillingReset companyId="pool-co" companyName="Pool Company" onComplete={onComplete} />);
  fireEvent.click(screen.getByRole("button", { name: "Billing reset" }));
  expect(await screen.findByRole("dialog", { name: "Reset billing for Pool Company" })).toBeInTheDocument();
  const history = screen.getByRole("radio", { name: /reset labor history/i });
  await waitFor(() => expect(history).toBeEnabled());
  expect(screen.getAllByRole("radio")).toHaveLength(4);

  fireEvent.click(history);
  const button = screen.getByRole("button", { name: "Confirm reset" });
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "RESET other-company" } });
  expect(button).toBeDisabled();
  expect(callable).toHaveBeenCalledTimes(1);

  fireEvent.change(input, { target: { value: "RESET pool-co" } });
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  const [, first, second] = callable.mock.calls.map(([args]) => args);
  expect(first).toEqual({
    action: "reset", companyId: "pool-co", scope: "laborHistory", confirmation: "RESET pool-co",
    requestId: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  expect(second).toEqual(first);
  expect(onComplete).toHaveBeenCalledTimes(1);
});

test("surfaces a preflight blocker and lets the administrator choose a different reset", async () => {
  callable
    .mockResolvedValueOnce({ data: { active: null } })
    .mockResolvedValueOnce({ data: { status: "blocked", message: "Resolve the open Stripe subscription." } });
  render(<CompanyBillingReset companyId="pool-co" companyName="Pool Company" />);
  fireEvent.click(screen.getByRole("button", { name: "Billing reset" }));
  const all = await screen.findByRole("radio", { name: /reset all billing/i });
  await waitFor(() => expect(all).toBeEnabled());
  fireEvent.click(all);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "RESET pool-co" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm reset" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("Resolve the open Stripe subscription.");
  expect(screen.getByRole("button", { name: "Confirm reset" })).toBeDisabled();
  expect(screen.getByRole("radio", { name: /reset payroll settings/i })).toBeEnabled();
});

test("requires a through date and sends it with the company confirmation", async () => {
  callable
    .mockResolvedValueOnce({ data: { active: null, today: "2025-03-10", timeZone: "America/Los_Angeles" } })
    .mockResolvedValueOnce({ data: { status: "complete" } });
  render(<CompanyBillingReset companyId="pool-co" companyName="Pool Company" />);
  fireEvent.click(screen.getByRole("button", { name: "Billing reset" }));
  const history = await screen.findByRole("radio", { name: /reset labor history/i });
  await waitFor(() => expect(history).toBeEnabled());
  fireEvent.click(history);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "date" } });
  expect(screen.getByText(/up to and including the selected date in America\/Los_Angeles/)).toBeInTheDocument();
  const date = screen.getByLabelText("Through date");
  const confirmation = screen.getByRole("textbox");
  const submit = screen.getByRole("button", { name: "Confirm reset" });
  fireEvent.change(confirmation, { target: { value: "RESET pool-co" } });
  expect(submit).toBeDisabled();
  fireEvent.change(date, { target: { value: "2025-03-09" } });
  expect(confirmation).toHaveValue("");
  fireEvent.change(confirmation, { target: { value: "RESET pool-co" } });
  fireEvent.click(submit);
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(callable).toHaveBeenLastCalledWith(expect.objectContaining({
    action: "resetThroughDate", companyId: "pool-co", scope: "laborHistory", throughDate: "2025-03-09",
    confirmation: "RESET pool-co",
  }));
});

test("keeps the saved cutoff when resuming an interrupted dated reset", async () => {
  callable
    .mockResolvedValueOnce({ data: {
      active: { requestId: "existing-reset-request", scope: "customerBilling", throughDate: "2025-03-09" },
    } })
    .mockResolvedValueOnce({ data: { status: "complete" } });
  render(<CompanyBillingReset companyId="pool-co" companyName="Pool Company" />);
  fireEvent.click(screen.getByRole("button", { name: "Billing reset" }));
  const date = await screen.findByLabelText("Through date");
  expect(date).toHaveValue("2025-03-09");
  expect(date).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "RESET pool-co" } });
  fireEvent.click(screen.getByRole("button", { name: "Resume reset" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(callable).toHaveBeenLastCalledWith(expect.objectContaining({
    action: "resetThroughDate", scope: "customerBilling", requestId: "existing-reset-request", throughDate: "2025-03-09",
  }));
});
