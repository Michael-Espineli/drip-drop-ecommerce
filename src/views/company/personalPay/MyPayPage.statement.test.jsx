import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import { technicianWorkflow } from '../../../utils/technicianWorkflow';
import { createPayStatementPdf, payStatementPdfFilename } from '../../../utils/payroll/payStatementPdf';
import MyPayPage from './MyPayPage';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext({}) }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('../../../utils/technicianWorkflow', () => ({ technicianWorkflow: jest.fn() }));
jest.mock('../../../utils/payroll/payStatementPdf', () => ({ createPayStatementPdf: jest.fn(), payStatementPdfFilename: jest.fn() }));
jest.mock('../payroll/PayRequestsPanel', () => () => null);

test('opening an older personal statement loads its earnings and independent work history together', async () => {
  window.matchMedia = jest.fn(() => ({ matches: false, addEventListener: jest.fn(), removeEventListener: jest.fn() }));
  const statement = { id: 'august', reference: 'PS-August', status: 'paid', totalCents: 4200, subtotalCents: 4200, adjustmentCents: 0,
    startDate: Date.parse('2026-08-03T07:00:00Z'), endDate: Date.parse('2026-08-10T06:59:59.999Z') };
  const save = jest.fn();
  createPayStatementPdf.mockResolvedValue({ save });
  payStatementPdfFilename.mockReturnValue('pay-statement-PS-August.pdf');
  const base = { version: 1, startDateKey: '2026-11-01', endDateKey: '2026-11-30', timeZone: 'America/Los_Angeles',
    technicianName: 'Alex', companyName: 'North Pools', summary: {}, days: [], olderItems: [], statements: [statement] };
  technicianWorkflow.mockImplementation(async (_, options) => {
    if (!options.statementId) return base;
    const dates = { startDateKey: '2026-08-03', endDateKey: '2026-08-09' };
    if (options.mode === 'workHistory') return { mode: 'workHistory', statementId: statement.id, ...dates,
      days: [{ id: '2026-08-05', routes: [{ routeId: null, name: 'Outside a route', stops: [{ id: 'stop', name: 'Filter cleaning' }] }] }] };
    return { ...base, ...dates, statement, lineItems: [{ title: 'Weekly service', statementLineDateKey: '2026-08-07', totalAmountCents: 4200 }] };
  });
  render(<MemoryRouter initialEntries={['/company/my-pay?tab=history']}>
    <Context.Provider value={{ recentlySelectedCompany: 'north', user: { uid: 'alex' }, companyRoleLoaded: true, companyUserAccess: { status: 'Active' } }}>
      <MyPayPage />
    </Context.Provider>
  </MemoryRouter>);
  expect(screen.getByRole('status')).toHaveClass('pay-loading');
  fireEvent.click(await screen.findByRole('button', { name: /PS-August/ }));
  const dialog = within(await screen.findByRole('dialog', { name: 'PS-August' }));
  expect(dialog.getByText('Loading statement…')).toHaveClass('pay-loading');
  expect(dialog.getByRole('button', { name: 'Download PDF' })).toBeDisabled();
  expect(technicianWorkflow).toHaveBeenCalledTimes(3);
  expect(technicianWorkflow).toHaveBeenCalledWith('getTechnicianPaysheet', { companyId: 'north', timeZone: expect.any(String) });
  expect(technicianWorkflow).toHaveBeenCalledWith('getTechnicianPaysheet', { companyId: 'north', statementId: 'august', mode: 'workHistory', timeZone: expect.any(String) });
  expect(technicianWorkflow).toHaveBeenCalledWith('getTechnicianPaysheet', { companyId: 'north', statementId: 'august', timeZone: expect.any(String) });
  expect(await dialog.findByText('Filter cleaning')).toBeInTheDocument();
  expect(dialog.getByRole('region', { name: 'Work history' })).toHaveTextContent('Aug 3, 2026 – Aug 9, 2026');
  expect(dialog.getByRole('region', { name: 'Earnings summary' })).toHaveTextContent('$42.00');
  fireEvent.click(dialog.getByRole('button', { name: 'Download PDF' }));
  await waitFor(() => expect(save).toHaveBeenCalledWith('pay-statement-PS-August.pdf'));
  expect(createPayStatementPdf).toHaveBeenCalledWith(expect.objectContaining({
    reference: 'PS-August', technicianName: 'Alex', period: 'Aug 3, 2026 - Aug 9, 2026', status: 'Recorded paid', totalCents: 4200,
    lines: [expect.objectContaining({ title: 'Weekly service', date: 'Aug 7, 2026', amountCents: 4200 })],
  }));
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
