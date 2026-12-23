import test from "node:test";
import assert from "node:assert/strict";
import { scopeSummary, agreementState, alignmentNote, matchesScopeFilter } from "../static/js/scope.mjs";
import { checkRequirement, visibleTaskIds } from "../static/js/workflow.mjs";
import { agreementHistoryRows } from "../static/js/history.mjs";

test("scope card has one notice and never derives confirmation from children", () => {
  assert.equal(scopeSummary({}).visible, false);
  assert.equal(scopeSummary({ scope_pending: { id: "pending" } }).label, "Work agreement · Awaiting alignment");
  assert.equal(scopeSummary({ action_log: [{ field_name: "Scope confirmation", timestamp: "2026-12-12" }] }).label, "Work agreement history");
  assert.equal(scopeSummary({ scope_pending: {}, subtasks: [{ status: "archived" }] }).pending, true);
});

test("scope filters distinguish pending changes, recorded alignment and history without consent inference", () => {
  const recorded = { action_log: [{ field_name: "Agreement alignment", new_state: "Consensus still unresolved" }] };
  const tasks = [
    { id: "new" },
    { id: "pending", agreement_pending: { id: "revision" } },
    { id: "legacy", scope_pending: { id: "old" } },
    { id: "draft", agreement_note: "Follow up" },
    { id: "recorded", ...recorded },
    { id: "changed-again", ...recorded, agreement_pending: { id: "next" } },
    { id: "history", action_log: [{ field_name: "scope", origin_state: "", new_state: "Initial scope" }] },
    { id: "confirmed", action_log: [{ field_name: "Scope confirmation" }] },
  ];
  const before = structuredClone(tasks);
  assert.deepEqual([...visibleTaskIds(tasks, { scope: "pending" })], ["pending", "legacy", "draft", "changed-again"]);
  assert.deepEqual([...visibleTaskIds(tasks, { scope: "recorded" })], ["recorded", "confirmed"]);
  assert.deepEqual([...visibleTaskIds(tasks, { scope: "history" })], tasks.slice(1).map((task) => task.id));
  assert.deepEqual([...visibleTaskIds(tasks, { scope: "none" })], ["new"]);
  assert.deepEqual([...visibleTaskIds(tasks)], tasks.map((task) => task.id));
  assert.equal(matchesScopeFilter({ action_log: [{ field_name: "Work agreement confirmation" }] }, "recorded"), true);
  assert.equal(matchesScopeFilter({ checks: { scope: "Defined" }, action_log: [{ field_name: "title" }] }, "recorded"), false);
  assert.deepEqual(tasks, before);
});

test("scope filters combine with stress and attention while retaining parent context", () => {
  const tasks = [
    { id: "parent", stress_score: 1 },
    { id: "child", parent_id: "parent", stress_score: 9, stress_type: "unclear", agreement_pending: { id: "revision" } },
    { id: "other", stress_score: 9, stress_type: "unclear" },
  ];
  assert.deepEqual([...visibleTaskIds(tasks, { scope: "pending", stress: "high-plus", attention: "unclear" })].sort(), ["child", "parent"]);
});

test("agreement drafts compare all three fields independently of history", () => {
  const task = { checks: { scope: "Original", deliverable: "Export", criteria: "Pass" }, agreement_reference: { scope: "Original", deliverable: "Export", criteria: "Pass" },
    agreement_shifts: [{ id: "new", before: { scope: "A" }, after: { scope: "Original" } }],
    scope_shifts: [{ id: "new", before: "A", after: "Original" }, { before: "Old", after: "A" }] };
  assert.deepEqual(agreementState(task).changed, []);
  assert.deepEqual(agreementState(task, { ...task.checks, deliverable: "Batch export", criteria: "Reviewed" }).changed, ["deliverable", "criteria"]);
  assert.equal(agreementState({ checks: {} }, { deliverable: "First" }).pending, false);
  assert.equal(scopeSummary({ agreement_pending: {} }).label, "Work agreement · Awaiting alignment");
});

test("permanent Pain and Value remain outside agreement comparison and history", () => {
  const task = { checks: { pain: "Original pain", value: "Original value", scope: "Focus", deliverable: "Output", criteria: "Evidence", class: "decided", who: "Owner" } };
  task.agreement_reference = { ...task.checks };
  const changed = agreementState(task, { ...task.checks, pain: "Observed difficulty", value: "Expected improvement" });
  assert.equal(changed.pending, false);
  assert.deepEqual(changed.changed, []);
  assert.deepEqual(Object.keys(changed.after), ["class", "who", "scope", "deliverable", "criteria"]);
  assert.equal(agreementHistoryRows([{ field_name: "pain" }, { field_name: "value" }]).length, 0);
  assert.deepEqual(agreementState(task, { ...task.checks, scope: "New focus" }).changed, ["scope"]);
});

test("alignment drafts preserve legacy notes and intentional clearing, independently of pending edits", () => {
  const task = { scope_pending: { change: "Goal", resolution: "Cost and consensus" } };
  assert.equal(alignmentNote(task), "Goal\nCost and consensus");
  assert.equal(alignmentNote({ ...task, agreement_note: "" }), "");
  assert.equal(scopeSummary({ agreement_note: "Think later" }).pending, true);
  assert.equal(scopeSummary({ action_log: [{ field_name: "Agreement alignment", new_state: "Next" }] }).pending, false);
});

test("check colors distinguish current requirements, stage requirements, exit reviews and optional fields", () => {
  assert.equal(checkRequirement("ship", "in_progress").kind, "required");
  assert.equal(checkRequirement("scope", "in_progress").kind, "stage");
  assert.equal(checkRequirement("find", "in_progress").kind, "review");
  assert.equal(checkRequirement("who", "defining").kind, "required");
  assert.equal(checkRequirement("wait", "blocked").kind, "required");
  assert.equal(checkRequirement("risk", "in_progress", { required_checks: { in_progress: ["risk"] } }).kind, "required");
  assert.match(checkRequirement("find", "in_progress").hint, /Blocked or Delivering/);
});

test("initial comparison and recent history do not invent legacy evidence", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const task = { checks: { scope: "New" }, scope_initial: "Original", action_log: [
    { field_name: "Agreement alignment", timestamp: "2026-12-11T12:00:00Z" },
    { field_name: "Scope confirmation", timestamp: "2026-12-01T12:00:00Z" },
    { field_name: "scope", timestamp: "2026-12-11" },
  ] };
  assert.equal(scopeSummary(task, now).recent, 1);
  assert.equal(scopeSummary(task).comparison, "Different from initial scope");
  assert.equal(scopeSummary({ checks: task.checks }).comparison, "Initial scope unknown");
  assert.equal(scopeSummary({ ...task, scope_initial: "New" }).comparison, "Matches initial scope");
});

test("Decide and Who share agreement baselines and history without rewriting old snapshots", () => {
  const task = { checks: { class: "suggestion", who: "Alex", scope: "Scope" }, agreement_reference: { scope: "Scope" } };
  const original = structuredClone(task);
  assert.deepEqual(agreementState(task).changed, []);
  assert.deepEqual(agreementState(task, { ...task.checks, class: "decided", who: "Sam" }).changed, ["class", "who"]);
  assert.deepEqual(agreementHistoryRows([{ field_name: "class" }, { field_name: "who" }]).length, 2);
  assert.deepEqual(task, original);
});

test("agreement history is a sorted filter of action log, including notes and legacy fields", () => {
  const log = ["title", "scope", "deliverable", "criteria", "finish", "Agreement alignment", "Scope confirmation", "Work agreement confirmation", "Change", "Trade", "Confirm", "status", "agreement_note"].map((field_name, index) => ({
    field_name, new_state: `Literal note ${index}`, timestamp: `2026-12-${String(index + 1).padStart(2, "0")}`,
  }));
  const original = structuredClone(log);
  const rows = agreementHistoryRows(log);
  assert.equal(rows.length, 10);
  assert.equal(rows[0].field_name, "Confirm");
  assert.equal(rows.at(-1).field_name, "scope");
  assert.deepEqual(log, original);
  assert.equal(scopeSummary({ action_log: [log[0]] }).visible, false);
  assert.equal(scopeSummary({ action_log: [log[5]] }).visible, true);
});
