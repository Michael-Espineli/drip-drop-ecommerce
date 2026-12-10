import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { Context } from '../context/AuthContext';
import { Protected } from './Protected';
import { sellerRoutes } from './routes/sellerRoutes';
import { allNav } from '../navigation/allNav';
import { roleHasCompanyPermission } from '../utils/companyPermissionAccess';
jest.mock('../utils/config',()=>({db:{}}));
jest.mock('firebase/auth',()=>({getAuth:()=>({currentUser:{uid:'tech',emailVerified:true}})}));

function mount({permissions=[],audience='company',subscription=null,loading=false,path='/company/payroll',routeConfig,enabledFlags=['feature_flag_006'],content='Authorized payroll'}={}) {
  const route=routeConfig || {path,role:audience};
  const context={user:{uid:'tech',emailVerified:true},accountType:'Company',recentlySelectedCompany:'company',companySubscription:subscription,
    companyRoleLoading:loading,companyRoleLoaded:!loading,featureFlagsLoaded:true,isFeatureEnabled:id=>enabledFlags.includes(id),
    hasCompanyPermission:id=>roleHasCompanyPermission({permissionIdList:permissions},id)};
  return render(<Context.Provider value={context}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path={path} element={<Protected route={route}>{content}</Protected>} />
    <Route path="/company/dashboard" element={<div>Dashboard</div>} />
  </Routes></MemoryRouter></Context.Provider>);
}
test('null subscription does not bypass a company permission',()=>{mount();expect(screen.getByText('Dashboard')).toBeInTheDocument();expect(screen.queryByText('Authorized payroll')).not.toBeInTheDocument();});
test('null subscription does not bypass the route audience',()=>{mount({permissions:['420'],audience:'admin'});expect(screen.getByText('Dashboard')).toBeInTheDocument();});
test('payroll managers can read payroll regardless of subscription loading state',()=>{mount({permissions:['424']});expect(screen.getByText('Authorized payroll')).toBeInTheDocument();});
test('permissions stay closed until loaded',()=>{mount({permissions:['420'],loading:true});expect(screen.queryByText('Authorized payroll')).not.toBeInTheDocument();});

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
