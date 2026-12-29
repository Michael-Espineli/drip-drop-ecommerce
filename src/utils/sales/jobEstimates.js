import { collection, or, query, where } from 'firebase/firestore';
import { getRecordCustomerId } from '../dashboardAccess';
import { SalesAgreementSourceType, salesCollectionNames } from '../models/Sales';

export const PENDING_JOB_ESTIMATES_FILTER = 'pendingestimates';
export const FULL_ESTIMATE_AGREEMENT_PERMISSIONS = ['400', '430', '628'];

export const getEstimateJobId = (agreement) => (
  agreement.jobId || agreement.workOrderId || (
    agreement.sourceType === SalesAgreementSourceType.oneOffJob ? agreement.sourceId : ''
  ) || ''
);

const isJobEstimate = (agreement) => (
  agreement.sourceType === SalesAgreementSourceType.oneOffJob ||
  agreement.rateType === 'oneTime' ||
  agreement.serviceCadence === 'oneTime' ||
  Boolean(getEstimateJobId(agreement))
);

export const jobEstimateAgreementQuery = (db, companyId, canReadAll) => {
  const constraints = [where('companyId', '==', companyId)];
  if (!canReadAll) {
    constraints.push(or(
      where('sourceType', '==', SalesAgreementSourceType.oneOffJob),
      where('rateType', '==', 'oneTime'),
      where('serviceCadence', '==', 'oneTime')
    ));
  }
  return query(collection(db, salesCollectionNames.agreements), ...constraints);
};

export const legacyEstimateQuery = (db, companyId) => (
  query(collection(db, 'contracts'), where('senderId', '==', companyId))
);

export const getJobEstimateRecords = (agreements, contracts) => {
  const agreementIds = new Set(agreements.map((agreement) => agreement.id).filter(Boolean));
  return {
    agreements: agreements.filter(isJobEstimate),
    contracts: contracts.filter((contract) => !agreementIds.has(contract.salesAgreementId)),
  };
};

export const getJobEstimateAreaRecord = (estimate) => ({
  ...estimate,
  customerId: getRecordCustomerId(estimate) || estimate.receiverId,
  customerName: estimate.customerName || estimate.receiverName,
});
