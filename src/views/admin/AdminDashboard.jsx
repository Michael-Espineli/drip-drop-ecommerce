import React, { useContext, useEffect, useMemo, useState } from 'react';
import {
  FaComments, FaExclamationTriangle, FaExternalLinkAlt, FaFlag, FaTools, FaUsers,
} from 'react-icons/fa';
import { MdCurrencyExchange, MdMarkEmailUnread, MdOutlineFeedback } from 'react-icons/md';
import { Link } from 'react-router-dom';
import { collection, doc, limit, query, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, firebaseEnvironment } from '../../utils/config';
import { Context } from '../../context/AuthContext';
import { getCountdownParts, toFeatureFlagDate } from '../components/AppLaunchCountdown';
import useAdminDashboardData, { useDashboardSnapshot } from './useAdminDashboardData';

const ADMIN_YELLOW = '#efb12f';
const panel = 'rounded-xl border border-slate-800/60 bg-slate-950 text-slate-100 shadow-2xl';
const heading = 'text-xl font-extrabold text-[#efb12f]';
const countFormat = new Intl.NumberFormat('en-US');
const usdFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const operatingCostsRef = doc(db, 'adminDashboardSettings', 'operatingCosts');
const releaseFormat = new Intl.DateTimeFormat('en-US', {
  year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

const formatCount = (value) => countFormat.format(value);
const countValue = (result) => result?.value ?? (result?.unavailable ? 'Unavailable' : '…');
const countHint = (result, label) => Number.isFinite(result?.value) ? `${formatCount(result.value)} ${label}` : '';
const formatShortDate = (value) => toFeatureFlagDate(value)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

function MetricValue({ value, className }) {
  return <p className={className}>{typeof value === 'number' ? formatCount(value) : value}</p>;
}

function MetricCard({ title, value, label, hint, to, icon: Icon, accent, actionLabel = 'Open', children }) {
  return (
    <Link
      to={to}
      className="group flex h-full min-w-0 flex-col rounded-lg border border-slate-800/60 bg-slate-900/40 p-4 transition hover:bg-slate-900/70"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-300">{title}</h3>
          <div style={{ color: accent }}>
            <MetricValue value={value} className={`mt-3 font-extrabold ${typeof value === 'number' ? 'text-3xl' : 'text-lg'}`} />
          </div>
          <p className="mt-1 text-sm text-slate-400">{label}</p>
        </div>
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-slate-950 ring-1 ring-slate-800/80" style={{ color: accent }}>
          <Icon aria-hidden="true" />
        </div>
      </div>
      {children}
      <div className="mt-auto pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/60 pt-3">
          {hint && <p className="text-xs text-slate-500">{hint}</p>}
          <span className="inline-flex items-center gap-2 text-xs font-bold text-slate-300 group-hover:text-slate-100">
            {actionLabel} <FaExternalLinkAlt aria-hidden="true" className="h-3 w-3" />
          </span>
        </div>
      </div>
    </Link>
  );
}

function LaunchBanner({ launch, flags }) {
  const [now, setNow] = useState(Date.now);
  const releaseDate = useMemo(() => toFeatureFlagDate(launch?.releaseDate), [launch?.releaseDate]);
  const live = launch?.enabled === true;
  const scheduled = releaseDate && releaseDate.getTime() > now;
  const countdown = !live && scheduled ? getCountdownParts(releaseDate, now) : null;

  useEffect(() => {
    setNow(Date.now());
    if (live || !releaseDate || releaseDate.getTime() <= Date.now()) return undefined;
    const timer = window.setInterval(() => {
      const timestamp = Date.now();
      setNow(timestamp);
      if (timestamp >= releaseDate.getTime()) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [live, releaseDate]);

  let status = 'Company creation is closed';
  if (flags.unavailable) status = 'Launch status unavailable';
  else if (!flags.value) status = 'Loading launch status…';
  else if (live) status = 'Live · Company creation is open';
  else if (releaseDate && !scheduled) status = 'Scheduled date passed · Company creation is closed';

  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-lg border border-[#efb12f]/30 bg-[#efb12f]/10 p-4">
      <div className="flex items-start gap-3">
        <FaFlag aria-hidden="true" className="mt-1 shrink-0 text-[#efb12f]" />
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 className="text-lg font-extrabold text-[#efb12f]">App Launch</h3>
            {releaseDate && (
              <time className="text-sm font-semibold text-slate-100" dateTime={releaseDate.toISOString()}>
                {releaseFormat.format(releaseDate)}
              </time>
            )}
            {flags.value && !releaseDate && <span className="text-sm text-slate-300">No launch date set</span>}
          </div>
          <p className={`mt-1 text-sm ${live ? 'text-emerald-300' : 'text-slate-300'}`}>{status}</p>
        </div>
      </div>
      {countdown && (
        <div className="grid grid-cols-4 gap-1.5 sm:gap-2" role="group" aria-label="Launch countdown">
          {countdown.map(({ label, value }) => (
            <div key={label} className="min-w-[3.25rem] rounded-md border border-[#efb12f]/20 bg-slate-950/70 px-2 py-1.5 text-center sm:min-w-[3.75rem]">
              <p className="text-xl font-extrabold tabular-nums text-slate-100">{String(value).padStart(2, '0')}</p>
              <p className="text-xs text-slate-400">{label}</p>
            </div>
          ))}
        </div>
      )}
      <Link to="/admin/feature-flags" className="inline-flex items-center gap-2 text-sm font-semibold text-[#efb12f] hover:underline">
        Launch Settings <FaExternalLinkAlt aria-hidden="true" className="h-3 w-3" />
      </Link>
    </div>
  );
}

function StatCard({ title, value, hint, icon: Icon, valueTone = 'text-slate-100' }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-2 rounded-lg border border-slate-800/60 bg-slate-900/40 p-4">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-slate-400">{title}</h3>
        <MetricValue value={value} className={`mt-2 break-words text-xl font-extrabold sm:text-2xl ${valueTone}`} />
        {hint && <p className="mt-1 text-xs text-slate-400">{hint}</p>}
      </div>
      {Icon && <Icon aria-hidden="true" className="mt-1 shrink-0 text-[#efb12f]" />}
    </div>
  );
}

const dollars = (cents) => usdFormat.format(cents / 100);

function OperatingCostEditor({ currentCents, onClose }) {
  const [amount, setAmount] = useState(currentCents == null ? '' : (currentCents / 100).toFixed(2));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event) {
    event.preventDefault();
    const parsed = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
    const otherCostsCents = parsed ? Number(parsed[1]) * 100 + Number((parsed[2] || '').padEnd(2, '0')) : NaN;
    if (!Number.isSafeInteger(otherCostsCents)) {
      setError('Enter a non-negative dollar amount with up to two decimal places.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await setDoc(operatingCostsRef, { otherCostsCents, updatedAt: serverTimestamp() });
      onClose();
    } catch (error) {
      console.error('Admin dashboard: could not save operating costs', error);
      setError('Could not save the operating cost estimate. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="mt-4 rounded-lg border border-slate-800 bg-slate-900/40 p-3" onSubmit={save}>
      <label htmlFor="other-operating-costs" className="text-sm font-semibold text-slate-100">Estimated other costs per 30 days (USD)</label>
      <p id="operating-cost-help" className="mt-1 text-xs text-slate-400">Include hosting, software, and other operating expenses. Stripe charges are added automatically.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input id="other-operating-costs" aria-describedby="operating-cost-help" inputMode="decimal" required
          value={amount} onChange={(event) => setAmount(event.target.value)} disabled={saving}
          className="w-40 rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100" />
        <button type="submit" disabled={saving} className="rounded-md bg-[#efb12f] px-3 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50">
          {saving ? 'Saving…' : 'Save estimate'}
        </button>
        <button type="button" onClick={onClose} disabled={saving} className="px-3 py-2 text-sm font-semibold text-slate-300">Cancel</button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
    </form>
  );
}

function Revenue({ revenue }) {
  const costs = useDashboardSnapshot(operatingCostsRef);
  const [editing, setEditing] = useState(false);
  const report = revenue?.value;
  const feePolicy = report?.feePolicy;
  const otherCosts = costs.value?.otherCostsCents;
  const stripeCosts = report?.stripeCostCents;
  const totalCost = Number.isSafeInteger(otherCosts) && Number.isSafeInteger(stripeCosts) ? otherCosts + stripeCosts : null;
  const income = report ? report.subscriptionCents + report.directSalesCents + report.processingFeeCents : null;
  const profit = totalCost != null && Number.isSafeInteger(income) ? income - totalCost : null;
  const missingCost = costs.unavailable || revenue?.unavailable || (report && stripeCosts == null);
  const costValue = missingCost ? 'Unavailable' : costs.value === null ? 'Estimate needed' : '…';
  const amount = (cents) => Number.isSafeInteger(cents) ? dollars(cents) : (revenue?.unavailable ? 'Unavailable' : '…');

  return (
    <section className={`${panel} mt-6 p-4`} aria-labelledby="dashboard-revenue">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={heading} id="dashboard-revenue">DRIP DROP Revenue</h2>
        {report && (
          <p className="text-xs text-slate-400">
            Last {report.days} days · {report.currency.toUpperCase()} · Updated {new Date(report.asOf).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
          </p>
        )}
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Subscription Revenue" value={amount(report?.subscriptionCents)} hint="DRIP DROP plan payments" />
        <StatCard title="Processing Fee Revenue" value={amount(report?.processingFeeCents)} hint="DRIP DROP fees collected via Stripe Connect" />
        <StatCard title="Cost to Run DRIP DROP" value={totalCost != null ? dollars(totalCost) : costValue}
          hint={Number.isSafeInteger(stripeCosts) ? `${dollars(stripeCosts)} in Stripe charges plus other operating costs` : 'Stripe charges plus other operating costs'} />
        <StatCard
          title="Estimated Overall Profit"
          value={profit != null ? dollars(profit) : costValue}
          hint="Subscription revenue, direct sales, and processing fees minus operating costs"
          valueTone={profit == null ? undefined : profit < 0 ? 'text-red-300' : 'text-emerald-300'}
        />
      </div>
      <footer className="mt-4 space-y-2 border-t border-slate-800/60 pt-3 text-xs text-slate-400">
        {feePolicy && <p>Payment processing rates · {feePolicy.achPercent}% ACH · Card up to {feePolicy.cardMaxCents}¢ per eligible one-time payment · {feePolicy.recurringCardPercent}% on recurring card payments</p>}
        {report && <p>USD payments after recorded refunds. Estimated profit is before income tax and dispute adjustments.</p>}
        {firebaseEnvironment === 'development' && <p className="text-amber-300">Stripe test mode</p>}
        {revenue?.unavailable && <p className="text-amber-300">Stripe revenue could not be loaded. The dashboard will retry automatically.</p>}
        {report && stripeCosts == null && <p className="text-amber-300">Stripe costs could not be loaded. The dashboard will retry automatically.</p>}
        {costs.unavailable && <p className="text-amber-300">The operating cost estimate could not be loaded.</p>}
        {!editing && costs.value !== undefined && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button type="button" onClick={() => setEditing(true)} className="font-semibold text-[#efb12f] hover:underline">
              {otherCosts == null ? 'Set operating cost estimate' : 'Edit operating cost estimate'}
            </button>
            {Number.isSafeInteger(otherCosts) && <span>{dollars(otherCosts)} estimated other costs per 30 days</span>}
          </div>
        )}
      </footer>
      {editing && <OperatingCostEditor currentCents={otherCosts} onClose={() => setEditing(false)} />}
    </section>
  );
}

function CompanyAlerts({ companyId, companyName }) {
  const alertsQuery = useMemo(() => companyId ? query(collection(db, 'companies', companyId, 'alerts'), limit(4)) : null, [companyId]);
  const alerts = useDashboardSnapshot(alertsQuery);

  return (
    <section className={`${panel} mt-6 p-4`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={heading}>{companyName ? `${companyName} Alerts` : 'Company Alerts'}</h2>
        {companyId && <Link to="/company/alerts" className="text-sm font-semibold text-slate-300 hover:text-slate-100">View All</Link>}
      </div>
      <div className="mt-3 space-y-2">
        {alerts.value?.map((alert) => (
          <Link key={alert.id} to="/company/alerts" className="block rounded-md border border-slate-800/60 bg-slate-900/40 px-3 py-2 hover:bg-slate-900/60">
            <p className="font-semibold text-[#efb12f]">{alert.name || alert.title}</p>
            {alert.description && <p className="mt-1 text-sm text-slate-300">{alert.description}</p>}
          </Link>
        ))}
        {!alerts.value?.length && (
          <p className="text-sm text-slate-400">
            {(!companyId && 'No company selected.')
              || (alerts.unavailable && 'Company alerts are unavailable.')
              || (alerts.value ? 'No alerts found.' : 'Loading company alerts…')}
          </p>
        )}
      </div>
    </section>
  );
}

function RecentItems({ items, emptyLabel, summarize, disabled }) {
  if (disabled) return null;

  return (
    <div className="mt-4 border-t border-slate-800/60 pt-3">
      <p className="text-xs font-semibold text-slate-300">Latest activity</p>
      {items.value?.length ? (
        <ul className="mt-1 divide-y divide-slate-800/60">
          {items.value.map((item) => {
            const { title, body, date = item.createdAt } = summarize ? summarize(item) : item;
            return (
              <li key={item.id} className="py-2">
                <div className="flex min-w-0 items-baseline justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-semibold text-slate-100">{title}</p>
                  {date && <span className="shrink-0 text-xs text-slate-400">{formatShortDate(date)}</span>}
                </div>
                {body && <p className="mt-1 line-clamp-2 break-words text-xs text-slate-400">{body}</p>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-slate-400">
          {items.unavailable ? 'Preview unavailable.' : items.value ? emptyLabel : 'Loading preview…'}
        </p>
      )}
    </div>
  );
}

const summarizeContact = (message) => ({
  title: message.subject || message.name || 'Reach out message',
  body: message.message || message.email || message.audience,
});
const summarizeComplaint = (complaint) => ({
  title: [complaint.complainant, complaint.against].filter(Boolean).join(' / ') || 'Complaint',
  body: complaint.summary || complaint.status,
});
const summarizeFeedback = (item) => ({
  title: item.title || item.typeLabel || 'Production feedback',
  body: item.description || item.typeLabel,
});

export default function AdminDashboard() {
  const { recentlySelectedCompany, recentlySelectedCompanyName } = useContext(Context);
  const companyId = typeof recentlySelectedCompany === 'string' ? recentlySelectedCompany : recentlySelectedCompany?.id;
  const {
    companyStats, companyStatsUnavailable, flags, launch, counts, messagingEnabled, chats,
    recentChats, recentContacts, recentComplaints, recentFeedback, revenue,
  } = useAdminDashboardData();
  const companyCount = (key) => countValue({ value: companyStats?.[key], unavailable: companyStatsUnavailable });
  const enabledFlagCount = flags.value?.filter((flag) => flag.enabled === true).length;
  const contactPreviews = {
    ...recentContacts,
    value: recentContacts.value?.filter((message) => message.status !== 'Closed'),
  };

  return (
    <div className="min-h-screen bg-slate-900 px-2 py-5 md:px-7">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-extrabold tracking-tight text-[#efb12f]">Admin Dashboard</h1>
        <div className="flex flex-wrap gap-2">
          <Link to="/admin/billing-fee-calculator" className="rounded-md bg-[#efb12f] px-4 py-2 font-semibold text-slate-950 hover:bg-[#efb12f]/90">Billing Calculator</Link>
          <Link to="/admin/subscriptions" className="rounded-md bg-[#efb12f]/10 px-4 py-2 font-semibold text-[#efb12f] ring-1 ring-[#efb12f]/30 hover:bg-[#efb12f]/15">Manage Subscriptions</Link>
        </div>
      </header>

      <div className="mt-6 grid gap-4 text-slate-100 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard title="Companies Signed Up" value={companyCount('total')} icon={FaUsers} />
        <StatCard title="Active Companies" value={companyCount('active')} hint="Active or trialing subscriptions" icon={FaUsers} />
        <StatCard title="Unverified Companies" value={companyCount('unverified')} icon={FaUsers} />
        <StatCard title="Subscription Plans" value={countValue(counts.plans)} hint="Configured DRIP DROP plans" icon={MdCurrencyExchange} />
      </div>

      <Revenue revenue={revenue} />

      <CompanyAlerts key={companyId} companyId={companyId} companyName={companyId && recentlySelectedCompanyName} />

      <section className={`${panel} mt-6 p-4`} aria-labelledby="dashboard-development">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className={heading} id="dashboard-development">Development Information</h2>
          <Link to="/admin/documentation" className="inline-flex items-center gap-2 text-sm font-semibold text-slate-300 hover:text-slate-100">
            Documentation <FaExternalLinkAlt aria-hidden="true" className="h-3 w-3" />
          </Link>
        </div>
        <LaunchBanner launch={launch} flags={flags} />
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <MetricCard title="Universal Equipment" value={countValue(counts.equipment)} label="equipment models"
            hint={countHint(counts.equipmentTypes, 'equipment types')} to="/admin/universal-equipment" icon={FaTools} accent={ADMIN_YELLOW} />
          <MetricCard title="Feature Flags" value={countValue({ value: enabledFlagCount, unavailable: flags.unavailable })} label="enabled flags"
            hint={countHint({ value: flags.value?.length }, 'total flags')} to="/admin/feature-flags" icon={FaFlag} accent="#93c5fd" />
          <MetricCard title="Errors" value={countValue(counts.newErrors)} label="new app errors"
            hint={countHint(counts.errors, 'total captured errors')} to="/admin/errors" icon={FaExclamationTriangle} accent="#fca5a5" />
        </div>
      </section>

      <section className={`${panel} mt-6 p-4`} aria-label="Communications">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard title="Live Chat" value={messagingEnabled === false ? 'Off' : countValue(chats || { unavailable: flags.unavailable })}
            label={messagingEnabled === false ? 'Platform messaging is disabled' : 'platform chat threads'}
            to="/admin/dashboard/chat-seller" icon={FaComments} accent={ADMIN_YELLOW} actionLabel="Open live chat">
            <RecentItems items={flags.unavailable ? flags : recentChats} emptyLabel="No recent chat messages." disabled={messagingEnabled === false} />
          </MetricCard>
          <MetricCard title="Reach Out Messages" value={countValue(counts.newContacts)} label="new messages"
            hint={countHint(counts.contacts, 'total contact messages')} to="/admin/reach-out-messages" icon={MdMarkEmailUnread} accent="#93c5fd" actionLabel="Review messages">
            <RecentItems items={contactPreviews} emptyLabel="No recent messages to preview." summarize={summarizeContact} />
          </MetricCard>
          <MetricCard title="Complaints" value={countValue(counts.complaints)} label="unresolved cases"
            to="/admin/dashboard/payment-request" icon={FaExclamationTriangle} accent="#fed7aa" actionLabel="Open complaints">
            <RecentItems items={recentComplaints} emptyLabel="No recent complaints." summarize={summarizeComplaint} />
          </MetricCard>
          <MetricCard title="Production Feedback" value={countValue(counts.newFeedback)} label="new items"
            hint={countHint(counts.feedback, 'total bug reports and feature requests')} to="/admin/product-feedback" icon={MdOutlineFeedback} accent="#86efac" actionLabel="Review feedback">
            <RecentItems items={recentFeedback} emptyLabel="No recent feedback." summarize={summarizeFeedback} />
          </MetricCard>
        </div>
      </section>
    </div>
  );
}
