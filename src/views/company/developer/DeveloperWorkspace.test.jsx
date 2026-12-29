import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { FeatureFlag } from '../../../utils/models/FeatureFlag';
import DeveloperWorkspace from './DeveloperWorkspace';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ app: { options: { projectId: 'test-drip-drop' } }, functions: {} }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

function mount(apiAccessEnabled, path = '/company/developer') {
  return render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{ recentlySelectedCompany: 'pool-co', recentlySelectedCompanyName: 'Pool Company', apiAccessEnabled }}>
        <Routes>
          <Route path="/company/developer/*" element={<DeveloperWorkspace />} />
          <Route path="/company/settings" element={<p>Company Settings</p>} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>,
  );
}

test('flag 25 seeds off and an opted-out company cannot open Developer Mode directly', () => {
  expect(FeatureFlag.seedPayload(25, null, true)).toMatchObject({
    name: 'Developer Mode', id: 'feature_flag_025', enabled: false,
  });
  mount(false);
  expect(screen.getByText('Company Settings')).toBeInTheDocument();
  expect(httpsCallable).not.toHaveBeenCalled();
});

test('creates a scoped key, shows its secret once, and confirms revocation', async () => {
  const key = { id: 'key-a', name: 'Reporting', scopes: ['company:read'], lastFour: 'demo' };
  const manage = jest.fn(async ({ action }) => {
    if (action === 'list') return { data: {
      keys: [], scopes: ['company:read', 'pools:read'], maxKeys: 20,
      openapi: { info: { description: 'Company API' }, paths: {} },
    } };
    if (action === 'create') return { data: { key, secret: 'example-key-demo' } };
    return { data: { revoked: true } };
  });
  httpsCallable.mockReturnValue(manage);
  mount(true);
  expect(await screen.findByText(/https:\/\/test-drip-drop.web.app\/api\/v1\/company/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('link', { name: 'API Keys' }));
  const keys = within(await screen.findByRole('region', { name: 'API Keys' }));
  expect(manage).toHaveBeenCalledWith({ action: 'list', companyId: 'pool-co' });

  fireEvent.change(keys.getByLabelText('Integration name'), { target: { value: 'Reporting' } });
  expect(keys.getByRole('checkbox', { name: 'pools:read' })).not.toBeChecked();
  fireEvent.click(keys.getByRole('button', { name: 'Create API Key' }));
  expect(await keys.findByLabelText('API key secret')).toHaveValue('example-key-demo');
  expect(manage).toHaveBeenLastCalledWith({ action: 'create', companyId: 'pool-co', name: 'Reporting', scopes: ['company:read'] });
  fireEvent.click(keys.getByRole('button', { name: 'Done' }));
  expect(keys.queryByLabelText('API key secret')).not.toBeInTheDocument();
  expect(keys.getByText('ddk_••••demo')).toBeInTheDocument();

  fireEvent.click(keys.getByRole('button', { name: 'Revoke Reporting' }));
  expect(keys.getByRole('alert')).toHaveTextContent('Revoking stops this key immediately.');
  fireEvent.click(keys.getByRole('button', { name: 'Revoke key' }));
  expect(await keys.findByText('No integration keys yet.')).toBeInTheDocument();
  expect(manage).toHaveBeenLastCalledWith({ action: 'revoke', companyId: 'pool-co', keyId: 'key-a' });
});

test('a reference sidebar item opens a page with only that resource and its examples', async () => {
  const operation = (title, scope, name) => ({ get: {
    summary: `List ${title.toLowerCase()}.`, description: `Requires ${scope}.`, parameters: [],
    'x-resource-title': title, 'x-required-scope': scope,
    responses: { 200: { content: { 'application/json': { example: { data: [{ name }], nextCursor: null } } } } },
  } });
  httpsCallable.mockReturnValue(async () => ({ data: {
    keys: [], scopes: ['company:read'], maxKeys: 20, openapi: {
      info: { description: 'Company API' },
      paths: {
        '/customers': operation('Customers', 'customers:read', 'Customer example'),
        '/equipment': operation('Equipment', 'equipment:read', 'Equipment example'),
      },
    },
  } }));
  mount(true, '/company/developer/reference/customers');
  expect(await screen.findByRole('heading', { name: 'Customers' })).toBeInTheDocument();
  expect(screen.getByText(/Customer example/)).toBeInTheDocument();
  expect(screen.queryByText(/Equipment example/)).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Quickstart' })).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Customers' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('link', { name: 'Equipment' }));
  expect(await screen.findByRole('heading', { name: 'Equipment' })).toBeInTheDocument();
  expect(screen.queryByText(/Customer example/)).not.toBeInTheDocument();
  expect(screen.getByText(/Equipment example/)).toBeInTheDocument();
});
