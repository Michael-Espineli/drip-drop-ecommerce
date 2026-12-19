import { httpsCallable } from 'firebase/functions';
import { v4 as uuidv4 } from 'uuid';
import { functions, auth } from './config';

const pendingRequests = new Map();
const stopReference = stop => ({
    id: stop.id, techId: stop.techId || '',
    serviceDateMillis: Math.trunc((stop.serviceDate?.toDate?.() || new Date(stop.serviceDate)).getTime()),
    ...(stop.assignmentRevision != null ? { assignmentRevision: stop.assignmentRevision } : {}),
});

export const hasServiceStopStarted = (stop = {}) => Boolean(stop && (stop.startTime || stop.startedAt || stop.endTime || stop.finishedAt ||
    stop.completedAt || stop.reopenedVisit || Number(stop.actualTime) > 0 ||
    ['started', 'inprogress', 'finished', 'completed', 'complete', 'done', 'skipped', 'cancelled', 'canceled'].includes(
        String(stop.operationStatus || stop.status || '').replace(/[^a-z]/gi, '').toLowerCase())));

export const routeMovePayload = ({ companyId, stops, techId, serviceDate, action = 'oneTime', reason, endTime }) => {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const selection = stops.map(stopReference).sort((a, b) => a.id.localeCompare(b.id));
    if (action !== 'oneTime') selection.forEach(stop => { stop.assignmentRevision ??= 0; });
    if (action === 'reopenStop') return { action, companyId, timeZone, stops: selection };
    const day = new Date(serviceDate);
    if (Number.isNaN(day.getTime())) throw new Error('Select a valid move date.');
    const serviceDateKey = [day.getFullYear(), String(day.getMonth() + 1).padStart(2, '0'), String(day.getDate()).padStart(2, '0')].join('-');
    return {
        action, companyId, techId, serviceDateKey, timeZone, stops: selection,
        ...(action === 'resetAndMove' && { reason: reason?.trim() || '' }),
        ...(action === 'followUp' && endTime && { endTimeMillis: new Date(endTime).getTime() }),
    };
};

export async function moveRouteStops(options) {
    const payload = routeMovePayload(options);
    const key = `${auth?.currentUser?.uid || ''}:${JSON.stringify(payload)}`;
    // Retain identity on transport failure so a retry can recover a committed
    // result even when its original response never reached the browser.
    if (!pendingRequests.has(key)) pendingRequests.set(key, uuidv4());
    const response = await httpsCallable(functions, 'manageRouteWork')({ ...payload, requestId: pendingRequests.get(key) });
    if (response.data?.status !== 200) throw new Error(response.data?.error || 'The move was not confirmed.');
    pendingRequests.delete(key);
    return response.data;
}
