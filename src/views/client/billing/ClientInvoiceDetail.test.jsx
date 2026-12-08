import React from 'react';
import {render, screen} from '@testing-library/react';
import {MemoryRouter, Routes, Route} from 'react-router-dom';
import {onSnapshot} from 'firebase/firestore';
import {httpsCallable} from 'firebase/functions';
import {Context} from '../../../context/AuthContext';
import ClientInvoiceDetail from './ClientInvoiceDetail';
jest.mock('../../../utils/config',()=>({db:{},functions:{}}));
jest.mock('../../../utils/callableAuth',()=>({getCallableAuthPayload:async()=>({})}));
jest.mock('../../../context/AuthContext',()=>{const React=require('react');return {Context:React.createContext({})};});
jest.mock('firebase/firestore',()=>({doc:(_, ...parts)=>parts.join('/'),collection:jest.fn(),query:jest.fn(),where:jest.fn(),onSnapshot:jest.fn()}));
jest.mock('firebase/functions',()=>({httpsCallable:jest.fn()}));
const lines = [
  { id: 'service', name: 'Filter clean', type: 'service', quantity: 1, unitAmountCents: 16000, totalAmountCents: 16000 },
  { id: 'part', name: 'Filter grids', type: 'material', quantity: 8, unitAmountCents: 1600, totalAmountCents: 12800 },
];

function mount(invoice, publicLink = false) {
  onSnapshot.mockImplementation((_ref, next) => {
    queueMicrotask(() => next({ docs: [] }));
    return () => {};
  });
  httpsCallable.mockImplementation((_functions, name) => async () => ({
    data: name === 'createCustomerInvoiceCheckoutSession' ? {} : { invoice },
  }));
  const path = publicLink ? '/customer/invoices' : '/client/billing/invoices';
  render(<Context.Provider value={{ user: publicLink ? null : { uid: 'homeowner' } }}>
    <MemoryRouter initialEntries={[`${path}/invoice${publicLink ? '?accessToken=token' : ''}`]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Routes><Route path={`${path}/:invoiceId`} element={<ClientInvoiceDetail />} /></Routes>
    </MemoryRouter>
  </Context.Provider>);
}

test('the invoice keeps identity, navigation and status together and displays the full job scope',async()=>{
 mount({ id: 'invoice', invoiceNumber: 'J2', companyName: 'Pool company', email: 'customer@example.test', status: 'open', totalAmountCents: 28800, amountDueCents: 28800, lineItems: lines });
 const heading=await screen.findByRole('heading',{name:'J2',level:1});expect(screen.getByRole('banner')).toContainElement(heading);
 expect(screen.getByRole('banner')).toContainElement(screen.getByRole('button',{name:'Invoice status: Due. Refresh status'}));
 expect(screen.getByText('Pool company sent this invoice to customer@example.test.')).toHaveClass('workspace-header-description');expect(screen.getByRole('banner')).toContainElement(screen.getByRole('link',{name:'Finance'}));
 expect(screen.getAllByText('Filter clean').length).toBeGreaterThan(0);expect(screen.getAllByText('Filter grids').length).toBeGreaterThan(0);expect(screen.getAllByRole('heading',{level:1})).toHaveLength(1);
});

test.each([false, true])('total-only invoices show one amount and hide the breakdown (public link: %s)', async (publicLink) => {
  mount({ id: 'invoice', invoiceNumber: 'J2', status: 'open', totalAmountCents: 28800, amountDueCents: 28800,
    customerPresentation: 'totalOnly', lineItems: lines, memo: 'Breakdown in memo' }, publicLink);
  await screen.findByRole('heading', { name: 'J2' });
  expect(screen.getByText('Invoice total')).toBeInTheDocument();
  expect(screen.getAllByText('$288.00')).toHaveLength(1);
  expect(screen.queryByText('Services & Products')).not.toBeInTheDocument();
  expect(screen.queryByText('Filter clean')).not.toBeInTheDocument();
  expect(screen.queryByText('Breakdown in memo')).not.toBeInTheDocument();
  expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), publicLink ? 'getPublicSalesInvoice' : 'getCustomerSalesInvoices');
});
