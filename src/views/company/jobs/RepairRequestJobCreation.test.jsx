import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { getDoc, getDocs, writeBatch } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import { createJobAtomically } from '../../../utils/createJobAtomically';
import { appAlert } from '../../../utils/appDialog';
import CreateNewJob from './CreateNewJob';
import BasicWorkOrderCreate from './BasicWorkOrderCreate';
import CreateJobFlowLauncher from './CreateJobFlowLauncher';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../utils/productCatalog', () => ({ loadJobProductCatalog: async () => ({ items: [], products: [], categories: [], vendorItems: [] }) }));
jest.mock('../../../utils/createJobAtomically', () => ({ createJobAtomically: jest.fn() }));
jest.mock('../../../utils/appDialog', () => ({ appAlert: jest.fn(), appConfirm: jest.fn(async () => true) }));
let mockPermissions = null;
let mockTemplateFlags = {};
jest.mock('../../../hooks/useCompanyPermissions', () => () => ({ can: (id) => mockPermissions === null || mockPermissions.includes(id), requirePermission: () => true, permissionsReady: true }));
jest.mock('react-hot-toast', () => ({ success: jest.fn(), error: jest.fn() }));
jest.mock('../../components/equipment/EquipmentCatalogPicker', () => () => null);
jest.mock('firebase/firestore', () => ({
  collection: (_, ...parts) => parts.join('/'), doc: (_, ...parts) => parts.join('/'),
  query: (ref) => ref, where: jest.fn(), orderBy: jest.fn(), arrayUnion: (...items) => items,
  serverTimestamp: () => 'server-time', Timestamp: { fromDate: (date) => date, now: () => new Date() },
  getDoc: jest.fn(), getDocs: jest.fn(), updateDoc: jest.fn(), writeBatch: jest.fn(),
}));

const snapshot = (id, data) => ({ id, exists: () => true, data: () => data });
const template = { id: 'template-1', name: 'Pump repair', description: 'Template scope', defaultIssuePriorityLevel: 4 };
let writes;
let companyUsers;
beforeEach(() => {
  jest.clearAllMocks();
  writes = new Map();
  mockPermissions = null;
  mockTemplateFlags = {};
  companyUsers = [snapshot('admin-1', { userId: 'user-1', userName: 'Alex', roleName: 'Admin', status: 'Active' })];
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(), path.endsWith('/location-1') ? { customerId: 'customer-1', address: { streetAddress: '123 Pool Street' } } : {}));
  getDocs.mockImplementation(async (path) => ({ docs: path.endsWith('/companyUsers')
    ? companyUsers
    : path.endsWith('/customers') ? [snapshot('customer-1', { firstName: 'Taylor', lastName: 'Customer' })]
    : path.endsWith('/serviceLocations') ? [snapshot('location-1', { customerId: 'customer-1', address: { streetAddress: '123 Pool Street' } })]
    : path.endsWith('/jobTemplates') ? [snapshot(template.id, { ...template, isActive: true, technicianCanAdd: true, ...mockTemplateFlags })]
    : [] }));
  createJobAtomically.mockImplementation(async (_, __, build) => {
    await build({
      get: getDoc, set: async (ref, data) => writes.set(ref, data),
      update: async (ref, data) => writes.set(ref, { ...writes.get(ref), ...data }),
    });
    return { existing: false };
  });
});

const openJob = async (request, startingTemplate) => {
  render(<MemoryRouter initialEntries={[{ pathname: '/company/jobs/create', state: { repairRequest: request, startingTemplate } }]}>
    <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'user-1', displayName: 'Alex' } }}>
      <CreateNewJob />
    </Context.Provider>
  </MemoryRouter>);
  return screen.findByRole('combobox', { name: 'Issue Priority' });
};

test.each([undefined, template])('request priority carries into the job and starter plan with template %s', async (startingTemplate) => {
  const photo = { id: 'photo-1', imageURL: 'https://example.test/pump.jpg', description: 'Pump seal' };
  const priority = await openJob({ id: 'request-1', customerId: 'customer-1', locationId: 'location-1', description: 'Pump leaking', issuePriorityLevel: 1, photoUrls: [photo] }, startingTemplate);
  if (startingTemplate) {
    await waitFor(() => expect(getDocs).toHaveBeenCalledWith('companies/company-1/jobTemplates/template-1/laborLineItems'));
    await act(async () => {});
  }
  expect(priority).toHaveValue('1');
  const button = screen.getAllByRole('button', { name: 'Create Job' })[0];
  await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
  await act(async () => fireEvent.click(button));
  await waitFor(() => expect(createJobAtomically).toHaveBeenCalled());
  await waitFor(() => expect([...writes.keys()].some((key) => /\/workOrders\/[^/]+$/.test(key))).toBe(true));
  const job = [...writes.entries()].find(([key]) => /\/workOrders\/[^/]+$/.test(key))[1];
  const plan = [...writes.entries()].find(([key]) => /\/plans\/[^/]+$/.test(key))[1];
  expect(job).toEqual(expect.objectContaining({ issuePriorityLevel: 1, issuePriorityLabel: 'Critical', priorityLevel: 1, repairRequestId: 'request-1' }));
  expect(job.repairRequestPhotos).toEqual([photo]);
  expect(plan).toEqual(expect.objectContaining({ issuePriorityLevel: 1, issuePriorityLabel: 'Critical' }));
  expect(appAlert).not.toHaveBeenCalled();
});

test('request priority can be adjusted before creating a job', async () => {
  const priority = await openJob({ id: 'request-1', issuePriorityLevel: 3 });
  expect(priority).toHaveValue('3');
  fireEvent.change(priority, { target: { value: '4' } });
  expect(priority).toHaveValue('4');
});

const customerJobForm = (userId, defaultJobAdminId, context = {}) => (
  <MemoryRouter initialEntries={['/company/jobs/createNew/customer-1/location-1']}>
    <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: userId }, defaultJobAdminId, ...context }}>
      <Routes>
        <Route path="/company/jobs/createNew/:customerId/:locationId" element={<CreateNewJob />} />
      </Routes>
    </Context.Provider>
  </MemoryRouter>
);

const addJobAdmins = () => companyUsers.push(
  snapshot('creator-record', { userId: 'creator', userName: 'Zara', roleName: 'Admin', status: 'Active' }),
  snapshot('dispatch-record', { id: 'dispatch-profile', userId: 'dispatcher', userName: 'Morgan', roleName: 'Dispatcher', status: 'Active' }),
  snapshot('inactive-record', { userId: 'inactive', userName: 'Inactive Admin', roleName: 'Admin', status: 'Inactive' }),
  snapshot('tech-record', { userId: 'tech', userName: 'Riley', roleName: 'Technician', status: 'Active' }),
);

test.each([
  ['the signed-in admin', 'creator', 'dispatcher', 'Zara — Admin', 'creator'],
  ['the configured admin by account ID', 'tech', 'dispatcher', 'Morgan — Dispatcher', 'dispatcher'],
  ['the configured admin by membership ID', 'tech', 'dispatch-record', 'Morgan — Dispatcher', 'dispatcher'],
])('the customer Create Job page defaults to %s and saves that assignment', async (_scenario, userId, defaultId, option, adminId) => {
  addJobAdmins();
  render(customerJobForm(userId, defaultId));
  const admin = await screen.findByRole('combobox', { name: 'Admin' });
  fireEvent.keyDown(admin, { key: 'ArrowDown' });
  expect(await screen.findByRole('option', { name: option, selected: true })).toBeInTheDocument();
  fireEvent.keyDown(admin, { key: 'Escape' });

  const button = screen.getAllByRole('button', { name: 'Create Job' })[0];
  await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
  fireEvent.click(button);
  await waitFor(() => expect([...writes.entries()]).toContainEqual([
    expect.stringMatching(/\/workOrders\/[^/]+$/),
    expect.objectContaining({ adminId }),
  ]));
});

test('an unavailable default leaves Admin blank and later settings preserve a manual selection', async () => {
  addJobAdmins();
  const { rerender } = render(customerJobForm('tech', 'inactive'));
  const admin = await screen.findByRole('combobox', { name: 'Admin' });
  expect(screen.getByText('Select Admin')).toBeInTheDocument();

  fireEvent.keyDown(admin, { key: 'ArrowDown' });
  expect(screen.queryByRole('option', { name: /Inactive Admin/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('option', { name: 'Zara — Admin' }));
  rerender(customerJobForm('tech', 'dispatcher'));
  fireEvent.keyDown(admin, { key: 'ArrowDown' });
  expect(screen.getByRole('option', { name: 'Zara — Admin', selected: true })).toBeInTheDocument();
});

test('From Template requires an explicit choice and blocks creation after clearing it', async () => {
  render(<MemoryRouter initialEntries={['/company/jobs']}>
    <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'user-1', displayName: 'Alex' } }}>
      <Routes>
        <Route path="/company/jobs" element={<CreateJobFlowLauncher customerId="customer-1" serviceLocationId="location-1" />} />
        <Route path="/company/jobs/createNew/:customerId/:locationId" element={<CreateNewJob />} />
      </Routes>
    </Context.Provider>
  </MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Create Job' }));
  fireEvent.click(screen.getByRole('button', { name: /^From Template/ }));
  const option = await screen.findByRole('button', { name: /^Pump repair/ });
  expect(screen.getByRole('heading', { name: 'Choose Template' })).toBeInTheDocument();
  expect(getDocs).not.toHaveBeenCalledWith('companies/company-1/jobTemplates/template-1/tasks');
  expect(createJobAtomically).not.toHaveBeenCalled();

  fireEvent.click(option);
  fireEvent.click(await screen.findByRole('button', { name: /^Template/ }));
  await screen.findByText('Template Applied: Pump repair');
  const create = screen.getAllByRole('button', { name: 'Create Job' })[0];
  await waitFor(() => expect(create).toHaveAttribute('aria-disabled', 'false'));

  const picker = screen.getByRole('combobox', { name: 'Job Template' });
  fireEvent.keyDown(picker, { key: 'Backspace' });
  expect(screen.getByText('No template selected.')).toBeInTheDocument();
  expect(create).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(create);
  expect(screen.getByRole('heading', { name: 'Missing Job Information' })).toBeInTheDocument();
  expect(createJobAtomically).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('option', { name: 'Pump repair' }));
  await waitFor(() => expect(create).toHaveAttribute('aria-disabled', 'false'));
  fireEvent.click(create);
  await waitFor(() => expect([...writes.entries()]).toContainEqual([
    expect.stringMatching(/\/workOrders\/[^/]+$/),
    expect.objectContaining({ sourceTemplateId: template.id }),
  ]));
});

function NewJobRoute() {
  const { pathname, state } = useLocation();
  return <><h1>Job from {state.startingTemplate.name}</h1><p>{pathname}</p></>;
}

async function openTemplateChooser() {
  render(<MemoryRouter initialEntries={['/company/jobs']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'user-1' } }}>
      <Routes>
        <Route path="/company/jobs" element={<CreateJobFlowLauncher customerId="customer-1" serviceLocationId="location-1" />} />
        <Route path="/company/jobs/createNew/:customerId/:locationId" element={<NewJobRoute />} />
      </Routes>
    </Context.Provider>
  </MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'Create Job' }));
  fireEvent.click(screen.getByRole('button', { name: /^From Template/ }));
  const chooser = within(await screen.findByRole('dialog', { name: 'Choose Template' }));
  await chooser.findByRole('button', { name: /^Pump repair/ });
  return chooser;
}

test('the chooser opens the template editor, restores the search on cancel, and starts the job after saving', async () => {
  const batch = { set: jest.fn(), commit: jest.fn().mockResolvedValue(undefined) };
  writeBatch.mockReturnValue(batch);
  const chooser = await openTemplateChooser();
  fireEvent.change(chooser.getByRole('textbox'), { target: { value: 'Pump' } });
  fireEvent.click(chooser.getByRole('button', { name: 'New Template' }));
  const editor = within(await screen.findByRole('dialog', { name: 'New Job Template' }));
  fireEvent.click(editor.getByRole('button', { name: 'Cancel' }));

  const reopened = within(await screen.findByRole('dialog', { name: 'Choose Template' }));
  expect(reopened.getByRole('textbox')).toHaveValue('Pump');
  fireEvent.click(reopened.getByRole('button', { name: 'New Template' }));
  const newTemplate = within(await screen.findByRole('dialog', { name: 'New Job Template' }));
  fireEvent.change(newTemplate.getByLabelText('Template name'), { target: { value: 'New filter template' } });
  fireEvent.click(newTemplate.getByRole('button', { name: 'Create Template' }));

  expect(await screen.findByRole('heading', { name: 'Job from New filter template' })).toBeInTheDocument();
  expect(screen.getByText('/company/jobs/createNew/customer-1/location-1')).toBeInTheDocument();
  expect(batch.set).toHaveBeenCalledWith(expect.stringMatching(/^companies\/company-1\/jobTemplates\/comp_job_template_/), expect.objectContaining({ name: 'New filter template' }));
  expect(batch.commit).toHaveBeenCalledTimes(1);
  expect(createJobAtomically).not.toHaveBeenCalled();
});

test('job creators without template management can still choose templates', async () => {
  mockPermissions = ['22'];
  const chooser = await openTemplateChooser();
  expect(chooser.queryByRole('button', { name: 'New Template' })).not.toBeInTheDocument();
  fireEvent.click(chooser.getByRole('button', { name: /^Pump repair/ }));
  expect(await screen.findByRole('heading', { name: 'Job from Pump repair' })).toBeInTheDocument();
});

test.each(['custom', 'template'])('basic %s jobs inherit the request priority in the job and plan', async (mode) => {
  render(<MemoryRouter initialEntries={[{ pathname: '/company/jobs/basic-create', search: mode === 'template' ? '?templateId=template-1' : '', state: {
    repairRequest: { id: 'request-1', customerId: 'customer-1', locationId: 'location-1', issuePriorityLevel: 3, description: 'Maintain pump' },
  } }]}>
    <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'user-1', displayName: 'Alex' } }}>
      <BasicWorkOrderCreate />
    </Context.Provider>
  </MemoryRouter>);
  if (mode === 'custom') fireEvent.click(await screen.findByRole('button', { name: /^Custom/ }));
  const button = await screen.findByRole('button', { name: 'Create and Schedule' });
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => fireEvent.click(button));
  await waitFor(() => expect(createJobAtomically).toHaveBeenCalled());
  await waitFor(() => expect([...writes.keys()].some((key) => /\/workOrders\/[^/]+$/.test(key))).toBe(true));
  const job = [...writes.entries()].find(([key]) => /\/workOrders\/[^/]+$/.test(key))[1];
  const plan = [...writes.entries()].find(([key]) => /\/plans\/[^/]+$/.test(key))[1];
  expect(job).toEqual(expect.objectContaining({ issuePriorityLevel: 3, issuePriorityLabel: 'Preventive', repairRequestId: 'request-1' }));
  expect(plan).toEqual(expect.objectContaining({ issuePriorityLevel: 3, issuePriorityLabel: 'Preventive' }));
  expect(appAlert).not.toHaveBeenCalled();
});

const openScheduled = async () => {
  render(<MemoryRouter initialEntries={['/company/jobs/basic-create?templateId=template-1&customerId=customer-1&locationId=location-1']}>
    <Context.Provider value={{ recentlySelectedCompany: 'company-1', user: { uid: 'user-1', displayName: 'Alex' } }}><BasicWorkOrderCreate /></Context.Provider>
  </MemoryRouter>);
  return screen.findByRole('button', { name: 'Create and Schedule' });
};
test('an active office template can be created and scheduled by a full creator', async () => {
  mockTemplateFlags = { technicianCanAdd: false };
  const button = await openScheduled();
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => fireEvent.click(button));
  await waitFor(() => expect([...writes.keys()].some((key) => /\/workOrders\/[^/]+$/.test(key))).toBe(true));
  const job = [...writes.entries()].find(([key]) => /\/workOrders\/[^/]+$/.test(key))[1];
  expect(job.sourceTemplateId).toBe('template-1');
  expect(appAlert).not.toHaveBeenCalled();
});
test.each([3500, 0])('scheduling the first template visit copies its approved %i cents and leaves the next visit planned', async (amount) => {
  const previousGetDocs = getDocs.getMockImplementation();
  getDocs.mockImplementation(async (path) => {
    if (path.endsWith('/jobTemplates/template-1/plannedServiceStops')) return { docs: [
      snapshot('first', { id: 'legacy-install-id', name: 'Install', payrollMode: 'custom', manualPayOverrideCents: amount, manualPayOverrideNotes: 'Approved visit amount', billingLaborPriceCents: 12500 }),
      snapshot('second', { name: 'Follow-up', payrollMode: 'automatic' }),
    ] };
    if (path.endsWith('/jobTemplates/template-1/laborLineItems')) return { docs: [
      snapshot('service', { name: 'Install service', quantity: 1, totalPriceCents: 12500, plannedServiceStopTemplateIds: ['legacy-install-id'] }),
    ] };
    return previousGetDocs(path);
  });
  const button = await openScheduled();
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.getByText('First visit fixed pay').parentElement).toHaveTextContent(amount === 0 ? '$0.00' : '$35.00');
  await act(async () => fireEvent.click(button));
  const scheduled = [...writes.entries()].filter(([key]) => /\/serviceStops\/[^/]+$/.test(key));
  const planned = [...writes.entries()].filter(([key]) => /\/plannedServiceStops\/[^/]+$/.test(key));
  expect(scheduled).toHaveLength(1);
  expect(planned).toHaveLength(2);
  expect(scheduled[0][1]).toMatchObject({
    plannedServiceStopId: planned[0][1].id,
    payrollMode: 'custom',
    manualPayOverrideCents: amount,
    manualPayOverrideNotes: 'Approved visit amount',
  });
  expect(planned[0][1]).toMatchObject({ sourceTemplatePlannedStopId: 'first', billingLaborPriceCents: 12500, scheduledServiceStopId: scheduled[0][1].id });
  expect(planned[1][1]).toMatchObject({ sourceTemplatePlannedStopId: 'second' });
  expect(planned[1][1].serviceStopId).toBeUndefined();
  const customerLines = [...writes.entries()].filter(([key]) => /\/laborLineItems\/[^/]+$/.test(key));
  expect(customerLines).toHaveLength(1);
  expect(customerLines[0][1]).toMatchObject({ totalPriceCents: 12500, plannedServiceStopIds: [planned[0][1].id] });
});
test('a limited technician cannot select an office-only template through the same URL', async () => {
  mockTemplateFlags = { technicianCanAdd: false };
  mockPermissions = ['23'];
  const button = await openScheduled();
  await act(async () => {});
  expect(button).toBeDisabled();
  expect(createJobAtomically).not.toHaveBeenCalled();
  expect(getDocs).not.toHaveBeenCalledWith('companies/company-1/jobTemplates/template-1/tasks');
});
test('full creation does not revive an inactive template from navigation state', async () => {
  mockTemplateFlags = { isActive: false };
  await openJob({ id: 'request', customerId: 'customer-1', locationId: 'location-1' }, template);
  await waitFor(() => expect(appAlert).toHaveBeenCalledWith(expect.stringContaining('inactive')));
  expect(getDocs).not.toHaveBeenCalledWith('companies/company-1/jobTemplates/template-1/tasks');
});
test('a template deactivated before commit cannot leave a partially created job', async () => {
  const button = await openScheduled();
  await waitFor(() => expect(button).toBeEnabled());
  getDoc.mockImplementation(async (path) => snapshot(path.split('/').pop(), { isActive: false }));
  await act(async () => fireEvent.click(button));
  await waitFor(() => expect(createJobAtomically).toHaveBeenCalled());
  expect(writes.size).toBe(0);
});
