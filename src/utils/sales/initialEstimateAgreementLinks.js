import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  SalesAgreementSourceType,
  salesCollectionNames,
} from '../models/Sales';

export const linkedInitialEstimateServiceStopIds = (agreement = {}) => ([
  agreement.serviceAgreementEstimateServiceStopId,
  agreement.inspectionServiceStopId,
  agreement.estimateServiceStopId,
  agreement.sourceServiceStopId,
  agreement.serviceStopId,
  agreement.sourceType === SalesAgreementSourceType.serviceAgreementSurvey ? agreement.sourceId : '',
  ...(Array.isArray(agreement.serviceStopIds) ? agreement.serviceStopIds : []),
].filter(Boolean));

export const agreementLinksInitialEstimate = (agreement = {}, serviceStopId = '') => (
  Boolean(serviceStopId && linkedInitialEstimateServiceStopIds(agreement).includes(serviceStopId))
);

export const agreementDisplayTitle = (agreement = {}) => (
  agreement.title || agreement.name || agreement.agreementTitle || 'Service Agreement'
);

export const linkedAgreementIdForInitialEstimate = (stop = {}) => (
  [stop.serviceAgreementId, stop.salesAgreementId, stop.agreementId]
    .find(id => typeof id === 'string' && id.trim() && !id.includes('/'))?.trim() || ''
);

export const findAgreementForInitialEstimate = async ({ db, companyId, customerId, serviceStopId, agreementId }) => {
  const toAgreement = (snapshot) => ({ ...snapshot.data(), id: snapshot.id });
  if (agreementId) {
    const snapshot = await getDoc(doc(db, salesCollectionNames.agreements, agreementId)).catch(error => {
      if (error.code !== 'permission-denied') throw error;
      return null;
    });
    if (snapshot?.exists() && snapshot.data().companyId === companyId) return toAgreement(snapshot);
  }

  if (!customerId) return null;
  const linked = await getDocs(query(
    collection(db, salesCollectionNames.agreements),
    where('companyId', '==', companyId),
    where('customerId', '==', customerId),
  ));
  const date = (value) => value?.toMillis?.() ?? (Number(new Date(value || 0)) || 0);
  return linked.docs.map(toAgreement)
    .filter(agreement => agreement.companyId === companyId && agreement.customerId === customerId &&
      agreementLinksInitialEstimate(agreement, serviceStopId))
    .sort((left, right) => Number(left.status === 'superseded') - Number(right.status === 'superseded') ||
      date(right.updatedAt || right.createdAt) - date(left.updatedAt || left.createdAt))[0] || null;
};

export const connectServiceAgreementToInitialEstimate = async ({
  db,
  companyId,
  serviceStopId,
  serviceStop = {},
  agreement = {},
}) => {
  if (!db || !companyId || !serviceStopId || !agreement?.id) {
    throw new Error('A company, service stop, and agreement are required.');
  }

  const timestamp = serverTimestamp();
  const agreementTitle = agreementDisplayTitle(agreement);
  const leadId = serviceStop.leadId || agreement.leadId || '';
  const stopUpdate = {
    serviceAgreementId: agreement.id,
    serviceAgreementTitle: agreementTitle,
    serviceAgreementStatus: agreement.status || '',
    salesAgreementId: agreement.id,
    agreementId: agreement.id,
    updatedAt: timestamp,
  };
  const agreementUpdate = {
    serviceAgreementEstimateServiceStopId: serviceStopId,
    inspectionServiceStopId: serviceStopId,
    serviceStopIds: arrayUnion(serviceStopId),
    updatedAt: timestamp,
  };

  if (leadId) {
    stopUpdate.leadId = leadId;
    if (!agreement.leadId) agreementUpdate.leadId = leadId;
  }

  if (!agreement.sourceId || agreement.sourceType === SalesAgreementSourceType.manual) {
    agreementUpdate.sourceType = SalesAgreementSourceType.serviceAgreementSurvey;
    agreementUpdate.sourceId = serviceStopId;
  }

  const batch = writeBatch(db);
  batch.update(
    doc(db, 'companies', companyId, 'serviceStops', serviceStopId),
    stopUpdate,
  );
  batch.update(
    doc(db, salesCollectionNames.agreements, agreement.id),
    agreementUpdate,
  );

  await batch.commit();

  if (leadId) {
    try {
      await updateDoc(doc(db, 'homeownerServiceRequests', leadId), {
        serviceAgreementId: agreement.id,
        serviceAgreementTitle: agreementTitle,
        serviceAgreementStatus: agreement.status || '',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      console.warn('Initial estimate connected, but the source lead was not updated.', error);
    }
  }

  return {
    agreementTitle,
    leadId,
    stopUpdate,
  };
};
