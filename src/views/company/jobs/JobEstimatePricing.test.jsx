import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { httpsCallable } from "firebase/functions";
import { appConfirm } from "../../../utils/appDialog";
import JobEstimatePricing, { jobPricingTerms } from "./JobEstimatePricing";

jest.mock("firebase/functions", () => ({ httpsCallable: jest.fn() }));
jest.mock("../../../utils/config", () => ({ functions: {} }));
jest.mock("../../../utils/callableAuth", () => ({ getCallableAuthPayload: async () => ({ idToken: "office" }) }));
jest.mock("../../../utils/appDialog", () => ({ appConfirm: jest.fn() }));

test("an updating estimate can omit the cap and rejects invalid amounts", () => {
    expect(jobPricingTerms({ mode: "updating", hourlyRate: "75.50", cap: "" }))
        .toEqual({ mode: "updating", hourlyRateCents: 7550 });
    expect(jobPricingTerms({ mode: "updating", hourlyRate: "75.50", cap: "0" })).toBeNull();
    expect(jobPricingTerms({ mode: "updating", hourlyRate: "75.505", cap: "" })).toBeNull();
});

test("resending prepares the request again after the customer email is corrected", async () => {
    let agreementId = "old-estimate";
    const pricing = jest.fn(async ({ action }) => {
        if (action === "prepare") agreementId = "corrected-estimate";
        return { data: action === "prepare" ? { agreementId }
            : { canManage: true, mode: "fixed", pendingAgreementId: agreementId, pendingStatus: "draft" } };
    });
    const email = jest.fn(async () => ({ data: { status: 200 } }));
    httpsCallable.mockImplementation((_, name) => name === "manageJobEstimatePricing" ? pricing : email);
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <JobEstimatePricing companyId="company" jobId="job" />
    </MemoryRouter>);
    expect(await screen.findByRole("link", { name: "Open DripDrop estimate" })).toHaveAttribute("href", "/company/sales/agreements/old-estimate");
    fireEvent.click(screen.getByRole("button", { name: "Resend approval email" }));
    expect(await screen.findByText("Approval email sent.")).toBeVisible();
    expect(email).toHaveBeenCalledWith(expect.objectContaining({ agreementId: "corrected-estimate" }));
    expect(screen.getByRole("link", { name: "Open DripDrop estimate" })).toHaveAttribute("href", "/company/sales/agreements/corrected-estimate");
});

test("customer approval releases the reviewed invoice above the original limit", async () => {
    appConfirm.mockResolvedValue(true);
    let summary = {
        mode: "updating", accepted: true, canManage: true, originalTotalCents: 16000,
        hourlyRateCents: 10000, capCents: 17000, totalCents: 22000, overCap: true,
    };
    const scope = { companyId: "company", jobId: "job", idToken: "office" };
    const pricing = jest.fn(async ({ action, capCents }) => {
        if (action === "increaseCap") {
            summary = { ...summary, pendingAgreementId: "cap-approval", pendingStatus: "sent", pendingCapCents: capCents };
            return { data: { agreementId: "cap-approval" } };
        }
        return { data: summary };
    });
    const email = jest.fn(async () => ({ data: { status: 200, testMode: true } }));
    const issue = jest.fn(async () => {
        summary = { ...summary, invoiceId: "invoice", reviewHash: "" };
        return { data: { invoiceId: "invoice" } };
    });
    httpsCallable.mockImplementation((_, name) => ({
        manageJobEstimatePricing: pricing, sendServiceAgreementEmail: email, createJobSalesInvoice: issue,
    })[name]);

    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <JobEstimatePricing companyId="company" jobId="job" />
    </MemoryRouter>);
    fireEvent.click(await screen.findByRole("button", { name: "Review invoice" }));
    const issueButton = screen.getByRole("button", { name: "Issue invoice" });
    expect(issueButton).toBeDisabled();
    expect(screen.getByText(/customer approval required/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Request higher limit" }));
    fireEvent.change(screen.getByLabelText("New not-to-exceed amount"), { target: { value: "240" } });
    fireEvent.click(screen.getByRole("button", { name: "Send approval request" }));
    expect(await screen.findByText("Waiting for customer approval")).toBeInTheDocument();
    expect(pricing).toHaveBeenCalledWith({ ...scope, action: "increaseCap", capCents: 24000 });
    expect(email).toHaveBeenCalledWith({ companyId: "company", agreementId: "cap-approval", idToken: "office" });
    expect(issueButton).toBeDisabled();
    expect(issue).not.toHaveBeenCalled();

    summary = { ...summary, capCents: 24000, pendingStatus: "accepted", overCap: false, reviewHash: "review-220" };
    fireEvent.focus(window);
    await waitFor(() => expect(issueButton).toBeEnabled());
    fireEvent.click(issueButton);
    expect(await screen.findByText("Invoice issued.")).toBeInTheDocument();
    expect(issue).toHaveBeenCalledWith({ ...scope, pricingReviewHash: "review-220" });
    expect(await screen.findByRole("link", { name: "Open sales invoice" })).toHaveAttribute("href", "/company/sales/invoices/invoice");
});
