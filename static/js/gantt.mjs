import { el, icon } from "./ui.mjs";
import { COLUMNS, localDay, visibleTaskIds, stageName, progressOf, progressState, sortTasks, todayTaskIds } from "./workflow.mjs";
import { cardView } from "./board.mjs";
import { dayNumber, dayString, shiftDay, scheduleOf, taskSchedule, associations, taskWarnings, milestoneWarnings, planningGroups, gestureDates, timingRisks, planningExtent } from "./schedule.mjs";
import { historyRows, historyTable } from "./history.mjs";
import { createCheckTooltips } from "./check-tooltip.mjs";
import { dependencyError, dependencyRoute } from "./dependencies.mjs";

const SCALES = { day: { width: 34, days: 42, tick: 1 }, week: { width: 16, days: 112, tick: 7 }, month: { width: 6, days: 366, tick: 30 } };
const MIME = "application/x-kanban-planning";
const pathOf = (projectId, milestoneId = null) => `/api/projects/${encodeURIComponent(projectId)}/milestones${milestoneId ? `/${encodeURIComponent(milestoneId)}` : ""}`;
const field = (label, name, value = "", attrs = {}) => el("label", {}, [label, el("input", { name, value: value ?? "", ...attrs })]);
const prose = (label, name, value = "") => el("label", {}, [label, el("textarea", { name, rows: 3, maxlength: 4000 }, [value || ""])]);
const button = (label, action, attrs = {}) => { const node = el("button", { type: "button", class: "button quiet", ...attrs }, [label]); node.addEventListener("click", action); return node; };
function preference(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function remember(key, value) { try { localStorage.setItem(key, value); } catch { /* Optional UI preference. */ } }

/** Project-local planning UI; the store remains the only task/milestone data source. */
export function createGantt({ host, store, onOpen, onError }) {
  let context = null, scale = preference("proj_kanban_gantt_scale", "week"), start = null, lastProject = null;
  if (!SCALES[scale]) scale = "week";
  let poolOpen = false, showArchived = false, pending = false, drag = null, gesture = null, suppressUntil = 0, feedback = "";
  let compact = preference("proj_kanban_gantt_compact", "true") === "true", riskOnly = false, showDependencies = true, fitted = null, undo = null;
  let dependencyObserver = null;
  let linking = null, portClickUntil = 0;
  const configNow = () => fitted || SCALES[scale];
  const collapsed = new Set(), poolExpanded = new Set(), dialogs = new Set(), justAdded = new Map();
  const currentProject = () => store.project(context?.project?.id);
  const milestoneNow = (id) => currentProject()?.milestones?.find((item) => item.id === id);
  const isHidden = (item) => item.hidden ?? item.status === "achieved";
  function setFeedback(message) { feedback = message; const node = host.querySelector(".gantt-save-feedback"); if (node) node.textContent = message; }
  function refreshManagers() { for (const dialog of dialogs) if (dialog.isConnected) dialog.refreshPlanning?.(); }

  function selectDependencies(taskId) {
    const task = store.task(taskId);
    let previous = [...(task.predecessor_ids || [])];
    const selected = new Set(previous);
    const editor = makeDialog("Task dependencies", "Save dependencies", async () => {
      await saveDependencies(taskId, [...selected], previous);
      return "Dependencies saved · overlapping dates adjusted; removing links keeps current dates";
    });
    const list = el("div", { class: "planning-picker-list" });
    const candidates = el("div", { class: "planning-picker-list" });
    const search = el("input", { type: "search", "aria-label": "Search predecessor tasks", placeholder: "Search all tasks in this project" });
    function refreshCandidates() {
      candidates.replaceChildren();
      for (const candidate of currentProject()?.tasks || []) {
        if (candidate.id === taskId || !candidate.title.toLowerCase().includes(search.value.toLowerCase())) continue;
        const reason = dependencyError(currentProject(), taskId, candidate.id);
        const input = el("input", { type: "checkbox", checked: selected.has(candidate.id), disabled: !!reason && !selected.has(candidate.id), "aria-label": `Select predecessor: ${candidate.title}` });
        input.addEventListener("change", () => { if (input.checked) selected.add(candidate.id); else selected.delete(candidate.id); });
        candidates.append(el("label", { class: "planning-picker-row", title: reason }, [input, el("span", {}, [candidate.title, el("small", {}, [reason || `Finish: ${candidate.deadline || "Not set"}`])])]));
      }
      if (!candidates.childNodes.length) candidates.append(el("p", { class: "field-hint" }, ["No matching tasks"]));
    }
    function refresh() {
      list.replaceChildren();
      for (const id of store.task(taskId)?.predecessor_ids || []) {
        const candidate = store.task(id);
        list.append(el("div", { class: "planning-picker-row" }, [el("span", {}, [candidate?.title || id, el("small", {}, [`Finish: ${candidate?.deadline || "Not set"}`])]),
          button("Remove link", async () => {
            editor.form.inert = true;
            try {
              await writeDependency(taskId, id, true);
              previous = [...(store.task(taskId)?.predecessor_ids || [])]; selected.delete(id);
              refresh(); refreshCandidates();
            }
            catch (error) { editor.error.textContent = error.message; editor.error.hidden = false; }
            finally { editor.form.inert = false; }
          }, { class: "gantt-small-button", "aria-label": `Remove dependency: ${candidate?.title || id}` })]));
      }
      if (!list.childNodes.length) list.append(el("p", { class: "field-hint" }, ["No saved dependencies. Dates from subtasks are a separate summary, not a dependency."]));
    }
    search.addEventListener("input", refreshCandidates);
    editor.body.append(el("h3", {}, [task.title]), el("p", { class: "field-hint" }, ["Drag from a predecessor's right finish dot to this task's left start dot, or select multiple predecessors below. Arrows point to the task that waits. Overlapping dates move after the latest finish; removing links keeps current dates."]), list,
      search, candidates);
    refresh(); refreshCandidates(); editor.open();
  }

  async function writeDependency(taskId, predecessorId, remove = false) {
    if (pending) return;
    const previous = [...(store.task(taskId)?.predecessor_ids || [])];
    if (!remove && previous.includes(predecessorId)) {
      setFeedback(`Dependency already saved: “${store.task(taskId)?.title || taskId}” depends on “${store.task(predecessorId)?.title || predecessorId}”`);
      return;
    }
    return saveDependencies(taskId, remove ? previous.filter((id) => id !== predecessorId) : [...previous, predecessorId], previous, remove);
  }
  async function saveDependencies(taskId, ids, previous, remove = false) {
    if (pending) throw new Error("Another change is still saving; retry shortly");
    const beforeDates = new Map((currentProject()?.tasks || []).map((task) => [task.id, [task.started_at, task.deadline]]));
    pending = true;
    try {
      await store.mutate(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, { method: "PUT", body: {
        predecessor_ids: ids, expected_predecessor_ids: previous,
      } });
      const adjusted = (currentProject()?.tasks || []).filter((task) => beforeDates.get(task.id)?.some((date, index) => date !== [task.started_at, task.deadline][index])).length;
      undo = null; setFeedback(remove ? "Dependency removed · current dates kept" : `Dependency saved · ${adjusted ? `${adjusted} task schedule(s) adjusted` : "no date adjustment needed; incomplete dates are not invented"}`);
    } finally { pending = false; render(context); }
  }

  function cancelLink() {
    linking = null; host.classList.remove("is-dependency-linking");
    host.querySelector(".gantt-link-preview")?.remove();
    host.querySelector(".gantt-link-tooltip")?.remove();
    highlightDependencies();
    for (const node of host.querySelectorAll(".gantt-link-source")) node.classList.remove("gantt-link-source");
    for (const node of host.querySelectorAll(".is-link-target,.is-link-invalid")) node.classList.remove("is-link-target", "is-link-invalid");
  }
  function beginLink(taskId, bar) {
    if (pending || gesture || drag) return;
    cancelLink(); linking = { taskId, bar, projectId: context.project.id };
    showDependencies = true; host.classList.add("is-dependency-linking"); bar.classList.add("gantt-link-source");
    for (const port of host.querySelectorAll(".gantt-dependency-head")) {
      const error = dependencyError(currentProject(), port.dataset.taskId, taskId);
      port.classList.add(error ? "is-link-invalid" : "is-link-target");
    }
    setFeedback(`Connect “${store.task(taskId).title}” finish → a dependent task's left start dot · Esc to cancel`); drawDependencyLines();
  }
  async function finishLink(taskId) {
    if (!linking) return;
    const error = dependencyError(currentProject(), taskId, linking.taskId);
    if (error) { setFeedback(error); return; }
    const predecessorId = linking.taskId; cancelLink();
    try { await writeDependency(taskId, predecessorId); }
    catch (error) { setFeedback(`Dependency not saved: ${error.message} · Drag or select dependencies to retry`); }
  }
  host.addEventListener("pointermove", (event) => {
    if (!linking) return;
    const svg = host.querySelector(".gantt-dependencies"), content = host.querySelector(".gantt-content");
    if (!svg || !content || !linking.bar.isConnected) { cancelLink(); return; }
    if (linking.pointerId != null && linking.pointerId !== event.pointerId) return;
    if (linking.origin && Math.hypot(event.clientX - linking.origin[0], event.clientY - linking.origin[1]) > 4) linking.moved = true;
    const bounds = content.getBoundingClientRect(), a = linking.bar.getBoundingClientRect();
    let path = svg.querySelector(".gantt-link-preview");
    if (!path) { path = document.createElementNS("http://www.w3.org/2000/svg", "path"); path.setAttribute("class", "gantt-dependency-line gantt-link-preview"); svg.append(path); }
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    path.setAttribute("d", `M ${a.right - bounds.left} ${a.top + a.height / 2 - bounds.top} L ${x} ${y} m -5 -4 l 5 4 l -5 4`);
  });
  document.addEventListener("pointerup", (event) => {
    if (!linking || linking.pointerId !== event.pointerId) return;
    portClickUntil = Date.now() + 300;
    if (!linking.moved) { delete linking.pointerId; return; }
    const port = document.elementFromPoint(event.clientX, event.clientY)?.closest(".gantt-dependency-head");
    if (port && host.contains(port)) { const id = port.dataset.taskId; void finishLink(id); if (linking) cancelLink(); }
    else { cancelLink(); setFeedback("Dependency connection cancelled · drop on a task's left start dot"); }
  });
  document.addEventListener("pointercancel", () => { if (linking) { cancelLink(); setFeedback("Dependency connection cancelled"); } });
  window.addEventListener("blur", () => { if (linking) cancelLink(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && linking) { cancelLink(); setFeedback("Dependency connection cancelled"); } });
  host.addEventListener("click", (event) => { if (linking && !event.target.closest(".gantt-dependency-port")) { cancelLink(); setFeedback("Dependency connection cancelled"); } });

  async function undoDates() {
    if (!undo || pending) return;
    const change = undo, current = store.task(change.taskId);
    if (!current || current.started_at !== change.after.started_at || current.deadline !== change.after.deadline) {
      undo = null; setFeedback("Cannot undo: task dates have changed since this drag."); render(context); return;
    }
    pending = true;
    try {
      await store.mutate(`/api/tasks/${encodeURIComponent(change.taskId)}`, { method: "PATCH", body: { ...change.before, expected_dates: change.after, record_log: true } });
      undo = null; setFeedback(`Date change undone: ${current.title}`);
    } catch (error) { setFeedback(`${error.message} · Undo not saved; try again.`); }
    finally { pending = false; render(context); }
  }

  function makeDialog(title, submitLabel, save, mount = null) {
    const dialog = mount || el("dialog", { class: "form-dialog planning-dialog" });
    const returnTo = mount?.planningReturn;
    dialog.planningAfterSave = null;
    dialog.setAttribute("aria-label", title);
    const form = el("form", { class: "dialog-shell" });
    const body = el("div", { class: "dialog-body planning-fields" });
    const error = el("p", { class: "form-error", role: "alert", hidden: true });
    const status = el("p", { class: "field-hint", role: "status", "aria-live": "polite" });
    let dirty = false, busy = false;
    const finish = () => { if (returnTo) returnTo(); else dialog.close(); };
    const close = () => { if (!busy && !pending) finish(); };
    const submit = el("button", { type: "submit", class: submitLabel === "Delete milestone" ? "button planning-danger" : "button primary" }, [submitLabel]);
    form.append(el("header", { class: "dialog-header" }, [el("h2", {}, [title]), button("×", close, { class: "icon-button", "aria-label": "Cancel" })]), body,
      el("footer", { class: "planning-footer" }, [error, status, el("div", { class: "dialog-actions" }, [submitLabel !== "Close" ? button(returnTo ? "Back" : "Cancel", close, { class: "button secondary" }) : null, submit])]));
    dialog.replaceChildren(form);
    if (!mount) document.body.append(dialog);
    dialogs.add(dialog);
    form.addEventListener("input", () => { dirty = true; });
    form.addEventListener("change", () => { dirty = true; });
    dialog.oncancel = (event) => { if (busy || pending || returnTo) event.preventDefault(); if (!busy && !pending && returnTo) finish(); };
    dialog.onclose = () => { dialogs.delete(dialog); dialog.remove(); };
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (busy || !form.reportValidity()) return;
      busy = true; error.hidden = true; status.textContent = "Saving…";
      form.inert = true;
      try { const message = await save(form); dirty = false; (dialog.planningAfterSave || finish)(); if (submitLabel !== "Close") { setFeedback(typeof message === "string" ? message : "Saved locally"); render(context); refreshManagers(); } }
      catch (caught) { error.textContent = `${caught.message} Your draft is still here.`; error.hidden = false; submit.textContent = "Retry"; status.textContent = "Not saved"; }
      finally { busy = false; form.inert = false; }
    });
    dialog.hasUnsavedPlanning = () => dirty || busy;
    dialog.refreshPlanning = null;
    const open = () => { if (!dialog.open) dialog.showModal(); (body.querySelector("input,textarea,button") || submit).focus(); };
    return { dialog, form, body, error, open, markDirty: () => { dirty = true; }, markClean: () => { dirty = false; } };
  }
  window.addEventListener("beforeunload", (event) => {
    if (pending || [...dialogs].some((dialog) => dialog.isConnected && dialog.hasUnsavedPlanning())) { event.preventDefault(); event.returnValue = ""; }
  });

  function editMilestone(id = null, proposal = {}, mount = null) {
    const projectId = context.project.id, item = id ? milestoneNow(id) : null;
    if (id && !item) return;
    const initial = { ...item, ...proposal };
    const editor = makeDialog(id ? "Edit milestone" : "New milestone", "Save milestone", async (form) => {
      const f = form.elements;
      await store.mutate(pathOf(projectId, id), { method: id ? "PATCH" : "POST", body: {
        title: f.title.value.trim(), target_date: f.target_date.value || null, criteria: f.criteria.value.trim(), owner: f.owner.value.trim(),
      } });
    }, mount);
    editor.body.append(el("p", { class: "field-hint" }, ["Define a key outcome, not a task. Changing the target never shifts associated tasks."]),
      field("Outcome name", "title", initial.title, { required: true, maxlength: 200 }),
      field("Target date", "target_date", initial.target_date, { type: "date" }),
      prose("Achievement criteria", "criteria", initial.criteria), field("Confirmation owner", "owner", initial.owner, { maxlength: 200 }));
    if (item) {
      editor.body.append(el("p", { class: "field-hint" }, [`Status: ${item.status}. ${milestoneWarnings(item, currentProject(), localDay()).join(" · ")}`]));
      if (item.achieved_at) editor.body.append(el("p", {}, [`Last achievement: ${item.achieved_at} · ${item.achievement_note}`]));
    }
    if (Object.keys(proposal).length) editor.markDirty();
    editor.open();
  }

  function changeStatus(id, status, mount = null) {
    const projectId = context.project.id, item = milestoneNow(id);
    const achieved = status === "achieved";
    const editor = makeDialog(achieved ? "Complete milestone" : "Mark milestone incomplete", achieved ? "Complete" : "Confirm", async (form) => {
      const body = { status };
      if (achieved) Object.assign(body, { criteria: form.elements.criteria.value.trim(), achieved_at: form.elements.achieved_at.value, achievement_note: form.elements.achievement_note.value.trim() });
      await store.mutate(pathOf(projectId, id), { method: "PATCH", body });
      return achieved ? "Milestone completed and hidden · view it in Manage milestones" : "Milestone marked incomplete";
    }, mount);
    editor.body.append(el("h3", {}, [item.title]), el("p", { class: "field-hint" }, [achieved ? "Confirm the outcome against its criteria. Completed milestones move to Manage milestones by default." : "Use this to correct completion. Its achievement history is retained."]));
    if (achieved) editor.body.append(prose("Confirm achievement criteria", "criteria", item.criteria), field("Actual achievement date", "achieved_at", localDay(), { type: "date", required: true }), prose("Achievement evidence / explanation", "achievement_note", ""));
    if (achieved) for (const input of editor.body.querySelectorAll("textarea")) input.required = true;
    editor.open();
  }

  function selectTasks(id, mount = null) {
    const projectId = context.project.id, project = currentProject(), item = milestoneNow(id);
    const selected = new Set(item.task_ids || []);
    const picker = makeDialog("Select milestone tasks", "Save associations", async () => {
      const latest = store.project(projectId)?.milestones?.find((m) => m.id === id);
      const ids = [...(latest?.task_ids || []).filter((taskId) => selected.has(taskId)), ...[...selected].filter((taskId) => !latest?.task_ids?.includes(taskId))];
      await store.mutate(pathOf(projectId, id), { method: "PATCH", body: { task_ids: ids } });
    }, mount);
    const search = el("input", { type: "search", placeholder: "Find a task…", "aria-label": "Find milestone tasks" });
    const list = el("div", { class: "planning-picker-list" });
    const count = el("p", { class: "field-hint", "aria-live": "polite" });
    function renderList() {
      const term = search.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      for (const task of project.tasks || []) {
        const parent = project.tasks.find((t) => t.id === task.parent_id);
        const linked = associations(project, task.id);
        if (term && !`${task.title} ${parent?.title || ""} ${linked.map((m) => m.title).join(" ")}`.toLocaleLowerCase().includes(term)) continue;
        const input = el("input", { type: "checkbox", checked: selected.has(task.id), "data-task-id": task.id });
        input.addEventListener("change", () => { if (input.checked) selected.add(task.id); else selected.delete(task.id); count.textContent = `${selected.size} selected (including hidden search results)`; });
        list.append(el("label", { class: "planning-picker-row" }, [input, el("span", {}, [task.title, el("small", {}, [[stageName(task.status), parent ? `Parent: ${parent.title}` : "", linked.length ? `Milestones: ${linked.map((m) => m.title).join(" · ")}` : "No milestone associations"].filter(Boolean).join(" · ")])])]));
      }
      count.textContent = `${selected.size} selected (including hidden search results)`;
    }
    search.addEventListener("input", renderList);
    picker.body.append(el("h3", {}, [item.title]), el("p", { class: "field-hint" }, ["Parents and children are independent selections. Existing associations with other milestones remain unchanged. Unchecking only removes this reference; dates and tasks remain."]), search, count, list);
    renderList(); picker.open();
  }

  async function milestoneHistory(id, mount = null) {
    const item = milestoneNow(id);
    if (!item) return;
    const viewer = makeDialog("Milestone history", "Close", async () => {}, mount);
    viewer.body.append(milestoneSummary(item));
    viewer.open();
    try {
      const rows = store.history ? await store.history({ entity_type: "milestone", entity_id: id }) : item.action_log;
      if (viewer.dialog.open) viewer.body.append(historyTable(historyRows(rows)));
    } catch (error) { viewer.error.textContent = error.message; viewer.error.hidden = false; }
  }

  function milestoneSummary(item) {
    return el("div", { class: "planning-summary" }, [el("strong", {}, [item.title]),
      el("span", { class: `planning-status ${item.status === "achieved" ? "is-complete" : ""}` }, [item.status === "achieved" ? "Completed" : "Open"]),
      el("small", {}, [`${item.target_date || "No target date"} · ${item.task_ids?.length || 0} task(s)`])]);
  }

  function milestoneMore(id, mount = null, back = null) {
    const item = milestoneNow(id), projectId = context.project.id;
    if (!item) return;
    if (mount) mount.planningReturn = back;
    const viewer = makeDialog("Milestone actions", "Close", async () => {}, mount);
    const dialog = viewer.dialog;
    dialog.planningReturn = () => milestoneMore(id, dialog, back);
    const actions = el("div", { class: "milestone-settings-actions" }, [
      button("Select tasks", () => selectTasks(id, dialog)),
      button("Edit", () => editMilestone(id, {}, dialog)),
      button(item.status === "achieved" ? "Mark incomplete" : "Complete", () => changeStatus(id, item.status === "achieved" ? "open" : "achieved", dialog)),
      button("History", () => milestoneHistory(id, dialog)),
      button(isHidden(item) ? "Show in timeline" : "Hide from timeline", async () => {
        if (pending) return;
        pending = true; viewer.form.inert = true;
        try { await store.mutate(pathOf(projectId, id), { method: "PATCH", body: { hidden: !isHidden(milestoneNow(id)) } }); setFeedback("Milestone display saved"); render(context); if (back) back(); else dialog.close(); }
        catch (error) { viewer.error.textContent = error.message; viewer.error.hidden = false; }
        finally { pending = false; viewer.form.inert = false; }
      }),
      button("Delete milestone", () => {
        const confirmation = makeDialog("Delete milestone", "Delete milestone", async () => {
          await store.mutate(pathOf(projectId, id), { method: "DELETE" });
        }, dialog);
        dialog.planningAfterSave = back || (() => dialog.close());
        confirmation.body.append(el("p", {}, [`Delete “${item.title}”? Its tasks and other associations are kept.`])); confirmation.open();
      }, { class: "button quiet danger-link" }),
    ]);
    viewer.body.append(milestoneSummary(item), actions);
    viewer.open();
  }

  function manageMilestones(mount = null) {
    const projectId = context.project.id;
    if (mount) mount.planningReturn = null;
    const manager = makeDialog("Manage milestones", "Close", async () => {}, mount);
    manager.dialog.planningReturn = () => manageMilestones(manager.dialog);
    const search = el("input", { type: "search", placeholder: "Find a milestone…", "aria-label": "Find milestones" });
    const filter = el("select", { "aria-label": "Milestone status" }, [["all", "All"], ["open", "Open"], ["achieved", "Completed"]].map(([value, title]) => el("option", { value }, [title])));
    const list = el("div", { class: "planning-picker-list milestone-manager-list" });
    async function updateDisplay(ids) {
      manager.form.inert = true; manager.error.hidden = true;
      try { await store.mutate(`${pathOf(projectId)}/display`, { method: "POST", body: { milestone_ids: ids } }); manager.markClean(); setFeedback("Milestone display saved"); refresh(); }
      catch (error) { manager.error.textContent = error.message; manager.error.hidden = false; }
      finally { manager.form.inert = false; }
    }
    function refresh() {
      const items = store.project(projectId)?.milestones || [], term = search.value.trim().toLocaleLowerCase();
      list.replaceChildren();
      for (const item of items) {
        if (filter.value !== "all" && item.status !== filter.value || term && !`${item.title} ${item.criteria} ${item.owner}`.toLocaleLowerCase().includes(term)) continue;
        const checkbox = el("input", { type: "checkbox", checked: !isHidden(item), "aria-label": `Show ${item.title}`, "data-milestone-id": item.id });
        checkbox.addEventListener("change", async () => {
          const desired = !checkbox.checked;
          manager.form.inert = true; manager.error.hidden = true;
          try { await store.mutate(pathOf(projectId, item.id), { method: "PATCH", body: { hidden: desired } }); manager.markClean(); setFeedback("Milestone display saved"); refresh(); }
          catch (error) { checkbox.checked = !isHidden(item); manager.error.textContent = `${error.message} Change visibility again to retry.`; manager.error.hidden = false; }
          finally { manager.form.inert = false; }
        });
        list.append(el("div", { class: "milestone-manager-row" }, [el("label", { class: "planning-picker-row" }, [checkbox, el("span", {}, [item.title, el("small", {}, [`${item.status === "achieved" ? "Completed" : "Open"} · ${item.target_date || "No target date"} · ${item.task_ids?.length || 0} task(s)`])])]),
          button("Only show", () => updateDisplay([item.id]), { class: "gantt-small-button" }),
          button("Settings", () => milestoneMore(item.id, manager.dialog, () => manageMilestones(manager.dialog)), { class: "gantt-small-button" })]));
      }
      if (!list.childNodes.length) list.append(el("p", { class: "field-hint" }, ["No matching milestones."]));
    }
    search.addEventListener("input", refresh); filter.addEventListener("change", refresh);
    manager.dialog.refreshPlanning = refresh;
    manager.body.append(el("p", { class: "field-hint" }, ["Checked milestones appear on the timeline. Completed milestones are hidden by default; you can show any of them. Old open milestones stay visible unless you hide them."]), search, filter,
      button("＋ Milestone", () => editMilestone(null, {}, manager.dialog)),
      button("Restore default display", () => updateDisplay((store.project(projectId)?.milestones || []).filter((item) => item.status === "open").map((item) => item.id))),
      button("Show all", () => updateDisplay((store.project(projectId)?.milestones || []).map((item) => item.id))), list);
    refresh(); manager.open();
  }

  function chooseMilestone(taskId) {
    const projectId = context.project.id, task = store.task(taskId);
    const picker = makeDialog("Associate task with milestone", "Associate", async (form) => {
      const id = form.elements.milestone_id?.value, item = store.project(projectId)?.milestones?.find((m) => m.id === id);
      if (!item) throw new Error("Choose a milestone in this project.");
      if (item.task_ids?.includes(taskId)) return "Task already associated";
      justAdded.set(`${id}:${taskId}`, Date.now() + 800);
      await store.mutate(pathOf(projectId, id), { method: "PATCH", body: { task_ids: [...(item.task_ids || []), taskId] } });
      return isHidden(item) ? `Associated with “${item.title}” · show it in Manage milestones` : `Associated with “${item.title}”`;
    });
    picker.body.append(el("h3", {}, [task.title]), el("p", { class: "field-hint" }, ["Choose the milestone. This adds a reference; task dates and existing associations stay unchanged."]));
    for (const item of currentProject().milestones || []) {
      picker.body.append(el("label", { class: "planning-picker-row" }, [el("input", { name: "milestone_id", type: "radio", value: item.id, required: true }), el("span", {}, [item.title, el("small", {}, [`${item.status === "achieved" ? "Completed" : "Open"} · ${item.target_date || "No target date"}${isHidden(item) ? " · Hidden" : ""}${item.task_ids?.includes(taskId) ? " · Already associated" : ""}`])])]));
    }
    if (!currentProject().milestones?.length) picker.body.append(button("Create a milestone first", () => { picker.dialog.close(); editMilestone(); }));
    picker.open();
  }

  async function writeReferences(id, ids) {
    const projectId = context.project.id;
    if (pending) return;
    pending = true; setFeedback("Saving association…");
    try { await store.mutate(pathOf(projectId, id), { method: "PATCH", body: { task_ids: ids } }); setFeedback("Association saved"); render(context); }
    catch (error) {
      feedback = "Associations not saved"; render(context);
      const editor = makeDialog("Retry milestone associations", "Retry", () => store.mutate(pathOf(projectId, id), { method: "PATCH", body: { task_ids: ids } }));
      editor.body.append(el("p", {}, [error.message, " The proposed associations have not been saved; retry or cancel."])); editor.markDirty(); editor.open();
    } finally { pending = false; }
  }

  function wireReference(handle, taskId, sourceMilestoneId = null) {
    handle.draggable = true;
    handle.addEventListener("dragstart", (event) => {
      if (pending || gesture) { event.preventDefault(); return; }
      event.stopPropagation();
      drag = { taskId, projectId: context.project.id, sourceMilestoneId };
      event.dataTransfer.setData(MIME, JSON.stringify(drag)); event.dataTransfer.effectAllowed = "copyMove";
      handle.classList.add("planning-source");
      host.classList.add("is-reference-dragging");
    });
    handle.addEventListener("dragend", () => { clearReferenceDrag(); suppressUntil = Date.now() + 200; });
  }

  function wireIndependentDrop(node) {
    node.addEventListener("dragover", (event) => {
      if (!drag?.sourceMilestoneId || drag.projectId !== context.project.id || pending) return;
      event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "move";
      node.classList.add("planning-drop"); setFeedback("Remove from the source milestone · keep task dates and other associations");
    });
    node.addEventListener("dragleave", (event) => { if (!node.contains(event.relatedTarget)) node.classList.remove("planning-drop"); });
    node.addEventListener("drop", (event) => {
      if (!drag?.sourceMilestoneId || drag.projectId !== context.project.id || pending) return;
      event.preventDefault(); event.stopPropagation();
      const { taskId, sourceMilestoneId } = drag, item = milestoneNow(sourceMilestoneId);
      clearReferenceDrag();
      if (item) writeReferences(item.id, item.task_ids.filter((id) => id !== taskId));
    });
  }
  function clearReferenceDrag() {
    drag = null; host.classList.remove("is-reference-dragging");
    for (const node of host.querySelectorAll(".planning-drop")) node.classList.remove("planning-drop");
    for (const node of host.querySelectorAll(".planning-source")) node.classList.remove("planning-source");
  }
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && drag) clearReferenceDrag(); });
  function wireDrop(node, milestoneId = null) {
    node.addEventListener("dragover", (event) => {
      if (!drag || drag.projectId !== context.project.id || pending) return;
      if (!milestoneId && event.target.closest("[data-milestone-id]")) return;
      event.preventDefault(); event.stopPropagation(); node.classList.add("planning-drop");
      event.dataTransfer.dropEffect = "copy";
      const item = milestoneNow(milestoneId);
      setFeedback(item ? `${item.task_ids?.includes(drag.taskId) ? "Already associated with" : "Associate with"} “${item.title}”` : "Choose a milestone after dropping");
    });
    node.addEventListener("dragleave", (event) => { if (!node.contains(event.relatedTarget)) node.classList.remove("planning-drop"); });
    node.addEventListener("drop", (event) => {
      if (!drag || drag.projectId !== context.project.id || pending) return;
      if (!milestoneId && event.target.closest("[data-milestone-id]")) return;
      event.preventDefault(); event.stopPropagation();
      const taskId = drag.taskId; clearReferenceDrag();
      if (!milestoneId) { chooseMilestone(taskId); return; }
      const item = milestoneNow(milestoneId);
      if (!item) return;
      if (item.task_ids?.includes(taskId)) { setFeedback(`Already associated with “${item.title}”`); return; }
      justAdded.set(`${milestoneId}:${taskId}`, Date.now() + 800);
      writeReferences(milestoneId, [...(item.task_ids || []), taskId]);
    });
  }

  function wireGesture(node, kind, task = null, milestone = null) {
    node.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || pending || gesture || linking || event.target.closest(".gantt-dependency-port") || event.target.closest(".gantt-resize") && kind === "move") return;
      event.preventDefault(); event.stopPropagation();
      const projectId = context.project.id, width = configNow().width;
      const original = milestone ? { target_date: milestone.target_date } : { started_at: task.started_at ?? null, deadline: task.deadline ?? null };
      const preview = el("div", { class: "gantt-gesture-preview", role: "status" }); host.append(preview);
      const previewTitle = el("strong", {}, [task?.title || milestone.title]), previewDates = el("span");
      preview.append(previewTitle, previewDates);
      const visual = task ? node.closest(".gantt-bar") : node;
      const visualTitle = visual.getAttribute("title"), nodeTitle = node.getAttribute("title");
      const visualTooltip = visual.getAttribute("data-tooltip"), nodeTooltip = node.getAttribute("data-tooltip");
      if (document.getElementById("check-tooltip")) createCheckTooltips(document).hide();
      visual.removeAttribute("title"); node.removeAttribute("title");
      visual.removeAttribute("data-tooltip"); node.removeAttribute("data-tooltip");
      const activeRows = task ? [...host.querySelectorAll(`.gantt-task-row[data-task-id="${CSS.escape(task.id)}"]`)] : [node.closest(".gantt-row")];
      activeRows.forEach((row) => row?.classList.add("gantt-active-row"));
      const originalLeft = visual.style.left, originalWidth = visual.style.width;
      const milestoneLine = milestone ? node.closest(".gantt-group")?.querySelector(".gantt-milestone-line") : null;
      let delta = 0, proposal = original, invalid = false;
      gesture = { projectId };
      node.setPointerCapture(event.pointerId);
      const move = (e) => {
        delta = Math.round((e.clientX - event.clientX) / width);
        try {
          proposal = milestone ? { target_date: shiftDay(original.target_date, delta) } : gestureDates({ ...task, ...original }, kind, delta, localDay());
          invalid = false;
          const action = { move: "Move dates", start: "Adjust Start date", end: "Adjust Due date" }[kind];
          previewDates.textContent = milestone ? `Target: ${proposal.target_date}` : `${action}: ${proposal.started_at} → ${proposal.deadline} · ${associations(currentProject(), task.id).length} milestone(s)`;
          if (kind === "start") {
            visual.style.left = `${parseFloat(originalLeft) + delta * width}px`;
            visual.style.width = `${parseFloat(originalWidth) - delta * width}px`;
          } else if (kind === "end") visual.style.width = `${parseFloat(originalWidth) + delta * width}px`;
          else visual.style.translate = `${delta * width}px 0`;
          if (milestoneLine) milestoneLine.style.translate = `${delta * width}px 0`;
        } catch (error) { invalid = true; previewDates.textContent = error.message; }
        const bounds = host.getBoundingClientRect(), box = preview.getBoundingClientRect();
        const left = Math.max(4, bounds.left), top = Math.max(4, bounds.top);
        preview.style.left = `${Math.max(left, Math.min(Math.min(innerWidth, bounds.right) - box.width - 4, e.clientX + 12))}px`;
        preview.style.top = `${Math.max(top, Math.min(Math.min(innerHeight, bounds.bottom) - box.height - 4, e.clientY - box.height - 12))}px`;
        drawDependencyLines();
      };
      const cleanup = () => {
        node.removeEventListener("pointermove", move); node.removeEventListener("pointerup", up); node.removeEventListener("pointercancel", cancel);
        document.removeEventListener("keydown", escape); node.removeEventListener("lostpointercapture", cancel);
        if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
        preview.remove(); visual.style.translate = ""; visual.style.left = originalLeft; visual.style.width = originalWidth; gesture = null;
        if (milestoneLine) milestoneLine.style.translate = "";
        if (visualTitle != null) visual.setAttribute("title", visualTitle);
        if (nodeTitle != null) node.setAttribute("title", nodeTitle);
        if (visualTooltip != null) visual.setAttribute("data-tooltip", visualTooltip);
        if (nodeTooltip != null) node.setAttribute("data-tooltip", nodeTooltip);
        activeRows.forEach((row) => row?.classList.remove("gantt-active-row")); drawDependencyLines();
      };
      const cancel = () => { suppressUntil = Date.now() + 200; cleanup(); };
      const escape = (e) => { if (e.key === "Escape") { e.preventDefault(); cancel(); } };
      const up = async () => {
        const changed = delta !== 0 && !invalid;
        cleanup();
        if (!changed || projectId !== context.project.id) return;
        suppressUntil = Date.now() + 200;
        if (milestone) { editMilestone(milestone.id, proposal); return; }
        pending = true; setFeedback("Saving task dates…");
        try {
          await store.mutate(`/api/tasks/${encodeURIComponent(task.id)}`, { method: "PATCH", body: { ...proposal, expected_dates: original, record_log: true } });
          const saved = store.task(task.id), after = { started_at: saved.started_at, deadline: saved.deadline };
          undo = after.started_at !== original.started_at || after.deadline !== original.deadline ? { taskId: task.id, before: original, after } : null;
          setFeedback(`Task dates saved${after.started_at !== proposal.started_at || after.deadline !== proposal.deadline ? " · adjusted to saved dependencies / subtask dates" : ""} · ${associations(currentProject(), task.id).length} milestone(s) updated`); render(context);
        }
        catch (error) {
          setFeedback("Task dates not saved"); render(context);
          const retry = makeDialog("Retry task date change", "Retry", async () => {
            if (!store.project(projectId)?.tasks?.some((t) => t.id === task.id)) throw new Error("Task no longer exists in this project.");
            await store.mutate(`/api/tasks/${encodeURIComponent(task.id)}`, { method: "PATCH", body: { ...proposal, expected_dates: original, record_log: true } });
            const saved = store.task(task.id), after = { started_at: saved.started_at, deadline: saved.deadline };
            undo = after.started_at !== original.started_at || after.deadline !== original.deadline ? { taskId: task.id, before: original, after } : null;
          });
          retry.body.append(el("p", {}, [error.message]), el("p", {}, [`${task.title}: Start date ${proposal.started_at} → Due date ${proposal.deadline}`])); retry.markDirty(); retry.open();
        }
        finally { pending = false; render(context); }
      };
      node.addEventListener("pointermove", move); node.addEventListener("pointerup", up); node.addEventListener("pointercancel", cancel); node.addEventListener("lostpointercapture", cancel);
      document.addEventListener("keydown", escape);
      move(event);
    });
  }

  function laneNode() {
    const config = configNow(), lane = el("div", { class: "gantt-lane", style: `width:${config.width * config.days}px;--day-width:${config.width}px` });
    if (config.width >= 6) {
      const weekends = [];
      for (let day = 0; day < config.days; day++) if ([0, 6].includes(new Date((start + day) * 86400000).getUTCDay())) weekends.push(`linear-gradient(#e6eadd88, #e6eadd88) ${day * config.width}px 0 / ${config.width}px 100% no-repeat`);
      if (weekends.length) lane.style.background = `${weekends.join(",")}, repeating-linear-gradient(to right, transparent 0, transparent calc(var(--day-width) - 1px), #eef0e9 calc(var(--day-width) - 1px), #eef0e9 var(--day-width))`;
    }
    const today = dayNumber(localDay());
    if (today >= start && today < start + config.days) lane.append(el("span", { class: "gantt-today-line", style: `left:${(today - start + .5) * config.width}px`, title: `Today: ${localDay()}` }));
    return lane;
  }
  function taskPool(project, visible) {
    const pool = el("section", { class: "gantt-task-pool", "aria-label": "Project task board" });
    pool.append(el("p", { class: "field-hint" }, ["Drag a whole card into a named milestone below. This adds a reference; it does not move the task between status columns."]));
    const columns = COLUMNS.filter((column) => showArchived || column.id !== "archived");
    const board = el("div", { class: "task-pool-board", style: `--pool-columns:${columns.length}` });
    const planned = todayTaskIds(project);
    function makeCard(task, nested = false) {
      const parent = project.tasks.find((t) => t.id === task.parent_id);
      const card = cardView(task, { rules: context.rules, tasks: project.tasks, parent, nested, planned: planned.has(task.id) });
      card.dataset.source = "planning-pool";
      for (const node of card.querySelectorAll(".card-menu,.card-add-subtask,.card-complete,.card-today,.today-mark")) node.remove();
      card.querySelector(".card-actions")?.append(button("↗", () => chooseMilestone(task.id), { class: "icon-button card-menu", "aria-label": `Associate ${task.title} with milestone`, title: "Associate with milestone…" }));
      wireReference(card, task.id);
      card.addEventListener("click", (event) => {
        if (Date.now() < suppressUntil || event.target.closest("a")) return;
        const action = event.target.closest("[data-action]");
        if (action && ["scope", "checks"].includes(action.dataset.action)) { onOpen(task.id, { checkId: action.dataset.checkId }); return; }
        if (!event.target.closest("button")) onOpen(task.id);
      });
      card.addEventListener("keydown", (event) => { if (event.target === card && ["Enter", " "].includes(event.key)) { event.preventDefault(); onOpen(task.id); } });
      return card;
    }
    for (const column of columns) {
      const tasks = project.tasks.filter((task) => task.status === column.id && visible.has(task.id));
      const section = el("section", { class: "column", "data-status": column.id, "data-mobile-active": "true", "aria-label": `${column.name} · task pool` });
      const cards = el("div", { class: "cards" });
      const roots = sortTasks(tasks.filter((task) => !task.parent_id || !tasks.some((t) => t.id === task.parent_id)), column.id);
      for (const task of roots) {
        const card = makeCard(task), group = el("div", { class: "task-group" }, [card]);
        const kids = sortTasks(project.tasks.filter((t) => t.parent_id === task.id && visible.has(t.id)), column.id);
        if (kids.length) {
          const key = `${project.id}:${task.id}`, open = poolExpanded.has(key) || Object.values(context.filters || {}).some(Boolean);
          const toggle = button(`${open ? "▾" : "▸"} ${kids.length} subtask(s)`, () => { if (open) poolExpanded.delete(key); else poolExpanded.add(key); render(context); }, { class: "subtask-toggle", "aria-expanded": open });
          card.querySelector(".subtask-count").replaceWith(toggle);
          group.append(el("div", { class: "children", hidden: !open }, kids.map((kid) => makeCard(kid, true))));
        }
        cards.append(group);
      }
      if (!tasks.length) cards.append(el("p", { class: "column-empty" }, ["No matching tasks"]));
      section.append(el("div", { class: "column-head" }, [el("span", { class: `status-dot ${column.id}` }), el("h2", {}, [column.name]), el("span", { class: "small-count" }, [tasks.length])]), cards);
      board.append(section);
    }
    pool.append(board); return pool;
  }
  function drawTask(task, group) {
    const project = context.project, scheduled = taskSchedule(task, project), summary = scheduled !== task;
    const config = configNow(), range = scheduleOf(scheduled, localDay()), risks = timingRisks(task, group.milestone, project);
    const warnings = [...new Set([...risks, ...taskWarnings(task, group.milestone, project)])];
    const added = (justAdded.get(`${group.id}:${task.id}`) || 0) > Date.now();
    const nested = group.tasks.some((parent) => parent.id === task.parent_id);
    const row = el("div", { class: `gantt-row gantt-task-row${nested ? " gantt-child-row" : ""}${added ? " just-associated" : ""}${risks.length ? " has-risk" : ""}`, "data-task-id": task.id });
    const label = el("div", { class: "gantt-label" });
    wireReference(label, task.id, group.milestone?.id);
    const title = button(task.title, () => onOpen(task.id), { class: "gantt-task-title", title: task.title });
    const linked = associations(project, task.id), parent = project.tasks.find((t) => t.id === task.parent_id);
    const meta = el("div", { class: "gantt-task-meta" }, [stageName(task.status), parent && !nested ? ` · Parent: ${parent.title}` : "", ` · ${progressOf(task)}%`, summary ? " · Dates from subtasks" : ""]);
    if (linked.length > 1) meta.append(button(` · ${linked.length} milestones`, () => {
      const editor = makeDialog("Shared task references", "Close", async () => {});
      editor.body.append(el("h3", {}, [task.title]));
      for (const item of linked) editor.body.append(button(item.title, () => {
        editor.dialog.close(); collapsed.delete(`${project.id}:${item.id}`);
        if (isHidden(item)) { manageMilestones(); return; }
        render(context);
        host.querySelector(`[data-milestone-id="${CSS.escape(item.id)}"]`)?.scrollIntoView({ block: "nearest" });
      }));
      editor.open();
    }, { class: "text-button", title: linked.map((m) => m.title).join(" · ") }));
    label.append(el("span", { class: "gantt-reference-handle", "aria-hidden": true, title: "Drag to change milestone association, not dates" }, ["⠿"]), el("div", { class: "gantt-task-text" }, [title, meta, el("small", { class: "planning-warning", title: warnings.join(" · ") }, [warnings.join(" · ")])]));
    const lane = laneNode();
    if (range.displayStart != null) {
      const left = Math.max(start, range.displayStart), right = Math.min(start + config.days - 1, range.displayEnd);
      if (left <= right) {
        const dates = range.placeholder ? `Date placeholder: ${dayString(range.displayStart)} · ${warnings.join(" · ")}` : `${scheduled.started_at} to ${scheduled.deadline}${summary ? " · Dates from subtasks" : ""}`;
        const barWidth = Math.max(range.placeholder ? 18 : 6, (right - left + 1) * config.width);
        const bar = el("div", { role: "button", tabindex: 0, class: `gantt-bar ${progressState(scheduled).state}${range.placeholder ? " date-placeholder" : ""}${risks.length ? " gantt-risk-bar" : ""}${barWidth < 72 ? " gantt-narrow-bar" : ""}`, "aria-label": `${task.title}: ${dates}, ${progressOf(task)}%`, style: `left:${(left - start) * config.width}px;width:${barWidth}px`, title: `${task.title}\n${dates}\n${warnings.join(" · ")}` }, [
          el("span", { class: "gantt-bar-text" }, [el("span", { class: "gantt-bar-title" }, [task.title]), el("span", { class: "gantt-bar-progress" }, [`· ${progressOf(task)}%`])]),
        ]);
        bar.addEventListener("click", () => { if (!linking && Date.now() >= suppressUntil) onOpen(task.id); });
        bar.addEventListener("keydown", (event) => { if (event.target === bar && ["Enter", " "].includes(event.key)) { event.preventDefault(); onOpen(task.id); } });
        bar.append(el("span", { class: "gantt-bar-fill", style: `width:${progressOf(task)}%` }));
        const head = button("", (event) => {
          event.stopPropagation();
          if (event.detail && Date.now() < portClickUntil) return;
           if (linking) void finishLink(task.id);
        }, { class: "gantt-dependency-port gantt-dependency-head", "data-task-id": task.id, "aria-label": `Dependency start: ${task.title}`, title: "Start · receive an arrow from a predecessor's finish dot" });
        const tail = button("", (event) => {
          event.stopPropagation();
          if (Date.now() < portClickUntil) return;
          beginLink(task.id, bar);
        }, { class: "gantt-dependency-port gantt-dependency-tail", "data-task-id": task.id, "aria-label": `Dependency finish: ${task.title}`, title: "Finish · drag to a dependent task's left start dot, or click then choose its start dot" });
        tail.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || pending || gesture || drag) return;
          event.preventDefault(); event.stopPropagation(); beginLink(task.id, bar);
          if (!linking) return;
          linking.pointerId = event.pointerId; linking.origin = [event.clientX, event.clientY];
          tail.setPointerCapture(event.pointerId);
        });
        tail.addEventListener("lostpointercapture", (event) => {
          if (linking?.pointerId === event.pointerId) { cancelLink(); setFeedback("Dependency connection cancelled"); }
        });
        // Clipped bars must not offer a false start or finish endpoint.
        if (!range.placeholder && range.displayStart >= start) bar.append(head);
        if (!range.placeholder && range.displayEnd < start + config.days) bar.append(tail);
        if (summary) bar.classList.add("gantt-summary-bar");
        else {
          wireGesture(bar, "move", task);
          if (range.displayStart >= start) { const resize = el("span", { class: "gantt-resize gantt-resize-start", title: "Drag Start date" }); bar.append(resize); wireGesture(resize, "start", task); }
          if (range.displayEnd < start + config.days) { const resize = el("span", { class: "gantt-resize gantt-resize-end", title: "Drag Due date" }); bar.append(resize); wireGesture(resize, "end", task); }
        }
        lane.append(bar);
      } else lane.append(button(`${dayString(range.displayStart)} · Outside current window · Locate`, () => { fitted = null; start = range.displayStart - 3; render(context); host.querySelector(".gantt-scroll").scrollLeft = 0; }, { class: "gantt-outside" }));
    }
    row.addEventListener("pointerenter", () => { if (!linking) highlightDependencies(task.id); });
    row.addEventListener("pointerleave", () => { if (!linking) highlightDependencies(); });
    row.append(label, lane); return row;
  }

  function displayedGroups(project, visible) {
    return planningGroups(project, visible, showArchived).filter((group) => !group.milestone || !isHidden(group.milestone));
  }

  function drawDependencyLines() {
    const content = host.querySelector(".gantt-content"), svg = host.querySelector(".gantt-dependencies");
    if (!content || !svg) return;
    svg.replaceChildren();
    const width = content.scrollWidth, height = content.scrollHeight;
    svg.setAttribute("width", width); svg.setAttribute("height", height);
    if (!showDependencies) return;
    const ns = "http://www.w3.org/2000/svg", bounds = content.getBoundingClientRect();
    const occurrences = new Map();
    for (const row of content.querySelectorAll(".gantt-task-row")) {
      const bar = row.querySelector(".gantt-bar:not(.date-placeholder)");
      if (!bar) continue;
      const list = occurrences.get(row.dataset.taskId) || [];
      list.push({ bar, group: row.closest(".gantt-group") }); occurrences.set(row.dataset.taskId, list);
    }
    const box = (bar) => { const r = bar.getBoundingClientRect(); return { left: r.left - bounds.left, right: r.right - bounds.left, top: r.top - bounds.top, bottom: r.bottom - bounds.top }; };
    const obstacles = [...occurrences.values()].flat().map((item) => box(item.bar));
    for (const task of context.project.tasks) {
      const successors = occurrences.get(task.id);
      if (!successors) continue;
      const ids = task.predecessor_ids || [];
      for (const [index, predecessorId] of ids.entries()) {
        const predecessors = occurrences.get(predecessorId); if (!predecessors) continue;
        const predecessorTask = context.project.tasks.find((item) => item.id === predecessorId);
        const predecessorEnd = dayNumber(taskSchedule(predecessorTask, context.project).deadline), successorStart = dayNumber(taskSchedule(task, context.project).started_at);
        if (predecessorEnd < start || predecessorEnd >= start + configNow().days || successorStart < start || successorStart >= start + configNow().days) continue;
        const successor = successors.find((item) => predecessors.some((p) => p.group === item.group)) || successors[0];
        const predecessor = predecessors.find((item) => item.group === successor.group) || predecessors[0];
        const a = box(predecessor.bar), b = box(successor.bar);
        const y2 = (b.top + b.bottom) / 2 + (ids.length > 1 ? -5 + 10 * index / (ids.length - 1) : 0);
        const route = dependencyRoute(a, b, obstacles, index, ids.length);
        const risk = predecessorEnd >= successorStart;
        const path = document.createElementNS(ns, "path");
        path.setAttribute("d", route);
        path.setAttribute("class", risk ? "gantt-dependency-line is-risk" : "gantt-dependency-line");
        const label = `${task.title} depends on ${predecessorTask.title}${risk ? " · Date conflict" : ""}`;
        path.dataset.predecessorId = predecessorId; path.dataset.successorId = task.id;
        const title = document.createElementNS(ns, "title"); title.textContent = label; path.append(title); svg.append(path);
        const arrow = document.createElementNS(ns, "path");
        arrow.setAttribute("d", `M ${b.left - 13} ${y2 - 4} L ${b.left - 8} ${y2} L ${b.left - 13} ${y2 + 4}`);
        arrow.setAttribute("class", `gantt-dependency-arrow${risk ? " is-risk" : ""}`);
        arrow.dataset.predecessorId = predecessorId; arrow.dataset.successorId = task.id; svg.append(arrow);
        const hit = document.createElementNS(ns, "path"); hit.setAttribute("d", route); hit.setAttribute("class", "gantt-dependency-hit");
        hit.setAttribute("tabindex", "0"); hit.setAttribute("role", "button"); hit.setAttribute("aria-label", label);
        const show = (event) => {
          highlightDependencies(null, predecessorId, task.id);
          host.querySelector(".gantt-link-tooltip")?.remove();
          const r = successor.bar.getBoundingClientRect();
          host.append(el("div", { class: "gantt-link-tooltip", role: "tooltip", style: `left:${Math.max(8, Math.min(window.innerWidth - 280, event.clientX || r.left))}px;top:${Math.max(8, Math.min(window.innerHeight - 60, (event.clientY || r.top) + 16))}px` }, [label]));
        };
        const hide = () => { highlightDependencies(); host.querySelector(".gantt-link-tooltip")?.remove(); };
        hit.addEventListener("pointerenter", show); hit.addEventListener("pointerleave", hide);
        hit.addEventListener("focus", show); hit.addEventListener("blur", hide);
        hit.addEventListener("click", () => { hide(); selectDependencies(task.id); });
        hit.addEventListener("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); hide(); selectDependencies(task.id); } });
        svg.append(hit);
      }
    }
  }

  function highlightDependencies(taskId = null, predecessorId = null, successorId = null) {
    const related = new Set();
    for (const path of host.querySelectorAll(".gantt-dependency-line,.gantt-dependency-arrow")) {
      const active = taskId ? [path.dataset.predecessorId, path.dataset.successorId].includes(taskId) : predecessorId && path.dataset.predecessorId === predecessorId && path.dataset.successorId === successorId;
      path.classList.toggle("is-highlighted", !!active);
      if (active) { related.add(path.dataset.predecessorId); related.add(path.dataset.successorId); }
    }
    for (const row of host.querySelectorAll(".gantt-task-row")) row.classList.toggle("gantt-linked-task", related.has(row.dataset.taskId));
  }

  function render(next) {
    cancelLink();
    context = next;
    const project = next.project;
    if (!project) { host.replaceChildren(el("p", { class: "field-hint" }, ["Create a project to plan milestones."])); return; }
    if (lastProject !== project.id) { start = dayNumber(localDay()) - 7; lastProject = project.id; poolOpen = false; feedback = ""; fitted = null; undo = null; riskOnly = false; }
    const oldScroll = host.querySelector(".gantt-scroll"), scrollTop = oldScroll?.scrollTop || 0, scrollLeft = oldScroll?.scrollLeft || 0;
    const focusedLabel = host.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
    for (const dialog of dialogs) if (!dialog.isConnected) dialogs.delete(dialog);
    dependencyObserver?.disconnect();
    host.replaceChildren();
    host.classList.toggle("gantt-compact", compact);
    const visible = visibleTaskIds(project.tasks || [], next.filters), groups = displayedGroups(project, visible);
    const riskIds = new Set(groups.flatMap((group) => group.tasks.filter((task) => timingRisks(task, group.milestone, project).length).map((task) => task.id)));
    const lateMilestones = groups.filter((group) => group.milestone?.status === "open" && group.milestone.target_date && group.milestone.target_date < localDay()).length;
    const config = configNow();
    const toolbar = el("div", { class: "gantt-toolbar" });
    const shownMilestones = (project.milestones || []).filter((item) => !isHidden(item));
    const scaleSelect = el("select", { class: "filter-select", "aria-label": "Timeline scale" }, Object.keys(SCALES).map((key) => el("option", { value: key, selected: key === scale }, [key[0].toUpperCase() + key.slice(1)])));
    scaleSelect.addEventListener("change", () => { fitted = null; scale = scaleSelect.value; remember("proj_kanban_gantt_scale", scale); render(context); host.querySelector(".gantt-scroll").scrollLeft = 0; });
    const archiveInput = el("input", { type: "checkbox", checked: showArchived });
    archiveInput.addEventListener("change", () => { showArchived = archiveInput.checked; render(context); });
    toolbar.append(button(poolOpen ? "Hide task pool" : "Task pool", () => { poolOpen = !poolOpen; render(context); }, { "aria-expanded": poolOpen }),
      button("Fit all", () => {
        const extent = planningExtent(groups.map((group) => ({ ...group, tasks: group.tasks.map((task) => taskSchedule(task, project)) })));
        const labelWidth = host.querySelector(".gantt-label").getBoundingClientRect().width;
        const available = Math.max(60, host.querySelector(".gantt-scroll").clientWidth - labelWidth - 18);
        fitted = { days: extent.days, width: available / extent.days, tick: Math.max(1, Math.ceil(70 * extent.days / available)) }; start = extent.start;
        render(context); host.querySelector(".gantt-scroll").scrollLeft = 0;
      }, { "aria-label": "Fit all displayed tasks and milestones", "aria-pressed": Boolean(fitted) }),
      button("Compact", () => { compact = !compact; remember("proj_kanban_gantt_compact", String(compact)); render(context); }, { "aria-pressed": compact }),
      button(`Risks ${riskIds.size}${lateMilestones ? ` · ${lateMilestones} late milestone(s)` : ""}`, () => { riskOnly = !riskOnly; render(context); }, { "aria-label": "Show timing risks only", "aria-pressed": riskOnly }),
      button("Links", () => { showDependencies = !showDependencies; render(context); }, { "aria-label": "Show dependency lines", "aria-pressed": showDependencies }),
      el("div", { class: "gantt-time-controls", role: "group", "aria-label": "Timeline dates" }, [scaleSelect,
        el("div", { class: "gantt-current-range" }, [
          button("←", () => { fitted = null; start -= Math.floor(SCALES[scale].days / 2); render(context); host.querySelector(".gantt-scroll").scrollLeft = 0; }, { "aria-label": "Earlier dates" }),
          button("Today", () => { fitted = null; start = dayNumber(localDay()) - 7; render(context); const scroll = host.querySelector(".gantt-scroll"); if (scroll) scroll.scrollLeft = 0; }),
          button("→", () => { fitted = null; start += Math.floor(SCALES[scale].days / 2); render(context); host.querySelector(".gantt-scroll").scrollLeft = 0; }, { "aria-label": "Later dates" }),
          el("span", { class: "field-hint gantt-date-range" }, [`${dayString(start)} → ${dayString(start + config.days - 1)}`]),
        ]),
      ]), el("label", { class: "checkbox-field" }, [archiveInput, "Archived tasks"]));
    const feedbackRow = el("div", { class: "gantt-feedback-row" }, [el("p", { class: "gantt-save-feedback", role: "status", "aria-live": "polite" }, [feedback])]);
    if (undo) feedbackRow.append(button("Undo dates", undoDates, { disabled: pending, "aria-label": "Undo last task date drag" }));
    host.append(toolbar, feedbackRow);
    const rail = el("div", { class: "gantt-drop-rail", "aria-label": "Milestone drop targets" }, [el("strong", {}, ["Associate with:"])]);
    for (const item of shownMilestones) { const target = button(item.title, () => {}, { class: "button secondary", "data-drop-milestone": item.id }); wireDrop(target, item.id); rail.append(target); }
    host.append(rail);
    if (poolOpen) host.append(taskPool(project, visible));
    if (!project.milestones?.length) host.append(el("p", { class: "gantt-empty" }, ["No milestones yet. Define a key outcome, then select its supporting tasks. Existing tasks remain on the board."]));
    else if (!shownMilestones.length) host.append(el("p", { class: "gantt-empty" }, ["All milestones are hidden. Use Manage milestones to show open or completed outcomes."]));
    const scroll = el("div", { class: "gantt-scroll", "aria-label": "Milestone timeline", tabindex: 0 });
    const content = el("div", { class: "gantt-content" }); scroll.append(content);
    wireDrop(scroll);
    const header = el("div", { class: "gantt-row gantt-axis" }, [el("div", { class: "gantt-label" }, [el("strong", {}, ["Milestones / tasks"]), el("div", { class: "gantt-heading-actions" }, [
      button("Manage", () => manageMilestones(), { class: "gantt-small-button", "aria-label": "Manage milestones" }),
      button("＋", () => editMilestone(), { class: "gantt-small-button", "aria-label": "Add milestone", title: "Add milestone" }),
    ])])]), axis = laneNode();
    let lastMonth = null, lastMonthPosition = -Infinity;
    for (let day = 0; day < config.days; day += config.width < 4 ? config.tick : 1) {
      const stamp = dayString(start + day);
      if (stamp.slice(0, 7) !== lastMonth) {
        if (day * config.width - lastMonthPosition >= 90) {
          axis.append(el("span", { class: "gantt-axis-month", style: `left:${day * config.width}px` }, [stamp.slice(0, 7)]));
          lastMonthPosition = day * config.width;
        }
        lastMonth = stamp.slice(0, 7);
      }
      if (day % config.tick !== 0 || config.width * config.tick < 24) continue;
      if (!fitted && scale === "month") continue;
      axis.append(el("span", { class: "gantt-axis-tick", style: `left:${day * config.width}px` }, [stamp.slice(5)]));
    }
    const todayOffset = dayNumber(localDay()) - start;
    if (todayOffset >= 0 && todayOffset < config.days) axis.append(el("span", { class: "gantt-today-label", style: `left:${(todayOffset + .5) * config.width}px` }, ["Today"]));
    header.append(axis); content.append(header);
    for (const sourceGroup of groups) {
      const group = { ...sourceGroup, tasks: sourceGroup.tasks };
      if (riskOnly) {
        const ids = new Set(group.tasks.filter((task) => timingRisks(task, group.milestone, project).length).map((task) => task.id));
        for (const task of group.tasks) if (ids.has(task.id) && task.parent_id) ids.add(task.parent_id);
        group.tasks = group.tasks.filter((task) => ids.has(task.id));
        group.hidden += sourceGroup.tasks.length - group.tasks.length;
      }
      const item = group.milestone;
      if (item && isHidden(item)) continue;
      const key = `${project.id}:${group.id}`, folded = collapsed.has(key);
      const milestoneLate = item?.status === "open" && item.target_date && item.target_date < localDay();
      const section = el("section", { class: `gantt-group milestone-${item?.status || "independent"}${milestoneLate ? " gantt-late-milestone" : ""}`, "data-milestone-id": item?.id, "aria-label": item?.title || "Independent schedule" });
      if (item) wireDrop(section, item.id);
      else wireIndependentDrop(section);
      const label = el("div", { class: "gantt-label gantt-group-label" });
      label.append(button("", () => { if (folded) collapsed.delete(key); else collapsed.add(key); render(context); }, { class: "gantt-group-toggle", "aria-label": `Toggle ${item?.title || "Independent schedule"}`, "aria-expanded": !folded }));
      label.firstChild.append(el("div", { class: "gantt-group-text" }, [el("strong", {}, [item ? `◆ ${item.title}` : "Independent schedule"]), el("small", {}, [`${group.total} task(s)${group.hidden ? ` · ${group.hidden} hidden by filters/archive` : ""}${item ? ` · ${item.status === "achieved" ? "Completed" : "Open"} · Target: ${item.target_date || "Not set"}` : ""}`]),
          item ? el("small", { class: "gantt-criteria", title: item.criteria }, [[item.owner ? `Owner: ${item.owner}` : "", item.criteria ? `Criteria: ${item.criteria}` : ""].filter(Boolean).join(" · ")]) : null,
          item ? el("small", { class: "planning-warning" }, [milestoneWarnings(item, project, localDay()).join(" · ")]) : null,
          el("small", { class: "gantt-collapse-hint" }, [folded ? "Click to show tasks" : "Click to hide tasks"])]));
      const lane = laneNode();
      if (item) {
        const action = (name, title, handler, className = "") => button(icon(name, 16), handler, { class: `gantt-small-button ${className}`, "aria-label": `${title}: ${item.title}`, title, "aria-haspopup": "dialog" });
        const actions = el("div", { class: "gantt-group-actions", "aria-label": `Actions for ${item.title}` }, [
          action("tasks", "Select tasks", () => selectTasks(item.id)),
          action("edit", "Edit", () => editMilestone(item.id)),
          action(item.status === "achieved" ? "history" : "check", item.status === "achieved" ? "Mark incomplete" : "Complete", () => changeStatus(item.id, item.status === "achieved" ? "open" : "achieved")),
          action("history", "History", () => milestoneHistory(item.id), "gantt-secondary-action"),
          action("more", "More actions", () => milestoneMore(item.id)),
        ]);
        label.append(actions);
        const target = dayNumber(item.target_date);
        if (target != null && target >= start && target < start + config.days) {
          section.append(el("span", { class: "gantt-milestone-line", "aria-hidden": "true", style: `left:calc(var(--label-width) + ${(target - start + .5) * config.width}px)` }));
          const diamond = button("◆", () => { if (Date.now() >= suppressUntil) editMilestone(item.id); }, { class: "gantt-diamond", style: `left:${(target - start + .5) * config.width - 13}px`, title: `${item.title} · Target ${item.target_date}`, "aria-label": `Milestone target: ${item.title}, ${item.target_date}` });
          wireGesture(diamond, "target", null, item); lane.append(diamond);
        } else lane.append(button(item.target_date ? `${item.target_date} · Outside window` : "Set target date", () => { if (target != null) { fitted = null; start = target - 7; render(context); host.querySelector(".gantt-scroll").scrollLeft = 0; } else editMilestone(item.id); }, { class: "gantt-outside" }));
      }
      section.append(el("div", { class: "gantt-row gantt-group-row" }, [label, lane]));
      if (item) section.append(el("div", { class: "gantt-group-drop-hint" }, [`Associate with “${item.title}”` ]));
      if (!folded) {
        for (const task of group.tasks) section.append(drawTask(task, group));
        if (!group.tasks.length) section.append(el("div", { class: "gantt-row" }, [el("div", { class: "gantt-label gantt-empty-row" }, [group.total ? riskOnly ? "No timing risks match the current filters." : "No tasks match the current filters." : item ? `Select tasks or drop a card into “${item.title}”.` : "Drop a linked task here to remove its source milestone association. Other associations and dates are kept."]), laneNode()]));
      }
      content.append(section);
    }
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("class", "gantt-dependencies"); svg.setAttribute("aria-label", "Task dependency arrows: finish to start"); content.append(svg);
    host.append(scroll); scroll.scrollTop = scrollTop; scroll.scrollLeft = scrollLeft;
    drawDependencyLines();
    dependencyObserver = new ResizeObserver(drawDependencyLines); dependencyObserver.observe(content);
    if (focusedLabel) host.querySelector(`[aria-label="${CSS.escape(focusedLabel)}"]`)?.focus({ preventScroll: true });
  }
  return { render, openMilestone: (id) => { if (context?.project && !pending) milestoneMore(id); }, get busy() { return pending || Boolean(gesture) || Boolean(drag); } };
}
