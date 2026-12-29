import React, { useEffect, useState } from 'react';
import { IoTimeOutline } from 'react-icons/io5';
import WorkspaceSectionHeader from '../../../components/workspace/WorkspaceSectionHeader';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { technicianWorkflow } from '../../../utils/technicianWorkflow';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { dayLabel, periodLabel } from '../personalPay/Paysheet';
import '../ProfilePage.css';
import './StatementWorkHistory.css';

export function PayLoading({ children }) {
  return <div role="status" className="pay-loading">
    <span className="pay-loading-spinner" aria-hidden="true" />
    {children}
  </div>;
}

export default function StatementWorkHistory({ companyId, scope, period, id }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const requestKey = JSON.stringify({ companyId, ...scope });

  useEffect(() => {
    let current = true;
    const request = JSON.parse(requestKey);
    technicianWorkflow('getTechnicianPaysheet', {
      ...request, mode: 'workHistory', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }).then(history => {
      const matchesScope = request.statementId ? history?.statementId === request.statementId
        : history?.startDateMillis === request.startDateMillis && history?.endDateExclusiveMillis === request.endDateExclusiveMillis;
      if (!matchesScope || history?.mode !== 'workHistory' || !Array.isArray(history.days)) {
        throw new Error('Work history for this pay period could not be verified.');
      }
      if (current) setResult({ requestKey, attempt, history });
    }).catch(error => {
      if (current) setResult({ requestKey, attempt, error: userFacingErrorMessage(error, 'Could not load work history.') });
    });
    return () => { current = false; };
  }, [requestKey, attempt]);

  const state = result?.requestKey === requestKey && result.attempt === attempt ? result : null;
  const history = state?.history;
  return <section id={id} aria-label="Work history" className="profile-card statement-work-history">
    <WorkspaceSectionHeader title="Work history" subtitle={history ? periodLabel(history) : period} icon={IoTimeOutline} />
    <div className="profile-card-body">
      {!state && <PayLoading>Loading work history…</PayLoading>}
      {state?.error && <div role="alert" className="statement-work-history-error">
        <p className="profile-error">{state.error}</p>
        <button type="button" className={workspaceButtonClass()} onClick={() => setAttempt(value => value + 1)}>Retry work history</button>
      </div>}
      {history?.days.length === 0 && <p className="profile-empty">No completed service stops or routes in this period.</p>}
      {history?.days.map(day => {
        const stopCount = day.routes.reduce((total, route) => total + route.stops.length, 0);
        const routeCount = day.routes.filter(route => route.routeId).length;
        return <details className="statement-work-day" key={day.id}>
          <summary><strong>{dayLabel(day.id)}</strong><span>{stopCount} {stopCount === 1 ? 'stop' : 'stops'} · {routeCount} {routeCount === 1 ? 'route' : 'routes'}</span></summary>
          <div className="statement-work-routes">
            {day.routes.map(route => <div key={route.routeId ?? 'outside-route'} className="statement-work-route">
              <h3>{route.name}</h3>
              {route.distanceMiles != null && <p className="profile-caption">{route.distanceMiles.toLocaleString('en-US', { maximumFractionDigits: 1 })} mi</p>}
              {route.stops.length > 0 ? <ul>
                {route.stops.map(stop => <li key={stop.id}>{stop.name}
                  {stop.type && stop.type !== stop.name && <span className="profile-caption">{stop.type}</span>}
                </li>)}
              </ul> : <p className="profile-caption">No completed stops on this route for this day.</p>}
            </div>)}
          </div>
        </details>;
      })}
    </div>
  </section>;
}
