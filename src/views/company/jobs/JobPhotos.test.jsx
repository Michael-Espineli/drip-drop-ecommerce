import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { getDoc, setDoc } from "firebase/firestore";
import { uploadBytes } from "firebase/storage";
import JobPhotos from "./JobPhotos";

jest.mock("../../../utils/config", () => ({ db: {}, storage: {}, auth: { currentUser: { uid: "tech" } } }));
jest.mock("firebase/firestore", () => ({
    collection: (_, ...path) => path.join("/"), doc: (first, ...parts) => parts.length
        ? parts.join("/") : { id: "new-photo", path: `${first}/new-photo` },
    orderBy: jest.fn(), query: (path) => path, serverTimestamp: () => "server-time",
    onSnapshot: (_, next) => { next({ docs: [] }); return () => {}; }, getDoc: jest.fn(), setDoc: jest.fn(),
}));
jest.mock("firebase/storage", () => ({ ref: (_, path) => path, uploadBytes: jest.fn(), getDownloadURL: jest.fn(), deleteObject: jest.fn() }));

test("renders copied repair photos and uploads a separate photo to the job", async () => {
    const photo = { id: "repair-photo", description: "Leaking pump", imageURL: "https://example.test/pump.jpg" };
    render(<JobPhotos companyId="company" jobId="job" repairRequestId="request" storedRequestPhotos={[photo]} canUpload />);
    expect(await screen.findByRole("img", { name: "Leaking pump" })).toHaveAttribute("src", photo.imageURL);
    expect(getDoc).not.toHaveBeenCalled();

    const file = new File(["image"], "after.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Choose photo"), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText("Caption (optional)"), { target: { value: "Repaired seal" } });
    fireEvent.click(screen.getByRole("button", { name: "Add photo" }));
    expect(await screen.findByText("Photo added.")).toBeInTheDocument();
    expect(uploadBytes).toHaveBeenCalledWith("companies/company/workOrders/job/photos/tech/new-photo", file, { contentType: "image/png" });
    expect(setDoc).toHaveBeenCalledWith({ id: "new-photo", path: "companies/company/workOrders/job/photos/new-photo" }, {
        caption: "Repaired seal", uploadedBy: "tech", createdAt: "server-time",
    });
});

test("loads a legacy homeowner request and hides upload from read-only billing staff", async () => {
    getDoc.mockResolvedValue({ data: () => ({ photoUrls: ["https://example.test/legacy.jpg"] }) });
    render(<JobPhotos companyId="company" jobId="job" repairRequestId="request" requestSource="homeowner" canUpload={false} />);
    expect(await screen.findByRole("img", { name: "Photo 1" })).toHaveAttribute("src", "https://example.test/legacy.jpg");
    expect(getDoc).toHaveBeenCalledWith("homeownerRepairRequests/request");
    expect(screen.queryByRole("button", { name: "Add photo" })).not.toBeInTheDocument();
});
