import { useContext, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { ArrowLeftIcon, CodeBracketIcon, KeyIcon } from '@heroicons/react/24/outline';
import { Context } from '../../../context/AuthContext';
import { app, functions, useFirebaseEmulators } from '../../../utils/config';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import DeveloperReference, { DeveloperQuickstart } from './DeveloperReference';
import './DeveloperWorkspace.css';

const root = '/company/developer';
const referencePath = `${root}/reference`;
const keysPath = `${root}/api-keys`;

function apiBaseUrl() {
  const { projectId } = app.options;
  if (useFirebaseEmulators) return `http://127.0.0.1:5001/${projectId}/us-central1/developerApi/api/v1`;
  return `https://${projectId}.web.app/api/v1`;
}

const displayDate = value => value ? new Date(value).toLocaleString() : 'Never';
function ApiKeys({ workspace, perform }) {
  const [name, setName] = useState('');
  const [selectedScopes, setSelectedScopes] = useState(() => workspace.scopes.filter(scope => scope === 'company:read'));
  const [pending, setPending] = useState(null);
  const [copyStatus, setCopyStatus] = useState('');
  const [failure, setFailure] = useState('');
  const [secret, setSecret] = useState(null);
  const [busy, setBusy] = useState(false);
  const secretInput = useRef(null);

  useEffect(() => {
    if (secret) secretInput.current?.focus();
  }, [secret]);

  async function updateKey(action, data) {
    if (busy || secret) return false;
    setBusy(true);
    setFailure('');
    try {
      const result = await perform(action, data);
      if (result.secret) setSecret({ name: result.key.name, value: result.secret });
      return true;
    } catch (error) {
      setFailure(userFacingErrorMessage(error, error.code === 'functions/resource-exhausted'
        ? 'Revoke an unused key and try again.' : 'Could not update the API key.'));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function create(event) {
    event.preventDefault();
    if (await updateKey('create', { name: name.trim(), scopes: selectedScopes })) setName('');
  }

  async function copySecret() {
    try {
      await navigator.clipboard.writeText(secret.value);
      setCopyStatus('Copied.');
    } catch {
      setCopyStatus('Select the key and copy it manually.');
    }
  }

  function saveScope(scope, checked) {
    setSelectedScopes(current => checked ? [...current, scope] : current.filter(value => value !== scope));
  }

  return (
    <section id="api-keys" aria-labelledby="api-keys-title" className="developer-panel">
      <div className="developer-section-heading">
        <h2 id="api-keys-title">API Keys</h2>
        <span className="developer-muted">{workspace.keys.length} of {workspace.maxKeys} keys</span>
      </div>
      {failure && <p role="alert">{failure}</p>}
      <form onSubmit={create} className="developer-key-form">
        <label htmlFor="developer-key-name">Integration name</label>
        <input id="developer-key-name" value={name} onChange={event => setName(event.target.value)}
          placeholder="Service reporting" required maxLength={80} autoComplete="off" />
        <fieldset>
          <legend>Read scopes</legend>
          <div className="developer-scopes">
            {workspace.scopes.map(scope => (
              <label key={scope}>
                <input type="checkbox" checked={selectedScopes.includes(scope)} onChange={event => saveScope(scope, event.target.checked)} />
                <code>{scope}</code>
              </label>
            ))}
          </div>
        </fieldset>
        <button type="submit" className="developer-primary" disabled={Boolean(busy || secret || pending) || !name.trim() ||
          !selectedScopes.length || workspace.keys.length >= workspace.maxKeys}>
          <KeyIcon aria-hidden="true" />Create API Key
        </button>
      </form>
      {secret && (
        <div className="developer-secret" role="region" aria-label="New API key">
          <p role="status"><strong>{secret.name}</strong> key created. Copy it now. The full key is shown once.</p>
          <input ref={secretInput} aria-label="API key secret" readOnly value={secret.value} autoComplete="off"
            spellCheck={false} onFocus={event => event.target.select()} />
          <div className="developer-actions">
            <button type="button" className="developer-primary" onClick={copySecret}>Copy key</button>
            <button type="button" className="developer-secondary" onClick={() => { setSecret(null); setCopyStatus(''); }}>Done</button>
            <span role="status">{copyStatus}</span>
          </div>
        </div>
      )}
      {workspace.keys.length ? (
        <ul className="developer-key-list" aria-label="Integration keys">
          {workspace.keys.map(key => (
            <li key={key.id}>
              <div className="developer-section-heading">
                <div>
                  <h3>{key.name}</h3>
                  <p><code>ddk_••••{key.lastFour}</code> <span className="developer-muted">· Last used {displayDate(key.lastUsedAt)}</span></p>
                </div>
                <div className="developer-actions">
                  <button type="button" className="developer-secondary" disabled={Boolean(busy || secret)}
                    onClick={() => setPending({ action: 'rotate', key })} aria-label={`Rotate ${key.name}`}>Rotate</button>
                  <button type="button" className="developer-secondary" disabled={Boolean(busy || secret)}
                    onClick={() => setPending({ action: 'revoke', key })} aria-label={`Revoke ${key.name}`}>Revoke</button>
                </div>
              </div>
              <div className="developer-scopes developer-key-scope-list">
                {key.scopes.map(scope => <code key={scope}>{scope}</code>)}
              </div>
              {pending?.key.id === key.id && (
                <div className="developer-secret">
                  <p role="alert">{pending.action === 'rotate'
                    ? 'Rotating stops the current key immediately. Update the integration with the new key.'
                    : 'Revoking stops this key immediately.'}</p>
                  <div className="developer-actions">
                    <button type="button" className="developer-primary" disabled={Boolean(busy)}
                      onClick={async () => {
                        if (await updateKey(pending.action, { keyId: key.id })) setPending(null);
                      }}>{pending.action === 'rotate' ? 'Rotate key' : 'Revoke key'}</button>
                    <button type="button" className="developer-secondary" disabled={Boolean(busy)}
                      onClick={() => setPending(null)}>Cancel</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="developer-muted">No integration keys yet.</p>}
    </section>
  );
}

function EnabledDeveloperWorkspace({ companyId, companyName }) {
  const [workspace, setWorkspace] = useState(null);
  const [failure, setFailure] = useState('');
  const [reload, setReload] = useState(0);
  const [denied, setDenied] = useState(false);
  const { hash } = useLocation();

  useEffect(() => {
    let current = true;
    httpsCallable(functions, 'manageDeveloperApiKeys')({ companyId, action: 'list' })
      .then(({ data }) => { if (current) setWorkspace(data); })
      .catch(error => {
        if (!current) return;
        if (['functions/permission-denied', 'functions/failed-precondition'].includes(error.code)) setDenied(true);
        else setFailure(userFacingErrorMessage(error, 'Could not load Developer Mode.'));
      });
    return () => { current = false; };
  }, [companyId, reload]);

  async function perform(action, data) {
    try {
      const { data: result } = await httpsCallable(functions, 'manageDeveloperApiKeys')({ ...data, companyId, action });
      setWorkspace(previous => {
        const keys = previous.keys.filter(key => key.id !== (result.key?.id ?? data.keyId));
        return { ...previous, keys: result.key ? [result.key, ...keys] : keys };
      });
      return result;
    } catch (error) {
      if (['functions/permission-denied', 'functions/failed-precondition'].includes(error.code)) setDenied(true);
      throw error;
    }
  }

  if (denied) return <Navigate to="/company/settings" replace />;
  const baseUrl = apiBaseUrl();
  return (
    <div className="developer-workspace">
      <aside className="developer-sidebar">
        <div className="developer-identity">
          <CodeBracketIcon aria-hidden="true" />
          <div><h1>Developer Mode</h1><p>{companyName || 'Company'}</p></div>
        </div>
        {workspace && (
          <nav aria-label="Developer Mode sections">
            <NavLink to={root} end>Quickstart</NavLink>
            <details open className="developer-reference-nav">
              <summary>API Reference</summary>
              <div>
                <NavLink to={referencePath} end>Overview</NavLink>
                {Object.entries(workspace.openapi.paths).map(([path, { get }]) => (
                  <NavLink key={path} to={`${referencePath}${path}`}>{get['x-resource-title'] || path.slice(1)}</NavLink>
                ))}
              </div>
            </details>
            <NavLink to={keysPath}>API Keys</NavLink>
          </nav>
        )}
        <Link className="developer-return" to="/company/dashboard"><ArrowLeftIcon aria-hidden="true" />Return to Company View</Link>
      </aside>
      <main className="developer-content">
        {failure && !workspace && <div className="developer-panel" role="alert">
          <p>{failure}</p>
          <button type="button" className="developer-secondary" onClick={() => { setFailure(''); setReload(value => value + 1); }}>Try again</button>
        </div>}
        {!workspace && !failure && <p role="status">Loading Developer Mode…</p>}
        {workspace && (
          <Routes>
            <Route index element={
              hash === '#api-keys' ? <Navigate to={keysPath} replace /> :
                hash === '#api-reference' ? <Navigate to={referencePath} replace /> :
                  <DeveloperQuickstart baseUrl={baseUrl} keysPath={keysPath} referencePath={referencePath} />
            } />
            <Route path="reference" element={<DeveloperReference contract={workspace.openapi} baseUrl={baseUrl} referencePath={referencePath} />} />
            <Route path="reference/:resource" element={<DeveloperReference contract={workspace.openapi} baseUrl={baseUrl} referencePath={referencePath} />} />
            <Route path="api-keys" element={<ApiKeys workspace={workspace} perform={perform} />} />
            <Route path="*" element={<Navigate to={root} replace />} />
          </Routes>
        )}
      </main>
    </div>
  );
}

export default function DeveloperWorkspace() {
  const { recentlySelectedCompany, recentlySelectedCompanyName, apiAccessEnabled } = useContext(Context);
  if (apiAccessEnabled == null) return <p className="p-6" role="status">Checking API access…</p>;
  if (!apiAccessEnabled) return <Navigate to="/company/settings" replace />;
  return <EnabledDeveloperWorkspace key={recentlySelectedCompany} companyId={recentlySelectedCompany}
    companyName={recentlySelectedCompanyName} />;
}
