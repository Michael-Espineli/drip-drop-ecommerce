import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDoc, getDocs, setDoc, writeBatch } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../../../../context/AuthContext";
import EmailConfiguration from "./EmailConfiguration";

let mockFirebaseEnvironment;
jest.mock("../../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../../utils/config", () => ({ db: {}, functions: {}, get firebaseEnvironment() { return mockFirebaseEnvironment; } }));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("react-hot-toast", () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...parts) => parts.join("/"),
  doc: (base, ...parts) => typeof base === "string" ? [base, ...parts].join("/") : parts.join("/"),
  query: value => value, where: jest.fn(), orderBy: jest.fn(), serverTimestamp: () => "timestamp",
  getDoc: jest.fn(), getDocs: jest.fn(), setDoc: jest.fn(), writeBatch: jest.fn(),
}));
const snapshot = rows => ({ docs: rows, forEach: action => rows.forEach(action) });
const record = (id, data) => ({ id, data: () => data });
let batch;
beforeEach(() => {
  jest.clearAllMocks();
  mockFirebaseEnvironment = "production";
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({
    emailIsOn: true, replyToEmail: "office@example.test", verifiedReplyToEmail: "office@example.test", sendGridVerifiedEmail: "office@example.test",
  }) });
  getDocs.mockImplementation(ref => Promise.resolve(ref.endsWith("/customers")
    ? snapshot([record("new", { firstName: "New", lastName: "Customer", active: true }), record("off", { firstName: "Off", lastName: "Customer", active: true })])
    : snapshot([record("legacy-off", { customerId: "off", emailIsOn: false })])));
  batch = { set: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
  writeBatch.mockReturnValue(batch);
  setDoc.mockResolvedValue(undefined);
});
async function open({ verified = true } = {}) {
  render(<MemoryRouter><Context.Provider value={{ recentlySelectedCompany: "company", recentlySelectedCompanyName: "Pool Company" }}><EmailConfiguration /></Context.Provider></MemoryRouter>);
  if (verified) await screen.findByRole("row", { name: /New Customer/ });
  else await screen.findByRole("heading", { name: "Verify your company email with SendGrid" });
}
const customerToggle = name => within(screen.getByRole("row", { name: new RegExp(name) })).getByRole("button");

test("customers with no saved preference start on while explicit off choices stay off", async () => {
  await open();
  expect(customerToggle("New Customer")).toHaveTextContent("On");
  expect(customerToggle("Off Customer")).toHaveTextContent("Off");
  expect(setDoc).not.toHaveBeenCalled();
  expect(batch.commit).not.toHaveBeenCalled();
});
test("a customer can opt out directly from the default on state", async () => {
  await open();
  fireEvent.click(customerToggle("New Customer"));
  await waitFor(() => expect(batch.commit).toHaveBeenCalledTimes(1));
  expect(batch.set).toHaveBeenCalledWith("companies/company/settings/emailConfiguration/customerConfiguration/new", expect.objectContaining({ customerId: "new", emailIsOn: false }), { merge: true });
  await waitFor(() => expect(customerToggle("New Customer")).toHaveTextContent("Off"));
});
test("company-wide off preserves individual customer preferences", async () => {
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Toggle company email sending" }));
  await waitFor(() => expect(setDoc).toHaveBeenCalledWith("companies/company/settings/emailConfiguration", expect.objectContaining({ emailIsOn: false }), { merge: true }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Toggle company email sending" })).not.toBeDisabled());
  expect(customerToggle("New Customer")).toHaveTextContent("On");
  expect(customerToggle("Off Customer")).toHaveTextContent("Off");
  expect(batch.commit).not.toHaveBeenCalled();
});
test("conflicting legacy records show off and enabling the customer updates every record", async () => {
  getDocs.mockImplementation(ref => Promise.resolve(ref.endsWith("/customers")
    ? snapshot([record("new", { firstName: "New", lastName: "Customer", active: true })])
    : snapshot([record("legacy-a", { customerId: "new", emailIsOn: false }), record("legacy-z", { customerId: "new", emailIsOn: true })])));
  await open();
  expect(customerToggle("New Customer")).toHaveTextContent("Off");
  fireEvent.click(customerToggle("New Customer"));
  await waitFor(() => expect(batch.commit).toHaveBeenCalledTimes(1));
  expect(batch.set.mock.calls.map(([ref, data]) => [ref.split("/").pop(), data.emailIsOn])).toEqual([["legacy-a", true], ["legacy-z", true]]);
  await waitFor(() => expect(customerToggle("New Customer")).toHaveTextContent("On"));
});
test("a failed company-wide save does not falsely show sending as disabled", async () => {
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  setDoc.mockRejectedValueOnce(new Error("Save failed"));
  try {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Toggle company email sending" }));
    await waitFor(() => expect(setDoc).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Toggle company email sending" })).not.toBeDisabled());
    expect(screen.getByRole("button", { name: "Toggle company email sending" })).toHaveAttribute("aria-pressed", "true");
  } finally { log.mockRestore(); }
});
test("an old enabled setting stays off until the company verifies its inbox and enables sending", async () => {
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ emailIsOn: true, replyToEmail: "office@example.test" }) });
  const verify = jest.fn()
    .mockResolvedValueOnce({ data: { challengeId: "challenge", email: "office@example.test" } })
    .mockResolvedValueOnce({ data: { verifiedReplyToEmail: "office@example.test", emailIsOn: false } });
  httpsCallable.mockReturnValue(verify);
  await open({ verified: false });
  expect(screen.queryByRole("button", { name: "Toggle company email sending" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Start SendGrid verification" }));
  expect(verify).toHaveBeenCalledWith({ action: "request", companyId: "company", email: "office@example.test", register: true });
  fireEvent.change(await screen.findByLabelText("Code sent to office@example.test"), { target: { value: "012345" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify inbox and unlock settings" }));
  expect(verify).toHaveBeenCalledWith({ action: "confirm", companyId: "company", challengeId: "challenge", code: "012345" });
  const toggle = await screen.findByRole("button", { name: "Toggle company email sending" });
  expect(toggle).toBeEnabled();
  expect(setDoc).not.toHaveBeenCalled();
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveAttribute("aria-pressed", "true"));
  expect(setDoc).toHaveBeenCalledWith("companies/company/settings/emailConfiguration", { emailIsOn: true, updatedAt: "timestamp" }, { merge: true });
});

test("a verified company can cancel a pending replacement without pausing email", async () => {
  const verify = jest.fn()
    .mockResolvedValueOnce({ data: { challengeId: "replacement", email: "new@example.test" } })
    .mockResolvedValueOnce({ data: { canceled: true } });
  httpsCallable.mockReturnValue(verify);
  await open();
  expect(screen.queryByLabelText("New company email address")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Change company email" }));
  fireEvent.change(screen.getByLabelText("New company email address"), { target: { value: "new@example.test" } });
  fireEvent.click(screen.getByRole("button", { name: "Start SendGrid verification" }));
  await screen.findByLabelText("Code sent to new@example.test");
  expect(screen.getByText("Verified sender and reply-to: office@example.test")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Toggle company email sending" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Cancel address change" }));
  expect(verify).toHaveBeenLastCalledWith({ action: "cancel", companyId: "company", challengeId: "replacement" });
  await screen.findByRole("button", { name: "Change company email" });
  expect(screen.getByText("Verified sender and reply-to: office@example.test")).toBeInTheDocument();
  expect(setDoc).not.toHaveBeenCalled();
});

test("development prefills the exact test inbox from Firebase instead of the legacy reply address", async () => {
  mockFirebaseEnvironment = "development";
  getDoc.mockResolvedValue({ exists: () => true, data: () => ({ replyToEmail: "old@example.test" }) });
  const verify = jest.fn().mockResolvedValue({ data: { testInbox: "test-inbox@example.test" } });
  httpsCallable.mockReturnValue(verify);
  await open({ verified: false });
  expect(verify).toHaveBeenCalledWith({ companyId: "company", action: "setup" });
  expect(screen.getByLabelText("Company email address")).toHaveValue("test-inbox@example.test");
  expect(screen.getByLabelText("Company email address")).toHaveAttribute("readonly");
});
