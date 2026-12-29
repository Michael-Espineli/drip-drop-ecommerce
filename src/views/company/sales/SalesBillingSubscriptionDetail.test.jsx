import React from 'react';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {onSnapshot,updateDoc} from 'firebase/firestore';
import {httpsCallable} from 'firebase/functions';
import {Context} from '../../../context/AuthContext';
import SalesBillingSubscriptionDetail from './SalesBillingSubscriptionDetail';
jest.mock('../../../context/AuthContext',()=>({Context:require('react').createContext()}));
jest.mock('../../../utils/config',()=>({db:{},functions:{}}));
jest.mock('../../../utils/callableAuth',()=>({getCallableAuthPayload:async()=>({idToken:'test'})}));
jest.mock('./components/CustomerBillingNotesPanel',()=>()=>null);
jest.mock('firebase/functions',()=>({httpsCallable:jest.fn()}));
jest.mock('firebase/firestore',()=>({doc:(_,...p)=>p.join('/'),onSnapshot:jest.fn(),getDoc:jest.fn(),updateDoc:jest.fn(),writeBatch:jest.fn(),serverTimestamp:jest.fn(),Timestamp:{fromDate:d=>d,fromMillis:v=>new Date(v)}}));
let row;const command=jest.fn();
const mount=()=>render(<MemoryRouter initialEntries={['/company/sales/subscriptions/sub']}><Context.Provider value={{recentlySelectedCompany:'company',companyRole:{permissionIdList:['404']},user:{uid:'manager'}}}><Routes><Route path="/company/sales/subscriptions/:billingSubscriptionId" element={<SalesBillingSubscriptionDetail/>}/></Routes></Context.Provider></MemoryRouter>);
beforeEach(()=>{row={companyId:'company',customerId:'customer',customerName:'Home Owner',status:'pendingStripe',amountCents:10000,currency:'usd',interval:'month',intervalCount:1,lineItems:[],checkoutHold:true,createdAt:new Date('2026-11-01'),currentPeriodStart:new Date('2026-11-01')};command.mockReset().mockResolvedValue({data:{status:'success'}});httpsCallable.mockReturnValue(command);onSnapshot.mockImplementation((ref,next)=>{next({id:'sub',exists:()=>true,data:()=>row});return jest.fn();});});
test('an open setup can be canceled from the subscription page before Stripe has created a subscription',async()=>{mount();const button=await screen.findByRole('button',{name:'Cancel billing setup'});expect(button).not.toBeDisabled();fireEvent.click(button);await waitFor(()=>expect(command).toHaveBeenCalledWith(expect.objectContaining({companyId:'company',billingSubscriptionId:'sub',cancelAtPeriodEnd:true})));});
test('an interrupted cancellation exposes its retry and cannot restart Checkout',async()=>{row={...row,status:'cancellationPending',checkoutCancellationRequested:true,checkoutCancellationStatus:'pending'};mount();expect(await screen.findByRole('button',{name:'Finish cancellation'})).not.toBeDisabled();expect(screen.getByRole('button',{name:'Start Checkout'})).toBeDisabled();});

test('an active invoice subscription shows its workflow in the shared record header', async () => {
  row = {
    ...row, status: 'active', checkoutHold: false, billingCollectionMethod: 'manualInvoices',
    manualBillingEnabled: true, manualBillingAutoSendEnabled: true,
    stripeConnectedAccountId: 'acct_company', manualBillingNextInvoiceAt: new Date('2026-12-01T17:00:00Z'),
  };
  mount();
  expect(await screen.findByRole('heading', { level: 1, name: 'Home Owner' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Back to Billing Subscriptions' })).toHaveAttribute('href', '/company/sales/subscriptions');
  expect(screen.getByText('Active · Sending invoices')).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Recurring Invoices' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create Invoice' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Start Checkout' })).toBeEnabled();
});

test.each([
  { stripeSubscriptionId: 'sub_stripe', stripeStatus: 'active', billingCollectionMethod: 'automaticStripe' },
  { onboardingWorkflowVersion: 1, onboardingCollectionMethod: 'savedMethod', billingCollectionMethod: 'authorizedSavedMethod' },
])('active subscriptions owned by automatic collection hide manual invoice creation', async collection => {
  row = { ...row, ...collection, status: 'active', checkoutHold: false, manualBillingEnabled: true };
  mount();
  expect(await screen.findByText('Active · Autopay')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Create Invoice' })).not.toBeInTheDocument();
});

test.each([
  ['Blocked', { deliveryMode: 'blocked', blockedReason: 'Verify your sender with SendGrid in Email Configuration before sending customer emails.' },
    'Verify your sender with SendGrid in Email Configuration before sending customer emails.'],
  ['Test inbox', { deliveryMode: 'test' }, 'Invoice emails go to the test inbox.'],
])('shows %s invoice email delivery alongside the saved schedule', async (label, data, detail) => {
  row = {
    ...row, status: 'active', checkoutHold: false, billingCollectionMethod: 'manualInvoices',
    email: 'billing@example.test', manualBillingEnabled: true, manualBillingAutoSendEnabled: true,
    manualBillingNextInvoiceAt: new Date('2026-12-01T17:00:00Z'),
  };
  command.mockResolvedValue({ data });

  mount();

  expect(await screen.findByText(label, { exact: true })).toBeInTheDocument();
  expect(screen.getByText(detail)).toBeInTheDocument();
  expect(screen.getByText('Active · Sending invoices')).toBeInTheDocument();
  expect(screen.getByText(/Dec 1, 2026.*5:00 PM UTC/)).toBeInTheDocument();
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'getServiceAgreementEmailStatus');
  expect(command).toHaveBeenCalledWith({ companyId: 'company' });
  expect(updateDoc).not.toHaveBeenCalled();
});
