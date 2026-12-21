import test from "node:test";
import assert from "node:assert/strict";
import { executionComplete, subtaskSummary, taskMoveNotes } from "../static/js/workflow.mjs";
import { dropIntent } from "../static/js/board.mjs";

const tasks = [
  { id: "parent", title: "Parent", status: "in_progress" },
  { id: "a", title: "A", parent_id: "parent", status: "delivering", progress: 100 },
  { id: "b", title: "B", parent_id: "parent", status: "archived", progress: 100 },
  { id: "c", title: "C", parent_id: "parent", status: "in_progress", progress: 100 },
];

test("completion counts are derived from stages, not progress, and never mutate tasks", () => {
  const original = structuredClone(tasks);
  assert.deepEqual(subtaskSummary(tasks, "parent"), { total: 3, completed: 2, allComplete: false });
  assert.equal(executionComplete(tasks[3]), false);
  assert.deepEqual(subtaskSummary(tasks, "missing"), { total: 0, completed: 0, allComplete: false });
  assert.deepEqual(tasks, original);
});

test("all delivered prompts overall review without automatically completing parent", () => {
  const family = tasks.slice(0, 3);
  assert.equal(subtaskSummary(family, "parent").allComplete, true);
  assert.ok(taskMoveNotes(family[0], "delivering", family).some(note => note.includes("overall delivery")));
  assert.equal(family[0].status, "in_progress");
});

test("parent delivery warns about unfinished children; moves and reopens have no cascade", () => {
  assert.equal(taskMoveNotes(tasks[0], "blocked", tasks).length, 0);
  assert.equal(taskMoveNotes(tasks[0], "delivering", tasks).length, 1);
  assert.ok(taskMoveNotes(tasks[0], "delivering", tasks).some(note => note.includes("1 unfinished") && note.includes("will not complete")));
  const family = structuredClone(tasks); family[0].status = "archived";
  assert.ok(taskMoveNotes(family[1], "in_progress", family).some(note => note.includes("Parent stays") && note.includes("separately")));
  assert.deepEqual(taskMoveNotes(family[1], "archived", family), []);
});

test("board and Today-to-board status drops keep parent ownership", () => {
  const child = tasks[3], project = { tasks, plate: { entries: [] } };
  const rules = { transitions: { in_progress: ["blocked", "delivering"] } };
  for (const source of ["board", "today"]) {
    const plan = dropIntent(child, { source, destination: "board", status: "delivering" }, project, rules);
    assert.equal(plan.valid, true);
    assert.equal(plan.parentId, "parent");
    assert.equal(plan.status, "delivering");
  }
  assert.equal(child.status, "in_progress");
});
