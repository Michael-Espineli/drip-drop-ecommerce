import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { getDoc, getDocs } from 'firebase/firestore';
import { Context } from '../../../context/AuthContext';
import StartChatModal from './StartChatModal';

jest.mock('../../../context/AuthContext', () => ({ Context: require('react').createContext() }));
jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('firebase/firestore', () => ({
  collection: jest.fn(), doc: jest.fn(), query: jest.fn(), where: jest.fn(),
  getDoc: jest.fn(), getDocs: jest.fn(),
}));

test('clients can find connected companies by name fragments, punctuation or owner', async () => {
  getDocs.mockResolvedValue({ docs: [{ id: 'link', data: () => ({ companyId: 'A' }) }] });
  getDoc.mockResolvedValue({ id: 'A', exists: () => true,
    data: () => ({ name: 'Café Pool-Care', ownerName: 'Robin Lee' }) });
  render(<MemoryRouter><Context.Provider value={{ user: { uid: 'client' } }}>
    <StartChatModal mode="client" />
  </Context.Provider></MemoryRouter>);
  await screen.findByText('Café Pool-Care');
  const input = screen.getByPlaceholderText('Search companies...');
  for (const value of ['care cafe', 'poolcare', 'lee robin']) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText('Café Pool-Care')).toBeTruthy();
  }
  fireEvent.change(input, { target: { value: 'missing' } });
  expect(screen.queryByText('Café Pool-Care')).toBeNull();
});
