import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../static/js/api.mjs";
import { createSaveSession } from "../static/js/task-detail.mjs";
import { historyRows } from "../static/js/history.mjs";
import { dropIntent, todayGroups } from "../static/js/board.mjs";
import { COLUMNS, moveQuestions, transitionAllowed, transitionTargets, visibleTaskIds, todayTaskIds, sortTasks, overdue, QUESTIONS, questionsFor, checkPreview, readChecks } from "../static/js/workflow.mjs";

const rules = {
  normal_flow: ["backlog", "todo", "doing", "done", "archived"],
  transitions: { backlog: ["todo"], todo: ["backlog", "doing", "blocked"], doing: ["todo", "blocked", "done"], blocked: ["todo", "doing", "done"], done: ["doing", "archived"], archived: ["done"] },
  check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([stage, items]) => [stage, items.map((item) => item.id)])),
};
const draft = (title = "Original") => ({ title, description: "", checks: { ship: "First" } });

test("history filters by field, sorts newest first and leaves stored logs untouched", () => {
  const log = [
    { field_name: "ship", timestamp: "2026-12-11 09:00", origin_state: "", new_state: "First" },
    { field_name: "risk", timestamp: "2026-12-11 11:00" },
    { field_name: "ship", timestamp: "2026-12-11 10:00", origin_state: "First", new_state: "Next" },
  ];
  const before = structuredClone(log);
  assert.deepEqual(historyRows(log, "ship").map((row) => row.new_state), ["Next", "First"]);
  assert.equal(historyRows(log)[0].field_name, "risk");
  assert.deepEqual(log, before);
  assert.deepEqual(historyRows(undefined, "ship"), []);
});

test("check previews contain explanations and complete values, not history", () => {
  const text = "Full scope\n" + "A long answer. ".repeat(100);
  const preview = checkPreview(QUESTIONS.todo[1], text);
  assert.equal(preview.filled, true);
  assert.equal(preview.value, text.trim());
  assert.ok(preview.tooltip.includes(text.trim()));
  assert.ok(preview.tooltip.includes(QUESTIONS.todo[1].hint));
  assert.equal(checkPreview(QUESTIONS.todo[0], "decided").value, "Decided work");
  assert.equal(checkPreview(QUESTIONS.todo[1], "  ").filled, false);
  assert.equal(checkPreview(QUESTIONS.todo[1], "").value, "Not answered");
});

test("normal delivery does not require a Blocked detour", () => {
  assert.equal(transitionAllowed("doing", "done", rules), true);
  assert.equal(transitionAllowed("todo", "done", rules), false);
  assert.deepEqual(moveQuestions({ status: "doing", checks: {} }, "done", rules).map((item) => item.id), ["check", "sent", "fit", "next"]);
});

test("resuming from Blocked does not require new answers", () => {
  assert.deepEqual(moveQuestions({ status: "blocked", checks: {} }, "doing", rules), []);
  assert.deepEqual(moveQuestions({ status: "blocked", checks: {} }, "todo", rules), []);
  assert.equal(moveQuestions({ status: "blocked", checks: {} }, "done", rules).length, 4);
});

test("menus put the normal next step and blocked resumption first", () => {
  assert.equal(transitionTargets("doing", rules)[0].id, "done");
  assert.equal(transitionTargets("blocked", rules)[0].id, "doing");
});

test("leaving Backlog asks both its own and Input's missing questions", () => {
  const missing = moveQuestions({ status: "backlog", checks: { pain: "Existing", scope: "Existing" } }, "todo", rules);
  assert.deepEqual(missing.map((item) => item.id), ["keep", "class", "finish", "time", "who"]);
});

test("optional stage guidance does not change allowed transitions", () => {
  assert.deepEqual(moveQuestions({ status: "doing", checks: {} }, "done", rules, { gate_mode: "hover" }), []);
  assert.equal(transitionAllowed("backlog", "done", rules), false);
});

test("question rendering follows server-approved field IDs", () => {
  assert.deepEqual(questionsFor("doing", { check_fields: { doing: ["risk"] } }).map((item) => item.id), ["risk"]);
});

test("searching for a child retains its parent as context", () => {
  const tasks = [{ id: "parent", title: "Release" }, { id: "child", parent_id: "parent", title: "Fix permissions" }, { id: "other", title: "Other" }];
  assert.deepEqual([...visibleTaskIds(tasks, { query: "permissions" })].sort(), ["child", "parent"]);
});

test("search includes notes and combines with priority filtering", () => {
  const tasks = [{ id: "a", title: "One", description: "Access", priority: 1 }, { id: "b", title: "Two", description: "Access", priority: 3 }];
  assert.deepEqual([...visibleTaskIds(tasks, { query: "ACCESS", priority: "1" })], ["a"]);
});

test("Today shows one reference per valid root and ignores archived/orphan entries", () => {
  const project = { tasks: [{ id: "root", status: "doing" }, { id: "kid", parent_id: "root", status: "doing" }, { id: "old", status: "archived" }], plate: { entries: ["root", "root", "kid", "old", "missing"].map((task_id) => ({ task_id, active: true })) } };
  assert.deepEqual([...todayTaskIds(project)], ["root"]);
});

const plannedProject = (tasks, ids = []) => ({ tasks, plate: { closed: false, entries: ids.map((task_id) => ({ task_id, active: true })) } });

test("Today retains status columns, including empty ones, without changing task data", () => {
  const project = plannedProject([{ id: "a", status: "doing", checks: { ship: "Keep" } }, { id: "b", status: "blocked" }], ["a", "b"]);
  const before = structuredClone(project);
  const groups = todayGroups(project);
  assert.deepEqual(groups.map((group) => group.id), ["backlog", "todo", "doing", "blocked", "done"]);
  assert.deepEqual(groups.find((group) => group.id === "doing").tasks, [project.tasks[0]]);
  assert.equal(groups.find((group) => group.id === "todo").tasks.length, 0);
  assert.deepEqual(project, before);
});

test("Today preserves entry order within each status and retains hidden-column references", () => {
  const project = plannedProject([{ id: "a", status: "doing" }, { id: "b", status: "backlog" }, { id: "c", status: "doing" }], ["c", "b", "a", "c"]);
  const groups = todayGroups(project, COLUMNS.filter((column) => !["backlog", "archived"].includes(column.id)));
  assert.deepEqual(groups.find((group) => group.id === "doing").tasks.map((task) => task.id), ["c", "a"]);
  assert.deepEqual(groups.find((group) => group.id === "backlog").tasks.map((task) => task.id), ["b"]);
  assert.equal(groups.flatMap((group) => group.tasks).length, 3);
});

test("a board drop into Today keeps the original status by default", () => {
  const task = { id: "a", status: "doing" }, project = plannedProject([task]);
  const plan = dropIntent(task, { source: "board", destination: "today" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.addToday, true);
  assert.equal(plan.status, "doing");
  assert.equal(plan.removeToday, false);
});

test("moving inside Today changes status without ending or recreating membership", () => {
  const task = { id: "a", status: "doing" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "today", destination: "today", status: "done" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.status, "done");
  assert.equal(plan.addToday, false);
  assert.equal(plan.removeToday, false);
});

test("an unplanned task can enter a different Today column as one confirmed action", () => {
  const task = { id: "a", status: "todo" }, project = plannedProject([task]);
  const plan = dropIntent(task, { source: "board", destination: "today", status: "doing" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.addToday, true);
  assert.equal(plan.status, "doing");
});

test("dropping a planned board task back into Today does not add another entry", () => {
  const task = { id: "a", status: "doing" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "board", destination: "today" }, project, rules);
  assert.equal(plan.addToday, false);
  assert.equal(plan.removeToday, false);
});

test("moving a board task between statuses preserves Today membership", () => {
  const task = { id: "a", status: "doing" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "board", destination: "board", status: "blocked" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.addToday, false);
  assert.equal(plan.removeToday, false);
});

test("dropping a Today reference on the board removes it, with an optional status move", () => {
  const task = { id: "a", status: "doing" }, project = plannedProject([task], ["a"]);
  for (const status of ["doing", "done"]) {
    const plan = dropIntent(task, { source: "today", destination: "board", status }, project, rules);
    assert.equal(plan.valid, true);
    assert.equal(plan.removeToday, true);
    assert.equal(plan.status, status);
  }
});

test("Today still refuses archived tasks, subtasks, closed entries and skipped stages", () => {
  for (const [task, closed, status] of [
    [{ id: "a", status: "archived" }, false, "done"],
    [{ id: "a", status: "doing", parent_id: "parent" }, false, "doing"],
    [{ id: "a", status: "doing" }, true, "doing"],
    [{ id: "a", status: "todo" }, false, "done"],
  ]) {
    const project = plannedProject([task]); project.plate.closed = closed;
    assert.equal(dropIntent(task, { source: "board", destination: "today", status }, project, rules).valid, false);
  }
});

test("the optional Archived column is outside Today membership", () => {
  const task = { id: "a", status: "done" }, project = plannedProject([task], ["a"]);
  const plan = dropIntent(task, { source: "today", destination: "today", status: "archived" }, project, rules);
  assert.equal(plan.valid, true);
  assert.equal(plan.destination, "board");
  assert.equal(plan.removeToday, true);
  assert.equal(plan.addToday, false);
});

test("reading fixed-choice answers ignores unchecked radios, including an optional blank", () => {
  const inputs = [
    { dataset: { check: "class" }, type: "radio", value: "idea", checked: true },
    { dataset: { check: "class" }, type: "radio", value: "suggestion", checked: false },
    { dataset: { check: "class" }, type: "radio", value: "decided", checked: false },
    { dataset: { check: "check" }, type: "radio", value: "yes", checked: false },
    { dataset: { check: "check" }, type: "radio", value: "", checked: true },
    { dataset: { check: "ship" }, type: "textarea", value: " Keep the note " },
  ];
  assert.deepEqual(readChecks({ querySelectorAll: () => inputs }), { class: "idea", check: "", ship: "Keep the note" });
});

test("manual order takes precedence over priority", () => {
  const tasks = [{ id: "a", sort_order: 1, priority: 1 }, { id: "b", sort_order: 0, priority: 3 }, { id: "c", priority: 1 }];
  assert.deepEqual(sortTasks(tasks, "todo").map((task) => task.id), ["b", "a", "c"]);
});

test("finished tasks are not marked overdue", () => {
  assert.equal(overdue({ deadline: "2026-12-10", status: "doing" }, "2026-12-11"), true);
  assert.equal(overdue({ deadline: "2026-12-10", status: "done" }, "2026-12-11"), false);
});

test("queued saves use their captured draft, not a newer editor value", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update(draft("First"), { autosave: false });
  const first = session.save();
  session.update(draft("Second"), { autosave: false });
  const second = session.save();
  await Promise.all([first, second]);
  assert.deepEqual(sent.map((payload) => payload.title), ["First", "Second"]);
  assert.equal(session.dirty, true); // Data saved; its session log is not committed yet.
  session.dispose();
});

test("autosave never submits status or resumes a pending move", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update({ ...draft(), checks: { ship: "Complete", find: "Learned", risk: "None" } }, { autosave: false });
  await session.save();
  assert.equal(sent.length, 1);
  assert.equal("status" in sent[0], false);
  assert.equal(sent[0].record_log, false);
  session.dispose();
});

test("commit logs against the opening snapshot, not intermediate autosaves", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update(draft("Intermediate"), { autosave: false });
  await session.save();
  session.update(draft("Final"), { autosave: false });
  await session.save();
  await session.save({ recordLog: true });
  assert.equal(sent.at(-1).log_origin.title, "Original");
  assert.equal(sent.at(-1).title, "Final");
  assert.equal(sent.at(-1).record_log, true);
  assert.equal(session.dirty, false);
  session.dispose();
});

test("failed save keeps a dirty draft and exposes retry; a later commit recovers", async () => {
  let fail = true;
  const statuses = [];
  const session = createSaveSession({ initial: draft(), persist: async () => { if (fail) throw new Error("Offline"); }, onStatus: (status) => statuses.push(status) });
  session.update(draft("Keep me"), { autosave: false });
  await assert.rejects(session.save({ recordLog: true }), /Offline/);
  assert.equal(session.draft.title, "Keep me");
  assert.equal(session.dirty, true);
  assert.equal(statuses.at(-1), "error");
  fail = false;
  await session.save({ recordLog: true });
  assert.equal(session.dirty, false);
  assert.equal(statuses.at(-1), "saved");
  session.dispose();
});

test("saving an unchanged session sends no request or duplicate log", async () => {
  let count = 0;
  const session = createSaveSession({ initial: draft(), persist: async () => count++ });
  await session.save(); await session.save({ recordLog: true });
  assert.equal(count, 0);
  session.dispose();
});

test("reverting an autosaved edit saves the original without inventing a net change", async () => {
  const sent = [];
  const session = createSaveSession({ initial: draft(), persist: async (payload) => sent.push(payload) });
  session.update(draft("Temporary"), { autosave: false }); await session.save();
  session.update(draft(), { autosave: false }); await session.save({ recordLog: true });
  assert.deepEqual(sent.at(-1).log_origin, draft());
  assert.equal(session.dirty, false);
  session.dispose();
});

test("disposing an editor cancels its scheduled autosave", () => {
  let scheduled = null;
  const session = createSaveSession({ initial: draft(), persist: async () => assert.fail("Unexpected write"), schedule: (callback) => { scheduled = callback; return 1; }, cancel: (id) => { if (id === 1) scheduled = null; } });
  session.update(draft("Later"));
  assert.equal(typeof scheduled, "function");
  session.dispose();
  assert.equal(scheduled, null);
});

test("all store mutations serialize and snapshot their request bodies", async () => {
  let release, started;
  const ready = new Promise((resolve) => { started = resolve; });
  const firstResponse = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const store = createStore(async (path, options) => { calls.push([path, options]); if (path === "/first") { started(); return firstResponse; } return { projects: [{ id: "final" }] }; });
  const body = { title: "Captured" };
  const first = store.mutate("/first", { method: "PATCH", body });
  const second = store.mutate("/second", { method: "POST" });
  body.title = "Changed later";
  await ready;
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].body.title, "Captured");
  release({ projects: [{ id: "first" }] });
  await Promise.all([first, second]);
  assert.deepEqual(calls.map(([path]) => path), ["/first", "/second"]);
  assert.equal(store.state.projects[0].id, "final");
});

test("a failed store mutation does not poison later writes", async () => {
  const store = createStore(async (path) => { if (path === "/fail") throw new Error("Failed"); return { projects: [{ id: "ok" }] }; });
  const first = assert.rejects(store.mutate("/fail", { method: "POST" }), /Failed/);
  const second = store.mutate("/recover", { method: "POST" });
  await Promise.all([first, second]);
  assert.equal(store.state.projects[0].id, "ok");
});
