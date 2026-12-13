/** Mirrors project-local link validation; the server remains authoritative. */
export function dependencyError(project, successorId, predecessorId) {
  const tasks = project?.tasks || [], byId = new Map(tasks.map((task) => [task.id, task]));
  const successor = byId.get(successorId), predecessor = byId.get(predecessorId);
  if (!successor || !predecessor) return "Choose tasks from the same project";
  if (successorId === predecessorId) return "A task cannot depend on itself";
  if (successor.parent_id === predecessorId || predecessor.parent_id === successorId) return "A parent and its own subtask cannot depend on each other";
  const visited = new Set(), queue = [predecessorId];
  while (queue.length) {
    const id = queue.pop();
    if (id === successorId) return "Dependencies cannot form a cycle";
    if (visited.has(id)) continue;
    visited.add(id);
    queue.push(...(byId.get(id)?.predecessor_ids || []), ...tasks.filter((task) => task.parent_id === id).map((task) => task.id));
  }
  return "";
}

export function roundedDependencyPath(points, radius = 4) {
  let path = `M ${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i], [ax, ay] = points[i - 1], [bx, by] = points[i + 1];
    const before = Math.hypot(x - ax, y - ay), after = Math.hypot(bx - x, by - y);
    if (!before || !after) continue;
    const r = Math.min(radius, before / 2, after / 2);
    path += ` L ${x - (x - ax) * r / before} ${y - (y - ay) * r / before} Q ${x} ${y} ${x + (bx - x) * r / after} ${y + (by - y) * r / after}`;
  }
  const end = points.at(-1);
  return `${path} L ${end[0]} ${end[1]}`;
}

/** Route in row gutters and a clear vertical corridor, never through a task bar. */
export function dependencyRoute(a, b, obstacles, index = 0, count = 1) {
  const offset = count > 1 ? -5 + 10 * index / (count - 1) : 0;
  const x1 = a.right, y1 = (a.top + a.bottom) / 2;
  const x2 = b.left - 8, y2 = (b.top + b.bottom) / 2 + offset;
  const exit = x1 + 9, entry = x2 - 9;
  const fromGutter = a.bottom + 7 + index * 2, toGutter = b.top - 7 - index * 2;
  const low = Math.min(fromGutter, toGutter), high = Math.max(fromGutter, toGutter);
  const candidates = [exit + index * 8, entry - index * 8, ...obstacles.map((box) => box.right + 12 + index * 8)];
  const clear = (x) => obstacles.every((box) => box.bottom < low || box.top > high || x < box.left - 4 || x > box.right + 4);
  const corridor = candidates.find(clear) ?? Math.max(...obstacles.map((box) => box.right), x1, x2) + 12 + index * 8;
  return roundedDependencyPath([[x1, y1], [exit, y1], [exit, fromGutter], [corridor, fromGutter], [corridor, toGutter], [entry, toGutter], [entry, y2], [x2, y2]]);
}
