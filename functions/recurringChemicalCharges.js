const { hash, id, key, millis, money, invoiceSubscription } = require('./billingMath');
const { agreementTerms, readAgreement } = require('./billingAgreementTerms');
const { dayStart } = require('./billingCalendar');
const { fail } = require('./companyActor');
const { isRecurringAgreement } = require('./onboardingPolicy');
const { customerBillingResetActive } = require('./companyBillingResetState');

const MAX_CHARGES = 300;
const strings = value => (Array.isArray(value) ? value : String(value || '').split(/[\n,]/))
  .map(value => String(value).trim()).filter(Boolean);
const safeId = value => typeof value === 'string' && value !== '.' && value !== '..' && value.length <= 500 && !value.includes('/');
const refs = (...values) => new Set(values.flatMap(value => [
  value.templateId, value.universalTemplateId, value.dosageTemplateId, value.id, value.linkedItem,
  value.linkedItemId, ...(Array.isArray(value.linkedItemIds) ? value.linkedItemIds : []),
]).filter(Boolean));
const allSeparateModes = ['billallseparately', 'billall', 'separateall', 'separatelybillall', 'allseparate'];
const mixedModes = ['mixed', 'selected', 'billselected', 'billselectedseparately', 'selectedseparate'];
const modeFor = agreement => key(agreement.chemicalBillingMode || agreement.chemicalBillingTreatment || agreement.chemicalBilling);
const hasSeparateBilling = agreement => [...allSeparateModes, ...mixedModes].includes(modeFor(agreement));
const chemicalTerms = agreement => ({
  chemicalBillingMode: agreement.chemicalBillingMode || agreement.chemicalBillingTreatment || agreement.chemicalBilling || 'includedAll',
  chemicalBillingMixedSelectionMode: agreement.chemicalBillingMixedSelectionMode || agreement.mixedChemicalBillingSelectionMode || '',
  ...Object.fromEntries(['included', 'separatelyBilled', 'customerPurchased'].flatMap(field => ['Ids', 'Keywords']
    .map(suffix => [field + 'Chemical' + suffix, strings(agreement[field + 'Chemical' + suffix])]))),
});

function billSeparately(agreement, dosage, template = {}) {
  const candidates = refs(dosage, template);
  const names = [dosage.name, template.name, template.chemType, dosage.chemType].filter(Boolean).join(' ').toLowerCase();
  const matches = field => strings(agreement[field + 'ChemicalIds']).some(value => candidates.has(value))
    || strings(agreement[field + 'ChemicalKeywords']).some(value => names.includes(value.toLowerCase()));
  const customerSupplied = [dosage, template].some(row =>
    ['customerPurchased', 'customerSupplied', 'customerPurchasedChemical', 'customerSuppliedChemical', 'homeownerPurchased', 'homeownerSupplied']
      .some(field => row[field] === true || ['true', 'yes', '1', 'customer', 'homeowner', 'customerpurchased', 'customersupplied'].includes(key(row[field]))));
  if (customerSupplied || matches('customerPurchased') || matches('included') || !hasSeparateBilling(agreement)) return false;
  const mixedMode = key(agreement.chemicalBillingMixedSelectionMode || agreement.mixedChemicalBillingSelectionMode);
  const selectsIncluded = ['included', 'selectincluded', 'includedinservice'].includes(mixedMode)
    || (!mixedMode && !strings(agreement.separatelyBilledChemicalIds).length && !strings(agreement.separatelyBilledChemicalKeywords).length
      && (strings(agreement.includedChemicalIds).length > 0 || strings(agreement.includedChemicalKeywords).length > 0));
  return allSeparateModes.includes(modeFor(agreement)) || matches('separatelyBilled') || selectsIncluded;
}

function sellPriceCents(template) {
  for (const value of [template.priceCents, template.unitPriceCents]) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) continue;
    const cents = Number(value);
    // A saved zero is an unpriced dosage. Older dollar fields may still remain after editing.
    if (Number.isSafeInteger(cents)) return Math.max(0, cents);
  }
  const dollars = [template.price, template.unitPrice, template.billingRate, template.sellPrice]
    .map(value => String(value ?? '').trim()).find(value => /^\d+(?:\.\d{1,2})?$/.test(value));
  return dollars ? Math.round(Number(dollars) * 100) : 0;
}

const unitKey = value => {
  const unit = key(value);
  if (['gallon', 'gallons', 'gal', 'usgallon', 'usgallons'].includes(unit)) return 'gal';
  if (['pound', 'pounds', 'lb', 'lbs'].includes(unit)) return 'lb';
  if (['fluidounce', 'fluidounces', 'floz'].includes(unit)) return 'floz';
  if (['ounce', 'ounces', 'oz'].includes(unit)) return 'oz';
  if (['tablet', 'tablets', 'tab', 'tabs'].includes(unit)) return 'tabs';
  return unit;
};

const completedAt = stop => ['finished', 'completed', 'complete'].includes(key(stop.operationStatus || stop.status))
  ? millis(stop.completedAt || stop.finishedAt || stop.endTime) : 0;
const siteIds = row => {
  const locations = strings(row.serviceLocationIds);
  return locations.length ? locations : strings(row.serviceLocationId);
};
const covers = (row, site) => !siteIds(row).length || siteIds(row).includes(site);
const quantityFor = dosage => typeof dosage.amount === 'number' || /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(String(dosage.amount ?? '').trim())
  ? Number(dosage.amount) : NaN;

function groupLines(charges) {
  const groups = new Map();
  for (const charge of charges) {
    const { name, unit, quantity, unitAmountCents, totalAmountCents, templateId } = charge;
    const groupKey = hash([templateId, unitKey(unit), unitAmountCents]);
    const group = groups.get(groupKey) || { name, unit, quantity: 0, totalAmountCents: 0, unitAmountCents, charges: [] };
    group.quantity += quantity;
    group.totalAmountCents += totalAmountCents;
    group.charges.push(charge.id);
    groups.set(groupKey, group);
  }
  const claimsByLine = {};
  const lines = [...groups.values()].map(group => {
    const { charges, unit, quantity, ...line } = group;
    const lineId = 'chemline_' + hash(charges.sort());
    claimsByLine[lineId] = charges;
    const totalQuantity = Number(quantity.toPrecision(12));
    // Invoice editors recompute line amounts. Keep the entered units in the
    // itemization and preserve the sum of per-dosage cent rounding.
    const exact = Math.round(totalQuantity * line.unitAmountCents) === line.totalAmountCents;
    return {
      ...line, id: lineId, type: 'chemical', taxable: false,
      name: line.name + ' (' + totalQuantity + ' ' + unit + ')',
      description: 'Chemicals used on completed service stops',
      quantity: exact ? totalQuantity : 1, unitAmountCents: exact ? line.unitAmountCents : line.totalAmountCents,
      metadata: { chemicalChargeLineId: lineId, dosageQuantity: String(totalQuantity), dosageUnit: unit, dosageUnitPriceCents: String(line.unitAmountCents) },
    };
  });
  return { lines, claimsByLine };
}

function createRecurringChemicalCharges(db, stripe = null) {
  const charges = db.collection('recurringChemicalCharges');
  const policies = db.collection('chemicalBillingPolicies');

  async function readUsage(tx, plan, agreement, company, cutoff) {
    const empty = { charges: [], lines: [], issues: [] };
    const acceptedTerms = agreement.acceptedSnapshot?.chemicalTerms || chemicalTerms(agreement);
    if (!plan.agreementId || require('./agreementServiceState').agreementServiceHeld(agreement) || agreement.customerId !== plan.customerId || key(agreement.status) !== 'accepted'
      || !isRecurringAgreement(agreement) || !hasSeparateBilling(acceptedTerms)) return empty;
    const policy = (await tx.get(policies.doc(plan.companyId))).data();
    if (policy?.enabled !== true || !millis(policy.enabledAt)) return empty;
    const deliveryBilling = require('./chemicalDeliveryBilling');
    const deliveryPolicy = await deliveryBilling.enabled(tx, db)
      ? (await tx.get(deliveryBilling.policies(db).doc(plan.agreementId))).data() : null;
    const terms = agreementTerms(plan, agreement, company);
    const from = Math.max(millis(policy.enabledAt), millis(agreement.acceptedAt) || 0, millis(agreement.startDate) || 0);
    const until = Math.min(cutoff, terms.endAt ? terms.endAt - 1 : cutoff);
    if (until < from || terms.closed) return empty;
    const companyRef = db.collection('companies').doc(plan.companyId);
    const visits = await tx.get(companyRef.collection('serviceStops').where('customerId', '==', plan.customerId)
      .where('serviceDate', '>=', dayStart(from, terms.timeZone)).where('serviceDate', '<=', new Date(until)));
    const stops = visits.docs.filter(snap => {
      const stop = snap.data(), completed = completedAt(stop);
      return completed >= from && completed <= until && stop.serviceLocationId && covers(agreement, stop.serviceLocationId)
        && covers(plan, stop.serviceLocationId) && !stop.duplicateOf && !stop.jobId && !stop.workOrderId
        && !/estimate|survey|inspection|repair|diagnostic/.test(key(stop.type || stop.serviceStopType || stop.typeName));
    });
    if (!stops.length) return empty;
    const templates = companyRef.collection('settings').doc('dosages').collection('dosages');
    const [templateRows, agreements] = await Promise.all([
      tx.get(templates),
      tx.get(db.collection('salesAgreements').where('companyId', '==', plan.companyId).where('customerId', '==', plan.customerId)),
    ]);
    const templateById = new Map(templateRows.docs.map(snap => [snap.id, { ...snap.data(), id: snap.id }]));
    const templatesByUniversalId = new Map();
    for (const template of templateById.values()) {
      for (const alias of new Set([template.dosageTemplateId, template.universalTemplateId].filter(Boolean))) {
        templatesByUniversalId.set(alias, templatesByUniversalId.has(alias) ? null : template);
      }
    }
    const accepted = agreements.docs.map(snap => ({ ...snap.data(), id: snap.id })).filter(other =>
      key(other.status) === 'accepted' && isRecurringAgreement(other));
    const candidates = [];
    const issues = new Set();
    for (const snap of stops) {
      const stop = snap.data();
      const routeId = stop.recurringServiceStopId || stop.recurringStopId;
      const route = safeId(routeId) && routeId ? (await tx.get(companyRef.collection('recurringServiceStop').doc(routeId))).data() : null;
      // Explicit dated-visit links win over a route template that may have
      // been reassigned to another accepted agreement since the visit.
      const linkedStopAgreement = stop.salesAgreementId || stop.serviceAgreementId || stop.agreementId;
      const linkedAgreement = linkedStopAgreement || route?.salesAgreementId;
      const linkedPlan = stop.salesBillingSubscriptionId || (!linkedStopAgreement ? route?.salesBillingSubscriptionId : '');
      if (linkedAgreement && linkedAgreement !== plan.agreementId || linkedPlan && linkedPlan !== plan.id) continue;
      if (agreement.billingSubscriptionId && agreement.billingSubscriptionId !== plan.id) continue;
      if (!linkedAgreement && !linkedPlan) {
        const visitTime = completedAt(stop);
        const covering = accepted.filter(other => {
          if (!covers(other, stop.serviceLocationId) || Math.max(millis(other.acceptedAt) || 0, millis(other.startDate) || 0) > visitTime) return false;
          const { endAt } = agreementTerms({}, other, company);
          return !endAt || visitTime < endAt;
        });
        if (covering.length !== 1 || covering[0].id !== plan.agreementId) {
          issues.add('A completed stop matches more than one accepted service agreement. Link its recurring route to the correct agreement.');
          continue;
        }
      }
      const dataRows = await tx.get(companyRef.collection('stopData').where('serviceStopId', '==', snap.id));
      const latestByBody = new Map();
      const newest = [...dataRows.docs].sort((a, b) =>
        (millis(b.updateTime || b.data().date) - millis(a.updateTime || a.data().date)) || a.id.localeCompare(b.id));
      for (const doc of newest) {
        const record = doc.data(), body = record.bodyOfWaterId || stop.bodyOfWaterId || '_site';
        if (record.customerId && record.customerId !== plan.customerId || record.serviceLocationId && record.serviceLocationId !== stop.serviceLocationId) continue;
        if (millis(record.date) > cutoff || latestByBody.has(body)) continue;
        latestByBody.set(body, record);
      }
      for (const [body, record] of latestByBody) {
        const seen = new Set();
        for (const dosage of Array.isArray(record.dosages) ? record.dosages : []) {
          if (!dosage || record.bodyOfWaterId && dosage.bodyOfWaterId && record.bodyOfWaterId !== dosage.bodyOfWaterId) continue;
          const quantity = quantityFor(dosage);
          if (!Number.isFinite(quantity) || quantity <= 0) continue;
          const universal = dosage.universalTemplateId || dosage.dosageTemplateId;
          const template = templateById.get(dosage.templateId) || templateById.get(universal) || templatesByUniversalId.get(universal);
          const deliveryRule = deliveryPolicy?.companyId === plan.companyId && deliveryPolicy.customerId === plan.customerId &&
            completedAt(stop) >= deliveryPolicy.effectiveAtMs && deliveryBilling.coveredSite(agreement, stop.serviceLocationId) &&
            deliveryPolicy.rules.find(rule => rule.dosageIds.some(value => refs(dosage, template || {}).has(value)) && rule.mode !== 'usage');
          if (deliveryRule) continue;
          if (!billSeparately(acceptedTerms, dosage, template || {})) continue;
          const name = String(template?.name || dosage.name || 'Chemical dosage').trim().slice(0, 150);
          const unit = String(dosage.UOM || dosage.uom || dosage.unit || '').trim().slice(0, 30);
          const price = template ? sellPriceCents(template) : 0;
          const total = Math.round(quantity * price);
          if (!price || !unit || unitKey(unit) !== unitKey(template.UOM || template.uom || template.unit)
            || quantity > 1000000 || !Number.isSafeInteger(total) || total <= 0 || total > 99999999) {
            issues.add(name + ': check the dosage price, amount and unit before billing.');
            continue;
          }
          if (key(plan.currency || 'usd') !== 'usd') {
            issues.add(name + ': dosage template prices are in USD.');
            continue;
          }
          const chargeId = 'chem_' + hash([plan.companyId, snap.id, body, template.id]);
          if (seen.has(chargeId)) continue;
          seen.add(chargeId);
          candidates.push({ id: chargeId, companyId: plan.companyId, customerId: plan.customerId, serviceLocationId: stop.serviceLocationId,
            serviceStopId: snap.id, bodyOfWaterId: body, templateId: template.id, agreementId: plan.agreementId,
            billingSubscriptionId: plan.id, name, unit, quantity, unitAmountCents: price, totalAmountCents: total, currency: 'usd' });
        }
      }
    }
    const claims = await Promise.all(candidates.map(candidate => tx.get(charges.doc(candidate.id))));
    const pending = candidates.filter((_, index) => !claims[index].exists);
    if (pending.length > MAX_CHARGES) fail('failed-precondition', 'Review the unusually large number of unbilled chemical dosages.');
    const { lines, claimsByLine } = groupLines(pending);
    money(lines.reduce((sum, line) => sum + line.totalAmountCents, 0), 'Chemical usage total');
    return { charges: pending, lines, claimsByLine, issues: [...issues].sort().slice(0, 25) };
  }

  function claimUsage(tx, usage, invoiceId, stamp, status = 'invoiced') {
    for (const charge of usage.charges) tx.set(charges.doc(charge.id), { ...charge, invoiceId, status, createdAt: stamp });
  }

  async function applyStripeInvoice(event, recoverOnly = false) {
    const account = event.account, incoming = event.data.object;
    const eventSubscriptionId = invoiceSubscription(incoming);
    if (!account || !eventSubscriptionId) return;
    const options = { stripeAccount: account };
    const batchRef = db.collection('recurringChemicalInvoiceBatches').doc(hash([account, incoming.id]));
    let batch = (await batchRef.get()).data();
    if (!batch && recoverOnly || batch?.status === 'complete') return;
    let planRef;
    if (!batch) {
      const plans = await db.collection('salesBillingSubscriptions').where('stripeSubscriptionId', '==', eventSubscriptionId).get();
      if (plans.size !== 1) return;
      const plan = plans.docs[0].data();
      if (!plan.agreementId || (await policies.doc(plan.companyId).get()).data()?.enabled !== true) return;
      planRef = plans.docs[0].ref;
    }
    let invoice = await stripe.invoices.retrieve(incoming.id, {}, options);
    const subId = invoiceSubscription(invoice);
    if (!subId || !['subscription_cycle', 'subscription_create'].includes(invoice.billing_reason)) return;
    if (!batch) {
      if (invoice.status !== 'draft') return;
      batch = await db.runTransaction(async tx => {
        const [existing, planSnap] = await Promise.all([tx.get(batchRef), tx.get(planRef)]);
        if (existing.exists) return existing.data();
        if (!planSnap.exists) return null;
        const plan = { ...planSnap.data(), id: planSnap.id };
        if (!plan.agreementId || plan.stripeSubscriptionId !== subId || plan.stripeConnectedAccountId !== account
          || id(invoice.customer) !== plan.stripeCustomerId || invoice.currency !== 'usd'
          || !['active', 'trialing', 'pastdue', 'unpaid'].includes(key(plan.stripeStatus || plan.status))) return null;
        if ((await tx.get(policies.doc(plan.companyId))).data()?.enabled !== true) return null;
        if (await customerBillingResetActive(db, tx, plan.companyId)) return null;
        const company = (await tx.get(db.collection('companies').doc(plan.companyId))).data() || {};
        if (![company.stripeConnectedAccountId, company.stripeConnectAccountId].includes(account)) return null;
        const agreement = await readAgreement(tx, db, plan);
        const usage = await readUsage(tx, plan, agreement, company, Number(invoice.created) * 1000);
        if (!usage.lines.length && !usage.issues.length) return null;
        const reviewPolicy = usage.lines.length ? (await tx.get(require('./chemicalInvoiceReview').policies(db).doc(plan.companyId))).data() : null;
        const invoiceId = 'sinv_' + invoice.id;
        const status = usage.lines.length ? 'attaching' : 'complete';
        const grouped = { companyId: plan.companyId, customerId: plan.customerId, stripeCustomerId: plan.stripeCustomerId,
          stripeInvoiceId: invoice.id, stripeSubscriptionId: subId, billingSubscriptionId: plan.id, lines: usage.lines,
          claimsByLine: usage.claimsByLine || {}, issues: usage.issues, status,
          paymentTermDays: { net7: 7, net15: 15, net30: 30 }[plan.paymentTerms] || 0, ...(reviewPolicy ? { reviewPolicy } : {}) };
        claimUsage(tx, usage, invoiceId, new Date(), 'attaching');
        tx.set(batchRef, grouped);
        return grouped;
      });
    }
    if (!batch || batch.status === 'complete') return;
    if (id(invoice.customer) !== batch.stripeCustomerId || subId !== batch.stripeSubscriptionId || invoice.currency !== 'usd') {
      fail('failed-precondition', 'Stripe invoice no longer matches its reserved chemical charges.');
    }

    async function existingItems() {
      const items = new Map();
      let cursor;
      do {
        const page = await stripe.invoiceItems.list({ invoice: invoice.id, limit: 100, ...(cursor ? { starting_after: cursor } : {}) }, options);
        for (const item of page.data) {
          const lineId = item.metadata?.chemicalChargeLineId;
          if (!lineId) continue;
          if (items.has(lineId)) fail('failed-precondition', 'Stripe shows duplicate items for one chemical charge.');
          items.set(lineId, item);
        }
        cursor = page.has_more ? page.data.at(-1)?.id : null;
      } while (cursor);
      return items;
    }

    let items = await existingItems();
    if (invoice.status === 'draft' && !recoverOnly) {
      if (invoice.collection_method !== 'send_invoice' || batch.reviewPolicy && invoice.auto_advance !== false) {
        try {
          invoice = await stripe.invoices.update(invoice.id, { collection_method: 'send_invoice', days_until_due: batch.paymentTermDays,
            ...(batch.reviewPolicy ? { auto_advance: false } : {}) },
            { ...options, idempotencyKey: 'chem_collection_' + batchRef.id });
        } catch (error) {
          invoice = await stripe.invoices.retrieve(invoice.id, {}, options);
          if (invoice.status === 'draft') throw error;
        }
      }
      if (invoice.status === 'draft' && (invoice.collection_method !== 'send_invoice' || batch.reviewPolicy && invoice.auto_advance !== false)) fail('failed-precondition', 'Stripe did not confirm customer-paid collection or the review hold.');
      for (const line of batch.lines) {
        if (invoice.status !== 'draft') break;
        if (items.has(line.id)) continue;
        try {
          const item = await stripe.invoiceItems.create({ invoice: invoice.id, customer: batch.stripeCustomerId, amount: line.totalAmountCents,
            currency: 'usd', description: line.name, metadata: line.metadata, tax_behavior: 'inclusive', discountable: false },
          { ...options, idempotencyKey: 'chem_' + batchRef.id + '_' + line.id });
          items.set(line.id, item);
        } catch (error) {
          invoice = await stripe.invoices.retrieve(invoice.id, {}, options);
          if (invoice.status === 'draft') throw error;
        }
      }
    }
    if (invoice.status !== 'draft') items = await existingItems();
    const attached = batch.lines.filter(line => {
      const item = items.get(line.id);
      if (!item) return false;
      if (id(item.invoice) !== invoice.id || item.currency !== 'usd' || item.amount !== line.totalAmountCents
        || invoice.collection_method !== 'send_invoice') fail('failed-precondition', 'Review the Stripe chemical invoice item or its collection method.');
      return true;
    });
    if (invoice.status === 'draft' && attached.length !== batch.lines.length) return;
    const assigned = new Set(attached.flatMap(line => batch.claimsByLine[line.id]));
    await db.runTransaction(async tx => {
      const saved = (await tx.get(batchRef)).data();
      if (saved?.status !== 'attaching') return;
      const chargeIds = Object.values(saved.claimsByLine).flat();
      const snapshots = await Promise.all(chargeIds.map(chargeId => tx.get(charges.doc(chargeId))));
      const valid = snapshots.filter(snap => snap.data()?.invoiceId === 'sinv_' + invoice.id && snap.data().status === 'attaching');
      // A finalized invoice cannot accept additions. Only release claims whose
      // items are absent from its verified Stripe item list.
      for (const snap of valid) {
        if (assigned.has(snap.id)) tx.set(snap.ref, { status: 'invoiced' }, { merge: true });
        else tx.delete(snap.ref);
      }
      const issues = [...batch.issues];
      if (attached.length < batch.lines.length) issues.push('Stripe finalized this invoice before every chemical charge was attached. Unbilled usage will carry to the next invoice.');
      tx.set(batchRef, { status: 'complete', issues, customerPaymentRequired: attached.length > 0 }, { merge: true });
    });
  }

  return { readUsage, claimUsage, applyStripeInvoice };
}

module.exports = { createRecurringChemicalCharges, chemicalTerms, billSeparately, hasSeparateBilling, sellPriceCents };
