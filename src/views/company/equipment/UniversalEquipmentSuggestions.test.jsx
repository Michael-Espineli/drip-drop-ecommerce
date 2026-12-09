import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../../../context/AuthContext";
import useCompanyPermissions from "../../../hooks/useCompanyPermissions";
import UniversalEquipmentSuggestions from "./UniversalEquipmentSuggestions";

jest.mock("firebase/firestore", () => ({
  collection: jest.fn(),
  onSnapshot: jest.fn(),
  query: jest.fn(),
  where: jest.fn(),
}));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext({}) }));
jest.mock("../../../hooks/useCompanyPermissions", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("react-hot-toast", () => ({ success: jest.fn() }));

const respond = jest.fn();
const proposal = {
  equipmentId: "pump",
  equipmentName: "My pool pump",
  status: "Catalog Ready",
  catalogOffer: {
    id: "offer-1",
    original: { type: "Pump", make: "Entered make", model: "Entered model" },
    match: { type: "Pump", make: "Manufacturer", model: "Official model" },
  },
};

function mount({ canRespond = true, search = "?suggestion=match" } = {}) {
  useCompanyPermissions.mockReturnValue({ permissionsReady: true, can: () => canRespond });
  render(
    <Context.Provider value={{ recentlySelectedCompany: "company" }}>
      <MemoryRouter initialEntries={[`/company/equipment/universal-suggestions${search}`]}>
        <UniversalEquipmentSuggestions />
      </MemoryRouter>
    </Context.Provider>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  respond.mockResolvedValue({ data: {} });
  httpsCallable.mockReturnValue(respond);
  onSnapshot.mockImplementation((_query, notify) => {
    notify({
      docs: [
        { id: "match", data: () => proposal },
        { id: "another", data: () => ({ ...proposal, equipmentName: "Another pump" }) },
      ],
    });
    return jest.fn();
  });
});

test("an alert opens the proposed match beside the company's description and Yes submits that offer", async () => {
  mount();
  expect(screen.getByRole("heading", { name: "Your custom equipment" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Proposed catalog match" })).toBeInTheDocument();
  expect(screen.getByText("Entered model")).toBeInTheDocument();
  expect(screen.getByText("Official model")).toBeInTheDocument();
  expect(screen.queryByText("Another pump")).not.toBeInTheDocument();
  expect(respond).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Yes, link equipment" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith({
    companyId: "company", suggestionId: "match", offerId: "offer-1", decision: "yes",
  }));
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), "respondToUniversalEquipmentMatch");
});

test.each([
  ["Wrong equipment", "wrong_equipment"],
  ["I want to keep it custom", "keep_custom"],
])("No asks for %s and sends the selected reason", async (label, reason) => {
  mount();
  fireEvent.click(screen.getByRole("button", { name: "No, keep custom" }));
  expect(respond).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Send response" })).toBeDisabled();

  fireEvent.click(screen.getByRole("radio", { name: label }));
  fireEvent.click(screen.getByRole("button", { name: "Send response" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith({
    companyId: "company", suggestionId: "match", offerId: "offer-1", decision: "no", reason,
  }));
});

test("read-only members see both equipment descriptions without decision controls", () => {
  mount({ canRespond: false });
  expect(screen.getByText("Official model")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Yes, link equipment" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "No, keep custom" })).not.toBeInTheDocument();
});
