import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { httpsCallable } from 'firebase/functions';
import CreateDemoAccount from './CreateDemoAccount';

jest.mock('../../../utils/config', () => ({ functions: {} }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));

test('the admin creation dialog keeps the same login request on retry and links to the demo company', async () => {
  const crypto = Object.getOwnPropertyDescriptor(window, 'crypto');
  Object.defineProperty(window, 'crypto', { configurable: true, value: {
    getRandomValues: bytes => bytes.fill(16), randomUUID: () => '2823c0a7-5fee-4e77-b858-e6db77fb4884',
  } });
  try {
    const create = jest.fn().mockRejectedValueOnce(new Error('Try again shortly.')).mockResolvedValueOnce({
      data: { companyId: 'demo-company', email: 'owner-fixture@demo.example.test' },
    });
    httpsCallable.mockReturnValue(create);
    const onCreated = jest.fn();
    render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><CreateDemoAccount onCreated={onCreated} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Create demo account' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Create demo account' }));
    expect(dialog.getByRole('button', { name: 'Create account' })).toBeDisabled();
    fireEvent.change(dialog.getByLabelText('Company name'), { target: { value: 'Blue Pool Demo' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Create account' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Try again shortly.');
    fireEvent.click(dialog.getByRole('button', { name: 'Retry creation' }));

    expect(await screen.findByRole('dialog', { name: 'Demo account created' })).toBeInTheDocument();
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'createAdminDemoAccount', { timeout: 120000 });
    expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]);
    expect(create.mock.calls[0][0]).toMatchObject({ companyName: 'Blue Pool Demo', ownerName: 'Demo Owner' });
    expect(dialog.getByLabelText('Sign-in email')).toHaveValue('owner-fixture@demo.example.test');
    expect(dialog.getByLabelText('Password')).toHaveValue(create.mock.calls[0][0].password);
    expect(dialog.getByRole('link', { name: 'Open demo company' })).toHaveAttribute('href', '/admin/company/detail/demo-company');
    expect(onCreated).toHaveBeenCalledTimes(1);
  } finally {
    if (crypto) Object.defineProperty(window, 'crypto', crypto);
    else delete window.crypto;
  }
});
