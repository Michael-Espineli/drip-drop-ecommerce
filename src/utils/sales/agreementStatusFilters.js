import { SalesAgreementStatus } from '../models/Sales';
import { normalizeSalesStatusKey } from './agreementRouting';

export const AgreementStatusFilter = {
  pending: 'pending',
  waitingOnCustomer: 'waitingOnCustomer',
};

const customerActionStatuses = new Set([SalesAgreementStatus.sent, SalesAgreementStatus.revised]);
const pendingStatuses = new Set([SalesAgreementStatus.draft, ...customerActionStatuses]);

export const getAgreementStatusKey = (agreement) => (
  normalizeSalesStatusKey(agreement.status || SalesAgreementStatus.draft)
);

export const isAgreementWaitingOnCustomer = (agreement) => (
  customerActionStatuses.has(getAgreementStatusKey(agreement))
);

export const isPendingServiceAgreement = (agreement) => (
  pendingStatuses.has(getAgreementStatusKey(agreement))
);

export const agreementMatchesStatusFilter = (agreement, filter) => {
  if (filter === 'all') return true;
  if (filter === AgreementStatusFilter.pending) return isPendingServiceAgreement(agreement);
  if (filter === AgreementStatusFilter.waitingOnCustomer) return isAgreementWaitingOnCustomer(agreement);
  return getAgreementStatusKey(agreement) === filter;
};
