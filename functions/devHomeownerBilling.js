const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { getAuth } = require('firebase-admin/auth');
const { documentId, fail } = require('./companyActor');
const { assertCustomerBillingResetIdle } = require('./companyBillingResetState');
const { createDevCompanyMockData, mockCompanyKey, requireDevProject } = require('./devCompanyMockData');
const { createManualRecurringBilling } = require('./manualRecurringBilling');
const { getStripe, getStripeApiKey } = require('./stripe/stripeClient');
const { withDevCompanyDataLock } = require('./devCompanyDataLock');

const canTakeCards = account => account?.charges_enabled === true && account.capabilities?.card_payments === 'active';
const testAddress = line1 => ({ line1, city: 'Schenectady', state: 'NY', postal_code: '12345' });
const connectedId = company => company.stripeConnectedAccountId || company.stripeConnectAccountId || '';
const billingEnabled = company => [company.customerBillingEnabled, company.salesBillingEnabled, company.salesBillingAutomationEnabled].includes(true);

function testAccountSettings(companyId, key, setupAt) {
  const email = `stripe-demo@${key}.example.test`;
  return {
    type: 'custom', country: 'US', business_type: 'individual', email,
    business_profile: {
      name: 'Drip Drop sandbox pool service', mcc: '7399', url: 'https://the-pool-app-dev.web.app',
      product_description: 'Simulated pool service billing in the Drip Drop development app.',
    },
    individual: {
      first_name: 'Jenny', last_name: 'Rosen', email, phone: '8888675309',
      dob: { day: 1, month: 1, year: 1902 }, id_number: '222222222',
      address: testAddress('address_full_match'),
    },
    external_account: 'btok_us', tos_acceptance: { date: setupAt, ip: '127.0.0.1' },
    capabilities: {
      card_payments: { requested: true }, transfers: { requested: true },
      us_bank_account_ach_payments: { requested: true },
    },
    settings: { payouts: { schedule: { interval: 'manual' } } },
    metadata: { companyId, dripdropEnvironment: 'development', devMockBilling: 'true' },
  };
}

function createDevHomeownerBilling(db, {
  projectId, now = () => new Date(), authAdmin = getAuth,
  stripeProvider = () => {
    if (!/^(sk|rk)_test_/.test(getStripeApiKey())) fail('failed-precondition', 'A Stripe sandbox key is required.');
    return getStripe();
  },
}) {
  const seed = createDevCompanyMockData(db, { projectId, now });
  const billing = createManualRecurringBilling(db, now);
  async function requireOwner(tx, companyRef, uid) {
    const company = (await tx.get(companyRef)).data();
    if (!company || company.ownerId !== uid) fail('permission-denied', 'Only the company owner can prepare this test.');
    await assertCustomerBillingResetIdle(db, tx, companyRef.id);
    return company;
  }
  async function requireMockBillingOnly(tx, companyId) {
    const rows = await Promise.all(['salesAgreements', 'salesBillingSubscriptions', 'salesInvoices', 'salesPayments'].map(name =>
      tx.get(db.collection(name).where('companyId', '==', companyId).limit(500))));
    if (rows.some(snapshot => snapshot.size === 500 || snapshot.docs.some(row =>
      row.data().devMockData !== true))) {
      fail('failed-precondition', 'Use a mock dev company or finish enabling sandbox payments and chemical billing for this company first.');
    }
  }

  async function prepareStripe(companyRef, stateRef, key, uid) {
    const stripe = stripeProvider();
    const initial = await requireOwner({ get: ref => ref.get() }, companyRef, uid);
    const originalId = connectedId(initial);
    const original = originalId ? await stripe.accounts.retrieve(originalId) : null;
    if (original && !canTakeCards(original) && (original.details_submitted ||
      original.metadata?.companyId !== companyRef.id && original.metadata?.devMockBilling !== 'true')) {
      fail('failed-precondition', 'Finish the existing Stripe sandbox setup or use a new mock dev company.');
    }
    const setup = await db.runTransaction(async tx => {
      const company = await requireOwner(tx, companyRef, uid);
      const policy = (await tx.get(db.collection('chemicalBillingPolicies').doc(companyRef.id))).data();
      if (connectedId(company) !== originalId) fail('aborted', 'Stripe settings changed. Try again.');
      if (!canTakeCards(original) || !billingEnabled(company) || policy?.enabled !== true || !policy?.enabledAt) {
        await requireMockBillingOnly(tx, companyRef.id);
      }
      const state = (await tx.get(stateRef)).data();
      if (canTakeCards(original)) return null;
      if (state?.stripeSetup?.originalId === originalId) return state.stripeSetup;
      const reserved = { originalId, at: Math.floor(now().getTime() / 1000) };
      tx.set(stateRef, { stripeSetup: reserved }, { merge: true });
      return reserved;
    });
    if (!setup) return { stripe, account: original, originalId };
    let account = setup.accountId ? await stripe.accounts.retrieve(setup.accountId)
      : await stripe.accounts.create(testAccountSettings(companyRef.id, key, setup.at), {
        idempotencyKey: `dripdrop-dev-homeowner-${key}-${setup.at}`,
      });
    if (!setup.accountId) {
      await db.runTransaction(async tx => {
        const reserved = (await tx.get(stateRef)).data()?.stripeSetup;
        if (reserved?.at === setup.at && reserved.originalId === originalId) {
          tx.set(stateRef, { stripeSetup: { ...reserved, accountId: account.id } }, { merge: true });
        }
      });
    }
    if (!canTakeCards(account)) {
      if (account.metadata?.companyId !== companyRef.id || account.metadata?.devMockBilling !== 'true') {
        fail('failed-precondition', 'Stripe test account ownership could not be verified.');
      }
      account = await stripe.accounts.update(account.id, {
        individual: {
          id_number: '222222222', address: testAddress('address_full_match_sync'),
          verification: { document: { front: 'file_identity_document_success' } },
        },
      });
      // Stripe can finish the address and document checks after the update returns.
      for (let attempt = 0; attempt < 3 && !canTakeCards(account); attempt += 1) {
        await delay(1500);
        account = await stripe.accounts.retrieve(account.id);
      }
      if (!canTakeCards(account)) fail('unavailable', 'Stripe is still verifying this sandbox account. Try again shortly.');
    }
    return { stripe, account, originalId };
  }

  async function makePassword(uid, email) {
    const auth = authAdmin();
    const password = randomBytes(24).toString('base64url') + '!aA1';
    let user;
    try {
      user = await auth.getUser(uid);
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
      try {
        await auth.createUser({ uid, email, password, emailVerified: true, displayName: 'Peter Parker (Demo)' });
        return password;
      } catch (conflict) {
        if (conflict.code !== 'auth/uid-already-exists') throw conflict;
        user = await auth.getUser(uid);
      }
    }
    if (user.email !== email || !user.emailVerified || user.disabled) {
      fail('failed-precondition', 'The reserved mock homeowner login conflicts with an existing account.');
    }
    await auth.updateUser(uid, { password });
    return password;
  }

  return async ({ auth, data = {} }) => {
    requireDevProject(projectId);
    if (!auth?.uid) fail('unauthenticated', 'Sign in to prepare the mock homeowner.');
    const companyId = documentId(data.companyId, 'Company');
    const afterInvoiceId = data.afterInvoiceId ? documentId(data.afterInvoiceId, 'Previous invoice') : '';
    const companyRef = db.collection('companies').doc(companyId);
    const key = mockCompanyKey(companyId), prefix = `dev_mock_${key}`;
    const stateRef = db.collection('devMockBillingScenarios').doc(companyId);
    const policyRef = db.collection('chemicalBillingPolicies').doc(companyId);
    const customerRef = companyRef.collection('customers').doc(`${prefix}_customer_4`);
    const uid = `${prefix}_homeowner`, email = `peter.parker@${key}.example.test`;
    const profileRef = db.collection('users').doc(uid);
    const relationshipId = `${prefix}_homeowner_relationship`;
    const relationshipRef = db.collection('customerCompanyRelationships').doc(relationshipId);
    const chlorine = `${prefix}_chlorine`, included = `${prefix}_included_balancer`;

    await requireOwner({ get: ref => ref.get() }, companyRef, auth.uid);
    await seed({ auth, data: { companyId, days: 1 } });
    return withDevCompanyDataLock(db, companyId, auth.uid, 'homeowner', async () => {
      const { stripe, account, originalId } = await prepareStripe(companyRef, stateRef, key, auth.uid);
      const existing = (await stateRef.get()).data()?.stripeCustomer;
      const stripeCustomerId = existing?.accountId === account.id ? existing.id
        : (await stripe.customers.create({
          name: 'Peter Parker (Demo)', email, metadata: { companyId, salesCustomerId: customerRef.id, devMockBilling: 'true' },
        }, { stripeAccount: account.id, idempotencyKey: `dripdrop-dev-homeowner-customer-${key}` })).id;
      const scenario = await db.runTransaction(async tx => {
        const company = await requireOwner(tx, companyRef, auth.uid);
        const approvalRef = db.collection('customerPartApprovals').doc(`${prefix}_approval`);
        const [customer, profile, relationship, stored, policy, balancer, approval] = (await tx.getAll(
          customerRef, profileRef, relationshipRef, stateRef, policyRef,
          companyRef.collection('settings').doc('dosages').collection('dosages').doc(included), approvalRef,
        )).map(snap => snap.data());
        const siteRef = companyRef.collection('serviceLocations').doc(`${prefix}_location_4`);
        const site = (await tx.get(siteRef)).data();
        const contact = customer?.linkedCustomerIds || [];
        if (customer?.devMockData !== true || customer.email !== email || contact.some(id => id !== uid) ||
          [customer.linkedCustomerUserId, customer.linkedHomeownerUserId].some(id => id && id !== uid) ||
          profile && (profile.devMockData !== true || profile.email !== email) ||
          relationship && (relationship.devMockData !== true || relationship.homeownerUserId !== uid) ||
          balancer && balancer.devMockData !== true || site?.devMockData !== true || site.customerId !== customerRef.id) {
          fail('failed-precondition', 'The reserved mock homeowner conflicts with existing records.');
        }
        if (connectedId(company) !== originalId && connectedId(company) !== account.id) fail('aborted', 'Stripe settings changed. Try again.');
        const enableChemicals = policy?.enabled !== true || !policy?.enabledAt;
        if (!billingEnabled(company) || connectedId(company) !== account.id || enableChemicals) {
          await requireMockBillingOnly(tx, companyId);
        }
        const prior = stored?.current;
        const priorPlanRef = prior && (!afterInvoiceId || prior.invoiceId !== afterInvoiceId)
          ? db.collection('salesBillingSubscriptions').doc(prior.subscriptionId) : null;
        const priorPlan = priorPlanRef && (await tx.get(priorPlanRef)).data();
        if (connectedId(company) !== account.id) {
          tx.set(stateRef, { previousStripeConnectedAccountId: originalId }, { merge: true });
          tx.set(companyRef, {
            stripeConnectedAccountId: account.id, stripeConnectAccountId: account.id,
            stripeConnectedAccountStatus: 'Active', stripeConnectAccountStatus: 'Active',
            stripeConnectedAccountOwnerId: auth.uid, stripeConnectedAccountCreatedAt: now(),
            customerPortalConfigurationId: null,
          }, { merge: true });
        }
        if (!billingEnabled(company)) tx.set(companyRef, { customerBillingEnabled: true }, { merge: true });

        const stamp = now();
        if (enableChemicals) tx.set(policyRef, { enabled: true, enabledAt: stamp }, { merge: true });
        if (!profile) tx.create(profileRef, {
          id: uid, uid, email, accountType: 'Client', firstName: 'Peter', lastName: 'Parker',
          name: 'Peter Parker (Demo)', createdAt: stamp, devMockData: true,
        });
        if (!relationship) tx.create(relationshipRef, {
          id: relationshipId, companyId, companyName: company.name || '', companyCustomerId: customerRef.id,
          companyCustomerName: 'Peter Parker', homeownerUserId: uid, homeownerEmail: email,
          status: 'active', source: 'devMockData', linkedAt: stamp, createdAt: stamp, devMockData: true,
          permissions: { companyCanUpdateSharedFields: true, companyCanDeleteHomeownerOwnedRecords: false, homeownerCanEditPortalRecords: true },
        });
        if (!contact.includes(uid)) tx.set(customerRef, {
          linkedCustomerIds: [uid], linkedCustomerUserId: uid, linkedHomeownerUserId: uid, customerCompanyRelationshipId: relationshipId,
        }, { merge: true });
        if (approval?.devMockData === true && approval.customerId === customerRef.id && !approval.customerUserId) {
          tx.set(approvalRef, { customerUserId: uid, relationshipId, customerCompanyRelationshipId: relationshipId }, { merge: true });
        }
        if (stored?.stripeCustomer?.id !== stripeCustomerId) {
          tx.set(stateRef, { stripeCustomer: { id: stripeCustomerId, accountId: account.id } }, { merge: true });
        }
        if (!balancer) tx.create(companyRef.collection('settings').doc('dosages').collection('dosages').doc(included), {
          id: included, dosageTemplateId: included, name: 'Demo pH balancer', chemType: 'Demo pH balancer', UOM: 'lb',
          amount: ['1', '2'], unitPriceCents: 400, priceCents: 400, editable: true, order: 1, devMockData: true,
        });

        if (priorPlan) {
          if (priorPlan.devMockBillingScenario !== true || priorPlan.customerId !== customerRef.id) {
            fail('failed-precondition', 'The previous mock billing plan is unavailable.');
          }
          if (priorPlan.stripeCustomerId !== stripeCustomerId || priorPlan.stripeConnectedAccountId !== account.id) {
            tx.set(priorPlanRef, { stripeCustomerId, stripeConnectedAccountId: account.id }, { merge: true });
          }
          return prior;
        }
        const run = (prior?.run || 0) + 1, runId = `${prefix}_billing_${run}`;
        const agreementId = `${runId}_agreement`, subscriptionId = `${runId}_plan`, stopId = `${runId}_visit`;
        const link = {
          companyId, companyName: company.name || '', customerId: customerRef.id, customerName: 'Peter Parker',
          customerUserId: uid, relationshipId, customerCompanyRelationshipId: relationshipId, email, devMockData: true,
        };
        const siteFields = { serviceLocationId: siteRef.id, bodyOfWaterId: `${prefix}_pool_4` };
        const chemicalTerms = {
          chemicalBillingMode: 'mixed', chemicalBillingMixedSelectionMode: 'separatelyBilled',
          separatelyBilledChemicalIds: [chlorine],
        };
        const line = { id: 'service', name: 'Weekly pool care', type: 'service', quantity: 1, unitAmountCents: 14500, totalAmountCents: 14500, taxable: false };
        const terms = {
          ...link, ...chemicalTerms, serviceLocationIds: [siteRef.id], lineItems: [line], amountCents: 14500,
          currency: 'usd', rateType: 'perMonth', billingFrequency: 'monthly', serviceCadence: 'weekly',
          interval: 'month', intervalCount: 1, paymentTerms: 'net15', invoiceDeliveryMethod: 'none',
          receiptDeliveryMethod: 'none', receiptsEnabled: false, createdAt: stamp,
        };
        tx.create(db.collection('salesAgreements').doc(agreementId), {
          ...terms, id: agreementId, title: 'Demo chemical billing agreement', sourceType: 'recurringService', status: 'accepted',
          acceptedAt: stamp, acceptedSnapshot: { chemicalTerms }, startDate: stamp, atWill: true, billingSubscriptionId: subscriptionId,
          subtotalAmountCents: 14500, totalAmountCents: 14500,
        });
        tx.create(db.collection('salesBillingSubscriptions').doc(subscriptionId), {
          ...terms, id: subscriptionId, agreementId, status: 'active', stripeConnectedAccountId: account.id,
          stripeCustomerId,
          devMockBillingScenario: true, billingCollectionMethod: 'manualInvoices', autopayEnabled: false,
          manualBillingEnabled: false, manualBillingAutoSendEnabled: false, currentPeriodStart: stamp,
          manualBillingNextPeriodStart: stamp, manualBillingNextInvoiceAt: stamp,
        });
        tx.create(companyRef.collection('serviceStops').doc(stopId), {
          ...link, ...siteFields, id: stopId, salesAgreementId: agreementId, salesBillingSubscriptionId: subscriptionId,
          address: site.address, type: 'Recurring Service Stop', internalId: `DEMO-CHEM-${run}`,
          serviceDate: stamp, completedAt: stamp, endTime: stamp, dateCreated: stamp,
          operationStatus: 'Finished', billingStatus: 'Not Invoiced', includeDosages: true,
        });
        const dataId = `com_sd_${stopId}_${siteFields.bodyOfWaterId}`;
        tx.create(companyRef.collection('stopData').doc(dataId), {
          ...siteFields, id: dataId, companyId, customerId: customerRef.id, serviceStopId: stopId,
          date: stamp, observation: ['Demo visit for the chemical billing agreement.'], devMockData: true,
          dosages: [
            { id: 'chlorine', templateId: chlorine, name: 'Demo liquid chlorine', amount: '2.5', UOM: 'gal', bodyOfWaterId: siteFields.bodyOfWaterId },
            { id: 'included', templateId: included, name: 'Demo pH balancer', amount: '1', UOM: 'lb', bodyOfWaterId: siteFields.bodyOfWaterId },
          ],
        });
        const current = { run, subscriptionId, periodStart: stamp.getTime(), invoiceId: '' };
        tx.set(stateRef, { current }, { merge: true });
        return current;
      });

      const invoice = await billing.generate({
        subscriptionId: scenario.subscriptionId, companyId, expectedPeriodStartMillis: scenario.periodStart,
        uid: auth.uid, devMockScenario: true, memo: 'Demonstration invoice for Stripe sandbox payments.',
      });
      await db.runTransaction(async tx => {
        const state = (await tx.get(stateRef)).data();
        if (state?.current?.run === scenario.run) tx.set(stateRef, { current: { ...scenario, invoiceId: invoice.invoiceId } }, { merge: true });
      });
      const value = (await db.collection('salesInvoices').doc(invoice.invoiceId).get()).data();
      const password = await makePassword(uid, email);
      return {
        email, password, invoiceId: invoice.invoiceId, invoiceNumber: invoice.invoiceNumber,
        amountCents: value.totalAmountCents, invoiceStatus: value.status,
        achAvailable: account.capabilities?.us_bank_account_ach_payments === 'active',
      };
    });
  };
}

module.exports = { createDevHomeownerBilling };
