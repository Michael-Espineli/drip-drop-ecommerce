export const taskWaterScopeLabel = (bodyOfWaterId, bodiesOfWater) => {
  if (!bodyOfWaterId) return "Service Location";
  const body = bodiesOfWater.find(({ id }) => id === bodyOfWaterId);
  return body?.name || body?.type || (body ? "Unnamed Body of Water" : "Unavailable Body of Water");
};

export const groupTasksByBodyOfWater = (tasks, bodiesOfWater) => {
  const tasksByBody = new Map();
  for (const task of tasks) {
    const id = task.bodyOfWaterId || "";
    if (!tasksByBody.has(id)) tasksByBody.set(id, []);
    tasksByBody.get(id).push(task);
  }
  const orderedIds = new Set(["", ...bodiesOfWater.map(({ id }) => id), ...tasksByBody.keys()]);
  return [...orderedIds].filter((id) => tasksByBody.has(id)).map((id) => ({
    id,
    label: taskWaterScopeLabel(id, bodiesOfWater),
    tasks: tasksByBody.get(id),
  }));
};
