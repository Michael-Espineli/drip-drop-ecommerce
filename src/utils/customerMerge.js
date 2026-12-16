import { httpsCallable } from "firebase/functions";
import { functions } from "./config";

const runCustomerMerge = async (action, { companyId, primaryCustomerId, duplicateCustomerId }) => {
  const callable = httpsCallable(functions, "manageCustomerMerge", { timeout: 120000 });
  const { data } = await callable({ action, companyId, primaryCustomerId, duplicateCustomerId });
  return data;
};

export const previewCustomerMerge = (customers) => runCustomerMerge("preview", customers);
export const mergeDuplicateCustomers = (customers) => runCustomerMerge("merge", customers);
