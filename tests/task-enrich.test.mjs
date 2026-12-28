import test from "node:test";
import assert from "node:assert/strict";
import { buildFieldImproveRequest, buildTaskImproveRequest } from "../static/js/task-enrich.mjs";

test("single-field improvement request carries whole task context and one target field", () => {
  const payload = buildFieldImproveRequest({
    requestId: "req-1",
    taskId: "task-1",
    field: "checks.criteria",
    taskContext: {
      status: "defining",
      title: "Title",
      description: "Notes",
      attention_action: "at_risk",
      attention_note: "Waiting for review",
      checks: { class: "decided", scope: "Focus", deliverable: "Output", criteria: "Provide a report", who: "Owner" },
    },
    projectTitle: "Project",
    related: [{ title: "Parent", status: "in_progress", relation: "parent" }],
  });
  assert.equal(payload.schema_version, 1);
  assert.equal(payload.request_id, "req-1");
  assert.equal(payload.task_id, "task-1");
  assert.equal(payload.field, "checks.criteria");
  assert.equal(payload.task.status, "defining");
  assert.equal(payload.task.title, "Title");
  assert.equal(payload.task.description, "Notes");
  assert.equal(payload.task.attention_action, "at_risk");
  assert.equal(payload.task.attention_note, "Waiting for review");
  assert.deepEqual(payload.task.checks, {
    class: "decided", scope: "Focus", deliverable: "Output", criteria: "Provide a report", who: "Owner",
  });
  assert.deepEqual(payload.context, {
    project_title: "Project",
    related: [{ title: "Parent", status: "in_progress", relation: "parent" }],
  });
  assert.deepEqual(Object.keys(payload).sort(), ["context", "field", "previous_value", "refinement", "request_id", "schema_version", "task", "task_id"]);
  assert.equal(payload.refinement, "");
  assert.equal(payload.previous_value, null);
  assert.deepEqual(Object.keys(payload.task).sort(), ["attention_action", "attention_note", "checks", "description", "status", "title"]);
});

test("field refinement request includes previous suggestion and instruction", () => {
  const payload = buildFieldImproveRequest({
    requestId: "req-2",
    taskId: "task-1",
    field: "checks.pain",
    taskContext: { status: "backlog", title: "Title", description: "", attention_action: "none", attention_note: "", checks: {} },
    refinement: "Focus on the barrier.",
    previousValue: "Old suggestion",
  });
  assert.equal(payload.refinement, "Focus on the barrier.");
  assert.equal(payload.previous_value, "Old suggestion");
});

test("whole-task request carries context, optional previous changes and refinement", () => {
  const payload = buildTaskImproveRequest({
    requestId: "req-3",
    taskId: "task-1",
    taskContext: { status: "defining", title: "Title", description: "Notes", attention_action: "none", attention_note: "", checks: { criteria: "Before" } },
    projectTitle: "Project",
    related: [{ title: "Child", status: "backlog", relation: "child" }],
    refinement: "Make it shorter.",
    previousChanges: [{ field: "checks.criteria", before: "Before", after: "Old after", reason: "Old reason", kind: "wording" }],
    targets: ["title", "checks.criteria"],
  });
  assert.equal(payload.schema_version, 1);
  assert.equal(payload.request_id, "req-3");
  assert.equal(payload.refinement, "Make it shorter.");
  assert.deepEqual(payload.previous_changes, [{ field: "checks.criteria", before: "Before", after: "Old after", reason: "Old reason", kind: "wording" }]);
  assert.deepEqual(payload.task.checks, { criteria: "Before" });
  assert.deepEqual(payload.context, { project_title: "Project", related: [{ title: "Child", status: "backlog", relation: "child" }] });
  assert.deepEqual(payload.targets, ["title", "checks.criteria"]);
});
