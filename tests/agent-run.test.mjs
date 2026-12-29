import test from "node:test";
import assert from "node:assert/strict";
import { runPhaseOperation, runReviewSummary, adoptionTarget, adoptionPath, reviewText } from "../static/js/agent-run.mjs";
import { eventRow, historyValue } from "../static/js/history.mjs";

test("run phase and authorized operation are separate from task and execution state", () => {
  assert.equal(runPhaseOperation({ phase: "investigate", task_stage: "in_progress", live_state: "done" }), "Investigate · 只读调查");
  assert.equal(runPhaseOperation({ mode: "enrich" }), "Enrich · 只读任务充实提案");
  assert.equal(runPhaseOperation({ mode: "implement" }), "Implement · 实施代码/产物");
});

test("review-only is explicit and cannot be mistaken for field adoption or task completion", () => {
  assert.match(runReviewSummary({ mode: "investigate", review_status: "reviewed", adopted_fields: [] }), /仅记录审阅，未修改任务字段/);
  assert.match(runReviewSummary({ mode: "investigate" }), /尚未人工审阅/);
  assert.match(runReviewSummary({ review_status: "reviewed", adopted_fields: ["scope"] }), /已写回任务/);
  assert.match(reviewText({ adopted_changes: [], confirmed_facts: [], open_questions: ["Need input"] }), /未修改任务字段/);
});

test("adoption destination names the current task and actual field paths", () => {
  assert.match(adoptionTarget({ title: "Parser task" }, ["scope"]), /Parser task/);
  assert.match(adoptionTarget({ title: "Parser task" }, []), /不修改任务字段/);
  assert.equal(adoptionPath("scope"), "checks.scope");
  assert.equal(adoptionPath("description"), "description");
});

test("typed and migrated legacy history retain Agent provenance for source navigation", () => {
  for (const metadata of [{ agent_run_id: "run-example", agent_phase: "investigate", evidence: ["a.py:1"] },
    { legacy_row: { field_name: "scope", agent_run_id: "run-example", agent_phase: "investigate", evidence: ["a.py:1"] } }]) {
    const row = eventRow({ entity_id: "t", event_type: "field_changed", payload: { field: "scope", before: "Old", after: "New" }, metadata });
    assert.equal(row.agent_run_id, "run-example");
    assert.equal(row.agent_phase, "investigate");
    assert.deepEqual(row.evidence, ["a.py:1"]);
  }
});

test("review history renders a useful summary instead of raw dict repr", () => {
  const review = { adopted_changes: [{ field: "scope" }], confirmed_facts: [{ id: "f" }], open_questions: ["q"] };
  assert.match(historyValue("Agent result review", review), /已采用到本任务/);
  const row = { new_state: "{'unparsed': 'legacy'}", agent_review: { adopted_changes: [], confirmed_facts: [], open_questions: [] } };
  assert.match(historyValue("Agent result review", row.new_state, row), /仅记录人工审阅/);
  assert.doesNotMatch(historyValue("Agent result review", row.new_state, row), /unparsed/);
});
