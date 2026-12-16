import { serverTimestamp, Timestamp } from 'firebase/firestore';
import { getCompanyUserDisplayName } from '../../../utils/companyUsers';
import { TODO_PRIORITY, TODO_SCOPE, TODO_STATUS } from '../../../utils/models/TodoItem';

export const emptyTodoFields = () => ({
  title: '',
  description: '',
  boardId: '',
  scope: TODO_SCOPE.me,
  assignedToUserId: '',
  priority: TODO_PRIORITY.normal,
  dueAt: '',
  reminderEnabled: false,
  reminderAt: '',
});

export const normalizeTodoBoard = (boardDoc) => ({
  id: boardDoc.id,
  name: 'Untitled Board',
  memberUserIds: [],
  memberCompanyUserDocIds: [],
  memberNames: [],
  ...boardDoc.data(),
});

export const todoCompanyUserOption = (companyUser) => ({
  id: companyUser.id,
  userId: companyUser.userId || companyUser.id,
  userName: getCompanyUserDisplayName(companyUser),
  roleName: companyUser.roleName || '',
  status: companyUser.status || '',
});

export const timestampFromInput = (value) => {
  if (!value) return null;

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : Timestamp.fromDate(date);
};

export function prepareTodoDetails({ form, companyUserOptions, currentUserAssignee, selectedBoard }) {
  const title = form.title.trim();
  if (!title) return { error: 'Todo title is required.' };

  const assignee = form.scope === TODO_SCOPE.me
    ? currentUserAssignee
    : companyUserOptions.find((option) => option.userId === form.assignedToUserId);
  if (form.scope === TODO_SCOPE.me && !assignee) {
    return { error: 'Sign in before assigning a todo to yourself.' };
  }
  if (form.scope === TODO_SCOPE.specific && !assignee) {
    return { error: 'Choose a team member for a specific task.' };
  }
  if (form.scope === TODO_SCOPE.team && !selectedBoard) return { error: 'Choose the board to share this task with.' };
  if (form.boardId && !selectedBoard) return { error: 'Choose a valid board.' };

  const dueAt = timestampFromInput(form.dueAt);
  const reminderAt = timestampFromInput(form.reminderAt);
  if (form.reminderEnabled && !reminderAt && !dueAt) {
    return { error: 'Choose an alert time or due date for the reminder.' };
  }

  return { title, assignee, selectedBoard, dueAt, reminderAt };
}

export function buildTodoCreation({
  todoId, companyId, form, details, relatedEntity, createdByUserId, createdByName,
}) {
  const { title, selectedBoard, assignee, dueAt, reminderAt } = details;
  const boardShared = form.scope === TODO_SCOPE.team;
  const todo = {
    id: todoId,
    companyId,
    title,
    description: form.description.trim(),
    boardId: selectedBoard?.id || '',
    boardName: boardShared ? selectedBoard?.name || '' : '',
    status: TODO_STATUS.open,
    scope: form.scope,
    assignmentType: form.scope,
    boardShared,
    assignedByUserId: assignee ? createdByUserId : '',
    assignedToUserId: assignee?.userId || '',
    assignedToCompanyUserDocId: assignee?.id || '',
    assignedToName: assignee?.userName || '',
    priority: form.priority,
    dueAt,
    reminderEnabled: Boolean(form.reminderEnabled),
    reminderAt: form.reminderEnabled ? reminderAt || dueAt : null,
    relatedEntity,
    source: 'web',
    createdByUserId,
    createdByName,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  return todo;
}
