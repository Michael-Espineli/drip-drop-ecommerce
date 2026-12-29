import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { Context } from '../context/AuthContext';
import { Protected } from './Protected';
import { sellerRoutes } from './routes/sellerRoutes';
import { allNav } from '../navigation/allNav';
import { getCompanyPermissionForPath, getCompanyPermissionIds, roleHasCompanyPermission } from '../utils/companyPermissionAccess';
import { companyPermissionCategoryGroups, setPermissionCategorySelection, TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY } from '../utils/companyPermissions';
jest.mock('../utils/config',()=>({db:{}}));
jest.mock('firebase/auth',()=>({getAuth:()=>({currentUser:{uid:'tech',emailVerified:true}})}));

function mount({permissions=[],audience='company',subscription=null,loading=false,activeMember=true,path='/company/payroll',routeConfig,enabledFlags=['feature_flag_006'],content='Authorized payroll',companyId='company'}={}) {
  const route=routeConfig || {path,role:audience};
  const context={user:{uid:'tech',emailVerified:true},accountType:'Company',recentlySelectedCompany:companyId,companySubscription:subscription,
    companyRoleLoading:loading,companyRoleLoaded:!loading,featureFlagsLoaded:true,isFeatureEnabled:id=>enabledFlags.includes(id),
    hasCompanyPermission:id=>activeMember && (id === '2' || roleHasCompanyPermission({permissionIdList:permissions, workspacePermissionsConfigured:true},id))};
  return render(<Context.Provider value={context}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path={path} element={<Protected route={route}>{content}</Protected>} />
    {path !== '/company/dashboard' && <Route path="/company/dashboard" element={<div>Dashboard</div>} />}
    <Route path="/company/profile" element={<div>Profile</div>} />
  </Routes></MemoryRouter></Context.Provider>);
}
test('null subscription does not bypass a company permission',()=>{mount();expect(screen.getByText('Dashboard')).toBeInTheDocument();expect(screen.queryByText('Authorized payroll')).not.toBeInTheDocument();});
test('null subscription does not bypass the route audience',()=>{mount({permissions:['420'],audience:'admin'});expect(screen.getByText('Dashboard')).toBeInTheDocument();});
test('payroll managers can read payroll regardless of subscription loading state',()=>{mount({permissions:['424']});expect(screen.getByText('Authorized payroll')).toBeInTheDocument();});
test('permissions stay closed until loaded',()=>{mount({permissions:['420'],loading:true});expect(screen.queryByText('Authorized payroll')).not.toBeInTheDocument();});

test('every Finance navigation grant is in the role editor and matches its route', () => {
  const finance = companyPermissionCategoryGroups.find(group => group.category === 'Finance');
  const granted = setPermissionCategorySelection('Finance', true, ['10']);
  const cleared = setPermissionCategorySelection('Finance', false, granted);
  expect(cleared).toEqual(['10']);
  expect(setPermissionCategorySelection('Finance', false, ['10', '410', '620', '850'])).toEqual(['10']);

  for (const item of allNav.filter(entry => entry.category === 'Finance' && entry.role === 'Company')) {
    const route = sellerRoutes.find(entry => entry.path === item.path);
    const navigationPermissions = item.permissionIds || [item.permissionId];
    const routePermissions = route.permissionIds || [route.permissionId || getCompanyPermissionForPath(route.path)];
    expect(new Set(navigationPermissions)).toEqual(new Set(routePermissions));
    for (const id of routePermissions) {
      expect(finance.permissions.some(permission => permission.id === id)).toBe(true);
      expect(roleHasCompanyPermission({ permissionIdList: granted }, id)).toBe(true);
      expect(roleHasCompanyPermission({ permissionIdList: cleared }, id)).toBe(false);
    }
  }
});

test('each company sidebar destination and its deep link use the same catalog grant and feature flags', () => {
  const catalogIds = new Set(companyPermissionCategoryGroups.flatMap(group => group.permissions.map(permission => permission.id)));
  const featureIds = entry => [entry.featureFlagId, ...(entry.featureFlagIds || [])].filter(Boolean).sort();

  for (const item of allNav.filter(entry => entry.role === 'Company' && entry.path !== '/company/alerts')) {
    const route = sellerRoutes.find(entry => entry.path.toLowerCase() === item.path.toLowerCase()) ||
      sellerRoutes.find(entry => entry.path.split('/').length === item.path.split('/').length &&
        entry.path.split('/').every((segment, index) => segment.startsWith(':') || segment.toLowerCase() === item.path.split('/')[index].toLowerCase()));
    expect(route).toBeDefined();
    const permissions = getCompanyPermissionIds(route);
    expect(permissions.length).toBeGreaterThan(0);
    expect(new Set(getCompanyPermissionIds(item))).toEqual(new Set(permissions));
    expect(featureIds(item)).toEqual(featureIds(route));
    for (const id of permissions) expect(catalogIds.has(id)).toBe(true);
  }
});

test('clearing Office Operations keeps Manager Dashboard and field work grants independent', () => {
  const fieldGrants = ['934', '23', '27', '248', '320', '322', '326', '334'];
  const granted = setPermissionCategorySelection('Office Operations', true, fieldGrants);
  expect(granted).toEqual(expect.arrayContaining(['0', '210', '234', '240', '244', '254']));
  expect(setPermissionCategorySelection('Office Operations', false, granted)).toEqual(fieldGrants);
  expect(setPermissionCategorySelection(TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY, true, []))
    .toEqual(expect.arrayContaining(fieldGrants));
  expect(setPermissionCategorySelection(TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY, true, [])).not.toContain('2');
  expect(companyPermissionCategoryGroups.slice(0, 2).map(group => group.category)).toEqual([
    TECHNICIAN_ROUTES_AND_DASHBOARD_CATEGORY, 'Office Operations',
  ]);
  expect(companyPermissionCategoryGroups.at(-1).category).toBe('Settings');
});

test('Operations Dashboard requires its own grant even with Manager Dashboard access', () => {
  const path = '/company/operations-dashboard';
  const routeConfig = sellerRoutes.find(route => route.path === path);
  const permissions = ['934', '210', '322'];
  const content = 'Operations Dashboard workspace';
  const allowed = mount({ path, routeConfig, permissions: [...permissions, '0'], content });
  expect(screen.getByText(content)).toBeInTheDocument();
  allowed.unmount();
  mount({ path, routeConfig, permissions, content });
  expect(screen.getByText('Dashboard')).toBeInTheDocument();
  expect(screen.queryByText(content)).not.toBeInTheDocument();
});

test('Personal Dashboard is available to active members without a role grant', () => {
  mount({ path: '/company/dashboard', content: 'Personal Dashboard' });
  expect(screen.getByText('Personal Dashboard')).toBeInTheDocument();
});

test('a revoked member cannot open a selected company dashboard', () => {
  mount({ path: '/company/dashboard', activeMember: false, content: 'Personal Dashboard' });
  expect(screen.getByText('Profile')).toBeInTheDocument();
});

test.each([
  ['/company/settings', '800', [], 'Dashboard'],
  ['/company/settings/job-templates', '920', [], 'Dashboard'],
  ['/company/todo-history', '312', ['feature_flag_010'], 'Dashboard'],
  ['/company/messages', '302', ['feature_flag_001'], 'Dashboard'],
  ['/company/public-profile', '640', ['feature_flag_007'], 'Dashboard'],
  ['/company/part-approvals/history', '108', [], 'Dashboard'],
])('%s closes when its grant is removed', (path, grant, enabledFlags, fallback) => {
  const routeConfig = sellerRoutes.find(route => route.path === path);
  const view = mount({ path, routeConfig, enabledFlags, permissions: [grant] });
  expect(screen.getByText('Authorized payroll')).toBeInTheDocument();
  view.unmount();
  mount({ path, routeConfig, enabledFlags, permissions: [] });
  expect(screen.getByText(fallback)).toBeInTheDocument();
});

test.each([
  ['/company/jobs/billing', ['620', '20'], false],
  ['/company/jobs/billing', ['410'], true],
  ['/company/sales/agreements', ['400'], false],
  ['/company/sales/agreements', ['430'], true],
  ['/company/sales/invoices/new', ['400'], false],
  ['/company/sales/invoices/new', ['404'], true],
])('%s follows its Finance grant (%j)', (path, permissions, allowed) => {
  mount({
    path,
    permissions,
    routeConfig: sellerRoutes.find(route => route.path === path),
    enabledFlags: ['feature_flag_004', 'feature_flag_007'],
  });
  expect(screen.getByText(allowed ? 'Authorized payroll' : 'Dashboard')).toBeInTheDocument();
});

test('personal My Pay is separate from the payroll permission gate',()=>{mount({path:'/company/my-pay'});expect(screen.getByText('Authorized payroll')).toBeInTheDocument();});

test('My Pay remains reachable through its personal route without a sidebar entry or management permission',()=>{
 const personal=sellerRoutes.find(route=>route.path==='/company/my-pay');
 expect(personal).toBeDefined();
 expect(personal.permissionId).toBeUndefined();
 expect(allNav.some(item=>item.path==='/company/my-pay')).toBe(false);
 expect(allNav.find(item=>item.path==='/company/payroll').permissionId).toBe('420');
 mount({path:personal.path,routeConfig:personal});
 expect(screen.getByText('Authorized payroll')).toBeInTheDocument();
});

test.each([
  [['feature_flag_004'], ['420'], false],
  [['feature_flag_016'], ['420'], false],
  [['feature_flag_004', 'feature_flag_016'], ['400'], false],
  [['feature_flag_004', 'feature_flag_016'], ['420'], true],
])('PNL Viewer requires both flags and payroll read access (%j, %j)', (enabledFlags, permissions, allowed) => {
  const path = '/company/sales/pnl-viewer';
  const routeConfig = sellerRoutes.find((route) => route.path === path);
  mount({ path, routeConfig, enabledFlags, permissions });
  expect(screen.getByText(allowed ? 'Authorized payroll' : 'Dashboard')).toBeInTheDocument();
});

test.each([
  [[], ['900'], false],
  [['feature_flag_018'], [], false],
  [['feature_flag_018'], ['900'], true],
])('Tester Strip settings require flag 18 and settings access (%j, %j)', (enabledFlags, permissions, allowed) => {
  const path = '/company/settings/tester-strips';
  const routeConfig = sellerRoutes.find((route) => route.path === path);
  mount({ path, routeConfig, enabledFlags, permissions });
  expect(screen.getByText(allowed ? 'Authorized payroll' : 'Dashboard')).toBeInTheDocument();
});

test.each([
  [['feature_flag_004'], ['400'], false],
  [['feature_flag_019'], ['400'], false],
  [['feature_flag_004', 'feature_flag_019'], [], false],
  [['feature_flag_004', 'feature_flag_019'], ['400'], true],
])('Accounting Mode requires both flags and accounting access (%j, %j)', (enabledFlags, permissions, allowed) => {
  const path = '/company/accounting';
  const routeConfig = sellerRoutes.find((route) => route.path === path);
  mount({ path, routeConfig, enabledFlags, permissions, content: 'Accounting workspace' });
  expect(screen.getByText(allowed ? 'Accounting workspace' : 'Dashboard')).toBeInTheDocument();
});

test.each([
  [[], ['404'], false],
  [['feature_flag_020'], ['400'], false],
  [['feature_flag_020'], ['404'], true],
])('QuickBooks Sandbox requires flag 20 and billing management access (%j, %j)', (enabledFlags, permissions, allowed) => {
  const path = '/company/accounting/quickbooks';
  const routeConfig = sellerRoutes.find(route => route.path === path);
  expect(routeConfig).toBeDefined();
  mount({ path, routeConfig, enabledFlags, permissions, content: 'QuickBooks Sandbox preview' });
  expect(screen.getByText(allowed ? 'QuickBooks Sandbox preview' : 'Dashboard')).toBeInTheDocument();
});

test.each([
  [['feature_flag_008'], ['910'], false],
  [['feature_flag_021'], [], false],
  [['feature_flag_021'], ['910'], true],
])('Performance History Upload requires flag 21 and migration permission (%j, %j)', (enabledFlags, permissions, allowed) => {
  const path = '/company/migration/performance-history-import';
  const routeConfig = sellerRoutes.find(route => route.path === path);
  mount({ path, routeConfig, enabledFlags, permissions, content: 'Performance History Upload' });
  expect(screen.getByText(allowed ? 'Performance History Upload' : 'Dashboard')).toBeInTheDocument();
});

test.each([
  ['skimmer-previous-dosages-upload', ['feature_flag_009'], ['910'], true],
  ['skimmer-previous-dosages-upload', ['feature_flag_008'], ['910'], false],
  ['skimmer-previous-dosages-upload', ['feature_flag_009'], [], false],
  ['service-history-export', ['feature_flag_009'], ['910'], false],
  ['service-history-export', ['feature_flag_008'], ['910'], true],
  ['service-history-export', ['feature_flag_008'], [], false],
])('Murdock %s follows its feature flag (%j) and Data Uploads permission (%j)', (page, enabledFlags, permissions, allowed) => {
  const path = `/company/migration/${page}`;
  const routeConfig = sellerRoutes.find((route) => route.path === path);
  const companyId = 'com_b0a2fcda-6eb8-4024-8703-23aa6c53f78e';
  mount({ path, routeConfig, companyId, enabledFlags, permissions, content: 'Service history tool' });
  expect(screen.getByText(allowed ? 'Service history tool' : 'Dashboard')).toBeInTheDocument();
});
