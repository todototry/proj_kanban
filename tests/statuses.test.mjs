import test from "node:test";
import assert from "node:assert/strict";
import { COLUMNS, QUESTIONS, REQUIRED_CHECKS, canonicalStatus, detailStage, moveQuestions, overdue, progressOf } from "../static/js/workflow.mjs";

const rules = {
  normal_flow: COLUMNS.filter(column => column.id !== "blocked").map(column => column.id),
  check_fields: Object.fromEntries(Object.entries(QUESTIONS).map(([stage, items]) => [stage, items.map(item => item.id)])),
  required_checks: REQUIRED_CHECKS,
};

test("canonical stages match UI names and upgrade legacy column preferences", () => {
  assert.deepEqual(COLUMNS.map(column => column.id), ["backlog", "defining", "in_progress", "blocked", "delivering", "archived"]);
  for (const [old, current] of [["todo", "defining"], ["doing", "in_progress"], ["done", "delivering"]]) {
    assert.equal(canonicalStatus(old), current);
    assert.equal(canonicalStatus(current), current);
  }
  assert.equal(canonicalStatus(null), null);
});

test("delivery completes execution; acceptance answers are requested on archive", () => {
  assert.deepEqual(moveQuestions({ status: "in_progress", checks: {} }, "delivering", rules).map(item => item.id), ["find", "risk"]);
  assert.deepEqual(moveQuestions({ status: "delivering", checks: {} }, "archived", rules).map(item => item.id), ["verify", "fit", "next"]);
  assert.deepEqual(moveQuestions({ status: "delivering", checks: { verify: "Accepted", fit: "Value met", next: "None" } }, "archived", rules), []);
  assert.deepEqual(moveQuestions({ status: "delivering", checks: {} }, "archived", rules, { gate_mode: "hover" }), []);
  assert.equal(progressOf({ status: "delivering" }), 100);
  assert.equal(overdue({ status: "delivering", deadline: "2020-01-01" }), false);
});

test("canonical status history reconstructs the source stage of Blocked", () => {
  assert.equal(detailStage({ status: "blocked", action_log: [{ field_name: "status", origin_state: "delivering", new_state: "blocked" }] }, rules), "delivering");
});
