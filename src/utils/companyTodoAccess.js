import { collection, onSnapshot, query, where } from 'firebase/firestore';

const boardMemberFields = [
  'memberUserIds', 'memberCompanyUserDocIds', 'boardMemberUserIds',
  'boardMemberCompanyUserDocIds', 'boardMemberCompanyUserIds',
];
const assigneeFields = ['assignedToUserId', 'assignedToCompanyUserDocId', 'assignedTechId', 'techId'];

const todoIdentityIds = ({ userId, companyUserId, companyUserDocId }) => (
  [...new Set([userId, companyUserId, companyUserDocId].filter(Boolean))]
);

const listenServerSnapshot = (source, onChange, onError) => onSnapshot(
  source,
  { includeMetadataChanges: true },
  snapshot => {
    if (!snapshot.metadata?.fromCache) onChange(snapshot);
  },
  onError,
);

export function companyTodoBoardSources({ db, companyId, userId, companyUserId, companyUserDocId, includeAll }) {
  const boards = collection(db, 'companies', companyId, 'todoBoards');
  if (includeAll) return [['all', boards]];

  const ids = todoIdentityIds({ userId, companyUserId, companyUserDocId });
  return boardMemberFields.map(field => [field, query(boards, where(field, 'array-contains-any', ids))]);
}

export function listenCompanyTodos({
  db, companyId, userId, companyUserId, companyUserDocId, includeAll = false,
  onTodos, onBoards = () => {}, onError = () => {},
}) {
  if (!companyId || !userId) {
    onTodos([]);
    onBoards([]);
    return () => {};
  }

  const ids = todoIdentityIds({ userId, companyUserId, companyUserDocId });
  const todos = collection(db, 'companies', companyId, 'todoItems');
  const boardSources = companyTodoBoardSources({ db, companyId, userId, companyUserId, companyUserDocId, includeAll });
  const stops = [];
  const boardStops = new Map();
  const todoBuckets = new Map();
  const boardBuckets = new Map();
  let active = true;

  const merge = buckets => [...new Map([...buckets.values()].flat().map(doc => [doc.id, doc])).values()];
  const emitTodos = () => onTodos(merge(todoBuckets));

  const listenTodos = (key, source) => {
    let listening = true;
    const stop = listenServerSnapshot(source, snapshot => {
      if (!active || !listening) return;
      todoBuckets.set(key, snapshot.docs);
      emitTodos();
    }, error => {
      if (!active || !listening) return;
      todoBuckets.delete(key);
      emitTodos();
      onError(error);
    });
    return () => {
      listening = false;
      stop();
    };
  };

  const updateBoards = () => {
    const boards = merge(boardBuckets);
    if (!includeAll) {
      const visibleIds = new Set(boards.map(board => board.id));
      for (const [id, stop] of boardStops) {
        if (visibleIds.has(id)) continue;
        stop();
        boardStops.delete(id);
        todoBuckets.delete(`board:${id}`);
      }
      for (const board of boards) {
        if (boardStops.has(board.id)) continue;
        const source = query(todos, where('boardId', '==', board.id));
        boardStops.set(board.id, listenTodos(`board:${board.id}`, source));
      }
    }
    onBoards(boards);
    emitTodos();
  };

  if (includeAll) {
    stops.push(listenTodos('all', todos));
  } else {
    for (const field of assigneeFields) {
      stops.push(listenTodos(field, query(todos, where(field, 'in', ids))));
    }
    stops.push(listenTodos('personal', query(todos, where('scope', '==', 'me'), where('createdByUserId', '==', userId))));
  }

  for (const [key, source] of boardSources) {
    stops.push(listenServerSnapshot(source, snapshot => {
      if (!active) return;
      boardBuckets.set(key, snapshot.docs);
      updateBoards();
    }, error => {
      if (!active) return;
      boardBuckets.delete(key);
      updateBoards();
      onError(error);
    }));
  }

  return () => {
    active = false;
    stops.forEach(stop => stop());
    boardStops.forEach(stop => stop());
  };
}
