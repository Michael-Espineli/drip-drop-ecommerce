import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { getDoc, getDocs, setDoc, updateDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import UniversalEquipment from "./UniversalEquipment";

jest.mock("firebase/firestore", () => ({
  collection: (parent, ...path) => [typeof parent === "string" ? parent : "", ...path].filter(Boolean).join("/"),
  doc: (_db, ...path) => path.join("/"),
  getDoc: jest.fn(),
  getDocs: jest.fn(),
  query: collectionPath => collectionPath,
  orderBy: jest.fn(),
  setDoc: jest.fn(),
  updateDoc: jest.fn(),
  where: jest.fn(),
}));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("react-hot-toast", () => ({ error: jest.fn(), success: jest.fn() }));

const originalResizeObserver = global.ResizeObserver;
beforeAll(() => { global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }; });
afterAll(() => { global.ResizeObserver = originalResizeObserver; });
beforeEach(() => jest.clearAllMocks());

test("a right-hand row menu opens the existing catalog form and saves in place", async () => {
  const equipmentPath = "universal/equipment/equipment/row";
  let equipment = {
    id: "row", name: "Catalog pump", type: "Pump", typeId: "pump", make: "Manufacturer",
    makeId: "maker", model: "Pro 4000", manualPdfLink: "https://example.test/manual.pdf",
  };
  const part = { id: "part", name: "Pump seal", sku: "PUMP-100" };
  getDocs.mockImplementation(path => {
    const records = {
      "universal/equipment/equipment": [equipment],
      "universal/equipment/equipmentTypes": [{ id: "pump", name: "Pump" }],
      "universal/equipment/equipmentMakes": [{ id: "maker", name: "Manufacturer" }],
      [`${equipmentPath}/parts`]: [part],
    };
    return Promise.resolve({ docs: (records[path] || []).map(row => ({ id: row.id, data: () => row })) });
  });
  getDoc.mockImplementation(() => Promise.resolve({ id: equipment.id, exists: () => true, data: () => equipment }));
  updateDoc.mockImplementation(async (_ref, update) => { equipment = { ...equipment, ...update }; });
  setDoc.mockResolvedValue(undefined);
  render(<UniversalEquipment />);

  const header = within(screen.getByRole("banner"));
  expect(header.getByRole("heading", { name: "Universal Equipment" })).toBeVisible();
  const headerActions = header.getByRole("group", { name: "Catalog actions" });
  expect(within(headerActions).getAllByRole("button")).toHaveLength(5);
  expect(screen.getAllByRole("columnheader").at(-1)).toHaveTextContent("Actions");

  const actions = await screen.findByRole("button", { name: "Quick actions for Catalog pump" });
  fireEvent.click(actions);
  expect(getDoc).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  let dialog = await screen.findByRole("dialog", { name: "Edit Catalog pump" });
  const name = await within(dialog).findByRole("textbox", { name: "Name" });
  expect(name).toHaveValue("Catalog pump");
  expect(within(dialog).getByPlaceholderText("Part name")).toHaveValue("Pump seal");
  fireEvent.change(name, { target: { value: "Pending nickname" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(updateDoc).not.toHaveBeenCalled();

  fireEvent.click(actions);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
  dialog = await screen.findByRole("dialog", { name: "Edit Catalog pump" });
  const nameAgain = await within(dialog).findByRole("textbox", { name: "Name" });
  expect(nameAgain).toHaveValue("Catalog pump");
  fireEvent.change(nameAgain, { target: { value: "Updated catalog pump" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Update Equipment" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(updateDoc).toHaveBeenCalledTimes(1);
  expect(updateDoc).toHaveBeenCalledWith(equipmentPath, expect.objectContaining({
    name: "Updated catalog pump", model: "Pro 4000", manualPdfLink: "https://example.test/manual.pdf",
  }));
  expect(screen.getByRole("heading", { name: "Universal Equipment" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Quick actions for Updated catalog pump" })).toBeVisible();
});

test("the admin can pick a differently named catalog model and explicitly send the company offer", async () => {
  const send = jest.fn().mockResolvedValue({ data: {} });
  httpsCallable.mockReturnValue(send);
  const collections = {
    universalEquipmentSuggestions: [{
      id: "submission",
      companyName: "Pool Care",
      equipmentName: "Field pump",
      equipmentId: "equipment",
      type: "Pump",
      make: "Entered make",
      model: "Entered model",
      status: "New",
    }],
    "universal/equipment/equipment": [
      { id: "existing-model", name: "Catalog pump", type: "Pump", make: "Manufacturer", model: "Pro 4000" },
      { id: "other-model", name: "Catalog heater", type: "Heater", make: "Manufacturer", model: "Heat 300" },
    ],
  };
  getDocs.mockImplementation(collection => Promise.resolve({
    docs: (collections[collection] || []).map(row => ({ id: row.id, data: () => row })),
  }));

  render(<UniversalEquipment />);
  fireEvent.click(screen.getByRole("button", { name: "Potential New Equipment" }));
  fireEvent.click(await screen.findByRole("button", { name: "Choose catalog match" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Search catalog" }), { target: { value: "pro 4000" } });
  expect(screen.queryByRole("option", { name: /Heat 300/ })).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole("combobox", { name: "Catalog model" }), { target: { value: "existing-model" } });
  expect(send).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Send for company review" }));
  await waitFor(() => expect(send).toHaveBeenCalledWith({ suggestionId: "submission", catalogEquipmentId: "existing-model" }));
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), "sendUniversalEquipmentMatch");
  expect(updateDoc).not.toHaveBeenCalled();
});
