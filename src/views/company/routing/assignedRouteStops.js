import { arrayUnion, doc, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { v4 as uuid } from 'uuid';
import { db, storage } from '../../../utils/config';
import { isCancelledVisit } from '../../../utils/plannedVisitSchedule';

export const isAssignedStopFinished = (stop) => (
    ['finished', 'complete', 'completed', 'done'].includes(String(stop.operationStatus || stop.status || '').trim().toLowerCase())
);

const sameAssignment = (snapshot, uid, previous) => {
    const stop = snapshot.data();
    if (!stop || stop.techId !== uid || (stop.assignmentRevision || 0) !== (previous.assignmentRevision || 0) ||
        !stop.serviceDate?.isEqual?.(previous.serviceDate)) {
        throw new Error('This stop changed. Refresh your route and try again.');
    }
    if (isCancelledVisit(stop.operationStatus || stop.status) || stop.followUpServiceStopId || stop.agreementServiceHold != null) {
        throw new Error('This stop is no longer available to finish.');
    }
    return stop;
};

export async function finishAssignedStop(companyId, uid, previous, policy, photoFile) {
    const stopRef = doc(db, 'companies', companyId, 'serviceStops', previous.id);

    if (photoFile) {
        const id = uuid();
        const photoRef = ref(storage, `companies/${companyId}/technicianStopPhotos/${previous.id}/${id}`);
        await uploadBytes(photoRef, photoFile);
        const imageURL = await getDownloadURL(photoRef);
        await runTransaction(db, async (transaction) => {
            const stop = sameAssignment(await transaction.get(stopRef), uid, previous);
            if (!isAssignedStopFinished(stop)) {
                transaction.update(stopRef, { photoUrls: arrayUnion({ id, description: '', imageURL }) });
            }
        });
    }

    const requestId = `comp_ss_completion_${uuid()}`;
    const workRef = doc(db, 'companies', companyId, 'serviceStopCompletionWork', previous.id);
    await runTransaction(db, async (transaction) => {
        const stop = sameAssignment(await transaction.get(stopRef), uid, previous);
        if (isAssignedStopFinished(stop)) return;
        if (policy.requirePhoto && !stop.photoUrls?.length) {
            throw new Error('Attach a photo before finishing this stop.');
        }

        const previousEnd = stop.reopenedVisit?.endTime || stop.endTime || stop.completedAt || stop.finishedAt;
        const endTime = previousEnd || Timestamp.now();
        const startTime = stop.startTime || stop.startedAt;
        const duration = previousEnd
            ? Number(stop.reopenedVisit?.duration ?? stop.duration) || 0
            : startTime?.toMillis ? Math.max(0, Math.floor((endTime.toMillis() - startTime.toMillis()) / 60000)) : 0;
        const sendServiceReport = policy.sendReport === true && !previousEnd;
        transaction.update(stopRef, {
            operationStatus: 'Finished', endTime, duration,
            completionWorkStatus: 'queued', completionWorkRequestId: requestId,
            completionWorkQueuedAt: serverTimestamp(), completionWorkQueuedByUserId: uid,
            completionWorkSendServiceReport: sendServiceReport,
        });
        transaction.set(workRef, {
            id: previous.id, requestId, companyId, serviceStopId: previous.id, status: 'queued',
            queuedAt: serverTimestamp(), queuedByUserId: uid, sendServiceReport, operationStatus: 'Finished',
            serviceDate: stop.serviceDate, techId: uid, techName: typeof stop.tech === 'string' ? stop.tech : '', attempts: 0,
        }, { merge: true });
    });
}
