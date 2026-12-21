import test from "node:test";
import assert from "node:assert/strict";
import { COLUMNS, QUESTIONS, REQUIRED_CHECKS, todayBandwidth, moveQuestions } from "../static/js/workflow.mjs";
import { historyRows } from "../static/js/history.mjs";

const project = (tasks, entries) => ({ tasks, plate: { closed: false, entries } });
const rules = { normal_flow: ["backlog", "defining", "in_progress", "delivering", "archived"], check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([key, items]) => [key, items.map((item) => item.id)])), required_checks: REQUIRED_CHECKS, exit_reviews: { in_progress: ["find", "risk"] } };

test("single-word task tags and Defining retain stable status IDs", () => {
  assert.equal(COLUMNS.find((column) => column.id === "defining").name, "Defining");
  assert.deepEqual(QUESTIONS.backlog.map((item) => item.label), ["Pain", "Value"]);
  assert.deepEqual(QUESTIONS.delivering.map((item) => item.label), ["Verify", "Fit", "Next"]);
  assert.ok(Object.values(QUESTIONS).flat().every((item) => !item.label.includes(" ")));
  assert.ok(QUESTIONS.defining.some((item) => item.label === "Criteria"));
  assert.ok(!QUESTIONS.defining.some((item) => item.id === "time"));
});

test("global bandwidth counts completed entries, unlike stress, and ignores duplicates", () => {
  const a = project([{ id: "a", status: "in_progress" }], [{ task_id: "a", active: true, bandwidth: 1.5 }, { task_id: "a", active: true, bandwidth: 8 }]);
  const b = project([{ id: "b", status: "delivering" }], [{ task_id: "b", active: true, bandwidth: 3 }]);
  assert.deepEqual(todayBandwidth([a, b], 6), { used: 4.5, capacity: 6, remaining: 1.5, percent: 75, missing: 0, over: false });
  assert.equal(todayBandwidth([a, b], 6, ["b"]).used, 1.5);
  b.plate.closed = true;
  assert.equal(todayBandwidth([a, b]).used, 1.5);
});

test("legacy entries show missing allocation, not invented hours", () => {
  const p = project([{ id: "old", status: "in_progress" }, { id: "gone", status: "archived" }], [{ task_id: "old", active: true }, { task_id: "gone", active: true, bandwidth: 5 }]);
  assert.equal(todayBandwidth([p]).missing, 1);
  assert.equal(todayBandwidth([p]).used, 0);
});

test("fractional allocations have stable totals and over-capacity is visible", () => {
  const p = project([{ id: "a", status: "in_progress" }, { id: "b", status: "in_progress" }], [{ task_id: "a", active: true, bandwidth: 0.1 }, { task_id: "b", active: true, bandwidth: 0.2 }]);
  assert.equal(todayBandwidth([p], 0.3).used, 0.3);
  assert.equal(todayBandwidth([p], 0.3).over, false);
  assert.equal(todayBandwidth([p], 0.2).over, true);
});

test("reviews are prompted on exit even when findings and risks already exist", () => {
  const task = { status: "in_progress", checks: { find: "Learned", risk: "None", verify: "Delivered", fit: "Solved", next: "None needed" } };
  assert.deepEqual(moveQuestions(task, "delivering", rules).map((item) => item.id), ["find", "risk"]);
  const defining = { status: "defining", checks: { class: "decided", who: "Alex", scope: "Scope", deliverable: "Export", criteria: "Pass" } };
  assert.deepEqual(moveQuestions(defining, "in_progress", rules).map((item) => item.id), ["ship", "approach"]);
  assert.deepEqual(moveQuestions(defining, "blocked", rules).map((item) => item.id), ["stuck", "wait", "when"]);
});

test("renamed checks retain access to legacy history without rewriting it", () => {
  const log = [{ field_name: "keep" }, { field_name: "finish" }, { field_name: "check" }, { field_name: "sent" }];
  assert.equal(historyRows(log, "value").length, 1);
  assert.equal(historyRows(log, "criteria").length, 1);
  assert.equal(historyRows(log, "verify").length, 2);
  assert.equal(log[0].field_name, "keep");
});
