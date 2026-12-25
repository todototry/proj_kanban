import test from "node:test";
import assert from "node:assert/strict";
import { detailStage } from "../static/js/workflow.mjs";
import { scopeSummary, matchesScopeFilter } from "../static/js/scope.mjs";

test("split state interprets suspended stages without loading history", () => {
  assert.equal(detailStage({ status: "blocked", resume_stage: "in_progress" }), "in_progress");
  assert.equal(detailStage({ status: "archived", resume_stage: "delivering" }), "delivering");
  assert.equal(detailStage({ status: "blocked", resume_stage: null }), null);
  assert.equal(detailStage({ status: "defining", resume_stage: "in_progress" }), "defining");
});

test("agreement filters use bounded summaries and do not infer consent", () => {
  const task = { checks: {}, history_summary: { has_agreement_history: true, alignment_recorded: true } };
  assert.equal(scopeSummary(task).visible, true);
  assert.equal(matchesScopeFilter(task, "recorded"), true);
  assert.equal(matchesScopeFilter(task, "none"), false);
  assert.equal(matchesScopeFilter({ ...task, agreement_pending: { id: "a1" } }, "recorded"), false);
  assert.equal(matchesScopeFilter({ checks: {}, history_summary: { has_agreement_history: false, alignment_recorded: false } }, "history"), false);
});
