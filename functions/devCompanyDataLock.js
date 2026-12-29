const { randomUUID } = require('node:crypto');
const { resetStateRef } = require('./companyBillingResetState');
const { fail } = require('./companyActor');

const LEASE_MS = 11 * 60 * 1000;
const expires = value => value?.toMillis?.() ?? value?.getTime?.() ?? 0;
const companyDemoOperationRef = (db, companyId) => db.collection('devCompanyDataOperations').doc(companyId);

async function withDevCompanyDataLock(db, companyId, uid, action, work, prepare) {
  const companyRef = db.collection('companies').doc(companyId);
  const ref = companyDemoOperationRef(db, companyId);
  const billingRef = resetStateRef(db, companyId);
  const token = randomUUID();
  const company = await db.runTransaction(async tx => {
    const [companySnap, operation, billing] = await Promise.all([tx.get(companyRef), tx.get(ref), tx.get(billingRef)]);
    const company = companySnap.data(), current = operation.data(), billingState = billing.data();
    if (!prepare && company?.ownerId !== uid) fail('permission-denied', 'Only the company owner can manage mock data.');
    if (expires(current?.leaseUntil) > Date.now()) fail('aborted', 'A company data operation is running. Try again shortly.');
    if (current?.resetPending && action !== 'reset') fail('failed-precondition', 'Finish resetting this company before adding more mock data.');
    if (billingState?.activeRequestId && billingState.activeRequestId !== current?.billingResetToken) {
      fail('failed-precondition', 'Customer billing is being reset. Try again after it finishes.');
    }
    const prepared = prepare ? await prepare(tx, companyRef, company, current) : {};
    const update = { ...prepared, token, leaseUntil: new Date(Date.now() + LEASE_MS) };
    if (action === 'reset') {
      Object.assign(update, { resetPending: true, billingResetToken: token });
      tx.set(billingRef, { activeRequestId: token, activeScope: 'all' }, { merge: true });
    }
    tx.set(ref, update, { merge: true });
    return company;
  });
  let complete = false;
  try {
    const result = await work(company);
    complete = true;
    return result;
  } finally {
    await db.runTransaction(async tx => {
      const current = (await tx.get(ref)).data();
      if (current?.token !== token) return;
      if (action === 'reset' && complete) {
        const billing = (await tx.get(billingRef)).data();
        if (billing?.activeRequestId === token) {
          tx.set(billingRef, { activeRequestId: null, activeScope: null }, { merge: true });
        }
      }
      tx.set(ref, {
        token: null, leaseUntil: null,
        ...(action === 'reset' && complete ? { billingResetToken: null, resetPending: false } : {}),
      }, { merge: true });
    });
  }
}

module.exports = { withDevCompanyDataLock, companyDemoOperationRef };
