import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { onSnapshot } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { Context } from "../context/AuthContext";
import { ALERTS_NOTIFICATIONS_FEATURE_FLAG_ID } from "../utils/models/AlertNotification";
import Header from "./Header";

jest.mock("../context/AuthContext", () => ({ Context: require("react").createContext() }));
jest.mock("../context/ThemeContext", () => ({ useTheme: () => ({ isDarkMode: false }) }));
jest.mock("../utils/config", () => ({ db: {} }));
jest.mock("./CompanyCommandSearch", () => () => null);
jest.mock("../views/components/chat/StartChatModal", () => () => null);
jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("firebase/firestore", () => ({
  collection: (_, ...segments) => segments.join("/"),
  doc: (_, ...segments) => segments.join("/"),
  getDocs: jest.fn(),
  onSnapshot: jest.fn(() => () => {}),
}));

function header(loadCompanyOverview) {
  return (
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{
        accountType: "Company",
        user: { uid: "staff" },
        recentlySelectedCompany: "co",
        featureFlagsLoaded: true,
        isFeatureEnabled: (flag) => flag === ALERTS_NOTIFICATIONS_FEATURE_FLAG_ID,
        hasCompanyPermission: () => false,
      }}>
        <Header loadCompanyOverview={loadCompanyOverview} />
      </Context.Provider>
    </MemoryRouter>
  );
}

test("the notification inbox stays accessible when the workspace defers alert-history reads", async () => {
  onSnapshot.mockImplementation(() => () => {});
  const loadInbox = jest.fn().mockResolvedValue({ data: { alerts: [] } });
  httpsCallable.mockReturnValue(loadInbox);
  const { rerender } = render(header(false));
  expect(screen.getByRole("link", { name: "Notifications" })).toHaveAttribute("href", "/company/alerts");
  expect(loadInbox).not.toHaveBeenCalled();

  rerender(header(true));
  await waitFor(() => expect(loadInbox).toHaveBeenCalledWith({ action: "list", companyId: "co", platformPreview: false }));
});
