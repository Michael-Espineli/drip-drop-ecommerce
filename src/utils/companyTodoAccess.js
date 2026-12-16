import { collection, getDocsFromServer, onSnapshot, query, where } from 'firebase/firestore';

const boardMemberFields = [
  'memberUserIds', 'memberCompanyUserDocIds', 'boardMemberUserIds',
  'boardMemberCompanyUserDocIds', 'boardMemberCompanyUserIds',
];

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

export function companyTodoBoardSources({ db, companyId, userId, companyUserId, companyUserDocId }) {
  const boards = collection(db, 'companies', companyId, 'todoBoards');

  const ids = todoIdentityIds({ userId, companyUserId, companyUserDocId });
  return boardMemberFields.map(field => [field, query(boards, where(field, 'array-contains-any', ids))]);
}

const privateTodoSources = (todos, identity) => [
  ['assignedTo', query(todos, where('assignedToUserId', 'in', todoIdentityIds(identity)))],
  ['assignedBy', query(todos, where('assignedByUserId', '==', identity.userId))],
];
const sharedTodoSource = (todos, boardId) => query(todos, where('boardId', '==', boardId), where('boardShared', '==', true));
const uniqueDocs = docs => [...new Map(docs.map(doc => [doc.id, doc])).values()];

export async function readCompanyTodos({ db, companyId, sharedOnly = false, ...identity }) {
  if (!companyId || !identity.userId) return [];
  const todos = collection(db, 'companies', companyId, 'todoItems');
  const readSources = async sources => uniqueDocs((await Promise.all(sources.map(source => getDocsFromServer(source)))).flatMap(snapshot => snapshot.docs));
  const [boards, privateTodos] = await Promise.all([
    readSources(companyTodoBoardSources({ db, companyId, ...identity }).map(([, source]) => source)),
    sharedOnly ? [] : readSources(privateTodoSources(todos, identity).map(([, source]) => source)),
  ]);
  const shared = await readSources(boards.map(board => sharedTodoSource(todos, board.id)));
  return uniqueDocs([...privateTodos, ...shared]);
}

export function listenCompanyTodos({
  db, companyId, userId, companyUserId, companyUserDocId,
  onTodos, onBoards = () => {}, onError = () => {},
}) {
  if (!companyId || !userId) {
    onTodos([]);
    onBoards([]);
    return () => {};
  }

  const todos = collection(db, 'companies', companyId, 'todoItems');
  const identity = { userId, companyUserId, companyUserDocId };
  const boardSources = companyTodoBoardSources({ db, companyId, ...identity });
  const stops = [];
  const boardStops = new Map();
  const todoBuckets = new Map();
  const boardBuckets = new Map();
  let active = true;

  const merge = buckets => uniqueDocs([...buckets.values()].flat());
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
    const visibleIds = new Set(boards.map(board => board.id));
    for (const [id, stop] of boardStops) {
      if (visibleIds.has(id)) continue;
      stop();
      boardStops.delete(id);
      todoBuckets.delete(`board:${id}`);
    }
    for (const board of boards) {
      if (boardStops.has(board.id)) continue;
      boardStops.set(board.id, listenTodos(`board:${board.id}`, sharedTodoSource(todos, board.id)));
    }
    onBoards(boards);
    emitTodos();
  };

  for (const [key, source] of privateTodoSources(todos, identity)) stops.push(listenTodos(key, source));

  boardSources.forEach(([key, source]) => {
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
  });

  return () => {
    active = false;
    stops.forEach(stop => stop());
    boardStops.forEach(stop => stop());
  };
}
