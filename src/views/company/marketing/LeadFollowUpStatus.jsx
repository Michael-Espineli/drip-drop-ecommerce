import React from 'react';

export function getLeadFollowUpStatus(plan) {
  if (plan?.status === 'completed') return 'completed';
  const hasDetails = [plan?.ownerUserId, plan?.ownerName, plan?.nextAction].some(value =>
    typeof value === 'string' && value.trim()) || Boolean(plan?.nextContactAt);
  return hasDetails ? 'open' : '';
}

export default function LeadFollowUpStatus({ status }) {
  if (!status) return null;
  const completed = status === 'completed';
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${completed ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}`}>
    {completed ? 'Completed' : 'Open'}
  </span>;
}
