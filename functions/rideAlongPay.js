const { selectPayRate } = require('./payrollCalculation');
const { stable, date } = require('./routeState');
const { fail } = require('./companyActor');

const BASE_TECHNICIAN = 'base_technician_default';
const RIDE_ALONG_PAY_TYPES = Object.freeze({ training: 'system_trainee_ride_along', audit: 'system_manager_ride_along' });
const DEFAULT_RIDE_ALONG_PAY_TYPES = Object.entries(RIDE_ALONG_PAY_TYPES).map(([mode, id]) => ({
  id, name: mode === 'training' ? 'Trainee' : 'Manager',
  iconName: mode === 'training' ? 'person.badge.plus' : 'person.badge.shield.checkmark',
  category: 'route', serviceStopCategory: 'Route', bucketId: 'route', bucketLabel: 'Routes',
  stopPayBucketId: 'route', stopPayBucketLabel: 'Routes', defaultRateType: 'flatPerStop',
  defaultStackBehavior: 'stackable', systemManaged: true, rideAlongMode: mode,
}));

function rideAlongDefaults(company, at, actorId) {
  return DEFAULT_RIDE_ALONG_PAY_TYPES.flatMap((type, index) => {
    const rateId = `rate_${type.id}_default`;
    return [
      [company.collection('companyPayTypes').doc(type.id), {
        ...type, companyId: company.id, isActive: true, imageName: type.iconName,
        sortOrder: 90 + index, payTypeModelVersion: 1, createdAt: at, createdByUserId: actorId,
      }],
      [company.collection('technicianRates').doc(rateId), {
        id: rateId, companyId: company.id, technicianId: BASE_TECHNICIAN,
        payBasis: 'serviceStop', payTypeId: type.id, workTypeId: type.id,
        rateType: 'flatPerStop', status: 'active', amountCents: 0, currency: 'USD',
        effectiveStartDate: new Date(0), effectiveEndDate: null, createdAt: at, createdByUserId: actorId,
      }],
    ];
  });
}

async function ensureRideAlongDefaults(db, company, actorId) {
  return db.runTransaction(async transaction => {
    const records = rideAlongDefaults(company, new Date(), actorId);
    const current = await transaction.getAll(...records.map(([ref]) => ref));
    records.forEach(([ref, definition], index) => {
      if (!current[index].exists) transaction.create(ref, definition);
    });
    return current.filter(record => !record.exists).length;
  });
}

async function resolveRideAlongRate(reader, company, mode, uid, workDate) {
  const payTypeId = RIDE_ALONG_PAY_TYPES[mode];
  const [type, rates] = await Promise.all([
    reader.get(company.collection('companyPayTypes').doc(payTypeId)),
    reader.get(company.collection('technicianRates').where('technicianId', 'in', [uid, BASE_TECHNICIAN])),
  ]);
  const eligibleRates = rates.docs.map(doc => ({ ...doc.data(), id: doc.id })).filter(rate => rate.rateType === 'flatPerStop');
  const select = technicianId => selectPayRate({ companyId: company.id, technicianId, workTypeId: payTypeId,
    basis: 'serviceStop', rates: eligibleRates, date: workDate });
  const rate = select(uid) || select(BASE_TECHNICIAN);
  if (!type.exists || !rate || !Number.isSafeInteger(rate.amountCents) || rate.amountCents < 0) {
    fail('failed-precondition', `Set up the ${mode === 'training' ? 'Trainee' : 'Manager'} rate before starting a ride-along.`);
  }
  return { payTypeId, name: type.get('name') || (mode === 'training' ? 'Trainee' : 'Manager'),
    id: rate.id, amountCents: rate.amountCents };
}

function rideAlongLedgerRef(company, session, stopId, uid) {
  const key = stable([session.mode, stopId, uid].join('|'));
  return company.collection('technicianPayLineItems').doc(`comp_pay_line_ride_${key}`);
}

function rideAlongPayLine(ref, session, stop, actor, at) {
  const rate = session.rates[actor.uid];
  const source = session.mode === 'training' ? 'rideAlongTraining' : 'rideAlongManager';
  return {
    id: ref.id, companyId: session.companyId, technicianId: actor.uid, technicianName: actor.name,
    workerType: actor.workerType, source, payrollSource: source, payrollComponentId: ref.id,
    rideAlongSessionId: session.id, sourceServiceStopId: stop.id, activeRouteId: session.routeId,
    payTypeId: rate.payTypeId, payTypeName: rate.name, workTypeId: rate.payTypeId, workTypeName: rate.name,
    title: rate.name, displayTitle: rate.name, payBasis: 'serviceStop', rateType: 'flatPerStop', rateId: rate.id,
    rateAmountCents: rate.amountCents, totalAmountCents: rate.amountCents, quantity: 1, quantityUnit: 'each',
    serviceStopCategory: 'Route', completedDate: date(session.routeDate) || at, rideAlongCompletedAt: at, calculatedAt: at,
    calculationStatus: rate.amountCents === 0 ? 'unpaid' : 'calculated',
    notes: rate.amountCents === 0 ? 'Completed ride-along at a configured $0 rate.' : null,
    approvedAt: null, paidAt: null, payStatementId: null, exportBatchId: null,
  };
}

module.exports = { RIDE_ALONG_PAY_TYPES, DEFAULT_RIDE_ALONG_PAY_TYPES, rideAlongDefaults,
  ensureRideAlongDefaults, resolveRideAlongRate, rideAlongLedgerRef, rideAlongPayLine };
