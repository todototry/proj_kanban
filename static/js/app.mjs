import { api, createStore } from "./api.mjs";
import { el, icon, createMenu, openDialog, showError, submitDialog } from "./ui.mjs";
import { COLUMNS, PRIORITIES, STRESS_LEVELS, QUESTIONS, hasTaskFilters, stageName, moveQuestions, questionsFor, questionField, readChecks, transitionAllowed, transitionHint, transitionTargets, todayTaskIds, todayRelated, todayStress, todayBandwidth, todayEntry, visibleTaskIds, fieldName, canAddSubtask } from "./workflow.mjs";
import { ATTENTION_ACTIONS } from "./attention.mjs";
import { createBoard, statusLabel } from "./board.mjs";
import { createTaskDetail } from "./task-detail.mjs";
import { createCheckTooltips } from "./check-tooltip.mjs?v=compact-progress";
import { historyRows, historyTable } from "./history.mjs";
import { scopeSummary } from "./scope.mjs";
import { createProjectTabSorting } from "./project-tabs.mjs";
import { createGantt } from "./gantt.mjs";
import { createTodayResize } from "./today-resize.mjs";
import { filterValues, canonicalStatus, taskMoveNotes } from "./workflow.mjs";
import { createCatalogManager } from "./catalog-manager.mjs";
import { createSubtaskMove } from "./subtask-move.mjs";
import { createProjectSettings } from "./project-settings.mjs";
import { createDispatch } from "./dispatch.mjs";
import { createAiSettings } from "./ai-settings.mjs";
import { createAiPromptSettings } from "./ai-prompts.mjs";
import { createAgentTemplates } from "./agent-templates.mjs";
import { createRecentRuns } from "./recent-runs.mjs";
import { createCaresDialog, caresEntryView, caresHistoryView, CARES_HISTORY_FILTER } from "./cares.mjs";
import { createTodayPlanner } from "./today-planner.mjs";
import { createInbox, createInboxApi } from "./inbox.mjs";
import { flashNotificationTargets, taskNotificationTargets } from "./notification-focus.mjs";
import { createTaskEnrichPopup } from "./task-enrich.mjs";
import { createSubtaskPlanPopup } from "./subtask-plan.mjs";
import { createAskAi } from "./ask-ai.mjs";

const $ = (id) => document.getElementById(id);
const KEYS = { project: "proj_kanban_project", backlog: "proj_kanban_backlog", archive: "proj_kanban_archive", today: "proj_kanban_plate", status: "proj_kanban_status" };
function stored(key) { try { return localStorage.getItem(key); } catch { return null; } }
function remember(key, value) { try { localStorage.setItem(key, value); } catch { /* Storage preferences are optional; task data lives on the server. */ } }
const store = createStore();
const VIEW_MODES = ["board", "gantt", "stakeholders", "scenes"];
let view = VIEW_MODES.includes(stored("proj_kanban_view")) ? stored("proj_kanban_view") : "board";
let currentId = stored(KEYS.project), showBacklog = stored(KEYS.backlog) !== "closed", showArchived = stored(KEYS.archive) === "open";
let folded = stored(KEYS.today) !== "open", mobileStatus = canonicalStatus(stored(KEYS.status)) || "defining";
if (!COLUMNS.some((column) => column.id === mobileStatus)) mobileStatus = "defining";
if (stored(KEYS.status) && stored(KEYS.status) !== mobileStatus) remember(KEYS.status, mobileStatus);
let createAction = null, moveAction = null, todayAction = null, deleteAction = null, organizeAction = null, transferAction = null;
let dispatch = null;
let inbox = null;
const filters = { query: "", priority: "", stress: "", attention: "", scope: "", stakeholder: "", scene: "" };
let filterExpanded = false;
let filterOverflowExpanded = false;
$('priority-filter').replaceChildren(el("option", { value: "" }, ["All priorities"]), ...PRIORITIES.map((item) => el("option", { value: item.id }, [`${item.label} priority`])));
$("stress-filter").replaceChildren(el("option", { value: "" }, ["All stress levels"]), el("option", { value: "high-plus" }, ["High stress · 6–10"]), ...STRESS_LEVELS.map((item, index) => el("option", { value: item.id }, [`${item.label} · ${["0–3", "4–5", "6–8", "9–10"][index]}`])));
$("attention-filter").replaceChildren(el("option", { value: "" }, ["All attention"]), ...ATTENTION_ACTIONS.map((item) => el("option", { value: item.id, title: item.hint }, [item.label])));
$("scope-filter").replaceChildren(...[
  ["", "All scope states"], ["pending", "Awaiting alignment"], ["recorded", "Alignment recorded"],
  ["history", "Changes / history"], ["none", "No changes / history"],
].map(([value, label]) => el("option", { value }, [label])));
function clearFilters() {
  for (const key of Object.keys(filters)) { filters[key] = ""; if (!["stakeholder", "scene"].includes(key)) $(key === "query" ? "search" : `${key}-filter`).value = ""; }
}
const project = () => store.project(currentId);

function notify(error = null, retry = null) {
  const node = $("message");
  node.replaceChildren();
  node.hidden = !error;
  if (!error) return;
  node.append(el("span", {}, [error.message || String(error)]));
  if (retry) {
    const button = el("button", { class: "text-button", type: "button" }, ["Retry"]);
    button.addEventListener("click", () => safe(retry));
    node.append(button);
  }
}
async function safe(action) { try { return await action(); } catch (error) { notify(error); return false; } }
const menu = createMenu($("context-menu"));
createCheckTooltips();
const board = createBoard({ board: $("board"), todayList: $("today-list"), todayPanel: $("today-panel"), onOpen: (id, options) => safe(() => detail.open(id, options)), onMenu: openTaskMenu, onDrop: handleDrop, onAgent: (id) => safe(() => dispatch.openAgent(id)), onNewAgent: (id) => safe(() => dispatch.openLaunch(id)), onAgentHistory: (id) => safe(() => dispatch.openHistory(id)), runFor: (id) => dispatch?.watch(id) || null, onQuickAdd: async (title, projectId) => {
  await store.mutate("/api/tasks", { method: "POST", body: { project_id: projectId, title, status: "backlog" } });
  if (currentId === projectId) { clearFilters(); reveal("backlog"); }
}, onLocateParent: (parent) => {
  if (view === "gantt") { view = "board"; remember("proj_kanban_view", view); }
  reveal(parent.status);
}, onSubtask: (id) => openCreate("task", { parentId: id }), onToday: (id, add) => safe(() => add ? openToday(id) : removeToday(id)), onBandwidth: (id) => safe(() => openToday(id, { edit: true })), onMove: openMove, onDragStart: () => { folded = false; applyFold(); }, onAdd: (status) => status ? openCreate("task") : openCreate("project"), onError: notify });
let detail;
const aiSettings = createAiSettings({ onChange: () => detail?.refreshAi?.() });
const aiPromptSettings = createAiPromptSettings({ onChange: () => { detail?.refreshAi?.(); } });
createAskAi({ onOpenAiSettings: () => aiSettings.open() });
const agentTemplates = createAgentTemplates({
  onChange: (saved) => dispatch?.syncTemplateConfig?.(saved),
  onNavigate: (tab) => safe(() => dispatch.openFlowTab(tab)),
});
detail = createTaskDetail({ store, onMove: (id, status) => safe(() => openMove(id, status)), onToday: (id, add) => safe(() => add ? openToday(id) : removeToday(id)), onHistory: showTaskHistory, onAgentHistory: (id) => safe(() => dispatch.openHistory(id)), onMilestone: (projectId, milestoneId) => safe(() => {
  currentId = projectId; view = "gantt"; remember("proj_kanban_view", view); render(); gantt.openMilestone(milestoneId);
}), onManageStakeholders: (projectId) => catalogs.open(projectId, "stakeholders"), onManageMeetings: (projectId) => catalogs.open(projectId, "scenes"), onOpenAiSettings: () => aiSettings.open(), onOpenPromptSettings: () => aiPromptSettings.open(), onInboxComplete: (itemId, kind) => inbox?.complete?.(itemId, kind) });
function inboxTaskContext(taskId) {
  const task = store.task(taskId);
  if (!task) return null;
  return {
    status: task.status,
    title: String(task.title ?? ""),
    description: String(task.description ?? ""),
    attention_action: task.attention_action || "none",
    attention_note: String(task.attention_note ?? ""),
    checks: { ...(task.checks || {}) },
  };
}
function inboxTaskProject(taskId) {
  return store.state.projects.find((project) => (project.tasks || []).some((task) => task.id === taskId)) || null;
}
function inboxRelated(taskId) {
  const task = store.task(taskId);
  const project = inboxTaskProject(taskId);
  if (!task || !project) return [];
  const tasks = project.tasks || [];
  const related = [];
  const push = (entry, relation) => {
    if (!entry || related.length >= 20) return;
    const checks = entry.checks || {};
    const keys = relation === "parent" ? ["pain", "value", "scope", "deliverable", "criteria", "who"] : ["deliverable", "criteria"];
    const picked = {};
    for (const key of keys) {
      if (typeof checks[key] === "string" && checks[key].trim()) picked[key] = checks[key].trim().slice(0, 400);
    }
    const item = { title: String(entry.title || "").slice(0, 200), status: entry.status || "defining", relation, description: String(entry.description || "").trim().slice(0, 500) };
    if (Object.keys(picked).length) item.checks = picked;
    related.push(item);
  };
  if (task.parent_id) {
    push(tasks.find((entry) => entry.id === task.parent_id), "parent");
    for (const sibling of tasks) if (sibling.parent_id === task.parent_id && sibling.id !== taskId) push(sibling, "sibling");
  } else {
    for (const child of tasks) if (child.parent_id === taskId) push(child, "child");
  }
  return related;
}
function inboxFieldValue(task, field) {
  if (!task) return "";
  if (field === "title") return String(task.title ?? "");
  if (field === "description") return String(task.description ?? "");
  if (field === "attention_note") return String(task.attention_note ?? "");
  if (field.startsWith("checks.")) return String((task.checks || {})[field.slice("checks.".length)] ?? "");
  return "";
}
async function applyInboxEnrichFields(taskId, updates, expected) {
  const task = store.task(taskId);
  if (!task) throw new Error("This task no longer exists.");
  for (const [field, before] of Object.entries(expected)) {
    if (inboxFieldValue(task, field) !== String(before ?? "")) throw new Error("A selected field changed after generation. Regenerate before applying it.");
  }
  const body = { record_log: true, log_origin: {} };
  const checks = {};
  const checkOrigin = {};
  for (const [field, value] of Object.entries(updates)) {
    if (field === "title" || field === "description" || field === "attention_note") {
      body[field] = value;
      body.log_origin[field] = inboxFieldValue(task, field);
    } else if (field.startsWith("checks.")) {
      const key = field.slice("checks.".length);
      checks[key] = value;
      checkOrigin[key] = inboxFieldValue(task, field);
    }
  }
  if (Object.keys(checks).length) {
    body.checks = checks;
    body.log_origin.checks = checkOrigin;
  }
  await store.mutate(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "PATCH", body });
}
function openInboxDraft(taskId, draft, itemId) {
  const task = store.task(taskId);
  if (!task) { notify(new Error("This task no longer exists.")); return; }
  const dialog = document.getElementById("task-enrich-dialog");
  const popup = createTaskEnrichPopup({
    taskId,
    projectTitle: inboxTaskProject(taskId)?.name || "",
    getContext: () => inboxTaskContext(taskId),
    getRelated: () => inboxRelated(taskId),
    applyFields: (updates, expected) => applyInboxEnrichFields(taskId, updates, expected),
    isActive: () => dialog.open && Boolean(store.task(taskId)),
    openAiSettings: () => aiSettings.open(),
    openPromptSettings: () => aiPromptSettings.open(),
    onApplied: ({ fields }) => { if (itemId) inbox?.complete?.(itemId, "draft", `Applied ${fields.length} field(s)`, fields); },
  });
  const cleanup = () => { popup.dispose(); dialog.removeEventListener("close", cleanup); };
  dialog.addEventListener("close", cleanup);
  if (draft) popup.openTaskResult(draft);
  else popup.openTask();
}
function openInboxSplit(taskId, split, itemId) {
  const task = store.task(taskId);
  if (!task) { notify(new Error("This task no longer exists.")); return; }
  const dialog = document.getElementById("subtask-plan-dialog");
  const popup = createSubtaskPlanPopup({
    taskId,
    projectTitle: inboxTaskProject(taskId)?.name || "",
    getContext: () => inboxTaskContext(taskId),
    getRelated: () => inboxRelated(taskId),
    applyFields: (updates, expected) => applyInboxEnrichFields(taskId, updates, expected),
    createSubtasks: async (planned) => {
      await store.mutate(`/api/tasks/${encodeURIComponent(taskId)}/subtasks`, { method: "POST", body: { subtasks: planned } });
    },
    isActive: () => dialog.open && Boolean(store.task(taskId)),
    openAiSettings: () => aiSettings.open(),
    onCreated: ({ count }) => { if (itemId) inbox?.complete?.(itemId, "split", `Created ${count} subtask(s)`); },
  });
  const cleanup = () => { popup.dispose(); dialog.removeEventListener("close", cleanup); };
  dialog.addEventListener("close", cleanup);
  if (split) popup.openWithResult(split);
  else popup.open();
}

const gantt = createGantt({ host: $("gantt-workspace"), store, onOpen: (id, options) => safe(() => detail.open(id, options)), onError: notify });
const catalogs = createCatalogManager({ store, onChange: (projectId) => detail.refreshCollaboration(projectId) });
const projectSettings = createProjectSettings({ store });
dispatch = createDispatch({ store, onChange: () => { if (store.state?.projects?.length) render(); inbox?.reload?.(); }, onOpenSettings: () => projectSettings.open(currentId),
  onOpenTemplates: () => agentTemplates.open(),
  onTaskHistory: (id, runId) => showTaskHistory(id, null, runId),
  onOpenTask: (id, field) => safe(() => detail.open(id, { checks: Boolean(field && !["title", "description", "attention_note"].includes(field)), checkId: field, attention: field === "attention_note" })),
});
const recentRuns = createRecentRuns({
  store,
  onOpenRun: (runId) => safe(() => dispatch.openRun(runId, { view: "run" })),
});
const caresDialog = createCaresDialog({ store, onHistory: () => showCaresHistory() });
const todayPlanner = createTodayPlanner({
  store,
  onEditCares: () => caresDialog.open(),
  onApplied: () => { folded = false; remember(KEYS.today, "open"); applyFold(); inbox.reload(); },
  onOpenTask: (id) => safe(() => detail.open(id)),
});
inbox = createInbox({
  store,
  onSettingsVisibility: () => render(),
  onOpenTask: (id, options = {}) => safe(async () => {
    if (options.notificationFocus) {
      if (detail.dirty) throw new Error("Save or close the current task draft before viewing this result.");
      await store.command("/api/inbox");
    }
    if (options.ai === "task") { openInboxDraft(id, options.inboxDraft, options.inboxItemId); return; }
    if (options.subtaskPlan) { openInboxSplit(id, options.inboxSplit, options.inboxItemId); return; }
    await detail.open(id, options);
    if (options.notificationFocus) flashNotificationTargets(taskNotificationTargets($("task-detail"), options.notificationFocus));
  }),
  onOpenLaunch: (taskId, options) => safe(() => dispatch.openLaunch(taskId, options || {})),
  onOpenMilestone: (projectId, milestoneId) => safe(() => {
    currentId = projectId; view = "gantt"; remember("proj_kanban_view", view); render(); gantt.openMilestone(milestoneId);
  }),
  onOpenTodayPlanner: () => safe(() => todayPlanner.open()),
  onEditCares: () => caresDialog.open(),
  onOpenRun: (runId, options) => safe(async () => {
    await dispatch.openRun(runId, options || { view: "run" });
    if (options?.notificationFocus) flashNotificationTargets([$("dispatch-run-dialog").querySelector(".dialog-body") || $("dispatch-run-dialog")]);
  }),
  onViewToday: (projectId, focus) => safe(async () => {
    if (detail.dirty) throw new Error("Save or close the current task draft before viewing this result.");
    await store.command("/api/inbox");
    if (projectId && !store.state.projects.some((p) => p.id === projectId)) throw new Error("The result's project is no longer available.");
    if (projectId) currentId = projectId;
    folded = false; remember(KEYS.today, "open"); render(); applyFold();
    const rows = (focus?.task_ids || []).flatMap((id) => [...$("today-panel").querySelectorAll(`[data-task-id="${CSS.escape(id)}"]`)]);
    flashNotificationTargets(rows.length ? rows : [$("today-panel")]);
  }),
  onViewExecution: (item) => {
    const dialog = $("inbox-run-details");
    $("inbox-run-details-body").replaceChildren(el("h3", {}, [item.title]), el("p", {}, [item.execution?.changes || item.whyNow]));
    if (!dialog.open) dialog.showModal();
    flashNotificationTargets([$("inbox-run-details-body")]);
  },
  onOpenTodayPlan: (plan) => safe(() => todayPlanner.openWithPlan(plan)),
  onOpenIdea: (item) => safe(() => openCreate("task", { inboxIdea: item })),
  onError: (error) => notify(error),
});
document.addEventListener("kanban:open-agent-run", (event) => {
  if (!event.detail?.runId) return;
  if ($("history-dialog").open) $("history-dialog").close();
  const { runId, taskId, focusArtifact, focusField, historyOpen, view } = event.detail;
  const openRun = () => dispatch.openRun(runId, {
    view: view || "review",
    historyOpen: historyOpen !== false,
    taskId,
    focusArtifact: focusArtifact || null,
    focusField: focusField || null,
  });
  if ($("task-detail").open) {
    safe(async () => { try { await detail.close({ restoreFocus: false }); } catch { /* navigation still opens the run */ } openRun(); });
  } else {
    safe(openRun);
  }
});
function toggleFilter(key, value) {
  const selected = filterValues(filters[key]);
  filters[key] = !value ? [] : selected.includes(value) ? selected.filter((id) => id !== value) : [...selected, value];
  render();
  const host = key === "stakeholder" ? $("stakeholder-filter") : $(view === "scenes" ? "meeting-view-filter" : "scene-filter");
  const button = host.querySelector(`[data-filter-value="${CSS.escape(value)}"]`);
  (button?.getClientRects().length ? button : $("toggle-filters"))?.focus({ preventScroll: true });
}
function renderTagFilter(key, options, host = $(`${key}-filter`)) {
  const selected = filterValues(filters[key]);
  const scroll = host.scrollLeft;
  host.replaceChildren(...[["", "All"], ...options].map(([id, label]) => {
    const button = el("button", { class: "button quiet selection-tag", type: "button", "data-filter-value": id, "aria-pressed": id ? selected.includes(id) : !selected.length }, [label]);
    button.addEventListener("click", () => toggleFilter(key, id)); return button;
  }));
  host.scrollLeft = scroll;
}
for (const mode of VIEW_MODES) $("view-" + mode).addEventListener("click", () => {
  if (gantt.busy) return;
  if (inbox?.settingsOpen && !inbox.closeSettings()) return;
    view = mode; filterExpanded = false; filterOverflowExpanded = false; remember("proj_kanban_view", mode); render();
});

function applyFold() {
  $("today-content").hidden = folded;
  $("today-panel").classList.toggle("is-folded", folded);
  $("fold-today").setAttribute("aria-expanded", String(!folded));
  $("fold-today").setAttribute("aria-label", folded ? "Expand today focus" : "Collapse today focus");
  $("fold-today").replaceChildren(icon("chevron"));
  $("fold-today").style.transform = folded ? "rotate(180deg)" : "";
}

function render() {
  if (!project()) currentId = store.state.projects[0]?.id || null;
  const current = project();
  dispatch?.syncProject(currentId);
  const boardView = view !== "gantt";
  $("board-workspace").hidden = !boardView || inbox?.settingsOpen;
  $("gantt-workspace").hidden = view !== "gantt" || inbox?.settingsOpen;
  $("board-column-switches").hidden = !boardView;
  $("mobile-status").hidden = !boardView;
  for (const mode of VIEW_MODES) $("view-" + mode).setAttribute("aria-pressed", String(view === mode));
  for (const [key, collection] of [["stakeholder", "stakeholders"], ["scene", "scenes"]]) {
    filters[key] = filterValues(filters[key]).filter((id) => id === "unassigned" || current?.[collection]?.some((item) => item.id === id));
  }
  const meetingOptions = [...(current?.scenes || []).map((item) => [item.id, item.name]), ["unassigned", "No meeting type"]];
  renderTagFilter("scene", meetingOptions);
  renderTagFilter("scene", meetingOptions, $("meeting-view-filter"));
  renderTagFilter("stakeholder", [...(current?.stakeholders || []).map((item) => [item.id, item.name]), ["unassigned", "No stakeholder"]]);
  $("perspective-filters").hidden = !["stakeholders", "scenes"].includes(view);
  $("stakeholder-filter-row").hidden = view !== "stakeholders";
  $("meeting-filter-row").hidden = view !== "scenes";
  $("scene-filter-row").hidden = view === "scenes";
  if (!current?.stakeholders?.length) $("stakeholder-filter").append(el("span", { class: "field-hint" }, ["No stakeholders configured. Use the project menu → Manage stakeholders."]));
  if (!current?.scenes?.length) $("meeting-view-filter").append(el("span", { class: "field-hint" }, ["No meeting types configured. Use the project menu → Manage meetings."]));
  if (!current?.scenes?.length) $("scene-filter").append(el("span", { class: "field-hint" }, ["No meeting types configured. Use the project menu → Manage meetings."]));
  $("toggle-filters").disabled = !current;
  $("toggle-filters").setAttribute("aria-expanded", String(filterExpanded));
  renderActiveFilters(current);
  renderFilterPanels();
  remember(KEYS.project, currentId || "");
  document.title = current ? `${current.name} · Project board` : "Project board";
  const tasks = current?.tasks || [];
  const active = tasks.filter((task) => !["delivering", "archived"].includes(task.status));
  const blocked = tasks.filter((task) => task.status === "blocked").length;
  const planned = todayTaskIds(current);
  const matches = visibleTaskIds(tasks, filters).size;
  $("clear-filters").hidden = !hasTaskFilters(filters);
  $("project-summary").textContent = current ? `${active.length} open task${active.length === 1 ? "" : "s"} · ${blocked} blocked · ${planned.size} for today${hasTaskFilters(filters) ? ` · ${matches} shown (including parent context)` : ""}` : "A little space to see what matters.";
  const tabs = $("project-tabs"), scroll = tabs.scrollLeft;
  tabs.replaceChildren();
  for (const item of store.state.projects) {
    const tab = el("button", { type: "button", class: "project-tab", draggable: "true", "data-project-id": item.id, "aria-current": item.id === currentId ? "page" : null, title: `${item.name} · Drag to reorder (Alt + ← / →)` }, [icon("folder", 14), el("span", {}, [item.name])]);
    tabs.append(tab);
  }
  tabs.scrollLeft = scroll;
  $("project-menu-button").disabled = !current;
  $("toggle-backlog").setAttribute("aria-pressed", String(showBacklog));
  $("toggle-archive").setAttribute("aria-pressed", String(showArchived));
  $("backlog-count").textContent = tasks.filter((task) => task.status === "backlog").length;
  $("archive-count").textContent = tasks.filter((task) => task.status === "archived").length;
  $("mobile-status").value = mobileStatus;
  $("today-panel").hidden = !current;
  $("today-count").textContent = planned.size;
  const stress = todayStress(current);
  const stressHint = stress.total ? `${STRESS_LEVELS.map((level, index) => `${level.label}: ${stress.counts[index]}`).join(" · ")} · Average ${stress.average}/10 · Pending Today entries only; high stress means 6–10` : "No pending Today tasks";
  $("today-stress").replaceChildren(
    stress.total ? el("span", { class: "stress-distribution", role: "img", "aria-label": stressHint, title: stressHint }, STRESS_LEVELS.map((level, index) => el("span", { class: `stress-segment stress-${level.id}`, style: `width:${stress.counts[index] / stress.total * 100}%` }))) : null,
    el("span", { title: stressHint }, [stress.total ? `High stress ${stress.high}/${stress.total} · ${stress.percent}%` : "No pending tasks"]),
  );
  $("today-subtitle").textContent = "Drag here to plan · Tasks keep their status";
  const caresEntry = caresEntryView(store.state?.cares);
  $("cares-entry-label").textContent = caresEntry.label;
  $("open-cares").title = caresEntry.title;
  $("open-cares").setAttribute("aria-label", caresEntry.title);
  const bandwidth = todayBandwidth(store.state.projects, store.state.settings?.daily_bandwidth ?? 6);
  $("today-bandwidth").replaceChildren(
    el("span", { class: "bandwidth-track", "aria-hidden": "true" }, [el("span", { style: `width:${Math.min(100, bandwidth.percent)}%` })]),
    el("span", {}, [`Bandwidth ${bandwidth.used}/${bandwidth.capacity}h · ${bandwidth.percent}% · ${bandwidth.over ? `${-bandwidth.remaining}h over` : `${bandwidth.remaining}h left`}${bandwidth.missing ? ` · ${bandwidth.missing} unallocated` : ""}`]),
  );
  $("today-bandwidth").classList.toggle("is-over", bandwidth.over);
  $("today-bandwidth").title = "Shared daily allocation across all projects. Completed tasks keep their allocation until removed; entries without hours are unallocated.";
  board.render({ project: current, rules: store.workflow, filters, showBacklog, showArchived, mobileStatus, stakeholderIds: view === "stakeholders" ? filterValues(filters.stakeholder) : [] });
  if (view === "gantt") gantt.render({ project: current, filters, rules: store.workflow });
  applyFold();
}

function reveal(status) {
  mobileStatus = status;
  remember(KEYS.status, status);
  if (status === "backlog") { showBacklog = true; remember(KEYS.backlog, "open"); }
  if (status === "archived") { showArchived = true; remember(KEYS.archive, "open"); }
  render();
}

function rootsCount(status, excluding = null) { return (project()?.tasks || []).filter((task) => task.status === status && !task.parent_id && task.id !== excluding).length; }
function focusCard(id) { if (id) [...document.querySelectorAll(`.card[data-task-id="${CSS.escape(id)}"]`)].find((card) => card.getClientRects().length)?.focus({ preventScroll: true }); }

function openCreate(mode, options = {}) {
  const inboxIdea = options.inboxIdea || null;
  if (mode === "task" && !project() && !inboxIdea) return;
  createAction = { mode, projectId: currentId, ...options };
  $("create-form").reset();
  showError("create-error");
  const rename = mode === "rename", isProject = mode === "project" || rename, child = Boolean(options.parentId);
  $("create-checks").hidden = isProject || child;
  $("create-checks").replaceChildren(...(isProject || child ? [] : inboxIdea ? ["scope", "deliverable", "criteria"].map((id) => questionField({ id, label: { scope: "Scope", deliverable: "Deliverable", criteria: "Criteria" }[id] }, inboxIdea.checks?.[id] || "", { required: false })) : questionsFor("backlog", store.workflow).map((item) => questionField(item, "", { required: true }))));
  $("create-title").textContent = rename ? "Rename project" : isProject ? "New project" : child ? "New subtask" : "New task";
  $("create-field-label").firstChild.textContent = isProject ? "Project name" : "What needs to happen?";
  $("create-name").maxLength = isProject ? 80 : 200;
  $("create-name").value = inboxIdea ? inboxIdea.title : rename ? project().name : "";
  $("create-submit").textContent = rename ? "Save name" : isProject ? "Create project" : child ? "Create subtask" : "Create task";
  $("create-note").textContent = inboxIdea ? `${inboxIdea.description}\nCreates in “${inboxIdea.projectName}” as Backlog. Source task: ${inboxIdea.sourceTaskId || "Not recorded"}; run: ${inboxIdea.sourceRunId || "Not recorded"}. No Today addition or Agent launch.` : isProject ? "A space for a project, a theme, or your own rhythm." : child ? `It starts in the parent's current stage, then keeps its own status and progress. Parent: ${store.task(options.parentId).title} (${stageName(store.task(options.parentId).status)}).` : "It starts in Backlog. Shape it when you're ready.";
  openDialog("create-dialog");
  $("create-name").focus();
}

$("create-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const action = createAction, name = $("create-name").value.trim();
  submitDialog(event.currentTarget, "create-error", async () => {
    if (!name) throw new Error("Please give it a name.");
    if (action.inboxIdea) {
      const path = `/api/inbox/items/${encodeURIComponent(action.inboxIdea.id)}/create-task`;
      const next = await store.mutate(path, { method: "POST", body: { confirm: true, title: name, checks: readChecks(event.currentTarget) } });
      const projection = await createInboxApi().load();
      const created = projection.items.find((item) => item.id === action.inboxIdea.id)?.result?.created_task;
      const target = (next.projects || []).find((item) => item.id === created?.project_id);
      const task = target?.tasks.find((task) => task.id === created.task_id);
      if (task) { currentId = target.id; clearFilters(); reveal(task.status); inbox.reload(); return created.task_id; }
      return false;
    }
    if (action.mode === "project") {
      const next = await store.mutate("/api/projects", { method: "POST", body: { name } });
      currentId = next.projects.at(-1).id;
      clearFilters(); render();
    } else if (action.mode === "rename") await store.mutate(`/api/projects/${encodeURIComponent(action.projectId)}`, { method: "PATCH", body: { name } });
    else {
      const checks = action.parentId ? {} : readChecks(event.currentTarget);
      if (!action.parentId && (!checks.pain || !checks.value)) throw new Error("Please answer Pain and Value.");
      const parent = action.parentId ? store.task(action.parentId) : null;
      if (action.parentId && !parent) throw new Error("The parent task is no longer available. Reload the board and try again.");
      const next = await store.mutate("/api/tasks", { method: "POST", body: { project_id: action.projectId, title: name, status: parent ? parent.status : "backlog", parent_id: action.parentId || null, checks } });
      const created = next.projects.find((item) => item.id === action.projectId).tasks.at(-1);
      clearFilters();
      if (action.parentId) board.expand(action.parentId);
      reveal(created.status);
      return created.id;
    }
  }, focusCard);
});

function openMove(id, status, options = {}) {
  const task = store.task(id);
  if (!task || task.status === status) return;
  if (!transitionAllowed(task.status, status, store.workflow)) throw new Error(transitionHint(task.status, status) || `That move is not available from ${stageName(task.status)}.`);
  moveAction = { id, status, parentId: task.parent_id || null, ...options };
  $("move-form").reset(); showError("move-error");
  $("move-title").textContent = task.title;
  $("move-note").textContent = [options.removeToday ? "Removes this task from Today." : "", task.parent_id ? "Parent preserved; siblings unchanged." : ""].filter(Boolean).join(" ");
  $("move-note").hidden = !$("move-note").textContent;
  $("move-route").replaceChildren(statusLabel(task.status), icon("arrow", 16), statusLabel(status));
  $("move-context").replaceChildren();
  for (const note of taskMoveNotes(task, status, project().tasks)) $("move-context").append(el("p", { class: "field-hint", "data-family-note": "true" }, [note]));
  if (status === "delivering" || task.status === "delivering" && status === "archived") {
    const agreementSummary = scopeSummary(task);
    const reference = el("details", { class: "move-reference" }, [el("summary", {}, [agreementSummary.pending ? "Delivery reference · Alignment pending" : "Delivery reference"]), reviewFields(["class", "who", "scope", "deliverable", "criteria", "pain", "value"].map((id) => [fieldName(id), id === "class" ? QUESTIONS.defining[0].options.find(([value]) => value === task.checks?.class)?.[1] || "Not defined" : task.checks?.[id] || "Not defined"]))]);
    $("move-context").append(reference);
  }
  const questions = moveQuestions(task, status, store.workflow, store.state.settings);
  $("move-fields").replaceChildren(...questions.map((item) => questionField(item, task.checks?.[item.id] || "", { required: true, compact: true })));
  $("move-fields").hidden = !questions.length;
  moveAction.subtaskMove = createSubtaskMove(task, status, project().tasks);
  moveAction.subtaskMove.node.addEventListener("change", (event) => {
    if (event.target.name === "update_subtasks") for (const note of $("move-context").querySelectorAll("[data-family-note]")) note.hidden = event.target.checked;
  });
  $("move-context").append(moveAction.subtaskMove.node);
  openDialog("move-dialog");
  $("move-fields").querySelector("textarea, input, select")?.focus();
}

$("move-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const action = moveAction, checks = readChecks($("move-fields"));
  submitDialog(event.currentTarget, "move-error", async () => {
    const family = action.subtaskMove.read();
    if (Object.values(checks).some((value) => !value)) throw new Error("Please answer the remaining questions before moving.");
    // Capture the move, but don't write it before the Today entry is also confirmed.
    if (action.addToday) return { ...action, checks, family };
    if (action.removeToday) await store.mutate(`/api/tasks/${encodeURIComponent(action.id)}/unplate`, { method: "POST", body: { new_status: action.status, checks, ...family } });
    else {
      const params = new URLSearchParams({ new_status: action.status, parent_id: action.parentId || "" });
      if (action.index != null || !action.parentId) params.set("index", String(action.index ?? rootsCount(action.status, action.id)));
      await store.mutate(`/api/tasks/${encodeURIComponent(action.id)}/move?${params}`, { method: "POST", body: { checks, ...family } });
    }
    reveal(action.status);
    return { id: action.id };
  }, (result) => { moveAction = null; if (result.addToday) safe(() => openToday(result.id, { status: result.status, checks: result.checks, family: result.family })); else focusCard(result.id); });
});
$("move-dialog").addEventListener("close", () => {
  if (!$("move-dialog").open) moveAction = null;
});

async function openToday(id, options = {}) {
  const task = store.task(id);
  if (!task || !options.edit && todayTaskIds(project()).has(id)) return;
  if (task.status === "archived") throw new Error("Archived tasks stay off today focus.");
  const status = options.status || task.status, checks = options.checks || {};
  if (status === "archived" || !transitionAllowed(task.status, status, store.workflow)) throw new Error(transitionHint(task.status, status) || "That move is not available for today focus.");
  const related = options.edit ? [] : todayRelated(project(), task), capacityCheck = store.state.settings?.plate_check !== false;
  todayAction = { id, status, checks, family: options.family || {}, edit: Boolean(options.edit), capacityCheck, related, replaceRelated: related.length > 0 };
  $("today-form").reset(); showError("today-error");
  $("today-form").elements.bandwidth.value = options.edit ? todayEntry(project(), id)?.bandwidth ?? "" : "";
  $("today-dialog-title").textContent = options.edit ? "Adjust bandwidth" : "Add to today";
  $("today-submit").textContent = options.edit ? "Save bandwidth" : "Add to today";
  $("replace-related-label").hidden = !related.length;
  $("today-form").elements.replace_related.required = related.length > 0;
  $("replace-related-text").textContent = `Replace ${related.map((item) => `“${item.title}”`).join(", ")} in Today with this ${task.parent_id ? "subtask" : "task"}. Their task data and parent relationships stay unchanged.`;
  $("today-task-name").textContent = `Allocate today's hours for “${task.title}”. ${status === task.status ? `It keeps its ${stageName(task.status)} status.` : `Confirming also moves it to ${stageName(status)}. Until then, nothing changes.`} This allocation belongs to the Today entry, not to the task's permanent notes.`;
  if (options.family?.update_subtasks) $("today-task-name").textContent += ` Confirming also updates its subtasks to ${stageName(status)}. Only the parent's required checks apply; subtask answers stay unchanged.`;
  $("force-entry-label").hidden = !capacityCheck || !store.state.settings?.plate_force;
  refreshTodayCapacity();
  openDialog("today-dialog");
  $("today-form").elements.bandwidth.focus();
}
async function removeToday(id) {
  if (!todayTaskIds(project()).has(id)) return;
  await store.mutate(`/api/tasks/${encodeURIComponent(id)}/unplate`, { method: "POST", body: {} });
}
function refreshTodayCapacity() {
  if (!todayAction) return;
  const action = todayAction;
  const bandwidth = todayBandwidth(store.state.projects, store.state.settings?.daily_bandwidth ?? 6, action.edit ? [action.id] : action.related.map((task) => task.id));
  const hours = Number($("today-form").elements.bandwidth.value) || 0;
  $("today-capacity").textContent = `Across all projects: ${bandwidth.used}h already allocated · ${bandwidth.remaining}h available · ${Math.round((bandwidth.used + hours) * 1e10) / 1e10}/${bandwidth.capacity}h after this allocation.${bandwidth.missing ? ` ${bandwidth.missing} existing entries still need hours.` : ""}`;
}
$("today-form").elements.bandwidth.addEventListener("input", refreshTodayCapacity);
$("today-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const fields = event.currentTarget.elements;
  const action = todayAction, body = { bandwidth: Number(fields.bandwidth.value), force: fields.force.checked && Boolean(store.state.settings?.plate_force), new_status: action.status, checks: action.checks, replace_related: fields.replace_related.checked, ...action.family };
  submitDialog(event.currentTarget, "today-error", async () => {
    if (action.replaceRelated && !body.replace_related) throw new Error("Confirm replacing the related Today entries first.");
    if (!Number.isFinite(body.bandwidth) || body.bandwidth <= 0) throw new Error("Allocate a positive number of hours.");
    await store.mutate(`/api/tasks/${encodeURIComponent(action.id)}/plate`, { method: action.edit ? "PATCH" : "POST", body });
    folded = false; remember(KEYS.today, "open"); reveal(action.status);
  });
});

async function handleDrop(plan) {
  const task = store.task(plan.id);
  if (!task) return;
  if (plan.status !== task.status) return openMove(task.id, plan.status, plan);
  if (plan.addToday) return openToday(task.id);
  if (plan.removeToday) return removeToday(task.id);
  if (plan.destination === "today") return;
  const params = new URLSearchParams({ new_status: task.status, parent_id: plan.parentId || "", index: String(plan.index ?? rootsCount(task.status, task.id)) });
  await store.mutate(`/api/tasks/${encodeURIComponent(task.id)}/move?${params}`, { method: "POST", body: {} });
}

function openTaskMenu(id, anchor) {
  const task = store.task(id);
  if (!task) return;
  const planned = todayTaskIds(project()).has(id);
  const item = (label, name, run, extra = {}) => ({ label, icon: name, run, onError: notify, ...extra });
  const run = typeof dispatch === "undefined" ? null : dispatch?.watch(id);
  const items = [item("Open details", "edit", () => detail.open(id))];
  if (run) items.push(item(run.runCount > 1 ? `View agent runs (${run.runCount})` : "View agent run", "spark", () => { if (typeof dispatch !== "undefined") return dispatch.openRun(run.id); }));
  if (planned) items.push(item(run ? "Launch another agent run…" : "Launch agent…", "spark", () => { if (typeof dispatch !== "undefined") return dispatch.openLaunch(id); }));
  if (task.status !== "archived") items.push(item(planned ? "Remove from today" : "Add to today", "sun", () => planned ? removeToday(id) : openToday(id)));
  if (planned) items.push(item("Adjust bandwidth", "edit", () => openToday(id, { edit: true })));
  items.push({ separator: true }, { caption: "Next steps" });
  for (const column of transitionTargets(task.status, store.workflow)) items.push(item(column.id === "blocked" ? "Mark blocked" : `Move to ${column.name}`, "arrow", () => openMove(id, column.id)));
  items.push({ separator: true });
  items.push(item("Move to another project…", "folder", () => openTransfer(id)));
  const children = project().tasks.filter((child) => child.parent_id === id);
  if (canAddSubtask(task)) items.push(item("Add a subtask", "plus", () => openCreate("task", { parentId: id })));
  if (task.parent_id) items.push(item("Make top-level task", "folder", () => handleDrop({ id, status: task.status, parentId: null, index: rootsCount(task.status, id) })));
  if (canAddSubtask(task) && !children.length && project().tasks.some((candidate) => candidate.id !== id && canAddSubtask(candidate))) items.push(item("Make a subtask…", "folder", () => openOrganize(id)));
  items.push(item("View change history", "history", () => showTaskHistory(id)), item("Delete task…", "trash", () => openDeleteTask(id), { danger: true }));
  menu.open(anchor, items);
}

function openTransfer(id) {
  const source = store.state.projects.find((item) => item.tasks.some((task) => task.id === id));
  const task = store.task(id);
  if (!source || !task) return;
  const targets = store.state.projects.filter((item) => item.id !== source.id);
  transferAction = { id, sourceId: source.id, status: task.status };
  $("transfer-form").reset(); showError("transfer-error");
  const children = source.tasks.filter((item) => item.parent_id === id);
  const ids = new Set([id, ...children.map((item) => item.id)]);
  const milestones = (source.milestones || []).filter((item) => item.task_ids?.some((id) => ids.has(id)));
  const crossing = source.tasks.some((item) => (item.predecessor_ids || []).some((predecessor) => ids.has(item.id) !== ids.has(predecessor)));
  $("transfer-note").textContent = [
    `“${task.title}” keeps its status, progress, notes, dates and history.`,
    children.length ? `Its ${children.length} subtask(s) move with it, keeping their own states.` : "",
    task.parent_id ? "This subtask becomes a top-level task; its parent and siblings stay here." : "",
    milestones.length ? `References will be removed from: ${milestones.map((item) => item.title).join(" · ")}. Milestones stay in this project.` : "",
    crossing ? "Dependency links to tasks left in this project will be removed. Internal links and task dates stay unchanged." : "",
    "Active Today allocations move with the task, keeping their hours. Related stakeholder and meeting definitions are copied if needed.",
    targets.length ? "" : "Create another project first, then transfer this task.",
  ].filter(Boolean).join(" ");
  $("transfer-form").elements.project_id.replaceChildren(el("option", { value: "" }, ["Choose a project…"]), ...targets.map((item) => el("option", { value: item.id }, [item.name])));
  openDialog("transfer-dialog");
  $("transfer-form").elements.project_id.focus();
}

$("transfer-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const action = transferAction, targetId = event.currentTarget.elements.project_id.value;
  submitDialog(event.currentTarget, "transfer-error", async () => {
    await store.mutate(`/api/tasks/${encodeURIComponent(action.id)}/transfer`, { method: "POST", body: { project_id: targetId, expected_project_id: action.sourceId } });
    currentId = targetId; clearFilters(); reveal(action.status);
    return action.id;
  }, focusCard);
});

function openOrganize(id) {
  const task = store.task(id);
  organizeAction = id;
  $("organize-form").reset(); showError("organize-error");
  $("organize-note").textContent = `“${task.title}” keeps its ${stageName(task.status)} status and independent progress. If both parent and child are in Today, only one reference will remain.`;
  $("organize-form").elements.parent_id.replaceChildren(el("option", { value: "" }, ["Choose a parent…"]), ...project().tasks.filter((candidate) => candidate.id !== id && canAddSubtask(candidate)).map((candidate) => el("option", { value: candidate.id }, [`${candidate.title} · ${stageName(candidate.status)}`])));
  openDialog("organize-dialog");
}
$("organize-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const id = organizeAction, parentId = event.currentTarget.elements.parent_id.value;
  submitDialog(event.currentTarget, "organize-error", () => handleDrop({ id, status: store.task(id).status, parentId, index: project().tasks.filter((task) => task.parent_id === parentId && task.id !== id).length }), () => { board.expand(parentId); focusCard(id); });
});

function openDeleteTask(id) {
  const task = store.task(id);
  if (!task) return;
  const children = project().tasks.filter((child) => child.parent_id === id);
  const gone = new Set([id, ...children.map((child) => child.id)]);
  const impacted = (project().milestones || []).filter((m) => m.task_ids?.some((taskId) => gone.has(taskId)));
  const dependents = project().tasks.filter((candidate) => !gone.has(candidate.id) && candidate.predecessor_ids?.some((taskId) => gone.has(taskId)));
  deleteAction = { path: `/api/tasks/${encodeURIComponent(id)}` };
  $("confirm-title").textContent = "Delete this task?";
  $("confirm-note").textContent = `“${task.title}”${children.length ? ` and its ${children.length} subtask${children.length === 1 ? "" : "s"}` : ""} will be deleted.${impacted.length ? ` References will be removed from: ${impacted.map((m) => m.title).join(" · ")}. Review those milestone criteria afterwards.` : ""}${dependents.length ? ` Dependency links to the deleted tasks will be removed from: ${dependents.map((item) => item.title).join(" · ")}. Those tasks will not be deleted; removing a dependency does not pull their dates earlier. Review their dependencies afterwards.` : ""} This cannot be undone; you can create a backup in Settings first.`;
  showError("confirm-error"); openDialog("confirm-dialog");
}
function openDeleteProject() {
  const current = project();
  if (!current) return;
  deleteAction = { path: `/api/projects/${encodeURIComponent(current.id)}` };
  $("confirm-title").textContent = "Delete this project?";
  $("confirm-note").textContent = `“${current.name}” and all its tasks and milestones will be deleted. This cannot be undone; you can create a backup in Settings first.`;
  showError("confirm-error"); openDialog("confirm-dialog");
}
$("confirm-form").addEventListener("submit", (event) => { event.preventDefault(); const action = deleteAction; submitDialog(event.currentTarget, "confirm-error", () => store.mutate(action.path, { method: "DELETE" })); });

async function showTaskHistory(id, field = null, runId = null) {
  const task = store.task(id);
  if (!task) return;
  let events;
  try { events = await store.history({ entity_type: "task", entity_id: id }); }
  catch (error) { notify(error); return; }
  const rows = historyRows(events, field).filter((row) => !runId || row.agent_run_id === runId);
  $("history-eyebrow").textContent = task.title;
  $("history-title").textContent = runId ? "Agent round · review & adopted changes" : field ? `${field === "attention" ? "Attention" : fieldName(field)} · history` : "Change history";
  const content = $("history-content");
  content.replaceChildren(el("p", { class: "dialog-note" }, ["Saved changes, newest first. Autosave keeps the data safe; finishing an editing session records its net changes here."]));
  if (runId) content.append(el("p", { class: "field-hint" }, [`Current task: ${task.title} (${id}). Showing this Agent round's human review and selected field writes; source links open its run details.`]));
  content.append(historyTable(rows));
  openDialog("history-dialog");
}

function reviewFields(fields) { return el("dl", {}, fields.flatMap(([label, value]) => [el("dt", {}, [label]), el("dd", {}, [value || "No note"]) ])); }
async function showCaresHistory() {
  let events;
  try { events = await store.history(CARES_HISTORY_FILTER); }
  catch (error) { notify(error); return; }
  const view = caresHistoryView(events);
  $("history-eyebrow").textContent = view.eyebrow;
  $("history-title").textContent = view.title;
  const content = $("history-content");
  content.replaceChildren(
    el("p", { class: "dialog-note" }, [view.note]),
    historyTable(view.rows, "Cares history"),
  );
  openDialog("history-dialog");
}

$("fold-today").addEventListener("click", () => { folded = !folded; remember(KEYS.today, folded ? "closed" : "open"); applyFold(); });
createTodayResize({ panel: $("today-panel"), handle: $("today-resize"), workspace: () => $(view === "gantt" ? "gantt-workspace" : "board-workspace"), expand: () => { folded = false; applyFold(); } });
$("today-panel").querySelector(".focus-header").addEventListener("click", (event) => {
  // Folding replaces the arrow icon before the click bubbles to the header.
  if (event.composedPath().some((node) => node instanceof HTMLButtonElement)) return;
  $("fold-today").click();
});
$("today-panel").addEventListener("dragover", () => { if (folded) { folded = false; remember(KEYS.today, "open"); applyFold(); } });

function openSettings() {
  const fields = $("settings-form").elements, settings = store.state.settings || {};
  fields.gate_mode.value = settings.gate_mode || "required";
  fields.daily_bandwidth.value = settings.daily_bandwidth ?? 6;
  fields.plate_check.checked = settings.plate_check !== false;
  fields.plate_force.checked = Boolean(settings.plate_force);
  $("backup-result").textContent = ""; showError("settings-error");
  $("migrate-history-button").hidden = Boolean(store.state.history_ref);
  $("history-storage-status").textContent = store.state.history_ref ? "Current state: data.json · History: history.json" : "History is still embedded. Separate it after creating a complete migration backup.";
  openDialog("settings-dialog");
}
$("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const fields = event.currentTarget.elements, body = { daily_bandwidth: Number(fields.daily_bandwidth.value), gate_mode: fields.gate_mode.value, plate_check: fields.plate_check.checked, plate_force: fields.plate_force.checked };
  submitDialog(event.currentTarget, "settings-error", () => store.mutate("/api/settings", { method: "PATCH", body }));
});
$("backup-button").addEventListener("click", async () => {
  $("backup-button").disabled = true; showError("settings-error");
  try { const result = await api("/api/backup", { method: "POST" }); $("backup-result").textContent = `Backup saved: ${result.file}`; }
  catch (error) { showError("settings-error", error.message); }
  finally { $("backup-button").disabled = false; }
});
$("migrate-history-button").addEventListener("click", async () => {
  const button = $("migrate-history-button"); button.disabled = true; showError("settings-error");
  try {
    const result = await store.command("/api/history/migrate", { method: "POST" });
    $("backup-result").textContent = `History separated: ${result.events} events. Backup: ${result.backup || "Already migrated"}`;
    button.hidden = true;
    $("history-storage-status").textContent = "Current state: data.json · History: history.json";
  } catch (error) { showError("settings-error", error.message); }
  finally { button.disabled = false; }
});
$("import-history-file").addEventListener("change", async (event) => {
  const input = event.currentTarget, file = input.files[0]; if (!file) return;
  showError("settings-error");
  try {
    const bundle = JSON.parse(await file.text());
    if (!bundle.data || !bundle.history || bundle.schema_version !== 1) throw new Error("Choose a complete board-export.json, including both state and history.");
    const status = await api("/api/history/status");
    if (!window.confirm("Replace this complete board and history with the selected export? The current files will be backed up first. This is not a merge.")) return;
    const result = await store.command("/api/import", { method: "POST", body: { ...bundle, expected_state_sha256: status.state_sha256 } });
    $("backup-result").textContent = `Imported ${result.events} history events. Previous data: ${result.backup}`;
    $("migrate-history-button").hidden = true;
    $("history-storage-status").textContent = "Current state: data.json · History: history.json";
  } catch (error) { showError("settings-error", error.message); }
  finally { input.value = ""; }
});

$("backlog-icon").append(icon("folder", 14));
$("archive-icon").append(icon("archive", 14));
$("new-project-button").addEventListener("click", () => openCreate("project"));
$("open-settings").replaceChildren(icon("settings"));
$("open-settings").addEventListener("click", openSettings);
$("open-ai-settings").addEventListener("click", () => aiSettings.open());
$("ai-settings-button").addEventListener("click", () => { const dialog = $("settings-dialog"); if (dialog.open) dialog.close(); aiSettings.open(); });
$("ai-prompt-settings-button").addEventListener("click", () => { const dialog = $("ai-settings-dialog"); if (dialog.open) dialog.close(); aiPromptSettings.open(); });
$("agent-templates-settings-button").addEventListener("click", async () => {
  const dialog = $("settings-dialog");
  if (dialog.open) dialog.close();
  await agentTemplates.open();
});
$("project-menu-button").replaceChildren(icon("more"));
$("project-menu-button").addEventListener("click", (event) => menu.open(event.currentTarget, [
  { label: "Project settings", icon: "settings", run: () => projectSettings.open(currentId), onError: notify },
  { label: "Rename project", icon: "edit", run: () => openCreate("rename"), onError: notify },
  { label: "Manage stakeholders", icon: "tasks", run: () => catalogs.open(currentId, "stakeholders") },
  { label: "Manage meetings", icon: "tasks", run: () => catalogs.open(currentId, "scenes") },
  { separator: true }, { label: "Delete project…", icon: "trash", danger: true, run: openDeleteProject },
]));
createProjectTabSorting({ tabs: $("project-tabs"), onMove: (id, index) => store.mutate(`/api/projects/${encodeURIComponent(id)}/move`, { method: "POST", body: { index } }), onError: notify });
$("project-tabs").addEventListener("click", (event) => {
  const tab = event.target.closest("[data-project-id]");
  if (!tab || tab.dataset.projectId === currentId) return;
  safe(async () => { if (detail.isOpen && !await detail.close()) return; menu.close(); currentId = tab.dataset.projectId; notify(); render(); });
});
// Keep the existing desktop gestures, but menus are now the primary visible route.
$("project-tabs").addEventListener("dblclick", (event) => { if (event.target.closest('[aria-current="page"]')) openCreate("rename"); });
$("project-tabs").addEventListener("contextmenu", (event) => { const tab = event.target.closest("[data-project-id]"); if (tab) { event.preventDefault(); currentId = tab.dataset.projectId; render(); $("project-menu-button").click(); } });
$("toggle-backlog").addEventListener("click", () => { showBacklog = !showBacklog; remember(KEYS.backlog, showBacklog ? "open" : "closed"); if (!showBacklog && mobileStatus === "backlog") mobileStatus = "defining"; render(); });
$("toggle-archive").addEventListener("click", () => { showArchived = !showArchived; remember(KEYS.archive, showArchived ? "open" : "closed"); if (!showArchived && mobileStatus === "archived") mobileStatus = "defining"; render(); });
$("mobile-status").addEventListener("change", (event) => { mobileStatus = event.target.value; remember(KEYS.status, mobileStatus); render(); });
$("search-icon").append(icon("search", 15));
$("agent-runs-icon").append(icon("history", 14));
$("open-agent-runs").addEventListener("click", () => recentRuns.open());
$("today-icon").append(icon("sun", 18));
$("cares-icon").append(icon("heart", 14));
$("open-cares").addEventListener("click", () => caresDialog.open());
$("search").addEventListener("input", (event) => { filters.query = event.target.value; render(); });
$("priority-filter").addEventListener("change", (event) => { filters.priority = event.target.value; render(); });
for (const key of ["stress", "attention", "scope"]) {
  $(`${key}-filter`).addEventListener("change", (event) => {
    filters[key] = event.target.value;
    render();
  });
}
$("clear-filters").addEventListener("click", () => { clearFilters(); render(); });
$("toggle-filters").addEventListener("click", () => { filterExpanded = !filterExpanded; filterOverflowExpanded = false; render(); });
function positionFilterPopover(panel, anchor, width) {
  const rect = anchor.getBoundingClientRect(), available = Math.max(0, window.innerWidth - 16);
  panel.style.width = `${Math.min(width, available)}px`;
  panel.style.left = `${Math.max(8, Math.min(rect.right - Math.min(width, available), window.innerWidth - Math.min(width, available) - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - panel.offsetHeight - 8))}px`;
}
function renderFilterPanels() {
  $("filter-panel").hidden = !filterExpanded;
  const panel = $("filter-overflow"), anchor = $("more-filters");
  if (!filterOverflowExpanded || !anchor) {
    if (panel.matches(":popover-open")) panel.hidePopover();
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  if (!panel.matches(":popover-open")) panel.showPopover();
  positionFilterPopover(panel, anchor, 360);
}
document.addEventListener("click", (event) => {
  if (event.target.closest("#filter-panel, #toggle-filters, #active-filters, #filter-overflow, #clear-filters")) return;
  if (filterOverflowExpanded) {
    filterOverflowExpanded = false;
    $("more-filters")?.setAttribute("aria-expanded", "false");
    renderFilterPanels();
  }
}, true);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || (!filterExpanded && !filterOverflowExpanded)) return;
  event.preventDefault();
  const anchorId = filterOverflowExpanded ? "more-filters" : "toggle-filters";
  filterExpanded = false; filterOverflowExpanded = false; render(); $(anchorId)?.focus();
});
window.addEventListener("resize", renderFilterPanels);
document.addEventListener("scroll", (event) => {
  if (event.target?.closest?.("dialog")) return;
  renderFilterPanels();
}, true);
function renderActiveFilters(current) {
  const chips = [];
  for (const [key, collection] of [["stakeholder", "stakeholders"], ["scene", "scenes"]]) {
    for (const id of filterValues(filters[key])) {
      const name = current?.[collection]?.find((item) => item.id === id)?.name || (key === "scene" ? "No meeting type" : "No stakeholder");
      const label = `${key === "scene" ? "Meeting" : "Stakeholder"}: ${name}`;
      const button = el("button", { type: "button", class: "button quiet selection-tag", title: label, "aria-label": `Remove filter ${name}`, "data-filter-key": key, "data-filter-id": id }, [`${label} ×`]);
      button.addEventListener("click", () => { const overflow = filterOverflowExpanded; toggleFilter(key, id); if (overflow) ($("more-filters") || $("toggle-filters")).focus(); }); chips.push(button);
    }
  }
  for (const key of ["priority", "stress", "attention", "scope"]) {
    if (!filters[key]) continue;
    const value = $(`${key}-filter`).selectedOptions[0]?.textContent || filters[key];
    const label = `${{ priority: "Priority", stress: "Stress", attention: "Attention", scope: "Scope" }[key]}: ${value}`;
    const button = el("button", { type: "button", class: "button quiet selection-tag", title: label, "data-filter-key": key, "aria-label": `Remove filter ${label}` }, [`${label} ×`]);
    button.addEventListener("click", () => { filters[key] = ""; $(`${key}-filter`).value = ""; render(); ($("more-filters") || $("toggle-filters")).focus(); }); chips.push(button);
  }
  const count = chips.length + (filters.query ? 1 : 0);
  $("toggle-filters").textContent = count ? `Filter · ${count}` : "Filter";
  $("toggle-filters").setAttribute("aria-label", count ? `Filter, ${count} active conditions` : "Filter");
  const visible = chips.slice(0, 2);
  if (chips.length > 2) {
    const more = el("button", { id: "more-filters", type: "button", class: "button quiet", "aria-label": `View ${chips.length - 2} more selected filters`, "aria-expanded": String(filterOverflowExpanded), "aria-controls": "filter-overflow" }, [`+${chips.length - 2}`]);
    more.addEventListener("click", () => { filterOverflowExpanded = !filterOverflowExpanded; filterExpanded = false; render(); $("more-filters")?.focus(); });
    visible.push(more);
  } else filterOverflowExpanded = false;
  $("active-filters").replaceChildren(...visible);
  $("filter-overflow").replaceChildren(...chips.slice(2));
}
document.addEventListener("keydown", (event) => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.target.closest("input, textarea, select, dialog") || document.querySelector("dialog[open]")) return;
  if (event.key === "/") { event.preventDefault(); $("search").focus(); }
});

document.addEventListener("click", (event) => { const button = event.target.closest("[data-dismiss]"); if (button) $(button.dataset.dismiss).close(); });
for (const dialog of document.querySelectorAll("dialog:not(#task-detail)")) {
  dialog.addEventListener("cancel", (event) => { if (dialog.querySelector('form[data-busy="true"]')) event.preventDefault(); });
  dialog.addEventListener("click", (event) => { if (event.target === dialog && !dialog.querySelector('form[data-busy="true"]')) dialog.close(); });
}
store.subscribe(() => { menu.close(); notify(); render(); todayPlanner.refreshScan(); inbox.reload(); });
async function boot() {
  try { await store.load(); }
  catch (error) { $("board").setAttribute("aria-busy", "false"); notify(error, boot); }
}
inbox.init();
boot();
