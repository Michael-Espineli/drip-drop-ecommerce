import React, { useContext, useEffect, useRef, useState } from 'react';
import { Description, Dialog, DialogPanel, DialogTitle } from '@headlessui/react';
import { collection, doc, getDocs, writeBatch } from 'firebase/firestore';
import toast from 'react-hot-toast';
import { v4 as uuidv4 } from 'uuid';
import { workspaceButtonClass } from '../../../components/workspace/workspaceStyles';
import { Context } from '../../../context/AuthContext';
import { TODO_ALL_BOARDS_PERMISSION_ID } from '../../../utils/companyPermissions';
import { companyTodoBoardSources } from '../../../utils/companyTodoAccess';
import { isActiveCompanyUser, sortCompanyUsersByName } from '../../../utils/companyUsers';
import { buildCustomerNote, customerNoteId } from '../../../utils/customerNotes';
import { TODO_LIST_FEATURE_FLAG_ID, TODO_SCOPE, todoBoardVisibleToUser, todoIsMine } from '../../../utils/models/TodoItem';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import TodoCreateFields from '../todo/TodoCreateFields';
import {
  buildTodoCreation,
  emptyTodoFields,
  normalizeTodoBoard,
  prepareTodoDetails,
  todoCompanyUserOption,
} from '../todo/todoCreation';

function CustomerNoteTodoDialog({ db, draft, companyUserId, companyUserDocId, canViewAllBoards, canViewTeam, onClose, onSaved }) {
  const { companyId, customerId, customerName, bodyOfWaterName, text, userId, authorName } = draft;
  const [ids] = useState(() => ({ note: customerNoteId(), todo: `todo_${uuidv4()}`, alert: `alert_${uuidv4()}` }));
  const [form, setForm] = useState(() => ({
    ...emptyTodoFields(),
    title: `Follow up with ${customerName || 'customer'}`,
    description: text,
  }));
  const [options, setOptions] = useState({ boards: [], users: [], error: false, loading: true });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let active = true;

    const loadOptions = async () => {
      const boardSources = companyTodoBoardSources({ db, companyId, userId, companyUserId, companyUserDocId, includeAll: canViewAllBoards });
      const [usersResult, ...boardResults] = await Promise.allSettled([
        canViewTeam ? getDocs(collection(db, 'companies', companyId, 'companyUsers')) : { docs: [] },
        ...boardSources.map(([, source]) => getDocs(source)),
      ]);
      if (!active) return;

      const boardDocs = boardResults.flatMap(result => result.status === 'fulfilled' ? result.value.docs : []);
      const boards = [...new Map(boardDocs.map(board => [board.id, board])).values()]
        .map(normalizeTodoBoard)
        .sort((left, right) => left.name.localeCompare(right.name));
      const users = usersResult.status === 'fulfilled'
        ? sortCompanyUsersByName(usersResult.value.docs.map(item => ({ ...item.data(), id: item.id }))
          .filter(isActiveCompanyUser)).map(todoCompanyUserOption)
        : [];
      setOptions({
        boards,
        users,
        error: boardResults.some(result => result.status === 'rejected') || usersResult.status === 'rejected',
        loading: false,
      });
    };

    loadOptions();
    return () => { active = false; };
  }, [canViewAllBoards, canViewTeam, companyId, companyUserId, companyUserDocId, db, userId]);

  const updateForm = (field, value) => {
    setError('');
    setForm(current => ({
      ...current,
      [field]: value,
      ...(field === 'scope' && value !== TODO_SCOPE.specific ? { assignedToUserId: '' } : {}),
    }));
  };

  const save = async (event) => {
    event.preventDefault();
    if (savingRef.current) return;

    const selectedBoard = options.boards.find(board => board.id === form.boardId);
    const details = prepareTodoDetails({
      form,
      companyUserOptions: options.users,
      currentUserAssignee: options.users.find(member => member.userId === userId) || {
        id: companyUserId || userId,
        userId,
        userName: authorName,
      },
      selectedBoard,
    });
    if (details.error) {
      setError(details.error);
      return;
    }

    const { todo, alert } = buildTodoCreation({
      todoId: ids.todo,
      alertId: ids.alert,
      companyId,
      form,
      details,
      relatedEntity: { type: 'customer', id: customerId, label: customerName },
      createdByUserId: userId,
      createdByName: authorName,
    });
    const memberIds = [userId, companyUserId, companyUserDocId];
    if (!canViewAllBoards && !todoIsMine(todo, memberIds) && !(selectedBoard && todoBoardVisibleToUser(selectedBoard, memberIds))) {
      setError('Assign the to-do to yourself or choose a board you belong to.');
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const batch = writeBatch(db);
      const note = buildCustomerNote({ ...draft, audience: 'office' }, ids.note);
      batch.set(doc(db, 'companies', companyId, 'customers', customerId, 'notes', note.id), note.payload);
      batch.set(doc(db, 'companies', companyId, 'todoItems', todo.id), todo);
      if (alert) batch.set(doc(db, 'companies', companyId, 'alerts', alert.id), alert);
      await batch.commit();
    } catch (saveError) {
      console.error('Failed to save office note and to-do:', saveError);
      setError(userFacingErrorMessage(saveError, 'Could not save the office note and to-do. Try again.'));
      return;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }

    toast.success('Office note and to-do added.');
    onSaved();
    onClose();
  };

  const close = () => {
    if (!savingRef.current) onClose();
  };

  return (
    <Dialog open onClose={close} autoFocus className="company-theme relative z-[100]">
      <div className="fixed inset-0 bg-slate-950/60" aria-hidden="true" />
      <div className="fixed inset-0 flex items-center justify-center p-3 sm:p-6">
        <DialogPanel className="w-full max-w-xl overflow-hidden rounded-lg bg-white shadow-2xl">
          <form onSubmit={save} className="flex max-h-[92dvh] flex-col">
            <div className="shrink-0 border-b border-slate-200 p-4 sm:px-5">
              <DialogTitle className="text-lg font-bold text-slate-950">Add Office Note and To-Do Item</DialogTitle>
              <p className="mt-1 break-words text-sm font-semibold text-slate-700">
                {[customerName, bodyOfWaterName].filter(Boolean).join(' · ')}
              </p>
              <Description className="mt-1 text-sm text-slate-600">
                Your original text will be saved as an Office note. Review the to-do details below.
              </Description>
            </div>
            <fieldset disabled={saving} className="min-h-0 min-w-0 space-y-4 overflow-y-auto p-4 sm:px-5">
              {options.loading && <p role="status" className="text-sm text-slate-500">Loading boards and team members…</p>}
              {options.error && <p className="text-sm text-slate-600">Some board or team options could not be loaded.</p>}
              <TodoCreateFields
                form={form}
                updateForm={updateForm}
                boards={options.boards}
                companyUserOptions={options.users}
                canAssignOthers={options.users.length > 0}
                idPrefix="customer-note-todo"
                focusTitle
              />
            </fieldset>
            <div className="shrink-0 space-y-2 border-t border-slate-200 p-4 sm:px-5">
              {error && <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" className={workspaceButtonClass({ tone: 'slate' })} onClick={close} disabled={saving}>Cancel</button>
                <button type="submit" disabled={saving} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50">
                  {saving ? 'Saving…' : 'Save Office Note and To-Do'}
                </button>
              </div>
            </div>
          </form>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

export default function CustomerNoteTodoButton({ db, draft, disabled, onSaved }) {
  const { user, recentlySelectedCompany, companyUserAccess, hasCompanyPermission, featureFlagsLoaded, isFeatureEnabled } = useContext(Context);
  const [confirmedDraft, setConfirmedDraft] = useState(null);

  if (!user?.uid || draft.companyId !== recentlySelectedCompany || !draft.customerId ||
      !featureFlagsLoaded || !isFeatureEnabled?.(TODO_LIST_FEATURE_FLAG_ID) || !hasCompanyPermission?.('12')) {
    return null;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setConfirmedDraft(draft)}
        disabled={disabled || !draft.text}
        className={workspaceButtonClass({ className: 'w-full justify-center' })}
      >
        Add Office note and To do item
      </button>
      {confirmedDraft && (
        <CustomerNoteTodoDialog
          db={db}
          draft={confirmedDraft}
          companyUserId={companyUserAccess?.companyUserId}
          companyUserDocId={companyUserAccess?.companyUserDocId}
          canViewAllBoards={hasCompanyPermission(TODO_ALL_BOARDS_PERMISSION_ID)}
          canViewTeam={hasCompanyPermission('260')}
          onClose={() => setConfirmedDraft(null)}
          onSaved={onSaved}
        />
      )}
    </>
  );
}
