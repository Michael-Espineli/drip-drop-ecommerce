import { doc, getDoc } from "firebase/firestore";
import { getCustomerDisplayName } from "../../../utils/customerLocationData";

const usableName = (value) => {
    const name = typeof value === "string" ? value.trim() : "";
    return /^(customer|customer linked|linked customer|unnamed customer)$/i.test(name) ? "" : name;
};

export const addShoppingItemCustomerNames = async (db, companyId, items) => {
    const records = new Map();

    const readRecord = (collectionName, id) => {
        const key = `${collectionName}/${id}`;
        if (!records.has(key)) {
            const read = async () => {
                try {
                    const snapshot = await getDoc(doc(db, "companies", companyId, collectionName, id));
                    return snapshot.exists() ? snapshot.data() : {};
                } catch {
                    return {};
                }
            };
            records.set(key, read());
        }

        return records.get(key);
    };

    const readCustomerName = async (id) => {
        if (!id) return "";
        const customer = await readRecord("customers", id);
        const name = usableName(getCustomerDisplayName(customer));
        return name === id ? "" : name;
    };

    return Promise.all(items.map(async (item) => {
        const customerId = item.customerId || item.customerID;
        const jobId = item.jobId || item.workOrderId;
        let customerDisplayName = usableName(item.customerName) || await readCustomerName(customerId);

        if (!customerDisplayName && jobId) {
            const job = await readRecord("workOrders", jobId);
            const jobCustomerId = job.customerId || job.customerID;

            if (!customerId || !jobCustomerId || customerId === jobCustomerId) {
                customerDisplayName = usableName(job.customerName) ||
                    (!customerId ? await readCustomerName(jobCustomerId) : "");
            }
        }

        return { ...item, customerDisplayName };
    }));
};
