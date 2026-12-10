import { billingFrequencyForAgreement, billingFrequencyToStripeInterval, billingIntervalCountForAgreement } from '../sales/agreementCadence';
import { AgreementBillingType, getAgreementBillingType } from '../sales/agreementRouting';
import { monthlyRecurringCents } from '../sales/financialMetrics';
import { currencyOf } from './managementFinancialReports';
import { agreementAmountCents, itemDate, reportStatusKey } from './reportEngine';

const proposalStatuses = new Set(['sent', 'revised']);
const activeStatuses = new Set(['accepted', 'active']);
const endedStatuses = new Set(['canceled', 'cancelled', 'ended', 'terminated']);
const billingFrequencies = new Set([
  'day', 'daily', 'week', 'weekly', 'biweekly', 'month', 'monthly', 'permonth', 'quarterly',
  'year', 'yearly', 'annual', 'annually',
]);

const lineBehavior = (item) => reportStatusKey(item.billingBehavior || item.metadata?.billingBehavior);
const isOneTimeLine = (item) => ['onetime', 'oneoff'].includes(lineBehavior(item));

const monthlyRate = (agreement, accepted = false) => {
  const snapshot = accepted ? agreement.acceptedSnapshot : null;
  const terms = { ...agreement, ...Object.fromEntries(Object.entries(snapshot || {})
    .filter(([, value]) => value !== '' && value != null)) };
  if (getAgreementBillingType(terms) !== AgreementBillingType.recurring
    || ['oneoffjob', 'workoffer'].includes(reportStatusKey(terms.sourceType))) return null;

  const frequency = billingFrequencyForAgreement(terms);
  const intervalCount = billingIntervalCountForAgreement(terms);
  if (!billingFrequencies.has(reportStatusKey(frequency)) || !Number.isFinite(intervalCount)) return null;

  const lines = Array.isArray(terms.lineItems) ? terms.lineItems : [];
  // Use a separately priced recurring portion when a proposal also includes one-time work.
  const amountCents = lines.some(isOneTimeLine)
    ? agreementAmountCents({ lineItems: lines.filter((item) => lineBehavior(item) === 'recurring') })
    : agreementAmountCents(terms);
  if (amountCents <= 0) return null;

  return monthlyRecurringCents({ amountCents, interval: billingFrequencyToStripeInterval(frequency), intervalCount });
};

const previousAgreementId = (row) => row.supersedesAgreementId || row.previousAgreementId || row.renewalSourceAgreementId;

const openProposals = (agreements, asOf) => {
  const byVersion = new Map();
  for (const agreement of agreements) {
    if (!proposalStatuses.has(reportStatusKey(agreement.status)) || agreement.supersededByAgreementId) continue;
    const sent = itemDate(agreement, ['sentAt']);
    const expires = itemDate(agreement, ['expiresAt']);
    if ((sent && sent > asOf) || (expires && expires <= asOf)) continue;
    const revision = itemDate(agreement, ['lastEditedAt', 'sentAt', 'updatedAt', 'createdAt']);
    const key = agreement.agreementHistoryGroupId || previousAgreementId(agreement) || agreement.id || agreement;
    const prior = byVersion.get(key);
    if (!prior || revision > prior.revision) byVersion.set(key, { agreement, revision });
  }
  return [...byVersion.values()].flatMap(({ agreement }) => {
    const rate = monthlyRate(agreement);
    return rate == null ? [] : [{ currency: currencyOf(agreement), cents: rate }];
  });
};

const agreementTerm = (agreement) => {
  const status = reportStatusKey(agreement.status);
  const terminal = endedStatuses.has(status) || status === 'superseded';
  const accepted = itemDate(agreement, ['activatedAt', 'acceptedAt']) || agreement.acceptedSnapshot;
  if (!activeStatuses.has(status) && !(terminal && accepted)) return null;
  const start = itemDate(agreement, ['startDate', 'activatedAt', 'acceptedAt']);
  const end = itemDate(agreement, ['offboardedAt', 'canceledAt', 'cancelledAt', 'endDate', 'supersededAt']);
  if (!start || (end && end < start)) return null;
  return { agreement, status, start, end, rate: monthlyRate(agreement, true), currency: currencyOf(agreement) };
};

const continuesTerm = (previous, next) => {
  if (previous.start > next.start) return false;
  if (!previous.end) return !endedStatuses.has(previous.status);
  const firstDayWithGap = new Date(previous.end);
  firstDayWithGap.setHours(0, 0, 0, 0);
  firstDayWithGap.setDate(firstDayWithGap.getDate() + 2);
  return next.start < firstDayWithGap;
};

const rateChanges = (agreements) => {
  const terms = agreements.map(agreementTerm).filter(Boolean);
  const termsById = new Map(terms.filter(({ agreement }) => agreement.id).map((term) => [term.agreement.id, term]));
  const previousBySuccessorId = new Map(terms.filter(({ agreement }) => agreement.supersededByAgreementId)
    .map((term) => [term.agreement.supersededByAgreementId, term]));
  const replacements = new Map();
  const starts = [];

  for (const term of terms) {
    const { agreement } = term;
    const previousId = previousAgreementId(agreement);
    const previous = termsById.get(previousId) || previousBySuccessorId.get(agreement.id);
    if (previous && previous !== term && previous.agreement.customerId === agreement.customerId
      && continuesTerm(previous, term)) {
      const next = replacements.get(previous);
      if (!next || term.start < next.start) replacements.set(previous, term);
    } else if ((!previousId && !previous) || (previous?.end && previous.end < term.start)) {
      starts.push(term);
    }
  }

  const change = (term, date, cents) => ({ date, cents, currency: term.currency });
  const events = starts.filter((term) => term.rate != null).map((term) => change(term, term.start, term.rate));
  for (const term of terms) {
    if (term.rate == null) continue;
    const next = replacements.get(term);
    if (next?.rate != null) {
      if (term.currency === next.currency) {
        events.push(change(next, next.start, next.rate - term.rate));
      } else {
        events.push(change(term, next.start, -term.rate), change(next, next.start, next.rate));
      }
    } else if (!next && term.end && term.status !== 'superseded' && !term.agreement.supersededByAgreementId) {
      events.push(change(term, term.end, -term.rate));
    }
  }
  return events.filter(({ cents }) => cents !== 0);
};

export const salesAgreementRates = (agreements, asOf) => ({
  potential: openProposals(agreements, asOf),
  changes: rateChanges(agreements),
});
