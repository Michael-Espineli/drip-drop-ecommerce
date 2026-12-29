import React, { useContext } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthContext, Context } from './AuthContext';
const mockUser={uid:'tech',email:'tech@example.test',emailVerified:true,getIdTokenResult:async()=>({claims:{}})};
const mockAuth={currentUser:mockUser};
let mockAuthCallback;
const mockListeners=new Map();
const mockProfile={id:'tech',accountType:'Company',recentlySelectedCompany:'company',firstName:'Test',lastName:'Worker'};
const snapshot=(id,data)=>({id,exists:()=>data!==null,data:()=>data});
jest.mock('../utils/config',()=>({db:{}}));
jest.mock('firebase/auth',()=>({getAuth:()=>mockAuth,onAuthStateChanged:(_auth,callback)=>{mockAuthCallback=callback;return ()=>{};}}));
jest.mock('firebase/firestore',()=>({
  doc:(_db,...parts)=>({path:parts.join('/')}),collection:(_db,...parts)=>({path:parts.join('/')}),query:ref=>ref,where:()=>({}),
  getDoc:async ref=>({id:'tech',exists:()=>true,data:()=>ref.path==='users/tech'?mockProfile:{ownerId:'owner',name:'Company'}}),
  getDocs:async()=>({empty:true,docs:[]}),
  onSnapshot:(ref,...args)=>{const [next,error]=typeof args[0]==='function'?args:args.slice(1);const listener={next,error};mockListeners.set(ref.path,listener);return ()=>{if(mockListeners.get(ref.path)===listener)mockListeners.delete(ref.path);};},
}));
function Probe(){const value=useContext(Context);return <div>
  <span data-testid="access">{String(value.hasCompanyPermission('10'))}</span>
  <span data-testid="billing-access">{String(value.hasCompanyPermission('400'))}</span>
  <span data-testid="todo-access">{String(value.hasCompanyPermission('312'))}</span>
  <span data-testid="personal-dashboard">{String(value.hasCompanyPermission('2'))}</span>
  <span data-testid="manager-dashboard">{String(value.hasCompanyPermission('934'))}</span>
  <span data-testid="account">{value.accountType||'none'}</span>
  <span data-testid="ready">{String(value.companyRoleLoaded)}</span>
  <span data-testid="default-job-admin">{value.defaultJobAdminId}</span>
  <span data-testid="sales-enabled">{String(value.isFeatureEnabled('feature_flag_004'))}</span>
  <span data-testid="pnl-enabled">{String(value.isFeatureEnabled('feature_flag_016'))}</span>
  <span data-testid="tester-strips-enabled">{String(value.isFeatureEnabled('feature_flag_018'))}</span>
  <span data-testid="accounting-enabled">{String(value.isFeatureEnabled('feature_flag_019'))}</span>
  <span data-testid="performance-upload-enabled">{String(value.isFeatureEnabled('feature_flag_021'))}</span>
  <span data-testid="chemical-dispensers-enabled">{String(value.isFeatureEnabled('feature_flag_022'))}</span>
  <span data-testid="employee-payroll-enabled">{String(value.isFeatureEnabled('feature_flag_023'))}</span>
</div>;}
const emit=async(path,data)=>{await act(async()=>{await mockListeners.get(path).next(snapshot(path.split('/').pop(),data));});};

test('exposes the saved company job admin and clears it when the setting is removed', async () => {
  render(<AuthContext><Probe /></AuthContext>);
  await act(async () => { await mockAuthCallback(mockUser); });
  await emit('companies/company', { ownerId: 'owner', defaultAdminId: 'office-1' });
  expect(screen.getByTestId('default-job-admin')).toHaveTextContent('office-1');
  await emit('companies/company', { ownerId: 'owner' });
  expect(screen.getByTestId('default-job-admin')).toBeEmptyDOMElement();
});

test('the selected company never inherits the previous company owner during a switch', async () => {
  const values = [];
  function WatchOwner() {
    const { recentlySelectedCompany, companyOwnerId, setRecentlySelectedCompany } = useContext(Context);
    React.useLayoutEffect(() => {
      values.push([recentlySelectedCompany, companyOwnerId]);
    }, [recentlySelectedCompany, companyOwnerId]);
    return <button onClick={() => setRecentlySelectedCompany('other')}>Select other company</button>;
  }

  render(<AuthContext><WatchOwner /></AuthContext>);
  await act(async () => { await mockAuthCallback(mockUser); });
  await emit('companies/company', { ownerId: mockUser.uid });
  expect(values.at(-1)).toEqual(['company', mockUser.uid]);

  fireEvent.click(screen.getByRole('button', { name: 'Select other company' }));
  await emit('companies/other', { ownerId: 'other-owner' });
  expect(values).not.toContainEqual(['other', mockUser.uid]);
  expect(values.at(-1)).toEqual(['other', 'other-owner']);
});

test('Personal follows active membership and Manager follows its explicit grant', async () => {
  render(<AuthContext><Probe /></AuthContext>);
  await act(async () => { await mockAuthCallback(mockUser); });
  await emit('companies/company', { ownerId: 'owner' });
  await emit('users/tech/userAccess/company', { roleId: 'manager', roleName: 'Manager', status: 'Active' });
  await emit('companies/company/roles/manager', { name: 'Manager', permissionIdList: [], workspacePermissionsConfigured: true });
  expect(screen.getByTestId('personal-dashboard')).toHaveTextContent('true');
  expect(screen.getByTestId('manager-dashboard')).toHaveTextContent('false');

  await emit('companies/company/roles/manager', { name: 'Manager', permissionIdList: ['934'], workspacePermissionsConfigured: true });
  expect(screen.getByTestId('manager-dashboard')).toHaveTextContent('true');
  await emit('companies/company/roles/manager', null);
  expect(screen.getByTestId('personal-dashboard')).toHaveTextContent('true');
  expect(screen.getByTestId('manager-dashboard')).toHaveTextContent('false');
  await emit('users/tech/userAccess/company', { roleId: 'manager', roleName: 'Manager', revoked: true });
  expect(screen.getByTestId('personal-dashboard')).toHaveTextContent('false');
});

test('role changes apply live and revoked access clears authority, including late role callbacks',async()=>{
  render(<AuthContext><Probe/></AuthContext>);
  await act(async()=>{await mockAuthCallback(mockUser);});
  await waitFor(()=>expect(mockListeners.has('users/tech/userAccess/company')).toBe(true));
  await emit('companies/company',{ownerId:'owner',name:'Company'});
  await emit('users/tech/userAccess/company',{roleId:'viewer',roleName:'Viewer',status:'Active'});
  await waitFor(()=>expect(mockListeners.has('companies/company/roles/viewer')).toBe(true));
  const oldRole=mockListeners.get('companies/company/roles/viewer');
  await emit('companies/company/roles/viewer',{name:'Viewer',permissionIdList:[]});expect(screen.getByTestId('access')).toHaveTextContent('false');
  await emit('companies/company/roles/viewer',{name:'Viewer',permissionIdList:['10']});expect(screen.getByTestId('access')).toHaveTextContent('true');
  await emit('companies/company/roles/viewer', { name: 'Viewer', permissionIdList: ['10', '400'] });
  expect(screen.getByTestId('billing-access')).toHaveTextContent('true');
  await emit('companies/company/roles/viewer', { name: 'Viewer', permissionIdList: ['10'] });
  expect(screen.getByTestId('billing-access')).toHaveTextContent('false');
  expect(screen.getByTestId('todo-access')).toHaveTextContent('true');
  await emit('companies/company/roles/viewer', { name: 'Viewer', permissionIdList: ['10'], workspacePermissionsConfigured: true });
  expect(screen.getByTestId('todo-access')).toHaveTextContent('false');
  expect(screen.getByTestId('access')).toHaveTextContent('true');
  await emit('users/tech/userAccess/company',{roleId:'viewer',roleName:'Viewer',active:false});expect(screen.getByTestId('access')).toHaveTextContent('false');
  await act(async()=>oldRole.next(snapshot('viewer',{name:'Manager',permissionIdList:['10']})));
  expect(screen.getByTestId('access')).toHaveTextContent('false');
  await emit('users/tech',{...mockProfile,accountType:'Admin'});expect(screen.getByTestId('account')).toHaveTextContent('none');
});

test('a missing flag 16 stays off when the offline fallback enables legacy features', async () => {
  window.localStorage.removeItem('dripdrop.featureFlags.v1');
  render(<AuthContext><Probe /></AuthContext>);
  await act(async () => { await mockAuthCallback(mockUser); });
  await act(async () => {
    mockListeners.get('featureFlags').next({ docs: [], metadata: { fromCache: true } });
  });
  expect(screen.getByTestId('sales-enabled')).toHaveTextContent('true');
  expect(screen.getByTestId('pnl-enabled')).toHaveTextContent('false');
  await act(async () => {
    mockListeners.get('featureFlags').next({ docs: [snapshot('feature_flag_016', { enabled: true })] });
  });
  expect(screen.getByTestId('pnl-enabled')).toHaveTextContent('true');
  window.localStorage.removeItem('dripdrop.featureFlags.v1');
});

test.each([
  ['tester-strips-enabled', 'feature_flag_018'],
  ['accounting-enabled', 'feature_flag_019'],
  ['performance-upload-enabled', 'feature_flag_021'],
  ['chemical-dispensers-enabled', 'feature_flag_022'],
  ['employee-payroll-enabled', 'feature_flag_023'],
])('%s requires an explicitly enabled flag, including when offline', async (testId, flagId) => {
  window.localStorage.removeItem('dripdrop.featureFlags.v1');
  render(<AuthContext><Probe /></AuthContext>);
  await act(async () => { await mockAuthCallback(mockUser); });
  const flagListener = mockListeners.get('featureFlags');

  await act(async () => flagListener.next({ docs: [], metadata: { fromCache: true } }));
  expect(screen.getByTestId(testId)).toHaveTextContent('false');

  await act(async () => flagListener.next({ docs: [snapshot(flagId, { enabled: true })] }));
  expect(screen.getByTestId(testId)).toHaveTextContent('true');

  await act(async () => flagListener.next({ docs: [snapshot(flagId, { enabled: false })] }));
  expect(screen.getByTestId(testId)).toHaveTextContent('false');
  window.localStorage.removeItem('dripdrop.featureFlags.v1');
});
