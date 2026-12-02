import React, { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { getDocs, onSnapshot, updateDoc } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../../../context/AuthContext";
import MyRoutePanel from "./MyRoutePanel";

jest.mock("../../../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../../../utils/config", () => ({ db: {}, functions: {} }));
jest.mock("firebase/firestore", () => ({
    collection: (_, ...parts) => parts.join("/"), doc: (_, ...parts) => parts.join("/"),
    getDoc: jest.fn(), getDocs: jest.fn(), onSnapshot: jest.fn(), updateDoc: jest.fn(), query: (path) => path,
    limit: jest.fn(), where: jest.fn(),
}));
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));

const snapshot = (id, fields) => ({ id, data: () => fields });
const call = jest.fn();
const mount = (settings = {}) => {
    function Profile() {
        const [dataBaseUser, setDataBaseUser] = useState({ id: "tech", settings });
        return <Context.Provider value={{ recentlySelectedCompany: "pool", user: { uid: "tech" }, dataBaseUser, setDataBaseUser }}>
            <MyRoutePanel />
        </Context.Provider>;
    }
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><Profile /></MemoryRouter>);
};

beforeEach(() => {
    jest.clearAllMocks();
    onSnapshot.mockImplementation((_, next) => {
        next(snapshot("companyWide", { requireEmployeeRouteMileage: true }));
        return () => {};
    });
    updateDoc.mockResolvedValue(undefined);
    httpsCallable.mockReturnValue(call);
    call.mockImplementation(async ({ action, startMileage, endMileage }) => ({
        data: { route: action === "finish" ? { endTime: Date.now(), status: "Finished" }
            : action === "start" ? { startTime: Date.now(), status: "In Progress" } : { startMileage, endMileage } },
    }));
});

function routesFor(workerType, route = {}) {
    getDocs.mockImplementation(async (path) => ({
        docs: path.endsWith("/companyUsers")
            ? [snapshot("worker", { workerType })]
            : [snapshot("route", { name: "North Route", status: "Did Not Start", totalStops: 3, ...route })],
    }));
}

test("a contractor can dismiss prompts and add both readings after the route is finished", async () => {
    routesFor("Independent Contractor");
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Start Route" }));
    expect(screen.getByLabelText("Start Mileage")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Don’t Ask Again" }));
    await waitFor(() => expect(screen.queryByLabelText("Start Mileage")).not.toBeInTheDocument());
    expect(updateDoc).toHaveBeenCalledWith("users/tech", { "settings.promptForRouteMileage": false });
    fireEvent.click(screen.getByRole("button", { name: "Start Route" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finish Route" }));
    await screen.findByText(/Finished ·/);
    expect(call).toHaveBeenLastCalledWith(expect.objectContaining({ companyId: "pool", routeId: "route", action: "finish" }));
    expect(call.mock.calls.at(-1)[0]).not.toHaveProperty("endMileage");
    fireEvent.click(screen.getByRole("button", { name: "Add Mileage" }));
    fireEvent.change(screen.getByLabelText("Start Mileage"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("End Mileage"), { target: { value: "270" } });
    fireEvent.click(screen.getByRole("button", { name: "Save Mileage" }));
    await screen.findByText("Mileage saved.");
    expect(call).toHaveBeenLastCalledWith(expect.objectContaining({ action: "mileage", startMileage: 250, endMileage: 270 }));
    expect(screen.getByText(/Finished ·/)).toBeInTheDocument();
});

test("the employee requirement takes precedence over a saved opt-out", async () => {
    routesFor("Employee", { startTime: Date.now(), status: "In Progress", startMilage: 130 });
    call.mockRejectedValueOnce({ code: "functions/failed-precondition", message: "Your company requires both starting and ending mileage for employee routes." });
    mount({ promptForRouteMileage: false });
    fireEvent.click(await screen.findByRole("button", { name: "Finish Route" }));
    expect(screen.getByLabelText("Start Mileage")).toHaveValue(130);
    expect(screen.getByLabelText("End Mileage")).toBeRequired();
    expect(screen.queryByRole("button", { name: "Continue Without Mileage" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Don’t Ask Again" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("End Mileage"), { target: { value: "155" } });
    fireEvent.click(screen.getByRole("button", { name: "Finish Route" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your company requires both starting and ending mileage");
    fireEvent.click(screen.getByRole("button", { name: "Finish Route" }));
    await screen.findByText(/Finished ·/);
});
