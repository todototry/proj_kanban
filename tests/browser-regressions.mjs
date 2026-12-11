// Native DOM checks: run at /__tests__ using tests/browser_server.py.
import { el, choiceField } from "../static/js/ui.mjs";
import { createBoard } from "../static/js/board.mjs";
import { createTaskDetail } from "../static/js/task-detail.mjs";
import { createCheckTooltips } from "../static/js/check-tooltip.mjs";
import { PRIORITIES, QUESTIONS, questionField, readChecks } from "../static/js/workflow.mjs";

const assert = (condition, message) => { if (!condition) throw new Error(message); };
const equal = (actual, expected) => assert(JSON.stringify(actual) === JSON.stringify(expected), `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
const rules = {
  normal_flow: ["backlog", "todo", "doing", "done", "archived"],
  transitions: { backlog: ["todo"], todo: ["backlog", "doing", "blocked"], doing: ["todo", "blocked", "done"], blocked: ["todo", "doing", "done"], done: ["doing", "archived"], archived: ["done"] },
  check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([status, questions]) => [status, questions.map((item) => item.id)])),
};
const initial = {
  id: "test", name: "DOM checks", tasks: [
    { id: "a", title: "A task", status: "doing", priority: 2, stress_type: "challenge", checks: { ship: "Keep this note" } },
    { id: "b", title: "Another task", status: "todo", priority: 2, stress_type: "normal", checks: { class: "decided" } },
  ], plate: { closed: false, entries: [{ task_id: "a", active: true }] },
};
const boardNode = document.getElementById("board"), todayList = document.getElementById("today-list"), todayPanel = document.getElementById("today-panel");
const tooltips = createCheckTooltips();
let drops = [], errors = [], project, todayActions = [], opened = [];
const board = createBoard({ board: boardNode, todayList, todayPanel, onOpen: (id, options) => opened.push({ id, ...options }), onMenu() {}, onAdd() {}, onToday: (id, add) => todayActions.push({ id, add }), onDrop: (plan) => drops.push(plan), onError: (error) => errors.push(error) });
function render(next = structuredClone(initial)) {
  project = next; drops = []; errors = [];
  board.render({ project, rules, filters: { query: "", priority: "" }, showBacklog: false, showArchived: false, mobileStatus: "todo" });
}
function drag(source, target) {
  const dataTransfer = new DataTransfer();
  source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
  const over = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer });
  target.dispatchEvent(over);
  assert(over.defaultPrevented, "The destination must accept dragover");
  target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  source.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer }));
  assert(!document.querySelector(".drop-hint, .is-over, .is-dragging"), "Drag hints must clear on dragend");
  return drops.at(-1);
}
const card = (id, source = "board") => document.querySelector(`.card[data-task-id="${id}"][data-source="${source}"]`);
const zone = (status, source = "board") => document.querySelector(`[data-drop-zone="${source}"][data-status="${status}"]`);
function clickChoice(host, name, value) { host.querySelector(`input[name="${name}"][value="${value}"]`).closest("label").click(); }

const tests = [];
const test = (name, run) => tests.push({ name, run });

test("Enumerated attributes use native true/false values", () => {
  const enabled = el("article", { draggable: true, "aria-pressed": false });
  equal(enabled.getAttribute("draggable"), "true");
  equal(enabled.draggable, true);
  equal(enabled.getAttribute("aria-pressed"), "false");
  equal(el("article", { draggable: false }).getAttribute("draggable"), "false");
  equal(el("button", { disabled: false }).disabled, false);
});

test("Board and Today cards are natively draggable and retain their status", () => {
  render();
  assert(card("a").draggable && card("a", "today").draggable, "Both task views must be draggable");
  equal(todayList.querySelectorAll(".focus-column").length, 4);
  equal(card("a", "today").closest("[data-status]").dataset.status, "doing");
  assert(card("a", "today").textContent.includes("In progress"), "The status label must remain visible");
  assert(card("a", "today").textContent.includes("Challenge"), "Obstacle metadata must remain visible");
});

test("Card shortcuts toggle Today without opening task details", () => {
  render(); todayActions = []; opened = [];
  card("b").querySelector('[data-action="toggle-today"]').click();
  card("a").querySelector('[data-action="toggle-today"]').click();
  equal(todayActions, [{ id: "b", add: true }, { id: "a", add: false }]);
  equal(opened.length, 0);
  equal(card("a").querySelector('[data-action="toggle-today"]').getAttribute("aria-pressed"), "true");
  assert(!card("a").querySelector(".card-today"), "Planned cards remove the top-left action");
  assert(card("a").querySelector(".today-mark"), "Today membership is shown only in the bottom-right badge");
  assert(card("b").querySelector(".card-today svg"), "Unplanned cards use a sun, not a task-creation plus");
});

test("Cards expose every current check and route clicks to that specific editor", () => {
  render(); opened = [];
  equal(card("b").querySelectorAll(".check-tag").length, 5);
  const scope = card("b").querySelector('[data-check-id="scope"]');
  scope.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const tooltip = document.getElementById("check-tooltip");
  assert(!tooltip.hidden && tooltip.textContent.includes("Not answered") && tooltip.textContent.includes(QUESTIONS.todo[1].hint), "Hover visibly includes both explanation and full value");
  scope.click();
  equal(opened.at(-1), { id: "b", checks: true, checkId: "scope" });
  assert(tooltip.hidden, "Click dismisses preview before opening the editor");
});

test("Check previews support keyboard, long values, viewport bounds and removed cards", async () => {
  const next = structuredClone(initial), value = "<b>Literal text</b>\n" + "A long complete answer. ".repeat(200);
  next.tasks[1].checks.scope = value;
  render(next);
  const tag = card("b").querySelector('[data-check-id="scope"]'), tooltip = document.getElementById("check-tooltip");
  assert(card("b").getBoundingClientRect().height < 140, "Long answers stay in the preview, not in a tall card");
  tag.focus();
  // Background tabs update activeElement without emitting native focus events.
  if (tooltip.hidden) tag.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  assert(!tooltip.hidden && tooltip.textContent.includes(value.trim()), "Focus must expose the entire value, not a truncated title");
  assert(!tooltip.querySelector("b"), "User values must render as text, never HTML");
  equal(tag.getAttribute("aria-describedby"), "check-tooltip");
  const rect = tooltip.getBoundingClientRect();
  assert(rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight, "The tooltip stays inside the viewport");
  tag.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  assert(tooltip.hidden, "Escape dismisses only the preview");
  tag.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  render(); await Promise.resolve();
  assert(tooltip.hidden, "Re-rendering a card must remove its stale preview");
});

test("Many Input tasks scroll inside their own column without pushing Today away", () => {
  const next = structuredClone(initial);
  for (let i = 0; i < 12; i++) next.tasks.push({ id: `extra-${i}`, title: `Additional Input task ${i}`, status: "todo", priority: 1, checks: {} });
  render(next);
  const cards = zone("todo").querySelector(".cards");
  equal(getComputedStyle(cards).overflowY, "auto");
  assert(cards.scrollHeight > cards.clientHeight, "The column must have its own scroll area");
  assert(todayPanel.getBoundingClientRect().bottom <= innerHeight, "Today must stay in the viewport");
});

test("Re-rendering keeps the current column's scroll position", () => {
  const next = structuredClone(initial);
  for (let i = 0; i < 12; i++) next.tasks.push({ id: `scroll-${i}`, title: `Scroll task ${i}`, status: "todo", checks: {} });
  render(next);
  zone("todo").querySelector(".cards").scrollTop = 120;
  render(next);
  equal(zone("todo").querySelector(".cards").scrollTop, 120);
});

test("Board drag delegates a status move", () => {
  render();
  const plan = drag(card("b"), zone("doing"));
  equal(plan.status, "doing"); equal(plan.removeToday, false); equal(plan.addToday, false);
});

test("Dropping on the Today header keeps the task's original status", () => {
  render();
  const before = JSON.stringify(project);
  const plan = drag(card("b"), todayPanel.querySelector(".focus-header"));
  equal(plan.addToday, true); equal(plan.status, "todo");
  equal(JSON.stringify(project), before);
});

test("Today-to-Today dragging moves status, not membership", () => {
  render();
  const plan = drag(card("a", "today"), zone("done", "today"));
  equal(plan.status, "done"); equal(plan.addToday, false); equal(plan.removeToday, false);
});

test("Today-to-board dragging removes the reference", () => {
  render();
  const plan = drag(card("a", "today"), zone("doing"));
  equal(plan.status, "doing"); equal(plan.removeToday, true);
});

test("Invalid stage skipping never dispatches a mutation", () => {
  render();
  drag(card("b"), zone("done"));
  equal(drops.length, 0); equal(errors.length, 1);
});

test("Interactive card controls don't start a task drag", () => {
  render();
  const event = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
  card("b").querySelector("button").dispatchEvent(event);
  assert(event.defaultPrevented, "Dragging a card button must be cancelled");
});

test("A single click changes a fixed choice and emits one change", () => {
  const form = el("form", {}, [choiceField("Priority", "choice-priority", PRIORITIES, 2)]);
  document.body.append(form);
  let changes = 0; form.addEventListener("change", () => changes++);
  equal(form.elements["choice-priority"].value, "2");
  clickChoice(form, "choice-priority", "1");
  equal(form.elements["choice-priority"].value, "1"); equal(changes, 1);
  assert(!form.querySelector("select"), "A fixed choice must not render a dropdown");
  form.remove();
});

test("Question choices enforce required answers and read only the selected option", () => {
  const form = el("form", {}, [questionField(QUESTIONS.todo[0], "", { required: true })]);
  document.body.append(form);
  assert(!form.checkValidity(), "A required choice starts unanswered");
  clickChoice(form, "check-class", "idea");
  assert(form.checkValidity(), "One click must satisfy the choice");
  equal(readChecks(form), { class: "idea" });
  form.remove();
});

test("Optional question answers can still be cleared", () => {
  const form = el("form", {}, [questionField(QUESTIONS.done[0], "yes")]);
  document.body.append(form);
  clickChoice(form, "check-check", "");
  equal(readChecks(form), { check: "" });
  form.remove();
});

let writes = [], failSave = false, histories = [];
const store = {
  state: { projects: [structuredClone(initial)] }, workflow: rules,
  task(id) { return this.state.projects[0].tasks.find((task) => task.id === id); },
  async mutate(path, { body }) {
    if (failSave) throw new Error("Simulated offline save");
    writes.push(structuredClone(body));
    const { record_log, log_origin, ...fields } = body;
    Object.assign(this.task(path.split("/").at(-1)), fields);
    return this.state;
  },
};
const detail = createTaskDetail({ store, onToday() {}, onDelete() {}, onHistory: (id) => histories.push(id) });

test("Task detail shows only its current status and saves a one-click choice", async () => {
  writes = [];
  await detail.open("b");
  const form = document.getElementById("detail-form");
  equal(form.querySelectorAll("select").length, 0);
  equal(form.querySelectorAll("button[data-status]").length, 0);
  equal(form.querySelector("[data-current-status]").dataset.currentStatus, "todo");
  assert(form.querySelector(".detail-heading").contains(form.querySelector("[data-current-status]")), "Status belongs alongside the title");
  clickChoice(form, "priority", "1");
  clickChoice(form, "stress_type", "align");
  form.querySelector('[data-check-preview="class"]').click();
  clickChoice(form, "check-class", "idea");
  assert(await detail.close(), "The changed detail must save and close");
  equal(writes.at(-1).priority, 1); equal(writes.at(-1).stress_type, "align"); equal(writes.at(-1).checks.class, "idea");
  assert(writes.some((body) => !body.record_log), "Choice changes must save immediately");
  assert(writes.at(-1).record_log, "Closing still records the net-change log");
  assert(writes.every((body) => !("status" in body)), "Autosave must never change status");
});

test("Detail shows every check, including empty other stages, without opening editors", async () => {
  writes = [];
  await detail.open("a");
  const form = document.getElementById("detail-form");
  equal(form.querySelectorAll("[data-check-preview]").length, Object.values(QUESTIONS).flat().length);
  assert(document.getElementById("check-editor").hidden, "Opening details must not open an editor or history");
  equal(form.querySelectorAll("[data-check]").length, 0);
  const pain = form.querySelector('[data-check-preview="pain"]');
  pain.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  const tooltip = document.getElementById("check-tooltip");
  assert(!tooltip.hidden && tooltip.textContent.includes("Not answered") && tooltip.textContent.includes(QUESTIONS.backlog[0].hint), "Hover must explain empty checks above the modal");
  assert(tooltip.matches(":popover-open"), "The preview must be in the top layer, not behind task details");
  assert(document.getElementById("check-editor").hidden, "Hover must never open history or editing");
  pain.click();
  form.querySelector('[data-check-preview="keep"]').click();
  assert(await detail.close(), "Viewing must close without changes");
  equal(writes.length, 0);
});

test("Clicking a tag shows only its history and preserves drafts when switching editors", async () => {
  store.task("a").action_log = [
    { field_name: "ship", timestamp: "2026-12-11 10:00", origin_state: "Earlier", new_state: "Keep this note" },
    { field_name: "risk", timestamp: "2026-12-11 09:00", origin_state: "", new_state: "Unrelated history" },
  ];
  await detail.open("a", { checkId: "ship" });
  const form = document.getElementById("detail-form"), editor = document.getElementById("check-editor");
  assert(!editor.hidden && editor.textContent.includes("Earlier"), "Click must reveal the editor and its history");
  assert(!editor.textContent.includes("Unrelated history"), "History must be filtered to the selected tag");
  const ship = form.querySelector('[data-check="ship"]');
  ship.value = "New draft"; ship.dispatchEvent(new Event("input", { bubbles: true }));
  form.querySelector('[data-check-preview="pain"]').click();
  const pain = form.querySelector('[data-check="pain"]');
  pain.value = "Backlog context"; pain.dispatchEvent(new Event("input", { bubbles: true }));
  form.querySelector('[data-check-preview="ship"]').click();
  equal(form.querySelector('[data-check="ship"]').value, "New draft");
  assert(await detail.close(), "Switching editors must preserve both drafts");
  equal(store.task("a").checks.ship, "New draft"); equal(store.task("a").checks.pain, "Backlog context");
});

test("Task history is in the top-right, while Save & close stays in the footer", async () => {
  histories = [];
  await detail.open("b");
  const history = document.getElementById("detail-history");
  assert(history.closest(".dialog-header"), "History belongs in the top-right header");
  assert(document.getElementById("detail-done").closest(".detail-footer"), "Save & close belongs in the footer");
  history.click();
  await Promise.resolve(); await Promise.resolve();
  assert(detail.isOpen, "Viewing history must not close task details");
  assert(await detail.close(), "Close still commits the editing session");
  equal(histories, ["b"]);
});

test("A failed choice save preserves the draft and can be retried", async () => {
  await detail.open("b");
  failSave = true;
  clickChoice(document.getElementById("detail-form"), "priority", "3");
  equal(await detail.close(), false);
  assert(detail.isOpen && detail.dirty, "Failure must keep the editor and draft open");
  equal(document.getElementById("detail-form").elements.priority.value, "3");
  assert(!document.getElementById("retry-save").hidden, "Retry must be visible");
  failSave = false;
  assert(await detail.close(), "The same draft must recover after retry");
  equal(store.task("b").priority, 3);
});

test("Today stays accessible on mobile and short desktop windows", async () => {
  const old = localStorage.getItem("proj_kanban_plate");
  localStorage.setItem("proj_kanban_plate", "closed");
  try {
    for (const [width, height] of [[390, 620], [992, 500]]) {
      const frame = el("iframe", { src: "/", width, height, style: "position:fixed;left:-2000px;top:0;border:0", title: "Responsive regression" });
      const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      document.body.append(frame);
      try {
        await loaded;
        const doc = frame.contentDocument;
        if (doc.getElementById("board").getAttribute("aria-busy") === "true") await new Promise((resolve) => {
          const observer = new MutationObserver(() => { if (doc.getElementById("board").getAttribute("aria-busy") === "false") { observer.disconnect(); resolve(); } });
          observer.observe(doc.getElementById("board"), { attributes: true });
        });
        const panel = doc.getElementById("today-panel");
        assert(!panel.hidden && panel.getBoundingClientRect().bottom <= height, `Today must be visible at ${width}×${height}`);
        assert(doc.getElementById("today-content").hidden, "The tray defaults to the compact state");
        assert(!doc.querySelector(".workspace-header, #new-task-button"), "No extra app header or toolbar creation plus");
        assert(doc.getElementById("open-settings").closest(".project-nav"), "Settings shares the project row");
        assert(doc.getElementById("project-summary").closest(".board-toolbar"), "Statistics share the filter row");
        assert(doc.querySelector('.column[data-status="backlog"] [data-action="add"]'), "Backlog retains its creation button");
        const task = doc.querySelector(".card");
        task.dispatchEvent(new frame.contentWindow.DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new frame.contentWindow.DataTransfer() }));
        assert(!doc.getElementById("today-content").hidden, "Starting a card drag automatically expands the tray");
        task.dispatchEvent(new frame.contentWindow.DragEvent("dragend", { bubbles: true }));
        doc.getElementById("fold-today").click();
        doc.getElementById("fold-today").click();
        assert(!doc.getElementById("today-content").hidden && panel.getBoundingClientRect().bottom <= height, "Expanded Today also stays in the viewport");
        if (width > 760) {
          doc.querySelector('.card[data-task-id="todo"]').dispatchEvent(new frame.contentWindow.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
          assert(doc.getElementById("task-detail").open, "The responsive task detail opens");
          const form = doc.getElementById("detail-form"), checks = form.querySelector(".detail-checks");
          equal(form.querySelectorAll("[data-check-preview]").length, 17);
          assert(checks.scrollHeight <= checks.clientHeight + 1, "All check previews fit without a scrollbar even on a short desktop");
          assert(form.scrollHeight <= form.clientHeight + 1, "The overall detail form does not scroll");
        }
        localStorage.setItem("proj_kanban_plate", "closed");
      } finally { frame.remove(); }
    }
  } finally { if (old == null) localStorage.removeItem("proj_kanban_plate"); else localStorage.setItem("proj_kanban_plate", old); }
});

async function run() {
  const results = [];
  for (const { name, run } of tests) {
    try { await run(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: error.message }); }
  }
  tooltips.hide();
  const summary = { passed: results.filter((result) => result.passed).length, total: results.length, results };
  document.body.append(el("pre", { id: "browser-test-results", role: "status" }, [JSON.stringify(summary, null, 2)]));
  document.title = `${summary.passed}/${summary.total} browser regressions`;
  return summary;
}
window.browserTestsDone = run();
