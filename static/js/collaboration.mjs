import { visibleTaskIds, filterValues } from "./workflow.mjs";

export const ROLES = [
  ["", "Unspecified"], ["decision", "Decision"], ["information", "Information"],
  ["coordination", "Coordination"], ["review", "Review"], ["acceptance", "Acceptance"], ["informed", "Informed"],
];
export const roleName = (id) => ROLES.find(([value]) => value === id)?.[1] || "Unspecified";

/** Only the selected person's own relationship; never inherit parent notes. */
export function stakeholderCardNotes(task, people = [], selected = []) {
  return filterValues(selected).filter((id) => id !== "unassigned").flatMap((id) => {
    const link = (task.stakeholders || []).find((item) => item.stakeholder_id === id);
    return link ? [{ id, name: people.find((person) => person.id === id)?.name || "Unknown stakeholder", role: roleName(link.role), note: link.reason?.trim() || "No communication note" }] : [];
  });
}

/** Exact matches only: parent context in a board must not become a meeting agenda item. */
export function discussionTasks(project, filters = {}, showArchived = false) {
  const tasks = project?.tasks || [];
  const ids = visibleTaskIds(tasks, filters, { includeParents: false });
  return tasks.filter((task) => ids.has(task.id) && (showArchived || task.status !== "archived"));
}

export function discussionGroups(project, kind, filters = {}, showArchived = false) {
  const tasks = discussionTasks(project, filters, showArchived);
  const key = kind === "stakeholders" ? "stakeholder" : "scene";
  const selected = filterValues(filters[key]), roles = filterValues(filters.role);
  const belongs = (task, id) => kind === "stakeholders"
    ? id === "unassigned" ? !(task.stakeholders || []).length : (task.stakeholders || []).some((link) => link.stakeholder_id === id && (!roles.length || roles.includes(link.role)))
    : id === "unassigned" ? !(task.scene_ids || []).length : (task.scene_ids || []).includes(id);
  const items = [...(project?.[kind] || []), { id: "unassigned", name: kind === "stakeholders" ? "No stakeholder" : "No meeting type", description: "" }];
  return items.filter((item) => !selected.length || selected.includes(item.id)).map((item) => ({ ...item, tasks: tasks.filter((task) => belongs(task, item.id)) }));
}
