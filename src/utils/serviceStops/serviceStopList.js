import { addDays, isValid, parseISO } from 'date-fns';
import { collection, documentId, getDocsFromServer, limit, orderBy, query, startAfter, where } from 'firebase/firestore';

const READ_BATCH_SIZE = 500;
const finishedStatuses = new Set(['finished', 'completed', 'complete', 'done']);
const canceledStatuses = new Set(['canceled', 'cancelled']);
const statusKey = (value) => String(value || '').toLowerCase().replace(/[^a-z]/g, '');
const firstText = (...values) => values.find((value) => typeof value === 'string' && value.trim())?.trim() || '';

export const SERVICE_STOPS_PATH = '/company/serviceStops';
export const UNFINISHED_STOPS_PATH = `${SERVICE_STOPS_PATH}/unfinished`;

export function parseServiceDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null;
    const date = parseISO(value);
    return isValid(date) ? date : null;
}

function stopDate(value) {
    const date = value?.toDate?.() ?? (typeof value === 'string' ? parseISO(value) : value);
    return (date instanceof Date && isValid(date)) ? date : null;
}

function stopStatus(stop) {
    const storedStatus = firstText(stop.operationStatus, stop.status);
    const key = statusKey(storedStatus);
    if (canceledStatuses.has(key) || stop.canceledAt || stop.cancelledAt) return ['canceled', 'Canceled'];
    if (key === 'skipped' || stop.skippedAt) return ['skipped', 'Skipped'];
    if (finishedStatuses.has(key) || stop.endTime || stop.completedAt || stop.completedDate || stop.finishedAt) {
        return ['finished', 'Finished'];
    }
    if (key === 'started' || key === 'inprogress' || stop.startTime) return ['unfinished', 'In Progress'];
    return ['unfinished', key === 'notfinished' ? 'Not Finished' : storedStatus || 'Not Finished'];
}

function toListRow(id, stop) {
    const [statusGroup, statusLabel] = stopStatus(stop);
    return {
        id,
        serviceDate: stopDate(stop.serviceDate),
        customerName: firstText(stop.customerName),
        technician: firstText(stop.tech, stop.technicianName),
        streetAddress: firstText(stop.address?.streetAddress, stop.streetAddress),
        type: firstText(stop.type, stop.serviceStopTypeName, stop.serviceStopType, stop.payTypeName, stop.typeName),
        statusGroup,
        statusLabel,
    };
}

export async function loadServiceStops(db, companyId, { from, to, isActive, maxRows = Infinity }) {
    const stops = collection(db, 'companies', companyId, 'serviceStops');
    const allDates = !from && !to;
    const constraints = allDates
        // Firestore status filters omit documents with missing status fields. Scan by ID so older stops stay visible.
        ? [orderBy(documentId())]
        : [where('serviceDate', '>=', parseServiceDate(from)), where('serviceDate', '<', addDays(parseServiceDate(to), 1)), orderBy('serviceDate')];
    const rows = [];
    let cursor;
    while (isActive()) {
        const { docs } = await getDocsFromServer(query(stops, ...constraints, ...(cursor ? [startAfter(cursor)] : []), limit(READ_BATCH_SIZE)));
        if (!isActive()) break;
        for (const doc of docs) {
            const row = toListRow(doc.id, doc.data());
            if (allDates && row.statusGroup !== 'unfinished') continue;
            rows.push(row);
            if (rows.length === maxRows) return rows;
        }
        if (docs.length < READ_BATCH_SIZE) break;
        cursor = docs[docs.length - 1];
    }
    return rows;
}

const typeOrder = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

export function filterAndSortServiceStops(rows, { status, search, sort }) {
    const term = search.trim().toLowerCase();
    return rows.filter((row) => (
        (status === 'all' || status === row.statusGroup) &&
        (!term || [row.customerName, row.technician, row.streetAddress, row.type].some((name) => name.toLowerCase().includes(term)))
    )).sort((left, right) => {
        if (sort === 'type') {
            const byType = Number(!left.type) - Number(!right.type) || typeOrder.compare(left.type, right.type);
            if (byType) return byType;
        }
        const missingDate = Number(!left.serviceDate) - Number(!right.serviceDate);
        const byDate = (left.serviceDate?.getTime() || 0) - (right.serviceDate?.getTime() || 0);
        return missingDate || (sort === 'newest' ? -byDate : byDate) || left.id.localeCompare(right.id);
    });
}
