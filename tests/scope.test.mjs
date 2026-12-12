import test from "node:test";
import assert from "node:assert/strict";
import { scopeSummary } from "../static/js/scope.mjs";

test("scope card has one notice and never derives confirmation from children", () => {
  assert.equal(scopeSummary({}).visible, false);
  assert.equal(scopeSummary({ scope_pending: { id: "pending" } }).label, "Scope changed · Confirm needed");
  assert.equal(scopeSummary({ scope_shifts: [{ confirmed_at: "2026-12-12" }] }).label, "Scope changed");
  assert.equal(scopeSummary({ scope_pending: {}, subtasks: [{ status: "archived" }] }).pending, true);
});

test("initial comparison and recent history do not invent legacy evidence", () => {
  const now = Date.parse("2026-12-12T12:00:00Z");
  const task = { checks: { scope: "New" }, scope_initial: "Original", scope_shifts: [
    { at: "2026-12-11T12:00:00Z", confirmed_at: "2026-12-11T12:00:00Z" },
    { at: "2026-12-01T12:00:00Z", confirmed_at: "2026-12-01T12:00:00Z" },
    { at: "2026-12-11", confirm: "Legacy owner" },
  ] };
  assert.equal(scopeSummary(task, now).recent, 1);
  assert.equal(scopeSummary(task).comparison, "Different from initial scope");
  assert.equal(scopeSummary({ checks: task.checks }).comparison, "Initial scope unknown");
  assert.equal(scopeSummary({ ...task, scope_initial: "New" }).comparison, "Matches initial scope");
});
