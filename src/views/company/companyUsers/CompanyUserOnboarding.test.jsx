import React from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { onSnapshot, runTransaction, updateDoc } from "firebase/firestore";
import { getDownloadURL, listAll, uploadBytes } from "firebase/storage";
import { Context } from "../../../context/AuthContext";
import CompanyUserOnboarding from "./CompanyUserOnboarding";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, storage: {} }));
jest.mock("react-hot-toast", () => ({ success: jest.fn(), error: jest.fn() }));
jest.mock("firebase/firestore", () => ({
    collection: (_, ...parts) => ({ path: parts.join("/") }),
    doc: (parent, id = "generatedID123456789") => ({ id, parent, path: `${parent.path}/${id}` }),
    onSnapshot: jest.fn(),
    runTransaction: jest.fn(),
    updateDoc: jest.fn(),
    serverTimestamp: () => "server time",
    Timestamp: { fromDate: (date) => date },
}));
jest.mock("firebase/storage", () => ({
    ref: (_, fullPath) => ({ name: fullPath.split("/").pop(), fullPath }),
    getDownloadURL: jest.fn(), listAll: jest.fn(), uploadBytes: jest.fn(),
}));

const templatePath = "companies/company/settings/onboardingChecklist/items";
const checklistPath = "companies/company/companyUsers/member/onboardingChecklist";
const profileStepPath = `${checklistPath}/profile`;
const profileStep = { name: "Complete profile", description: "Confirm the work email.", sortOrder: 10 };
const trainingStep = { name: "Field training", description: "Shadow a route.", sortOrder: 20 };
let collections;
let listeners;
let patchRecord;
let createRecord;

const documentSnapshot = (id, data) => ({ id, data: () => data, exists: () => Boolean(data) });
const querySnapshot = (rows, fromCache = false) => ({
    docs: Object.entries(rows).map(([id, data]) => documentSnapshot(id, data)), metadata: { fromCache },
});

beforeEach(() => {
    jest.clearAllMocks();
    listeners = {};
    collections = {
        [checklistPath]: { profile: { ...profileStep, notes: "Existing notes", templateItemId: "profile", isComplete: false } },
        [templatePath]: { profile: profileStep, training: trainingStep, deleted: { name: "Disabled step", active: false } },
    };
    onSnapshot.mockImplementation(({ path }, options, next) => {
        const listener = typeof options === "function" ? options : next;
        listeners[path] = listener;
        listener(querySnapshot(collections[path]));
        return () => { delete listeners[path]; };
    });
    patchRecord = jest.fn(({ id, parent }, fields) => {
        collections[parent.path][id] = { ...collections[parent.path][id], ...fields };
        listeners[parent.path]?.(querySnapshot(collections[parent.path]));
    });
    createRecord = jest.fn((ref, data) => patchRecord(ref, data));
    updateDoc.mockImplementation(async (...args) => patchRecord(...args));
    runTransaction.mockImplementation(async (_, work) => work({
        get: async ({ id, parent }) => documentSnapshot(id, collections[parent.path][id]),
        set: createRecord,
        update: patchRecord,
    }));
    listAll.mockResolvedValue({ items: [] });
    uploadBytes.mockImplementation(async (ref) => ({ ref }));
    getDownloadURL.mockResolvedValue("https://example.com/attachment");
});

function open(permissions = ["260", "264", "900"]) {
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Context.Provider value={{ companyRoleLoaded: true, hasCompanyPermission: (id) => permissions.includes(id) }}>
            <CompanyUserOnboarding companyId="company" companyUserId="member" actorId="manager-uid" actorName="Alex Rivera" />
        </Context.Provider>
    </MemoryRouter>);
}

test("the preview lists active steps and adds missing ones without overwriting existing progress", async () => {
    collections[checklistPath].profile.isComplete = true;
    collections[checklistPath].profile.completedByName = "Original manager";
    open();

    expect(screen.getByRole("link", { name: "Edit Company Template" })).toHaveAttribute("href", "/company/settings/user-onboarding-checklist");
    expect(screen.getByText("Shadow a route.")).toBeInTheDocument();
    expect(screen.getByText("Already on checklist")).toBeInTheDocument();
    expect(screen.queryByText("Disabled step")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add 1 Missing Step" }));

    expect(await screen.findByRole("button", { name: "Field training" })).toBeInTheDocument();
    expect(createRecord).toHaveBeenCalledTimes(1);
    expect(createRecord).toHaveBeenCalledWith(expect.objectContaining({ id: "training" }), expect.objectContaining({
        templateItemId: "training", name: "Field training", description: "Shadow a route.", sortOrder: 20, isComplete: false,
    }));
    expect(collections[checklistPath].profile).toEqual(expect.objectContaining({ notes: "Existing notes", isComplete: true, completedByName: "Original manager" }));
});

test("deactivating all company steps does not bring the starter template back", () => {
    collections[templatePath] = { training: { ...trainingStep, active: false } };
    open();
    expect(screen.getByText("The company template has no active steps.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add.*Missing/ })).not.toBeInTheDocument();
});

test("the copy action waits for the company template to be confirmed by the server", () => {
    onSnapshot.mockImplementationOnce((_, listener) => {
        listener(querySnapshot(collections[checklistPath]));
        return () => {};
    }).mockImplementationOnce((_, options, listener) => {
        listener(querySnapshot(collections[templatePath], true));
        return () => {};
    });
    open();
    expect(screen.getByRole("button", { name: "Checking company template…" })).toBeDisabled();
    expect(runTransaction).not.toHaveBeenCalled();
});

test("an empty template does not offer starter steps or change the user's existing checklist", () => {
    collections[templatePath] = {};
    open();
    expect(screen.getByText("The company template has no active steps.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Complete profile" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add.*Missing/ })).not.toBeInTheDocument();
});

test("a previously previewed step cannot be copied after deletion", async () => {
    open();
    delete collections[templatePath].training;
    fireEvent.click(screen.getByRole("button", { name: "Add 1 Missing Step" }));
    await waitFor(() => expect(runTransaction).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Add 1 Missing Step" })).toBeEnabled());
    expect(createRecord).not.toHaveBeenCalled();
});

test("a manager can save notes, finish with a chosen date, and correct that date without replacing the name", async () => {
    open();
    expect(screen.queryByRole("textbox", { name: "Notes for Complete profile" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Complete profile" }));
    const editor = within(screen.getByRole("dialog", { name: "Complete profile" }));
    await editor.findByText("No files attached.");
    fireEvent.change(editor.getByRole("textbox", { name: "Notes for Complete profile" }), { target: { value: "Verified email with Taylor." } });
    fireEvent.click(editor.getByRole("button", { name: "Save notes" }));
    await waitFor(() => expect(updateDoc).toHaveBeenCalledWith(expect.objectContaining({ path: profileStepPath }), expect.objectContaining({ notes: "Verified email with Taylor." })));

    const date = editor.getByLabelText("Date finished for Complete profile");
    fireEvent.change(date, { target: { value: "2025-11-18" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark complete" }));
    expect(await editor.findByText(/Marked complete by Alex Rivera/)).toBeInTheDocument();
    expect(collections[checklistPath].profile).toEqual(expect.objectContaining({
        notes: "Verified email with Taylor.", isComplete: true, completionDateKey: "2025-11-18", completedAt: "server time",
        completedByUserId: "manager-uid", completedByName: "Alex Rivera",
    }));

    fireEvent.change(date, { target: { value: "2025-11-17" } });
    fireEvent.click(screen.getByRole("button", { name: "Save date" }));
    await waitFor(() => expect(collections[checklistPath].profile.completionDateKey).toBe("2025-11-17"));
    expect(collections[checklistPath].profile.completedByName).toBe("Alex Rivera");
    fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
    await waitFor(() => expect(collections[checklistPath].profile.isComplete).toBe(false));
    expect(collections[checklistPath].profile.notes).toBe("Verified email with Taylor.");
});

test("files are listed and uploaded under the individual step", async () => {
    collections[checklistPath].training = trainingStep;
    open();
    fireEvent.click(screen.getByRole("button", { name: "Complete profile" }));
    await screen.findByText("No files attached.");
    const documentFile = new File(["proof"], "Setup Notes.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Attach files to Complete profile"), { target: { files: [documentFile] } });

    expect(await screen.findByRole("button", { name: "Setup Notes.pdf" })).toBeInTheDocument();
    expect(uploadBytes).toHaveBeenCalledWith(expect.objectContaining({ fullPath: `${profileStepPath}/attachments/generatedID123456789_Setup Notes.pdf` }), documentFile,
        expect.objectContaining({ contentType: "application/pdf", contentDisposition: expect.stringContaining("attachment;") }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Field training" }));
    await screen.findByText("No files attached.");
    expect(listAll).toHaveBeenCalledWith(expect.objectContaining({ fullPath: `${checklistPath}/training/attachments` }));
    expect(screen.queryByRole("button", { name: "Setup Notes.pdf" })).not.toBeInTheDocument();
});

test("a viewer can read existing notes without edit, copy, or upload controls", async () => {
    open(["260"]);
    fireEvent.click(screen.getByRole("button", { name: "Complete profile" }));
    expect(screen.getByRole("dialog", { name: "Complete profile" })).toBeInTheDocument();
    expect(await screen.findByText("Existing notes")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit Company Template" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add.*Missing|Mark complete|Save notes/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Attach files to Complete profile")).not.toBeInTheDocument();
});
