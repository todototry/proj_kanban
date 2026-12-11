import test from "node:test";
import assert from "node:assert/strict";
import { createStore } from "../static/js/api.mjs";
import { createSaveSession } from "../static/js/task-detail.mjs";
import { moveQuestions, transitionAllowed, transitionTargets, visibleTaskIds, todayTaskIds, sortTasks, overdue, QUESTIONS, questionsFor } from "../static/js/workflow.mjs";

const rules = {
  normal_flow: ["backlog", "todo", "doing", "done", "archived"],
  transitions: { backlog: ["todo"], todo: ["backlog", "doing", "blocked"], doing: ["todo", "blocked", "done"], blocked: ["todo", "doing", "done"], done: ["doing", "archived"], archived: ["done"] },
  check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([stage, items]) => [stage, items.map((item) => item.id)])),
};
const draft = (title = "Original") => ({ title, description: "", checks: { ship: "First" } });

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
