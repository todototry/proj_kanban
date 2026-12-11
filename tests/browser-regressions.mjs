// Native DOM checks: run at /__tests__ using tests/browser_server.py.
import { el, choiceField } from "../static/js/ui.mjs";
import { createBoard } from "../static/js/board.mjs";
import { createTaskDetail } from "../static/js/task-detail.mjs";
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
let drops = [], errors = [], project;
const board = createBoard({ board: boardNode, todayList, todayPanel, onOpen() {}, onMenu() {}, onAdd() {}, onDrop: (plan) => drops.push(plan), onError: (error) => errors.push(error) });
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

let writes = [], failSave = false, moved;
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
const detail = createTaskDetail({ store, onMove: (id, status) => moved?.({ id, status }), onToday() {}, onDelete() {}, onHistory() {} });

test("Task detail exposes all statuses and saves a one-click choice", async () => {
  writes = [];
  await detail.open("b");
  const form = document.getElementById("detail-form");
  equal(form.querySelectorAll("select").length, 0);
  equal(form.querySelectorAll("button[data-status]").length, 6);
  equal(form.querySelector('[data-status="todo"]').getAttribute("aria-pressed"), "true");
  assert(form.querySelector('[data-status="done"]').disabled, "Stage skipping stays disabled");
  clickChoice(form, "priority", "1");
  clickChoice(form, "stress_type", "align");
  clickChoice(form, "check-class", "idea");
  assert(await detail.close(), "The changed detail must save and close");
  equal(writes.at(-1).priority, 1); equal(writes.at(-1).stress_type, "align"); equal(writes.at(-1).checks.class, "idea");
  assert(writes.some((body) => !body.record_log), "Choice changes must save immediately");
  assert(writes.at(-1).record_log, "Closing still records the net-change log");
  assert(writes.every((body) => !("status" in body)), "Autosave must never change status");
});

test("Task detail status buttons use the existing explicit move action", async () => {
  await detail.open("b");
  const move = new Promise((resolve) => { moved = resolve; });
  document.querySelector('#detail-form [data-status="doing"]').click();
  equal(await move, { id: "b", status: "doing" });
  assert(!detail.isOpen, "Details save before the move confirmation opens");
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

async function run() {
  const results = [];
  for (const { name, run } of tests) {
    try { await run(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: error.message }); }
  }
  const summary = { passed: results.filter((result) => result.passed).length, total: results.length, results };
  document.body.append(el("pre", { id: "browser-test-results", role: "status" }, [JSON.stringify(summary, null, 2)]));
  document.title = `${summary.passed}/${summary.total} browser regressions`;
  return summary;
}
window.browserTestsDone = run();
