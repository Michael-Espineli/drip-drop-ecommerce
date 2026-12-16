import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { getDoc, getDocs, setDoc, updateDoc, writeBatch } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { Context } from '../../../context/AuthContext';
import { runWorkCompletionEffects } from '../../../utils/workCompletionEffects';
import { fetchStopDataForServiceStop } from '../../../utils/stopData';
import ServiceStopDetails from './ServiceStopDetails';
import toast from 'react-hot-toast';

let mockPermissions;
let mockRouteFailure;
const mockBatchUpdate = jest.fn();
const mockCommit = jest.fn();
const mockSendReport = jest.fn();
jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {}, functions: {}, storage: {} }));
jest.mock('../../../utils/workCompletionEffects', () => ({ runWorkCompletionEffects: jest.fn(async () => ({})) }));
jest.mock('../../../utils/stopData', () => ({ fetchStopDataForServiceStop: jest.fn() }));
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({
  can: (id) => mockPermissions.includes(String(id)),
  requirePermission: (id) => mockPermissions.includes(String(id)),
}));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { success: jest.fn(), error: jest.fn() } }));
jest.mock('../../components/share/ShareItemButton', () => () => null);
jest.mock('../partApprovals/PartApprovalCreateModal', () => () => null);
jest.mock('../marketing/ConnectAgreementModal', () => () => null);
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn(() => mockSendReport) }));
jest.mock('firebase/firestore', () => {
  const ref = (first, ...parts) => [typeof first === 'string' ? first : '', ...parts].filter(Boolean).join('/');
  return {
    doc: (first, ...parts) => parts.length ? ref(first, ...parts) : { path: ref(first, 'new-task'), id: 'new-task' },
    collection: ref, query: (path, ...constraints) => ({ path, constraints }), where: (...args) => args,
    orderBy: jest.fn(), getDoc: jest.fn(), getDocs: jest.fn(), updateDoc: jest.fn(), setDoc: jest.fn(), addDoc: jest.fn(),
    Timestamp: class { static fromDate(value) { return value; } }, serverTimestamp: () => 'server-time', arrayUnion: jest.fn(),
    writeBatch: jest.fn(() => ({ update: mockBatchUpdate, commit: mockCommit })),
  };
});

const snapshot = (id, data) => ({ id, ref: id, exists: () => !!data, data: () => data });
const stop = {
  id: 'visit', internalId: 'VISIT-42', type: 'Job Visit', jobId: 'job', techId: 'alex', tech: 'Alex Rivera',
  operationStatus: 'Not Finished', serviceDate: new Date('2026-10-28T18:00:00Z'), address: {},
};
const Destination = () => {
  const location = useLocation();
  return <pre data-testid="job-destination">{JSON.stringify({ path: location.pathname, state: location.state })}</pre>;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPermissions = ['244', '24'];
  mockRouteFailure = false;
  updateDoc.mockResolvedValue(undefined);
  mockCommit.mockResolvedValue(undefined);
  mockSendReport.mockResolvedValue({ data: {} });
  httpsCallable.mockImplementation(() => mockSendReport);
  writeBatch.mockImplementation(() => ({ update: mockBatchUpdate, commit: mockCommit }));
  runWorkCompletionEffects.mockResolvedValue({});
  fetchStopDataForServiceStop.mockResolvedValue([]);
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(), path.endsWith('/serviceStops/visit') ? stop : null));
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    if (path.endsWith('/activeRoutes') && mockRouteFailure) throw new Error('Route summary unavailable');
    const docs = path.endsWith('/serviceStops/visit/tasks') ? [snapshot('cleanup', { name: 'Clean up', type: 'Basic', status: 'Not Finished', jobTaskId: 'job-task' })]
      : path.endsWith('/companyUsers') ? [
        snapshot('alex-member', { userId: 'alex', firstName: 'Alex', lastName: 'Rivera' }),
        snapshot('blair-member', { userId: 'blair', firstName: 'Blair', lastName: 'Chen' }),
      ] : [];
    return { docs, empty: !docs.length, size: docs.length };
  });
});

const renderStop = (enabledFlags = [], state) => {
  render(
    <MemoryRouter initialEntries={[{ pathname: '/company/serviceStops/detail/visit', state }]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{
        recentlySelectedCompany: 'company',
        user: { uid: 'admin' },
        companyUserAccess: null,
        featureFlagsLoaded: true,
        isFeatureEnabled: (id) => enabledFlags.includes(id),
      }}>
        <Routes>
          <Route path="/company/serviceStops/detail/:serviceStopId" element={<ServiceStopDetails />} />
          <Route path="/company/sales/agreements/:agreementId" element={<h1>Agreement destination</h1>} />
          <Route path="/company/serviceStops" element={<h1>Service Stops</h1>} />
          <Route path="/company/jobs/detail/:jobId/:section" element={<Destination />} />
        </Routes>
      </Context.Provider>
    </MemoryRouter>
  );
};

test.each([false, true])('saved tester strip photo visibility matches flag 18 (%s)', async (enabled) => {
  getDoc.mockImplementation(async (path) => snapshot(
    path.split('/').pop(),
    path.endsWith('/serviceStops/visit') ? { ...stop, type: 'Service Agreement Estimate' } : null
  ));
  fetchStopDataForServiceStop.mockResolvedValue([{
    id: 'pool-data',
    readings: [{ name: 'pH', amount: '7.4' }],
    testerStripScans: [{ id: 'scan', image: { imageURL: 'https://example.test/strip.jpg' } }],
  }]);

  renderStop(enabled ? ['feature_flag_018'] : []);

  const report = await screen.findByRole('heading', { name: 'Service Agreement Survey Report' });
  const survey = within(report.closest('.shadow-sm'));
  expect(survey.getByText('7.4', { exact: false })).toBeInTheDocument();
  if (enabled) {
    expect(survey.getByRole('img', { name: 'Tester strip 1' })).toBeInTheDocument();
  } else {
    expect(survey.queryByText('Tester Strip Photos')).not.toBeInTheDocument();
  }
});

const openStop = async () => {
  renderStop();
  fireEvent.click(await screen.findByRole('button', { name: 'Edit', exact: true }));
  return screen.findByRole('dialog', { name: 'Admin Edit' });
};
const openFinishStop = async () => {
  const admin = await openStop();
  fireEvent.click(within(admin).getByRole('button', { name: 'Finish Service Stop Manually' }));
  return screen.findByRole('dialog', { name: 'Finish Service Stop' });
};

test('a basic task can be saved to the spa while pool and location tasks stay separate', async () => {
  getDoc.mockImplementation(async (path) => snapshot(
    path.split('/').pop(),
    path.endsWith('/serviceStops/visit') ? { ...stop, serviceLocationId: 'site' } : null
  ));
  getDocs.mockImplementation(async (ref) => {
    const path = ref.path || ref;
    if (path.endsWith('/bodiesOfWater')) return { docs: [
      snapshot('pool', { name: 'Main Pool' }), snapshot('spa', { name: 'Spa' }),
    ] };
    if (path.endsWith('/serviceStops/visit/tasks')) return { docs: [
      snapshot('pool-task', { name: 'Skim', bodyOfWaterId: 'pool', type: 'Basic', status: 'Not Finished' }),
      snapshot('gate', { name: 'Lock gate', type: 'Basic', status: 'Not Finished' }),
    ] };
    return { docs: [], empty: true, size: 0 };
  });
  renderStop();

  expect(within(await screen.findByRole('region', { name: 'Main Pool' })).getByText('Skim')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Service Location' })).getByText('Lock gate')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Add Task' }));
  fireEvent.change(screen.getByPlaceholderText('Brush walls'), { target: { value: 'Skim' } });
  fireEvent.change(screen.getByLabelText('Type', { exact: true }), { target: { value: 'Basic' } });
  fireEvent.change(screen.getByLabelText('Body of Water', { exact: true }), { target: { value: 'spa' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save Task' }));

  expect(within(await screen.findByRole('region', { name: 'Spa' })).getByText('Skim')).toBeInTheDocument();
  expect(setDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'companies/company/serviceStops/visit/tasks/new-task' }),
    expect.objectContaining({ name: 'Skim', bodyOfWaterId: 'spa', type: 'Basic' }));
  fireEvent.click(screen.getByRole('button', { name: 'Edit', exact: true }));
  fireEvent.click(within(screen.getByRole('region', { name: 'Spa' })).getByRole('button', { name: 'Mark Finished' }));
  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith('companies/company/serviceStops/visit/tasks/new-task',
    expect.objectContaining({ bodyOfWaterId: 'spa', status: 'Finished' })));
  expect(within(screen.getByRole('region', { name: 'Main Pool' })).getByText('Not Finished')).toBeInTheDocument();
  expect(within(screen.getByRole('region', { name: 'Service Location' })).getByText('Not Finished')).toBeInTheDocument();
});

test('places the Back link above the title and returns to Service Stops', async () => {
  renderStop();
  const title = await screen.findByRole('heading', { level: 1, name: 'Service Stop Details' });
  const back = within(title.closest('.workspace-header-identity')).getByRole('link', { name: 'Back to Service Stops' });

  expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(back);
  expect(await screen.findByRole('heading', { level: 1, name: 'Service Stops' })).toBeInTheDocument();
});

test('the unfinished list can open the existing admin controls and retain its sort and page on return', async () => {
  renderStop([], {
    editServiceStop: true,
    serviceStopsReturn: { pathname: '/company/serviceStops/unfinished', search: '?sort=type&page=2' },
  });

  const dialog = await screen.findByRole('dialog', { name: 'Admin Edit' });
  expect(within(dialog).getByRole('button', { name: 'Finish Service Stop Manually' })).toBeEnabled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close admin edit' }));
  expect(screen.getByRole('link', { name: 'Back to Unfinished Stops' })).toHaveAttribute('href', '/company/serviceStops/unfinished?sort=type&page=2');
});

test('Admin Edit searches technician names and saves the user ID rather than the membership ID', async () => {
  const dialog = await openStop();
  const input = within(dialog).getByRole('combobox', { name: 'Technician' });
  fireEvent.change(input, { target: { value: 'Blair' } });
  fireEvent.click(await screen.findByText('Blair Chen'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
  await waitFor(() => expect(mockBatchUpdate).toHaveBeenCalledWith('companies/company/serviceStops/visit', expect.objectContaining({ techId: 'blair', tech: 'Blair Chen' })));
  expect(writeBatch).toHaveBeenCalled();
});

test('Keep job open finishes the selected stop tasks without deriving job completion', async () => {
  const dialog = await openFinishStop();
  expect(within(dialog).getByRole('radio', { name: /^Keep job open/ })).toBeChecked();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Stop', exact: true }));
  await waitFor(() => expect(updateDoc).toHaveBeenCalledWith('companies/company/serviceStops/visit', expect.objectContaining({ operationStatus: 'Finished', completedByUserId: 'admin' })));
  expect(runWorkCompletionEffects).toHaveBeenCalledWith(expect.objectContaining({ syncJobStatus: false }));
  expect(screen.queryByTestId('job-destination')).not.toBeInTheDocument();
  expect(updateDoc).not.toHaveBeenCalledWith('companies/company/workOrders/job', expect.objectContaining({ operationStatus: 'Finished' }));
});

test.each([
  ['Finish linked job', 'Finish Stop and Review Job', 'openFinishJobConfirm'],
  ['Schedule next stop', 'Finish Stop and Schedule Next', 'openScheduleServiceStop'],
])('%s routes completed work to the correct job dialog', async (label, button, stateKey) => {
  const dialog = await openFinishStop();
  fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(`^${label}`) }));
  fireEvent.click(within(dialog).getByRole('button', { name: button }));
  const destination = await screen.findByTestId('job-destination');
  expect(JSON.parse(destination.textContent)).toEqual({ path: '/company/jobs/detail/job/actual', state: { [stateKey]: true, fromServiceStopId: 'visit' } });
  expect(httpsCallable).toHaveBeenCalledWith({}, 'sendServiceReportOnFinish');
});

test('route summary failure does not strand a finished stop before its linked-job handoff', async () => {
  mockRouteFailure = true;
  const dialog = await openFinishStop();
  fireEvent.click(within(dialog).getByRole('radio', { name: /^Finish linked job/ }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Stop and Review Job' }));
  expect(await screen.findByTestId('job-destination')).toHaveTextContent('openFinishJobConfirm');
});

test('stop editors without job edit permission only see the keep-open option', async () => {
  mockPermissions = ['244'];
  const dialog = await openFinishStop();
  expect(within(dialog).queryByRole('radio', { name: /^Finish linked job/ })).not.toBeInTheDocument();
  expect(within(dialog).queryByRole('radio', { name: /^Schedule next stop/ })).not.toBeInTheDocument();
});

test.each([
  [{ code: 'permission-denied', message: 'Missing or insufficient permissions.' }, 'Firebase Firestore permission denied'],
  [{ code: 'functions/permission-denied', message: 'Your role cannot finish this stop.', details: { permissionSource: 'drip-drop' } }, 'Drip Drop permission denied'],
])('Finish displays the denying layer and keeps the stop open', async (error, label) => {
  const dialog = await openFinishStop();
  runWorkCompletionEffects.mockRejectedValueOnce(error);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Finish Stop', exact: true }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(label)));
  expect(screen.queryByTestId('job-destination')).not.toBeInTheDocument();
  expect(updateDoc).not.toHaveBeenCalledWith('companies/company/serviceStops/visit', expect.objectContaining({ operationStatus: 'Finished' }));
});

test('shows the saved paper survey details by body of water on the service agreement estimate', async () => {
  const survey = {
    routeStop: 'Route 12',
    photoChecklist: { 'Street View': 'Taken', 'Booster Pump': 'N/A' },
    waters: {
      pool: { name: 'Main Pool', tested: 'Yes', readings: { freeChlorine: { reading: '0' } }, condition: '4 – Good' },
      spa: { name: 'Hot Spa', recommendDraining: 'Yes', drainReason: 'Visible staining', readings: { salt: { applicability: 'N/A' } } },
    },
    equipment: { pump: { name: 'Booster Pump', alreadyRecorded: true, audit: { recommendReplacement: 'Yes' } } },
    findings: [{ id: 'finding', title: 'Replace booster pump', estimatedAmountCents: 12500 }],
    followUp: { owner: 'Office team', customerConversation: 'Call after the site manager returns.' },
  };
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(),
    path.endsWith('/serviceStops/visit')
      ? { ...stop, jobId: '', type: 'Service Agreement Estimate', fieldSurvey: survey }
      : null
  ));
  renderStop();
  expect(await screen.findByRole('heading', { name: 'Service Agreement Survey Report' })).toBeInTheDocument();
  expect(screen.getByText('Route 12')).toBeInTheDocument();
  expect(screen.getByText('Street View')).toBeInTheDocument();
  expect(within(screen.getByRole('heading', { name: 'Main Pool' }).closest('section')).getByText('0')).toBeInTheDocument();
  const spa = within(screen.getByRole('heading', { name: 'Hot Spa' }).closest('section'));
  expect(spa.getByText('Visible staining')).toBeInTheDocument();
  expect(spa.queryByText('Salt (ppm)')).not.toBeInTheDocument();
  expect(screen.getByText('N/A')).toBeInTheDocument();
  expect(screen.getByText('$125.00')).toBeInTheDocument();
  expect(screen.getByText('Call after the site manager returns.')).toBeInTheDocument();
});

test('opens the linked service agreement from the service stop header', async () => {
  mockPermissions = ['430'];
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(),
    path.endsWith('/serviceStops/visit')
      ? { ...stop, jobId: '', customerId: 'customer', type: 'Service Agreement Estimate', serviceAgreementId: 'agreement' }
      : path === 'salesAgreements/agreement'
        ? { companyId: 'company', customerId: 'customer', title: 'Weekly Pool Care', status: 'draft' }
        : null
  ));
  renderStop(['feature_flag_004']);
  const openAgreement = await screen.findByRole('link', { name: 'Open Service Agreement' });
  expect(openAgreement).toHaveAttribute('href', '/company/sales/agreements/agreement');
  expect(screen.getByRole('link', { name: 'Connected: Weekly Pool Care' })).toBeInTheDocument();
  fireEvent.click(openAgreement);
  expect(await screen.findByRole('heading', { name: 'Agreement destination' })).toBeInTheDocument();
});

test('finds older agreement-side survey links on load and skips unrelated agreements', async () => {
  mockPermissions = ['430', '432'];
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(),
    path.endsWith('/serviceStops/visit')
      ? { ...stop, jobId: '', customerId: 'customer', type: 'Service Agreement Estimate', salesAgreementId: 'deleted' }
      : null
  ));
  const original = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (reference) => {
    if (reference.path !== 'salesAgreements') return original(reference);
    expect(reference.constraints).toEqual([['companyId', '==', 'company'], ['customerId', '==', 'customer']]);
    return { docs: [
      snapshot('other', { companyId: 'company', customerId: 'customer', sourceType: 'lead', sourceId: 'visit' }),
      snapshot('other-company', { companyId: 'other', customerId: 'customer', inspectionServiceStopId: 'visit' }),
      snapshot('old', { companyId: 'company', customerId: 'customer', estimateServiceStopId: 'visit', status: 'superseded', updatedAt: new Date('2026-11-12') }),
      snapshot('current', { companyId: 'company', customerId: 'customer', inspectionServiceStopId: 'visit', status: 'sent', updatedAt: new Date('2026-11-10') }),
    ] };
  });
  renderStop(['feature_flag_004']);
  expect(await screen.findByRole('link', { name: 'Open Service Agreement' })).toHaveAttribute('href', '/company/sales/agreements/current');
  expect(screen.queryByRole('link', { name: 'Create Service Agreement' })).not.toBeInTheDocument();
});

test('only looks up an agreement when the user can open the agreement detail', async () => {
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(),
    path.endsWith('/serviceStops/visit')
      ? { ...stop, jobId: '', customerId: 'customer', type: 'Service Agreement Estimate', agreementId: 'agreement' }
      : null
  ));
  renderStop(['feature_flag_004']);
  await screen.findByRole('heading', { name: 'Service Agreement Survey Report' });
  expect(screen.queryByRole('link', { name: 'Open Service Agreement' })).not.toBeInTheDocument();
  expect(getDoc).not.toHaveBeenCalledWith('salesAgreements/agreement');
  expect(getDocs).not.toHaveBeenCalledWith(expect.objectContaining({ path: 'salesAgreements' }));
});
