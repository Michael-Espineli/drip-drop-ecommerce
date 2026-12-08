import { httpsCallable } from 'firebase/functions';
import { functions } from '../config';

export async function getCustomerSalesInvoices(invoiceId) {
  const call = httpsCallable(functions, 'getCustomerSalesInvoices');
  const { data } = await call(invoiceId ? { invoiceId } : {});
  return data;
}

// Invoice documents contain company pricing. Refresh their customer views
// through the callable while the portal is visible.
export function watchCustomerSalesInvoices({ invoiceId } = {}, onChange, onError) {
  let active = true;
  let pending = false;
  const refresh = async () => {
    if (!active || pending) return;
    pending = true;
    try {
      const data = await getCustomerSalesInvoices(invoiceId);
      if (active) onChange(data);
    } catch (error) {
      if (active) onError(error);
    } finally {
      pending = false;
    }
  };
  const refreshVisible = () => { if (!document.hidden) refresh(); };
  refresh();
  const timer = window.setInterval(refreshVisible, 30000);
  window.addEventListener('focus', refreshVisible);
  document.addEventListener('visibilitychange', refreshVisible);
  return () => {
    active = false;
    window.clearInterval(timer);
    window.removeEventListener('focus', refreshVisible);
    document.removeEventListener('visibilitychange', refreshVisible);
  };
}
