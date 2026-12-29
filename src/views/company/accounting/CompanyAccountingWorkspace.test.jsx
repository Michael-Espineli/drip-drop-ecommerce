import React from 'react';
import {act,render,screen,within,fireEvent,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {getDocs,onSnapshot,updateDoc} from 'firebase/firestore';
import {httpsCallable} from 'firebase/functions';
import {Context} from '../../../context/AuthContext';
import CompanyAccountingWorkspace from './CompanyAccountingWorkspace';
jest.mock('../../../context/AuthContext',()=>({Context:require('react').createContext()}));
jest.mock('../../../context/ThemeContext',()=>({useTheme:()=>({isDarkMode:false,toggleTheme:jest.fn()})}));
jest.mock('../../../utils/config',()=>({db:{},functions:{},firebaseEnvironment:'development'}));
jest.mock('../../../utils/callableAuth',()=>({getCallableAuthPayload:async()=>({idToken:'test'})}));
jest.mock('firebase/functions',()=>({httpsCallable:jest.fn()}));
jest.mock('firebase/firestore',()=>({collection:(_,...p)=>p.join('/'),query:(ref)=>ref,where:jest.fn(),orderBy:jest.fn(),limit:jest.fn(),onSnapshot:jest.fn(),doc:jest.fn(),updateDoc:jest.fn(),serverTimestamp:jest.fn(),addDoc:jest.fn(),getDocs:jest.fn(),documentId:jest.fn()}));
const command=jest.fn(),payments=[{id:'payment',companyId:'company',customerId:'customer',invoiceId:'invoice',status:'partiallyRefunded',method:'stripeCard',amountCents:10000,refundedAmountCents:4000,receivedAt:new Date()}];
const mount=(permissions=['404'], hasQuickBooks=false)=>render(<MemoryRouter><Context.Provider value={{recentlySelectedCompany:'company',user:{uid:'manager'},companyRole:{permissionIdList:permissions},featureFlagsLoaded:true,isFeatureEnabled:id=>hasQuickBooks&&id==='feature_flag_020',hasCompanyPermission:id=>permissions.includes(id)}}><CompanyAccountingWorkspace/></Context.Provider></MemoryRouter>);
const snapshot = rows => ({ docs: rows.map(row => ({ id: row.id, data: () => row })), size: rows.length });
beforeEach(()=>{command.mockReset().mockResolvedValue({data:{status:'reconciled'}});httpsCallable.mockReturnValue(command);onSnapshot.mockImplementation((ref,next)=>{next(snapshot(ref==='salesPayments'?payments:[]));return jest.fn();});getDocs.mockReset().mockResolvedValue(snapshot([]));});
test('accounting retains partial refunds and displays remaining cash consistently',async()=>{
 mount();await screen.findByText('Cash received');expect(within(screen.getByText('Cash received').parentElement).getByText('$60.00')).toBeInTheDocument();expect(within(screen.getByText('Unreconciled').parentElement).getByText('$60.00')).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button',{name:'Reconciled'}));await waitFor(()=>expect(command).toHaveBeenCalledWith(expect.objectContaining({action:'markReconciled',paymentId:'payment',companyId:'company'})));expect(updateDoc).not.toHaveBeenCalled();
});
test('finance readers cannot mark payments reconciled',async()=>{mount(['400']);expect(await screen.findByRole('button',{name:'Reconciled'})).toBeDisabled();});

test('Accounting Mode shows both invoice numbers and fees when the automatic payout finishes, with flag 20 off', async () => {
 const automatic = { id:'po_automatic', automatic:true, amountCents:14505, grossAmountCents:15000, feeAmountCents:495,
   netAmountCents:14505, currency:'usd', status:'paid', arrivalDate:new Date('2026-12-22T00:00:00Z'), reconciliationStatus:'reconciled' };
 const pending = { ...automatic, status:'pending', reconciliationStatus:'pending', grossAmountCents:null, feeAmountCents:null, netAmountCents:null };
 const manual = { id:'po_manual', automatic:false, amountCents:7500, currency:'usd', status:'paid', reconciliationStatus:'manualPayoutReview' };
 const secondary = { ...pending, id:'po_secondary', status:'paid', amountCents:5000, arrivalDate:null, reconciliationStatus:'allocationUnavailable' };
 const transactions = [
   { id:'txn_card', type:'charge', currency:'usd', grossAmountCents:10000, feeAmountCents:320, netAmountCents:9680,
     feeDetails:[{amountCents:320,type:'stripe_fee'}], matchedInvoiceIds:['invoice'], matchedInvoices:[{id:'invoice',number:'DEV-PAYOUT-QA-B'}] },
   { id:'txn_other', type:'charge', currency:'usd', grossAmountCents:5000, feeAmountCents:175, netAmountCents:4825,
     feeDetails:[{amountCents:175,type:'stripe_fee'}], matchedInvoiceIds:['other'], matchedInvoices:[{id:'other',number:'DEV-PAYOUT-QA-A'}] },
 ];
 let publishPayouts;
 onSnapshot.mockImplementation((ref,next)=>{
   if(ref.endsWith('/stripePayouts')) { publishPayouts = next; next(snapshot([pending, manual, secondary])); }
   else next(snapshot([]));
   return jest.fn();
 });
 getDocs.mockResolvedValue(snapshot(transactions));
 mount(['400']);
 const sidebar = within(screen.getByRole('navigation', {name:'Accounting sidebar'}));
 expect(sidebar.getByRole('link',{name:'Stripe'})).toBeInTheDocument();
 expect(sidebar.queryByRole('link',{name:'QuickBooks'})).not.toBeInTheDocument();
 const payouts = within(screen.getByRole('region', {name:'Stripe payouts'}));
 expect(await payouts.findByText('po_automatic')).toBeInTheDocument();
 expect(payouts.getByText(/Stripe does not allocate individual payments/)).toBeInTheDocument();
 expect(payouts.getByText('Stripe does not provide individual transactions for this payout.')).toBeInTheDocument();
 expect(payouts.getByText('Waiting for Stripe to allocate transactions')).toBeInTheDocument();
 expect(payouts.queryByRole('button',{name:'Review transactions'})).not.toBeInTheDocument();
 act(() => publishPayouts(snapshot([automatic, manual, secondary])));
 expect(payouts.getByText('Transactions reconciled')).toBeInTheDocument();
 expect(payouts.getByText(/4\.95/)).toBeInTheDocument();
 expect(payouts.getAllByText(/145\.05/)).toHaveLength(2);
 expect(payouts.getByText(/Arrival 12\/22\/2026/)).toBeInTheDocument();
 fireEvent.click(payouts.getByRole('button',{name:'Review transactions'}));
 const table = within(await payouts.findByRole('table',{name:'Stripe payout transactions'}));
 expect(table.getByRole('link',{name:'DEV-PAYOUT-QA-A'})).toHaveAttribute('href','/company/sales/invoices/other');
 expect(table.getByRole('link',{name:'DEV-PAYOUT-QA-B'})).toHaveAttribute('href','/company/sales/invoices/invoice');
 expect(table.getAllByText(/Stripe processing/).map(fee => fee.textContent)).toEqual(expect.arrayContaining([
   expect.stringMatching(/3\.20/), expect.stringMatching(/1\.75/),
 ]));
 expect(table.getByText(/96\.80/)).toBeInTheDocument();
});

test('links an open invoice and the QuickBooks sidebar entry when flag 20 is enabled', async () => {
 onSnapshot.mockImplementation((ref,next)=>{next(snapshot(ref==='salesInvoices'?[{
   id:'overdue',invoiceNumber:'DEMO-OVERDUE',status:'overdue',amountDueCents:13000,totalAmountCents:13000,dueDate:new Date(2026,11,9),
 }]:[]));return jest.fn();});
 mount(['404'], true);
 expect(within(screen.getByRole('navigation',{name:'Accounting sidebar'})).getByRole('link',{name:'QuickBooks'}))
   .toHaveAttribute('href','/company/accounting/quickbooks');
 expect(await screen.findByRole('link',{name:'Review DEMO-OVERDUE in QuickBooks'}))
   .toHaveAttribute('href','/company/accounting/quickbooks?invoice=overdue');
});
