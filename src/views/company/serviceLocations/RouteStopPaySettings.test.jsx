import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { technicianWorkflow } from "../../../utils/technicianWorkflow";
import RouteStopPaySettings from "./RouteStopPaySettings";

jest.mock("../../../utils/technicianWorkflow", () => ({ technicianWorkflow: jest.fn() }));

test("location payroll settings offer each pay option and save an extra in cents with a statement reason", async () => {
  const today = "2026-12-13";
  const original = { today, canEdit: true, revision: 0, current: null, scheduled: [] };
  technicianWorkflow.mockResolvedValueOnce(original).mockResolvedValueOnce({ ...original, revision: 1, scheduled: [
    { mode: "extra", amountCents: 525, reason: "Heavy cleanup", effectiveDate: "2026-12-15" },
  ] });
  render(<RouteStopPaySettings companyId="company" locationId="pool" />);
  const mode = await screen.findByLabelText("Pay option");
  expect(screen.getByRole("option", { name: "Fixed pay" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Minimum pay" })).toBeInTheDocument();
  fireEvent.change(mode, { target: { value: "extra" } });
  fireEvent.change(screen.getByLabelText("Amount per stop (USD)"), { target: { value: "5.25" } });
  fireEvent.change(screen.getByLabelText("Effective date"), { target: { value: "2026-12-15" } });
  fireEvent.change(screen.getByLabelText("Statement reason (optional)"), { target: { value: "Heavy cleanup" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Route Stop Pay" }));
  expect(await screen.findByText("Route stop pay saved.")).toBeInTheDocument();
  expect(screen.getByText("2026-12-15 · Extra per stop · $5.25")).toBeInTheDocument();
  expect(technicianWorkflow).toHaveBeenLastCalledWith("manageRouteStopPay", {
    action: "save", companyId: "company", locationId: "pool", mode: "extra", amountCents: 525,
    effectiveDate: "2026-12-15", reason: "Heavy cleanup", expectedRevision: 0,
  });
});
