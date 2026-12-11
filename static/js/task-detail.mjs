import { el, icon, choiceField } from "./ui.mjs";
import { COLUMNS, PRIORITIES, KINDS, QUESTIONS, stageName, priorityOf, kindOf, stressOf, questionsFor, questionField, readChecks, transitionTargets, formatDay } from "./workflow.mjs";

const clone = (value) => structuredClone(value);
const keyOf = (value) => JSON.stringify(value);

export function taskPayload(task) {
  const known = new Set(Object.values(QUESTIONS).flat().map((item) => item.id));
  const checks = Object.fromEntries(Object.entries(task.checks || {}).filter(([id]) => known.has(id)));
  for (const item of QUESTIONS[task.status] || []) checks[item.id] ??= "";
  return {
    title: task.title || "", description: task.description || "", block_reason: task.block_reason || "",
    priority: priorityOf(task).id, stress_type: kindOf(task.stress_type), stress_score: stressOf(task),
    started_at: task.started_at || null, deadline: task.deadline || null, ticket_url: task.ticket_url || "", checks,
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

export function createTaskDetail({ store, onMove, onToday, onDelete, onHistory }) {
  const dialog = document.getElementById("task-detail");
  const form = document.getElementById("detail-form");
  const statusNode = document.getElementById("save-status");
  const retry = document.getElementById("retry-save");
  const closeButton = document.getElementById("detail-close");
  const doneButton = document.getElementById("detail-done");
  closeButton.append(icon("x"));
  let session = null, taskId = null, closing = false, baseChecks = {};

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
      started_at: fields.started_at.value || null, deadline: fields.deadline.value || null, ticket_url: fields.ticket_url.value.trim(),
      checks: { ...baseChecks, ...readChecks(form) },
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
    const footerButtons = [...dialog.querySelectorAll(".detail-footer button")];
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

  async function open(id, { checks = false } = {}) {
    if (taskId === id && dialog.open) { form.querySelector(checks ? "[data-check]" : '[name="title"]')?.focus(); return; }
    if (dialog.open && !await close({ restoreFocus: false })) return;
    const task = store.task(id);
    if (!task) return;
    taskId = id;
    const initial = taskPayload(task);
    baseChecks = initial.checks;
    form.replaceChildren();
    document.getElementById("detail-stage").textContent = stageName(task.status);
    document.getElementById("detail-title").textContent = "Task details";
    form.append(el("label", {}, [el("span", { class: "eyebrow" }, ["WHAT NEEDS TO HAPPEN"]), el("textarea", { class: "detail-title-input", name: "title", rows: 2, maxlength: 200, required: true, "aria-label": "Task title" }, [initial.title])]));
    const targets = new Set(transitionTargets(task.status, store.workflow).map((target) => target.id));
    const statuses = el("div", { class: "choice-options" });
    for (const column of COLUMNS) {
      const current = column.id === task.status;
      const available = current || targets.has(column.id);
      const button = el("button", { type: "button", class: "choice-button", "data-status": column.id, "aria-pressed": current, disabled: !available, title: current ? "Current status" : available ? `Review and confirm a move to ${column.name}` : `Not available from ${stageName(task.status)}. Use the next workflow step.` }, [column.name]);
      if (!current && available) button.addEventListener("click", () => { afterClose((savedId) => onMove(savedId, column.id)); });
      statuses.append(button);
    }
    form.append(el("fieldset", { class: "choice-field" }, [el("legend", { class: "choice-label" }, ["Status"]), statuses]));
    const tools = el("div", { class: "detail-tools" });
    if (!task.parent_id && task.status !== "archived") {
      const planned = (store.state.projects.find((project) => project.tasks?.some((item) => item.id === id))?.plate?.entries || []).some((entry) => entry.active && entry.task_id === id);
      const button = el("button", { type: "button", class: "button quiet" }, [icon("sun", 14), planned ? "Remove from today" : "Add to today"]);
      button.addEventListener("click", () => { afterClose((savedId) => onToday(savedId, !planned)); });
      tools.append(button);
    }
    const remove = el("button", { type: "button", class: "button quiet danger-link" }, ["Delete task"]);
    remove.addEventListener("click", () => { afterClose(onDelete); });
    tools.append(remove);
    form.append(tools);
    const scoreInput = el("input", { type: "range", name: "stress_score", min: 0, max: 10, value: initial.stress_score, "aria-label": "Stress score" });
    const score = el("output", {}, [String(initial.stress_score)]);
    scoreInput.addEventListener("input", () => { score.value = scoreInput.value; });
    form.append(el("div", { class: "detail-grid" }, [choiceField("Priority", "priority", PRIORITIES, initial.priority), choiceField("What is in the way?", "stress_type", KINDS, initial.stress_type), textField("Start date", "started_at", initial.started_at, { type: "date" }), textField("Due date", "deadline", initial.deadline, { type: "date" }), el("label", {}, ["Stress · 0 is light, 10 is heavy", el("span", { class: "range-field" }, [scoreInput, score])]), textField("Ticket link", "ticket_url", initial.ticket_url, { type: "url", maxlength: 500, placeholder: "https://…" })]));
    form.append(el("label", {}, ["Obstacle note", el("textarea", { name: "block_reason", rows: 2, maxlength: 500, placeholder: "Only if something is in the way." }, [initial.block_reason])]));
    const current = questionsFor(task.status, store.workflow);
    if (current.length) form.append(el("section", { class: "detail-section" }, [el("h3", {}, [`${stageName(task.status)} · a few useful questions`]), el("div", { class: "question-fields" }, current.map((item) => questionField(item, initial.checks[item.id] || "", { history })))]));
    const other = el("section", { class: "detail-section" }, [el("h3", {}, ["Other stage notes"])]);
    for (const column of COLUMNS) {
      if (column.id === task.status) continue;
      const items = questionsFor(column.id, store.workflow);
      if (!items.some((item) => String(initial.checks[item.id] || "").trim())) continue;
      other.append(el("details", {}, [el("summary", {}, [column.name]), el("div", { class: "question-fields" }, items.map((item) => questionField(item, initial.checks[item.id] || "", { history })))]));
    }
    if (other.childNodes.length > 1) form.append(other);
    form.append(el("label", {}, ["Notes", el("textarea", { name: "description", rows: 5, maxlength: 4000, placeholder: "Context, ideas, or the next small step…" }, [initial.description])]));
    if (task.updated_at) form.append(el("p", { class: "field-hint" }, [`Last updated ${formatDay(task.updated_at)}. Changes save automatically; Save & close records this editing session in History.`]));
    session = createSaveSession({ initial, persist: (payload) => store.mutate(`/api/tasks/${encodeURIComponent(id)}`, { method: "PATCH", body: payload }), onStatus: showStatus });
    dialog.showModal();
    form.querySelector(checks ? "[data-check]" : '[name="title"]')?.focus();
  }

  form.addEventListener("submit", (event) => { event.preventDefault(); close(); });
  form.addEventListener("input", (event) => { if (session && !event.isComposing) session.update(readForm()); });
  form.addEventListener("compositionend", () => { if (session) session.update(readForm()); });
  form.addEventListener("change", () => { if (session) { session.update(readForm(), { autosave: false }); session.save().catch(() => {}); } });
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
