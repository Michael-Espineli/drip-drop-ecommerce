import { doc, serverTimestamp, writeBatch } from "firebase/firestore";
import { v4 as uuidv4 } from "uuid";

export const createTaskGroup = async ({ db, companyId, userId, name, description, tasks }) => {
  if (tasks.length >= 500) throw new Error("A task group can have up to 499 tasks.");
  const id = `com_set_tg_${uuidv4()}`;
  const group = {
    id,
    name: name.trim(),
    description: description.trim(),
    numberOfTasks: tasks.length,
    canDelete: true,
    estimatedMinutes: tasks.reduce((total, task) => total + task.estimatedTime, 0),
    isActive: true,
    createdAt: serverTimestamp(),
    createdByUserId: userId || "",
  };
  const groupRef = doc(db, "companies", companyId, "settings", "taskGroup", "taskGroup", id);
  const batch = writeBatch(db);
  batch.set(groupRef, group);
  tasks.forEach((task) => batch.set(doc(groupRef, "taskItems", task.id), task));
  await batch.commit();
  return { id, name: group.name, label: group.name, value: id, sourcePath: "canonical" };
};
