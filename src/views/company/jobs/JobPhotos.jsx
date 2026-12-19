import React, { useEffect, useState } from "react";
import { collection, doc, getDoc, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "firebase/firestore";
import { deleteObject, getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { auth, db, storage } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";
import { repairRequestPhotoSnapshot } from "../../../utils/repairRequestPhotos";
import JobVideos from "./JobVideos";

const photoTypes = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const photoObject = (companyId, jobId, uploader, photoId) =>
    ref(storage, `companies/${companyId}/workOrders/${jobId}/photos/${uploader}/${photoId}`);

function Gallery({ photos, empty }) {
    if (!photos.length) return <p className="text-sm text-slate-600">{empty}</p>;
    return (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {photos.map(({ imageURL, description }, index) => (
                <li key={imageURL}>
                    <a href={imageURL} target="_blank" rel="noreferrer" className="block rounded-md focus-visible:ring-2 focus-visible:ring-blue-600">
                        <img src={imageURL} alt={description || `Photo ${index + 1}`} loading="lazy"
                            className="aspect-square w-full rounded-md border border-slate-200 bg-slate-50 object-cover" />
                    </a>
                    {description && <p className="mt-1 break-words text-sm text-slate-600">{description}</p>}
                </li>
            ))}
        </ul>
    );
}

export default function JobPhotos({ companyId, jobId, storedRequestPhotos, repairRequestId, requestSource, canUpload }) {
    const [photos, setPhotos] = useState(null);
    const [requestPhotos, setRequestPhotos] = useState(() => repairRequestPhotoSnapshot(storedRequestPhotos));
    const [error, setError] = useState("");
    const [uploadError, setUploadError] = useState("");
    const [uploading, setUploading] = useState(false);
    const [uploaded, setUploaded] = useState("");
    const [file, setFile] = useState(null);
    const [caption, setCaption] = useState("");
    const [refresh, setRefresh] = useState(0);

    useEffect(() => {
        let active = true;
        if (Array.isArray(storedRequestPhotos) || !repairRequestId) {
            setRequestPhotos(repairRequestPhotoSnapshot(storedRequestPhotos));
            return undefined;
        }
        const source = requestSource === "homeowner"
            ? doc(db, "homeownerRepairRequests", repairRequestId)
            : doc(db, "companies", companyId, "repairRequests", repairRequestId);
        getDoc(source).then((record) => {
            if (active) setRequestPhotos(repairRequestPhotoSnapshot(record.data()?.photoUrls));
        }).catch(() => { if (active) setRequestPhotos([]); });
        return () => { active = false; };
    }, [companyId, repairRequestId, requestSource, storedRequestPhotos]);

    useEffect(() => {
        let active = true;
        let generation = 0;
        const unsubscribe = onSnapshot(query(collection(db, "companies", companyId, "workOrders", jobId, "photos"), orderBy("createdAt", "desc")), async (snapshot) => {
            const request = ++generation;
            const results = await Promise.allSettled(snapshot.docs.map(async (record) => {
                const { uploadedBy, caption: description } = record.data();
                return { description, imageURL: await getDownloadURL(photoObject(companyId, jobId, uploadedBy, record.id)) };
            }));
            if (!active || request !== generation) return;
            setPhotos(results.filter((result) => result.status === "fulfilled").map((result) => result.value));
            setError(results.some((result) => result.status === "rejected") ? "Some job photos could not be opened." : "");
        }, (failure) => { if (active) setError(userFacingErrorMessage(failure, "Could not load job photos.")); });
        return () => { active = false; unsubscribe(); };
    }, [companyId, jobId, refresh]);

    const save = async (event) => {
        event.preventDefault();
        if (!file || uploading || !canUpload) return;
        setUploadError("");
        setUploaded("");
        if (!photoTypes.includes(file.type) || !file.size || file.size >= 10 * 1024 * 1024) {
            setUploadError("Choose a JPEG, PNG, WebP, or GIF smaller than 10 MB.");
            return;
        }
        const userId = auth.currentUser?.uid;
        if (!userId) {
            setUploadError("Sign in to add a photo.");
            return;
        }
        const form = event.currentTarget;
        const record = doc(collection(db, "companies", companyId, "workOrders", jobId, "photos"));
        const object = photoObject(companyId, jobId, userId, record.id);
        setUploading(true);
        let fileSaved = false;
        try {
            await uploadBytes(object, file, { contentType: file.type });
            fileSaved = true;
            await setDoc(record, { uploadedBy: userId, caption: caption.trim(), createdAt: serverTimestamp() });
            form.reset();
            setCaption("");
            setFile(null);
            setUploaded("Photo added.");
        } catch (failure) {
            if (fileSaved) await deleteObject(object).catch(() => {});
            setUploadError(userFacingErrorMessage(failure, "Could not add this photo."));
        } finally {
            setUploading(false);
        }
    };

    return (
        <section className="grid gap-5 rounded-xl border border-slate-200 bg-white p-5" aria-label="Job photos">
            <h3 className="text-lg font-bold">Job Photos</h3>
            {canUpload && (
                <form className="flex flex-wrap items-end gap-3" onSubmit={save}>
                    <label className="grid gap-1 text-sm font-medium">Choose photo
                        <input type="file" accept={photoTypes.join(",")} disabled={uploading} onChange={(event) => setFile(event.target.files[0])} />
                    </label>
                    <label className="grid gap-1 text-sm font-medium">Caption (optional)
                        <input className="rounded-md border px-3 py-2" maxLength={250} value={caption} disabled={uploading}
                            onChange={(event) => setCaption(event.target.value)} />
                    </label>
                    <button type="submit" className="rounded-md bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                        disabled={uploading || !file}>{uploading ? "Adding photo…" : "Add photo"}</button>
                </form>
            )}
            {uploadError && <p role="alert" className="text-sm text-red-700">{uploadError}</p>}
            {uploaded && <p role="status" className="text-sm">{uploaded}</p>}
            {error && <p role="alert" className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => setRefresh((version) => version + 1)}>Retry</button></p>}
            {photos ? <Gallery photos={photos} empty="No photos have been added to this job." /> : !error && <p className="text-sm">Loading photos…</p>}
            {requestPhotos.length > 0 && (
                <section aria-label="Repair request photos" className="grid gap-3 border-t border-slate-200 pt-4">
                    <h4 className="font-semibold">From the Repair Request</h4>
                    <Gallery photos={requestPhotos} />
                </section>
            )}
            {canUpload && <JobVideos companyId={companyId} jobId={jobId} />}
        </section>
    );
}
