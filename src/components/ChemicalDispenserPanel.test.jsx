import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ChemicalDispenserPanel from "./ChemicalDispenserPanel";
import { FeatureFlag } from "../utils/models/FeatureFlag";

const mockCall = jest.fn();
jest.mock("../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("firebase/functions", () => ({ httpsCallable: () => mockCall }));
jest.mock("firebase/firestore", () => ({ collection: jest.fn(), getDocs: async () => ({ docs: [] }) }));

const dispenser = {
  equipmentId: "pump",
  equipmentName: "Pool dispenser",
  chemical: "chlorine",
  revision: 1,
  connection: { level: "half", revision: 2 },
  stock: { productName: "Liquid chlorine", capacity: 53, full: 0, connected: 1, partial: 0, empty: 2, threshold: 0, revision: 3 },
  history: [],
};

afterEach(() => jest.clearAllMocks());

test("the last drum prompts a delivery request and the confirmed request replaces the prompt", async () => {
  mockCall.mockResolvedValueOnce({ data: { dispensers: [dispenser] } })
    .mockResolvedValueOnce({ data: { saved: true } })
    .mockResolvedValueOnce({ data: { dispensers: [{ ...dispenser, openRequest: { id: "requested", quantity: 2 } }] } });
  render(<ChemicalDispenserPanel companyId="company" stopId="visit" bodyOfWaterId="pool" />);
  expect(await screen.findByText(/no full spares remain/i)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Swap drum" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Request delivery" }));
  fireEvent.change(screen.getByLabelText("Drums requested"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Notify office" }));
  await waitFor(() => expect(mockCall).toHaveBeenCalledWith(expect.objectContaining({
    action: "request", quantity: 2, equipmentId: "pump", stopId: "visit", requestId: expect.any(String),
  })));
  expect(await screen.findByText("Delivery requested · 2 drums")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Request delivery" })).not.toBeInTheDocument();
});

test("the default admin seed leaves flag 022 off even in development", () => {
  expect(FeatureFlag.seedPayload(22, null, true)).toMatchObject({
    id: "feature_flag_022", enabled: false, name: "Chemical Dispensers and Deliveries",
  });
});

test("setup can link a second dispenser without sending opening stock counts", async () => {
  mockCall.mockResolvedValueOnce({ data: { dispensers: [], sharedOptions: [{ equipmentId: "pool-pump", equipmentName: "Pool pump", chemical: "chlorine" }] } })
    .mockResolvedValueOnce({ data: { saved: true } })
    .mockResolvedValueOnce({ data: { dispensers: [dispenser] } });
  render(<ChemicalDispenserPanel companyId="company" equipmentId="spa-pump" canEdit />);
  fireEvent.click(await screen.findByRole("button", { name: "Set up as chemical dispenser" }));
  fireEvent.change(screen.getByLabelText("Drum connection"), { target: { value: "pool-pump" } });
  fireEvent.click(screen.getByRole("button", { name: "Set up chemical dispenser" }));
  await waitFor(() => expect(mockCall).toHaveBeenCalledWith({
    action: "configure", companyId: "company", equipmentId: "spa-pump", chemical: "chlorine",
    shareEquipmentId: "pool-pump", requestId: expect.any(String),
  }));
  expect(await screen.findByText("Pool dispenser · Chlorine")).toBeInTheDocument();
});
