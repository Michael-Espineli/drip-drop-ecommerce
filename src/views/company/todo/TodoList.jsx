import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader';
import { displayReferenceValue } from '../../../utils/displayReferences';
import { userFacingErrorMessage } from '../../../utils/permissionErrors';
import { listenCompanyTodos } from "../../../utils/companyTodoAccess";
import TodoCreateFields from "./TodoCreateFields";
import {
  buildTodoCreation,
  emptyTodoFields,
  normalizeTodoBoard,
  prepareTodoDetails,
  timestampFromInput,
  todoCompanyUserOption,
} from "./todoCreation";
import React, { useContext, useEffect, useMemo, useState } from "react";
import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";
import toast from "react-hot-toast";
import { FaBell, FaCheckCircle, FaEdit, FaExclamationTriangle, FaPlus, FaRegCircle, FaSave, FaSearch, FaTasks, FaTimes, FaUserCheck, FaUsers } from "react-icons/fa";
import { MdArchive, MdHistory, MdOutlineSchedule } from "react-icons/md";
import { Link, useSearchParams } from "react-router-dom";
import { db } from "../../../utils/config";
import { Context } from "../../../context/AuthContext";
import { MANAGE_TODO_BOARDS_PERMISSION_ID } from "../../../utils/companyPermissions";
import { salesCollectionNames } from "../../../utils/models/Sales";
import { compareCompanyUsersByName, sortCompanyUsersByName } from "../../../utils/companyUsers";
import {
  TODO_DONE_BOARD_LOOKBACK_DAYS,
  TODO_PRIORITY,
  TODO_PRIORITY_LABELS,
  TODO_RELATED_ENTITY_TYPES,
  TODO_SCOPE,
  TODO_STATUS,
  TODO_STATUS_LABELS,
  compareTodosByUrgency,
  defaultTodoHistoryDateRange,
  dateTimeInputValue,
  formatShortDateTime,
  normalizeTodo,
  todoAssigneeIds,
  todoAssignedByUser,
  todoBoardMemberIds,
  todoBoardVisibleToUser,
  todoCompletedInDateRange,
  todoDueState,
  todoIsMine,
  todoIsOpen,
  todoNeedsAttention,
  todoRelatedRecordPath,
  todoUserIdSet,
} from "../../../utils/models/TodoItem";

const filters = [
  { id: "open", label: "Open" },
  { id: "team", label: "Team" },
  { id: "done", label: "Done" },
];

const BOARD_FILTER_MINE = "mine";
const BOARD_FILTER_ALL = "all";
const BOARD_FILTER_ASSIGNED_BY = "assigned-by";

const boardColumns = [
  {
    id: TODO_STATUS.open,
    label: "To Do",
    helper: "Ready to pick up",
    accent: "bg-slate-500",
    header: "bg-slate-100 text-slate-700",
  },
  {
    id: TODO_STATUS.inProgress,
    label: "In Progress",
    helper: "Work in motion",
    accent: "bg-blue-600",
    header: "bg-blue-50 text-blue-700",
  },
  {
    id: TODO_STATUS.done,
    label: "Done",
    helper: "Recently completed",
    accent: "bg-emerald-600",
    header: "bg-emerald-50 text-emerald-700",
  },
];

const compact = (values) => values.map((value) => String(value || "").trim()).filter(Boolean);

const fullAddress = (address = {}) => (
  compact([address.streetAddress, address.city, address.state, address.zip]).join(", ")
);

const customerName = (data = {}, fallback = "") => {
  if (data.displayAsCompany) return data.company || data.companyName || fallback;
  return compact([data.firstName, data.lastName]).join(" ") || data.company || data.companyName || fallback;
};

const moneyFromCents = (value) => {
  const cents = Number(value || 0);
  if (!cents) return "";
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
};

const relatedEntityPickerConfig = {
  customer: {
    getRef: (companyId) => collection(db, "companies", companyId, "customers"),
    label: (data, id) => customerName(data, id),
    subtitle: (data) => compact([data.email, data.phoneNumber, data.active === false ? "Inactive" : "Active"]).join(" | "),
  },
  serviceLocation: {
    getRef: (companyId) => collection(db, "companies", companyId, "serviceLocations"),
    label: (data, id) => data.nickName || fullAddress(data.address) || data.customerName || id,
    subtitle: (data) => compact([data.customerName, fullAddress(data.address)]).join(" | "),
  },
  bodyOfWater: {
    getRef: (companyId) => collection(db, "companies", companyId, "bodiesOfWater"),
    label: (data, id) => data.name || data.bodyOfWaterName || data.poolName || data.nickName || data.type || id,
    subtitle: (data) => compact([data.customerName, data.type, data.status]).join(" | "),
  },
  equipment: {
    getRef: (companyId) => collection(db, "companies", companyId, "equipment"),
    label: (data, id) => compact([data.make, data.model]).join(" ") || data.name || data.type || id,
    subtitle: (data) => compact([data.customerName, data.serviceLocationName, data.type, data.status]).join(" | "),
  },
  job: {
    getRef: (companyId) => collection(db, "companies", companyId, "workOrders"),
    label: (data, id) => data.internalId || data.type || data.description || id,
    subtitle: (data) => compact([data.customerName, data.operationStatus, data.billingStatus]).join(" | "),
  },
  repairRequest: {
    getRef: (companyId) => collection(db, "companies", companyId, "repairRequests"),
    label: (data, id) => data.description || data.customerName || id,
    subtitle: (data) => compact([data.customerName, data.status, data.requesterName || data.userName, data.equipmentName]).join(" | "),
  },
  invoice: {
    getRef: (companyId) => query(collection(db, salesCollectionNames.invoices), where("companyId", "==", companyId)),
    label: (data, id) => data.invoiceNumber || data.internalId || data.name || `Invoice ${id}`,
    subtitle: (data) => compact([data.customerName, data.status, moneyFromCents(data.totalAmountCents)]).join(" | "),
  },
  todo: {
    getRef: (companyId) => collection(db, "companies", companyId, "todoItems"),
    label: (data, id) => data.title || data.name || id,
    subtitle: (data) => compact([data.assignedToName || "Team task", data.status, data.priority]).join(" | "),
  },
};

const normalizeRelatedEntityOptionFromData = (type, id, data = {}) => {
  const config = relatedEntityPickerConfig[type];
  const label = config.label(data, id);
  const subtitle = config.subtitle(data, id);

  return {
    id,
    type,
    label,
    subtitle,
    searchText: compact([id, label, subtitle]).join(" ").toLowerCase(),
  };
};

const normalizeRelatedEntityOption = (type, itemDoc) => (
  normalizeRelatedEntityOptionFromData(type, itemDoc.id, itemDoc.data())
);

const emptyTodoForm = () => ({
  ...emptyTodoFields(),
  relatedEntityType: "",
  relatedEntityId: "",
  relatedEntityLabel: "",
});

const emptyBoardForm = () => ({
  name: "",
  memberUserIds: [],
});

const makeId = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

const todoBoardId = (todo = {}) => String(todo.boardId || "").trim();

const todoMatchesBoardFilter = (todo, selectedBoardId, userIds, userId) => {
  const boardId = todoBoardId(todo);

  if (selectedBoardId === BOARD_FILTER_ALL) return true;
  if (selectedBoardId === BOARD_FILTER_MINE) return todoIsMine(todo, userIds);
  if (selectedBoardId === BOARD_FILTER_ASSIGNED_BY) return todoAssignedByUser(todo, userId) && !todoIsMine(todo, userIds);

  return todo.boardShared === true && boardId === selectedBoardId;
};

const todoBoardName = (todo, boardById) => {
  const boardId = todoBoardId(todo);
  if (!boardId) return "No board";

  return boardById.get(boardId)?.name || todo.boardName || "Unknown board";
};

const todoColumnId = (todo = {}) => {
  if (todo.status === TODO_STATUS.done || todo.status === TODO_STATUS.archived) return TODO_STATUS.done;
  if (todo.status === TODO_STATUS.inProgress) return TODO_STATUS.inProgress;
  return TODO_STATUS.open;
};

const todoIssueKey = () => "Task";

const memberSummary = (board = {}) => {
  const names = Array.isArray(board.memberNames) ? board.memberNames.filter(Boolean) : [];
  if (names.length === 0) return "No users selected";
  if (names.length <= 2) return names.join(", ");

  return `${names.slice(0, 2).join(", ")} +${names.length - 2}`;
};

const buildTodoEditForm = (todo, currentUserIds, companyUserOptions) => {
  const assigneeIds = todoAssigneeIds(todo);
  const assignee = companyUserOptions.find(({ id, userId }) => assigneeIds.includes(id) || assigneeIds.includes(userId));
  const scope = assigneeIds.length || todo.scope === TODO_SCOPE.me
    ? (todoIsMine(todo, currentUserIds) ? TODO_SCOPE.me : TODO_SCOPE.specific)
    : (todo.scope || TODO_SCOPE.team);
  return {
    title: todo.title || "",
    description: todo.description || "",
    boardId: todoBoardId(todo),
    status: todo.status || TODO_STATUS.open,
    scope,
    assignedToUserId: assignee?.userId || assigneeIds[0] || "",
    priority: todo.priority || TODO_PRIORITY.normal,
    dueAt: dateTimeInputValue(todo.dueAt),
    reminderEnabled: Boolean(todo.reminderEnabled),
    reminderAt: dateTimeInputValue(todo.reminderAt),
  };
};

const dueTone = (state) => {
  const tones = {
    overdue: "border-rose-200 bg-rose-50 text-rose-700",
    today: "border-amber-200 bg-amber-50 text-amber-700",
    upcoming: "border-blue-200 bg-blue-50 text-blue-700",
    complete: "border-emerald-200 bg-emerald-50 text-emerald-700",
    none: "border-slate-200 bg-slate-50 text-slate-600",
  };

  return tones[state] || tones.none;
};

const dueLabel = (todo) => {
  const state = todoDueState(todo);

  if (state === "none") return "No due date";
  if (state === "complete") return "Complete";
  if (state === "overdue") return `Overdue ${formatShortDateTime(todo.dueAt)}`;
  if (state === "today") return `Due today ${formatShortDateTime(todo.dueAt)}`;
  return `Due ${formatShortDateTime(todo.dueAt)}`;
};

const assignmentLabel = (todo, currentUserIds) => {
  if (todoIsMine(todo, currentUserIds)) return "Assigned to me";
  if (todo.scope === TODO_SCOPE.team) return "Team task";
  return `Assigned to ${todo.assignedToName || "Unassigned"}`;
};

const priorityTone = (priority) => {
  const tones = {
    urgent: "border-rose-200 bg-rose-50 text-rose-700",
    high: "border-amber-200 bg-amber-50 text-amber-700",
    normal: "border-slate-200 bg-slate-50 text-slate-600",
    low: "border-emerald-200 bg-emerald-50 text-emerald-700",
  };

  return tones[priority] || tones.normal;
};

const StatCard = ({ icon: Icon, label, value, helper, tone = "slate" }) => {
  const tones = {
    slate: "border-slate-300 bg-slate-50 text-slate-600",
    blue: "border-blue-300 bg-blue-50 text-blue-700",
    amber: "border-amber-300 bg-amber-50 text-amber-700",
    rose: "border-rose-300 bg-rose-50 text-rose-700",
    emerald: "border-emerald-300 bg-emerald-50 text-emerald-700",
  };

  return (
    <div className="rounded-md border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-bold uppercase tracking-wide text-slate-500">{label}</p>
          <p className="mt-2 text-2xl font-bold text-slate-950">{value}</p>
        </div>
        <span className={`rounded-md border p-2 ${tones[tone] || tones.slate}`}>
          <Icon className="h-5 w-5" />
        </span>
      </div>
      {helper && <p className="mt-3 text-sm text-slate-500">{helper}</p>}
    </div>
  );
};

const TodoList = () => {
  const {
    recentlySelectedCompany,
    user,
    dataBaseUser,
    companyUserAccess,
    name,
    hasCompanyPermission,
  } = useContext(Context);
  const [searchParams, setSearchParams] = useSearchParams();
  const [todoItems, setTodoItems] = useState([]);
  const [todoBoards, setTodoBoards] = useState([]);
  const [companyUsers, setCompanyUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingBoard, setSavingBoard] = useState(false);
  const [savingTodoEdit, setSavingTodoEdit] = useState(false);
  const [filter, setFilter] = useState("open");
  const [selectedBoardId, setSelectedBoardId] = useState(BOARD_FILTER_MINE);
  const [searchTerm, setSearchTerm] = useState("");
  const [createTodoModalOpen, setCreateTodoModalOpen] = useState(false);
  const [boardModalOpen, setBoardModalOpen] = useState(false);
  const [form, setForm] = useState(emptyTodoForm);
  const [boardForm, setBoardForm] = useState(emptyBoardForm);
  const [editingBoardId, setEditingBoardId] = useState("");
  const [selectedTodoId, setSelectedTodoId] = useState("");
  const [editForm, setEditForm] = useState(null);
  const [relatedEntityOptions, setRelatedEntityOptions] = useState([]);
  const [relatedEntityLoading, setRelatedEntityLoading] = useState(false);
  const [relatedEntitySearch, setRelatedEntitySearch] = useState("");

  const canManageBoards = hasCompanyPermission(MANAGE_TODO_BOARDS_PERMISSION_ID);
  const canEditBoard = board => Boolean(board && (canManageBoards || board.createdByUserId === user?.uid));

  useEffect(() => {
    setSelectedBoardId(BOARD_FILTER_MINE);
    setFilter("open");
    setSelectedTodoId("");
    setEditForm(null);
    setTodoItems([]);
    setTodoBoards([]);
    setCompanyUsers([]);
    setSearchTerm("");
    setCreateTodoModalOpen(false);
    setBoardModalOpen(false);
    setForm(emptyTodoForm());
    setBoardForm(emptyBoardForm());
    setEditingBoardId("");
    setRelatedEntitySearch("");
  }, [recentlySelectedCompany, user?.uid]);

  useEffect(() => {
    if (!recentlySelectedCompany || !user?.uid) {
      setTodoItems([]);
      setTodoBoards([]);
      setCompanyUsers([]);
      setLoading(false);
      return undefined;
    }

    setLoading(true);

    const unsubscribeTodos = listenCompanyTodos({
      db, companyId: recentlySelectedCompany, userId: user?.uid,
      companyUserId: companyUserAccess?.companyUserId,
      companyUserDocId: companyUserAccess?.companyUserDocId,
      onTodos: docs => { setTodoItems(docs.map(normalizeTodo)); setLoading(false); },
      onBoards: docs => setTodoBoards(docs.map(normalizeTodoBoard).sort((a, b) => a.name.localeCompare(b.name))),
      onError: error => { console.error("Todo access failed", error); setLoading(false); },
    });
    const unsubscribeUsers = onSnapshot(
      hasCompanyPermission("260") ? collection(db, "companies", recentlySelectedCompany, "companyUsers")
        : query(collection(db, "companies", recentlySelectedCompany, "companyUsers"), where("userId", "==", user.uid)),
      (snapshot) => {
        setCompanyUsers(sortCompanyUsersByName(snapshot.docs.map((userDoc) => ({
          id: userDoc.id,
          ...userDoc.data(),
        }))));
      },
      (error) => {
        console.error("Error loading company users:", error);
      }
    );

    return () => {
      unsubscribeTodos();
      unsubscribeUsers();
    };
  }, [recentlySelectedCompany, user?.uid, companyUserAccess?.companyUserId, companyUserAccess?.companyUserDocId, hasCompanyPermission]);

  useEffect(() => {
    if (!createTodoModalOpen) return undefined;

    const originalOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !saving) {
        setCreateTodoModalOpen(false);
      }
    };

    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [createTodoModalOpen, saving]);

  useEffect(() => {
    if (!boardModalOpen) return undefined;

    const originalOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !savingBoard) {
        setBoardModalOpen(false);
        setBoardForm(emptyBoardForm());
        setEditingBoardId("");
      }
    };

    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [boardModalOpen, savingBoard]);

  const companyUserOptions = useMemo(() => companyUsers
    .map(todoCompanyUserOption)
    .sort(compareCompanyUsersByName), [companyUsers]);

  const currentUserAssignee = useMemo(() => {
    if (!user?.uid) return null;

    return companyUserOptions.find((option) => option.userId === user.uid || option.id === user.uid) || {
      id: user.uid,
      userId: user.uid,
      userName: name || user.email || "Me",
      roleName: "",
      status: "",
    };
  }, [companyUserOptions, name, user?.email, user?.uid]);

  const currentTodoUserIds = useMemo(() => todoUserIdSet([
    user?.uid,
    user?.id,
    dataBaseUser?.id,
    dataBaseUser?.uid,
    dataBaseUser?.userId,
    companyUserAccess?.uid,
    companyUserAccess?.userId,
    companyUserAccess?.companyUserId,
    companyUserAccess?.companyUserDocId,
    currentUserAssignee?.id,
    currentUserAssignee?.userId,
  ]), [
    companyUserAccess?.companyUserId,
    companyUserAccess?.companyUserDocId,
    companyUserAccess?.uid,
    companyUserAccess?.userId,
    currentUserAssignee?.id,
    currentUserAssignee?.userId,
    dataBaseUser?.id,
    dataBaseUser?.uid,
    dataBaseUser?.userId,
    user?.id,
    user?.uid,
  ]);

  const visibleTodoBoards = useMemo(() => (
    todoBoards.filter((board) => todoBoardVisibleToUser(board, currentTodoUserIds))
  ), [currentTodoUserIds, todoBoards]);

  const visibleTodoBoardIds = useMemo(() => (
    new Set(visibleTodoBoards.map((board) => board.id))
  ), [visibleTodoBoards]);

  const visibleTodoItems = useMemo(() => todoItems.filter((todo) => (
    todoIsMine(todo, currentTodoUserIds) || todoAssignedByUser(todo, user?.uid) ||
    (todo.boardShared === true && visibleTodoBoardIds.has(todoBoardId(todo)))
  )), [currentTodoUserIds, todoItems, user?.uid, visibleTodoBoardIds]);

  const boardById = useMemo(() => (
    new Map(visibleTodoBoards.map((board) => [board.id, board]))
  ), [visibleTodoBoards]);

  const recentDoneRange = useMemo(() => defaultTodoHistoryDateRange(), []);

  const todoHistoryLink = useMemo(() => (
    `/company/todo-history?start=${recentDoneRange.startInput}&end=${recentDoneRange.endInput}`
  ), [recentDoneRange.endInput, recentDoneRange.startInput]);

  const boardScopedTodos = useMemo(() => (
    visibleTodoItems.filter((todo) => todoMatchesBoardFilter(todo, selectedBoardId, currentTodoUserIds, user?.uid))
  ), [currentTodoUserIds, selectedBoardId, user?.uid, visibleTodoItems]);

  const boardCounts = useMemo(() => {
    const counts = {
      all: 0,
      mine: 0,
      assignedBy: 0,
      byBoard: {},
    };

    visibleTodoItems.forEach((todo) => {
      if (!todoIsOpen(todo)) return;

      counts.all += 1;
      if (todoIsMine(todo, currentTodoUserIds)) counts.mine += 1;
      else if (todoAssignedByUser(todo, user?.uid)) counts.assignedBy += 1;
      if (todo.boardShared !== true) return;
      const boardId = todoBoardId(todo);

      counts.byBoard[boardId] = (counts.byBoard[boardId] || 0) + 1;
    });

    return counts;
  }, [currentTodoUserIds, user?.uid, visibleTodoItems]);

  const selectedTodo = useMemo(() => (
    visibleTodoItems.find((todo) => todo.id === selectedTodoId) || null
  ), [selectedTodoId, visibleTodoItems]);
  const canEditAssignment = Boolean(selectedTodo?.boardShared || todoAssignedByUser(selectedTodo || {}, user?.uid));
  const linkedRecordPath = todoRelatedRecordPath(selectedTodo || {});
  const detailsModalOpen = Boolean(selectedTodo && editForm);

  const linkedTodoId = searchParams.get("todoId");
  useEffect(() => {
    if (!linkedTodoId) return;
    const linkedTodo = visibleTodoItems.find(todo => todo.id === linkedTodoId);
    if (!linkedTodo) return;

    setSelectedTodoId(linkedTodo.id);
    setEditForm(buildTodoEditForm(linkedTodo, currentTodoUserIds, companyUserOptions));
    setSearchParams(current => {
      const next = new URLSearchParams(current);
      next.delete("todoId");
      return next;
    }, { replace: true });
  }, [companyUserOptions, currentTodoUserIds, linkedTodoId, setSearchParams, visibleTodoItems]);

  useEffect(() => {
    if (
      !loading &&
      selectedBoardId !== BOARD_FILTER_MINE &&
      selectedBoardId !== BOARD_FILTER_ALL &&
      selectedBoardId !== BOARD_FILTER_ASSIGNED_BY &&
      !visibleTodoBoards.some((board) => board.id === selectedBoardId)
    ) {
      setSelectedBoardId(BOARD_FILTER_MINE);
      setFilter("open");
    }
  }, [loading, selectedBoardId, visibleTodoBoards]);

  useEffect(() => {
    const config = relatedEntityPickerConfig[form.relatedEntityType];

    if (!recentlySelectedCompany || !config) {
      setRelatedEntityOptions([]);
      setRelatedEntityLoading(false);
      return undefined;
    }

    if (form.relatedEntityType === "todo") {
      setRelatedEntityLoading(false);
      setRelatedEntityOptions(visibleTodoItems
        .map((todo) => normalizeRelatedEntityOptionFromData("todo", todo.id, todo))
        .sort((left, right) => left.label.localeCompare(right.label)));
      return undefined;
    }

    let isActive = true;
    setRelatedEntityLoading(true);
    setRelatedEntityOptions([]);

    getDocs(config.getRef(recentlySelectedCompany))
      .then((snapshot) => {
        if (!isActive) return;

        setRelatedEntityOptions(snapshot.docs
          .map((itemDoc) => normalizeRelatedEntityOption(form.relatedEntityType, itemDoc))
          .sort((left, right) => left.label.localeCompare(right.label)));
      })
      .catch((error) => {
        console.error("Error loading related record options:", error);
        if (isActive) {
          setRelatedEntityOptions([]);
          toast.error("Failed to load record picker options.");
        }
      })
      .finally(() => {
        if (isActive) setRelatedEntityLoading(false);
      });

    return () => {
      isActive = false;
    };
  }, [form.relatedEntityType, recentlySelectedCompany, visibleTodoItems]);

  useEffect(() => {
    if (selectedTodoId && !selectedTodo) {
      setSelectedTodoId("");
      setEditForm(null);
    }
  }, [selectedTodo, selectedTodoId]);

  useEffect(() => {
    if (!detailsModalOpen) return undefined;

    const originalOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape" && !savingTodoEdit) {
        setSelectedTodoId("");
        setEditForm(null);
      }
    };

    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [detailsModalOpen, savingTodoEdit]);

  const stats = useMemo(() => {
    const openItems = boardScopedTodos.filter(todoIsOpen);
    const attentionItems = openItems.filter((todo) => todoNeedsAttention(todo));

    return {
      open: openItems.length,
      team: openItems.filter((todo) => todo.scope === TODO_SCOPE.team).length,
      assigned: openItems.filter((todo) => todo.scope === TODO_SCOPE.specific || todo.scope === TODO_SCOPE.me).length,
      attention: attentionItems.length,
    };
  }, [boardScopedTodos]);

  const filteredTodos = useMemo(() => {
    const search = searchTerm.trim().toLowerCase();

    return boardScopedTodos
      .filter((todo) => {
        if (filter === "open" && !todoIsOpen(todo)) return false;
        if (filter === "done" && !todoCompletedInDateRange(todo, recentDoneRange.startDate, recentDoneRange.endDate)) return false;
        if (filter === "team" && (todo.scope !== TODO_SCOPE.team || !todoIsOpen(todo))) return false;

        if (!search) return true;

        return [
          todo.title,
          todo.description,
          todo.assignedToName,
          todoBoardName(todo, boardById),
          todo.relatedEntity?.type,
          todo.relatedEntity?.id,
          todo.relatedEntity?.label,
        ].some((value) => String(value || "").toLowerCase().includes(search));
      })
      .sort(compareTodosByUrgency);
  }, [boardById, boardScopedTodos, filter, recentDoneRange.endDate, recentDoneRange.startDate, searchTerm]);

  const selectedBoardLabel = useMemo(() => {
    if (selectedBoardId === BOARD_FILTER_MINE) return "My To Do List";
    if (selectedBoardId === BOARD_FILTER_ALL) return "Accessible To Do Items";
    if (selectedBoardId === BOARD_FILTER_ASSIGNED_BY) return "Assigned by Me";
    return boardById.get(selectedBoardId)?.name || "Board";
  }, [boardById, selectedBoardId]);

  const selectedEditableBoard = useMemo(() => {
    return boardById.get(selectedBoardId) || null;
  }, [boardById, selectedBoardId]);

  const kanbanColumns = useMemo(() => boardColumns.map((column) => ({
    ...column,
    todos: filteredTodos.filter((todo) => todoColumnId(todo) === column.id),
  })), [filteredTodos]);

  const visibleRelatedEntityOptions = useMemo(() => {
    const terms = relatedEntitySearch.trim().toLowerCase().split(/\s+/).filter(Boolean);

    if (!terms.length) return relatedEntityOptions.slice(0, 30);

    return relatedEntityOptions
      .filter((option) => terms.every((term) => option.searchText.includes(term)))
      .slice(0, 30);
  }, [relatedEntityOptions, relatedEntitySearch]);

  const selectedRelatedEntity = useMemo(() => (
    relatedEntityOptions.find((option) => option.id === form.relatedEntityId) || null
  ), [form.relatedEntityId, relatedEntityOptions]);

  const openCreateTodoModal = () => {
    setForm((current) => ({ ...current, boardId: selectedEditableBoard?.id || "", scope: selectedEditableBoard ? TODO_SCOPE.team : TODO_SCOPE.me }));
    setCreateTodoModalOpen(true);
  };

  const selectBoard = (boardId) => {
    setSelectedBoardId(boardId);
    if (filter === "team" && boardId !== BOARD_FILTER_ALL) setFilter("open");
  };

  const updateForm = (field, value) => {
    setForm((current) => ({
      ...current,
      [field]: value,
      ...(field === "scope" && value !== TODO_SCOPE.specific ? { assignedToUserId: "" } : {}),
      ...(field === "relatedEntityType" ? { relatedEntityId: "", relatedEntityLabel: "" } : {}),
    }));
  };

  const updateRelatedEntityType = (value) => {
    setRelatedEntitySearch("");
    updateForm("relatedEntityType", value);
  };

  const selectRelatedEntity = (option) => {
    setForm((current) => ({
      ...current,
      relatedEntityId: option.id,
      relatedEntityLabel: option.label,
    }));
  };

  const updateBoardForm = (field, value) => {
    setBoardForm((current) => ({
      ...current,
      [field]: value,
    }));
  };

  const toggleBoardMember = (memberUserId) => {
    setBoardForm((current) => {
      const selected = current.memberUserIds.includes(memberUserId);

      return {
        ...current,
        memberUserIds: selected
          ? current.memberUserIds.filter((userId) => userId !== memberUserId)
          : [...current.memberUserIds, memberUserId],
      };
    });
  };

  const resetBoardForm = () => {
    setBoardForm(emptyBoardForm());
    setEditingBoardId("");
  };

  const openCreateBoardModal = () => {
    resetBoardForm();
    if (user?.uid) setBoardForm({ ...emptyBoardForm(), memberUserIds: [user.uid] });
    setBoardModalOpen(true);
  };

  const startEditBoard = (board) => {
    if (!canEditBoard(board)) return;

    const memberIds = new Set(todoBoardMemberIds(board));
    setEditingBoardId(board.id);
    setBoardForm({
      name: board.name || "",
      memberUserIds: companyUserOptions
        .filter(({ id, userId }) => memberIds.has(id) || memberIds.has(userId))
        .map(({ userId }) => userId),
    });
    setBoardModalOpen(true);
  };

  const closeBoardModal = () => {
    if (savingBoard) return;
    setBoardModalOpen(false);
    resetBoardForm();
  };

  const saveBoard = async (event) => {
    event.preventDefault();

    if (!recentlySelectedCompany || !user) {
      toast.error("Select a company before saving a board.");
      return;
    }

    const boardName = boardForm.name.trim();
    if (!boardName) {
      toast.error("Board name is required.");
      return;
    }

    const selectedMembers = companyUserOptions.filter((option) => boardForm.memberUserIds.includes(option.userId));
    const boardId = editingBoardId || makeId("board");
    const previousBoard = boardById.get(editingBoardId);
    const editableIds = new Set(companyUserOptions.flatMap(({ id, userId }) => [id, userId]));
    const previousIds = (...fields) => fields.flatMap(field => previousBoard?.[field] || [])
      .filter(id => !editableIds.has(id));
    const boardPayload = {
      id: boardId,
      companyId: recentlySelectedCompany,
      name: boardName,
      memberUserIds: [...new Set([...(!editingBoardId ? [user.uid] : []), ...selectedMembers.map(member => member.userId), ...previousIds("memberUserIds", "boardMemberUserIds")])],
      memberCompanyUserDocIds: [...new Set([...selectedMembers.map(member => member.id), ...previousIds("memberCompanyUserDocIds", "boardMemberCompanyUserDocIds", "boardMemberCompanyUserIds")])],
      ...(editingBoardId ? { boardMemberUserIds: [], boardMemberCompanyUserDocIds: [], boardMemberCompanyUserIds: [] } : {}),
      memberNames: selectedMembers.map((member) => member.userName),
      updatedAt: serverTimestamp(),
      updatedByUserId: user.uid,
      updatedByName: name || user.email || "Company user",
      ...(!editingBoardId ? {
        createdAt: serverTimestamp(),
        createdByUserId: user.uid,
        createdByName: name || user.email || "Company user",
      } : {}),
    };

    setSavingBoard(true);

    try {
      await setDoc(doc(db, "companies", recentlySelectedCompany, "todoBoards", boardId), boardPayload, { merge: Boolean(editingBoardId) });

      selectBoard(boardId);
      setBoardModalOpen(false);
      resetBoardForm();
      toast.success(editingBoardId ? "Board updated." : "Board created.");
    } catch (error) {
      console.error("Failed to save todo board:", error);
      toast.error(userFacingErrorMessage(error, "Failed to save board."));
    } finally {
      setSavingBoard(false);
    }
  };

  const openTodoDetails = (todo) => {
    setSelectedTodoId(todo.id);
    setEditForm(buildTodoEditForm(todo, currentTodoUserIds, companyUserOptions));
  };

  const closeTodoDetails = () => {
    if (savingTodoEdit) return;
    setSelectedTodoId("");
    setEditForm(null);
  };

  const updateEditForm = (field, value) => {
    setEditForm((current) => {
      if (!current) return current;

      return {
        ...current,
        [field]: value,
        ...(field === "scope" && value !== TODO_SCOPE.specific ? { assignedToUserId: "" } : {}),
      };
    });
  };

  const saveTodoEdit = async (event) => {
    event.preventDefault();

    if (!recentlySelectedCompany || !selectedTodo || !editForm) return;

    const title = editForm.title.trim();
    if (!title) {
      toast.error("To Do title is required.");
      return;
    }

    const assignee = editForm.scope === TODO_SCOPE.me
      ? currentUserAssignee
      : companyUserOptions.find((option) => option.userId === editForm.assignedToUserId) || (
        selectedTodo.assignedToUserId && editForm.assignedToUserId === selectedTodo.assignedToUserId
          ? {
            id: selectedTodo.assignedToCompanyUserDocId || "",
            userId: selectedTodo.assignedToUserId,
            userName: selectedTodo.assignedToName || "",
          }
          : null
      );
    if (canEditAssignment && editForm.scope === TODO_SCOPE.me && !assignee) {
      toast.error("Sign in before assigning a to do item to yourself.");
      return;
    }
    if (canEditAssignment && editForm.scope === TODO_SCOPE.specific && !assignee) {
      toast.error("Choose a team member for a specific task.");
      return;
    }

    const selectedBoard = editForm.boardId ? boardById.get(editForm.boardId) : null;
    const keepExistingBoard = Boolean(editForm.boardId && editForm.boardId === selectedTodo.boardId && !selectedBoard);
    if (canEditAssignment && ((editForm.boardId && !selectedBoard && !keepExistingBoard) || (editForm.scope === TODO_SCOPE.team && !selectedBoard))) {
      toast.error("Choose a valid board.");
      return;
    }

    const dueAt = timestampFromInput(editForm.dueAt);
    const reminderAt = timestampFromInput(editForm.reminderAt);

    if (editForm.reminderEnabled && !reminderAt && !dueAt) {
      toast.error("Choose an alert time or due date for the reminder.");
      return;
    }

    const nextStatus = editForm.status || TODO_STATUS.open;
    const nextScope = editForm.scope;

    setSavingTodoEdit(true);

    try {
      await updateDoc(doc(db, "companies", recentlySelectedCompany, "todoItems", selectedTodo.id), {
        title,
        description: editForm.description.trim(),
        ...(canEditAssignment && !keepExistingBoard ? {
          boardId: selectedBoard?.id || "",
          boardName: nextScope === TODO_SCOPE.team ? selectedBoard?.name || "" : "",
        } : {}),
        status: nextStatus,
        ...(canEditAssignment ? {
          scope: nextScope,
          assignmentType: nextScope,
          boardShared: nextScope === TODO_SCOPE.team,
          assignedByUserId: assignee ? user.uid : "",
          assignedToUserId: assignee?.userId || "",
          assignedToCompanyUserDocId: assignee?.id || "",
          ...(selectedTodo.assignedTechId !== undefined ? { assignedTechId: assignee?.userId || "" } : {}),
          ...(selectedTodo.techId !== undefined ? { techId: assignee?.userId || "" } : {}),
          assignedToName: assignee?.userName || "",
        } : {}),
        priority: editForm.priority,
        dueAt,
        reminderEnabled: Boolean(editForm.reminderEnabled),
        reminderAt: editForm.reminderEnabled ? reminderAt || dueAt : null,
        completedAt: nextStatus === TODO_STATUS.done
          ? (selectedTodo.status === TODO_STATUS.done && selectedTodo.completedAt ? selectedTodo.completedAt : serverTimestamp())
          : null,
        updatedByUserId: user?.uid || "",
        updatedByName: name || user?.email || "Company user",
        updatedAt: serverTimestamp(),
      });

      toast.success("To Do item updated.");
    } catch (error) {
      console.error("Failed to update todo details:", error);
      toast.error(userFacingErrorMessage(error, "Failed to update the to do item."));
    } finally {
      setSavingTodoEdit(false);
    }
  };

  const createTodo = async (event) => {
    event.preventDefault();

    if (!recentlySelectedCompany || !user) {
      toast.error("Select a company before creating a to do item.");
      return;
    }

    const details = prepareTodoDetails({
      form,
      companyUserOptions,
      currentUserAssignee,
      selectedBoard: boardById.get(form.boardId),
    });
    if (details.error) {
      toast.error(details.error);
      return;
    }

    if (form.relatedEntityType && form.relatedEntityType !== "other" && !form.relatedEntityId.trim()) {
      toast.error("Choose a record from the picker.");
      return;
    }

    if (form.relatedEntityType === "other" && !form.relatedEntityLabel.trim()) {
      toast.error("Add a reference for the related item.");
      return;
    }

    const relatedEntity = form.relatedEntityType === "other"
      ? {
        type: "other",
        id: `other_${Date.now()}`,
        label: form.relatedEntityLabel.trim(),
      }
      : form.relatedEntityType && form.relatedEntityId.trim()
        ? {
        type: form.relatedEntityType,
        id: form.relatedEntityId.trim(),
        label: form.relatedEntityLabel.trim(),
      }
        : null;

    const todoId = makeId("todo");
    const todo = buildTodoCreation({
      todoId,
      companyId: recentlySelectedCompany,
      form,
      details,
      relatedEntity,
      createdByUserId: user.uid,
      createdByName: name || user.email || "Company user",
    });

    setSaving(true);

    try {
      await setDoc(doc(db, "companies", recentlySelectedCompany, "todoItems", todo.id), todo);
      setForm(emptyTodoForm());
      setRelatedEntitySearch("");
      setCreateTodoModalOpen(false);
      toast.success("To Do item created.");
    } catch (error) {
      console.error("Failed to create todo:", error);
      toast.error(userFacingErrorMessage(error, "Failed to create the to do item."));
    } finally {
      setSaving(false);
    }
  };

  const updateTodoStatus = async (todo, status) => {
    if (!recentlySelectedCompany) return;

    try {
      await updateDoc(doc(db, "companies", recentlySelectedCompany, "todoItems", todo.id), {
        status,
        completedAt: status === TODO_STATUS.done ? serverTimestamp() : null,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      console.error("Failed to update todo:", error);
      toast.error(userFacingErrorMessage(error, "Failed to update the to do item."));
    }
  };

  if (loading) {
    return <div className="min-h-screen bg-slate-50 p-8 text-sm text-slate-500">Loading todo list...</div>;
  }

  return (
    <div className="min-h-screen bg-slate-100 px-2 py-6 text-slate-900 sm:px-3 lg:px-4">
      <div className="w-full space-y-3">
        <WorkspaceHeader
          title="To Do Board"
          meta={<span className="workspace-header-badge">{selectedBoardLabel}</span>}
          actions={<>
            <button
              type="button"
              onClick={openCreateTodoModal}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-blue-600 px-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700"
            >
              <FaPlus className="h-3.5 w-3.5" />
              New Task
            </button>
            <button
              type="button"
              onClick={openCreateBoardModal}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
            >
              <FaPlus className="h-3.5 w-3.5" />
              Create Board
            </button>
            <button
              type="button"
              onClick={() => startEditBoard(selectedEditableBoard)}
              disabled={!canEditBoard(selectedEditableBoard)}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FaEdit className="h-3.5 w-3.5" />
              Edit Board
            </button>
            <Link
              to={todoHistoryLink}
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
            >
              <MdHistory className="h-4 w-4" />
              History
            </Link>
          </>}
        />

        <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard icon={FaTasks} label="Open" value={stats.open} helper="Active to do items" tone="blue" />
          <StatCard icon={FaUsers} label="Team Tasks" value={stats.team} helper="General team work" />
          <StatCard icon={FaUserCheck} label="Assigned" value={stats.assigned} helper="Specific owner set" tone="emerald" />
          <StatCard icon={FaBell} label="Needs Attention" value={stats.attention} helper="Due today, overdue, or alerting" tone={stats.attention ? "amber" : "emerald"} />
        </section>

        <section className="grid gap-6 2xl:grid-cols-[320px_minmax(0,1fr)]">
          <div className={`space-y-6 2xl:sticky 2xl:top-4 2xl:self-start ${createTodoModalOpen || boardModalOpen ? "relative z-[100]" : "relative z-0"}`}>
            {createTodoModalOpen && (
              <div
                className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/50 p-3 sm:p-6"
                onMouseDown={(event) => {
                  if (!saving && event.target === event.currentTarget) {
                    setCreateTodoModalOpen(false);
                  }
                }}
              >
                <section
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="create-todo-modal-title"
                  className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-md bg-white shadow-2xl"
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase tracking-wide text-blue-600">Issue creator</p>
                      <h2 id="create-todo-modal-title" className="mt-1 text-lg font-bold text-slate-950">Create Todo</h2>
                      <p className="mt-1 text-sm text-slate-500">Add team work, assign an owner, and link the record it belongs to.</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCreateTodoModalOpen(false)}
                      disabled={saving}
                      className="inline-flex shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                      aria-label="Close new task form"
                    >
                      <FaTimes className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="overflow-y-auto px-5 py-5">
                    <form onSubmit={createTodo} className="space-y-4">
              <TodoCreateFields
                form={form}
                updateForm={updateForm}
                boards={visibleTodoBoards}
                companyUserOptions={companyUserOptions}
              />

              <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
                <div>
                  <label className="text-sm font-semibold text-slate-700" htmlFor="todo-entity-type">Record type</label>
                  <select
                    id="todo-entity-type"
                    value={form.relatedEntityType}
                    onChange={(event) => updateRelatedEntityType(event.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                  >
                    {TODO_RELATED_ENTITY_TYPES.map((type) => (
                      <option key={type.value || "none"} value={type.value}>{type.label}</option>
                    ))}
                  </select>
                </div>

                {form.relatedEntityType && relatedEntityPickerConfig[form.relatedEntityType] && (
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="text-sm font-semibold text-slate-700" htmlFor="todo-entity-search">Select record</label>
                      <input
                        id="todo-entity-search"
                        value={relatedEntitySearch}
                        onChange={(event) => setRelatedEntitySearch(event.target.value)}
                        className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        placeholder="Search by name, customer, status, or id"
                      />
                    </div>

                    {selectedRelatedEntity && (
                      <div className="flex items-start justify-between gap-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-blue-950">{selectedRelatedEntity.label}</p>
                          {selectedRelatedEntity.subtitle && <p className="mt-0.5 truncate text-xs text-blue-700">{selectedRelatedEntity.subtitle}</p>}
                        </div>
                        <button
                          type="button"
                          onClick={() => setForm((current) => ({ ...current, relatedEntityId: "", relatedEntityLabel: "" }))}
                          className="shrink-0 text-xs font-semibold text-blue-700 hover:text-blue-900"
                        >
                          Clear
                        </button>
                      </div>
                    )}

                    <div className="max-h-56 overflow-y-auto rounded-md border border-slate-200 bg-white">
                      {relatedEntityLoading ? (
                        <div className="px-3 py-3 text-sm text-slate-500">Loading records...</div>
                      ) : visibleRelatedEntityOptions.length === 0 ? (
                        <div className="px-3 py-3 text-sm text-slate-500">No matching records.</div>
                      ) : visibleRelatedEntityOptions.map((option) => {
                        const selected = option.id === form.relatedEntityId;

                        return (
                          <button
                            key={`${option.type}-${option.id}`}
                            type="button"
                            onClick={() => selectRelatedEntity(option)}
                            className={`block w-full border-b border-slate-100 px-3 py-2 text-left transition last:border-b-0 ${selected ? "bg-blue-50" : "hover:bg-slate-50"}`}
                          >
                            <span className={`block truncate text-sm font-semibold ${selected ? "text-blue-950" : "text-slate-900"}`}>{option.label}</span>
                            <span className="mt-0.5 block truncate text-xs text-slate-500">{displayReferenceValue(option.subtitle || "Open record", "Open record")}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {form.relatedEntityType === "other" && (
                  <div className="mt-3">
                    <label className="text-sm font-semibold text-slate-700" htmlFor="todo-entity-label">Reference</label>
                    <input
                      id="todo-entity-label"
                      value={form.relatedEntityLabel}
                      onChange={(event) => updateForm("relatedEntityLabel", event.target.value)}
                      className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                      placeholder="Describe the related item"
                    />
                  </div>
                )}
              </div>

              <button
                type="submit"
                disabled={saving}
                className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {saving ? "Creating..." : "Create Issue"}
              </button>
                    </form>
                  </div>
                </section>
              </div>
            )}

            {boardModalOpen && (
              <div
                className="fixed inset-0 z-[1000] flex items-center justify-center bg-slate-950/50 p-3 sm:p-6"
                onMouseDown={(event) => {
                  if (!savingBoard && event.target === event.currentTarget) {
                    closeBoardModal();
                  }
                }}
              >
                <section
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="board-modal-title"
                  className="flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-md bg-white shadow-2xl"
                  onMouseDown={(event) => event.stopPropagation()}
                >
                  <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase tracking-wide text-blue-600">
                        {editingBoardId ? "Edit board" : "Create board"}
                      </p>
                      <h2 id="board-modal-title" className="mt-1 text-lg font-bold text-slate-950">
                        {editingBoardId ? "Edit Board" : "Create New Board"}
                      </h2>
                      <p className="mt-1 text-sm text-slate-500">Name the board and choose the users who belong on it.</p>
                    </div>
                    <button
                      type="button"
                      onClick={closeBoardModal}
                      disabled={savingBoard}
                      className="inline-flex shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60"
                      aria-label="Close board form"
                    >
                      <FaTimes className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div className="overflow-y-auto px-5 py-5">
                    <form onSubmit={saveBoard} className="space-y-4">
                      <div>
                        <label className="text-sm font-semibold text-slate-700" htmlFor="todo-board-name">Board name</label>
                        <input
                          id="todo-board-name"
                          value={boardForm.name}
                          onChange={(event) => updateBoardForm("name", event.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          placeholder="Service team"
                        />
                      </div>

                      <div>
                        <p className="text-sm font-semibold text-slate-700">Users</p>
                        <div className="mt-2 max-h-72 space-y-2 overflow-y-auto rounded-md border border-slate-200 bg-slate-50 p-2">
                          {companyUserOptions.length === 0 ? (
                            <div className="px-2 py-2 text-sm text-slate-500">No company users found.</div>
                          ) : companyUserOptions.map((option) => (
                            <label key={option.id} className="flex items-start gap-3 rounded-md bg-white px-3 py-2 text-sm text-slate-700 shadow-sm">
                              <input
                                type="checkbox"
                                checked={boardForm.memberUserIds.includes(option.userId)}
                                onChange={() => toggleBoardMember(option.userId)}
                                className="mt-1"
                              />
                              <span className="min-w-0">
                                <span className="block truncate font-semibold text-slate-900">{option.userName}</span>
                                {option.roleName && <span className="block truncate text-xs text-slate-500">{option.roleName}</span>}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-col-reverse gap-2 border-t border-slate-200 pt-4 sm:flex-row sm:justify-end">
                        <button
                          type="button"
                          onClick={closeBoardModal}
                          disabled={savingBoard}
                          className="inline-flex h-9 items-center justify-center rounded-md border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Cancel
                        </button>
                        <button
                          type="submit"
                          disabled={savingBoard}
                          className="inline-flex h-9 items-center justify-center gap-2 rounded-md bg-blue-600 px-3 text-sm font-bold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {editingBoardId ? <FaSave className="h-3.5 w-3.5" /> : <FaPlus className="h-3.5 w-3.5" />}
                          {savingBoard ? "Saving..." : editingBoardId ? "Save Board" : "Create Board"}
                        </button>
                      </div>
                    </form>
                  </div>
                </section>
              </div>
            )}

            <section className="rounded-md border border-slate-200 bg-white p-4 shadow-sm">
              <div className="mb-4 flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-blue-600">Project rail</p>
                  <h2 className="mt-1 text-base font-bold text-slate-950">Boards</h2>
                  <p className="mt-1 text-sm text-slate-500">Select a board or edit its users.</p>
                </div>
              </div>

              {visibleTodoBoards.length > 0 ? (
                <div className="space-y-1 rounded-md border border-slate-200 bg-slate-50 p-1">
                  {visibleTodoBoards.map((board) => {
                    const selected = selectedBoardId === board.id;

                    return (
                      <div key={board.id} className={`flex items-start justify-between gap-3 rounded-md px-3 py-3 ${selected ? "bg-white shadow-sm ring-1 ring-blue-200" : "bg-transparent hover:bg-white"}`}>
                        <button
                          type="button"
                          onClick={() => selectBoard(board.id)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <span className={`block truncate text-sm font-bold ${selected ? "text-blue-600" : "text-slate-950"}`}>{board.name}</span>
                          <span className="mt-0.5 block truncate text-xs text-slate-500">{memberSummary(board)}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => startEditBoard(board)}
                          disabled={!canEditBoard(board)}
                          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
                        >
                          <FaEdit className="h-3 w-3" />
                          Edit
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-4 text-sm text-slate-500">
                  No boards yet. Use Create Board in the header.
                </div>
              )}
            </section>
          </div>

          <div className="min-w-0 space-y-6">
            <section className="rounded-md border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <p className="text-xs font-bold uppercase tracking-wide text-blue-600">Board filter</p>
                  <h2 className="mt-1 text-lg font-bold text-slate-950">Focus Area</h2>
                  <p className="mt-1 text-sm text-slate-500">Choose a board and view to focus this issue board.</p>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => selectBoard(BOARD_FILTER_MINE)}
                  aria-pressed={selectedBoardId === BOARD_FILTER_MINE}
                  className={`rounded-md px-3 py-2 text-sm font-semibold transition ${selectedBoardId === BOARD_FILTER_MINE ? "bg-blue-600 text-white shadow-sm" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                >
                  My To Do List ({boardCounts.mine})
                </button>
                <button
                  type="button"
                  onClick={() => selectBoard(BOARD_FILTER_ASSIGNED_BY)}
                  aria-pressed={selectedBoardId === BOARD_FILTER_ASSIGNED_BY}
                  className={`rounded-md px-3 py-2 text-sm font-semibold transition ${selectedBoardId === BOARD_FILTER_ASSIGNED_BY ? "bg-blue-600 text-white shadow-sm" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                >
                  Assigned by Me ({boardCounts.assignedBy})
                </button>
                {visibleTodoBoards.map((board) => (
                  <button
                    key={board.id}
                    type="button"
                    onClick={() => selectBoard(board.id)}
                    aria-pressed={selectedBoardId === board.id}
                    className={`rounded-md px-3 py-2 text-sm font-semibold transition ${selectedBoardId === board.id ? "bg-blue-600 text-white shadow-sm" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                  >
                    {board.name} ({boardCounts.byBoard[board.id] || 0})
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => selectBoard(BOARD_FILTER_ALL)}
                  aria-pressed={selectedBoardId === BOARD_FILTER_ALL}
                  className={`rounded-md px-3 py-2 text-sm font-semibold transition ${selectedBoardId === BOARD_FILTER_ALL ? "bg-blue-600 text-white shadow-sm" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                >
                  Accessible To Do Items ({boardCounts.all})
                </button>
              </div>
            </section>

            <section className="space-y-6">
              <section className="min-w-0 rounded-md border border-slate-200 bg-white shadow-sm">
                <div className="border-b border-slate-200 px-5 py-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wide text-blue-600">{selectedBoardLabel}</p>
                      <h2 className="mt-1 text-lg font-bold text-slate-950">Task Board</h2>
                      <p className="mt-1 text-sm text-slate-500">Issues are grouped by workflow status and sorted by urgency. Done shows the last {TODO_DONE_BOARD_LOOKBACK_DAYS} days.</p>
                    </div>
                    <div className="relative w-full lg:w-72">
                      <FaSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                      <input
                        value={searchTerm}
                        onChange={(event) => setSearchTerm(event.target.value)}
                        className="w-full rounded-md border border-slate-300 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        placeholder="Search to do items"
                      />
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    {filters.filter(item => item.id !== "team" || selectedBoardId === BOARD_FILTER_ALL).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setFilter(item.id)}
                        aria-pressed={filter === item.id}
                        className={`rounded-md px-3 py-2 text-sm font-semibold transition ${filter === item.id ? "bg-slate-900 text-white shadow-sm" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredTodos.length === 0 ? (
                  <div className="flex flex-col gap-3 p-6 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between">
                    <span>No to do items match this view.</span>
                    <button
                      type="button"
                      onClick={openCreateTodoModal}
                      className="inline-flex items-center justify-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700"
                    >
                      <FaPlus className="h-3.5 w-3.5" />
                      New Task
                    </button>
                  </div>
                ) : (
                  <div className="grid gap-4 bg-slate-50 p-4 lg:grid-cols-3">
                    {kanbanColumns.map((column) => (
                      <div key={column.id} className="min-h-[520px] rounded-md border border-slate-200 bg-slate-100/80">
                        <div className="sticky top-0 z-10 rounded-t-md border-b border-slate-200 bg-slate-100 px-3 py-3">
                          <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className={`h-2 w-2 rounded-full ${column.accent}`} />
                                <h3 className="truncate text-xs font-bold uppercase tracking-wide text-slate-700">{column.label}</h3>
                              </div>
                              <p className="mt-1 truncate text-xs text-slate-500">{column.helper}</p>
                            </div>
                            <span className="rounded-full bg-white px-2 py-1 text-xs font-bold text-slate-600 shadow-sm">{column.todos.length}</span>
                          </div>
                        </div>

                        <div className="space-y-3 p-3">
                          {column.todos.length === 0 ? (
                            <div className="rounded-md border border-dashed border-slate-300 bg-white/70 p-4 text-center text-sm text-slate-500">
                              No issues here.
                            </div>
                          ) : column.todos.map((todo) => {
                            const state = todoDueState(todo);
                            const isOpen = todoIsOpen(todo);

                            return (
                              <article
                                key={todo.id}
                                className={`rounded-md border bg-white p-3 shadow-sm transition hover:border-blue-300 hover:shadow-md ${selectedTodoId === todo.id ? "border-blue-600 ring-2 ring-blue-100" : "border-slate-200"}`}
                              >
                                <button
                                  type="button"
                                  onClick={() => openTodoDetails(todo)}
                                  className="block w-full text-left"
                                >
                                  <div className="flex items-start justify-between gap-3">
                                    <span className="rounded bg-slate-100 px-2 py-1 text-[11px] font-bold uppercase tracking-wide text-slate-600">
                                      {todoIssueKey(todo)}
                                    </span>
                                    {todoNeedsAttention(todo) && (
                                      <FaExclamationTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                                    )}
                                  </div>

                                  <h3 className="mt-3 break-words text-sm font-bold leading-5 text-slate-950">{todo.title}</h3>
                                  {todo.description && <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-xs leading-5 text-slate-500">{todo.description}</p>}

                                  <div className="mt-3 flex flex-wrap gap-2">
                                    <span className={`inline-flex rounded border px-2 py-1 text-[11px] font-bold ${priorityTone(todo.priority)}`}>
                                      {TODO_PRIORITY_LABELS[todo.priority] || "Normal"}
                                    </span>
                                    <span className={`inline-flex rounded border px-2 py-1 text-[11px] font-bold ${dueTone(state)}`}>
                                      {dueLabel(todo)}
                                    </span>
                                    {todo.reminderEnabled && (
                                      <span className="inline-flex items-center gap-1 rounded border border-purple-200 bg-purple-50 px-2 py-1 text-[11px] font-bold text-purple-700">
                                        <MdOutlineSchedule className="h-3 w-3" />
                                        {todo.reminderAt ? formatShortDateTime(todo.reminderAt) : "Alert"}
                                      </span>
                                    )}
                                  </div>

                                  <div className="mt-3 space-y-1 text-xs font-semibold text-slate-500">
                                    <p className="truncate">{todoBoardName(todo, boardById)}</p>
                                    <p className="truncate">{assignmentLabel(todo, currentTodoUserIds)}</p>
                                    {todo.relatedEntity?.type && todo.relatedEntity?.id && (
                                      <p className="truncate">{todo.relatedEntity.type}: {displayReferenceValue(todo.relatedEntity.label || "Open record", "Open record")}</p>
                                    )}
                                  </div>
                                </button>

                                <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3">
                                  <button
                                    type="button"
                                    onClick={() => openTodoDetails(todo)}
                                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold transition ${selectedTodoId === todo.id ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"}`}
                                  >
                                    <FaEdit className="h-3 w-3" />
                                    Details
                                  </button>
                                  {isOpen && todo.status !== TODO_STATUS.inProgress && (
                                    <button
                                      type="button"
                                      onClick={() => updateTodoStatus(todo, TODO_STATUS.inProgress)}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 transition hover:bg-blue-100"
                                    >
                                      <FaRegCircle className="h-3 w-3" />
                                      Start
                                    </button>
                                  )}
                                  {isOpen && (
                                    <button
                                      type="button"
                                      onClick={() => updateTodoStatus(todo, TODO_STATUS.done)}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100"
                                    >
                                      <FaCheckCircle className="h-3 w-3" />
                                      Done
                                    </button>
                                  )}
                                  {todo.status === TODO_STATUS.done && (
                                    <button
                                      type="button"
                                      onClick={() => updateTodoStatus(todo, TODO_STATUS.open)}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
                                    >
                                      Reopen
                                    </button>
                                  )}
                                  {todo.status !== TODO_STATUS.archived && (
                                    <button
                                      type="button"
                                      onClick={() => updateTodoStatus(todo, TODO_STATUS.archived)}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100"
                                    >
                                      <MdArchive className="h-3.5 w-3.5" />
                                      Archive
                                    </button>
                                  )}
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {detailsModalOpen && (
                <div
                  className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-3 sm:p-6"
                  onMouseDown={(event) => {
                    if (event.target === event.currentTarget) closeTodoDetails();
                  }}
                >
                  <section
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="todo-details-modal-title"
                    className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-md bg-white shadow-2xl"
                    onMouseDown={(event) => event.stopPropagation()}
                  >
                    <div className="overflow-y-auto px-5 py-5">
                      <div className="space-y-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-bold uppercase tracking-wide text-blue-600">{todoIssueKey(selectedTodo)} | {todoBoardName(selectedTodo, boardById)}</p>
                        <h2 id="todo-details-modal-title" className="mt-1 break-words text-lg font-bold text-slate-950">Issue Details</h2>
                      </div>
                      <button
                        type="button"
                        onClick={closeTodoDetails}
                        disabled={savingTodoEdit}
                        className="inline-flex shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white p-2 text-slate-600 transition hover:bg-slate-100"
                        aria-label="Close to do details"
                      >
                        <FaTimes className="h-3.5 w-3.5" />
                      </button>
                    </div>

                      <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs font-semibold text-slate-600">
                        <div>Status: {TODO_STATUS_LABELS[selectedTodo.status] || "Open"}</div>
                        <div>Created by {selectedTodo.createdByName || "Company user"}</div>
                        <div>Created {formatShortDateTime(selectedTodo.createdAt)}</div>
                        <div>Updated {formatShortDateTime(selectedTodo.updatedAt)}</div>
                        {linkedRecordPath ? (
                          <Link className="text-blue-700 hover:underline" to={linkedRecordPath}>
                            Open {selectedTodo.relatedEntity.type}
                          </Link>
                        ) : selectedTodo.relatedEntity?.type && selectedTodo.relatedEntity?.id && (
                          <div>{selectedTodo.relatedEntity.type}: {displayReferenceValue(selectedTodo.relatedEntity.label || "Open record", "Open record")}</div>
                        )}
                    </div>

                    <form onSubmit={saveTodoEdit} className="space-y-4">
                      <div>
                        <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-title">Title</label>
                        <input
                          id="edit-todo-title"
                          value={editForm.title}
                          onChange={(event) => updateEditForm("title", event.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        />
                      </div>

                      <div>
                        <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-description">Notes</label>
                        <textarea
                          id="edit-todo-description"
                          value={editForm.description}
                          onChange={(event) => updateEditForm("description", event.target.value)}
                          className="mt-1 min-h-[92px] w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                        />
                      </div>

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-status">Status</label>
                          <select
                            id="edit-todo-status"
                            value={editForm.status}
                            onChange={(event) => updateEditForm("status", event.target.value)}
                            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          >
                            {Object.entries(TODO_STATUS_LABELS).map(([value, label]) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-board">Board</label>
                          <select
                            id="edit-todo-board"
                            value={editForm.boardId}
                            disabled={!canEditAssignment}
                            onChange={(event) => updateEditForm("boardId", event.target.value)}
                            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          >
                            <option value="">No board</option>
                            {selectedTodo.boardId && !boardById.has(selectedTodo.boardId) && (
                              <option value={selectedTodo.boardId}>{todoBoardName(selectedTodo, boardById)}</option>
                            )}
                            {visibleTodoBoards.map((board) => (
                              <option key={board.id} value={board.id}>{board.name}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {canEditAssignment && <div>
                        <p className="text-sm font-semibold text-slate-700">Assignment</p>
                        <div className="mt-2 grid grid-cols-3 gap-2 rounded-md bg-slate-100 p-1">
                          <button
                            type="button"
                            onClick={() => updateEditForm("scope", TODO_SCOPE.me)}
                            className={`rounded-md px-3 py-2 text-sm font-semibold transition ${editForm.scope === TODO_SCOPE.me ? "bg-white text-slate-950 shadow-sm" : "text-slate-600 hover:text-slate-950"}`}
                          >
                            Me
                          </button>
                          <button
                            type="button"
                            onClick={() => updateEditForm("scope", TODO_SCOPE.team)}
                            className={`rounded-md px-3 py-2 text-sm font-semibold transition ${editForm.scope === TODO_SCOPE.team ? "bg-white text-slate-950 shadow-sm" : "text-slate-600 hover:text-slate-950"}`}
                          >
                            Board members
                          </button>
                          <button
                            type="button"
                            onClick={() => updateEditForm("scope", TODO_SCOPE.specific)}
                            className={`rounded-md px-3 py-2 text-sm font-semibold transition ${editForm.scope === TODO_SCOPE.specific ? "bg-white text-slate-950 shadow-sm" : "text-slate-600 hover:text-slate-950"}`}
                          >
                            Specific person
                          </button>
                        </div>
                      </div>}

                      {canEditAssignment && editForm.scope === TODO_SCOPE.specific && (
                        <div>
                          <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-assignee">Assignee</label>
                          <select
                            id="edit-todo-assignee"
                            value={editForm.assignedToUserId}
                            onChange={(event) => updateEditForm("assignedToUserId", event.target.value)}
                            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          >
                            <option value="">Choose team member</option>
                            {companyUserOptions.map((option) => (
                              <option key={option.id} value={option.userId}>
                                {option.userName}{option.roleName ? ` - ${option.roleName}` : ""}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div className="grid gap-4 sm:grid-cols-2">
                        <div>
                          <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-priority">Priority</label>
                          <select
                            id="edit-todo-priority"
                            value={editForm.priority}
                            onChange={(event) => updateEditForm("priority", event.target.value)}
                            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          >
                            {Object.entries(TODO_PRIORITY_LABELS).map(([value, label]) => (
                              <option key={value} value={value}>{label}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-due">Due date</label>
                          <input
                            id="edit-todo-due"
                            type="datetime-local"
                            value={editForm.dueAt}
                            onChange={(event) => updateEditForm("dueAt", event.target.value)}
                            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          />
                        </div>
                      </div>

                      <label className="flex items-start gap-3 rounded-md border border-slate-200 bg-slate-50 p-3">
                        <input
                          type="checkbox"
                          checked={editForm.reminderEnabled}
                          onChange={(event) => updateEditForm("reminderEnabled", event.target.checked)}
                          className="mt-1"
                        />
                        <span className="text-sm font-semibold text-slate-800">Alert notification</span>
                      </label>

                      {editForm.reminderEnabled && (
                        <div>
                          <label className="text-sm font-semibold text-slate-700" htmlFor="edit-todo-reminder">Alert time</label>
                          <input
                            id="edit-todo-reminder"
                            type="datetime-local"
                            value={editForm.reminderAt}
                            onChange={(event) => updateEditForm("reminderAt", event.target.value)}
                            className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100"
                          />
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={savingTodoEdit}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        <FaSave className="h-3.5 w-3.5" />
                        {savingTodoEdit ? "Saving..." : "Save Issue"}
                      </button>
                    </form>
                      </div>
                    </div>
                  </section>
                </div>
              )}
        </section>
          </div>
        </section>
      </div>
    </div>
  );
};

export default TodoList;
