import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runTemplateLabel, adoptionSummary, decisionLabel, decisionTone, adoptionTarget, adoptionPath, resultStatusText, reviewText } from "../static/js/agent-run.mjs";
import { eventRow, historyValue } from "../static/js/history.mjs";

test("template labels have no phase or mode vocabulary and legacy runs remain readable", () => {
  assert.equal(runTemplateLabel({ template_id: "scope", template_label: "Clarify scope" }), "Clarify scope");
  assert.equal(runTemplateLabel({ template_id: "scope" }), "scope");
  assert.equal(runTemplateLabel({ phase: "investigate", mode: "investigate" }), "Legacy run");
  assert.equal(runTemplateLabel({}), "Free prompt");
});

test("adoption summary distinguishes adopted, dismissed and awaiting decisions", () => {
  assert.match(adoptionSummary({ decision_status: "adopted", adopted_fields: ["scope"] }), /Adopted/);
  assert.match(adoptionSummary({ decision_status: "dismissed" }), /Not adopted/);
  assert.match(adoptionSummary({ decision_status: "pending" }), /Awaiting/);
  assert.equal(decisionLabel({ decision_status: "adopted", adopted_fields: ["scope"] }), "Adopted → Scope");
  assert.equal(decisionLabel({ decision_status: "dismissed" }), "Not adopted");
  assert.equal(decisionLabel({ decision_status: "pending" }), "Awaiting decision");
  assert.equal(decisionTone({ decision_status: "adopted" }), "adopted");
  assert.match(reviewText({ adopted_changes: [{ field: "scope" }] }), /Legacy review/);
  assert.equal(resultStatusText({ structured_result: { target_field: "description" } }), "Result parsed · awaiting decision");
  assert.equal(resultStatusText({ legacy: true }), "Legacy run · read-only");
  assert.equal(resultStatusText({ emitted: true, legacy: true }), "Legacy run · read-only");
});

test("adoption destination names the current task and exact field path", () => {
  assert.match(adoptionTarget({ title: "Parser task" }, "scope"), /Parser task/);
  assert.match(adoptionTarget({ title: "Parser task" }, "scope"), /checks\.scope/);
  assert.equal(adoptionPath("scope"), "checks.scope");
  assert.equal(adoptionPath("description"), "description");
});

test("event rows retain template provenance and run id for clickable history", () => {
  for (const metadata of [
    { agent_run_id: "run-example", agent_template_id: "scope", agent_template_label: "Clarify scope", evidence: ["a.py:1"] },
    { legacy_row: { field_name: "scope", agent_run_id: "run-example", agent_template_id: "scope", evidence: ["a.py:1"] } },
  ]) {
    const row = eventRow({ entity_id: "t", event_type: "field_changed", payload: { field: "scope", before: "Old", after: "New" }, metadata });
    assert.equal(row.agent_run_id, "run-example");
    assert.equal(row.agent_template_id, "scope");
    assert.deepEqual(row.evidence, ["a.py:1"]);
  }
});

test("history renders legacy review summaries and old agent phase rows remain readable", () => {
  const review = { adopted_changes: [{ field: "scope" }], confirmed_facts: [], open_questions: [] };
  assert.match(historyValue("Agent result review", review), /Legacy review/);
  const old = eventRow({ entity_id: "t", event_type: "field_changed", payload: { field: "scope", before: "Old", after: "New" },
    metadata: { agent_run_id: "run-old", agent_phase: "investigate", agent_operation: "read_only" } });
  assert.equal(old.agent_phase, "investigate");
  assert.equal(runTemplateLabel(old), "Legacy run");
});

test("history source markup displays the run id and no old phase operation text", () => {
  const source = readFileSync(new URL("../static/js/history.mjs", import.meta.url), "utf8");
  assert.match(source, /row\.agent_run_id/);
  assert.match(source, /Agent run/);
  assert.match(source, /data-agent-run-id/);
  assert.doesNotMatch(source, /runPhaseOperation/);
});
