import { COLUMNS, progressState } from "./workflow.mjs";

/** Calendar-only planning. No workflow mutations or inferred work durations. */
export function dayNumber(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "") || value.startsWith("0000")) return null;
  const [year, month, day] = value.split("-").map(Number);
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day); d.setUTCHours(0, 0, 0, 0);
  return d.toISOString().slice(0, 10) === value ? d.getTime() / 86400000 : null;
}
export function dayString(number) { return new Date(number * 86400000).toISOString().slice(0, 10); }
export function shiftDay(value, delta) { const day = dayNumber(value); return day == null ? null : dayString(day + delta); }
function todayLocal() { const d = new Date(); return dayString(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); }
export function scheduleOf(task, today = todayLocal()) {
  const start = dayNumber(task.started_at), end = dayNumber(task.deadline);
  const complete = start != null && end != null && end >= start;
  const anchor = start ?? end ?? dayNumber(today);
  return { start, end, complete, displayStart: complete ? start : anchor, displayEnd: complete ? end : anchor,
    placeholder: !complete, invalid: start != null && end != null && end < start };
}
export function associations(project, taskId) {
  return (project?.milestones || []).filter((item) => item.task_ids?.includes(taskId));
}
export function taskSchedule(task, project) {
  if (!task.id) return task;
  const children = (project?.tasks || []).filter((child) => child.parent_id === task.id);
  if (!children.length) return task;
  const starts = children.map((child) => child.started_at).filter((date) => dayNumber(date) != null).sort();
  const ends = children.map((child) => child.deadline).filter((date) => dayNumber(date) != null).sort();
  if (!starts.length && !ends.length) return task;
  return { ...task, started_at: starts[0] || null, deadline: ends.at(-1) || null };
}

/** Sort families, then siblings, without splitting a parent from its children. */
export function planningOrder(tasks, project) {
  const rank = (task) => { const index = COLUMNS.findIndex((column) => column.id === task.status); return index < 0 ? COLUMNS.length : index; };
  const compare = (a, b) => rank(a) - rank(b) || (dayNumber(taskSchedule(a, project).started_at) ?? Infinity) - (dayNumber(taskSchedule(b, project).started_at) ?? Infinity) || String(a.id).localeCompare(String(b.id));
  const ids = new Set(tasks.map((task) => task.id)), visited = new Set(), result = [];
  function visit(task) {
    if (visited.has(task.id)) return;
    visited.add(task.id); result.push(task);
    tasks.filter((child) => child.parent_id === task.id).sort(compare).forEach(visit);
  }
  tasks.filter((task) => !ids.has(task.parent_id)).sort(compare).forEach(visit);
  tasks.slice().sort(compare).forEach(visit);
  return result;
}
export function taskWarnings(task, milestone = null, project = null) {
  const range = scheduleOf(taskSchedule(task, project)), warnings = [];
  if (range.invalid) warnings.push("Due date is before Start date");
  else if (range.start == null && range.end == null) warnings.push("No dates · shown at today");
  else if (range.start == null) warnings.push("Missing Start date");
  else if (range.end == null) warnings.push("Missing Due date");
  if (range.complete && dayNumber(milestone?.target_date) != null && range.end > dayNumber(milestone.target_date)) warnings.push("After milestone target");
  const parent = project?.tasks?.find((item) => item.id === task.parent_id), parentRange = parent && scheduleOf(taskSchedule(parent, project));
  if (range.complete && parentRange?.complete && (range.start < parentRange.start || range.end > parentRange.end)) warnings.push("Outside parent dates");
  if (milestone?.task_ids?.includes(task.parent_id)) warnings.push("Parent also associated; do not double-count effort");
  return warnings;
}
export function milestoneWarnings(milestone, project, today) {
  const warnings = [];
  if (!milestone.target_date) warnings.push("Target date not defined");
  if (!milestone.criteria?.trim()) warnings.push("Achievement criteria not defined");
  if (milestone.status === "open" && milestone.target_date && milestone.target_date < today) warnings.push("Target date passed; not yet achieved");
  const tasks = (project.tasks || []).filter((task) => milestone.task_ids?.includes(task.id)).map((task) => taskSchedule(task, project));
  const unscheduled = tasks.filter((task) => !scheduleOf(task).complete).length;
  const late = tasks.filter((task) => task.deadline && milestone.target_date && task.deadline > milestone.target_date).length;
  if (unscheduled) warnings.push(`${unscheduled} task(s) have incomplete dates`);
  if (late) warnings.push(`${late} task(s) due after target`);
  if (tasks.length && tasks.every((task) => Number(task.progress) === 100) && milestone.status === "open") warnings.push("Execution at 100%; confirm milestone criteria separately");
  return warnings;
}
export function planningGroups(project, visibleIds = null, showArchived = false) {
  const tasks = project?.tasks || [], byId = new Map(tasks.map((task) => [task.id, task]));
  const shown = (task) => task && (showArchived || task.status !== "archived") && (!visibleIds || visibleIds.has(task.id));
  const linked = new Set((project?.milestones || []).flatMap((item) => item.task_ids || []));
  const groups = (project?.milestones || []).map((milestone) => {
    const all = (milestone.task_ids || []).map((id) => byId.get(id)).filter(Boolean);
    return { id: milestone.id, milestone, tasks: planningOrder(all.filter(shown), project), total: all.length, hidden: all.filter((task) => !shown(task)).length };
  });
  const independent = tasks.filter((task) => !linked.has(task.id));
  groups.push({ id: "independent", milestone: null, tasks: planningOrder(independent.filter(shown), project), total: independent.length, hidden: independent.filter((task) => !shown(task)).length });
  return groups;
}
export function gestureDates(task, kind, delta, today) {
  const range = scheduleOf(task, today);
  if (!Number.isInteger(delta) || range.invalid || range.displayStart == null) throw new Error("Correct task dates before dragging.");
  const start = dayString(range.displayStart), end = dayString(range.displayEnd);
  const started_at = kind === "end" ? start : shiftDay(start, delta);
  const deadline = kind === "start" ? end : shiftDay(end, delta);
  if (deadline < started_at) throw new Error("Due date must be on or after Start date.");
  return { started_at, deadline };
}
export function addReference(ids, taskId, beforeId = null) {
  const next = ids.filter((id) => id !== taskId), index = beforeId ? next.indexOf(beforeId) : -1;
  if (taskId === beforeId) return [...ids];
  next.splice(index < 0 ? next.length : index, 0, taskId);
  return next;
}

/** Timing risks are advisory; a predecessor finishes before the successor starts. */
export function timingRisks(task, milestone, project, today = todayLocal()) {
  const scheduled = taskSchedule(task, project), range = scheduleOf(scheduled, today), risks = [];
  if (Number(task.progress || 0) < 100 && task.status !== "archived") {
    if (range.end != null && range.end < dayNumber(today)) risks.push("Overdue");
    else if (progressState(scheduled, today).state === "behind") risks.push("Behind plan");
  }
  if (range.complete && dayNumber(milestone?.target_date) != null && range.end > dayNumber(milestone.target_date)) risks.push("After milestone target");
  for (const id of task.predecessor_ids || []) {
    const predecessor = project?.tasks?.find((item) => item.id === id);
    if (!predecessor) continue;
    const end = dayNumber(taskSchedule(predecessor, project).deadline);
    if (range.start != null && end != null && end >= range.start) risks.push(`Dependency overlap: ${predecessor.title}`);
  }
  return risks;
}

/** Range for currently displayed planning groups; placeholders do not invent a plan. */
export function planningExtent(groups, today = todayLocal()) {
  const days = [];
  for (const group of groups) {
    const target = dayNumber(group.milestone?.target_date);
    if (target != null) days.push(target);
    for (const task of group.tasks) {
      for (const date of [task.started_at, task.deadline]) {
        const day = dayNumber(date); if (day != null) days.push(day);
      }
    }
  }
  if (!days.length) days.push(dayNumber(today));
  const first = Math.min(...days), last = Math.max(...days);
  return { start: Math.max(dayNumber("0001-01-01"), first - 2), days: Math.min(dayNumber("9999-12-31"), last + 2) - Math.max(dayNumber("0001-01-01"), first - 2) + 1 };
}
