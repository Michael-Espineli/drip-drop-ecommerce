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
const own = record('own', { title: 'Personal inspection', assignedToUserId: 'tech-doc', boardShared: false, boardId: 'private' });
const dispatch = record('dispatch', { name: 'Dispatch', memberUserIds: ['tech'] });
const team = record('team', { title: 'Dispatch handoff', boardId: 'dispatch', boardShared: true });
const outgoing = record('outgoing', { title: 'Customer handoff', boardId: 'dispatch', assignedToUserId: 'other', assignedByUserId: 'tech', boardShared: false });
const unrelated = record('private', { title: 'Private handoff', boardId: 'dispatch', assignedToUserId: 'other', assignedByUserId: 'someone-else', boardShared: false });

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

function renderTodos(canManageBoards = false) {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Context.Provider value={{
        recentlySelectedCompany: 'company',
        user: currentUser,
        companyUserAccess,
        companyRoleLoaded: true,
        hasCompanyPermission: (permission) => canManageBoards && permission === '310',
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
  const assignmentQuery = listenerFor('todoItems', 'assignedToUserId');
  expect(assignmentQuery.source.constraints[0].value).toEqual(['tech', 'tech-company', 'tech-doc']);
  expect(listenerFor('todoItems')).toBeUndefined();
  expect(listenerFor('todoItems', 'boardMemberUserIds')).toBeUndefined();
  deliver(assignmentQuery, [own]);
  const boardQuery = listenerFor('todoBoards', 'memberUserIds');
  act(() => boardQuery.next({ docs: [dispatch], metadata: { fromCache: true } }));
  expect(listenerFor('todoItems', 'boardId')).toBeUndefined();
  deliver(boardQuery, [dispatch]);
  const boardTasks = listenerFor('todoItems', 'boardId');
  expect(boardTasks.source.constraints[1]).toEqual({ field: 'boardShared', comparison: '==', value: true });
  deliver(boardTasks, [team]);

  expect(screen.getByRole('button', { name: 'My To Do List (1)' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('Personal inspection')).toBeVisible();
  expect(screen.queryByText('Dispatch handoff')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Dispatch (1)' }));
  expect(screen.getByText('Dispatch handoff')).toBeVisible();
  expect(screen.queryByText('Personal inspection')).toBeNull();

  deliver(boardQuery, []);
  expect(boardTasks.stop).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'My To Do List (1)' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Dispatch handoff')).toBeNull();
  expect(screen.getByText('Personal inspection')).toBeVisible();
});

it('shows outgoing assignments separately and scopes board management to member boards', () => {
  renderTodos(true);
  expect(listenerFor('todoBoards')).toBeUndefined();
  expect(listenerFor('todoItems')).toBeUndefined();
  deliver(listenerFor('todoBoards', 'memberUserIds'), [dispatch]);
  deliver(listenerFor('todoItems', 'assignedToUserId'), [own]);
  deliver(listenerFor('todoItems', 'assignedByUserId'), [outgoing]);
  deliver(listenerFor('todoItems', 'boardId'), [team, unrelated]);

  expect(screen.getByRole('button', { name: 'My To Do List (1)' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('Customer handoff')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Assigned by Me (1)' }));
  expect(screen.getByText('Customer handoff')).toBeVisible();
  expect(screen.queryByText('Personal inspection')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Dispatch (1)' }));
  expect(screen.getByText('Dispatch handoff')).toBeVisible();
  expect(screen.queryByText('Customer handoff')).toBeNull();
  expect(screen.queryByText('Private handoff')).toBeNull();
});
