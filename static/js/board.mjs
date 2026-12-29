import { el, icon } from "./ui.mjs";
import { scopeSummary } from "./scope.mjs";
import { stakeholderCardNotes } from "./collaboration.mjs";
import { COLUMNS, STRESS_LEVELS, stressSummary, stageName, priorityOf, formatDay, overdue, questionsFor, checkPreview, checkState, sortTasks, visibleTaskIds, hasTaskFilters, todayTaskIds, todayEntry, transitionAllowed, transitionHint, progressState, progressSummary, canAddSubtask, executionComplete, subtaskSummary } from "./workflow.mjs";
import { ATTENTION_ACTIONS, attentionState } from "./attention.mjs";
import { runBadge } from "./dispatch.mjs";

export function columnStress(tasks, status) {
  if (!["defining", "in_progress", "blocked", "delivering"].includes(status)) return null;
  const stress = stressSummary(tasks);
  const rows = STRESS_LEVELS.map((level, index) => ({ id: level.id, label: level.label, count: stress.counts[index], percent: stress.total ? Math.round(stress.counts[index] / stress.total * 100) : 0 }));
  const hint = rows.map((row) => `${row.label}: ${row.count} · ${row.percent}%`).join("\n");
  return el("span", { class: "column-stress", tabindex: "0", role: "img", "aria-label": `${stageName(status)} · Stress distribution\nTotal: ${stress.total}\n${hint}`, "data-preview-label": `${stageName(status)} · Stress distribution`, "data-preview-stress": JSON.stringify({ total: stress.total, rows }) }, [
    el("span", { class: "stress-distribution", "aria-hidden": "true" }, STRESS_LEVELS.map((level, index) => el("span", { class: `stress-segment stress-${level.id}`, style: `width:${stress.total ? stress.counts[index] / stress.total * 100 : 0}%` }))),
    el("span", { class: "stress-ratio", "aria-hidden": "true" }, [`${stress.high}/${stress.total}`]),
  ]);
}

export function statusLabel(status) {
  return el("span", { class: "status-label" }, [el("span", { class: `status-dot ${status}` }), stageName(status)]);
}

export function todayGroups(project, columns = COLUMNS.filter((column) => column.id !== "archived")) {
  const byId = new Map((project?.tasks || []).map((task) => [task.id, task]));
  const tasks = [...todayTaskIds(project)].map((id) => byId.get(id));
  return COLUMNS.filter((column) => columns.some((item) => item.id === column.id) || tasks.some((task) => task.status === column.id))
    .map((column) => ({ ...column, tasks: tasks.filter((task) => task.status === column.id) }));
}

/** Status and Today membership are independent, even when one drop changes both. */
export function dropIntent(task, { source, destination, status = task.status }, project, rules) {
  // Today selects work; dropping a child never changes its parent's status.
  if (task.parent_id && destination === "today" && task.status !== "archived") status = task.status;
  const toToday = destination === "today" && status !== "archived";
  return {
    id: task.id, status, destination: toToday ? "today" : "board", parentId: task.parent_id || null,
    addToday: toToday && !todayTaskIds(project).has(task.id), removeToday: source === "today" && !toToday,
    valid: transitionAllowed(task.status, status, rules) && (!toToday || task.status !== "archived" && !project.plate?.closed),
  };
}

export function cardView(task, { today = false, planned = false, rules, parent = null, nested = false, tasks = [], bandwidth = null, stakeholders = [], stakeholderIds = [], agentRun = null }) {
  const priority = priorityOf(task);
  const attentionStateValue = attentionState(task);
  const card = el("article", {
    class: `card p${priority.id}${task.parent_id ? ` subtask-card${executionComplete(task) ? " is-delivered" : ""}` : ""}`, draggable: true, tabindex: "0", "data-task-id": task.id,
    "data-parent-id": task.parent_id || "", "data-source": today ? "today" : "board",
    "aria-label": `${task.title}. ${stageName(task.status)}. ${priority.label} priority. Open task details.`,
    "aria-haspopup": "dialog",
  });
  const menu = el("button", { type: "button", class: "icon-button card-menu", "data-action": "menu", "aria-label": `Actions for ${task.title}`, "aria-haspopup": "menu", "aria-expanded": "false" }, [icon("more")]);
  const todayButton = !today && !planned && task.status !== "archived" ? el("button", {
    type: "button", class: "card-today", "data-action": "toggle-today", "aria-pressed": false,
    "aria-label": `Add ${task.title} to today`, title: "Add to today",
  }, [icon("sun", 14)]) : null;
  const addSubtask = canAddSubtask(task) ? el("button", { type: "button", class: "icon-button card-add-subtask", "data-action": "add-subtask", "aria-label": "Add a subtask", title: "Add a subtask" }, [icon("plus", 14)]) : null;
  let completion = null;
  if (task.parent_id && task.status !== "archived" && (transitionAllowed(task.status, "delivering", rules) || task.status === "delivering")) {
    const reopen = task.status === "delivering";
    completion = el("button", { type: "button", class: "icon-button card-complete", "data-action": reopen ? "reopen" : "deliver", "aria-label": `${reopen ? "Reopen" : "Mark delivered"}: ${task.title}`, title: reopen ? "Reopen this subtask · parent stays unchanged" : "Mark execution complete · move to Delivering" }, [icon(reopen ? "history" : "check", 14)]);
  }
  card.append(el("div", { class: "card-heading" }, [todayButton, el("h3", { class: "card-title" }, [task.title]), el("div", { class: "card-actions" }, [completion, addSubtask, menu])]));
  const scope = scopeSummary(task);
  if (scope.pending) card.append(el("button", { type: "button", class: "card-scope pending", "data-action": "scope", "aria-label": `${scope.label}. Open work agreement.` }, [scope.label]));
  if (task.parent_id && !nested) card.prepend(el("button", { type: "button", class: "card-parent", "data-action": "locate-parent", disabled: !parent, "aria-label": `Locate parent task on board: ${parent?.title || "Parent task"}`, title: "Find the Parent-Task." }, [`↳ ${parent?.title || "Parent task"}`]));
  if (task.parent_id) card.append(statusLabel(task.status));
  const summary = subtaskSummary(tasks, task.id);
  const meta = el("div", { class: "card-meta" });
  if (task.stakeholders?.length) meta.append(el("span", { class: "field-hint", title: "Related stakeholders · Open details for roles and reasons" }, [`People ${task.stakeholders.length}`]));
  const attention = ATTENTION_ACTIONS.find((item) => item.id === attentionStateValue.attention_action);
  const attentionHint = `Attention · ${attention.label}\n${attention.hint}${attentionStateValue.attention_note ? `\n${attentionStateValue.attention_note}` : ""}`;
  if (attentionStateValue.attention_action !== "none") meta.append(el("button", { type: "button", class: "hold-mark", "data-action": "attention", "data-attention": attentionStateValue.attention_action, "data-preview-label": "Attention", "data-preview-hint": attention.hint, "data-preview-value": `${attention.label}${attentionStateValue.attention_note ? `\n${attentionStateValue.attention_note}` : ""}`, "aria-label": `${attentionHint}\nOpen Attention` }, [attention.label]));
  if (task.deadline) meta.append(el("span", { class: `due${overdue(task) ? " overdue" : ""}`, title: task.deadline }, [`${overdue(task) ? "Overdue · " : "Due "}${formatDay(task.deadline)}`]));
  if (task.ticket_url) meta.append(el("a", { class: "ticket-link", href: task.ticket_url, target: "_blank", rel: "noopener noreferrer", "aria-label": `Open ticket for ${task.title}` }, ["Ticket"]));
  card.append(meta);
  const communication = stakeholderCardNotes(task, stakeholders, stakeholderIds);
  if (communication.length) card.append(el("div", { class: "card-communications", "aria-label": "Selected stakeholder communication" }, communication.map((item) => el("div", { class: "card-communication", "data-stakeholder-id": item.id }, [
    el("div", { class: "card-communication-heading" }, [el("strong", {}, [item.name]), el("span", { class: "card-communication-role" }, [item.role])]),
    el("p", { class: "card-communication-note", tabindex: "0", "data-preview-label": `Communication with ${item.name} · ${item.role}`, "data-preview-value": item.note, "aria-label": `Communication with ${item.name}: ${item.note}` }, [item.note]),
  ]))));
  const attentionNote = attentionStateValue.attention_note.trim();
  if (attentionNote) card.append(el("button", { type: "button", class: "card-note", "data-action": "attention", "data-preview-label": "Attention note", "data-preview-value": attentionNote, "aria-label": `Attention note: ${attentionNote}. Open Attention` }, [attentionNote]));
  const bottom = el("div", { class: "card-bottom" });
  const questions = questionsFor(task.status, rules);
  if (questions.length) {
    for (const item of questions) {
        const preview = checkPreview(item, task.checks?.[item.id]);
        const state = checkState(item, task.checks?.[item.id], task.status, rules);
        const decision = item.id === "class" && preview.filled ? ` decision-${task.checks.class}` : "";
        const label = item.id === "class" && preview.filled ? preview.value : item.label;
        bottom.append(el("button", { type: "button", class: `check-tag ${preview.filled ? "filled" : "empty"}${decision}${state.attention ? " check-attention" : ""}`, "data-requirement": state.requirement.kind, "data-action": "checks", "data-check-id": item.id, "data-preview-label": item.label, "data-preview-hint": item.hint, "data-preview-value": preview.value, "aria-label": `${item.label}: ${preview.value}. ${item.hint}` }, [label, state.requirement.kind === "required" ? el("span", { class: "required-star", "aria-hidden": "true" }, ["*"]) : null]));
    }
  }
  if (bottom.childNodes.length) card.append(bottom);
  const progress = progressState(task);
  const [currentProgress, expectedProgress, difference] = progress.hint.split("\n");
  card.append(el("div", { class: `card-progress ${progress.state}`, tabindex: "0", role: "progressbar", "aria-label": "Completion progress", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": progress.actual, "aria-valuetext": progress.hint,
    "data-preview-label": "Completion progress", "data-preview-hint": `${currentProgress}\n${expectedProgress}`, "data-preview-value": difference, "data-preview-summary": progressSummary(progress),
  }, [el("span", { class: "progress-track", "aria-hidden": "true" }, [el("span", { class: "progress-fill", style: `width:${progress.actual}%` })])]));
  if (summary.total) {
    card.append(el("div", { class: "card-subtasks" }, [
      el("span", { class: "subtask-count" }, [`${summary.total} subtask${summary.total === 1 ? "" : "s"}`]),
      el("span", { class: "subtask-progress", "data-subtask-progress": task.id }, [`${summary.completed}/${summary.total} completed`]),
    ]));
    if (summary.allComplete && !executionComplete(task)) card.append(el("p", { class: "subtask-ready" }, ["All subtasks delivered · review parent delivery."]));
  }
  const footer = el("div", { class: "card-footer" });
  if (today) footer.append(el("button", { type: "button", class: "bandwidth-button", "data-action": "bandwidth", "aria-label": `Adjust bandwidth for ${task.title}`, title: "Today's allocated hours · Click to adjust" }, [bandwidth == null ? "Set hours" : `${bandwidth}h`]));
  // Existing runs stay accessible everywhere; starting a new run remains a Today-only action.
  if (today || agentRun) {
    const badge = agentRun ? runBadge(agentRun) : null;
    const badgeText = badge ? `${badge.label}${agentRun.runCount > 1 ? ` · ${agentRun.runCount} runs` : ""}` : "Launch agent";
    footer.append(el("button", {
      type: "button",
      class: `agent-button${badge ? ` tone-${badge.tone}` : ""}`,
      "data-action": "agent",
      title: agentRun ? `Open agent runs · ${agentRun.worktree_path || agentRun.id}` : "Launch an Orca agent for this task",
      "aria-label": agentRun ? `${badgeText} for ${task.title}. Open agent runs.` : `Launch agent for ${task.title}`,
    }, [el("span", { class: "agent-button-label" }, [badgeText])]));
    if (today && agentRun) footer.append(el("button", {
      type: "button", class: "agent-new", "data-action": "agent-new",
      title: "Launch another agent run", "aria-label": `Launch another agent run for ${task.title}`,
    }, [icon("play", 12)]));
    const runCount = agentRun?.runCount || 0;
    const pendingCount = agentRun?.pendingCount || 0;
    const historyTitle = `History & runs for ${task.title} · ${runCount} runs${pendingCount ? ` · ${pendingCount} pending` : ""}`;
    footer.append(el("button", {
      type: "button", class: "agent-history", "data-action": "agent-history",
      title: historyTitle, "aria-label": historyTitle, "aria-expanded": "false",
    }, [el("span", {}, ["History"]), el("span", { class: "agent-history-count" }, [String(runCount)])]));
  }
  if (planned && !today) footer.append(el("button", { class: "today-mark", type: "button", "data-action": "toggle-today", "aria-pressed": true, "aria-label": `Remove ${task.title} from today`, title: "Planned for today · Click to remove" }, [icon("sun", 11), "Today"]));
  if (footer.childNodes.length) card.append(footer);
  return card;
}

export function createBoard({ board, todayList, todayPanel, onOpen, onMenu, onDrop, onAdd, onError, onQuickAdd = async () => {}, onSubtask = () => {}, onToday = () => {}, onBandwidth = () => {}, onMove = () => {}, onDragStart = () => {}, onLocateParent = null, onAgent = () => {}, onNewAgent = () => {}, onAgentHistory = () => {}, runFor = () => null }) {
  let view = null;
  let drag = null;
  let lastPlan = null;
  let suppressClickUntil = 0;
  const expanded = new Set();
  const quickDrafts = new Map();
  const quickPending = new Set();

  function render(next) {
    const previousProject = view?.project?.id;
    const scrolls = new Map([...board.querySelectorAll(".column")].map((column) => [column.dataset.status, column.querySelector(".cards")?.scrollTop || 0]));
    const todayScroll = [todayList.scrollLeft, todayList.scrollTop];
    view = next;
    const { project, rules, filters, showBacklog, showArchived, mobileStatus, stakeholderIds = [] } = next;
    const communicationOptions = { stakeholders: project?.stakeholders || [], stakeholderIds };
    const tasks = project?.tasks || [];
    const planned = todayTaskIds(project);
    const visible = visibleTaskIds(tasks, filters);
    const filtered = hasTaskFilters(filters);
    board.replaceChildren();
    board.setAttribute("aria-busy", "false");
    if (!project) {
      const button = el("button", { type: "button", class: "button primary" }, ["Create your first project"]);
      button.addEventListener("click", () => onAdd(null));
      board.append(el("div", { class: "empty-workspace" }, [icon("folder"), el("h2", {}, ["Give your work a little space"]), el("p", {}, ["Start with a project, then take it one task at a time."]), button]));
      todayList.replaceChildren();
      return;
    }
    const columns = COLUMNS.filter((column) => column.id !== "backlog" || showBacklog || mobileStatus === "backlog").filter((column) => column.id !== "archived" || showArchived || mobileStatus === "archived");
    board.style.setProperty("--columns", columns.length);
    for (const column of columns) {
      const all = tasks.filter((task) => task.status === column.id);
      const shown = all.filter((task) => visible.has(task.id));
      const add = el("button", { type: "button", class: "icon-button", "data-action": "add", "aria-label": "New task in Backlog", title: "New task" }, [icon("plus", 14)]);
      const section = el("section", { class: "column", "data-status": column.id, "data-drop-zone": "board", "data-mobile-active": column.id === mobileStatus ? "true" : "false", "aria-label": column.name }, [el("div", { class: "column-head" }, [el("span", { class: `status-dot ${column.id}`, "aria-hidden": "true" }), el("h2", {}, [column.name]), el("span", { class: "small-count" }, [filtered ? `${shown.length}/${all.length}` : String(all.length)]), columnStress(all, column.id), column.id === "backlog" ? add : null])]);
      const cards = el("div", { class: "cards" });
      const housed = new Set();
      const roots = sortTasks(shown.filter((task) => !task.parent_id || !shown.some((item) => item.id === task.parent_id)), column.id);
      for (const task of roots) {
        housed.add(task.id);
        const card = cardView(task, { rules, tasks, parent: tasks.find((item) => item.id === task.parent_id), planned: planned.has(task.id), agentRun: runFor(task.id), ...communicationOptions });
        const kids = sortTasks(tasks.filter((child) => child.parent_id === task.id && visible.has(child.id)), column.id);
        const group = el("div", { class: "task-group" }, [card]);
        if (kids.length) {
          const isOpen = filtered || expanded.has(task.id);
          const plannedKids = tasks.filter((child) => child.parent_id === task.id && planned.has(child.id)).length;
          card.querySelector(".subtask-count").replaceWith(el("button", { type: "button", class: "subtask-toggle", "data-action": "children", "aria-expanded": String(isOpen) }, [icon("chevron"), `${kids.length} subtask${kids.length === 1 ? "" : "s"}`, plannedKids ? el("span", { class: "subtask-today" }, [`· ${plannedKids} subtask${plannedKids === 1 ? "" : "s"} in Today`]) : null]));
          const children = el("div", { class: "children", hidden: !isOpen });
          for (const kid of kids.filter((child) => child.status === task.status)) {
            housed.add(kid.id);
            children.append(cardView(kid, { rules, tasks, parent: task, nested: true, planned: planned.has(kid.id), agentRun: runFor(kid.id), ...communicationOptions }));
          }
          // Other-stage children remain real cards in their own columns; these are navigation-only references.
          for (const kid of kids.filter((child) => child.status !== task.status)) children.append(el("button", {
            type: "button", class: "subtask-reference", "data-action": "locate-task", "data-target-task-id": kid.id,
            "aria-label": `Find subtask on board: ${kid.title}. ${stageName(kid.status)}.`,
            title: "Find this subtask in its status column",
          }, [el("span", { class: "subtask-reference-title" }, [kid.title]), statusLabel(kid.status)]));
          group.append(children);
        }
        cards.append(group);
      }
      // Keep legacy/orphaned tasks visible without rewriting the user's data.
      for (const task of shown) if (!housed.has(task.id)) cards.append(cardView(task, { rules, tasks, parent: tasks.find((item) => item.id === task.parent_id), planned: planned.has(task.id), agentRun: runFor(task.id), ...communicationOptions }));
      if (!shown.length) cards.append(el("div", { class: "column-empty" }, [el("p", {}, [filtered ? "No matching tasks" : "A little breathing room"]), el("span", {}, [filtered ? "Try another search or clear the filters." : "Drop a task here when it's ready."])]));
      if (column.id === "backlog") {
        const input = el("input", { name: "title", type: "text", maxlength: 200, required: true, autocomplete: "off", placeholder: "+ Add a task · Enter", "aria-label": "Quick task title", value: quickDrafts.get(project.id) || "", disabled: quickPending.has(project.id) });
        const form = el("form", { class: "quick-task-form", "aria-label": "Quick create a Backlog task" }, [input]);
        input.addEventListener("input", () => quickDrafts.set(project.id, input.value));
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const title = input.value.trim();
          if (!title || quickPending.has(project.id)) return;
          quickPending.add(project.id); input.disabled = true;
          try { await onQuickAdd(title, project.id); quickDrafts.delete(project.id); }
          catch (error) { onError(error); }
          finally {
            quickPending.delete(project.id);
            if (view?.project?.id === project.id) {
              render(view);
              const nextInput = board.querySelector(".quick-task-form input");
              nextInput?.focus({ preventScroll: true });
              nextInput?.scrollIntoView({ block: "nearest" });
            }
          }
        });
        cards.append(form);
      }
      section.append(cards);
      board.append(section);
      if (previousProject === project.id) cards.scrollTop = scrolls.get(column.id) || 0;
    }
    todayList.replaceChildren();
    if (project.plate?.closed) {
      todayList.append(el("div", { class: "focus-empty" }, [el("p", {}, ["Today is wrapped up."]), el("span", {}, ["Your tasks are unchanged. Start again whenever you need."])]));
    } else {
      const groups = todayGroups(project, columns);
      todayList.style.setProperty("--columns", groups.length);
      for (const group of groups) {
        const shown = group.tasks.filter((task) => visible.has(task.id));
        const cards = el("div", { class: "focus-cards" }, shown.map((task) => cardView(task, { today: true, planned: true, rules, tasks, parent: tasks.find((item) => item.id === task.parent_id), bandwidth: todayEntry(project, task.id)?.bandwidth, agentRun: runFor(task.id) })));
        if (!shown.length) cards.append(el("p", { class: "focus-column-empty" }, [filtered ? "No matching tasks for today" : group.id === "archived" ? "Archived tasks stay off today." : "No tasks for today"]));
        todayList.append(el("section", { class: "focus-column", "data-status": group.id, "data-drop-zone": "today", "aria-label": `${group.name} · Today` }, [
          el("div", { class: "column-head" }, [el("span", { class: `status-dot ${group.id}`, "aria-hidden": "true" }), el("h3", {}, [group.name]), el("span", { class: "small-count" }, [filtered ? `${shown.length}/${group.tasks.length}` : String(group.tasks.length)]), columnStress(group.tasks, group.id, { today: true })]), cards,
        ]));
      }
    }
    if (previousProject === project.id) { todayList.scrollLeft = todayScroll[0]; todayList.scrollTop = todayScroll[1]; }
  }

  function locateTask(id) {
    const task = view?.project?.tasks.find((task) => task.id === id);
    if (!task) return;
    // Reveal hidden columns and the task's mobile stage without changing task data.
    if (onLocateParent) onLocateParent(task);
    else render({ ...view, showBacklog: view.showBacklog || task.status === "backlog", showArchived: view.showArchived || task.status === "archived", mobileStatus: task.status });
    const target = board.querySelector(`.column[data-status="${CSS.escape(task.status)}"] .card[data-task-id="${CSS.escape(id)}"][data-source="board"]`);
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ behavior: "instant", block: "center", inline: "center" });
    target.classList.add("is-parent-highlight");
    target.addEventListener("animationend", () => target.classList.remove("is-parent-highlight"), { once: true });
  }

  const click = (event) => {
    if (Date.now() < suppressClickUntil) return;
    if (event.target.closest("a")) return;
    const card = event.target.closest(".card");
    const action = event.target.closest("[data-action]");
    if (action?.dataset.action === "add") { onAdd("backlog"); return; }
    if (action?.dataset.action === "locate-task") { locateTask(action.dataset.targetTaskId); return; }
    if (!card) return;
    const id = card.dataset.taskId;
    if (action?.dataset.action === "locate-parent") locateTask(card.dataset.parentId);
    else if (action?.dataset.action === "menu") onMenu(id, action);
    else if (action?.dataset.action === "add-subtask") onSubtask(id);
    else if (["deliver", "reopen"].includes(action?.dataset.action)) Promise.resolve(onMove(id, action.dataset.action === "deliver" ? "delivering" : "in_progress")).catch(onError);
    else if (action?.dataset.action === "agent") Promise.resolve(onAgent(id)).catch(onError);
    else if (action?.dataset.action === "agent-new") Promise.resolve(onNewAgent(id)).catch(onError);
    else if (action?.dataset.action === "agent-history") Promise.resolve(onAgentHistory(id)).catch(onError);
    else if (action?.dataset.action === "bandwidth") Promise.resolve(onBandwidth(id)).catch(onError);
    else if (action?.dataset.action === "toggle-today") Promise.resolve(onToday(id, !todayTaskIds(view.project).has(id))).catch(onError);
    else if (action?.dataset.action === "children") { expanded.has(id) ? expanded.delete(id) : expanded.add(id); render(view); }
    else if (action?.dataset.action === "remove-today") Promise.resolve(onDrop({ id, removeToday: true, status: view.project.tasks.find((task) => task.id === id).status })).catch(onError);
    else onOpen(id, { checks: action?.dataset.action === "checks", checkId: action?.dataset.checkId, ...(action?.dataset.action === "scope" ? { scope: true } : {}), ...(action?.dataset.action === "attention" ? { attention: true } : {}) });
  };
  for (const host of [board, todayList]) {
    host.addEventListener("click", click);
    host.addEventListener("keydown", (event) => {
      if (!event.target.matches(".card") || !["Enter", " "].includes(event.key)) return;
      event.preventDefault();
      onOpen(event.target.dataset.taskId);
    });
  }

  function clearHints({ keepPersistent = false } = {}) {
    document.querySelectorAll(".is-over, .is-invalid, .is-nest, .is-before").forEach((node) => node.classList.remove("is-over", "is-invalid", "is-nest", "is-before"));
    for (const host of [board, todayPanel]) host.querySelectorAll(".drop-hint").forEach((node) => { if (!keepPersistent || !node.hasAttribute("data-persistent")) node.remove(); });
  }

  function showDropHint(plan, { persistent = false } = {}) {
    const task = view.project.tasks.find((item) => item.id === plan.id);
    const parent = view.project.tasks.find((item) => item.id === plan.parentId);
    const text = !plan.valid ? transitionHint(task.status, plan.status) || (plan.nest ? "Move its subtasks out first." : `Choose a next step from the task menu.`) : plan.addToday ? `Add to today${task.status !== plan.status ? " · confirm move next" : ""}` : plan.removeToday ? "Remove from today" : plan.destination === "today" ? "Keep in today" : plan.nest ? `Subtask of “${parent.title}”` : task.status !== plan.status ? `Release to review and confirm${parent ? " · keep parent relationship" : ""}` : "Reorder in this column";
    const hint = el("div", { class: `drop-hint${plan.valid ? "" : " invalid"}`, "data-persistent": persistent ? "true" : null, role: persistent ? "alert" : "status" }, [
      el("div", { class: "drop-hint-copy" }, [el("strong", {}, [plan.valid ? stageName(plan.status) : `Cannot move to ${stageName(plan.status)}`]), el("p", {}, [text])]),
    ]);
    if (persistent) {
      const close = el("button", { type: "button", class: "drop-hint-close", "aria-label": "Dismiss move hint" }, [icon("x", 14)]);
      close.addEventListener("click", (event) => { event.stopPropagation(); hint.remove(); });
      hint.append(close);
    }
    const content = [...plan.zone.children].find((node) => node.matches(".cards, .focus-cards"));
    plan.zone.insertBefore(hint, content || null);
  }

  function dropPlan(event) {
    if (!drag || !view?.project) return null;
    const task = view.project.tasks.find((item) => item.id === drag.id);
    if (!task) return null;
    const insideToday = todayPanel.contains(event.target);
    const zone = event.target.closest("[data-drop-zone]");
    if (!zone && !insideToday) return null;
    const status = zone?.dataset.status || task.status;
    const plan = { ...dropIntent(task, { source: drag.source, destination: insideToday ? "today" : "board", status }, view.project, view.rules), zone: zone || todayPanel };
    // Today columns change status, never nesting or the main board's manual order.
    if (insideToday) return plan;
    if (task.parent_id) {
      const siblings = sortTasks(view.project.tasks.filter((item) => item.parent_id === task.parent_id && item.id !== task.id), status);
      plan.index = siblings.length;
      for (const node of zone.querySelectorAll('.card[data-source="board"]')) {
        const index = siblings.findIndex((item) => item.id === node.dataset.taskId);
        if (index < 0) continue;
        const rect = node.getBoundingClientRect();
        if (event.clientY < rect.top + rect.height / 2) { plan.index = index; break; }
        plan.index = index + 1;
      }
      return plan; // A child drop reorders/moves it; only explicit actions reparent it.
    }
    const roots = sortTasks(view.project.tasks.filter((item) => item.status === status && !item.parent_id && item.id !== task.id), status);
    plan.index = roots.length;
    const cards = [...zone.querySelectorAll('.card[data-source="board"]')].filter((node) => !node.dataset.parentId && node.dataset.taskId !== task.id);
    for (const node of cards) {
      const rect = node.getBoundingClientRect();
      const index = roots.findIndex((item) => item.id === node.dataset.taskId);
      if (event.clientY < rect.top + rect.height / 2) { plan.index = Math.max(0, index); plan.before = node; break; }
      plan.index = index + 1;
    }
    if (task.status === status && drag.source !== "today") {
      const hit = event.target.closest(".card");
      if (hit && hit.dataset.taskId !== task.id && !hit.dataset.parentId) {
        const rect = hit.getBoundingClientRect();
        const inset = Math.min(18, rect.height / 4);
        if (event.clientY > rect.top + inset && event.clientY < rect.bottom - inset) {
          plan.parentId = hit.dataset.taskId;
          plan.index = view.project.tasks.filter((item) => item.parent_id === plan.parentId && item.id !== task.id).length;
          plan.nest = hit;
          plan.valid = !view.project.tasks.some((item) => item.parent_id === task.id);
        }
      }
    }
    return plan;
  }

  document.querySelector(".main").addEventListener("dragstart", (event) => {
    if (!board.contains(event.target) && !todayPanel.contains(event.target)) return;
    const card = event.target.closest(".card");
    if (!card || event.target.closest("button, input, textarea, select, a")) { event.preventDefault(); return; }
    clearHints();
    lastPlan = null;
    drag = { id: card.dataset.taskId, source: card.dataset.source };
    event.dataTransfer.setData("text/plain", drag.id);
    event.dataTransfer.effectAllowed = "move";
    card.classList.add("is-dragging");
    onDragStart();
  });
  document.querySelector(".main").addEventListener("dragover", (event) => {
    const plan = dropPlan(event);
    lastPlan = plan;
    clearHints();
    if (!plan) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = plan.valid ? "move" : "none";
    showDropHint(plan);
    if (plan.valid && plan.nest) plan.nest.classList.add("is-nest");
    else plan.zone.classList.add(plan.valid ? "is-over" : "is-invalid");
    if (plan.valid && plan.before && !plan.parentId) plan.before.classList.add("is-before");
  });
  document.querySelector(".main").addEventListener("drop", (event) => {
    const plan = dropPlan(event);
    if (!plan) return;
    lastPlan = null;
    event.preventDefault();
    clearHints();
    if (!plan.valid) {
      showDropHint(plan, { persistent: true }); return;
    }
    const { zone, nest, before, ...action } = plan;
    Promise.resolve(onDrop(action)).catch(onError);
  });
  document.addEventListener("dragend", () => {
    // Native browsers may omit drop when dropEffect is "none".
    if (lastPlan && !lastPlan.valid && lastPlan.zone.isConnected) { clearHints(); showDropHint(lastPlan, { persistent: true }); }
    drag = null; lastPlan = null; suppressClickUntil = Date.now() + 150;
    clearHints({ keepPersistent: true });
    document.querySelectorAll(".is-dragging").forEach((node) => node.classList.remove("is-dragging"));
  });
  return { render, clearHints, expand(id) { expanded.add(id); if (view) render(view); } };
}
