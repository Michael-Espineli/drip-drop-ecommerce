import { collection, getDocs, query, where, writeBatch } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import toast from 'react-hot-toast';
import { functions } from './config';
import { endCustomerPipelineRowsForInactiveCustomer } from './customerPipeline';

export async function loadCustomerRelations({ db, companyId, customerId, includeEquipment = true }) {
    const recordsBy = async (name, field, value) => (await getDocs(query(
        collection(db, 'companies', companyId, name), where(field, '==', value)
    ))).docs;
    const forCustomer = (records) => Array.from(new Map(records
        .filter(record => !record.data().customerId || record.data().customerId === customerId)
        .map(record => [record.ref.path, record])).values());

    const serviceLocationDocs = await recordsBy('serviceLocations', 'customerId', customerId);
    const bodiesByOwner = await Promise.all([
        recordsBy('bodiesOfWater', 'customerId', customerId),
        ...serviceLocationDocs.map(location => recordsBy('bodiesOfWater', 'serviceLocationId', location.id)),
    ]);
    const bodyOfWaterDocs = forCustomer(bodiesByOwner.flat());
    const equipmentByOwner = includeEquipment ? await Promise.all([
        recordsBy('equipment', 'customerId', customerId),
        ...serviceLocationDocs.map(location => recordsBy('equipment', 'serviceLocationId', location.id)),
        ...bodyOfWaterDocs.map(body => recordsBy('equipment', 'bodyOfWaterId', body.id)),
    ]) : [];

    return { serviceLocationDocs, bodyOfWaterDocs, equipmentDocs: forCustomer(equipmentByOwner.flat()) };
}

export async function deactivateCustomerOption({ db, companyId, customerId, option, user, dataBaseUser }) {
    if (option === 'locations' || option === 'equipment') {
        const { serviceLocationDocs, bodyOfWaterDocs, equipmentDocs } = await loadCustomerRelations({
            db, companyId, customerId, includeEquipment: option === 'equipment',
        });
        const records = option === 'equipment' ? equipmentDocs : [...serviceLocationDocs, ...bodyOfWaterDocs];
        const activeRecords = records.filter(record => {
            const { active, isActive } = record.data();
            return active !== false || isActive !== false;
        });
        for (let offset = 0; offset < activeRecords.length; offset += 450) {
            const batch = writeBatch(db);
            activeRecords.slice(offset, offset + 450).forEach(record => {
                batch.update(record.ref, { active: false, isActive: false });
            });
            await batch.commit();
        }
        return { updated: activeRecords.length };
    }
    if (option === 'pipeline') {
        const ended = await endCustomerPipelineRowsForInactiveCustomer({
            companyId,
            customerId,
            actorId: user?.uid || '',
            actorName: `${dataBaseUser?.firstName || ''} ${dataBaseUser?.lastName || ''}`.trim() || user?.displayName || user?.email || '',
        });
        return { ended };
    }

    const callable = httpsCallable(functions, 'deactivateCustomerServices', { timeout: 130000 });
    const result = await callable({
        companyId, customerId, action: option,
        ...(option === 'routes' ? { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone } : {}),
    });
    return result.data;
}

export function notifyCustomerStatusChange(nextActive, results) {
    toast.success(nextActive ? 'Customer marked active.' : 'Customer marked inactive.');
    if (results.routes?.visitsForReview) {
        toast(`${results.routes.visitsForReview} upcoming visit(s) tied to jobs, coverage, or started tasks need individual review.`, { duration: 8000 });
    }
    if (results.billing?.paymentsForReview) {
        toast(`${results.billing.paymentsForReview} completed payment(s) need review in Billing.`, { duration: 8000 });
    }
    if (results.billing?.legacySubscriptionsForReview) {
        toast(`${results.billing.legacySubscriptionsForReview} older subscription(s) need individual review in the company’s Stripe account.`, { duration: 10000 });
    }
}
