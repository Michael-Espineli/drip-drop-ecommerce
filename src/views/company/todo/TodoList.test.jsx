import React, { act } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { MemoryRouter } from 'react-router-dom';
import { Context } from '../../../context/AuthContext';
import TodoList from './TodoList';

jest.mock('../../../utils/config', () => ({ db: {} }));
jest.mock('firebase/firestore', () => ({
  collection: jest.fn(),
  onSnapshot: jest.fn(),
  query: jest.fn(),
  where: jest.fn(),
}));

const currentUser = { uid: 'tech' };
const companyUserAccess = { companyUserId: 'tech-company', companyUserDocId: 'tech-doc' };
const record = (id, data) => ({ id, data: () => data });
const own = record('own', { title: 'Personal inspection', assignedToCompanyUserDocId: 'tech-doc', boardId: 'private' });
const dispatch = record('dispatch', { name: 'Dispatch', memberUserIds: ['tech'] });
const team = record('team', { title: 'Dispatch handoff', boardId: 'dispatch', assignedToUserId: 'other' });
const stale = record('stale', { title: 'Private handoff', boardId: 'private', boardMemberUserIds: ['tech'] });

let listeners;

beforeEach(() => {
  listeners = [];
  collection.mockImplementation((_db, ...path) => ({ path: path.join('/'), constraints: [] }));
  query.mockImplementation((source, ...constraints) => ({ ...source, constraints }));
  where.mockImplementation((field, comparison, value) => ({ field, comparison, value }));
  onSnapshot.mockImplementation((source, options, next) => {
    const stop = jest.fn();
    listeners.push({ source, next: typeof options === 'function' ? options : next, stop });
    return stop;
  });
});

function renderTodos(canViewAll = false) {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{
        recentlySelectedCompany: 'company',
        user: currentUser,
        companyUserAccess,
        companyRoleLoaded: true,
        hasCompanyPermission: (permission) => canViewAll && permission === '310',
      }}>
        <TodoList />
      </Context.Provider>
    </MemoryRouter>
  );
}

const listenerFor = (name, field) => listeners.find(({ source }) => (
  source.path === `companies/company/${name}` && source.constraints[0]?.field === field
));
const deliver = (listener, docs) => act(() => listener.next({ docs }));

it('opens on direct assignments and removes board tasks when membership changes', () => {
  renderTodos();
  const assignmentQuery = listenerFor('todoItems', 'assignedToCompanyUserDocId');
  expect(assignmentQuery.source.constraints[0].value).toEqual(['tech', 'tech-company', 'tech-doc']);
  expect(listenerFor('todoItems')).toBeUndefined();
  expect(listenerFor('todoItems', 'boardMemberUserIds')).toBeUndefined();
  deliver(assignmentQuery, [own]);
  const boardQuery = listenerFor('todoBoards', 'memberUserIds');
  act(() => boardQuery.next({ docs: [dispatch], metadata: { fromCache: true } }));
  expect(listenerFor('todoItems', 'boardId')).toBeUndefined();
  deliver(boardQuery, [dispatch]);
  const boardTasks = listenerFor('todoItems', 'boardId');
  deliver(boardTasks, [team]);

  expect(screen.getByRole('button', { name: 'My Todos (1)' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('Personal inspection')).toBeVisible();
  expect(screen.queryByText('Dispatch handoff')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Dispatch (1)' }));
  expect(screen.getByText('Dispatch handoff')).toBeVisible();
  expect(screen.queryByText('Personal inspection')).toBeNull();

  deliver(boardQuery, []);
  expect(boardTasks.stop).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'My Todos (1)' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Dispatch handoff')).toBeNull();
  expect(screen.getByText('Personal inspection')).toBeVisible();
});

it('keeps All Boards available as an explicit choice for company-wide viewers', () => {
  renderTodos(true);
  deliver(listenerFor('todoBoards'), [record('private', { name: 'Private', memberUserIds: ['other'] }), dispatch]);
  deliver(listenerFor('todoItems'), [own, team, stale]);

  expect(screen.getByRole('button', { name: 'My Todos (1)' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Private handoff')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'All Boards (3)' }));
  expect(screen.getByText('Private handoff')).toBeVisible();
});
