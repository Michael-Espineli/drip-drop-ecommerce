import { useContext, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Context } from "../../../context/AuthContext";
import { db } from "../../../utils/config";
import { listenCompanyTodos } from "../../../utils/companyTodoAccess";
import { compareTodosByUrgency, normalizeTodo, todoMatchesServiceStop } from "../../../utils/models/TodoItem";

export default function ServiceStopTodos({ customerId, serviceLocationId }) {
    const { recentlySelectedCompany, user, companyUserAccess } = useContext(Context);
    const [todos, setTodos] = useState([]);
    const [loadError, setLoadError] = useState(false);
    const userId = user?.uid;
    const companyUserId = companyUserAccess?.companyUserId;
    const companyUserDocId = companyUserAccess?.companyUserDocId;

    useEffect(() => {
        if (!customerId && !serviceLocationId) return undefined;

        return listenCompanyTodos({
            db, companyId: recentlySelectedCompany, userId, companyUserId, companyUserDocId,
            onTodos: docs => setTodos(docs.map(normalizeTodo)
                .filter(todo => todoMatchesServiceStop(todo, { customerId, serviceLocationId }))
                .sort(compareTodosByUrgency)),
            onError: () => setLoadError(true),
        });
    }, [recentlySelectedCompany, userId, companyUserId, companyUserDocId, customerId, serviceLocationId]);

    if (!todos.length && !loadError) return null;

    return (
        <section aria-label="Follow-up to do items" className="my-4 rounded-lg border border-slate-200 bg-white p-4">
            <h3 className="text-sm font-bold text-slate-900">Follow-up To Do Items</h3>
            {loadError && <p role="status" className="mt-2 text-sm text-slate-600">Some follow-up to do items could not be loaded.</p>}
            <ul className="mt-2 divide-y divide-slate-100">
                {todos.map(todo => (
                    <li key={todo.id} className="py-2 text-sm">
                        <Link className="font-semibold text-blue-700 hover:underline"
                            to={`/company/todo-list?todoId=${encodeURIComponent(todo.id)}`}>
                            {todo.title}
                        </Link>
                        {todo.description && <p className="mt-1 whitespace-pre-line text-slate-600">{todo.description}</p>}
                    </li>
                ))}
            </ul>
        </section>
    );
}
