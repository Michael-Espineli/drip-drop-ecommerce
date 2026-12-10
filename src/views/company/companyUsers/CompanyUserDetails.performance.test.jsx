import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { getDoc, getDocs, onSnapshot } from "firebase/firestore";
import { Context } from "../../../context/AuthContext";
import CompanyUserDetails from "./CompanyUserDetails";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {}, storage: {} }));
const mockContact = jest.fn();
jest.mock("firebase/functions", () => ({ httpsCallable: () => mockContact }));
jest.mock("firebase/storage", () => ({ getDownloadURL: jest.fn(), ref: jest.fn(), uploadBytes: jest.fn() }));
jest.mock("react-hot-toast", () => ({ error: jest.fn(), success: jest.fn() }));
let mockCanView = true;
let mockPersonnelPermission;
const mockCan = (id) => (id === "260" && mockCanView) || id === mockPersonnelPermission;
jest.mock("../../../hooks/useCompanyPermissions", () => () => ({ can: mockCan, requirePermission: mockCan, permissionsReady: true }));
jest.mock("./PerformanceDownloadDialog", () => (props) => <div role="dialog" aria-label="Download settings">{props.companyId}/{props.companyUserId}/{props.technicianName}<button onClick={props.onClose}>Cancel Download</button></div>);
jest.mock("firebase/firestore", () => ({
    collection: (_, ...parts) => parts.join("/"), doc: (_, ...parts) => parts.join("/"),
    query: (ref) => ref, where: jest.fn(), orderBy: jest.fn(), limit: jest.fn(),
    getDocs: jest.fn(), getDoc: jest.fn(), addDoc: jest.fn(), updateDoc: jest.fn(),
    onSnapshot: jest.fn((_, options, next) => {
        const listener = typeof options === "function" ? options : next;
        listener({ docs: [], metadata: { fromCache: false } });
        return () => {};
    }),
    serverTimestamp: jest.fn(), Timestamp: { fromDate: (date) => date }, writeBatch: jest.fn(),
}));
const member = { id: "membership-1", data: () => ({ userId: "auth-tech-1", userName: "Taylor Technician" }), exists: () => true };
const snapshot = (docs = []) => ({ docs, empty: !docs.length, forEach: (callback) => docs.forEach(callback) });
beforeEach(() => {
    jest.clearAllMocks();
    mockCanView = true;
    mockPersonnelPermission = null;
    mockContact.mockResolvedValue({ data: {} });
    getDocs.mockImplementation(async (ref) => snapshot(ref === "companies/company-1/companyUsers" ? [member] : []));
    getDoc.mockResolvedValue({ exists: () => false });
});
const open = (tab = "performance") => render(<MemoryRouter initialEntries={[`/company/companyUsers/auth-tech-1/${tab}`]}>
    <Context.Provider value={{ recentlySelectedCompany: "company-1", user: { uid: "manager-1" }, dataBaseUser: {}, isFeatureEnabled: () => false }}>
        <Routes><Route path="/company/companyUsers/:companyUserId/:tab" element={<CompanyUserDetails />} /></Routes>
    </Context.Provider>
</MemoryRouter>);

test("view-only managers can open download settings with the resolved membership ID", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Download", exact: true }));
    expect(screen.getByRole("dialog", { name: "Download settings" })).toHaveTextContent("company-1/membership-1/Taylor Technician");
    expect(screen.queryByRole("button", { name: "Add Performance Note" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel Download" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("performance access is required to show the download action", async () => {
    mockCanView = false;
    open();
    await screen.findByRole("heading", { name: "Taylor Technician" });
    expect(screen.queryByRole("button", { name: "Download", exact: true })).not.toBeInTheDocument();
});

test("report attachments start collapsed in each new performance note dialog", async () => {
    mockPersonnelPermission = "264";
    open();
    const addPerformanceNote = await screen.findByRole("button", { name: "Add Performance Note" });
    fireEvent.click(addPerformanceNote);

    const dialog = within(screen.getByRole("dialog", { name: "Add Performance Note" }));
    const advanced = dialog.getByText("Advanced");
    const reportTitle = dialog.getByLabelText("Report Title");
    const fileInput = dialog.getByLabelText("Files & Photos");
    expect(reportTitle).not.toBeVisible();
    expect(fileInput).not.toBeVisible();
    expect(dialog.getByLabelText("Description")).toBeVisible();
    expect(dialog.getByRole("button", { name: "Add Note" })).toBeVisible();

    fireEvent.click(advanced);
    expect(reportTitle).toBeVisible();
    expect(fileInput).toBeVisible();
    fireEvent.change(reportTitle, { target: { value: "Site report" } });

    fireEvent.click(advanced);
    expect(reportTitle).not.toBeVisible();
    fireEvent.click(advanced);
    expect(reportTitle).toHaveValue("Site report");

    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    fireEvent.click(addPerformanceNote);
    const reopenedDialog = within(screen.getByRole("dialog", { name: "Add Performance Note" }));
    expect(reopenedDialog.getByLabelText("Report Title")).not.toBeVisible();
});

test("the profile header and sections render during the initial read and stay visible during tab navigation", async () => {
    let resolveUser;
    getDocs.mockImplementationOnce(() => new Promise((resolve) => { resolveUser = resolve; }));
    mockContact.mockReturnValueOnce(new Promise(() => {}));

    open("general");
    expect(screen.getByRole("heading", { name: "Company User Profile" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Users" })).toHaveAttribute("href", "/company/companyUsers");
    expect(screen.getByRole("heading", { name: "Sections" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Onboarding/ }));
    expect(screen.getByRole("heading", { name: "Onboarding" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Loading user details");

    await act(async () => { resolveUser(snapshot([member])); });
    expect(await screen.findByRole("heading", { name: "Onboarding Checklist", exact: true })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Taylor Technician" })).toBeInTheDocument();
    const readsBeforeSwitch = getDocs.mock.calls.filter(([path]) => path === "companies/company-1/companyUsers").length;
    fireEvent.click(screen.getByRole("button", { name: /Activity/ }));
    expect(screen.getByRole("heading", { name: "Taylor Technician" })).toBeInTheDocument();
    expect(getDocs.mock.calls.filter(([path]) => path === "companies/company-1/companyUsers")).toHaveLength(readsBeforeSwitch);
});

test.each([["268", false], ["274", true]])("the Files tab opens links by membership ID with permission %s", async (permission, canEdit) => {
    mockPersonnelPermission = permission;
    open("files");
    expect(await screen.findByRole("heading", { name: "Attachments" })).toBeInTheDocument();
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledWith("companies/company-1/companyUsers/membership-1/attachments", expect.any(Function), expect.any(Function)));
    expect(Boolean(screen.queryByRole("button", { name: "Add link" }))).toBe(canEdit);
});

test("directory access alone keeps private file links hidden", async () => {
    open("files");
    expect(await screen.findByRole("heading", { name: "Saved Files" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Attachments" })).not.toBeInTheDocument();
    expect(onSnapshot).not.toHaveBeenCalledWith(expect.stringContaining("/attachments"), expect.anything(), expect.anything());
});
