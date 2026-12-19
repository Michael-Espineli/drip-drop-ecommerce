import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { onSnapshot } from "firebase/firestore";
import { uploadBytesResumable } from "firebase/storage";
import JobVideos from "./JobVideos";

jest.mock("../../../utils/config", () => ({ auth: { currentUser: { uid: "tech" } }, db: {}, storage: {}, functions: {} }));
jest.mock("firebase/firestore", () => ({
    collection: (_, ...parts) => parts.join("/"), doc: (_, ...parts) => ({ id: "new-video", path: parts.join("/") }), orderBy: jest.fn(),
    query: (path) => path, onSnapshot: jest.fn(),
}));
jest.mock("firebase/storage", () => ({ ref: (_, path) => path, uploadBytesResumable: jest.fn() }));

function duration(value) {
    const create = document.createElement.bind(document);
    jest.spyOn(document, "createElement").mockImplementation((tag, ...options) => {
        const node = create(tag, ...options);
        if (tag === "video") {
            Object.defineProperty(node, "duration", { value });
            Object.defineProperty(node, "src", { set: () => setTimeout(() => node.onloadedmetadata?.(), 0) });
        }
        return node;
    });
}

beforeEach(() => {
    global.URL.createObjectURL = jest.fn(() => "blob:test");
    global.URL.revokeObjectURL = jest.fn();
    onSnapshot.mockImplementation((path, next) => {
        if (path?.path?.includes("videoUploads")) queueMicrotask(() => next({ data: () => ({ state: "ready" }) }));
        else next({ docs: [] });
        return () => {};
    });
});
afterEach(() => jest.restoreAllMocks());

test("validates clip length before uploading and publishes a caption with a valid video", async () => {
    duration(4);
    uploadBytesResumable.mockReturnValue({ on: (_, next, _error, finish) => {
        next({ bytesTransferred: 10, totalBytes: 10 });
        finish();
    } });
    render(<JobVideos companyId="company" jobId="job" />);
    const file = new File(["clip"], "pump.mov", { type: "video/quicktime" });
    fireEvent.change(screen.getByLabelText("Choose video"), { target: { files: [file] } });
    fireEvent.change(screen.getByRole("textbox", { name: "Video caption (optional)" }), { target: { value: "Pump running" } });
    fireEvent.click(screen.getByRole("button", { name: "Add video" }));
    expect(await screen.findByText("Video added.")).toBeInTheDocument();
    expect(uploadBytesResumable).toHaveBeenCalledWith("companies/company/workOrders/job/videoUploads/tech/new-video", file, {
        contentType: "video/quicktime", customMetadata: { caption: "Pump running" },
    });
    expect(onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ path: "companies/company/workOrders/job/videoUploads/new-video" }), expect.any(Function), expect.any(Function));
});

test("leaves an over-limit video out of the upload queue", async () => {
    duration(31);
    render(<JobVideos companyId="company" jobId="job" />);
    const file = new File(["clip"], "long.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Choose video"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Add video" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("30 seconds or shorter");
    expect(uploadBytesResumable).not.toHaveBeenCalled();
});
