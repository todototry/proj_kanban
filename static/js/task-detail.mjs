import { el, icon, choiceField } from "./ui.mjs";
import { COLUMNS, PRIORITIES, KINDS, QUESTIONS, stageName, priorityOf, kindOf, stressOf, stressLevel, progressOf, progressState, questionsFor, checkPreview, questionField, readChecks } from "./workflow.mjs";
import { historyRows, historyTable } from "./history.mjs";

const clone = (value) => structuredClone(value);
const keyOf = (value) => JSON.stringify(value);

export function taskPayload(task) {
  const known = new Set(Object.values(QUESTIONS).flat().map((item) => item.id));
  const checks = Object.fromEntries(Object.entries(task.checks || {}).filter(([id]) => known.has(id)));
  for (const item of QUESTIONS[task.status] || []) checks[item.id] ??= "";
  return {
    title: task.title || "", description: task.description || "", block_reason: task.block_reason || "",
    priority: priorityOf(task).id, stress_type: kindOf(task.stress_type), stress_score: stressOf(task),
    progress: progressOf(task),
    started_at: task.started_at || null, deadline: task.deadline || null, estimate_hours: task.estimate_hours ?? null, ticket_url: task.ticket_url || "", checks,
  };
}

/** Saving data and committing its net-change log are separate, serialized operations. */
export function createSaveSession({ initial, persist, onStatus = () => {}, idleMs = 3000, schedule = setTimeout, cancel = clearTimeout }) {
  let draft = clone(initial), origin = clone(initial), persistedKey = keyOf(initial);
  let chain = Promise.resolve(), timer = null, pending = 0, lastError = null, disposed = false;
  const status = () => onStatus(lastError ? "error" : pending ? "saving" : keyOf(draft) !== persistedKey ? "dirty" : "saved", lastError);
  function save({ recordLog = false } = {}) {
    cancel(timer); timer = null;
    const snapshot = clone(draft);
    pending += 1;
    status();
    const job = chain.then(async () => {
      const key = keyOf(snapshot);
      if (key === persistedKey && (!recordLog || key === keyOf(origin))) return true;
      if (!snapshot.title.trim()) throw new Error("Add a title before saving.");
      await persist({ ...snapshot, record_log: recordLog, ...(recordLog ? { log_origin: clone(origin) } : {}) });
      persistedKey = key;
      if (recordLog) origin = clone(snapshot);
      lastError = null;
      return true;
    });
    const settled = job.catch((error) => { lastError = error; throw error; }).finally(() => { pending -= 1; if (!disposed) status(); });
    chain = settled.catch(() => undefined);
    return settled;
  }
  status();
  return {
    get draft() { return clone(draft); },
    get dirty() { return keyOf(draft) !== persistedKey || keyOf(draft) !== keyOf(origin); },
    get pending() { return pending > 0; },
    update(next, { autosave = true } = {}) {
      draft = clone(next); lastError = null;
      cancel(timer); timer = null;
      status();
      if (autosave && keyOf(draft) !== persistedKey) timer = schedule(() => { timer = null; save().catch(() => {}); }, idleMs);
    },
    save,
    dispose() { disposed = true; cancel(timer); timer = null; },
  };
}

function textField(label, name, value, attrs = {}) {
  return el("label", {}, [label, el("input", { name, value: value || "", ...attrs })]);
}

export function createTaskDetail({ store, onToday, onDelete, onHistory }) {
  const dialog = document.getElementById("task-detail");
  const form = document.getElementById("detail-form");
  const statusNode = document.getElementById("save-status");
  const retry = document.getElementById("retry-save");
  const closeButton = document.getElementById("detail-close");
  const doneButton = document.getElementById("detail-done");
  closeButton.append(icon("x"));
  document.getElementById("detail-history").append(icon("history"));
  let session = null, taskId = null, closing = false, baseChecks = {};
  let editedChecks = new Set();
  let selectCheck = () => {}, refreshChecks = () => {}, refreshHistory = () => {};

  const showStatus = (status, error) => {
    statusNode.dataset.status = status;
    statusNode.textContent = error ? `${error.message} Your draft is still here.` : { dirty: "Unsaved changes", saving: "Saving…", saved: "Saved locally" }[status];
    retry.hidden = status !== "error";
  };
  function readForm() {
    const fields = form.elements;
    return {
      title: fields.title.value.trim(), description: fields.description.value.trim(), block_reason: fields.block_reason.value.trim(),
      priority: Number(fields.priority.value), stress_type: fields.stress_type.value, stress_score: Number(fields.stress_score.value),
      progress: Number(fields.progress.value),
      started_at: fields.started_at.value || null, deadline: fields.deadline.value || null, estimate_hours: fields.estimate_hours.value === "" ? null : Number(fields.estimate_hours.value), ticket_url: fields.ticket_url.value.trim(),
      checks: { ...baseChecks, ...Object.fromEntries(Object.entries(readChecks(form)).filter(([id, value]) => id in baseChecks || value || editedChecks.has(id))) },
    };
  }
  async function commit() {
    if (!session) return true;
    if (!form.reportValidity()) return false;
    session.update(readForm(), { autosave: false });
    try { await session.save({ recordLog: true }); return true; } catch { return false; }
  }
  async function close({ restoreFocus = true } = {}) {
    if (!dialog.open) return true;
    if (closing) return false;
    if (!form.reportValidity()) return false;
    closing = true;
    closeButton.disabled = true;
    form.inert = true;
    form.setAttribute("aria-busy", "true");
    const footerButtons = [...dialog.querySelectorAll(".detail-footer button, #detail-history")];
    footerButtons.forEach((button) => { button.disabled = true; });
    try {
      if (!await commit()) return false;
      const id = taskId;
      session.dispose(); session = null; taskId = null;
      dialog.close();
      if (restoreFocus) document.querySelector(`.card[data-task-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      return true;
    } finally {
      closing = false; closeButton.disabled = false; form.inert = false;
      form.setAttribute("aria-busy", "false");
      footerButtons.forEach((button) => { button.disabled = false; });
    }
  }
  async function afterClose(action) { const id = taskId; if (await close({ restoreFocus: false })) await action(id); }
  async function history(field = null) { if (await commit()) onHistory(taskId, field); }

  async function open(id, { checks = false, checkId = null } = {}) {
    if (taskId === id && dialog.open) { if (checkId) selectCheck(checkId); else form.querySelector(checks ? "[data-check]" : '[name="title"]')?.focus(); return; }
    if (dialog.open && !await close({ restoreFocus: false })) return;
    const task = store.task(id);
    if (!task) return;
    taskId = id;
    const initial = taskPayload(task);
    baseChecks = initial.checks;
    editedChecks = new Set();
    form.replaceChildren();
    form.append(el("div", { class: "detail-heading" }, [el("textarea", { class: "detail-title-input", name: "title", rows: 1, maxlength: 200, required: true, "aria-label": "Task title" }, [initial.title]), el("span", { class: "detail-status", "data-current-status": task.status }, [el("span", { class: `status-dot ${task.status}`, "aria-hidden": "true" }), stageName(task.status)])]));
    const properties = el("section", { class: "detail-properties", "aria-label": "Task properties" });
    const checkSection = el("section", { class: "detail-checks", "aria-label": "All task checks" });
    form.append(el("div", { class: "detail-layout" }, [properties, checkSection]));
    const tools = el("div", { class: "detail-tools" });
    if (task.status !== "archived") {
      const planned = (store.state.projects.find((project) => project.tasks?.some((item) => item.id === id))?.plate?.entries || []).some((entry) => entry.active && entry.task_id === id);
      const button = el("button", { type: "button", class: "button quiet" }, [icon("sun", 14), planned ? "Remove from today" : "Add to today"]);
      button.addEventListener("click", () => { afterClose((savedId) => onToday(savedId, !planned)); });
      tools.append(button);
    }
    const remove = el("button", { type: "button", class: "button quiet danger-link" }, ["Delete task"]);
    remove.addEventListener("click", () => { afterClose(onDelete); });
    tools.append(remove);
    properties.append(tools);
    const scoreInput = el("input", { type: "range", name: "stress_score", min: 0, max: 10, value: initial.stress_score, "aria-label": "Stress score" });
    const score = el("output");
    const stressField = el("label", { class: "stress-field" }, ["Stress", el("span", { class: "range-field" }, [scoreInput, score])]);
    const refreshStress = () => { const level = stressLevel(scoreInput.value); stressField.dataset.level = level.id; score.value = `${scoreInput.value}/10 · ${level.label}`; };
    scoreInput.addEventListener("input", refreshStress);
    refreshStress();
    const progressInput = el("input", { type: "number", name: "progress", min: 0, max: 100, step: 1, required: true, value: initial.progress, "aria-label": "Completion percentage" });
    const progressSlider = el("input", { type: "range", min: 0, max: 100, step: 1, value: initial.progress, "aria-label": "Completion progress" });
    const progressField = el("label", { class: "completion-field" }, ["Completion progress", el("span", { class: "range-field" }, [progressSlider, progressInput, "%"])]);
    const refreshProgress = () => {
      const state = progressState({ ...task, progress: progressInput.value, started_at: form.elements.started_at?.value, deadline: form.elements.deadline?.value });
      progressField.dataset.pace = state.state;
    };
    progressSlider.addEventListener("input", () => { progressInput.value = progressSlider.value; refreshProgress(); });
    progressInput.addEventListener("input", () => { progressSlider.value = progressInput.value; refreshProgress(); });
    const grid = el("div", { class: "detail-grid" }, [choiceField("Priority", "priority", PRIORITIES, initial.priority), choiceField("Obstacle", "stress_type", KINDS, initial.stress_type), textField("Start date", "started_at", initial.started_at, { type: "date" }), textField("Due date", "deadline", initial.deadline, { type: "date" }), textField("Estimated effort (hours)", "estimate_hours", initial.estimate_hours, { type: "number", min: 0, max: 10000, step: "any" }), progressField, stressField, textField("Ticket link", "ticket_url", initial.ticket_url, { type: "url", maxlength: 500, placeholder: "https://…" })]);
    grid.addEventListener("input", refreshProgress);
    properties.append(grid);
    refreshProgress();
    properties.append(el("label", {}, ["Obstacle note", el("textarea", { name: "block_reason", rows: 1, maxlength: 500, placeholder: "Only if something is in the way." }, [initial.block_reason])]));
    properties.append(el("label", {}, ["Notes", el("textarea", { name: "description", rows: 2, maxlength: 4000, placeholder: "Context, ideas, or the next small step…" }, [initial.description])]));
    const current = questionsFor(task.status, store.workflow);
    const previews = new Map();
    let selectedField = null;
    const previewButton = (item, isCurrent = false) => {
      const button = el("button", { type: "button", class: "check-tag", "data-check-preview": item.id, "data-preview-label": item.label, "data-preview-hint": item.hint, "aria-expanded": "false", "aria-controls": "check-editor" }, [item.label, isCurrent ? icon("history", 12) : el("span", { class: "check-value" })]);
      button.addEventListener("click", () => selectCheck(item.id));
      previews.set(item.id, { button, item, isCurrent });
      return button;
    };
    checkSection.append(el("section", { class: "detail-section" }, [el("h3", {}, ["Current checks"]), task.status === "todo" ? el("p", { class: "field-hint" }, ["Define scope, deliverable and criteria before starting. Due date and estimated effort are task properties; today's hours belong to Today focus."]) : task.status === "doing" ? el("p", { class: "field-hint" }, ["Find and Risk are optional while working; review them before moving to Blocked or Deliver."]) : null, el("div", { class: "check-rows" }, current.map((item) => {
      const button = previewButton(item, true);
      const field = questionField(item, initial.checks[item.id] || "");
      field.querySelector(".question-head, .choice-label").classList.add("sr-only");
      field.querySelector("textarea")?.setAttribute("rows", "1");
      return el("div", { class: "current-check" }, [el("div", { class: "current-check-row" }, [button, field])]);
    }))]));
    const other = el("section", { class: "detail-section other-checks" }, [el("h3", {}, ["Other checks"])]);
    for (const column of COLUMNS) {
      if (column.id === task.status) continue;
      const items = questionsFor(column.id, store.workflow);
      if (!items.length) continue;
      other.append(el("div", { class: "check-stage" }, [el("span", { class: "check-stage-name" }, [column.name]), el("div", { class: "check-tags" }, items.map((item) => el("div", { class: "check-item" }, [previewButton(item)])))]));
    }
    if (other.childNodes.length > 1) checkSection.append(other);
    const editor = el("section", { id: "check-editor", class: "check-editor", hidden: true, "aria-label": "Edit check and view history" });
    checkSection.append(editor);
    refreshChecks = () => {
      const values = { ...baseChecks, ...readChecks(form) };
      for (const { button, item, isCurrent } of previews.values()) {
        const preview = checkPreview(item, values[item.id]);
        button.classList.toggle("filled", preview.filled);
        button.classList.toggle("empty", !preview.filled);
        button.dataset.previewValue = preview.value;
        button.setAttribute("aria-label", `${item.label}: ${preview.value}. ${item.hint}. Click ${isCurrent ? "for history" : "to edit and view history"}`);
        if (!isCurrent) button.querySelector(".check-value").textContent = preview.filled ? "•" : "—";
      }
    };
    const hideEditor = () => {
      baseChecks = readForm().checks;
      const selected = previews.get(selectedField);
      selected?.button.setAttribute("aria-expanded", "false");
      editor.replaceChildren(); editor.hidden = true; selectedField = null;
      selected?.button.focus();
      refreshChecks();
    };
    refreshHistory = () => {
      const host = editor.querySelector(".check-history");
      if (host) host.replaceChildren(historyTable(historyRows(store.task(id)?.action_log, selectedField), `${previews.get(selectedField).item.label} history`));
    };
    selectCheck = (field) => {
      const selected = previews.get(field);
      if (!selected) return;
      if (selectedField === field) { hideEditor(); return; }
      // Preserve the previous editor's draft before replacing its inputs.
      baseChecks = readForm().checks;
      selectedField = field;
      for (const [key, { button }] of previews) button.setAttribute("aria-expanded", String(key === field));
      const historyList = el("div", { class: "check-history" });
      editor.setAttribute("aria-label", `${selected.item.label} ${selected.isCurrent ? "history" : "edit and history"}`);
      editor.replaceChildren(...(selected.isCurrent ? [] : [questionField(selected.item, baseChecks[field] || "")]), historyList);
      // Keep the chip row intact; the Other panel spans the whole stage below it.
      const host = selected.button.closest(selected.isCurrent ? ".current-check" : ".check-stage");
      host.append(editor);
      editor.hidden = false;
      refreshHistory();
      refreshChecks();
      if (!selected.isCurrent) editor.querySelector("[data-check]")?.focus({ preventScroll: true });
      editor.scrollIntoView({ block: "nearest" });
      // Viewing history confirms the session's net changes, never individual keystrokes.
      commit();
    };
    refreshChecks();
    session = createSaveSession({ initial, persist: async (payload) => {
      await store.mutate(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: payload });
      if (taskId === id) refreshHistory();
    }, onStatus: showStatus });
    dialog.showModal();
    if (checkId || checks && current.length) selectCheck(checkId || current[0].id);
    else form.querySelector('[name="title"]')?.focus();
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); close(); });
  const markEdited = (event) => { if (event.target.dataset.check) editedChecks.add(event.target.dataset.check); };
  form.addEventListener("input", (event) => { if (session && !event.isComposing) { markEdited(event); session.update(readForm()); refreshChecks(); } });
  form.addEventListener("compositionend", (event) => { if (session) { markEdited(event); session.update(readForm()); refreshChecks(); } });
  form.addEventListener("change", (event) => { if (session) { markEdited(event); session.update(readForm(), { autosave: false }); refreshChecks(); session.save().catch(() => {}); } });
  form.addEventListener("focusout", () => { if (session && !closing) { session.update(readForm(), { autosave: false }); session.save().catch(() => {}); } });
  form.addEventListener("keydown", (event) => { if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); close(); } });
  dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
  dialog.addEventListener("click", (event) => { if (event.target === dialog) close(); });
  closeButton.addEventListener("click", () => { close(); });
  doneButton.addEventListener("click", () => { close(); });
  retry.addEventListener("click", async () => { if (session) { session.update(readForm(), { autosave: false }); try { await session.save(); } catch { /* Status includes retry and keeps the draft visible. */ } } });
  document.getElementById("detail-history").addEventListener("click", () => { history(); });
  window.addEventListener("beforeunload", (event) => { if (session?.dirty || session?.pending) { event.preventDefault(); event.returnValue = ""; } });
  return { open, close, get isOpen() { return dialog.open; }, get dirty() { return Boolean(session?.dirty); } };
}
