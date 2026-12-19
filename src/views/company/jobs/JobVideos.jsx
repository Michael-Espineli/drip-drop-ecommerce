import React, { useEffect, useState } from "react";
import { collection, doc, onSnapshot, orderBy, query } from "firebase/firestore";
import { getBlob, ref, uploadBytesResumable } from "firebase/storage";
import { auth, db, storage } from "../../../utils/config";
import { userFacingErrorMessage } from "../../../utils/permissionErrors";

const videoTypes = { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" };
const maxBytes = 60 * 1024 * 1024;
const buttonClass = "rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold disabled:opacity-50";

function fileDuration(file) {
    return new Promise((resolve) => {
        const player = document.createElement("video");
        const url = URL.createObjectURL(file);
        const finish = (duration) => {
            clearTimeout(timeout);
            player.onloadedmetadata = null;
            player.onerror = null;
            player.removeAttribute("src");
            URL.revokeObjectURL(url);
            resolve(duration);
        };
        const timeout = setTimeout(() => finish(null), 5000);
        player.preload = "metadata";
        player.onloadedmetadata = () => finish(Number.isFinite(player.duration) ? player.duration : null);
        player.onerror = () => finish(null);
        player.src = url;
    });
}

function useVideoAsset(path, limit) {
    const [asset, setAsset] = useState({ url: "", failed: false });
    useEffect(() => {
        if (!path) return undefined;
        let active = true;
        let url;
        getBlob(ref(storage, path), limit).then((blob) => {
            if (!active) return;
            url = URL.createObjectURL(blob);
            setAsset({ url, failed: false });
        }).catch(() => { if (active) setAsset({ url: "", failed: true }); });
        return () => {
            active = false;
            if (url) URL.revokeObjectURL(url);
        };
    }, [limit, path]);
    return asset;
}

function waitForVideo(jobPath, videoId) {
    return new Promise((resolve, reject) => {
        const finish = (result, failure) => {
            clearTimeout(timer);
            unsubscribe();
            if (failure) reject(failure);
            else resolve(result);
        };
        const timer = setTimeout(() => finish(null, new Error("Video processing timed out")), 120000);
        const unsubscribe = onSnapshot(doc(db, jobPath, "videoUploads", videoId), (snapshot) => {
            const result = snapshot.data();
            if (result?.state === "ready" || result?.state === "failed") finish(result);
        }, (failure) => finish(null, failure));
    });
}

function VideoPlayer({ folder, caption, duration, close }) {
    const { url, failed } = useVideoAsset(`${folder}/video.mp4`, 15 * 1024 * 1024);
    return (
        <div className="grid gap-2" aria-label={caption ? `Video: ${caption}` : "Job video"}>
            <button type="button" className={`${buttonClass} justify-self-start`} onClick={close}>Close video</button>
            {url && (
                <video controls playsInline aria-label={caption || `Job video, ${duration} seconds`} src={url}
                    className="w-full rounded-lg bg-slate-950" />
            )}
            {failed && <p role="alert" className="text-sm text-red-700">Could not load this video. Close it and try again.</p>}
            {!url && !failed && <p role="status" className="text-sm">Loading video…</p>}
        </div>
    );
}

function VideoCard({ jobPath, video, selected, select, close }) {
    const folder = `${jobPath}/videos/${video.uploadedBy}/${video.id}`;
    const { url: thumbnail } = useVideoAsset(`${folder}/preview.jpg`, 1024 * 1024);
    const duration = Math.ceil(video.durationMillis / 1000);
    return (
        <li className="overflow-hidden rounded-lg border border-slate-200 p-2">
            {selected ? <VideoPlayer folder={folder} caption={video.caption} duration={duration} close={close} /> : (
                <button type="button" aria-label={video.caption ? `Play video: ${video.caption}` : `Play video, ${duration} seconds`}
                    onClick={select} className="relative block w-full overflow-hidden rounded-md bg-slate-900 text-white">
                    {thumbnail && <img src={thumbnail} alt="" className="aspect-video w-full object-cover" />}
                    <span className={`${thumbnail ? "absolute bottom-2 left-2" : "block p-4"} rounded bg-slate-950/80 px-2 py-1 text-sm`}>Play video · {duration}s</span>
                </button>
            )}
            {video.caption && <p className="mt-2 break-words text-sm text-slate-700">{video.caption}</p>}
        </li>
    );
}

export default function JobVideos({ companyId, jobId }) {
    const jobPath = `companies/${companyId}/workOrders/${jobId}`;
    const [videos, setVideos] = useState([]);
    const [loading, setLoading] = useState(true);
    const [selected, setSelected] = useState(null);
    const [file, setFile] = useState(null);
    const [caption, setCaption] = useState("");
    const [loadError, setLoadError] = useState("");
    const [error, setError] = useState("");
    const [status, setStatus] = useState("");
    const [progress, setProgress] = useState(null);
    const [version, setVersion] = useState(0);

    useEffect(() => onSnapshot(query(collection(db, jobPath, "videos"), orderBy("createdAt", "desc")), (snapshot) => {
        setVideos(snapshot.docs.map((record) => ({ ...record.data(), id: record.id })));
        setLoading(false);
        setLoadError("");
    }, (failure) => {
        setLoadError(userFacingErrorMessage(failure, "Could not load job videos."));
        setLoading(false);
    }), [jobPath, version]);

    const submit = async (event) => {
        event.preventDefault();
        if (!file || progress !== null) return;
        const form = event.currentTarget;
        const type = Object.values(videoTypes).includes(file.type) ? file.type : videoTypes[file.name.split(".").pop().toLowerCase()];
        setError("");
        setStatus("");
        if (!type || !file.size || file.size > maxBytes) {
            setError("Choose an MP4, MOV, or WebM video up to 60 MB.");
            return;
        }
        const uid = auth.currentUser?.uid;
        if (!uid) {
            setError("Sign in to add a video.");
            return;
        }
        const videoId = doc(collection(db, jobPath, "videos")).id;
        const source = ref(storage, `${jobPath}/videoUploads/${uid}/${videoId}`);
        setProgress(0);
        try {
            const duration = await fileDuration(file);
            if (duration !== null && duration > 30) {
                setError("Choose a video that is 30 seconds or shorter.");
                return;
            }
            const upload = uploadBytesResumable(source, file, { contentType: type, customMetadata: { caption: caption.trim() } });
            await new Promise((resolve, reject) => upload.on("state_changed", (snapshot) => {
                setProgress(Math.round(snapshot.bytesTransferred / snapshot.totalBytes * 100));
            }, reject, resolve));
            setProgress(100);
            const publication = await waitForVideo(jobPath, videoId);
            if (publication.state === "failed") {
                setError(publication.message || "Could not process this video. Try uploading it again.");
                return;
            }
            form.reset();
            setCaption("");
            setFile(null);
            setStatus("Video added.");
        } catch (failure) {
            setError(userFacingErrorMessage(failure, "Could not add this video. Try again."));
        } finally {
            setProgress(null);
        }
    };

    return (
        <section aria-label="Job videos" className="grid gap-3 border-t border-slate-200 pt-4">
            <h4 className="font-semibold">Job Videos</h4>
            <p className="text-sm text-slate-600">Staff only · Up to 30 seconds</p>
            <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
                <label className="grid gap-1 text-sm font-medium">Choose video
                    <input type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" disabled={progress !== null}
                        onChange={(event) => setFile(event.target.files[0])} />
                </label>
                <label className="grid gap-1 text-sm font-medium">Video caption (optional)
                    <input className="rounded-md border px-3 py-2" maxLength={250} value={caption} disabled={progress !== null}
                        onChange={(event) => setCaption(event.target.value)} />
                </label>
                <button type="submit" className={buttonClass} disabled={!file || progress !== null}>Add video</button>
            </form>
            {progress !== null && <div role="status" className="text-sm">
                {progress === 100 ? "Preparing video…" : <>Uploading video… <progress aria-label="Video upload" value={progress} max={100} /></>}
            </div>}
            {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
            {status && <p role="status" className="text-sm">{status}</p>}
            {loadError && <p role="alert" className="text-sm text-red-700">{loadError} <button type="button" className="underline" onClick={() => setVersion((value) => value + 1)}>Retry</button></p>}
            {videos.length > 0 ? (
                <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {videos.map((video) => <VideoCard key={video.id} jobPath={jobPath} video={video} selected={video.id === selected}
                        select={() => setSelected(video.id)} close={() => setSelected(null)} />)}
                </ul>
            ) : !loading && !loadError && <p className="text-sm text-slate-600">No videos have been added to this job.</p>}
        </section>
    );
}
